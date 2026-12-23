import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { promises as fs } from 'fs';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { decodeImageDataUrl } from '../products/product-catalog';
import { BannerLink, normalizeBannerLink, normalizeHomeSections, normalizeShopKeywords, SHOP_HOME_LIMITS, ShopHomeSections } from '../../../shared/src/shop-home';

const LOGO_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** Where the stored logo is: an uploaded file (plain file name only) or an image data URL; anything else = none. */
function logoSource(logoUrl: string | null | undefined): { kind: 'file'; value: string; type: string } | { kind: 'data'; value: string } | null {
  if (!logoUrl) return null;
  const file = /^\/uploads\/([A-Za-z0-9._-]+\.(png|jpe?g|webp|gif))$/i.exec(logoUrl);
  if (file && !file[1].startsWith('.')) return { kind: 'file', value: file[1], type: LOGO_TYPES[file[2].toLowerCase()] };
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(logoUrl)) return { kind: 'data', value: logoUrl };
  return null;
}

/** short stable text for a cache-busting ?v= */
function hashText(t: string): string {
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (Math.imul(h, 31) + t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export interface PublicBanner {
  id: string;
  title: string | null;
  link: BannerLink;
  imageUrl: string;
}

/**
 * Online shop home page (docs/online-shop-home.md): the owner's banners (a slider at the top) and popular search
 * words. The public side is read with the shop config; pictures go out under /api/public/shop/ (the only prefix the
 * tunnel serves). The back office side needs MANAGE_SETTINGS (controller).
 */
@Injectable()
export class ShopHomeService {
  private readonly log = new Logger(ShopHomeService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** What the shop home shows: active banners in order + popular search words + the shop logo's address. */
  async publicHome(): Promise<{ banners: PublicBanner[]; keywords: string[]; homeSections: ShopHomeSections; logoUrl: string | null }> {
    const [rows, cfg, store] = await Promise.all([
      this.prisma.onlineShopBanner.findMany({
        where: { isActive: true },
        select: { id: true, title: true, linkKind: true, linkValue: true, updatedAt: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: SHOP_HOME_LIMITS.maxBanners,
      }),
      this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { popularKeywords: true, homeSections: true } }),
      this.prisma.storeSettings.findFirst({ select: { logoUrl: true } }),
    ]);
    const logo = logoSource(store?.logoUrl);
    return {
      banners: rows.map((r) => this.view(r)),
      keywords: normalizeShopKeywords(cfg?.popularKeywords ?? null),
      homeSections: normalizeHomeSections(cfg?.homeSections ?? null),
      // ?v= changes with the logo (ตั้งค่า > ข้อมูลร้าน), so phones may keep the picture
      logoUrl: logo ? `/api/public/shop/logo?v=${hashText(store!.logoUrl!)}` : null,
    };
  }

  /**
   * The shop logo (ตั้งค่า > ข้อมูลร้าน) for the shop header. The back office serves it from /uploads, which the tunnel
   * never passes; this route sends the same picture under the shop prefix. Only an uploaded file name or an image data
   * URL is read (nothing else on the disk).
   */
  async shopLogo(): Promise<{ contentType: string; body: Buffer } | null> {
    const store = await this.prisma.storeSettings.findFirst({ select: { logoUrl: true } });
    const src = logoSource(store?.logoUrl);
    if (!src) return null;
    if (src.kind === 'data') return decodeImageDataUrl(src.value);
    const body = await fs.readFile(join(process.cwd(), 'uploads', src.value)).catch(() => null);
    return body?.length ? { contentType: src.type, body } : null;
  }

  private view(r: { id: string; title: string | null; linkKind: string; linkValue: string | null; updatedAt: Date }): PublicBanner {
    // ?v= changes when the picture changes: the picture itself may then be cached by phones for a day
    return { id: r.id, title: r.title, link: normalizeBannerLink(r.linkKind, r.linkValue), imageUrl: `/api/public/shop/banners/${r.id}/image?v=${r.updatedAt.getTime()}` };
  }

  /** The picture of an active banner (inactive / unknown = not found). */
  async bannerImage(id: string): Promise<{ contentType: string; body: Buffer } | null> {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = await this.prisma.onlineShopBanner.findUnique({ where: { id }, select: { dataUrl: true, isActive: true } });
    if (!row?.isActive) return null;
    return decodeImageDataUrl(row.dataUrl);
  }

  // ───────────────────────── back office ─────────────────────────

  /** Every banner (active or not, in order) + the words, for the owner's page. */
  async adminHome() {
    const [rows, cfg] = await Promise.all([
      this.prisma.onlineShopBanner.findMany({
        select: { id: true, title: true, linkKind: true, linkValue: true, isActive: true, sortOrder: true, updatedAt: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { popularKeywords: true, homeSections: true } }),
    ]);
    const names = await this.linkNames(rows.map((r) => normalizeBannerLink(r.linkKind, r.linkValue)));
    return {
      banners: rows.map((r) => {
        const link = normalizeBannerLink(r.linkKind, r.linkValue);
        return {
          id: r.id,
          title: r.title,
          link,
          linkName: names.get(`${link.kind}:${link.value}`) ?? null,
          isActive: r.isActive,
          // the back office reads the picture through its own route (also while the banner is hidden)
          imageUrl: `/api/online-shop/home/banners/${r.id}/image?v=${r.updatedAt.getTime()}`,
        };
      }),
      keywords: normalizeShopKeywords(cfg?.popularKeywords ?? null),
      homeSections: normalizeHomeSections(cfg?.homeSections ?? null),
      limits: SHOP_HOME_LIMITS,
    };
  }

  /** Category / product names of banner links (the owner sees a name, not an id). */
  private async linkNames(links: BannerLink[]): Promise<Map<string, string>> {
    const cats = links.filter((l) => l.kind === 'category').map((l) => l.value);
    const prods = links.filter((l) => l.kind === 'product').map((l) => l.value);
    const none: { id: string; name: string }[] = [];
    const [c, p] = await Promise.all([
      cats.length ? this.prisma.category.findMany({ where: { id: { in: cats } }, select: { id: true, name: true } }) : none,
      prods.length ? this.prisma.product.findMany({ where: { id: { in: prods } }, select: { id: true, name: true } }) : none,
    ]);
    const out = new Map<string, string>();
    c.forEach((x) => out.set(`category:${x.id}`, x.name));
    p.forEach((x) => out.set(`product:${x.id}`, x.name));
    return out;
  }

  /** Any picture of a banner for the back office (hidden ones too). */
  async adminBannerImage(id: string) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const row = await this.prisma.onlineShopBanner.findUnique({ where: { id }, select: { dataUrl: true } });
    return decodeImageDataUrl(row?.dataUrl);
  }

  async saveKeywords(body: any, user: any) {
    const keywords = normalizeShopKeywords(body?.keywords);
    const before = await this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { popularKeywords: true } });
    await this.prisma.onlineShopConfig.upsert({
      where: { id: 1 },
      create: { id: 1, popularKeywords: keywords as unknown as Prisma.InputJsonValue },
      update: { popularKeywords: keywords as unknown as Prisma.InputJsonValue },
    });
    await this.audit(user, 'ONLINE_SHOP_KEYWORDS', '1', { before: normalizeShopKeywords(before?.popularKeywords ?? null), after: keywords });
    return this.adminHome();
  }

  /**
   * Which categories / สินค้าใหม่ the home page shows (docs/online-shop-photos-home-visibility.md). A chosen category
   * must be an active one; the shop page skips any that later become empty or inactive.
   */
  async saveHomeSections(body: any, user: any) {
    const sections = normalizeHomeSections(body?.sections);
    if (Array.isArray(sections.categories) && sections.categories.length) {
      const found = await this.prisma.category.findMany({ where: { id: { in: sections.categories }, isActive: true }, select: { id: true } });
      if (found.length !== sections.categories.length) throw new BadRequestException('มีหมวดหมู่ที่เลือกไม่พบหรือปิดใช้งานแล้ว');
    }
    const before = await this.prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { homeSections: true } });
    const json = sections as unknown as Prisma.InputJsonValue;
    await this.prisma.onlineShopConfig.upsert({ where: { id: 1 }, create: { id: 1, homeSections: json }, update: { homeSections: json } });
    await this.audit(user, 'ONLINE_SHOP_HOME_SECTIONS', '1', { before: normalizeHomeSections(before?.homeSections ?? null), after: sections });
    return this.adminHome();
  }

  /** A link must point at something the shop can show: an active category, a public product. */
  private async checkLink(link: BannerLink): Promise<void> {
    if (link.kind === 'category') {
      const c = await this.prisma.category.findUnique({ where: { id: link.value }, select: { isActive: true } });
      if (!c?.isActive) throw new BadRequestException('ไม่พบหมวดหมู่ที่เลือก');
    }
    if (link.kind === 'product') {
      const p = await this.prisma.product.findUnique({ where: { id: link.value }, select: { isActive: true, isService: true, showOnline: true } });
      if (!p?.isActive || p.isService || !p.showOnline) throw new BadRequestException('สินค้าที่เลือกไม่ได้ขายในร้านออนไลน์');
    }
  }

  private picture(dataUrl: unknown): string {
    if (typeof dataUrl !== 'string' || dataUrl.length > SHOP_HOME_LIMITS.bannerMaxDataUrl) throw new BadRequestException('รูปใหญ่เกินไป');
    const img = decodeImageDataUrl(dataUrl);
    if (!img || !['image/jpeg', 'image/png', 'image/webp'].includes(img.contentType)) throw new BadRequestException('ใช้รูป JPG, PNG หรือ WebP');
    return dataUrl;
  }

  private title(v: unknown): string | null {
    const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, SHOP_HOME_LIMITS.bannerTitleMax) : '';
    return t || null;
  }

  async createBanner(body: any, user: any) {
    const count = await this.prisma.onlineShopBanner.count();
    if (count >= SHOP_HOME_LIMITS.maxBanners) throw new BadRequestException(`มีแบนเนอร์ได้สูงสุด ${SHOP_HOME_LIMITS.maxBanners} รูป`);
    const dataUrl = this.picture(body?.dataUrl);
    const link = normalizeBannerLink(body?.link?.kind, body?.link?.value);
    await this.checkLink(link);
    const last = await this.prisma.onlineShopBanner.aggregate({ _max: { sortOrder: true } });
    const row = await this.prisma.onlineShopBanner.create({
      data: { dataUrl, title: this.title(body?.title), linkKind: link.kind, linkValue: link.value || null, sortOrder: (last._max.sortOrder ?? -1) + 1 },
      select: { id: true },
    });
    await this.audit(user, 'ONLINE_SHOP_BANNER_ADD', row.id, { title: this.title(body?.title), link });
    return this.adminHome();
  }

  /** Title, link, shown / hidden, or a new picture. */
  async updateBanner(id: string, body: any, user: any) {
    const before = await this.prisma.onlineShopBanner.findUnique({ where: { id: String(id).slice(0, 64) }, select: { id: true, title: true, linkKind: true, linkValue: true, isActive: true } });
    if (!before) throw new NotFoundException('ไม่พบแบนเนอร์');
    const data: Prisma.OnlineShopBannerUpdateInput = {};
    if (body && 'title' in body) data.title = this.title(body.title);
    if (body?.link) {
      const link = normalizeBannerLink(body.link.kind, body.link.value);
      await this.checkLink(link);
      data.linkKind = link.kind;
      data.linkValue = link.value || null;
    }
    if (typeof body?.isActive === 'boolean') data.isActive = body.isActive;
    if (body?.dataUrl !== undefined) data.dataUrl = this.picture(body.dataUrl);
    await this.prisma.onlineShopBanner.update({ where: { id: before.id }, data });
    const { dataUrl: _omit, ...changed } = data as Record<string, unknown>;
    await this.audit(user, 'ONLINE_SHOP_BANNER_EDIT', before.id, { before, changed, newPicture: body?.dataUrl !== undefined });
    return this.adminHome();
  }

  async deleteBanner(id: string, user: any) {
    const row = await this.prisma.onlineShopBanner.findUnique({ where: { id: String(id).slice(0, 64) }, select: { id: true, title: true, linkKind: true, linkValue: true } });
    if (!row) throw new NotFoundException('ไม่พบแบนเนอร์');
    await this.prisma.onlineShopBanner.delete({ where: { id: row.id } });
    await this.audit(user, 'ONLINE_SHOP_BANNER_DELETE', row.id, row);
    return this.adminHome();
  }

  /** New order: the ids in the order the owner wants; ids not listed keep their place after them. */
  async reorderBanners(body: any, user: any) {
    const ids: string[] = Array.isArray(body?.ids) ? body.ids.filter((x: unknown) => typeof x === 'string').slice(0, 50) : [];
    const rows = await this.prisma.onlineShopBanner.findMany({ select: { id: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
    const known = new Set(rows.map((r) => r.id));
    const order = [...ids.filter((x, i) => known.has(x) && ids.indexOf(x) === i), ...rows.map((r) => r.id).filter((x) => !ids.includes(x))];
    await this.prisma.$transaction(order.map((id, i) => this.prisma.onlineShopBanner.update({ where: { id }, data: { sortOrder: i } })));
    await this.audit(user, 'ONLINE_SHOP_BANNER_ORDER', '-', { order });
    return this.adminHome();
  }

  private async audit(user: any, action: string, entityId: string, details: unknown) {
    await this.prisma.auditLog
      .create({ data: { userId: user?.id ?? null, action, entity: 'OnlineShopBanner', entityId, details: details as any } })
      .catch((e) => this.log.warn(`audit log failed: ${e?.message || e}`));
  }
}
