import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Injectable, NestInterceptor, NotFoundException, Param, Patch, Post, Put, Query, Request, Res, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { RequirePermissions, Roles } from '../auth/roles.decorator';
import { OnlineShopService, PublicCtx } from './online-shop.service';
import { LineStaffService } from './line-staff.service';
import { LineChatService } from './line-chat.service';
import { ShopHomeService } from './shop-home.service';
import { PosBillLineService } from './pos-bill-line.service';
import { isPublicRequest } from './public-exposure';
import { readSession } from './shop-session';

/** Client address: behind our gateway / Next proxy (loopback) the forwarded address, else the socket. */
function clientIp(req: any): string {
  const sock = String(req.socket?.remoteAddress || req.ip || '');
  const loop = sock === '127.0.0.1' || sock === '::1' || sock === '::ffff:127.0.0.1';
  const fwd = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (loop && fwd) || sock || 'unknown';
}

function ctxOf(req: any): PublicCtx {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const isPublic = isPublicRequest(req.headers);
  const session = token ? readSession(token) : null;
  // test profiles exist only for trying the shop inside the store: never accepted from the internet
  return { ip: clientIp(req), isPublic, session: session && session.dev && isPublic ? null : session };
}

/** A picture that is the same for everyone (product photo, banner): cached a day, never run as anything but an image. */
function sendPicture(res: Response, img: { contentType: string; body: Buffer }) {
  res.setHeader('Content-Type', img.contentType);
  res.removeHeader('Vary');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.status(200).end(img.body);
}

/**
 * Shop answers depend on who asks (member price level, cart, orders): never stored by the browser, the LINE in-app
 * browser, Cloudflare or any proxy (a cached retail answer must never reach a member). Photos / QR set their own.
 */
@Injectable()
export class ShopNoStoreInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const res = context.switchToHttp().getResponse();
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Vary', 'Authorization');
    return next.handle();
  }
}

/**
 * The shop page's API: the ONLY routes reachable through the Cloudflare Tunnel (public-exposure.ts).
 * No staff JWT here; customers carry a shop session token (LIFF ID token verified by LINE).
 */
@UseInterceptors(ShopNoStoreInterceptor)
@Controller('public/shop')
export class OnlineShopPublicController {
  constructor(
    private readonly shop: OnlineShopService,
    private readonly home: ShopHomeService,
    private readonly bills: PosBillLineService,
  ) {}

  @Get('config')
  config(@Request() req: any) {
    return this.shop.publicConfig(ctxOf(req));
  }

  @Post('session')
  session(@Request() req: any, @Body() body: any) {
    return this.shop.createSession(ctxOf(req), body);
  }

  @Get('me')
  me(@Request() req: any) {
    const ctx = ctxOf(req);
    this.shop.hit(ctx);
    return this.shop.me(ctx);
  }

  @Get('categories')
  categories(@Request() req: any) {
    return this.shop.categories(ctxOf(req));
  }

  @Get('products')
  products(@Request() req: any, @Query() q: any) {
    return this.shop.catalogue(ctxOf(req), q);
  }

  /** one product (a banner that opens a product, docs/online-shop-home.md) */
  @Get('products/:id')
  product(@Request() req: any, @Param('id') id: string) {
    return this.shop.publicProduct(ctxOf(req), id);
  }

  /** the shop logo for the shop header (docs/online-shop-home.md) */
  @Get('logo')
  async logo(@Request() req: any, @Res() res: Response) {
    this.shop.hitPicture(ctxOf(req));
    const img = await this.home.shopLogo();
    if (!img) throw new NotFoundException('ไม่พบรูป');
    sendPicture(res, img);
  }

  /** a home-page banner picture (active banners only; ?v= in the address changes with the picture) */
  @Get('banners/:id/image')
  async bannerImage(@Request() req: any, @Param('id') id: string, @Res() res: Response) {
    this.shop.hitPicture(ctxOf(req));
    const img = await this.home.bannerImage(id);
    if (!img) throw new NotFoundException('ไม่พบรูป');
    sendPicture(res, img);
  }

  /** photos of one product for the zoom viewer (docs/online-shop-catalog-redesign.md) */
  @Get('products/:id/images')
  productImages(@Request() req: any, @Param('id') id: string) {
    return this.shop.productImages(ctxOf(req), id);
  }

  /** "♥ โปรด" grid (the same as /products?view=favorites): linked members only */
  @Get('favorites')
  favorites(@Request() req: any, @Query() q: any) {
    return this.shop.catalogue(ctxOf(req), { ...q, view: 'favorites' });
  }

  /** ♥ on. POST (not PUT / DELETE): the tunnel gateway passes only GET / HEAD / POST / OPTIONS. */
  @Post('favorites/:productId')
  addFavorite(@Request() req: any, @Param('productId') productId: string) {
    return this.shop.addFavorite(ctxOf(req), productId);
  }

