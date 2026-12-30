import { replacementMap } from '../products/product-replace';
import { normalizeVariantPicks, storedVariantPicks, variantPicksNote } from '../../../shared/src/variant-picks';
import { variantPicksOrNull } from '../common/variant-picks';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Subscription } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from '../products/products.service';
import { userHasPermission } from '../auth/permissions';
import { LineMessage, LineService, ShopConfigRow } from './line.service';
import { LineStaffService } from './line-staff.service';
import { issueLinkToken, issueSession, issueSignupToken, LinkToken, RateLimiter, readLinkToken, readSession, readSignupToken, safeEqual, ShopSession, SignupToken, signValue } from './shop-session';
import { onlineOrderPaid$ } from './online-order-payment';
import { qrPng } from './qr-png';
import { CLAIMABLE, claimRefusal, claimTime, ensureClaim, isManager, RELEASED, StaffUser, tryClaim, UNCLAIMED } from './online-order-claim';
import {
  deliveryFeeFor,
  Fulfillment,
  levelNames,
  nextStatuses,
  normalizeLevel,
  normalizeThaiPhone,
  ONLINE_LIMITS,
  ONLINE_PAYABLE_STATUSES,
  ONLINE_PICKABLE_STATUSES,
  ONLINE_STATUS_LABELS,
  checkOrderLineDiscount,
  onlineLineDiscount,
  onlineLineTotal,
  orderLineDiscountText,
  onlineOrderTotals,
  OnlineOrderStatus,
  parseDeliveryFee,
  PriceLevel,
  shopUnits,
  cleanLineNote,
  mergeLineNotes,
} from '../../../shared/src/online-shop';
import { normalizeLevelCount } from '../../../shared/src/price-level';
import { buildPromptPayPayload, isValidPromptPayAmount, maskPromptPayId, normalizePromptPayId, PromptPayIdType } from '../../../shared/src/promptpay';
import { round2 } from '../../../shared/src/money';
import { parseShopCatalogQuery, SHOP_CATALOG_LIMITS } from '../../../shared/src/shop-catalog';
import { normalizeShopCardLayout, ShopCardLayout } from '../../../shared/src/shop-card-layout';
import { nextDocNumber } from '../common/doc-number';
import { ShopHomeService } from './shop-home.service';

export const DELIVERY_SKU = 'SYS-DELIVERY-FEE';

/** lines of a staff-made order / quotation (the LINE shop's cart keeps ONLINE_LIMITS.maxLines) */
export const STAFF_MAX_LINES = 300;

/** Order source filter (LINE shop / back office); anything else = no filter. */
export const orderSourceOf = (v: unknown): 'LINE' | 'BACKOFFICE' | null => (v === 'LINE' || v === 'BACKOFFICE' ? v : null);
// pg_advisory_xact_lock(742091, 7): online order numbers / edits (literal: a bound parameter makes the call ambiguous)
const PAYABLE: OnlineOrderStatus[] = [...ONLINE_PAYABLE_STATUSES];

class TooMany extends HttpException {
  constructor(msg = 'ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่') {
    super({ statusCode: 429, message: msg }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().replace(/\s+\n/g, '\n').slice(0, max) : '');
const money = (v: unknown) => round2(Number(v) || 0);
const escLike = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export interface PublicCtx {
  ip: string;
  isPublic: boolean;
  session: ShopSession | null;
}

/**
 * Link to a shop page for LINE messages. With LIFF configured the link goes through `https://liff.line.me/<LIFF ID>`
 * (LINE appends the path to the LIFF endpoint `https://<domain>/shop`), so LINE opens it as the LIFF app and signs the
 * customer in. A plain web link opened from a chat runs outside LIFF and can carry an expired LINE login.
 */
export function shopLink(c: { liffId: string | null; loginChannelId: string | null; publicBaseUrl: string | null }, path: string): string | null {
  if (c.liffId && c.loginChannelId) return `https://liff.line.me/${encodeURIComponent(c.liffId)}${path}`;
  const base = c.publicBaseUrl && /^https:\/\//.test(c.publicBaseUrl) ? c.publicBaseUrl.replace(/\/+$/, '') : null;
  return base ? `${base}/shop${path}` : null;
}

/**
 * { note: "สี/ลาย: แดง 2 · คละ 3 · หมายเหตุ: ตัด 2 ม." } for a slip line with picks and / or the customer's note;
 * {} otherwise (lines without either look as before).
 */
function slipNote(raw: unknown, quantity: number, lineNote?: string | null): { note?: string } {
  const picks = storedVariantPicks(raw);
  const parts = [picks.length ? `สี/ลาย: ${variantPicksNote(picks, quantity)}` : '', lineNote ? `หมายเหตุ: ${lineNote}` : ''].filter(Boolean);
  return parts.length ? { note: parts.join(' · ') } : {};
}

/** The customer's note on a line for API answers: { note } when any (docs/online-shop-line-note.md). */
function lineNoteView(note: string | null | undefined): { note?: string } {
  return note ? { note } : {};
}

/** A line's colour / pattern picks for API answers: { variantPicks } when any (docs/product-variant-options.md). */
function variantView(raw: unknown): { variantPicks?: { name: string; qty: number }[] } {
  const picks = storedVariantPicks(raw);
  return picks.length ? { variantPicks: picks } : {};
}

@Injectable()
export class OnlineShopService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('OnlineShop');
  private readonly ipLimiter = new RateLimiter(240, 60_000);
  /**
   * Pictures (product thumbnails, banners, logo) have their own, larger budget: the home page shows several rows of
   * photos at once (docs/online-shop-home.md) and the browser keeps them for a day, so they do not use up the API's.
   */
  private readonly pictureLimiter = new RateLimiter(1200, 60_000);
  private readonly sessionLimiter = new RateLimiter(30, 60_000);
  private readonly orderUserLimiter = new RateLimiter(6, 10 * 60_000);
  private readonly orderIpLimiter = new RateLimiter(30, 10 * 60_000);
  private readonly linkLimiter = new RateLimiter(5, 60 * 60_000);
  /** "ผูก LINE" QR scans (docs/line-link-qr.md): per LINE account and per address */
  private readonly joinLimiter = new RateLimiter(20, 10 * 60_000);
  /** "สมัครสมาชิก" QR page: its own budget (each try may make a member) */
  private readonly signupLimiter = new RateLimiter(20, 10 * 60_000);
  private categoryCache: { at: number; rows: unknown[] } | null = null;
  private paidSub?: Subscription;

  constructor(
    private readonly prisma: PrismaService,
    private readonly line: LineService,
    private readonly products: ProductsService,
    private readonly staffAlerts: LineStaffService,
    private readonly home: ShopHomeService,
  ) {}

  onModuleInit() {
    this.paidSub = onlineOrderPaid$.subscribe(({ onlineOrderId, done }) => {
      if (done) void this.notify(onlineOrderId, 'DONE');
    });
  }

  onModuleDestroy() {
    this.paidSub?.unsubscribe();
  }

  // ───────────────────────── rate limits / identity ─────────────────────────

  hit(ctx: PublicCtx) {
    if (!this.ipLimiter.take(ctx.ip)) throw new TooMany();
  }

  hitPicture(ctx: PublicCtx) {
    if (!this.pictureLimiter.take(ctx.ip)) throw new TooMany();
  }

  private requireSession(ctx: PublicCtx): ShopSession {
    if (!ctx.session) throw new HttpException({ statusCode: 401, message: 'กรุณาเปิดร้านจาก LINE อีกครั้ง' }, HttpStatus.UNAUTHORIZED);
    return ctx.session;
  }

  private async requireOpen(): Promise<ShopConfigRow> {
    const c = await this.line.config();
    if (!c.enabled) throw new ForbiddenException('ร้านยังไม่เปิดรับออเดอร์ออนไลน์');
    return c;
  }

  /** Test profile allowed: LINE login not configured and the request did not come through the tunnel. */
  private devAllowed(c: ShopConfigRow, isPublic: boolean) {
    return !isPublic && !LineService.loginReady(c);
  }

  async publicConfig(ctx: PublicCtx) {
    this.hit(ctx);
    const c = await this.line.config();
    const s = await this.prisma.storeSettings.findFirst({ select: { storeName: true, branchName: true, storePhone: true, storeAddress: true } });
    const loginReady = LineService.loginReady(c);
    const dev = this.devAllowed(c, ctx.isPublic);
    return {
      // through the tunnel the shop is open only when LINE login works; on the LAN the test profile is enough
      open: c.enabled && (loginReady || dev),
      liffId: loginReady ? c.liffId : null,
      devLogin: dev,
      // the counter "ผูก LINE" QR page signs in even while the shop takes no orders (docs/line-link-qr.md)
      joinOpen: loginReady || dev,
      storeName: s?.storeName || 'ร้านค้า',
      branchName: s?.branchName || null,
      storePhone: s?.storePhone || null,
      storeAddress: s?.storeAddress || null,
      allowPickup: c.allowPickup,
      allowDelivery: c.allowDelivery,
      notice: c.notice,
      levelNames: levelNames(c.levelNames),
      // what the product cards show and how big (docs/online-shop-card-layout.md)
      cardLayout: normalizeShopCardLayout(c.cardLayout),
      // banners + popular search words of the home page (docs/online-shop-home.md)
      ...(await this.home.publicHome()),
    };
  }

  /** LIFF ID token (or the test profile) -> our session token. */
  async createSession(ctx: PublicCtx, body: any) {
    if (!this.sessionLimiter.take(ctx.ip)) throw new TooMany();
    const c = await this.line.config();
    let sub: string;
    let name: string | undefined;
    let picture: string | undefined;
    let dev = false;
    if (typeof body?.idToken === 'string' && body.idToken) {
      if (!LineService.loginReady(c)) throw new BadRequestException('ร้านยังไม่ได้ตั้งค่า LINE');
      if (body.idToken.length > 4000) throw new BadRequestException('LINE token ไม่ถูกต้อง');
      const v = await this.line.verifyIdToken(body.idToken, c.loginChannelId!);
      if (!v.ok) throw new HttpException({ statusCode: 401, message: v.error }, HttpStatus.UNAUTHORIZED);
      sub = v.sub;
      name = v.name;
      picture = v.picture;
    } else if (body?.dev) {
      if (!this.devAllowed(c, ctx.isPublic)) throw new ForbiddenException('โหมดทดสอบใช้ได้เฉพาะในร้าน เมื่อยังไม่ได้ตั้งค่า LINE');
      const id = String(body.dev.id || 'tester').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'tester';
      sub = `dev-${id}`;
      name = text(body.dev.name, 60) || 'ลูกค้าทดสอบ';
      dev = true;
    } else {
      throw new BadRequestException('กรุณาเปิดร้านจาก LINE');
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sub)) throw new BadRequestException('บัญชี LINE ไม่ถูกต้อง');
    await this.prisma.shopVisitor.upsert({
      where: { lineUserId: sub },
      create: { lineUserId: sub, displayName: name || null, pictureUrl: picture || null },
      update: { displayName: name || undefined, pictureUrl: picture || undefined },
    });
    const session = issueSession({ sub, n: name, p: picture, ...(dev ? { dev: true } : {}) });
    return { ...session, ...(await this.me({ ...ctx, session: readSession(session.token) })) };
  }

