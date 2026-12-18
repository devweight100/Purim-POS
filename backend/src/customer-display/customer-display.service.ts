import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { ServerControlService } from '../server-control/server-control.service';
import { DISPLAY_TOKEN_RE, normalizePairingCode, parseDisplaySnapshot } from '../../../shared/src/customer-display';
import { PairingStore } from './pairing-store';
import { DisplayRelay, type RelaySubscriber } from './display-relay';

const MAX_LABEL = 60;
const SWEEP_MS = 15_000;

export const hashDisplayToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface DisplayDeviceRow {
  id: string;
  label: string;
  terminalId: string;
  terminalName: string | null;
  connected: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
  lastIp: string | null;
}

function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  return s || null;
}

/** Customer display (iPad): pairing, display tokens and the live relay (docs/customer-display-ipad.md). */
@Injectable()
export class CustomerDisplayService implements OnModuleDestroy {
  readonly pairing = new PairingStore();
  readonly relay = new DisplayRelay();
  private readonly sweeper: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly serverControl: ServerControlService,
  ) {
    this.sweeper = setInterval(() => this.relay.sweep(), SWEEP_MS);
    this.sweeper.unref?.();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  // ─── iPad side (no staff login) ───

  startPairing(ip: string) {
    const r = this.pairing.start(ip);
    if (!r) throw new HttpException('ขอรหัสบ่อยเกินไป กรุณารอสักครู่', HttpStatus.TOO_MANY_REQUESTS);
    return r;
  }

  pairingStatus(code: unknown, secret: unknown) {
    const c = normalizePairingCode(code);
    if (!c || typeof secret !== 'string') throw new NotFoundException('รหัสหมดอายุ');
    const s = this.pairing.status(c, secret);
    if (!s) throw new NotFoundException('รหัสหมดอายุ');
    return s;
  }

  /** Token -> active device, or 401. */
  async deviceForToken(token: unknown) {
    if (typeof token !== 'string' || !DISPLAY_TOKEN_RE.test(token)) throw new UnauthorizedException('จอนี้ยังไม่ได้จับคู่');
    const device = await this.prisma.customerDisplayDevice.findUnique({ where: { tokenHash: hashDisplayToken(token) } });
    if (!device || device.revokedAt) throw new UnauthorizedException('จอนี้ถูกยกเลิกการจับคู่แล้ว');
    return device;
  }

  async describe(token: unknown) {
    const d = await this.deviceForToken(token);
    return { id: d.id, label: d.label, terminalId: d.terminalId, terminalName: this.serverControl.terminalName(d.terminalId) };
  }

  /** Registers a stream; returns the cleanup. lastSeen is written on connect and on disconnect. */
  attach(device: { id: string; terminalId: string }, ip: string, sub: Omit<RelaySubscriber, 'deviceId'>): () => void {
    const full: RelaySubscriber = { deviceId: device.id, ...sub };
    const off = this.relay.subscribe(device.terminalId, full);
    void this.touch(device.id, ip);
    sub.push(this.relay.current(device.terminalId));
    this.events.emit('customerDisplay', [device.id]);
    return () => {
      off();
      void this.touch(device.id, ip);
      this.events.emit('customerDisplay', [device.id]);
    };
  }

  private async touch(id: string, ip: string) {
    try {
      await this.prisma.customerDisplayDevice.update({ where: { id }, data: { lastSeenAt: new Date(), lastIp: ip.slice(0, 64) } });
    } catch {
      /* deleted meanwhile */
    }
  }

  /** The fixed QR picture of a bank account (stored as a data URL), for the display's payment screen. */
  async bankQr(token: unknown, bankAccountId: string): Promise<{ type: string; body: Buffer }> {
    await this.deviceForToken(token);
    const acc = await this.prisma.bankAccount.findUnique({ where: { id: bankAccountId }, select: { qrCodeUrl: true } });
    const m = acc?.qrCodeUrl?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!acc || !m) throw new NotFoundException('ไม่พบรูป QR');
    return { type: m[1], body: Buffer.from(m[2], 'base64') };
  }

  // ─── cashier side (logged in) ───

  async approvePairing(code: unknown, terminalId: string, terminalName: string | undefined, user: { id?: string } | undefined, throttleKey: string) {
    if (this.pairing.isLocked(throttleKey)) throw new HttpException('ใส่รหัสผิดหลายครั้ง กรุณารอ 15 นาที', HttpStatus.TOO_MANY_REQUESTS);
    const c = normalizePairingCode(code);
    if (!c || !this.pairing.canApprove(c, throttleKey)) throw new BadRequestException('รหัสไม่ถูกต้องหรือหมดอายุ ดูรหัสใหม่ที่ไอแพด');
    const token = randomBytes(32).toString('base64url');
    const name = terminalName || this.serverControl.terminalName(terminalId) || null;
    const count = await this.prisma.customerDisplayDevice.count({ where: { terminalId, revokedAt: null } });
    const label = cleanLabel(`จอลูกค้า ${name ?? terminalId.slice(0, 6).toUpperCase()}${count ? ` (${count + 1})` : ''}`) ?? 'จอลูกค้า';
    const device = await this.prisma.$transaction(async (tx) => {
      const d = await tx.customerDisplayDevice.create({
        data: { label, terminalId, tokenHash: hashDisplayToken(token), createdById: user?.id ?? null },
      });
      await tx.auditLog.create({
        data: { userId: user?.id ?? null, action: 'CUSTOMER_DISPLAY_PAIR', entity: 'CustomerDisplayDevice', entityId: d.id, details: { label, terminalId, terminalName: name } },
      });
      return d;
    });
    this.pairing.complete(c, { token, deviceId: device.id, label, terminalName: name });
    this.events.emit('customerDisplay', [device.id]);
    return { id: device.id, label };
  }

  /** Validated snapshot -> relay. Returns whether it was forwarded. */
  publish(terminalId: string, raw: unknown): boolean {
    const snapshot = parseDisplaySnapshot(raw);
    if (!snapshot) throw new BadRequestException('ข้อมูลจอลูกค้าไม่ถูกต้อง');
    return this.relay.publish(terminalId, snapshot);
  }

  async list(where: { terminalId?: string } = {}): Promise<DisplayDeviceRow[]> {
    const rows = await this.prisma.customerDisplayDevice.findMany({
      where: { revokedAt: null, ...(where.terminalId ? { terminalId: where.terminalId } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const connected = this.relay.connectedDeviceIds();
    return rows.map((d) => ({
      id: d.id,
      label: d.label,
      terminalId: d.terminalId,
      terminalName: this.serverControl.terminalName(d.terminalId),
      connected: connected.has(d.id),
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      lastIp: d.lastIp,
    }));
  }

  async rename(id: string, rawLabel: unknown, user: { id?: string } | undefined) {
    const label = cleanLabel(rawLabel);
    if (!label) throw new BadRequestException('กรุณาใส่ชื่อจอ');
    const d = await this.prisma.customerDisplayDevice.findUnique({ where: { id } });
    if (!d || d.revokedAt) throw new NotFoundException('ไม่พบจอนี้');
    await this.prisma.$transaction([
      this.prisma.customerDisplayDevice.update({ where: { id }, data: { label } }),
      this.prisma.auditLog.create({ data: { userId: user?.id ?? null, action: 'CUSTOMER_DISPLAY_RENAME', entity: 'CustomerDisplayDevice', entityId: id, details: { from: d.label, to: label } } }),
    ]);
    this.events.emit('customerDisplay', [id]);
    return { id, label };
  }

  /** Unpair. With `terminalId` (cashier on the till), only a display of that till. */
  async revoke(id: string, user: { id?: string } | undefined, onlyTerminalId?: string) {
    const d = await this.prisma.customerDisplayDevice.findUnique({ where: { id } });
    if (!d || d.revokedAt || (onlyTerminalId && d.terminalId !== onlyTerminalId)) throw new NotFoundException('ไม่พบจอนี้');
    await this.prisma.$transaction([
      this.prisma.customerDisplayDevice.update({ where: { id }, data: { revokedAt: new Date() } }),
      this.prisma.auditLog.create({ data: { userId: user?.id ?? null, action: 'CUSTOMER_DISPLAY_UNPAIR', entity: 'CustomerDisplayDevice', entityId: id, details: { label: d.label, terminalId: d.terminalId } } }),
    ]);
    this.relay.revoke(id);
    this.events.emit('customerDisplay', [id]);
    return { ok: true };
  }
}