  /** ♥ off */
  @Post('favorites/:productId/remove')
  removeFavorite(@Request() req: any, @Param('productId') productId: string) {
    return this.shop.removeFavorite(ctxOf(req), productId);
  }

  /** "↻ สั่งบ่อย" grid (the same as /products?view=frequent) */
  @Get('frequent')
  frequent(@Request() req: any, @Query() q: any) {
    return this.shop.catalogue(ctxOf(req), { ...q, view: 'frequent' });
  }

  /** product photo: thumbnail, or ?size=full for the zoom viewer */
  @Get('images/:id')
  async image(@Request() req: any, @Param('id') id: string, @Query('size') size: string, @Res() res: Response) {
    const img = await this.shop.image(ctxOf(req), id, size);
    if (!img) throw new NotFoundException('ไม่พบรูป');
    sendPicture(res, img);
  }

  /** a POS bill picture sent to a member's LINE (signed link; docs/pos-bill-image.md): LINE's servers load it */
  @Get('bill/:file')
  async billPicture(@Param('file') file: string, @Query('s') s: string, @Request() req: any, @Res() res: Response) {
    this.shop.hitPicture(ctxOf(req));
    const img = await this.bills.picture(file, String(s || ''));
    if (!img) throw new NotFoundException('ไม่พบรูป');
    res.setHeader('Content-Type', img.contentType);
    res.removeHeader('Vary');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.status(200).end(img.body);
  }

  @Get('qr/:file')
  async qr(@Param('file') file: string, @Query('a') a: string, @Query('s') s: string, @Res() res: Response) {
    const id = String(file || '').replace(/\.png$/, '');
    const png = await this.shop.qrImage(id, String(a || ''), String(s || ''));
    if (!png) throw new NotFoundException('ไม่พบ QR');
    res.setHeader('Content-Type', 'image/png');
    res.removeHeader('Vary');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.status(200).end(png);
  }

  @Post('quote')
  quote(@Request() req: any, @Body() body: any) {
    return this.shop.quote(ctxOf(req), body);
  }

  @Post('orders')
  placeOrder(@Request() req: any, @Body() body: any) {
    return this.shop.placeOrder(ctxOf(req), body);
  }

  @Get('orders')
  myOrders(@Request() req: any) {
    return this.shop.myOrders(ctxOf(req));
  }

  @Get('orders/:id')
  myOrder(@Request() req: any, @Param('id') id: string) {
    return this.shop.myOrder(ctxOf(req), id);
  }

  @Post('orders/:id/cancel')
  cancel(@Request() req: any, @Param('id') id: string) {
    return this.shop.cancelMine(ctxOf(req), id);
  }

  @Post('link')
  link(@Request() req: any, @Body() body: any) {
    return this.shop.requestLink(ctxOf(req), body);
  }

  /** "ผูก LINE" QR from the counter (docs/line-link-qr.md): what it links, then the customer confirms */
  @Get('join')
  joinPreview(@Request() req: any, @Query('t') t: string) {
    return this.shop.joinPreview(ctxOf(req), t);
  }

  @Post('join')
  join(@Request() req: any, @Body() body: any) {
    return this.shop.join(ctxOf(req), body);
  }

  /** "สมัครสมาชิก" QR from the counter: a walk-in types name + phone (docs/line-link-qr.md) */
  @Get('signup')
  signupPreview(@Request() req: any, @Query('t') t: string) {
    return this.shop.signupPreview(ctxOf(req), t);
  }

  @Post('signup')
  signup(@Request() req: any, @Body() body: any) {
    return this.shop.signup(ctxOf(req), body);
  }
}

/** Back office: online orders and LINE link requests (POS_SELL), LINE settings (ADMIN). */
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('online-shop')
export class OnlineShopAdminController {
  constructor(
    private readonly shop: OnlineShopService,
    private readonly lineStaff: LineStaffService,
    private readonly lineChats: LineChatService,
    private readonly home: ShopHomeService,
    private readonly bills: PosBillLineService,
  ) {}

  /** POS "ส่ง LINE": is this member linked to LINE (docs/pos-bill-image.md) */
  @RequirePermissions('POS_SELL')
  @Get('bill-image/status')
  billImageStatus(@Query('customerId') customerId: string) {
    return this.bills.status(String(customerId || ''));
  }

  /** POS "ไลน์ร้าน": can bills go to the shop's LINE group */
  @RequirePermissions('POS_SELL')
  @Get('bill-image/shop-status')
  billImageShopStatus() {
    return this.bills.shopStatus();
  }