  /** The visitor's view: profile, linked member (price level / fee), remembered contact, pending link request. */
  async me(ctx: PublicCtx) {
    const s = this.requireSession(ctx);
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: s.sub }, include: { customer: true } });
    const c = await this.line.config();
    const names = levelNames(c.levelNames);
    const member = v?.customer
      ? (() => {
          const p: any = v.customer.profile || {};
          const level = normalizeLevel(p.priceLevel);
          const fee = parseDeliveryFee(p.deliveryFee);
          return { name: v.customer.name, level, levelName: names[level], deliveryFee: fee.ok ? fee.value : null };
        })()
      : null;
    const link = await this.prisma.lineLinkRequest.findFirst({ where: { lineUserId: s.sub }, orderBy: { createdAt: 'desc' }, select: { status: true, phone: true, note: true, createdAt: true } });
    return {
      profile: { name: v?.displayName || s.n || 'ลูกค้า', picture: v?.pictureUrl || s.p || null, test: !!s.dev },
      member,
      contact: { name: v?.contactName || v?.customer?.name || '', phone: v?.contactPhone || v?.customer?.phone || '', address: v?.address || v?.customer?.address || '' },
      linkRequest: link && !(link.status === 'APPROVED' && !member) ? { status: link.status, phone: link.phone, note: link.note, createdAt: link.createdAt } : null,
    };
  }

  private async levelOf(session: ShopSession | null): Promise<{ level: PriceLevel; customerId: string | null; fee: unknown }> {
    if (!session) return { level: 1, customerId: null, fee: null };
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: session.sub }, include: { customer: { select: { id: true, profile: true } } } });
    if (!v?.customer) return { level: 1, customerId: null, fee: null };
    const p: any = v.customer.profile || {};
    return { level: normalizeLevel(p.priceLevel), customerId: v.customer.id, fee: p.deliveryFee };
  }

  // ───────────────────────── catalogue ─────────────────────────

  async categories(ctx: PublicCtx) {
    this.hit(ctx);
    await this.requireOpen();
    if (this.categoryCache && Date.now() - this.categoryCache.at < 60_000) return this.categoryCache.rows;
    const rows = await this.prisma.$queryRaw<{ id: string | null; name: string | null; count: number; image_id: string | null }[]>`
      WITH ap AS (SELECT id, category_id, name FROM products WHERE is_active AND NOT is_service AND show_online),
      cnt AS (SELECT category_id, count(*)::int AS count FROM ap GROUP BY category_id),
      img AS (SELECT DISTINCT ON (ap.category_id) ap.category_id, i.id AS image_id
              FROM ap JOIN product_images i ON i.product_id = ap.id
              ORDER BY ap.category_id, i.is_cover DESC, ap.name, i.sort_order, i.id)
      SELECT c.id, c.name, cnt.count, img.image_id
      FROM cnt LEFT JOIN categories c ON c.id = cnt.category_id
      LEFT JOIN img ON img.category_id IS NOT DISTINCT FROM cnt.category_id
      WHERE cnt.category_id IS NULL OR c.is_active
      ORDER BY (cnt.category_id IS NULL), c.sort_order, c.name`;
    const out = rows.map((r) => ({
      id: r.id || 'none',
      name: r.name || 'สินค้าอื่น ๆ',
      count: Number(r.count),
      imageUrl: r.image_id ? `/api/public/shop/images/${r.image_id}` : null,
    }));
    this.categoryCache = { at: Date.now(), rows: out };
    return out;
  }

  /**
   * Paged catalogue grid (docs/online-shop-catalog-redesign.md): name / SKU search (every word), category, and the view
   * "all" | "favorites" (the linked member's ♥, newest first) | "frequent" (bought before, most often first); price at
   * the visitor's level; in-stock flag only. Every view shows only public products (active, not a service product).
   */
  async catalogue(ctx: PublicCtx, query: any) {
    this.hit(ctx);
    const c = await this.requireOpen();
    // the SKU goes to customers only when the owner chose to show it on the cards
    const withSku = normalizeShopCardLayout(c.cardLayout).showSku;
    const { page, limit, words, categoryId, view, sort } = parseShopCatalogQuery(query);
    const who = await this.levelOf(ctx.session);
    const conds: Prisma.Sql[] = [Prisma.sql`p.is_active`, Prisma.sql`NOT p.is_service`, Prisma.sql`p.show_online`];
    for (const w of words) {
      const like = '%' + escLike(w) + '%';
      conds.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like})`);
    }
    if (categoryId === 'none') conds.push(Prisma.sql`p.category_id IS NULL`);
    else if (categoryId) conds.push(Prisma.sql`p.category_id = ${categoryId}`);
    let withSql = Prisma.empty;
    let joinSql = Prisma.empty;
    let boughtSql = Prisma.sql`NULL::int AS bought`;
    // newest first: the home page's "สินค้าใหม่ล่าสุด" and category rows (docs/online-shop-home.md)
    let orderSql = sort === 'new' ? Prisma.sql`p.created_at DESC, p.id` : Prisma.sql`p.name, p.id`;
    if (view === 'favorites') {
      const customerId = this.requireMember(ctx, who);
      joinSql = Prisma.sql`JOIN customer_favorite_products f ON f.product_id = p.id AND f.customer_id = ${customerId}`;
      orderSql = Prisma.sql`f.created_at DESC, p.id`;
    } else if (view === 'frequent') {
      const s = this.requireSession(ctx);
      withSql = Prisma.sql`WITH bought AS (${this.boughtSql(s.sub, who.customerId)}) `;
      joinSql = Prisma.sql`JOIN bought b ON b.product_id = p.id`;
      boughtSql = Prisma.sql`b.times AS bought`;
      orderSql = Prisma.sql`b.times DESC, b.last_at DESC, p.name, p.id`;
    }
    const offset = (page - 1) * limit;
    const rows = await this.prisma.$queryRaw<any[]>`
      ${withSql}SELECT p.id, p.name, p.sku, p.unit, p.category_id, p.base_price::text, p.price_level_1::text, p.price_level_2::text, p.price_level_3::text,
             p.price_level_4::text, p.price_level_5::text, p.is_bundle, ${boughtSql}, count(*) OVER ()::int AS total
      FROM products p ${joinSql} WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY ${orderSql} LIMIT ${limit} OFFSET ${offset}`;
    const items = await this.decorate(rows, who.level, who.customerId, withSku);
    const total = rows.length ? Number(rows[0].total) : 0;
    return { items, page, limit, total, hasMore: offset + rows.length < total, level: who.level, view };
  }

  /**
   * "↻ สั่งบ่อย": per product, how many bills / orders of this visitor contained it and when last. Counted: the linked
   * member's POS bills that stand (COMPLETED: voided / refunded bills are left out) and the visitor's online orders
   * (own LINE account or the member) that were not cancelled and are not paid through a POS bill (that bill is counted
   * instead, so an online order paid at the POS counts once). Old product ids map through product_replacements.
   */
  private boughtSql(lineUserId: string, customerId: string | null): Prisma.Sql {
    const online = Prisma.sql`
      SELECT COALESCE(r.replacement_product_id, ooi.product_id) AS product_id, oo.id AS doc, oo.created_at AS at
      FROM online_orders oo JOIN online_order_items ooi ON ooi.online_order_id = oo.id
      LEFT JOIN product_replacements r ON r.old_product_id = ooi.product_id
      WHERE (oo.line_user_id = ${lineUserId}${customerId ? Prisma.sql` OR oo.customer_id = ${customerId}` : Prisma.empty})
        AND oo.status <> 'CANCELLED' AND oo.pos_order_id IS NULL`;
    const pos = customerId
      ? Prisma.sql`
      UNION ALL
      SELECT COALESCE(r.replacement_product_id, oi.product_id), o.id, o.created_at
      FROM orders o JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN product_replacements r ON r.old_product_id = oi.product_id
      WHERE o.customer_id = ${customerId} AND o.status = 'COMPLETED'`
      : Prisma.empty;
    return Prisma.sql`SELECT x.product_id, count(DISTINCT x.doc)::int AS times, max(x.at) AS last_at FROM (${online}${pos}) x GROUP BY x.product_id`;
  }

  /** ♥ needs a LINE account linked to a member (kept per member, the same on every linked phone). */
  private requireMember(ctx: PublicCtx, who: { customerId: string | null }): string {
    this.requireSession(ctx);
    if (!who.customerId) {
      throw new ForbiddenException({ statusCode: 403, code: 'LINK_REQUIRED', message: 'ผูกบัญชีลูกค้าประจำก่อน จึงบันทึกสินค้าโปรดได้' });
    }
    return who.customerId;
  }

  /** ♥ on: public products only; one row per member + product. */
  async addFavorite(ctx: PublicCtx, productId: string) {
    this.hit(ctx);
    await this.requireOpen();
    const customerId = this.requireMember(ctx, await this.levelOf(ctx.session));
    const id = typeof productId === 'string' ? productId.slice(0, 64) : '';
    const product = id ? await this.prisma.product.findUnique({ where: { id }, select: { isActive: true, isService: true, showOnline: true } }) : null;
    if (!product?.isActive || product.isService || !product.showOnline) throw new NotFoundException('ไม่พบสินค้านี้ในร้านออนไลน์');
    const count = await this.prisma.customerFavoriteProduct.count({ where: { customerId } });
    if (count >= SHOP_CATALOG_LIMITS.maxFavorites && !(await this.prisma.customerFavoriteProduct.findUnique({ where: { customerId_productId: { customerId, productId: id } } }))) {
      throw new BadRequestException(`เก็บสินค้าโปรดได้สูงสุด ${SHOP_CATALOG_LIMITS.maxFavorites} รายการ`);
    }
    await this.prisma.$executeRaw`
      INSERT INTO customer_favorite_products (id, customer_id, product_id) VALUES (gen_random_uuid()::text, ${customerId}, ${id})
      ON CONFLICT (customer_id, product_id) DO NOTHING`;
    return { productId: id, favorite: true };
  }

  /** ♥ off (also for a product that is no longer sold). */
  async removeFavorite(ctx: PublicCtx, productId: string) {
    this.hit(ctx);
    await this.requireOpen();
    const customerId = this.requireMember(ctx, await this.levelOf(ctx.session));
    const id = typeof productId === 'string' ? productId.slice(0, 64) : '';
    await this.prisma.customerFavoriteProduct.deleteMany({ where: { customerId, productId: id } });
    return { productId: id, favorite: false };
  }

  /**
   * One public product priced for the visitor (a banner that opens one product, a shared /shop?product= link).
   * Same rows and fields as the grid; not found when it is not public.
   */
  async publicProduct(ctx: PublicCtx, productId: string) {
    this.hit(ctx);
    const c = await this.requireOpen();
    const id = typeof productId === 'string' ? productId.slice(0, 64) : '';
    const who = await this.levelOf(ctx.session);
    const rows = id
      ? await this.prisma.$queryRaw<any[]>`
      SELECT p.id, p.name, p.sku, p.unit, p.category_id, p.base_price::text, p.price_level_1::text, p.price_level_2::text, p.price_level_3::text,
             p.price_level_4::text, p.price_level_5::text, p.is_bundle, NULL::int AS bought
      FROM products p WHERE p.id = ${id} AND p.is_active AND NOT p.is_service AND p.show_online`
      : [];
    if (!rows.length) throw new NotFoundException('ไม่พบสินค้านี้ในร้านออนไลน์');
    const [item] = await this.decorate(rows, who.level, who.customerId, normalizeShopCardLayout(c.cardLayout).showSku);
    return { item, level: who.level };
  }

  /** Photos of one public product for the zoom viewer (cover first), thumbnail + full size through the public prefix. */
  async productImages(ctx: PublicCtx, productId: string) {
    this.hit(ctx);
    await this.requireOpen();
    const id = typeof productId === 'string' ? productId.slice(0, 64) : '';
    const product = id ? await this.prisma.product.findUnique({ where: { id }, select: { isActive: true, isService: true, showOnline: true } }) : null;
    if (!product?.isActive || product.isService || !product.showOnline) throw new NotFoundException('ไม่พบสินค้านี้ในร้านออนไลน์');
    const rows = await this.prisma.productImage.findMany({
      where: { productId: id },
      select: { id: true },
      orderBy: [{ isCover: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 12,
    });
    return { images: rows.map((r) => ({ id: r.id, thumbUrl: `/api/public/shop/images/${r.id}`, url: `/api/public/shop/images/${r.id}?size=full` })) };
  }

  /** Units + prices, cover photo and stock flags for product rows (raw SQL rows). */
  private async decorate(rows: any[], level: PriceLevel, customerId: string | null = null, withSku = false) {
    const ids = rows.map((r) => r.id as string);
    if (!ids.length) return [];
    const [packs, images, stock, favs, variants] = await Promise.all([
      this.prisma.productPackagingUnit.findMany({ where: { productId: { in: ids } }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.$queryRaw<{ product_id: string; id: string }[]>`
        SELECT DISTINCT ON (product_id) product_id, id FROM product_images WHERE product_id = ANY(${ids}::text[])
        ORDER BY product_id, is_cover DESC, sort_order, created_at, id`,
      this.stockOf(ids, rows.filter((r) => r.is_bundle).map((r) => r.id)),
      customerId
        ? this.prisma.customerFavoriteProduct.findMany({ where: { customerId, productId: { in: ids } }, select: { productId: true } })
        : Promise.resolve([] as { productId: string }[]),
      // colour / pattern options (docs/product-variant-options.md)
      this.prisma.product.findMany({ where: { id: { in: ids }, NOT: { variantOptions: { isEmpty: true } } }, select: { id: true, variantOptions: true } }),
    ]);
    const favSet = new Set(favs.map((f) => f.productId));
    const variantsOf = new Map(variants.map((v) => [v.id, v.variantOptions]));
    const packsOf = new Map<string, typeof packs>();
    for (const u of packs) packsOf.set(u.productId, [...(packsOf.get(u.productId) || []), u]);
    const imageOf = new Map(images.map((i) => [i.product_id, i.id]));
    return rows.map((r) => {
      const units = shopUnits(
        { basePrice: r.base_price, priceLevel1: r.price_level_1, priceLevel2: r.price_level_2, priceLevel3: r.price_level_3, priceLevel4: r.price_level_4, priceLevel5: r.price_level_5, unit: r.unit },
        (packsOf.get(r.id) || []).map((u) => ({ id: u.id, name: u.name, qtyPerPrev: u.qtyPerPrev, priceLevel1: u.priceLevel1, priceLevel2: u.priceLevel2, priceLevel3: u.priceLevel3, priceLevel4: u.priceLevel4, priceLevel5: u.priceLevel5 })),
        level,
      );
      const qty = stock.get(r.id) || 0;
      const img = imageOf.get(r.id);
      return {
        id: r.id as string,
        name: r.name as string,
        ...(withSku && r.sku ? { sku: r.sku as string } : {}),
        categoryId: (r.category_id as string | null) || 'none',
        imageUrl: img ? `/api/public/shop/images/${img}` : null,
        // levelPrice (members only): false = this unit has no price at the member's level, the retail price is shown
        units: units.map((u) => ({ id: u.id, name: u.name, price: u.price, inStock: qty >= u.factor, ...(level > 1 ? { levelPrice: u.atLevel } : {}) })),
        inStock: units.some((u) => qty >= u.factor),
        ...(variantsOf.get(r.id)?.length ? { variantOptions: variantsOf.get(r.id) } : {}),
        // linked members only: ♥ state; "สั่งบ่อย" view: how many bills / orders contained it
        ...(customerId ? { favorite: favSet.has(r.id) } : {}),
        ...(r.bought != null ? { boughtCount: Number(r.bought) } : {}),
      };
    });
  }

  /** Stock in base units (bundles: complete sets of their parts). Never sent to customers. */
  private async stockOf(ids: string[], bundleIds: string[]): Promise<Map<string, number>> {
    const parts = bundleIds.length
      ? await this.prisma.productBundleItem.findMany({ where: { bundleProductId: { in: bundleIds } }, select: { bundleProductId: true, childProductId: true, quantity: true } })
      : [];
    const all = [...new Set([...ids, ...parts.map((p) => p.childProductId)])];
    const sums = await this.prisma.$queryRaw<{ product_id: string; q: string }[]>`
      SELECT product_id, SUM(quantity_remaining)::text AS q FROM stock_batches WHERE product_id = ANY(${all}::text[]) GROUP BY product_id`;
    const of = new Map(sums.map((s) => [s.product_id, Number(s.q) || 0]));
    const out = new Map<string, number>();
    for (const id of ids) out.set(id, of.get(id) || 0);
    const byBundle = new Map<string, typeof parts>();
    for (const p of parts) byBundle.set(p.bundleProductId, [...(byBundle.get(p.bundleProductId) || []), p]);
    for (const [bid, list] of byBundle) {
      out.set(bid, Math.min(...list.map((p) => Math.floor((of.get(p.childProductId) || 0) / (Number(p.quantity) || 1) + 1e-9))));
    }
    return out;
  }

  async image(ctx: PublicCtx, id: string, size?: string) {
    this.hitPicture(ctx);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const owner = await this.prisma.productImage.findUnique({ where: { id }, select: { product: { select: { isActive: true, isService: true, showOnline: true } } } });
    if (!owner?.product.isActive || owner.product.isService || !owner.product.showOnline) return null;
    // the grid shows the small thumbnail; the zoom viewer asks for the full photo
    return this.products.getImage(id, size === 'full' ? 'full' : 'thumb');
  }

  // ───────────────────────── customer orders ─────────────────────────

  /** Price every requested line on the server (client prices are never used). */
  private async priceLines(db: Prisma.TransactionClient | PrismaService, raw: unknown, level: PriceLevel, opts: { requireStock: boolean; maxLines?: number; staff?: boolean }) {
    if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException('ตะกร้าว่าง');
    const maxLines = opts.maxLines ?? ONLINE_LIMITS.maxLines;
    if (raw.length > maxLines) throw new BadRequestException(`สั่งได้ไม่เกิน ${maxLines} รายการต่อครั้ง`);
    const wanted = raw.map((l: any) => {
      const qty = Number(l?.quantity);
      if (typeof l?.productId !== 'string' || !Number.isInteger(qty) || qty < 1 || qty > ONLINE_LIMITS.maxQtyPerLine) throw new BadRequestException('จำนวนสินค้าไม่ถูกต้อง');
      // colour / pattern picks of the line (checked below against the product's options; docs/product-variant-options.md)
      const picks: unknown[] = Array.isArray(l?.variantPicks) ? l.variantPicks.slice(0, 50) : [];
      // the customer's note on the line (docs/online-shop-line-note.md)
      return { productId: l.productId.slice(0, 64), unitId: typeof l?.unitId === 'string' && l.unitId ? l.unitId.slice(0, 64) : null, quantity: qty, picks, note: cleanLineNote(l?.note) };
    });
    // a cart line of a product deleted with a replacement is offered as the replacement (base unit)
    const replaced = await replacementMap(db, wanted.map((w) => w.productId));
    for (const w of wanted) {
      const to = replaced.get(w.productId);
      if (to) {
        w.productId = to;
        w.unitId = null;
      }
    }
    const ids = [...new Set(wanted.map((w) => w.productId))];
    const rows = await db.$queryRaw<any[]>`
      SELECT p.id, p.name, p.unit, p.base_price::text, p.price_level_1::text, p.price_level_2::text, p.price_level_3::text,
             p.price_level_4::text, p.price_level_5::text, p.is_bundle, p.is_active, p.is_service, p.show_online,
             COALESCE(p.variant_options, ARRAY[]::text[]) AS variant_options
      FROM products p WHERE p.id = ANY(${ids}::text[])`;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const packs = await db.productPackagingUnit.findMany({ where: { productId: { in: ids } }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    const stock = opts.requireStock ? await this.stockOf(ids, rows.filter((r) => r.is_bundle).map((r) => r.id)) : null;
    const merged = new Map<string, { productId: string; productName: string; unitId: string | null; unitName: string; factor: number; quantity: number; unitPrice: number; picks: unknown[]; options: string[]; notes: string[] }>();
    for (const w of wanted) {
      const p = byId.get(w.productId);
      // a product the owner took off the LINE shop can no longer be ordered there; staff editing an order still can
      if (!p || !p.is_active || p.is_service || (!opts.staff && !p.show_online)) throw new BadRequestException('มีสินค้าที่ร้านไม่ได้ขายแล้ว กรุณาลบออกจากตะกร้า');
      const units = shopUnits(
        { basePrice: p.base_price, priceLevel1: p.price_level_1, priceLevel2: p.price_level_2, priceLevel3: p.price_level_3, priceLevel4: p.price_level_4, priceLevel5: p.price_level_5, unit: p.unit },
        packs.filter((u) => u.productId === p.id).map((u) => ({ id: u.id, name: u.name, qtyPerPrev: u.qtyPerPrev, priceLevel1: u.priceLevel1, priceLevel2: u.priceLevel2, priceLevel3: u.priceLevel3, priceLevel4: u.priceLevel4, priceLevel5: u.priceLevel5 })),
        level,
      );
      const unit = units.find((u) => u.id === w.unitId);
      if (!unit) throw new BadRequestException(`หน่วยของ "${p.name}" เปลี่ยนแล้ว กรุณาเลือกใหม่`);
      if (stock && (stock.get(p.id) || 0) < unit.factor) throw new BadRequestException(`"${p.name}" (${unit.name}) หมดแล้ว กรุณาลบออกจากตะกร้า`);
      const key = `${p.id}|${unit.id ?? ''}`;
      const prev = merged.get(key);
      const options: string[] = Array.isArray(p.variant_options) ? p.variant_options : [];
      // each cart line's picks are first fitted to that line, so merging two lines keeps both lines' colours
      const linePicks = normalizeVariantPicks(w.picks, options, w.quantity);
      if (prev) {
        prev.quantity = Math.min(ONLINE_LIMITS.maxQtyPerLine, prev.quantity + w.quantity);
        prev.picks.push(...linePicks);
        prev.notes.push(w.note);
      } else merged.set(key, { productId: p.id, productName: p.name, unitId: unit.id, unitName: unit.name, factor: unit.factor, quantity: w.quantity, unitPrice: unit.price, picks: linePicks, options, notes: [w.note] });
    }
    // picks: only the product's options, never more than the line; none = mixed (column left NULL)
    // note: each different note of the merged cart lines once; none = NULL
    return [...merged.values()].map(({ picks, options, notes, ...l }) => ({ ...l, variantPicks: variantPicksOrNull(picks, options, l.quantity), note: mergeLineNotes(notes) || null }));
  }

  /**
   * Cart check before ordering: current prices at the visitor's level, unavailable lines flagged (no exception),
   * delivery fee for the chosen way. Same pricing as placeOrder.
   */
  async quote(ctx: PublicCtx, body: any) {
    this.hit(ctx);
    await this.requireOpen();
    const raw: any[] = Array.isArray(body?.items) ? body.items.slice(0, ONLINE_LIMITS.maxLines) : [];
    const who = await this.levelOf(ctx.session);
    const lines: { productId: string; unitId: string | null; ok: boolean; name?: string; unitName?: string; quantity: number; unitPrice: number; total: number; problem: string | null }[] = [];
    for (const it of raw) {
      try {
        const [l] = await this.priceLines(this.prisma, [it], who.level, { requireStock: true });
        lines.push({ productId: l.productId, unitId: l.unitId, ok: true, name: l.productName, unitName: l.unitName, quantity: l.quantity, unitPrice: l.unitPrice, total: onlineLineTotal(l), problem: null });
      } catch (e: any) {
        lines.push({ productId: String(it?.productId || ''), unitId: it?.unitId ?? null, ok: false, quantity: Number(it?.quantity) || 0, unitPrice: 0, total: 0, problem: String(e?.response?.message || e?.message || 'สั่งไม่ได้') });
      }
    }
    const fulfillment: Fulfillment = body?.fulfillment === 'DELIVERY' ? 'DELIVERY' : 'PICKUP';
    const fee = deliveryFeeFor(fulfillment, who.fee);
    const totals = onlineOrderTotals(lines.filter((l) => l.ok), fee);
    return { lines, ...totals, fulfillment, level: who.level };
  }

  async placeOrder(ctx: PublicCtx, body: any) {
    const s = this.requireSession(ctx);
    // placed orders per LINE account / address (failed attempts only count towards the general limit)
    this.hit(ctx);
    if (!this.orderIpLimiter.allowed(ctx.ip) || !this.orderUserLimiter.allowed(s.sub)) throw new TooMany('สั่งบ่อยเกินไป กรุณารอสักครู่');
    const c = await this.requireOpen();
    const fulfillment: Fulfillment = body?.fulfillment === 'DELIVERY' ? 'DELIVERY' : body?.fulfillment === 'PICKUP' ? 'PICKUP' : (null as any);
    if (!fulfillment) throw new BadRequestException('กรุณาเลือกรับเองที่ร้าน หรือให้ร้านไปส่ง');
    if (fulfillment === 'PICKUP' && !c.allowPickup) throw new BadRequestException('ร้านไม่เปิดให้รับเองที่ร้าน');
    if (fulfillment === 'DELIVERY' && !c.allowDelivery) throw new BadRequestException('ร้านไม่เปิดบริการส่งของ');
    const contactName = text(body?.contactName, ONLINE_LIMITS.nameMax);
    if (!contactName) throw new BadRequestException('กรุณากรอกชื่อ');
    const contactPhone = normalizeThaiPhone(body?.contactPhone);
    if (!contactPhone) throw new BadRequestException('กรุณากรอกเบอร์โทรให้ถูกต้อง (ตัวเลข 9-10 หลัก)');
    const address = text(body?.address, ONLINE_LIMITS.addressMax);
    if (fulfillment === 'DELIVERY' && address.length < 5) throw new BadRequestException('กรุณากรอกที่อยู่สำหรับส่งของ');
    const note = text(body?.note, ONLINE_LIMITS.noteMax);
    const open = await this.prisma.onlineOrder.count({ where: { lineUserId: s.sub, status: 'NEW' } });
    if (open >= ONLINE_LIMITS.maxOpenOrders) throw new BadRequestException(`มีออเดอร์รอร้านยืนยันอยู่ ${open} รายการแล้ว กรุณารอร้านยืนยันก่อน`);
    const who = await this.levelOf(s);
    const order = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const lines = await this.priceLines(tx, body?.items, who.level, { requireStock: true });
      const fee = deliveryFeeFor(fulfillment, who.fee);
      const totals = onlineOrderTotals(lines, fee);
      if (totals.total > ONLINE_LIMITS.maxTotal) throw new BadRequestException(`ยอดสั่งออนไลน์ต่อครั้งไม่เกิน ฿${ONLINE_LIMITS.maxTotal.toLocaleString('th-TH')} กรุณาติดต่อร้าน`);
      const orderNo = await this.nextOrderNo(tx);
      return tx.onlineOrder.create({
        data: {
          orderNo, lineUserId: s.sub, customerId: who.customerId, priceLevel: who.level, fulfillment,
          contactName, contactPhone, address: fulfillment === 'DELIVERY' ? address : address || null, note: note || null,
          subtotal: totals.subtotal, deliveryFee: totals.deliveryFee, totalAmount: totals.total,
          items: { create: lines.map((l, i) => ({ ...l, total: onlineLineTotal(l), sortOrder: i })) },
        },
        include: { items: { orderBy: { sortOrder: 'asc' } } },
      });
    }, { timeout: 15000 });
    this.orderIpLimiter.take(ctx.ip);
    this.orderUserLimiter.take(s.sub);
    // remember the contact for next time
    await this.prisma.shopVisitor.update({ where: { lineUserId: s.sub }, data: { contactName, contactPhone, address: address || undefined } }).catch(() => undefined);
    void this.notify(order.id, 'NEW');
    // staff LINE group: alert now, reminders every 10 min while nobody accepts / claims it (line-staff.service.ts)
    await this.staffAlerts.orderPlaced(order.id).catch((e) => this.log.warn(`staff alert: ${e?.message || e}`));
    return this.customerView(order);
  }

  private async nextOrderNo(tx: Prisma.TransactionClient) {
    // WB<YYMM>-<NNNN> (docs/document-numbers.md); old orders keep WEB-YYMMDD-NNN
    return nextDocNumber(tx, 'ONLINE_ORDER');
  }

  /** What the customer may see of an order (no staff ids, no cost). */
  private async customerView(o: any, withPayment = false) {
    const fee = o.deliveryFee === null || o.deliveryFee === undefined ? null : money(o.deliveryFee);
    const status = o.status as OnlineOrderStatus;
    const base = {
      id: o.id, orderNo: o.orderNo, status, statusLabel: status === 'READY' ? 'จัดของเสร็จ' : ONLINE_STATUS_LABELS[status], fulfillment: o.fulfillment,
      contactName: o.contactName, contactPhone: o.contactPhone, address: o.address, note: o.note,
      subtotal: money(o.subtotal), deliveryFee: fee, feePending: fee === null, totalAmount: money(o.totalAmount),
      rejectReason: o.rejectReason, paid: !!o.paidAt, createdAt: o.createdAt, updatedAt: o.updatedAt,
      items: (o.items || []).map((i: any) => ({ productId: i.productId, name: i.productName, unitName: i.unitName, quantity: Number(i.quantity), unitPrice: money(i.unitPrice), discountText: orderLineDiscountText(i.discountType, i.discountValue), total: money(i.total), ...variantView(i.variantPicks), ...lineNoteView(i.note) })),
    };
    if (!withPayment) return base;
    return { ...base, payment: PAYABLE.includes(status) && !o.paidAt && fee !== null ? await this.paymentFor(money(o.totalAmount)) : null };
  }

  /** PromptPay of the default (else first) bank account with an ID, for an amount; null when none. */
  private async paymentFor(amount: number) {
    if (!isValidPromptPayAmount(amount)) return null;
    const accs = await this.prisma.bankAccount.findMany({ where: { promptpayId: { not: null }, OR: [{ moneyAccount: null }, { moneyAccount: { isActive: true } }] }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }], take: 1 });
    const a = accs[0];
    if (!a?.promptpayType || !a.promptpayId) return null;
    const n = normalizePromptPayId(a.promptpayType, a.promptpayId);
    if (!n.ok) return null;
    return {
      amount,
      payload: buildPromptPayPayload(a.promptpayType as PromptPayIdType, n.id, amount),
      accountName: a.accountName,
      bankName: a.bankName,
      maskedId: maskPromptPayId(a.promptpayType as PromptPayIdType, n.id),
    };
  }

  async myOrders(ctx: PublicCtx) {
    this.hit(ctx);
    const s = this.requireSession(ctx);
    const rows = await this.prisma.onlineOrder.findMany({ where: { lineUserId: s.sub }, orderBy: { createdAt: 'desc' }, take: 50, include: { items: { orderBy: { sortOrder: 'asc' } } } });
    return Promise.all(rows.map((r) => this.customerView(r)));
  }

  async myOrder(ctx: PublicCtx, id: string) {
    this.hit(ctx);
    const s = this.requireSession(ctx);
    const o = await this.prisma.onlineOrder.findUnique({ where: { id: String(id).slice(0, 64) }, include: { items: { orderBy: { sortOrder: 'asc' } } } });
    if (!o || o.lineUserId !== s.sub) throw new NotFoundException('ไม่พบออเดอร์');
    return this.customerView(o, true);
  }

  async cancelMine(ctx: PublicCtx, id: string) {
    this.hit(ctx);
    const s = this.requireSession(ctx);
    const r = await this.prisma.onlineOrder.updateMany({ where: { id: String(id).slice(0, 64), lineUserId: s.sub, status: 'NEW', claimedById: null }, data: { status: 'CANCELLED', cancelledAt: new Date(), rejectReason: 'ลูกค้ายกเลิกเอง' } });
    if (!r.count) throw new BadRequestException('ยกเลิกไม่ได้ ร้านรับออเดอร์หรือกำลังจัดของแล้ว กรุณาโทรหาร้าน');
    return this.myOrder(ctx, id);
  }

  async requestLink(ctx: PublicCtx, body: any) {
    const s = this.requireSession(ctx);
    if (!this.linkLimiter.take(s.sub) || !this.linkLimiter.take('ip:' + ctx.ip)) throw new TooMany();
    await this.requireOpen();
    const phone = normalizeThaiPhone(body?.phone);
    if (!phone) throw new BadRequestException('กรุณากรอกเบอร์โทรที่ให้ร้านไว้ (ตัวเลข 9-10 หลัก)');
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: s.sub } });
    if (v?.customerId) throw new BadRequestException('บัญชี LINE นี้ผูกกับสมาชิกแล้ว');
    await this.prisma.$transaction([
      this.prisma.lineLinkRequest.updateMany({ where: { lineUserId: s.sub, status: 'PENDING' }, data: { status: 'REJECTED', note: 'ลูกค้าส่งคำขอใหม่', decidedAt: new Date() } }),
      this.prisma.lineLinkRequest.create({ data: { lineUserId: s.sub, displayName: v?.displayName || s.n || null, phone } }),
    ]);
    return this.me(ctx);
  }

  /** PromptPay QR PNG for LINE image messages (signed link: order id + amount). */
  async qrImage(orderId: string, amountText: string, sig: string): Promise<Buffer | null> {
    const amount = Number(amountText);
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !isValidPromptPayAmount(amount) || typeof sig !== 'string' || !safeEqual(sig, signValue(`qr|${orderId}|${amount.toFixed(2)}`))) return null;
    const o = await this.prisma.onlineOrder.findUnique({ where: { id: orderId }, select: { status: true, paidAt: true } });
    if (!o || !PAYABLE.includes(o.status as OnlineOrderStatus) || o.paidAt) return null;
    const p = await this.paymentFor(amount);
    return p ? qrPng(p.payload) : null;
  }

  // ───────────────────────── LINE notifications ─────────────────────────

  private async notify(orderId: string, kind: OnlineOrderStatus) {
    try {
      const o = await this.prisma.onlineOrder.findUnique({ where: { id: orderId }, include: { items: true } });
      // back-office orders (บิลสั่งของ) have no LINE account: nothing to tell
      if (!o || !o.lineUserId) return;
      if (kind === 'DONE' && o.status !== 'DONE') return; // the payment transaction did not commit
      if (kind === 'READY' && o.status !== 'READY') return; // changed again in between (edited -> re-pick)
      const c = await this.line.config();
      const store = (await this.prisma.storeSettings.findFirst({ select: { storeName: true } }))?.storeName || 'ร้าน';
      const base = c.publicBaseUrl && /^https:\/\//.test(c.publicBaseUrl) ? c.publicBaseUrl.replace(/\/+$/, '') : null; // QR image host
      const orderUrl = shopLink(c, `/orders/${o.id}`);
      const link = orderUrl ? `\nดูออเดอร์: ${orderUrl}` : '';
      const fee = o.deliveryFee === null ? null : money(o.deliveryFee);
      const how = o.fulfillment === 'PICKUP' ? 'รับเองที่ร้าน' : 'ร้านไปส่ง';
      const msgs: LineMessage[] = [];
      if (kind === 'NEW') {
        msgs.push({ type: 'text', text: `${store} ได้รับออเดอร์ ${o.orderNo} แล้ว\n${o.items.length} รายการ ยอดสินค้า ฿${fmt(money(o.subtotal))}\n${how}${o.fulfillment === 'DELIVERY' ? ` ค่าส่ง: ${fee === null ? 'ร้านจะแจ้ง' : '฿' + fmt(fee)}` : ''}\nร้านจะยืนยันให้เร็วที่สุด${link}` });
      } else if (kind === 'ACCEPTED') {
        const total = money(o.totalAmount);
        const pay = await this.paymentFor(total);
        msgs.push({ type: 'text', text: `${store} ยืนยันออเดอร์ ${o.orderNo} แล้ว\nยอดที่ต้องชำระ ฿${fmt(total)}${o.fulfillment === 'DELIVERY' ? ` (รวมค่าส่ง ฿${fmt(fee ?? 0)})` : ''}\n${how}${pay ? '\nโอนผ่านพร้อมเพย์ด้วย QR ด้านล่างได้เลย (ยอดเงินตั้งไว้แล้ว) หรือชำระที่ร้าน' : '\nชำระเงินที่ร้าน หรือตามที่ร้านแจ้ง'}${link}` });
        if (pay && base) {
          const url = `${base}/api/public/shop/qr/${o.id}.png?a=${total.toFixed(2)}&s=${signValue(`qr|${o.id}|${total.toFixed(2)}`)}`;
          msgs.push({ type: 'image', originalContentUrl: url, previewImageUrl: url });
        }
      } else if (kind === 'CANCELLED') {
        msgs.push({ type: 'text', text: `ขออภัย ${store} ยกเลิกออเดอร์ ${o.orderNo}${o.rejectReason ? `\nเหตุผล: ${o.rejectReason}` : ''}\nสอบถามร้านได้ทาง LINE นี้` });
      } else if (kind === 'PREPARING') {
        msgs.push({ type: 'text', text: `${store} กำลังจัดของ ออเดอร์ ${o.orderNo}${link}` });
      } else if (kind === 'READY') {
        const unpaid = !o.paidAt;
        msgs.push({
          type: 'text',
          text: o.fulfillment === 'PICKUP'
            ? `${store} จัดของออเดอร์ ${o.orderNo} เสร็จแล้ว ของพร้อมแล้ว มารับที่ร้านได้เลย${unpaid ? `\nยอดชำระ ฿${fmt(money(o.totalAmount))} (ชำระที่ร้าน หรือโอนตาม QR ที่ส่งไปแล้ว)` : ''}${link}`
            : `${store} จัดของออเดอร์ ${o.orderNo} เสร็จแล้ว รอนำไปส่ง${link}`,
        });
      } else if (kind === 'DELIVERING') {
        msgs.push({ type: 'text', text: `${store} กำลังนำของไปส่ง ออเดอร์ ${o.orderNo}${link}` });
      } else if (kind === 'DONE') {
        msgs.push({ type: 'text', text: `ออเดอร์ ${o.orderNo} เรียบร้อยแล้ว ขอบคุณที่อุดหนุน ${store} ครับ/ค่ะ` });
      }
      if (!msgs.length) return;
      const result = await this.line.push(o.lineUserId as string, msgs);
      await this.prisma.onlineOrder.update({ where: { id: o.id }, data: { lineNotice: `${ONLINE_STATUS_LABELS[kind]}: ${result}` } });
    } catch (e: any) {
      this.log.warn(`LINE notice failed: ${e?.message || e}`);
    }
  }

  // ───────────────────────── staff ─────────────────────────

  /** `source` LINE / BACKOFFICE narrows the counts to that menu; without it every order (POS: payable to collect). */
  async counts(q: any = {}) {
    const src = orderSourceOf(q?.source);
    const where: Prisma.OnlineOrderWhereInput = src ? { source: src } : {};
    const [byStatus, links, payable] = await Promise.all([
      this.prisma.onlineOrder.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.lineLinkRequest.count({ where: { status: 'PENDING' } }),
      this.prisma.onlineOrder.count({ where: { ...where, status: { in: PAYABLE }, paidAt: null, deliveryFee: { not: null } } }),
    ]);
    const statuses = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]));
    return { new: statuses.NEW || 0, statuses, linkRequests: links, payable };
  }

  async list(q: any) {
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const limit = Math.max(1, Math.min(100, Math.floor(Number(q?.limit) || 30)));
    const src = orderSourceOf(q?.source);
    const where: Prisma.OnlineOrderWhereInput = src ? { source: src } : {};
    const status = String(q?.status || 'open');
    if (status === 'open') where.status = { in: ['NEW', ...PAYABLE] };
    else if (status === 'payable') Object.assign(where, { status: { in: PAYABLE }, paidAt: null, deliveryFee: { not: null } });
    else if (status !== 'all') {
      if (!(Object.keys(ONLINE_STATUS_LABELS) as string[]).includes(status)) throw new BadRequestException('สถานะไม่ถูกต้อง');
      where.status = status as OnlineOrderStatus;
    }
    const search = text(q?.search, 60);
    if (search) where.OR = [{ orderNo: { contains: search, mode: 'insensitive' } }, { contactName: { contains: search, mode: 'insensitive' } }, { contactPhone: { contains: search.replace(/\D/g, '') || search } }];
    const [rows, total] = await Promise.all([
      this.prisma.onlineOrder.findMany({ where, orderBy: [{ createdAt: status === 'open' || status === 'NEW' ? 'asc' : 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit, include: { customer: { select: { id: true, name: true } }, claimedBy: { select: { id: true, fullName: true, username: true } }, pickedBy: { select: { id: true, fullName: true, username: true } }, _count: { select: { items: true } } } }),
      this.prisma.onlineOrder.count({ where }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id, orderNo: r.orderNo, source: r.source, status: r.status, fulfillment: r.fulfillment, contactName: r.contactName, contactPhone: r.contactPhone,
        customer: r.customer, itemCount: r._count.items, subtotal: money(r.subtotal), deliveryFee: r.deliveryFee === null ? null : money(r.deliveryFee),
        totalAmount: money(r.totalAmount), paid: !!r.paidAt, posOrderId: r.posOrderId, createdAt: r.createdAt,
        claim: claimOf(r), picked: pickedOf(r), pickingPrintCount: r.pickingPrintCount,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async detail(id: string) {
    const o = await this.prisma.onlineOrder.findUnique({
      where: { id },
      include: { items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { sku: true, isActive: true, imageUrl: true, _count: { select: { images: true } } } } } }, customer: { select: { id: true, name: true, phone: true, profile: true } }, claimedBy: { select: { id: true, fullName: true, username: true } }, pickedBy: { select: { id: true, fullName: true, username: true } }, quotation: { select: { id: true, quotationNo: true } } },
    });
    if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
    const visitor = o.lineUserId ? await this.prisma.shopVisitor.findUnique({ where: { lineUserId: o.lineUserId }, select: { displayName: true, customerId: true } }) : null;
    const pos = o.posOrderId ? await this.prisma.order.findUnique({ where: { id: o.posOrderId }, select: { id: true, orderNumber: true, totalAmount: true, status: true } }) : null;
    const c = await this.line.config();
    const p: any = o.customer?.profile || {};
    const memberFee = parseDeliveryFee(p.deliveryFee);
    return {
      id: o.id, orderNo: o.orderNo, source: o.source, quotation: o.quotation, status: o.status, fulfillment: o.fulfillment, priceLevel: o.priceLevel, levelName: levelNames(c.levelNames)[normalizeLevel(o.priceLevel)],
      contactName: o.contactName, contactPhone: o.contactPhone, address: o.address, note: o.note,
      subtotal: money(o.subtotal), deliveryFee: o.deliveryFee === null ? null : money(o.deliveryFee), totalAmount: money(o.totalAmount),
      rejectReason: o.rejectReason, paidAt: o.paidAt, acceptedAt: o.acceptedAt, doneAt: o.doneAt, cancelledAt: o.cancelledAt, createdAt: o.createdAt,
      lineNotice: o.lineNotice, lineName: visitor?.displayName || null, testProfile: !!o.lineUserId?.startsWith('dev-'),
      customer: o.customer ? { id: o.customer.id, name: o.customer.name, phone: o.customer.phone, priceLevel: normalizeLevel(p.priceLevel), deliveryFee: memberFee.ok ? memberFee.value : null } : null,
      visitorLinkedTo: visitor?.customerId || null,
      posOrder: pos ? { id: pos.id, orderNumber: pos.orderNumber, totalAmount: money(pos.totalAmount), status: pos.status } : null,
      nextStatuses: nextStatuses(o.status as OnlineOrderStatus, o.fulfillment as Fulfillment),
      staffAlerts: { count: o.staffAlertCount, nextAt: o.staffAlertNextAt, log: await this.staffAlerts.logs(o.id) },
      claim: claimOf(o), picked: pickedOf(o), posTerminalId: o.posTerminalId, posOpenedAt: o.posOpenedAt, pickingPrintCount: o.pickingPrintCount, pickingPrintedAt: o.pickingPrintedAt,
      items: o.items.map((i) => ({ id: i.id, productId: i.productId, sku: i.product.sku, name: i.productName, unitId: i.unitId, unitName: i.unitName, factor: i.factor, quantity: Number(i.quantity), unitPrice: money(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : money(i.discountValue), discount: onlineLineDiscount({ quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : Number(i.discountValue) }), total: money(i.total), active: i.product.isActive, hasPhoto: !!i.product.imageUrl || i.product._count.images > 0, ...variantView(i.variantPicks), ...lineNoteView(i.note) })),
    };
  }

  /**
   * Staff edits of an order not yet paid: items (product + unit + qty, price typed by staff or the current
   * price at the order's level when omitted), delivery fee, member, contact. Price checks against the price floor
   * / approval rules happen at payment in the POS like any sale.
   */
  private async applyEdits(tx: Prisma.TransactionClient, o: { id: string; priceLevel: number; fulfillment: string; deliveryFee: Prisma.Decimal | null }, body: any) {
    const data: Prisma.OnlineOrderUpdateInput = {};
    let level = normalizeLevel(o.priceLevel);
    if (body?.customerId !== undefined) {
      if (body.customerId === null || body.customerId === '') data.customer = { disconnect: true };
      else {
        const cu = await tx.customer.findUnique({ where: { id: String(body.customerId) }, select: { id: true, profile: true } });
        if (!cu) throw new BadRequestException('ไม่พบลูกค้า');
        data.customer = { connect: { id: cu.id } };
        if (body.usePriceLevel !== false) level = normalizeLevel((cu.profile as any)?.priceLevel);
        data.priceLevel = level;
      }
    }
    if (body?.contactName !== undefined) {
      const n = text(body.contactName, ONLINE_LIMITS.nameMax);
      if (!n) throw new BadRequestException('กรุณากรอกชื่อลูกค้า');
      data.contactName = n;
    }
    if (body?.contactPhone !== undefined) {
      const ph = normalizeThaiPhone(body.contactPhone);
      if (!ph) throw new BadRequestException('เบอร์โทรไม่ถูกต้อง');
      data.contactPhone = ph;
    }
    if (body?.address !== undefined) data.address = text(body.address, ONLINE_LIMITS.addressMax) || null;
    let fulfillment = o.fulfillment;
    if (body?.fulfillment !== undefined) {
      if (body.fulfillment !== 'PICKUP' && body.fulfillment !== 'DELIVERY') throw new BadRequestException('วิธีรับของไม่ถูกต้อง');
      fulfillment = body.fulfillment;
      data.fulfillment = fulfillment as Fulfillment;
    }
    let fee: number | null = o.deliveryFee === null ? null : money(o.deliveryFee);
    if (body?.deliveryFee !== undefined) {
      const f = parseDeliveryFee(body.deliveryFee);
      if (!f.ok) throw new BadRequestException(f.error);
      fee = f.value;
    }
    if (fulfillment === 'PICKUP') fee = 0;
    let lines: { productId: string; productName: string; unitId: string | null; unitName: string; factor: number; quantity: number; unitPrice: number; discountType: string | null; discountValue: number | null; variantPicks?: Prisma.InputJsonValue; note?: string | null }[] | null = null;
    if (body?.items !== undefined) {
      lines = await this.staffLines(tx, body.items, level);
      await tx.onlineOrderItem.deleteMany({ where: { onlineOrderId: o.id } });
      await tx.onlineOrderItem.createMany({ data: lines.map((l, i) => ({ ...l, onlineOrderId: o.id, total: onlineLineTotal(l), sortOrder: i })) });
    }
    const current = lines ?? (await tx.onlineOrderItem.findMany({ where: { onlineOrderId: o.id } })).map((i) => ({ quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : Number(i.discountValue) }));
    const totals = onlineOrderTotals(current, fee);
    data.subtotal = totals.subtotal;
    data.deliveryFee = totals.deliveryFee;
    data.totalAmount = totals.total;
    if (body?.note !== undefined) data.note = text(body.note, ONLINE_LIMITS.noteMax) || null;
    await tx.onlineOrder.update({ where: { id: o.id }, data });
    return totals;
  }

  /**
   * Lines priced by staff (order edits, quotations, back-office orders): product + unit + whole quantity; the price
   * typed by staff, or the unit's current price at `level` when omitted. Not for sale: service lines, inactive
   * products (same rules as the shop). Stock is not checked (staff may sell to order).
   */
  async staffLines(db: Prisma.TransactionClient | PrismaService, raw: unknown, level: PriceLevel) {
    const priced = await this.priceLines(db, raw, level, { requireStock: false, maxLines: STAFF_MAX_LINES, staff: true });
    const typed = new Map<string, number>();
    const discounts = new Map<string, { type: unknown; value: unknown }>();
    for (const it of Array.isArray(raw) ? raw : []) {
      const key = `${it?.productId}|${it?.unitId || ''}`;
      if (it?.discountType !== undefined) discounts.set(key, { type: it.discountType, value: it.discountValue });
      if (it?.unitPrice === undefined || it.unitPrice === null || it.unitPrice === '') continue;
      const pr = Number(it.unitPrice);
      if (!Number.isFinite(pr) || pr < 0 || pr > 1_000_000 || Math.abs(pr * 100 - Math.round(pr * 100)) > 1e-6) throw new BadRequestException('ราคาต่อหน่วยไม่ถูกต้อง');
      typed.set(key, pr);
    }
    return priced.map((l) => {
      const key = `${l.productId}|${l.unitId ?? ''}`;
      const unitPrice = typed.get(key) ?? l.unitPrice;
      // Line discount (POS rule, shared/src/online-shop.ts): checked against the line's final unit price
      const d = discounts.get(key);
      const c = checkOrderLineDiscount(d?.type ?? null, d?.value ?? null, unitPrice);
      if (!c.ok) throw new BadRequestException(`${l.productName}: ${c.error}`);
      return { ...l, unitPrice, discountType: c.type, discountValue: c.value };
    });
  }

  /**
   * บิลสั่งของ keyed in the back office (owner 2026-12-11; directly or from a quotation): an order with source
   * BACKOFFICE, no LINE account, accepted at once (staff agreed the prices with the customer), then the same steps
   * as a LINE order: picking slip, picking check, จัดของเสร็จ, payment in the POS. No LINE messages.
   */
  async createBackofficeOrder(tx: Prisma.TransactionClient, body: any, user: StaffUser, opts: { quotationId?: string } = {}) {
    const input = await this.backofficeInput(tx, body);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
    const lines = await this.staffLines(tx, body?.items, input.level);
    if (!lines.length) throw new BadRequestException('ออเดอร์ต้องมีสินค้า');
    const totals = onlineOrderTotals(lines, input.fee);
    const orderNo = await nextDocNumber(tx, 'BACKOFFICE_ORDER');
    const now = new Date();
    return tx.onlineOrder.create({
      data: {
        orderNo, source: 'BACKOFFICE', lineUserId: null, customerId: input.customerId, priceLevel: input.level, fulfillment: input.fulfillment,
        contactName: input.contactName, contactPhone: input.contactPhone, address: input.address, note: input.note,
        subtotal: totals.subtotal, deliveryFee: totals.deliveryFee, totalAmount: totals.total,
        status: 'ACCEPTED', acceptedAt: now, acceptedById: user?.id || null, quotationId: opts.quotationId ?? null,
        items: { create: lines.map((l, i) => ({ ...l, total: onlineLineTotal(l), sortOrder: i })) },
      },
      select: { id: true, orderNo: true },
    });
  }

  async addBackofficeOrder(body: any, user: StaffUser) {
    const o = await this.prisma.$transaction((tx) => this.createBackofficeOrder(tx, body, user), { timeout: 15000 });
    return this.detail(o.id);
  }

  /** Customer / contact / delivery part of a back-office order or quotation (shared with quotations.service.ts). */
  async backofficeInput(db: Prisma.TransactionClient | PrismaService, body: any) {
    let customerId: string | null = null;
    let level: PriceLevel = normalizeLevel(body?.priceLevel);
    let customer: { name: string; phone: string | null; address: string | null } | null = null;
    if (body?.customerId) {
      const cu = await db.customer.findUnique({ where: { id: String(body.customerId) }, select: { id: true, name: true, phone: true, address: true, profile: true } });
      if (!cu) throw new BadRequestException('ไม่พบลูกค้า');
      customerId = cu.id;
      level = normalizeLevel((cu.profile as any)?.priceLevel);
      customer = cu;
    }
    const contactName = text(body?.contactName, ONLINE_LIMITS.nameMax) || customer?.name || '';
    if (!contactName) throw new BadRequestException('กรุณาระบุชื่อลูกค้า');
    const rawPhone = text(body?.contactPhone, 30) || customer?.phone || '';
    const contactPhone = rawPhone ? normalizeThaiPhone(rawPhone) || rawPhone.replace(/[^0-9+\-\s]/g, '').slice(0, 20) : '';
    const fulfillment: Fulfillment = body?.fulfillment === 'DELIVERY' ? 'DELIVERY' : 'PICKUP';
    const address = text(body?.address, ONLINE_LIMITS.addressMax) || (fulfillment === 'DELIVERY' ? customer?.address || '' : '');
    let fee = 0;
    if (fulfillment === 'DELIVERY') {
      const f = parseDeliveryFee(body?.deliveryFee ?? 0);
      if (!f.ok) throw new BadRequestException(f.error);
      fee = f.value ?? 0;
    }
    return { customerId, level, contactName, contactPhone, fulfillment, address: address || null, note: text(body?.note, ONLINE_LIMITS.noteMax) || null, fee };
  }

  /** Order to change: status allowed, not paid, and claimed by the caller (claimed now when nobody holds it). */
  private async loadEditable(tx: Prisma.TransactionClient, id: string, allowed: OnlineOrderStatus[], user: StaffUser) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
    const o = await tx.onlineOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
    if (!allowed.includes(o.status as OnlineOrderStatus)) throw new BadRequestException(`ออเดอร์นี้อยู่ในสถานะ "${ONLINE_STATUS_LABELS[o.status as OnlineOrderStatus]}" แก้ไขไม่ได้`);
    if (o.posOrderId) throw new BadRequestException('ออเดอร์นี้ชำระเงินแล้ว แก้ไขไม่ได้');
    await ensureClaim(tx, id, user);
    return o;
  }

  // ───────────────────────── claim lock (online-order-claim.ts) ─────────────────────────

  /** "รับจัดออเดอร์นี้": claim for the caller; ADMIN / MANAGER with takeover=true take it from someone else (audited). */
  async claim(id: string, body: any, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      if (await tryClaim(tx, id, user.id)) return;
      if (body?.takeover !== true) await claimRefusal(tx, id, user);
      if (!isManager(user)) throw new ForbiddenException('เฉพาะผู้ดูแลหรือผู้จัดการเท่านั้นที่ปลดล็อก/โอนออเดอร์ได้');
      const o = await tx.onlineOrder.findUnique({ where: { id }, include: { claimedBy: { select: { fullName: true, username: true } } } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!(CLAIMABLE as readonly string[]).includes(o.status)) throw new BadRequestException(`ออเดอร์ ${o.orderNo} ปิดแล้ว`);
      const now = new Date();
      // conditional on the holder we saw: a release / another takeover in between makes this change nothing
      const n = await tx.$executeRaw`UPDATE "online_orders" SET "claimed_by_id" = ${user.id}, "claimed_at" = ${now}, "updated_at" = ${now}
        WHERE "id" = ${id} AND "claimed_by_id" IS NOT DISTINCT FROM ${o.claimedById}`;
      if (!n) throw new ConflictException('ออเดอร์นี้เพิ่งเปลี่ยนผู้จัด กรุณาลองใหม่');
      await tx.auditLog.create({
        data: {
          userId: user.id, action: 'ONLINE_ORDER_TAKEOVER', entity: 'OnlineOrder', entityId: id,
          details: { orderNo: o.orderNo, fromUserId: o.claimedById, fromName: o.claimedBy?.fullName || o.claimedBy?.username || null, fromSince: o.claimedAt, toUserId: user.id, toName: user.fullName || user.username || null },
        },
      });
    });
    return this.detail(id);
  }

  /** "ปล่อยงาน": the holder gives the order back (ADMIN / MANAGER may release anyone's, audited). */
  async release(id: string, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      const o = await tx.onlineOrder.findUnique({ where: { id }, include: { claimedBy: { select: { fullName: true, username: true } } } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!o.claimedById) return;
      const mine = o.claimedById === user.id;
      if (!mine && !isManager(user)) await claimRefusal(tx, id, user);
      const now = new Date();
      await tx.$executeRaw`UPDATE "online_orders" SET "claimed_by_id" = NULL, "claimed_at" = NULL, "updated_at" = ${now}
        WHERE "id" = ${id} AND "claimed_by_id" = ${o.claimedById}`;
      if (!mine) {
        await tx.auditLog.create({
          data: { userId: user.id, action: 'ONLINE_ORDER_RELEASE', entity: 'OnlineOrder', entityId: id, details: { orderNo: o.orderNo, fromUserId: o.claimedById, fromName: o.claimedBy?.fullName || o.claimedBy?.username || null } },
        });
      }
    });
    return this.detail(id);
  }

  /**
   * Picking slip (ใบจัดของ) of an online order: claims it, counts the print (2nd+ = reprint) and returns what
   * the slip shows: names, units, quantities, bundle parts, customer / delivery. No prices.
   */
  async pickingSlip(id: string, user: StaffUser) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      await ensureClaim(tx, id, user);
      const o = await tx.onlineOrder.update({
        where: { id },
        data: { pickingPrintCount: { increment: 1 }, pickingPrintedAt: new Date() },
        include: {
          customer: { select: { name: true } },
          items: {
            orderBy: { sortOrder: 'asc' },
            include: { product: { select: { name: true, unit: true, isService: true, isBundle: true, bundleItems: { include: { childProduct: { select: { name: true, unit: true } } } } } } },
          },
        },
      });
      return {
        orderNo: o.orderNo,
        createdAt: o.createdAt,
        customerName: o.customer?.name || o.contactName,
        contactName: o.contactName,
        phone: o.contactPhone,
        address: o.fulfillment === 'DELIVERY' ? o.address : null,
        fulfillment: o.fulfillment,
        note: o.note,
        reprint: o.pickingPrintCount > 1,
        printCount: o.pickingPrintCount,
        items: o.items
          .filter((i) => !i.product.isService)
          .map((i) => ({
            name: i.productName,
            unitName: i.unitName,
            quantity: Number(i.quantity),
            ...slipNote(i.variantPicks, Number(i.quantity), i.note),
            parts: i.product.isBundle
              ? i.product.bundleItems.map((b) => ({ name: b.childProduct.name, unitName: b.childProduct.unit || 'ชิ้น', quantity: Number(b.quantity) * Number(i.quantity) * (i.factor || 1) }))
              : [],
          })),
      };
    }, { timeout: 15000 });
  }

  /**
   * บิลส่งของ (delivery note, docs/pos-member-picker.md): the order's agreed lines, prices, delivery fee and total,
   * for delivering the goods / collecting the money before the payment. Read only: no claim, no status change, no
   * document number; `printCount` = delivery notes printed so far (audit log PRINT_DELIVERY_NOTE).
   */
  async deliveryNote(id: string) {
    const o = await this.prisma.onlineOrder.findUnique({
      where: { id },
      include: {
        customer: { select: { name: true, phone: true, address: true } },
        items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { isService: true } } } },
      },
    });
    if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
    const printCount = await this.prisma.auditLog.count({ where: { entity: 'OnlineOrder', entityId: id, action: 'PRINT_DELIVERY_NOTE' } });
    const fee = o.deliveryFee === null ? null : money(o.deliveryFee);
    const lines = o.items.map((i) => ({
      name: i.productName,
      unitName: i.unitName,
      quantity: Number(i.quantity),
      unitPrice: money(i.unitPrice),
      discount: onlineLineDiscount({ quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : Number(i.discountValue) }),
      discountText: orderLineDiscountText(i.discountType, i.discountValue),
      lineTotal: money(i.total),
      isService: i.product.isService === true,
      ...slipNote(i.variantPicks, Number(i.quantity), i.note),
    }));
    return {
      orderNo: o.orderNo,
      createdAt: o.createdAt,
      status: o.status,
      paid: !!o.paidAt,
      fulfillment: o.fulfillment,
      customerName: o.customer?.name || o.contactName,
      contactName: o.contactName,
      phone: o.contactPhone || o.customer?.phone || null,
      address: o.address || o.customer?.address || null,
      note: o.note,
      lines,
      subtotal: money(o.subtotal),
      deliveryFee: fee,
      totalAmount: money(o.totalAmount),
      printCount,
    };
  }

  /** A delivery note of the order was printed: audit row (who, when, the total printed); returns the new count. */
  async recordDeliveryNotePrint(id: string, user: StaffUser, body: any) {
    const o = await this.prisma.onlineOrder.findUnique({ where: { id }, select: { orderNo: true, totalAmount: true } });
    if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
    const format = body?.format === 'a4' ? 'a4' : '80mm';
    await this.prisma.auditLog.create({
      data: { userId: user.id, action: 'PRINT_DELIVERY_NOTE', entity: 'OnlineOrder', entityId: id, details: { orderNo: o.orderNo, totalAmount: money(o.totalAmount), format } },
    });
    const printCount = await this.prisma.auditLog.count({ where: { entity: 'OnlineOrder', entityId: id, action: 'PRINT_DELIVERY_NOTE' } });
    return { printCount };
  }

  /**
   * "จัดของเสร็จ": a picking action (claims the order when nobody holds it, refused while someone else does).
   * Records who picked and when, ends the claim and moves the order to READY ("จัดเสร็จ รอรับเงิน/รอส่ง"); from
   * then on any cashier takes the payment / hands the goods over. Allowed paid or not (a delivery order may be
   * paid by QR before it is picked).
   */
  async markPicked(id: string, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const o = await tx.onlineOrder.findUnique({ where: { id } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (o.status === 'NEW') throw new BadRequestException('ต้องกดรับออเดอร์ก่อนจึงจะกดจัดของเสร็จได้');
      if (!ONLINE_PICKABLE_STATUSES.includes(o.status as OnlineOrderStatus)) throw new BadRequestException(`ออเดอร์นี้อยู่ในสถานะ "${ONLINE_STATUS_LABELS[o.status as OnlineOrderStatus]}" กดจัดของเสร็จไม่ได้`);
      await ensureClaim(tx, id, user);
      await tx.onlineOrder.update({ where: { id }, data: { status: 'READY', pickedAt: new Date(), pickedById: user.id, ...UNCLAIMED } });
    });
    void this.notify(id, 'READY');
    return this.detail(id);
  }

  async update(id: string, body: any, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      const o = await this.loadEditable(tx, id, ['NEW', ...PAYABLE], user);
      await this.applyEdits(tx, o, body);
      // items changed after "จัดของเสร็จ": the goods on the counter no longer match, pick again (editor holds it now)
      if (o.status === 'READY' && Array.isArray(body?.items)) {
        await tx.onlineOrder.update({ where: { id }, data: { status: 'ACCEPTED', pickedAt: null, pickedById: null } });
      }
    }, { timeout: 15000 });
    return this.detail(id);
  }

  /**
   * POS "พักบิล" (F10) of an online order open as a bill at this machine (owner 2026-12-30: the hold made a second
   * bill again). The cashier's edits go back to the order even when someone else holds the picking claim: the
   * claim guards picking, and this machine owns the bill (posTerminalId, set by "เปิดบิล"). Without a terminal, or
   * when the bill was moved to another machine, it is the normal edit (claim rules). The order keeps its price
   * level. docs/pos-stale-build-and-online-hold.md
   */
  async posHold(id: string, body: any, user: StaffUser) {
    if (!user?.id) throw new BadRequestException('ไม่ทราบผู้ใช้');
    const terminalId = text(body?.terminalId, 100) || null;
    const edits = { items: body?.items, ...(body?.deliveryFee !== undefined ? { deliveryFee: body.deliveryFee } : {}), usePriceLevel: false };
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const o = await tx.onlineOrder.findUnique({ where: { id } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!(['NEW', ...PAYABLE] as string[]).includes(o.status)) throw new BadRequestException(`ออเดอร์นี้อยู่ในสถานะ "${ONLINE_STATUS_LABELS[o.status as OnlineOrderStatus]}" แก้ไขไม่ได้`);
      if (o.posOrderId) throw new BadRequestException('ออเดอร์นี้ชำระเงินแล้ว แก้ไขไม่ได้');
      if (o.posTerminalId && terminalId && o.posTerminalId !== terminalId) {
        throw new ConflictException(`ออเดอร์ ${o.orderNo} ถูกย้ายไปเปิดบิลที่เครื่อง ${o.posTerminalId} แล้ว`);
      }
      if (!(terminalId && o.posTerminalId === terminalId)) await ensureClaim(tx, id, user);
      await this.applyEdits(tx, o, edits);
      if (o.status === 'READY' && Array.isArray(body?.items)) {
        await tx.onlineOrder.update({ where: { id }, data: { status: 'ACCEPTED', pickedAt: null, pickedById: null } });
      }
    }, { timeout: 15000 });
    return this.detail(id);
  }

  /**
   * "คิดราคาสมาชิกใหม่" (owner 2026-12-29: member levels did not apply to online orders): re-prices every line of an
   * unpaid order at its member's current level, e.g. the LINE account was linked after ordering, staff chose the
   * member, or the member's level was changed. Line discounts, picks and notes are kept; picking is not reset (the
   * goods do not change). Any POS seller may do it, picking claim or not (prices only). docs/online-order-member-level.md
   */
  async memberPrice(id: string, user: StaffUser) {
    if (!user?.id) throw new BadRequestException('ไม่ทราบผู้ใช้');
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const o = await tx.onlineOrder.findUnique({ where: { id } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!(['NEW', ...PAYABLE] as string[]).includes(o.status)) throw new BadRequestException(`ออเดอร์นี้อยู่ในสถานะ "${ONLINE_STATUS_LABELS[o.status as OnlineOrderStatus]}" แก้ราคาไม่ได้`);
      if (o.posOrderId) throw new BadRequestException('ออเดอร์นี้ชำระเงินแล้ว แก้ราคาไม่ได้');
      if (!o.customerId) throw new BadRequestException('ออเดอร์นี้ยังไม่ได้ผูกสมาชิก — เลือกลูกค้าก่อน');
      const before = { level: o.priceLevel, total: money(o.totalAmount) };
      const totals = await this.repriceAtMember(tx, o, o.customerId);
      await tx.auditLog.create({
        data: { userId: user.id, action: 'ONLINE_ORDER_MEMBER_PRICE', entity: 'OnlineOrder', entityId: id, details: { orderNo: o.orderNo, fromLevel: before.level, fromTotal: before.total, toTotal: totals.total } },
      });
    }, { timeout: 15000 });
    return this.detail(id);
  }

  /** Every goods line of the order at the member's current level (applyEdits with usePriceLevel on). */
  private async repriceAtMember(tx: Prisma.TransactionClient, o: { id: string; priceLevel: number; fulfillment: string; deliveryFee: Prisma.Decimal | null }, customerId: string) {
    const items = await tx.onlineOrderItem.findMany({ where: { onlineOrderId: o.id }, orderBy: { sortOrder: 'asc' } });
    return this.applyEdits(tx, o, {
      customerId,
      items: items.map((i) => ({
        productId: i.productId, unitId: i.unitId, quantity: Number(i.quantity), discountType: i.discountType,
        discountValue: i.discountValue === null ? null : Number(i.discountValue),
        ...(Array.isArray(i.variantPicks) ? { variantPicks: i.variantPicks } : {}), ...(i.note ? { note: i.note } : {}),
      })),
    });
  }

  /**
   * A LINE account was just linked to a member: its orders the shop has not accepted yet get the member and the
   * member's prices (the customer ordered before the link). Accepted, unpaid orders without a member get the member
   * only (their prices were agreed; staff press "คิดราคาสมาชิกใหม่" or the POS asks when opening the bill).
   */
  private async memberToOpenOrders(tx: Prisma.TransactionClient, lineUserId: string, customerId: string) {
    const open = await tx.onlineOrder.findMany({ where: { lineUserId, posOrderId: null, status: { in: ['NEW', ...PAYABLE] } } });
    for (const o of open) {
      if (o.status === 'NEW') {
        try {
          await this.repriceAtMember(tx, o, customerId);
          continue;
        } catch (e: any) {
          this.log.warn(`member price for ${o.orderNo}: ${e?.message || e}`); // e.g. a product no longer sold: staff edit it
        }
      }
      if (!o.customerId || o.status === 'NEW') await tx.onlineOrder.update({ where: { id: o.id }, data: { customerId } });
    }
  }

  async accept(id: string, body: any, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      const o = await this.loadEditable(tx, id, ['NEW'], user);
      const totals = await this.applyEdits(tx, o, body || {});
      if (totals.feePending) throw new BadRequestException('กรุณาใส่ค่าส่งก่อนรับออเดอร์');
      if (totals.subtotal <= 0) throw new BadRequestException('ออเดอร์ต้องมีสินค้า');
      await tx.onlineOrder.update({ where: { id }, data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedById: user?.id || null } });
    }, { timeout: 15000 });
    void this.notify(id, 'ACCEPTED');
    return this.detail(id);
  }

  async reject(id: string, body: any, user: StaffUser) {
    const reason = text(body?.reason, 300);
    if (!reason) throw new BadRequestException('กรุณาระบุเหตุผลที่ยกเลิก (ลูกค้าจะเห็นข้อความนี้)');
    await this.prisma.$transaction(async (tx) => {
      await this.loadEditable(tx, id, ['NEW', ...PAYABLE], user);
      await tx.onlineOrder.update({ where: { id }, data: { status: 'CANCELLED', rejectReason: reason, cancelledAt: new Date(), ...RELEASED } });
    });
    void this.notify(id, 'CANCELLED');
    return this.detail(id);
  }

  async setStatus(id: string, body: any, user: StaffUser) {
    const to = String(body?.status || '') as OnlineOrderStatus;
    if (to === 'CANCELLED') return this.reject(id, body, user);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const o = await tx.onlineOrder.findUnique({ where: { id } });
      if (!o) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!nextStatuses(o.status as OnlineOrderStatus, o.fulfillment as Fulfillment).includes(to)) throw new BadRequestException('เปลี่ยนสถานะนี้ไม่ได้');
      // "เตรียมของ" is a picking step (claim lock); กำลังส่ง / เสร็จ are hand-over steps any cashier may do
      if (to === 'PREPARING') await ensureClaim(tx, id, user);
      if (to === 'DONE' && !o.posOrderId && body?.unpaidOk !== true) throw new ConflictException({ statusCode: 409, code: 'NOT_PAID', message: 'ออเดอร์นี้ยังไม่ได้รับเงินในหน้าขาย ยืนยันปิดออเดอร์โดยไม่รับเงิน?' });
      await tx.onlineOrder.update({ where: { id }, data: { status: to, ...(to === 'DONE' ? { doneAt: new Date(), ...RELEASED } : to === 'DELIVERING' ? UNCLAIMED : {}) } });
    });
    void this.notify(id, to);
    return this.detail(id);
  }

  /**
   * Open as a POS bill (cart lines at the agreed prices; ค่าส่ง as a service line): records the terminal. Any
   * cashier may do it once the order is accepted, picked or not and whoever holds the picking claim (the claim
   * is not touched; `picked` / `claim` let the POS warn "ยังไม่ได้จัดของ"). Another terminal is refused (409
   * ONLINE_ORDER_OPEN_ELSEWHERE) unless `force` (the bill moves here; the old terminal's checkout is then refused,
   * see linkOnlineOrder).
   */
  async posPayload(id: string, user: StaffUser, opts: { terminalId?: string; force?: boolean } = {}) {
    const terminalId = text(opts.terminalId, 100) || null;
    const o = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(742091, 7)`;
      const cur = await tx.onlineOrder.findUnique({ where: { id } });
      if (!cur) throw new NotFoundException('ไม่พบออเดอร์ออนไลน์');
      if (!PAYABLE.includes(cur.status as OnlineOrderStatus)) throw new BadRequestException('ต้องกดรับออเดอร์ก่อนจึงจะเปิดบิลได้');
      if (cur.posOrderId) throw new BadRequestException('ออเดอร์นี้ชำระเงินแล้ว');
      if (cur.deliveryFee === null) throw new BadRequestException('กรุณาใส่ค่าส่งก่อน');
      if (!user?.id) throw new BadRequestException('ไม่ทราบผู้ใช้');
      if (terminalId && cur.posTerminalId && cur.posTerminalId !== terminalId && !opts.force) {
        throw new ConflictException({
          statusCode: 409,
          code: 'ONLINE_ORDER_OPEN_ELSEWHERE',
          message: `ออเดอร์ ${cur.orderNo} เปิดเป็นบิลอยู่ที่เครื่อง ${cur.posTerminalId}${cur.posOpenedAt ? ` (${claimTime(cur.posOpenedAt)} น.)` : ''} — ย้ายมาเปิดที่เครื่องนี้แทน? (เครื่องเดิมจะรับเงินบิลนี้ไม่ได้)`,
          terminalId: cur.posTerminalId,
        });
      }
      if (terminalId) await tx.onlineOrder.update({ where: { id }, data: { posTerminalId: terminalId, posOpenedAt: new Date() } });
      return tx.onlineOrder.findUniqueOrThrow({
        where: { id },
        include: {
          items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { id: true, sku: true, name: true, isBundle: true, isActive: true } } } },
          customer: { select: { id: true, name: true, profile: true } },
          claimedBy: { select: { id: true, fullName: true, username: true } },
          pickedBy: { select: { id: true, fullName: true, username: true } },
        },
      });
    }, { timeout: 15000 });
    // the order's price level and its member's current one: the POS asks to re-price when they differ
    const names = levelNames((await this.line.config()).levelNames);
    const orderLevel = normalizeLevel(o.priceLevel);
    const memberLevel = o.customer ? normalizeLevel((o.customer.profile as any)?.priceLevel) : null;
    const fee = money(o.deliveryFee);
    const lines = o.items.map((i) => ({ productId: i.productId, sku: i.product.sku, name: i.product.name, unitId: i.unitId, unitName: i.unitName, factor: i.factor, quantity: Number(i.quantity), unitPrice: money(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : money(i.discountValue), isBundle: i.product.isBundle, ...variantView(i.variantPicks) }));
    if (fee > 0) {
      const p = await this.ensureDeliveryProduct();
      lines.push({ productId: p.id, sku: p.sku, name: p.name, unitId: null, unitName: p.unit || 'ครั้ง', factor: 1, quantity: 1, unitPrice: fee, discountType: null, discountValue: null, isBundle: false });
    }
    return {
      id: o.id, orderNo: o.orderNo, customer: o.customer ? { id: o.customer.id, name: o.customer.name } : null, contactName: o.contactName, totalAmount: money(o.totalAmount),
      priceLevel: orderLevel, levelName: names[orderLevel], memberLevel, memberLevelName: memberLevel ? names[memberLevel] : null,
      // the customers' line notes go on the bill note, so they print on the receipt (docs/online-shop-line-note.md)
      note: [
        `${o.source === 'BACKOFFICE' ? 'บิลสั่งของ' : 'ออเดอร์ออนไลน์'} ${o.orderNo}${o.fulfillment === 'DELIVERY' ? ' (ส่งของ)' : ' (รับที่ร้าน)'}`,
        ...o.items.filter((i) => i.note).map((i) => `${i.productName}: ${i.note}`),
      ].join(' · '), lines,
      fulfillment: o.fulfillment, picked: pickedOf(o), claim: claimOf(o),
    };
  }

  /** The system service product "ค่าส่ง" (created on first use; reactivated / kept a service). */
  async ensureDeliveryProduct() {
    const found = await this.prisma.product.findUnique({ where: { sku: DELIVERY_SKU } });
    if (found) {
      if (!found.isService || !found.isActive) return this.prisma.product.update({ where: { id: found.id }, data: { isService: true, isActive: true } });
      return found;
    }
    try {
      return await this.prisma.product.create({ data: { sku: DELIVERY_SKU, name: 'ค่าส่ง', unit: 'ครั้ง', basePrice: 0, costPrice: 0, isService: true, description: 'ค่าส่งสินค้า (บริการ ไม่ตัดสต็อก)' } });
    } catch {
      return this.prisma.product.findUniqueOrThrow({ where: { sku: DELIVERY_SKU } });
    }
  }

  // ───────────────────────── LINE link requests ─────────────────────────

  async linkRequests(q: any) {
    const status = ['PENDING', 'APPROVED', 'REJECTED'].includes(q?.status) ? q.status : 'PENDING';
    const rows = await this.prisma.lineLinkRequest.findMany({ where: { status }, orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' }, take: 100 });
    // members whose phone matches (digits only), as suggestions for staff
    const phones = [...new Set(rows.map((r) => r.phone))];
    const matches = phones.length
      ? await this.prisma.$queryRaw<{ id: string; name: string; phone: string; digits: string; level: string | null }[]>`
          SELECT id, name, phone, regexp_replace(phone, '\\D', '', 'g') AS digits, profile->>'priceLevel' AS level FROM customers
          WHERE regexp_replace(phone, '\\D', '', 'g') = ANY(${phones}::text[])`
      : [];
    const ids = [...new Set(rows.map((r) => r.customerId).filter(Boolean) as string[])];
    const chosen = ids.length ? await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, phone: true, profile: true } }) : [];
    // the member's price level (customers.profile.priceLevel) and its shop name: staff see what the customer will get
    const names = levelNames((await this.line.config()).levelNames);
    const lv = (raw: unknown) => {
      const level = normalizeLevel(raw);
      return { priceLevel: level, levelName: names[level] };
    };
    return rows.map((r) => {
      const c = chosen.find((x) => x.id === r.customerId);
      return {
        ...r,
        matches: matches.filter((m) => m.digits === r.phone).map((m) => ({ id: m.id, name: m.name, phone: m.phone, ...lv(m.level) })),
        customer: c ? { id: c.id, name: c.name, phone: c.phone, ...lv((c.profile as any)?.priceLevel) } : null,
      };
    });
  }

  /**
   * Customers page / link approval: shop level names and how many active products have no base-unit price at each
   * member level (those products are sold to members at ราคาปลีก, shared shopUnits). Counts only, no prices.
   */
  async levelCoverage() {
    const [row] = await this.prisma.$queryRaw<{ total: number; l2: number; l3: number; l4: number; l5: number }[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE COALESCE(price_level_2, 0) <= 0)::int AS l2,
             count(*) FILTER (WHERE COALESCE(price_level_3, 0) <= 0)::int AS l3,
             count(*) FILTER (WHERE COALESCE(price_level_4, 0) <= 0)::int AS l4,
             count(*) FILTER (WHERE COALESCE(price_level_5, 0) <= 0)::int AS l5
      FROM products WHERE is_active AND NOT is_service`;
    return {
      levelNames: levelNames((await this.line.config()).levelNames),
      total: Number(row?.total || 0),
      missing: { 2: Number(row?.l2 || 0), 3: Number(row?.l3 || 0), 4: Number(row?.l4 || 0), 5: Number(row?.l5 || 0) },
    };
  }

  async decideLink(id: string, body: any, user: any) {
    if (!userHasPermission(user, 'POS_DISCOUNT')) throw new ForbiddenException('ต้องเป็นผู้จัดการ หรือมีสิทธิ์ให้ส่วนลด จึงจะอนุมัติการผูกสมาชิกได้ (ลูกค้าจะได้ราคาสมาชิก)');
    const decided = await this.prisma.$transaction(async (tx) => {
      const r = await tx.lineLinkRequest.findUnique({ where: { id } });
      if (!r) throw new NotFoundException('ไม่พบคำขอ');
      if (r.status !== 'PENDING') throw new BadRequestException('คำขอนี้ตัดสินไปแล้ว');
      const now = new Date();
      if (body?.approve !== true) {
        return tx.lineLinkRequest.update({ where: { id }, data: { status: 'REJECTED', decidedAt: now, decidedById: user?.id || null, note: text(body?.note, 200) || null } });
      }
      let customerId = typeof body?.customerId === 'string' ? body.customerId : '';
      if (!customerId && body?.createCustomer) {
        const name = text(body.createCustomer.name, 80);
        if (!name) throw new BadRequestException('กรุณาระบุชื่อลูกค้า');
        const taken = await tx.customer.findFirst({ where: { phone: r.phone } });
        if (taken) throw new ConflictException('เบอร์นี้มีลูกค้าอยู่แล้ว ให้เลือกลูกค้าคนนั้นแทน');
        const level = normalizeLevel(body.createCustomer.priceLevel);
        const count = normalizeLevelCount((await tx.storeSettings.findFirst({ select: { priceLevelCount: true } }))?.priceLevelCount);
        if (level > count) throw new BadRequestException(`ร้านใช้ราคา ${count} ระดับ ตั้งสมาชิกเป็นระดับ ${level} ไม่ได้`);
        const fee = parseDeliveryFee(body.createCustomer.deliveryFee);
        if (!fee.ok) throw new BadRequestException(fee.error);
        customerId = (await tx.customer.create({ data: { name, phone: r.phone, profile: { priceLevel: level, ...(fee.value !== null ? { deliveryFee: fee.value } : {}) } } })).id;
      }
      const cu = customerId ? await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } }) : null;
      if (!cu) throw new BadRequestException('กรุณาเลือกลูกค้าที่จะผูก');
      await tx.shopVisitor.upsert({ where: { lineUserId: r.lineUserId }, create: { lineUserId: r.lineUserId, displayName: r.displayName, customerId: cu.id, linkedAt: now }, update: { customerId: cu.id, linkedAt: now } });
      await this.memberToOpenOrders(tx, r.lineUserId, cu.id);
      return tx.lineLinkRequest.update({ where: { id }, data: { status: 'APPROVED', customerId: cu.id, decidedAt: now, decidedById: user?.id || null, note: text(body?.note, 200) || null } });
    });
    if (decided.status === 'APPROVED' && decided.customerId) void this.notifyLinked(decided.lineUserId, decided.customerId);
    return decided;
  }

  /** LINE message when a link is approved (if a token is set): the member's price level name + the shop link. */
  private async notifyLinked(lineUserId: string, customerId: string) {
    try {
      const [c, cu, store] = await Promise.all([
        this.line.config(),
        this.prisma.customer.findUnique({ where: { id: customerId }, select: { name: true, profile: true } }),
        this.prisma.storeSettings.findFirst({ select: { storeName: true } }),
      ]);
      if (!cu) return;
      const head = `${store?.storeName || 'ร้าน'} ผูกบัญชี LINE ของคุณกับสมาชิก ${cu.name} แล้ว`;
      if (!c.enabled) {
        // linked by the counter QR while the shop takes no online orders: only bills and payment details come here
        await this.line.push(lineUserId, [{ type: 'text', text: `${head}\nต่อไปร้านจะส่งรูปบิลและรายละเอียดการชำระเงินมาทาง LINE นี้` }]);
        return;
      }
      const levelName = levelNames(c.levelNames)[normalizeLevel((cu.profile as any)?.priceLevel)];
      const shopUrl = shopLink(c, '');
      await this.line.push(lineUserId, [{ type: 'text', text: `${head}\nราคาที่เห็นในร้านออนไลน์ตอนนี้เป็น ${levelName}${shopUrl ? `\nเปิดร้าน: ${shopUrl}` : ''}` }]);
    } catch (e: any) {
      this.log.warn(`LINE link notice failed: ${e?.message || e}`);
    }
  }

  /** LINE accounts linked to a member (customer page) and unlinking. */
  async linkedAccounts(customerId: string) {
    return this.prisma.shopVisitor.findMany({ where: { customerId }, select: { lineUserId: true, displayName: true, linkedAt: true } });
  }

  async unlink(lineUserId: string, user: any) {
    if (!userHasPermission(user, 'POS_DISCOUNT')) throw new ForbiddenException('ไม่มีสิทธิ์ยกเลิกการผูกสมาชิก');
    const r = await this.prisma.shopVisitor.updateMany({ where: { lineUserId }, data: { customerId: null, linkedAt: null } });
    if (!r.count) throw new NotFoundException('ไม่พบบัญชี LINE');
    return { ok: true };
  }

  // ───────────────────────── "ผูก LINE" QR at the counter (docs/line-link-qr.md) ─────────────────────────

  /**
   * Staff show a QR for one member; the customer scans it with LINE, confirms, and that LINE account is linked at
   * once (no phone typing, no approval: staff chose the member in person). Works while the shop is closed for
   * orders. Same right as approving a link request (the account gets the member's prices).
   */
  async linkQr(customerId: string, user: any) {
    if (!userHasPermission(user, 'POS_DISCOUNT')) throw new ForbiddenException('ต้องเป็นผู้จัดการ หรือมีสิทธิ์ให้ส่วนลด จึงจะผูก LINE ให้สมาชิกได้ (ลูกค้าจะได้ราคาสมาชิก)');
    const cu = customerId ? await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true } }) : null;
    if (!cu) throw new NotFoundException('ไม่พบลูกค้า');
    const c = await this.line.config();
    const ready = LineService.loginReady(c);
    const t = issueLinkToken(cu.id, user?.id || null);
    const path = `/join?t=${encodeURIComponent(t.token)}`;
    return {
      token: t.token,
      expiresAt: t.expiresAt,
      customerName: cu.name,
      // LIFF link (opens inside LINE, signed in); without LINE login only the shop's own network can test it
      url: ready ? shopLink(c, path) : null,
      path: `/shop${path}`,
      lineReady: ready,
      linked: await this.linkedAccounts(cu.id),
    };
  }

  private async joinCheck(ctx: PublicCtx, raw: unknown) {
    const s = this.requireSession(ctx);
    if (!this.joinLimiter.take(s.sub) || !this.joinLimiter.take('ip:' + ctx.ip)) throw new TooMany();
    const t = readLinkToken(raw);
    if (!t) throw new BadRequestException('QR นี้หมดอายุหรือไม่ถูกต้อง ขอให้ร้านเปิด QR ใหม่');
    const cu = await this.prisma.customer.findUnique({ where: { id: t.c }, select: { id: true, name: true } });
    if (!cu) throw new BadRequestException('ไม่พบสมาชิกของ QR นี้ ขอให้ร้านเปิด QR ใหม่');
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: s.sub }, include: { customer: { select: { id: true, name: true } } } });
    return { s, t, cu, v };
  }

  /** One QR links one LINE account: another account linked to this member after the QR was made = used. */
  private async joinUsed(t: LinkToken, sub: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    return !!(await db.shopVisitor.findFirst({ where: { customerId: t.c, lineUserId: { not: sub }, linkedAt: { gte: new Date(t.iat) } }, select: { lineUserId: true } }));
  }

  /** What the scanned QR will do (the page asks the customer to confirm). */
  async joinPreview(ctx: PublicCtx, raw: unknown) {
    const { s, t, cu, v } = await this.joinCheck(ctx, raw);
    const store = await this.prisma.storeSettings.findFirst({ select: { storeName: true } });
    const state = v?.customerId === cu.id ? 'already' : (await this.joinUsed(t, s.sub)) ? 'used' : v?.customer ? 'move' : 'ready';
    return { storeName: store?.storeName || 'ร้านค้า', memberName: cu.name, state, currentMember: state === 'move' ? v!.customer!.name : null, expiresAt: new Date(t.exp * 1000).toISOString() };
  }

  /** The customer confirmed: link this LINE account to the QR's member (pending phone requests are closed). */
  async join(ctx: PublicCtx, body: any) {
    const { s, t, cu, v } = await this.joinCheck(ctx, body?.t);
    if (v?.customerId !== cu.id) {
      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        if (await this.joinUsed(t, s.sub, tx)) throw new BadRequestException('QR นี้ใช้ผูกบัญชี LINE อื่นไปแล้ว ขอให้ร้านเปิด QR ใหม่');
        await tx.shopVisitor.upsert({
          where: { lineUserId: s.sub },
          create: { lineUserId: s.sub, displayName: s.n || null, pictureUrl: s.p || null, customerId: cu.id, linkedAt: now },
          update: { customerId: cu.id, linkedAt: now },
        });
        await this.memberToOpenOrders(tx, s.sub, cu.id);
        await tx.lineLinkRequest.updateMany({
          where: { lineUserId: s.sub, status: 'PENDING' },
          data: { status: 'APPROVED', customerId: cu.id, decidedAt: now, decidedById: t.u, note: 'ผูกด้วย QR ที่ร้าน' },
        });
        await tx.auditLog.create({
          data: {
            userId: t.u,
            action: 'LINE_LINK_QR',
            entity: 'Customer',
            entityId: cu.id,
            details: { lineUserId: s.sub, displayName: s.n || null, previousCustomerId: v?.customerId ?? null, qrIssuedAt: new Date(t.iat).toISOString() },
          },
        });
      });
      void this.notifyLinked(s.sub, cu.id);
    }
    return this.me(ctx);
  }

  // ───────────────────────── "สมัครสมาชิก" QR at the counter (docs/line-link-qr.md) ─────────────────────────

  /**
   * Staff show a sign-up QR to a walk-in with no member record (owner 2026-12-23). The customer types name + phone
   * on the phone: a new phone makes a member at level 1 (normal price) linked to that LINE account at once; a phone
   * already on a member is NOT linked (anyone can type a number): it becomes a link request for staff to approve,
   * as from the online shop. Any POS seller may open it: it grants no member price.
   */
  async signupQr(user: any) {
    const c = await this.line.config();
    const ready = LineService.loginReady(c);
    const t = issueSignupToken(user?.id || null);
    const path = `/signup?t=${encodeURIComponent(t.token)}`;
    return { token: t.token, nonce: t.nonce, expiresAt: t.expiresAt, url: ready ? shopLink(c, path) : null, path: `/shop${path}`, lineReady: ready };
  }

  /** What became of one sign-up QR (the POS window polls it): waiting / member made / sent for approval. */
  async signupStatus(nonce: string) {
    if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{8,32}$/.test(nonce)) throw new BadRequestException('QR ไม่ถูกต้อง');
    const a = await this.signupRecord(nonce);
    if (!a) return { state: 'waiting' as const };
    const d = (a.details || {}) as any;
    if (a.action === 'LINE_SIGNUP_QR') {
      const cu = await this.prisma.customer.findUnique({ where: { id: a.entityId || '' }, select: { id: true, name: true, phone: true, profile: true } });
      return { state: 'member' as const, displayName: d.displayName ?? null, customer: cu ? { id: cu.id, name: cu.name, phone: cu.phone, priceLevel: normalizeLevel((cu.profile as any)?.priceLevel) } : null };
    }
    return { state: 'pending' as const, displayName: d.displayName ?? null, name: d.name ?? null, phone: d.phone ?? null };
  }

  private signupRecord(nonce: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    return db.auditLog.findFirst({ where: { action: { in: ['LINE_SIGNUP_QR', 'LINE_SIGNUP_REQUEST'] }, details: { path: ['nonce'], equals: nonce } }, select: { action: true, entityId: true, details: true } });
  }

  /** Members whose phone is this number, however it was typed (dashes, spaces, +66). */
  private async customersByPhone(phone: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const intl = '66' + phone.slice(1);
    return db.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM customers WHERE phone IS NOT NULL AND regexp_replace(phone, '[^0-9]', '', 'g') IN (${phone}, ${intl}) LIMIT 3`;
  }

  private async signupCheck(ctx: PublicCtx, raw: unknown) {
    const s = this.requireSession(ctx);
    if (!this.signupLimiter.take(s.sub) || !this.signupLimiter.take('ip:' + ctx.ip)) throw new TooMany();
    const t = readSignupToken(raw);
    if (!t) throw new BadRequestException('QR นี้หมดอายุหรือไม่ถูกต้อง ขอให้ร้านเปิด QR ใหม่');
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: s.sub }, include: { customer: { select: { id: true, name: true } } } });
    return { s, t, v };
  }

  async signupPreview(ctx: PublicCtx, raw: unknown) {
    const { t, v } = await this.signupCheck(ctx, raw);
    const store = await this.prisma.storeSettings.findFirst({ select: { storeName: true } });
    const state = v?.customer ? 'member' : (await this.signupRecord(t.n)) ? 'used' : 'ready';
    return { storeName: store?.storeName || 'ร้านค้า', state, memberName: v?.customer?.name ?? null, displayName: v?.displayName || null, expiresAt: new Date(t.exp * 1000).toISOString() };
  }

  async signup(ctx: PublicCtx, body: any) {
    const { s, t, v } = await this.signupCheck(ctx, body?.t);
    if (v?.customer) throw new BadRequestException(`บัญชี LINE นี้เป็นสมาชิก ${v.customer.name} อยู่แล้ว`);
    const name = text(body?.name, 80);
    if (name.length < 2) throw new BadRequestException('กรุณากรอกชื่อ');
    const phone = normalizeThaiPhone(body?.phone);
    if (!phone) throw new BadRequestException('กรุณากรอกเบอร์โทร (ตัวเลข 9-10 หลัก)');
    const displayName = v?.displayName || s.n || null;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      // one sign-up per QR; the lock keeps two phones on the same QR (or the same phone twice) from both passing
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('line-signup'))`;
      if (await this.signupRecord(t.n, tx)) throw new BadRequestException('QR นี้ใช้สมัครไปแล้ว ขอให้ร้านเปิด QR ใหม่');
      const taken = await this.customersByPhone(phone, tx);
      if (taken.length) {
        // the number is on a member already: never link on a typed number alone, staff approve it
        await tx.lineLinkRequest.updateMany({ where: { lineUserId: s.sub, status: 'PENDING' }, data: { status: 'REJECTED', note: 'ลูกค้าส่งคำขอใหม่', decidedAt: now } });
        await tx.lineLinkRequest.create({ data: { lineUserId: s.sub, displayName, phone, note: `สมัครด้วย QR ที่ร้าน ชื่อที่กรอก: ${name}` } });
        await tx.auditLog.create({ data: { userId: t.u, action: 'LINE_SIGNUP_REQUEST', entity: 'LineLinkRequest', entityId: null, details: { nonce: t.n, lineUserId: s.sub, displayName, name, phone, matches: taken.length } } });
        return { state: 'pending' as const };
      }
      const cu = await tx.customer.create({ data: { name, phone, profile: { priceLevel: 1 } }, select: { id: true, name: true } });
      await tx.shopVisitor.upsert({
        where: { lineUserId: s.sub },
        create: { lineUserId: s.sub, displayName, pictureUrl: s.p || null, customerId: cu.id, linkedAt: now },
        update: { customerId: cu.id, linkedAt: now },
      });
      await this.memberToOpenOrders(tx, s.sub, cu.id);
      await tx.lineLinkRequest.updateMany({ where: { lineUserId: s.sub, status: 'PENDING' }, data: { status: 'APPROVED', customerId: cu.id, decidedAt: now, decidedById: t.u, note: 'สมัครสมาชิกด้วย QR ที่ร้าน' } });
      await tx.auditLog.create({ data: { userId: t.u, action: 'LINE_SIGNUP_QR', entity: 'Customer', entityId: cu.id, details: { nonce: t.n, lineUserId: s.sub, displayName, name, phone } } });
      return { state: 'member' as const, customerId: cu.id, name: cu.name };
    });
    if (result.state === 'member') void this.notifyLinked(s.sub, result.customerId);
    return { state: result.state, name: result.state === 'member' ? result.name : name, me: await this.me(ctx) };
  }

  // ───────────────────────── settings (ADMIN) ─────────────────────────

  async adminConfig() {
    const c = await this.line.config();
    const t = c.messagingToken;
    return {
      enabled: c.enabled, liffId: c.liffId, loginChannelId: c.loginChannelId, publicBaseUrl: c.publicBaseUrl,
      allowPickup: c.allowPickup, allowDelivery: c.allowDelivery, notice: c.notice, levelNames: levelNames(c.levelNames),
      hasMessagingToken: !!t, messagingTokenHint: t ? `••••${t.slice(-4)}` : null,
      hasChannelSecret: !!c.channelSecret, staffGroupId: c.staffGroupId, backOfficeUrl: c.backOfficeUrl,
      gatewayPort: Number(process.env.SHOP_GATEWAY_PORT || 3080) || null,
      publicHost: process.env.SHOP_PUBLIC_HOST || null,
    };
  }

  async saveConfig(body: any) {
    const data: Prisma.OnlineShopConfigUncheckedCreateInput = { id: 1 };
    const b = body || {};
    if (b.enabled !== undefined) data.enabled = b.enabled === true;
    if (b.allowPickup !== undefined) data.allowPickup = b.allowPickup === true;
    if (b.allowDelivery !== undefined) data.allowDelivery = b.allowDelivery === true;
    if (b.liffId !== undefined) {
      const v = text(b.liffId, 80);
      if (v && !/^\d{6,20}-[A-Za-z0-9]{4,20}$/.test(v)) throw new BadRequestException('LIFF ID ไม่ถูกต้อง (รูปแบบ 1234567890-AbCdEfGh)');
      data.liffId = v || null;
    }
    if (b.loginChannelId !== undefined) {
      const v = text(b.loginChannelId, 30);
      if (v && !/^\d{6,20}$/.test(v)) throw new BadRequestException('Channel ID ต้องเป็นตัวเลข');
      data.loginChannelId = v || null;
    }
    if (b.publicBaseUrl !== undefined) {
      const v = text(b.publicBaseUrl, 200).replace(/\/+$/, '');
      if (v && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v)) throw new BadRequestException('ที่อยู่เว็บร้านต้องขึ้นต้นด้วย https:// และเป็นชื่อโดเมนเท่านั้น เช่น https://shop.example.com');
      data.publicBaseUrl = v || null;
    }
    if (b.notice !== undefined) data.notice = text(b.notice, 300) || null;
    if (b.levelNames !== undefined) data.levelNames = levelNames(b.levelNames) as any;
    if (b.messagingToken !== undefined) {
      const v = typeof b.messagingToken === 'string' ? b.messagingToken.trim() : '';
      if (v && (v.length < 20 || v.length > 1000 || /\s/.test(v))) throw new BadRequestException('Channel access token ไม่ถูกต้อง');
      data.messagingToken = v || null;
    }
    if (b.channelSecret !== undefined) {
      const v = typeof b.channelSecret === 'string' ? b.channelSecret.trim() : '';
      if (v && !/^[0-9a-f]{32}$/i.test(v)) throw new BadRequestException('Channel secret ไม่ถูกต้อง (ตัวอักษร 0-9 a-f 32 ตัว จาก LINE Developers › Messaging API channel › Basic settings)');
      data.channelSecret = v || null;
    }
    if (b.staffGroupId !== undefined) {
      const v = LineStaffService.validateGroupId(b.staffGroupId);
      if (v && !(await this.prisma.lineGroup.findUnique({ where: { groupId: v } }))) throw new BadRequestException('ไม่พบกลุ่ม LINE นี้ (ให้เชิญบอทเข้ากลุ่มก่อน)');
      data.staffGroupId = v;
    }
    if (b.backOfficeUrl !== undefined) {
      const v = text(b.backOfficeUrl, 200).replace(/\/+$/, '');
      if (v && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(v)) throw new BadRequestException('ที่อยู่หลังบ้านต้องเป็น http://ที่อยู่เครื่องแม่:พอร์ต เช่น http://192.168.1.10:3000');
      data.backOfficeUrl = v || null;
    }
    const { id: _id, ...update } = data;
    await this.prisma.onlineShopConfig.upsert({ where: { id: 1 }, create: data, update });
    this.categoryCache = null;
    return this.adminConfig();
  }

  /** การ์ดสินค้าร้านออนไลน์ (back office): the card layout, always complete (defaults filled in). */
  async cardLayout(): Promise<{ layout: ShopCardLayout; updatedAt: Date | null }> {
    const row = await this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { cardLayout: true, updatedAt: true } });
    return { layout: normalizeShopCardLayout(row?.cardLayout ?? null), updatedAt: row?.cardLayout ? row.updatedAt : null };
  }

  /**
   * Real products for the back-office card preview: public products (active, not a service product), those with a
   * photo first, retail price, SKU included (the preview shows it when the owner turns it on). Works while the shop
   * is closed too; optional name / SKU search.
   */
  async cardLayoutSample(query: any) {
    const { words } = parseShopCatalogQuery({ q: query?.q });
    const conds: Prisma.Sql[] = [Prisma.sql`p.is_active`, Prisma.sql`NOT p.is_service`, Prisma.sql`p.show_online`];
    for (const w of words) {
      const like = '%' + escLike(w) + '%';
      conds.push(Prisma.sql`(p.name ILIKE ${like} OR p.sku ILIKE ${like})`);
    }
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT p.id, p.name, p.sku, p.unit, p.category_id, p.base_price::text, p.price_level_1::text, p.price_level_2::text, p.price_level_3::text,
             p.price_level_4::text, p.price_level_5::text, p.is_bundle, NULL::int AS bought
      FROM products p WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id) DESC, p.name, p.id LIMIT 8`;
    return { items: await this.decorate(rows, 1, null, true) };
  }

  /** Saves the card layout (normalized: unknown fields dropped, bad values = default) and writes the audit log. */
  async saveCardLayout(body: any, user: any) {
    const layout = normalizeShopCardLayout(body?.layout ?? body);
    const before = await this.cardLayout();
    await this.prisma.onlineShopConfig.upsert({
      where: { id: 1 },
      create: { id: 1, cardLayout: layout as unknown as Prisma.InputJsonValue },
      update: { cardLayout: layout as unknown as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog
      .create({ data: { userId: user?.id ?? null, action: 'ONLINE_SHOP_CARD_LAYOUT', entity: 'OnlineShopConfig', entityId: '1', details: { before: before.layout, after: layout } as any } })
      .catch((e) => this.log.warn(`audit log failed: ${e?.message || e}`));
    return this.cardLayout();
  }

  async testLine() {
    const c = await this.line.config();
    if (!c.messagingToken) return { ok: false, error: 'ยังไม่ได้ใส่ Channel access token' };
    return this.line.botInfo(c.messagingToken);
  }
}

/** Who is preparing the order (list / detail). */
function claimOf(o: { claimedById: string | null; claimedAt: Date | null; claimedBy?: { id: string; fullName: string; username: string } | null }) {
  if (!o.claimedById) return null;
  return { userId: o.claimedById, name: o.claimedBy?.fullName || o.claimedBy?.username || '-', at: o.claimedAt };
}

/** "จัดโดย X · เวลา" (null = not marked จัดของเสร็จ). The picker's name stays even when the user is deleted later ("-"). */
function pickedOf(o: { pickedAt: Date | null; pickedById: string | null; pickedBy?: { id: string; fullName: string; username: string } | null }) {
  if (!o.pickedAt) return null;
  return { userId: o.pickedById, name: o.pickedBy?.fullName || o.pickedBy?.username || '-', at: o.pickedAt };
}

const fmt = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
