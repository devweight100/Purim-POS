import { Body, Controller, Delete, Get, HttpCode, MessageEvent, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, Sse, UseGuards, BadRequestException } from '@nestjs/common';
import { Observable } from 'rxjs';
import { JwtAuthGuard } from '../auth/auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { clientIp } from '../auth/login-throttle';
import { parseTerminalId, parseTerminalName } from '../server-control/telemetry-input';
import { DISPLAY_MAX_SNAPSHOT_BYTES } from '../../../shared/src/customer-display';
import { CustomerDisplayService } from './customer-display.service';
import type { RelayEvent } from './display-relay';
import { DisplayTokenGuard } from './display-token.guard';
import { DISPLAY_PING_MS } from '../../../shared/src/customer-display';

const PING_MS = DISPLAY_PING_MS;

/**
 * Customer display (iPad) API, docs/customer-display-ipad.md. LAN only: none of these paths is in the tunnel
 * allowlist (shared/src/public-exposure.ts), and the staff remote host needs a Cloudflare Access login first.
 *
 * No staff login (the iPad): POST pair/start, GET pair/status, GET me, GET stream - the last two need the display
 * token, which can only read its own till's snapshots.
 */
@Controller('customer-display')
export class CustomerDisplayController {
  constructor(private readonly service: CustomerDisplayService) {}

  // ─── iPad ───

  @Post('pair/start')
  @HttpCode(200)
  startPairing(@Req() req: any) {
    return this.service.startPairing(clientIp(req));
  }

  @Get('pair/status')
  pairingStatus(@Query('code') code: unknown, @Query('s') secret: unknown) {
    return this.service.pairingStatus(code, secret);
  }

  @Get('me')
  me(@Query('t') token: unknown) {
    return this.service.describe(token);
  }

  /** Fixed bank QR picture for the payment screen (an <img> cannot send headers: token as ?t=). */
  @Get('bank-qr/:id')
  async bankQr(@Param('id', ParseUUIDPipe) id: string, @Query('t') token: unknown, @Res() res: any) {
    const img = await this.service.bankQr(token, id);
    res.set({ 'Content-Type': img.type, 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' });
    res.send(img.body);
  }

  /**
   * EventSource cannot send headers, so the display token is ?t= (like /api/events/stream?token=). The guard checks
   * it BEFORE the stream starts, so a wrong / revoked token is a real 401 (inside an SSE handler it would be a 200
   * with an error event).
   */
  @UseGuards(DisplayTokenGuard)
  @Sse('stream')
  stream(@Req() req: any): Observable<MessageEvent> {
    const device = req.customerDisplay as { id: string; terminalId: string };
    const ip = clientIp(req);
    return new Observable<MessageEvent>((sub) => {
      const push = (e: RelayEvent) => sub.next({ type: e.type, data: e.type === 'snapshot' ? e.snapshot : { at: new Date().toISOString() } });
      const detach = this.service.attach(device, ip, { push, end: () => sub.complete() });
      const ping = setInterval(() => sub.next({ type: 'ping', data: { at: new Date().toISOString() } }), PING_MS);
      return () => {
        clearInterval(ping);
        detach();
      };
    });
  }

  // ─── cashier (logged in, any role that can open the POS) ───

  /** The cashier types the iPad's code on the till: the display is bound to THIS till's terminal id. */
  @UseGuards(JwtAuthGuard)
  @Post('pair')
  @HttpCode(200)
  approve(@Req() req: any, @Body('code') code: unknown, @Body('terminalId') terminalId: unknown, @Body('terminalName') terminalName: unknown) {
    const id = parseTerminalId(terminalId);
    const key = `${req.user?.id ?? 'unknown'}@${clientIp(req)}`;
    return this.service.approvePairing(code, id, parseTerminalName(terminalName), req.user, key);
  }

  /** Full snapshot of the till's cart / payment. Never awaited by the POS scan path. */
  @UseGuards(JwtAuthGuard)
  @Post('publish')
  @HttpCode(200)
  publish(@Body('terminalId') terminalId: unknown, @Body('snapshot') snapshot: unknown) {
    const id = parseTerminalId(terminalId);
    let size = 0;
    try {
      size = Buffer.byteLength(JSON.stringify(snapshot ?? null));
    } catch {
      throw new BadRequestException('ข้อมูลจอลูกค้าไม่ถูกต้อง');
    }
    if (size > DISPLAY_MAX_SNAPSHOT_BYTES) throw new BadRequestException('ข้อมูลจอลูกค้าใหญ่เกินไป');
    return { forwarded: this.service.publish(id, snapshot) };
  }

  /** Displays paired with this till (the POS decides whether to publish, and shows their status). */
  @UseGuards(JwtAuthGuard)
  @Get('terminal')
  async terminal(@Query('terminalId') terminalId: unknown) {
    const id = parseTerminalId(terminalId);
    return { devices: await this.service.list({ terminalId: id }) };
  }

  /** Unpair a display of this till (from the POS pairing dialog). */
  @UseGuards(JwtAuthGuard)
  @Delete('terminal/devices/:id')
  unpairFromTill(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Query('terminalId') terminalId: unknown) {
    return this.service.revoke(id, req.user, parseTerminalId(terminalId));
  }

  // ─── back office (ตั้งค่า > เครื่องพิมพ์และลิ้นชัก) ───

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Get('devices')
  async devices() {
    return { devices: await this.service.list() };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Patch('devices/:id')
  rename(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body('label') label: unknown) {
    return this.service.rename(id, label, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'MANAGER')
  @Delete('devices/:id')
  revoke(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.revoke(id, req.user);
  }
}