  /** POS "ส่ง LINE" / "ไลน์ร้าน": body { target?, customerId?, pictures, orderId?, payment? } (pictures drawn by the POS; see PosBillLineService.send) */
  @RequirePermissions('POS_SELL')
  @Post('bill-image/line')
  billImageLine(@Body() body: any, @Request() req: any) {
    return this.bills.send(body, req.user);
  }

  /** POS: customers' LINE OA chats waiting for an answer (docs/pos-line-chat-alert.md) */
  @RequirePermissions('POS_SELL')
  @Get('line-chats/waiting')
  lineChatsWaiting() {
    return this.lineChats.waiting();
  }

  /** POS "ตอบแล้ว": body { lineUserId?, before? } (one chat, or all; messages up to `before`) */
  @RequirePermissions('POS_SELL')
  @Post('line-chats/seen')
  lineChatsSeen(@Body() body: any, @Request() req: any) {
    return this.lineChats.seen(body, req.user?.id ?? null);
  }

  @RequirePermissions('POS_SELL')
  @Get('counts')
  counts(@Query() q: any) {
    return this.shop.counts(q);
  }

  /** POS "ค่าส่ง" button (F7): the system service product the fee line is sold as (created on first use) */
  @RequirePermissions('POS_SELL')
  @Get('delivery-product')
  async deliveryProduct() {
    const p = await this.shop.ensureDeliveryProduct();
    return { id: p.id, sku: p.sku, name: p.name, unit: p.unit || 'ครั้ง' };
  }

  /** บิลสั่งของ keyed in the back office (docs/quotations-and-picking-check.md); returns the order's detail */
  @RequirePermissions('POS_SELL')
  @Post('backoffice-orders')
  async createBackoffice(@Body() body: any, @Request() req: any) {
    return this.shop.addBackofficeOrder(body, req.user);
  }

  @RequirePermissions('POS_SELL')
  @Get('orders')
  list(@Query() q: any) {
    return this.shop.list(q);
  }

  @RequirePermissions('POS_SELL')
  @Get('orders/:id')
  detail(@Param('id') id: string) {
    return this.shop.detail(id);
  }

  @RequirePermissions('POS_SELL')
  @Patch('orders/:id')
  update(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.update(id, body, req.user);
  }

  @RequirePermissions('POS_SELL')
  @Post('orders/:id/accept')
  accept(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.accept(id, body, req.user);
  }

  @RequirePermissions('POS_SELL')
  @Post('orders/:id/reject')
  reject(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.reject(id, body, req.user);
  }

  @RequirePermissions('POS_SELL')
  @Post('orders/:id/status')
  status(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.setStatus(id, body, req.user);
  }

  /** "รับจัดออเดอร์นี้" (claim lock); body { takeover: true } = ADMIN / MANAGER take it from someone else */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/claim')
  claim(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.claim(id, body, req.user);
  }

  /** "ปล่อยงาน" */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/release')
  release(@Param('id') id: string, @Request() req: any) {
    return this.shop.release(id, req.user);
  }

  /** picking slip data (claims the order, counts the print) */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/picking-slip')
  pickingSlip(@Param('id') id: string, @Request() req: any) {
    return this.shop.pickingSlip(id, req.user);
  }

  /** บิลส่งของ data (read only: no claim, no status change) */
  @RequirePermissions('POS_SELL')
  @Get('orders/:id/delivery-note')
  deliveryNote(@Param('id') id: string) {
    return this.shop.deliveryNote(id);
  }

  /** a delivery note was printed (audit log, print count) */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/delivery-note/print')
  deliveryNotePrinted(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.recordDeliveryNotePrint(id, req.user, body);
  }

  /** "จัดของเสร็จ": records the picker, ends the claim, status READY */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/picked')
  picked(@Param('id') id: string, @Request() req: any) {
    return this.shop.markPicked(id, req.user);
  }

  /** POS "พักบิล" of an online order open at this machine: the edits go back to it (docs/pos-stale-build-and-online-hold.md) */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/pos-hold')
  posHold(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.posHold(id, body, req.user);
  }

  /** "คิดราคาสมาชิกใหม่": every line at the member's current level (unpaid orders; docs/online-order-member-level.md) */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/member-price')
  memberPrice(@Param('id') id: string, @Request() req: any) {
    return this.shop.memberPrice(id, req.user);
  }

  /** open as a POS bill (any cashier, no claim; records the terminal): body { terminalId, force } */
  @RequirePermissions('POS_SELL')
  @Post('orders/:id/pos')
  pos(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.posPayload(id, req.user, { terminalId: body?.terminalId, force: body?.force === true });
  }

  /** level names + products without a price at each member level (customers page note); counts only */
  @Get('level-coverage')
  levelCoverage() {
    return this.shop.levelCoverage();
  }

  @RequirePermissions('POS_SELL')
  @Get('link-requests')
  linkRequests(@Query() q: any) {
    return this.shop.linkRequests(q);
  }

  @RequirePermissions('POS_SELL')
  @Post('link-requests/:id/decide')
  decide(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.shop.decideLink(id, body, req.user);
  }

  @RequirePermissions('POS_SELL', 'MANAGE_DEBTS', 'VIEW_REPORTS')
  @Get('customers/:id/line')
  linked(@Param('id') id: string) {
    return this.shop.linkedAccounts(id);
  }

  /** "ผูก LINE" QR for one member (docs/line-link-qr.md); the service asks for the link-approval right (POS_DISCOUNT) */
  @RequirePermissions('POS_SELL')
  @Post('customers/:id/line-qr')
  lineQr(@Param('id') id: string, @Request() req: any) {
    return this.shop.linkQr(id, req.user);
  }

  /** "สมัครสมาชิก" QR for a walk-in with no member record, and what became of it (docs/line-link-qr.md) */
  @RequirePermissions('POS_SELL')
  @Post('line-signup-qr')
  signupQr(@Request() req: any) {
    return this.shop.signupQr(req.user);
  }

  @RequirePermissions('POS_SELL')
  @Get('line-signup-qr/:nonce')
  signupStatus(@Param('nonce') nonce: string) {
    return this.shop.signupStatus(nonce);
  }

  @RequirePermissions('POS_SELL')
  @Delete('line/:lineUserId')
  unlink(@Param('lineUserId') lineUserId: string, @Request() req: any) {
    return this.shop.unlink(lineUserId, req.user);
  }

  @Roles('ADMIN')
  @Get('config')
  config() {
    return this.shop.adminConfig();
  }

  @Roles('ADMIN')
  @Put('config')
  saveConfig(@Body() body: any) {
    return this.shop.saveConfig(body);
  }

  /** การ์ดสินค้าร้านออนไลน์: what the shop's product cards show (docs/online-shop-card-layout.md) */
  @RequirePermissions('MANAGE_SETTINGS')
  @Get('card-layout')
  cardLayout() {
    return this.shop.cardLayout();
  }

  /** real products for the preview on that page */
  @RequirePermissions('MANAGE_SETTINGS')
  @Get('card-layout/sample')
  cardLayoutSample(@Query() q: any) {
    return this.shop.cardLayoutSample(q);
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Put('card-layout')
  saveCardLayout(@Body() body: any, @Request() req: any) {
    return this.shop.saveCardLayout(body, req.user);
  }

  /** หน้าแรกร้านออนไลน์: banners + popular search words (docs/online-shop-home.md) */
  @RequirePermissions('MANAGE_SETTINGS')
  @Get('home')
  homeSettings() {
    return this.home.adminHome();
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Put('home/keywords')
  saveKeywords(@Body() body: any, @Request() req: any) {
    return this.home.saveKeywords(body, req.user);
  }

  /** which categories / สินค้าใหม่ the home page shows (docs/online-shop-photos-home-visibility.md) */
  @RequirePermissions('MANAGE_SETTINGS')
  @Put('home/sections')
  saveHomeSections(@Body() body: any, @Request() req: any) {
    return this.home.saveHomeSections(body, req.user);
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Post('home/banners')
  addBanner(@Body() body: any, @Request() req: any) {
    return this.home.createBanner(body, req.user);
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Post('home/banners/order')
  orderBanners(@Body() body: any, @Request() req: any) {
    return this.home.reorderBanners(body, req.user);
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Patch('home/banners/:id')
  editBanner(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.home.updateBanner(id, body, req.user);
  }

  @RequirePermissions('MANAGE_SETTINGS')
  @Delete('home/banners/:id')
  removeBanner(@Param('id') id: string, @Request() req: any) {
    return this.home.deleteBanner(id, req.user);
  }

  /** the picture of any banner (hidden ones too) for the owner's page */
  @RequirePermissions('MANAGE_SETTINGS')
  @Get('home/banners/:id/image')
  async adminBannerImage(@Param('id') id: string, @Res() res: Response) {
    const img = await this.home.adminBannerImage(id);
    if (!img) throw new NotFoundException('ไม่พบรูป');
    sendPicture(res, img);
  }

  @Roles('ADMIN')
  @Post('config/test-line')
  testLine() {
    return this.shop.testLine();
  }

  /** LINE groups the bot is in (from the webhook) + the chosen staff group */
  @Roles('ADMIN')
  @Get('line/groups')
  lineGroups() {
    return this.lineStaff.groups();
  }

  /** "ส่งข้อความทดสอบ" to a group */
  @Roles('ADMIN')
  @Post('line/groups/:groupId/test')
  testGroup(@Param('groupId') groupId: string) {
    return this.lineStaff.testGroup(groupId);
  }
}
