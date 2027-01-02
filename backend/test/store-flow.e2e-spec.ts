/**
 * End-to-end store flow against a real PostgreSQL test database.
 *
 *   DATABASE_URL=postgresql://user:pass@localhost:5433/pos_test npm run test:e2e
 *
 * Use a NEW, EMPTY database (e.g. `createdb pos_test`): the suite runs `prisma migrate deploy`
 * and the seed itself. SAFETY: the database name must contain "test" (otherwise the suite is
 * skipped) and it refuses to run when the database already has sales.
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import request from 'supertest';
import * as httpModule from 'http';
import { AppModule } from '../src/app.module';
import { PrismaClient } from '@prisma/client';
import * as legacy from './legacy/reports-client-legacy';
import * as legacyPayables from './legacy/payables-client-legacy';
import * as legacyClaims from './legacy/claims-client-legacy';
import * as legacyScreens from './legacy/claims-screens-legacy';
import { valueStock } from '../src/reports/reports.service';
import { ServerControlService } from '../src/server-control/server-control.service';
import { ProductsService } from '../src/products/products.service';
import { docPeriod, nextDocNumber } from '../src/common/doc-number';
import { realtimeBus, RealtimeEvent } from '../src/events/events.service';
import { LineStaffService, lineSignatureOk } from '../src/online-shop/line-staff.service';
import { LineChatService, linePreview } from '../src/online-shop/line-chat.service';
import { LineService } from '../src/online-shop/line.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createHmac } from 'crypto';
import { FAKE_STAFF_HOST, startFakeAccess, withEnv, type FakeAccess } from './fake-cf-access';
import { cartTotals, checkoutLineDiscount, migrateLegacyLineDiscount, type CartLineInput } from '../../shared/src/pricing';
import { resolveSuppliers, UNKNOWN_SUPPLIER_ID, UNKNOWN_SUPPLIER_NAME } from '../src/claims/claim-supplier';

// staff-alert timer off: the LINE group tests drive LineStaffService.runDue with their own clock
process.env.LINE_ALERT_TICK_MS = '0';
const dbName = (() => { try { return new URL(process.env.DATABASE_URL || '').pathname.slice(1); } catch { return ''; } })();
const enabled = /test/i.test(dbName);
const d = enabled ? describe : describe.skip;
jest.setTimeout(120000);

d('store flow (e2e)', () => {
  let app: INestApplication;
  let http: any;
  let A = ''; // admin token
  let C = ''; // cashier token
  const api = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, token?: string, body?: any) => {
    const r = (http as any)[method]('/api' + path);
    if (token) r.set('Authorization', 'Bearer ' + token);
    return body ? r.send(body) : r;
  };
  const state: Record<string, any> = {};

  beforeAll(async () => {
    execSync('npx prisma migrate deploy', { stdio: 'ignore', env: process.env });
    const prisma = new PrismaClient();
    const existing = await prisma.order.count();
    await prisma.$disconnect();
    if (existing > 0) throw new Error(`Test database "${dbName}" already has data — create a fresh empty database for e2e tests`);
    execSync('npx prisma db seed', { stdio: 'ignore', env: process.env });
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ rawBody: true }); // raw bytes for the LINE webhook signature (main.ts: captureLineRawBody)
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    (app as any).useBodyParser('json', { limit: '50mb' }); // as main.ts (bulk imports)
    await app.init();
    http = request(app.getHttpServer());
  });
  afterAll(async () => { await app?.close(); });

  describe('security', () => {
    it('blocks public registration', async () => {
      await api('post', '/auth/register', undefined, { username: 'x', password: 'x', fullName: 'x', role: 'ADMIN' }).expect(401);
    });
    it('forces a password change after logging in with the default password', async () => {
      const r = await api('post', '/auth/login', undefined, { username: 'admin', password: 'admin123' }).expect(201);
      expect(r.body.user.mustChangePassword).toBe(true);
      await api('get', '/products', r.body.access_token).expect(403);
      await api('post', '/auth/change-password', r.body.access_token, { currentPassword: 'admin123', newPassword: 'Admin@test99', newPin: '7391' }).expect(201);
      A = (await api('post', '/auth/login', undefined, { username: 'admin', password: 'Admin@test99' }).expect(201)).body.access_token;
      const c = await api('post', '/auth/login', undefined, { username: 'cashier1', password: 'cashier123' });
      await api('post', '/auth/change-password', c.body.access_token, { currentPassword: 'cashier123', newPassword: 'Cash@test99', newPin: '8264' }).expect(201);
      C = (await api('post', '/auth/login', undefined, { username: 'cashier1', password: 'Cash@test99' })).body.access_token;
    });
    it('a login lasts 30 days (owner 2026-12-10: was 24 h, signed out every day)', async () => {
      const payload = JSON.parse(Buffer.from(A.split('.')[1], 'base64url').toString());
      expect(payload.exp - payload.iat).toBe(30 * 24 * 60 * 60);
    });
    it('cashier cannot change roles', async () => {
      const me = (await api('get', '/auth/me', C)).body;
      await api('patch', `/auth/users/${me.id}`, C, { role: 'ADMIN' }).expect(403);
    });
    it('locks PIN login after 5 wrong attempts', async () => {
      for (let i = 0; i < 5; i++) await api('post', '/auth/login-pin', undefined, { pin: String(9990 + i) }).expect(401);
      await api('post', '/auth/login-pin', undefined, { pin: '8264' }).expect(429);
    });
  });

  describe('selling', () => {
    it('opens a shift and sets opening balances', async () => {
      const accounts = (await api('get', '/finance/accounts', A).expect(200)).body;
      for (const a of accounts.filter((x: any) => x.type !== 'CASH_DRAWER')) {
        await api('post', `/finance/accounts/${a.id}/opening`, A, { clientId: randomUUID(), amount: a.type === 'CASH_SAFE' ? 3000 : a.type === 'BANK' ? 50000 : 0 }).expect(201);
      }
      state.safe = accounts.find((a: any) => a.type === 'CASH_SAFE');
      state.bank = accounts.find((a: any) => a.type === 'BANK');
      state.shift = (await api('post', '/shifts/open', C, { startingCash: 1000, terminalId: 'e2e-term' }).expect(201)).body.shift;
      const products = (await api('get', '/products?limit=100', A)).body;
      state.p = (Array.isArray(products) ? products : products.data)[0];
      state.price = Number(state.p.priceLevel1 ?? state.p.basePrice);
    });
    const stock = async () => Number((await api('get', `/products/${state.p.id}/stock`, A)).body.computedStock);
    it('cash sale deducts FIFO stock and records cost', async () => {
      const before = await stock();
      const r = await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: state.shift.id, items: [{ productId: state.p.id, quantity: 3, unitPrice: state.price }], payments: [{ method: 'CASH', amount: state.price * 3 }] }).expect(201);
      expect(Number(r.body.totalCogs)).toBeGreaterThan(0);
      expect(await stock()).toBe(before - 3);
      state.order = r.body;
    });
    it('VAT on sales follows the store setting, not the terminal', async () => {
      const sell = async () => (await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: state.shift.id, vatEnabled: true, items: [{ productId: state.p.id, quantity: 1, unitPrice: state.price }], payments: [{ method: 'CASH', amount: state.price }] }).expect(201)).body;
      const off = await sell();
      expect(Number(off.vatAmount)).toBe(0);
      expect(Number(off.vatRate)).toBe(0);
      await api('patch', '/settings', A, { vatEnabled: true }).expect(200);
      const on = await sell();
      expect(Number(on.vatRate)).toBe(7);
      expect(Number(on.vatAmount)).toBeCloseTo(Math.round((state.price * 7 / 107) * 100) / 100, 2);
      await api('patch', '/settings', A, { vatEnabled: false }).expect(200);
    });
    it('rejects a 0-baht credit line', async () => {
      await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: state.shift.id, items: [{ productId: state.p.id, quantity: 1, unitPrice: state.price }], payments: [{ method: 'CASH', amount: state.price }, { method: 'CREDIT_DEBT', amount: 0 }] }).expect(400);
    });
    it('partial return: 1 of 3 back to stock, cash refunded from the drawer', async () => {
      const before = await stock();
      const item = state.order.items[0];
      const r = await api('post', `/orders/${state.order.id}/returns`, A, { clientReturnId: randomUUID(), items: [{ orderItemId: item.id, quantity: 1 }], refundMethod: 'CASH', shiftId: state.shift.id, reason: 'e2e' }).expect(201);
      expect(r.body.refundAmount).toBeCloseTo(state.price, 2);
      expect(await stock()).toBe(before + 1);
      await api('post', `/orders/${state.order.id}/returns`, A, { clientReturnId: randomUUID(), items: [{ orderItemId: item.id, quantity: 3 }], refundMethod: 'CASH', shiftId: state.shift.id, reason: 'too many' }).expect(400);
      await api('post', `/orders/${state.order.id}/void`, A, { reason: 'x' }).expect(400); // partially returned bills cannot be voided
    });
    it('credit sale, debt receipt and cancelling the receipt', async () => {
      const cust = (await api('post', '/customers', A, { name: 'E2E ลูกค้า', phone: '0800000001' })).body;
      const o = (await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: state.shift.id, customerId: cust.id, items: [{ productId: state.p.id, quantity: 2, unitPrice: state.price }], payments: [{ method: 'CREDIT_DEBT', amount: state.price * 2 }] }).expect(201)).body;
      const pay = (await api('post', `/debts/${o.id}/pay`, C, { amount: state.price, paymentMethod: 'CASH', clientPaymentId: randomUUID(), shiftId: state.shift.id, shiftChoice: 'POS' }).expect(201)).body;
      expect(Number(pay.debt.remainingAmount)).toBeCloseTo(state.price, 2);
      await api('post', `/debts/payments/${pay.payment.id}/cancel`, C, { reason: 'x' }).expect(403); // cashier may not cancel
      const cancelled = (await api('post', `/debts/payments/${pay.payment.id}/cancel`, A, { reason: 'รับผิดบิล' }).expect(201)).body;
      expect(Number(cancelled.debt.remainingAmount)).toBeCloseTo(state.price * 2, 2);
      await api('post', `/debts/payments/${pay.payment.id}/cancel`, A, { reason: 'again' }).expect(400);
    });
    it('closing the shift empties the drawer into the safe', async () => {
      const sum = (await api('get', `/shifts/${state.shift.id}/summary`, C)).body;
      await api('post', `/shifts/${state.shift.id}/close`, C, { actualCash: sum.expectedCash }).expect(201);
      const accounts = (await api('get', '/finance/accounts', A)).body;
      expect(accounts.find((a: any) => a.terminalId === 'e2e-term').balance).toBe(0);
      expect(accounts.find((a: any) => a.id === state.safe.id).balance).toBeCloseTo(3000 - 1000 + sum.expectedCash, 2);
    });
  });

  describe('manager approval', () => {
    const sale = (token: string, unitPrice: number, extra: any = {}, qty = 2) =>
      api('post', '/orders/checkout', token, {
        clientOrderId: randomUUID(), shiftId: state.shift2.id,
        items: [{ productId: state.p.id, quantity: qty, unitPrice }],
        payments: [{ method: 'CASH', amount: Math.round((unitPrice * qty - (extra.discountAmount || 0)) * 100) / 100 }], ...extra,
      });
    it('opens a second shift', async () => {
      state.shift2 = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-term-2' }).expect(201)).body.shift;
    });
    it('BUG-03: a device whose terminal id was lost finds its open shift and can continue it (not a live device elsewhere)', async () => {
      // the restarted device has a new id: no current shift there, but the shift is listed with its float
      expect((await api('get', '/shifts/current?terminalId=e2e-term-new', C).expect(200)).body).toEqual({});
      const rows = (await api('get', '/shifts/mine-elsewhere?terminalId=e2e-term-new', C).expect(200)).body;
      const row = rows.find((r: any) => r.id === state.shift2.id);
      expect(row).toMatchObject({ terminalId: 'e2e-term-2', startingCash: 500, canContinueHere: true, activeSecondsAgo: null });
      // only the caller's own shifts, never the asking terminal's own shift
      expect((await api('get', '/shifts/mine-elsewhere?terminalId=e2e-term-2', C).expect(200)).body.some((r: any) => r.id === state.shift2.id)).toBe(false);
      expect((await api('get', '/shifts/mine-elsewhere?terminalId=e2e-term-new', A).expect(200)).body.some((r: any) => r.id === state.shift2.id)).toBe(false);
      // heard from the same address a moment ago: that was this machine before its restart -> may continue
      await api('post', '/server-control/ping', C, { terminalId: 'e2e-term-2', terminalName: 'x' }).expect(201);
      expect((await api('get', '/shifts/mine-elsewhere?terminalId=e2e-term-new', C)).body.find((r: any) => r.id === state.shift2.id).canContinueHere).toBe(true);
      // alive at another address: another device uses it -> cannot be taken over
      await api('post', '/server-control/ping', C, { terminalId: 'e2e-term-2', terminalName: 'x' }).set('X-Forwarded-For', '10.9.9.9').expect(201);
      const live = (await api('get', '/shifts/mine-elsewhere?terminalId=e2e-term-new', C)).body.find((r: any) => r.id === state.shift2.id);
      expect(live).toMatchObject({ canContinueHere: false });
      expect(live.activeSecondsAgo).toBeLessThanOrEqual(5);
      // continuing = asking with the old id: the same shift, same float
      const cur = (await api('get', '/shifts/current?terminalId=e2e-term-2', C).expect(200)).body;
      expect(cur.shift.id).toBe(state.shift2.id);
      expect(Number(cur.startingCash ?? cur.shift.startingCash)).toBe(500);
      await api('post', '/server-control/ping', C, { terminalId: 'e2e-term-2', terminalName: 'x' }).expect(201); // back to this address
    });
    it('shift hand-over on one PC (owner 2026-11-26): another user is told whose shift holds it, cannot open there or re-key the PC; the owner gets the same shift back', async () => {
      const T = 'e2e-term-handover';
      const own = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: T }).expect(201)).body.shift;
      // the cashier logs in on that PC: busy with the admin's shift
      const st = (await api('get', `/shifts/terminal-status?terminalId=${T}`, C).expect(200)).body;
      expect(st.busy).toMatchObject({ shiftId: own.id, shiftNumber: own.shiftNumber });
      expect(st.busy.userName).toBeTruthy();
      expect((await api('get', `/shifts/terminal-status?terminalId=${T}`, A).expect(200)).body.busy).toBeNull(); // own shift is not "busy"
      expect((await api('get', '/shifts/current?terminalId=' + T, C).expect(200)).body).toEqual({});
      const refused = await api('post', '/shifts/open', C, { startingCash: 100, terminalId: T }).expect(400);
      expect(refused.body.message).toContain(own.shiftNumber);
      // the cashier's own shift on another terminal is listed but cannot be continued on this PC
      const row = (await api('get', `/shifts/mine-elsewhere?terminalId=${T}`, C).expect(200)).body.find((r: any) => r.id === state.shift2.id);
      expect(row).toMatchObject({ canContinueHere: false, blockedBy: { shiftId: own.id } });
      // the cashier cannot sell into or close the admin's shift
      await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: own.id, items: [{ productId: state.p.id, quantity: 1, unitPrice: state.price }], payments: [{ method: 'CASH', amount: state.price }] }).expect(400);
      await api('post', `/shifts/${own.id}/close`, C, { actualCash: 0 }).expect(403);
      // the owner comes back: the same shift, still one open shift on the PC
      expect((await api('get', '/shifts/current?terminalId=' + T, A).expect(200)).body.shift.id).toBe(own.id);
      expect((await api('post', '/shifts/open', A, { startingCash: 0, terminalId: T }).expect(201)).body.shift.id).toBe(own.id);
      await api('post', `/shifts/${own.id}/close`, A, { actualCash: 0 }).expect(201);
      // closed: the cashier may open here now (and closes it again for the next tests)
      expect((await api('get', `/shifts/terminal-status?terminalId=${T}`, C).expect(200)).body.busy).toBeNull();
      const mine = (await api('post', '/shifts/open', C, { startingCash: 0, terminalId: T }).expect(201)).body.shift;
      expect(mine.id).not.toBe(own.id);
      await api('post', `/shifts/${mine.id}/close`, C, { actualCash: 0 }).expect(201);
    });
    it('a 20% bill discount by a cashier needs approval (limit 10%)', async () => {
      const r = await sale(C, state.price, { discountAmount: Math.round(state.price * 2 * 0.2 * 100) / 100 }).expect(409);
      expect(r.body.code).toBe('APPROVAL_REQUIRED');
      expect(r.body.reasons.map((x: any) => x.code)).toContain('DISCOUNT_LIMIT');
      state.ticket = r.body.ticket;
    });
    it('the cashier cannot approve with their own PIN; the owner can', async () => {
      await api('post', '/approvals/pin', C, { ticket: state.ticket, pin: '8264' }).expect(403);
      const ok = await api('post', '/approvals/pin', C, { ticket: state.ticket, pin: '7391' }).expect(201);
      state.approvalId = ok.body.approvalId;
    });
    it('the approval works once, only for the same bill', async () => {
      const disc = Math.round(state.price * 2 * 0.2 * 100) / 100;
      await sale(C, state.price, { discountAmount: disc + 1, approvalId: state.approvalId }).expect(400); // bill changed
      const done = await sale(C, state.price, { discountAmount: disc, approvalId: state.approvalId }).expect(201);
      expect(done.body.id).toBeTruthy();
      await sale(C, state.price, { discountAmount: disc, approvalId: state.approvalId }).expect(400); // already used
    });
    it('claim above the customer\'s quota: a manager PIN at payment, member added before or after (owner 2026-12-23)', async () => {
      const cust = (await api('post', '/customers', A, { name: 'E2E ลูกค้าเคลม', phone: '0800000077' }).expect(201)).body;
      // bought 2 with this program (earlier purchases from before it are not in the system)
      await sale(C, state.price, { customerId: cust.id }, 2).expect(201);
      const claimSale = (claimQty: number, qty: number, customerId?: string, approvalId?: string) =>
        api('post', '/orders/checkout', C, {
          clientOrderId: randomUUID(), shiftId: state.shift2.id, ...(customerId ? { customerId } : {}), ...(approvalId ? { approvalId } : {}),
          items: [{ productId: state.p.id, quantity: qty, unitPrice: state.price, discountAmount: Math.round(claimQty * state.price * 100) / 100, isClaimReplacement: true, claimQuantity: claimQty }],
          payments: [{ method: 'CASH', amount: Math.round((qty - claimQty) * state.price * 100) / 100 }],
        });
      // 3 claimed, 2 bought: was refused on the POS; now a manager / owner confirms with their PIN
      const over = await claimSale(3, 4, cust.id).expect(409);
      expect(over.body.code).toBe('APPROVAL_REQUIRED');
      const claimReason = over.body.reasons.find((x: any) => x.code === 'CLAIM_OVER_QUOTA');
      expect(claimReason.message).toContain('เกินสิทธิ์เคลมที่เหลือ 2');
      const ok = await api('post', '/approvals/pin', C, { ticket: over.body.ticket, pin: '7391' }).expect(201);
      await claimSale(3, 4, cust.id, ok.body.approvalId).expect(201);
      // within the quota: no PIN (the free units are not the cashier's discount)
      const cust2 = (await api('post', '/customers', A, { name: 'E2E ลูกค้าเคลม 2', phone: '0800000078' }).expect(201)).body;
      await sale(C, state.price, { customerId: cust2.id }, 2).expect(201);
      await claimSale(2, 3, cust2.id).expect(201);
      // no member on the bill: the claim cannot be checked -> PIN too (the POS used to let it through and the
      // member could be added afterwards); whichever order, the bill is judged with its member at payment
      const none = await claimSale(1, 2).expect(409);
      expect(none.body.reasons.find((x: any) => x.code === 'CLAIM_OVER_QUOTA').message).toContain('ไม่ได้ระบุสมาชิก');
    });
    it('more than the stock: a manager PIN at payment; offline bills and the owner are not stopped (owner 2026-12-27)', async () => {
      const mk = async (body: Record<string, unknown>) => (await api('post', '/products', A, { basePrice: 20, priceLevel1: 20, costPrice: 5, unit: 'ชิ้น', ...body }).expect(201)).body;
      const setStock = (id: string, amount: number) => api('post', '/inventory/adjust', A, { productId: id, type: 'SET', amount, reason: 'e2e stock short' }).expect(201);
      const stockOf = async (id: string) => Number((await api('get', `/products/${id}`, A).expect(200)).body.stock);
      const sell = (token: string, items: { productId: string; quantity: number; unitPrice?: number }[], extra: Record<string, unknown> = {}, shiftId = state.shift2.id) =>
        api('post', '/orders/checkout', token, {
          clientOrderId: randomUUID(), shiftId, ...extra,
          items: items.map((i) => ({ unitPrice: 20, ...i })),
          payments: [{ method: 'CASH', amount: items.reduce((t, i) => t + (i.unitPrice ?? 20) * i.quantity, 0) }],
        });
      const one = await mk({ name: 'E2E เหลือชิ้นเดียว' });
      await setStock(one.id, 1);
      // 1 left, 3 sold (also as two lines of the same product): refused with the reason, nothing saved
      const over = await sell(C, [{ productId: one.id, quantity: 2 }, { productId: one.id, quantity: 1 }]).expect(409);
      expect(over.body.code).toBe('APPROVAL_REQUIRED');
      expect(over.body.reasons).toEqual([{ code: 'STOCK_SHORT', message: '"E2E เหลือชิ้นเดียว" เหลือในสต็อก 1 ชิ้น แต่ขาย 3 ชิ้น' }]);
      expect(await stockOf(one.id)).toBe(1);
      // within the stock: no PIN
      await sell(C, [{ productId: one.id, quantity: 1 }]).expect(201);
      expect(await stockOf(one.id)).toBe(0);
      // none left: refused; the owner's PIN allows it (goods on the shelf not received yet), stock goes to -1
      const none = await sell(C, [{ productId: one.id, quantity: 1 }]).expect(409);
      expect(none.body.reasons[0].message).toBe('"E2E เหลือชิ้นเดียว" ไม่มีสต็อก (0 ชิ้น) แต่ขาย 1 ชิ้น');
      await api('post', '/approvals/pin', C, { ticket: none.body.ticket, pin: '8264' }).expect(403); // not the cashier's own PIN
      const ok = await api('post', '/approvals/pin', C, { ticket: none.body.ticket, pin: '7391' }).expect(201);
      const items = [{ productId: one.id, quantity: 1 }];
      const approved = { clientOrderId: randomUUID(), shiftId: state.shift2.id, approvalId: ok.body.approvalId, items: [{ ...items[0], unitPrice: 20 }], payments: [{ method: 'CASH', amount: 20 }] };
      await api('post', '/orders/checkout', C, approved).expect(201);
      expect(await stockOf(one.id)).toBe(-1);
      // a bill sold offline and sent later is saved as it was (no PIN can be asked any more)
      await sell(C, [{ productId: one.id, quantity: 2 }], { offlineReplay: true }).expect(201);
      expect(await stockOf(one.id)).toBe(-3);
      const synced = await api('post', '/orders/sync-offline', C, {
        orders: [{ clientOrderId: randomUUID(), shiftId: state.shift2.id, items: [{ productId: one.id, quantity: 1, unitPrice: 20 }], payments: [{ method: 'CASH', amount: 20 }] }],
      }).expect(201);
      expect(JSON.stringify(synced.body)).not.toContain('"success":false');
      expect(await stockOf(one.id)).toBe(-4);
      // the owner / a manager selling is the approver: not stopped
      const shiftA = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-admin' }).expect(201)).body.shift;
      await sell(A, [{ productId: one.id, quantity: 1 }], {}, shiftA.id).expect(201);
      // a set: its parts are checked (2 sets x 2 parts = 4, 3 in stock). A service line (ค่าส่ง, no stock) is never
      // checked: the bill-lines test below sells it with no stock as the cashier.
      const part = await mk({ name: 'E2E ชิ้นส่วนชุด' });
      await setStock(part.id, 3);
      const set = await mk({ name: 'E2E ชุดสองชิ้น', isBundle: true, bundleItems: [{ childProductId: part.id, quantity: 2 }] });
      const short = await sell(C, [{ productId: set.id, quantity: 2 }]).expect(409);
      expect(short.body.reasons).toEqual([{ code: 'STOCK_SHORT', message: '"E2E ชิ้นส่วนชุด" เหลือในสต็อก 3 ชิ้น แต่ขาย 4 ชิ้น' }]);
      await sell(C, [{ productId: set.id, quantity: 1 }]).expect(201);
      expect(await stockOf(part.id)).toBe(1);
      // back to ordinary stock: the report / list comparisons further on must not see this test's edge cases
      await setStock(one.id, 100);
      await setStock(part.id, 100);
    });
    it('selling below cost needs approval even with discount rights', async () => {
      const r = await sale(C, 0.5).expect(409);
      expect(r.body.reasons.map((x: any) => x.code)).toContain('BELOW_COST');
      state.ticket2 = r.body.ticket;
    });
    it('remote request: pending until a manager decides, then usable', async () => {
      const req = (await api('post', '/approvals/requests', C, { ticket: state.ticket2 }).expect(201)).body;
      expect(req.status).toBe('PENDING');
      await sale(C, 0.5, { approvalId: req.approvalId }).expect(400); // not approved yet
      await api('post', `/approvals/${req.approvalId}/decide`, C, { approve: true }).expect(403); // cashier cannot decide
      await api('post', `/approvals/${req.approvalId}/decide`, A, { approve: true, note: 'ล้างสต็อก' }).expect(201);
      expect((await api('get', `/approvals/${req.approvalId}`, C)).body.status).toBe('APPROVED');
      await sale(C, 0.5, { approvalId: req.approvalId }).expect(201);
    });
    it('the owner selling with a big discount needs no approval', async () => {
      const shiftA = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-admin' }).expect(201)).body.shift;
      await api('post', '/orders/checkout', A, { clientOrderId: randomUUID(), shiftId: shiftA.id, items: [{ productId: state.p.id, quantity: 1, unitPrice: state.price }], payments: [{ method: 'CASH', amount: state.price / 2 }], discountAmount: state.price / 2 }).expect(201);
    });
    it('lists approvals with requester and approver', async () => {
      const list = (await api('get', '/approvals', A).expect(200)).body.data;
      // the 20% discount, the claim above the quota (PIN) and the remote request
      // discount, claim above the quota, more than the stock (docs/pos-stock-short.md)
      expect(list.filter((x: any) => x.status === 'USED').length).toBe(4);
    });
  });

  describe('purchasing', () => {
    it('BUG-06: supplier rows of the product form are saved on create and on update (were dropped by the whitelist)', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'บริษัททดสอบ จำกัด E2E' }).expect(201)).body;
      const made = (await api('post', '/products', A, { name: 'น้ำดื่มทดสอบ BUG06', basePrice: 20, priceLevel1: 20, costPrice: 12, unit: 'ขวด',
        supplierEntries: [{ supplierId: sup.id, unitCost: 12, supplierSku: 'S-1', isPreferred: true }] }).expect(201)).body;
      const sku = made.sku; // generated by the server; sending it back unchanged is fine
      const read = async () => (await api('get', `/products/${made.id}`, A).expect(200)).body;
      let p = await read();
      expect(p.supplierEntries.map((e: any) => [e.supplierId, Number(e.unitCost), e.supplierSku])).toEqual([[sup.id, 12, 'S-1']]);
      await api('patch', `/products/${made.id}`, A, { name: 'น้ำดื่มทดสอบ BUG06', sku, basePrice: 20, supplierEntries: [{ supplierId: sup.id, unitCost: 11 }] }).expect(200);
      p = await read();
      expect(p.supplierEntries.map((e: any) => Number(e.unitCost))).toEqual([11]);
      // omitted = kept
      await api('patch', `/products/${made.id}`, A, { name: 'น้ำดื่มทดสอบ BUG06', sku, basePrice: 20 }).expect(200);
      expect((await read()).supplierEntries).toHaveLength(1);
      // an unknown field inside a row is still refused like any bad input
      await api('patch', `/products/${made.id}`, A, { name: 'x', sku, basePrice: 20, supplierEntries: [{ supplierId: 5 }] }).expect(400);
    });
    it('barcodes "111, 222" are always separate codes: form payload split on save, old joined rows split by the repair migration', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'บริษัท ETC E2E' }).expect(201)).body;
      const made = (await api('post', '/products', A, { name: 'ของเล่น ETC E2E', basePrice: 50, priceLevel1: 50, unit: 'ชิ้น',
        barcodes: ['6956373121337, 6956373213322'],
        supplierEntries: [{ supplierId: sup.id, barcodes: ['6956373121337, 6956373213322', '6956370000019;6956370000026'], unitCost: 40 }] }).expect(201)).body;
      const p = (await api('get', `/products/${made.id}`, A).expect(200)).body;
      const codes = ['6956373121337', '6956373213322', '6956370000019', '6956370000026'];
      expect(p.barcodes.map((b: any) => b.barcode).sort()).toEqual([...codes].sort());
      expect(p.supplierEntries[0].barcodes).toEqual(codes);
      for (const c of codes) expect((await api('get', `/products/barcode/${c}`, A).expect(200)).body.id).toBe(made.id);

      // data stored joined by the old form: the repair migration splits it (and keeps a code another row owns)
      const db = new PrismaClient();
      try {
        await db.$executeRaw`DELETE FROM product_barcodes WHERE product_id = ${made.id}`;
        await db.$executeRaw`INSERT INTO product_barcodes (id, product_id, barcode) VALUES (${randomUUID()}, ${made.id}, '6956373121337,6956373213322'), (${randomUUID()}, ${made.id}, '6956370000019')`;
        await db.$executeRaw`UPDATE product_suppliers SET barcodes = ARRAY['6956373121337, 6956373213322', '6956370000019'] WHERE product_id = ${made.id}`;
        const sql = require('fs').readFileSync(require('path').join(__dirname, '../prisma/migrations/20261230000000_split_joined_barcodes/migration.sql'), 'utf8') as string;
        const statements = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean);
        for (const st of statements) await db.$executeRawUnsafe(st);
        const rows = await db.productBarcode.findMany({ where: { productId: made.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        expect(rows.map((r) => r.barcode).sort()).toEqual(['6956370000019', '6956373121337', '6956373213322']);
        const ps = await db.productSupplier.findFirst({ where: { productId: made.id } });
        expect(ps?.barcodes).toEqual(['6956373121337', '6956373213322', '6956370000019']);
      } finally {
        await db.$disconnect();
      }
    });
    it('PO → receive → supplier return note → pay with the credit deducted', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E Supplier', creditTerms: 30 })).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: state.p.id, quantity: 10, unitCost: 5 }] }).expect(201)).body;
      await api('post', `/payables/settle-multiple`, A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 10 }], paymentMethod: 'TRANSFER' }).expect(400); // not received yet
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 10, unitCost: 5 }] }).expect(201);
      const note = (await api('post', '/supplier-returns', A, { supplierId: sup.id, linkedPoId: po.id, items: [{ productId: state.p.id, itemType: 'OVERSTOCK', quantity: 2, unitCost: 5, total: 10 }], totalCreditAmount: 10, deductStock: true })).body;
      expect(note.id || note.returnNumber).toBeTruthy();
      const notes = (await api('get', `/supplier-returns?supplierId=${sup.id}`, A)).body;
      const noteId = (notes.data || notes)[0].id;
      const v = await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 50 }], matchedDebitNotes: [{ returnNoteId: noteId, amountToDeduct: 10 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(201);
      expect(Number(v.body.voucher.netPaidAmount)).toBe(40);
    });

    it('purchase VAT per line: totals, stock cost incl. VAT, amount owed', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E VAT Supplier', creditTerms: 30 })).body;
      const po = (await api('post', '/purchase-orders', A, {
        supplierId: sup.id,
        status: 'ISSUED',
        billDiscountType: 'baht',
        billDiscountValue: 10,
        items: [
          { productId: state.p.id, quantity: 10, unitCost: 10, vatType: 'EXCLUDED', vatRate: 7 }, // 100 (-5 bill disc) +VAT
          { productId: state.p.id, quantity: 10, unitCost: 10, vatType: 'NONE' }, // 100 (-5)
        ],
      }).expect(201)).body;
      expect(Number(po.subtotalAmount)).toBe(190);
      expect(Number(po.vatAmount)).toBe(6.65);
      expect(Number(po.totalAmount)).toBe(196.65);
      await api('post', `/purchase-orders/${po.id}/receive`, A, {
        clientReceiptId: randomUUID(),
        items: po.items.map((i: any) => ({ purchaseOrderItemId: i.id, receivedQty: 10, unitCost: 10 })),
      }).expect(201);
      const detail = (await api('get', `/purchase-orders/${po.id}`, A)).body;
      const costs = detail.stockBatches.map((b: any) => Number(b.unitCost)).sort((a: number, b: number) => a - b);
      // shop is not VAT-registered: VAT is part of the stock cost; bill discount lowers it
      expect(costs).toEqual([9.5, 10.165]);
      const bills = (await api('get', `/payables/bills?supplierId=${sup.id}`, A)).body;
      const bill = (bills.data || bills).find((b: any) => b.poId === po.id);
      expect(Number(bill.remainingPayable)).toBe(196.65);
    });

    // docs/po-over-receive.md: more goods than the PO need the cashier's choice; a rejected receipt changes nothing
    it('over-receive: no choice = 400 and nothing changes; KEEP_PO keeps the PO amount and stocks all goods', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E Over Supplier', creditTerms: 30 })).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: state.p.id, quantity: 10, unitCost: 5 }] }).expect(201)).body;
      const line = { purchaseOrderItemId: po.items[0].id, receivedQty: 12, unitCost: 5 };
      const refused = await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [line] }).expect(400);
      expect(refused.body.message).toContain('เกินใบสั่งซื้อ');
      expect(refused.body.message).toContain('2');
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), overReceive: 'MAYBE', items: [line] }).expect(400);
      let detail = (await api('get', `/purchase-orders/${po.id}`, A)).body;
      expect(Number(detail.items[0].receivedQty)).toBe(0);
      expect(detail.stockBatches).toHaveLength(0);
      expect(detail.status).toBe('ISSUED');

      const key = randomUUID();
      const kept = (await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: key, overReceive: 'KEEP_PO', items: [line] }).expect(201)).body;
      expect(kept.status).toBe('COMPLETED');
      expect(Number(kept.items[0].quantity)).toBe(10);
      expect(Number(kept.items[0].receivedQty)).toBe(12);
      expect(Number(kept.totalAmount)).toBe(50);
      // same key again: the first result, no second stock-in
      const again = (await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: key, overReceive: 'KEEP_PO', items: [line] }).expect(201)).body;
      expect(again.id).toBe(po.id);
      detail = (await api('get', `/purchase-orders/${po.id}`, A)).body;
      expect(detail.stockBatches.map((b: any) => Number(b.quantityReceived))).toEqual([12]);
      expect(Number(detail.stockBatches[0].unitCost)).toBe(5);
      const bills = (await api('get', `/payables/bills?supplierId=${sup.id}`, A)).body;
      const bill = (bills.data || bills).find((b: any) => b.poId === po.id);
      expect(Number(bill.remainingPayable)).toBe(50);
      // the extra goods are not owed: paying the PO amount settles it (keeps the report fixtures free of open bills)
      await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 51 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(400);
      await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 50 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(201);
      const db = new PrismaClient();
      try {
        const log = await db.auditLog.findFirst({ where: { action: 'PO_OVER_RECEIVE', entityId: po.id } });
        expect((log?.details as any)?.choice).toBe('KEEP_PO');
        expect((log?.details as any)?.lines?.[0]?.extra).toBe(2);
      } finally {
        await db.$disconnect();
      }
    });

    it('over-receive ADJUST_PO: the PO becomes what arrived, the amount owed grows by the difference (after a payment too)', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E Over Adjust Supplier', creditTerms: 30 })).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: state.p.id, quantity: 10, unitCost: 5 }, { productId: state.p.id, quantity: 4, unitCost: 10 }] }).expect(201)).body;
      expect(Number(po.totalAmount)).toBe(90);
      const [a, b] = po.items;
      // first delivery within the order, then a payment of 20
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: a.id, receivedQty: 5, unitCost: 5 }] }).expect(201);
      await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 20 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(201);
      // second delivery: 7 more of line a (2 over the order), all 4 of line b
      const res = (await api('post', `/purchase-orders/${po.id}/receive`, A, {
        clientReceiptId: randomUUID(),
        overReceive: 'ADJUST_PO',
        items: [{ purchaseOrderItemId: a.id, receivedQty: 7, unitCost: 5 }, { purchaseOrderItemId: b.id, receivedQty: 4, unitCost: 10 }],
      }).expect(201)).body;
      const la = res.items.find((i: any) => i.id === a.id);
      const lb = res.items.find((i: any) => i.id === b.id);
      expect(Number(la.quantity)).toBe(12);
      expect(Number(la.receivedQty)).toBe(12);
      expect(Number(lb.quantity)).toBe(4);
      expect(res.status).toBe('COMPLETED');
      expect(Number(res.totalAmount)).toBe(100);
      expect(Number(res.remainingPayable)).toBe(80); // 90 - 20 paid + 10 more goods
      expect(res.paymentStatus).toBe('PARTIALLY_PAID');
      const detail = (await api('get', `/purchase-orders/${po.id}`, A)).body;
      expect(detail.stockBatches.map((x: any) => Number(x.quantityReceived)).sort((x: number, y: number) => x - y)).toEqual([4, 5, 7]);
      // the new amount owed can be paid in full
      await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: po.id, amountToPay: 80 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(201);
      expect((await api('get', `/purchase-orders/${po.id}`, A)).body.paymentStatus).toBe('PAID');
    });
  });

  describe('finance', () => {
    it('total money equals the sum of all accounts', async () => {
      const sum = (await api('get', '/finance/summary', A)).body;
      const accounts = (await api('get', '/finance/accounts', A)).body;
      expect(sum.balances.total).toBeCloseTo(accounts.reduce((s: number, a: any) => s + a.balance, 0), 2);
    });
    it('profit & loss adds up', async () => {
      const pl = (await api('get', '/finance/profit-loss', A)).body;
      const recomputed = pl.grossProfit - pl.claims.net - pl.stockWriteOff - pl.totalExpenses + pl.otherIncome + pl.cashOverShort + pl.accountAdjustments;
      expect(pl.netProfit).toBeCloseTo(recomputed, 2);
      expect(pl.returnsInclVat).toBeGreaterThan(0);
    });
    it('cash forecast ends at start + in - out', async () => {
      const fc = (await api('get', '/finance/forecast?days=30', A)).body;
      expect(fc.endCash).toBeCloseTo(fc.startCash + fc.totals.in - fc.totals.out, 2);
    });
  });
  describe('reports: GET /reports/tabs equals what the Reports page computed in the browser', () => {
    const day = 86400000;
    const bkkDay = (t: number) => new Date(t + 7 * 3600000).toISOString().slice(0, 10);
    it('adds back-dated and discounted bills, a transfer sale and a return in another period', async () => {
      state.shift3 = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-3' }).expect(201)).body.shift;
      const sell = (createdAt: string, qty: number, extra: any, method = 'CASH') =>
        api('post', '/orders/checkout', A, {
          clientOrderId: randomUUID(), shiftId: state.shift3.id, createdAt,
          items: [{ productId: state.p.id, quantity: qty, unitPrice: state.price, ...(extra.line || {}) }],
          payments: [{ method, amount: Math.round((state.price * qty - (extra.line?.discountAmount || 0) - (extra.discountAmount || 0)) * 100) / 100 }],
          ...(extra.discountAmount ? { discountAmount: extra.discountAmount } : {}),
        }).expect(201);
      const old = (await sell(new Date(Date.now() - 40 * day).toISOString(), 3, { discountAmount: 2.5, line: { discountAmount: 1.25 } }, 'TRANSFER')).body;
      await sell(new Date(Date.now() - 400 * day).toISOString(), 1, {});
      await sell(new Date(Date.now() - 3 * day).toISOString(), 2, { discountAmount: 1 }, 'QR_PROMPTPAY');
      // returned today, sold 40 days ago: counts in today's period, not the bill's
      await api('post', `/orders/${old.id}/returns`, A, { clientReturnId: randomUUID(), items: [{ orderItemId: old.items[0].id, quantity: 1 }], refundMethod: 'CASH', shiftId: state.shift3.id, reason: 'e2e parity' }).expect(201);
    });

    /**
     * The old page's figures (frozen client code fed with what the page downloaded) against GET /reports/tabs.
     * Long lists are paged on the server now: every page is fetched (small pages, to cross page borders)
     * and compared with the old full list. Rows with the same sort value may come in another order
     * (the old order was the database's heap order), so a ranked list is checked as: the same sequence
     * of sort values + the same rows.
     */
    const expectParity = async () => {
      const unwrap = (b: any) => (Array.isArray(b?.data) ? b.data : Array.isArray(b) ? b : []);
      // what the old page downloaded
      const analytics = (await api('get', '/reports/analytics', A).expect(200)).body;
      const [claims, debts, customers, shifts, suppliers, rawProducts] = await Promise.all(
        ['/claims?limit=5000', '/debts?limit=5000', '/customers?limit=5000', '/shifts/history?limit=1000', '/suppliers', '/products'].map(async (p) => unwrap((await api('get', p, A).expect(200)).body)),
      );
      const products = legacy.legacyFormatProducts(rawProducts);
      const resolvedSuppliers = await resolveSuppliers(
        app.get(PrismaService),
        products.map((p: any) => ({ key: String(p.id), productId: String(p.id) })),
      );
      const supplierNameOf = (id: string) => resolvedSuppliers.get(String(id))?.supplierName || UNKNOWN_SUPPLIER_NAME;
      const rawOrders = analytics.orders;
      const json = (v: any) => JSON.parse(JSON.stringify(v));
      // totals the old code left unrounded (sum of floats): their last bits depended on the row order of
      // the database (heap order), so they are compared to 1e-6
      const fuzz = (v: any): any => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : Array.isArray(v) ? v.map(fuzz) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fuzz(x)])) : v);
      const byId = (rows: any[]) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const ranked = (label: string, got: any[], exp: any[], key: string) => {
        expect({ label, values: got.map((r) => r[key]) }).toEqual({ label, values: exp.map((r) => r[key]) });
        expect({ label, rows: byId(got) }).toEqual({ label, rows: byId(json(exp)) });
      };
      // a top-N list: same sort values; each row equals the old row of that product
      const top = (label: string, got: any[], exp: any[], key: string, all: any[]) => {
        expect({ label, values: got.map((r) => r[key]) }).toEqual({ label, values: exp.map((r) => r[key]) });
        const old = new Map(json(all).map((r: any) => [r.id, r]));
        for (const r of got) expect({ label, row: r }).toEqual({ label, row: old.get(r.id) });
      };
      const pages = async (q: URLSearchParams, tab: string, key: string, extra: Record<string, string> = {}) => {
        const rows: any[] = [];
        let first: any;
        for (let page = 1; page < 1000; page++) {
          const p = new URLSearchParams({ ...Object.fromEntries(q), tab, limit: '3', page: String(page), ...extra });
          const b = (await api('get', `/reports/tabs?${p}`, A).expect(200)).body[tab];
          first ||= b;
          expect(b.page).toBe(page);
          rows.push(...b[key]);
          if (b[key].length < 3) break;
        }
        expect(rows.length).toBe(first.total);
        return { first, rows };
      };

      const periods: [string, string?, string?][] = [
        ['today'], ['yesterday'], ['7days'], ['30days'], ['thisMonth'], ['lastMonth'], ['thisYear'], ['all'],
        ['custom', bkkDay(Date.now() - 45 * day), bkkDay(Date.now() - day)],
        ['custom', bkkDay(Date.now() - 45 * day)],
      ];
      for (const [timeRange, customStart, customEnd] of periods) {
        const tr = timeRange as any;
        // ReportsView.tsx (before): the same memo chain
        const filteredOrders = legacy.filterOrdersByDateRange(rawOrders, tr, customStart, customEnd);
        const rangeReturns = legacy.returnsInRange(rawOrders, tr, customStart, customEnd);
        const { start, end } = legacy.reportRangeBounds(tr, customStart, customEnd);
        const inRange = (iso: string) => { const t = new Date(iso).getTime(); return isNaN(t) || (t >= start && t < end); };
        const events = legacy.filterOrdersByDateRange(analytics.claimAccounting.events, tr, customStart, customEnd);
        const recoveries = legacy.filterOrdersByDateRange(analytics.claimAccounting.supplierRecoveries, tr, customStart, customEnd);
        const replacementCost = events.reduce((sum: number, e: any) => sum + (Number(e.replacementCost) || 0), 0);
        const refundsPaid = events.reduce((sum: number, e: any) => sum + (Number(e.refundPaid) || 0), 0);
        const supplierRecovery = recoveries.reduce((sum: number, r: any) => sum + (Number(r.amount) || 0), 0);
        const expected: Record<string, any> = json({
          sales: legacy.calculateSalesAndProfitReport(filteredOrders, products, rangeReturns),
          claimsAndVat: { replacementCost, refundsPaid, supplierRecovery, claimNetCost: replacementCost + refundsPaid - supplierRecovery, ...legacy.calculateVatSummary(filteredOrders, rangeReturns) },
          bestsellers: legacy.calculateBestSellingProducts(filteredOrders, products, rangeReturns),
          inventory: legacy.calculateInventoryValuationReport(products, rawOrders, analytics.stockBatchValuation.byProductId, { lowStockThreshold: analytics.lowStockThreshold, lastReceivedAtByProduct: analytics.lastReceivedAtByProduct }),
          payments: legacy.calculatePaymentsAndShiftsReport(filteredOrders, shifts, { returns: rangeReturns, debtReceipts: analytics.debtReceipts, inRange }),
          customers: legacy.calculateCustomerAndDebtsReport(filteredOrders, debts, customers),
          purchases: legacy.calculatePurchasesAndClaimsReport(analytics.purchases, legacy.filterOrdersByDateRange(claims, tr, customStart, customEnd), suppliers, inRange),
        });
        const q = new URLSearchParams({ range: timeRange, ...(customStart ? { start: customStart } : {}), ...(customEnd ? { end: customEnd } : {}) });
        const got = (await api('get', `/reports/tabs?${q}`, A).expect(200)).body;
        const label = `${timeRange} ${customStart || ''} ${customEnd || ''}`;
        const without = (o: any, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

        for (const k of ['sales', 'claimsAndVat', 'purchases']) {
          expect({ label, tab: k, value: got[k] }).toEqual({ label, tab: k, value: expected[k] });
        }
        // payments: the per-shift list is no longer sent (the page never showed it)
        delete expected.payments.shifts.list;
        expect({ label, tab: 'payments', value: got.payments }).toEqual({ label, tab: 'payments', value: expected.payments });

        // best sellers: totals over every product + one page per sort
        const eb = expected.bestsellers;
        const gb = got.bestsellers;
        expect(gb.productCount).toBe(eb.allProducts.length);
        const sum = (rows: any[], k: string) => Math.round(rows.reduce((s, r) => s + r[k], 0) * 100) / 100;
        expect(gb.totals.quantity).toBeCloseTo(eb.allProducts.reduce((s: number, r: any) => s + r.quantitySold, 0), 6);
        expect(gb.totals.revenue).toBe(sum(eb.allProducts, 'totalRevenue'));
        expect(gb.totals.cost).toBe(sum(eb.allProducts, 'totalCost'));
        top(`${label} topByQuantity`, gb.topByQuantity, eb.topByQuantity, 'quantitySold', eb.allProducts);
        top(`${label} topByProfit`, gb.topByProfit, eb.topByProfit, 'totalProfit', eb.allProducts);
        top(`${label} topByRevenue`, gb.topByRevenue, eb.topByRevenue, 'totalRevenue', eb.allProducts);
        const sorts: [string, string][] = [['quantity', 'quantitySold'], ['revenue', 'totalRevenue'], ['profit', 'totalProfit']];
        for (const [sort, key] of sorts) {
          const { rows } = await pages(q, 'bestsellers', 'allProducts', { sort });
          ranked(`${label} bestsellers ${sort}`, rows, [...eb.allProducts].sort((a: any, b: any) => b[key] - a[key]), key);
        }

        // inventory: totals as before; items / deadstock / low stock come as paged lists with real resolved suppliers
        const ei = expected.inventory;
        for (const list of [ei.items, ei.deadstockList, ei.lowStockList]) {
          for (const row of list) row.supplierName = supplierNameOf(row.id);
        }
        expect({ label, inv: fuzz(without(got.inventory, 'items', 'list', 'listCounts', 'filteredTotals', 'total', 'page', 'limit')) })
          .toEqual({ label, inv: fuzz(without(ei, 'items', 'deadstockList', 'lowStockList')) });
        expect(got.inventory.listCounts).toEqual({ all: ei.items.length, deadstock: ei.deadstockList.length, lowstock: ei.lowStockList.length });
        ranked(`${label} inventory all`, (await pages(q, 'inventory', 'items')).rows, ei.items, 'totalCostValue');
        ranked(`${label} inventory deadstock`, (await pages(q, 'inventory', 'items', { list: 'deadstock' })).rows, ei.deadstockList, 'totalCostValue');
        ranked(`${label} inventory lowstock`, (await pages(q, 'inventory', 'items', { list: 'lowstock' })).rows, ei.lowStockList, 'stock');

        // customers: aging and totals as before; the unpaid-bill list is no longer sent
        const ec = expected.customers;
        const gc = got.customers;
        expect({ label, aging: fuzz([gc.totalOutstandingDebt, gc.unpaidBillsCount, gc.agingBuckets]) }).toEqual({ label, aging: fuzz([ec.totalOutstandingDebt, ec.unpaidBillsCount, ec.agingBuckets]) });
        expect(gc.customerCount).toBe(ec.allCustomers.length);
        expect(gc.totalSpentAll).toBe(sum(ec.allCustomers, 'totalSpent'));
        top(`${label} topCustomers`, gc.topCustomers, ec.topCustomers, 'totalSpent', ec.allCustomers);
        ranked(`${label} customers`, (await pages(q, 'customers', 'allCustomers')).rows, ec.allCustomers, 'totalSpent');

        // one tab at a time (what the page asks for) gives the same figures
        const one = (await api('get', `/reports/tabs?${q}&tab=payments`, A).expect(200)).body;
        expect(one.payments).toEqual(got.payments);
        expect(one.sales).toBeUndefined();
      }
      return rawOrders.length;
    };

    state.expectParity = expectParity;
    it('every tab, every period: same numbers as the old client-side functions', async () => {
      expect(await expectParity()).toBeGreaterThan(5);
      // the data really exercised the netting rules
      const all = (await api('get', '/reports/tabs?range=all', A)).body;
      expect(all.sales.totalReturns).toBeGreaterThan(0);
      expect(all.sales.totalDiscounts).toBeGreaterThan(0);
      expect(all.purchases.totalPurchasesOverall).toBeGreaterThan(0);
      expect(all.customers.totalOutstandingDebt).toBeGreaterThan(0);
      expect(all.payments.shifts.totalShiftsCount).toBeGreaterThan(0);
    });

    it('rejects bad parameters with 400', async () => {
      await api('get', '/reports/tabs?range=week', A).expect(400);
      await api('get', '/reports/tabs?range=custom&start=2026-02-30', A).expect(400);
      await api('get', '/reports/tabs?tab=nope', A).expect(400);
    });
  });

  describe('mobile summary (/m): read-only endpoints', () => {
    it('product lookup: stock, packs, prices; VIEW_REPORTS needed; cost only with VIEW_COST', async () => {
      const r = (await api('get', `/products/lookup?q=${encodeURIComponent(state.p.sku)}`, A).expect(200)).body;
      const hit = r.data.find((x: any) => x.id === state.p.id);
      expect(hit).toBeDefined();
      expect(hit.stock).toBe(Number((await api('get', `/products/${state.p.id}/stock`, A)).body.computedStock));
      expect(hit.prices[0]).toBe(state.price);
      expect(typeof hit.costPrice).toBe('number');
      expect(r.canViewCost).toBe(true);
      expect(r.meta.counts.all).toBeGreaterThanOrEqual(1);
      // filters agree with the dashboard's low / out counts
      const dash = (await api('get', '/reports/dashboard?range=today', A)).body;
      const low = (await api('get', '/products/lookup?filter=low&limit=1', A)).body;
      expect(low.meta.total).toBe(dash.inventory.lowStockCount);
      expect((await api('get', '/products/lookup?filter=out&limit=1', A)).body.meta.total).toBe(dash.inventory.outOfStockCount);
      await api('get', '/products/lookup?filter=nope', A).expect(400);
      // the seeded cashier has no VIEW_REPORTS
      await api('get', '/products/lookup', C).expect(403);
      // a viewer with VIEW_REPORTS but not VIEW_COST gets no cost
      await api('post', '/auth/register', A, { username: 'viewer1', password: 'View@test99', fullName: 'ผู้ดู', role: 'CASHIER', permissions: ['VIEW_REPORTS'] }).expect(201);
      const V = (await api('post', '/auth/login', undefined, { username: 'viewer1', password: 'View@test99' }).expect(201)).body.access_token;
      const v = (await api('get', `/products/lookup?q=${encodeURIComponent(state.p.sku)}`, V).expect(200)).body;
      expect(v.canViewCost).toBe(false);
      expect(JSON.stringify(v.data)).not.toMatch(/costPrice|unitCost/);
    });

    it('dashboard: top N, previous period and hours of a one-day period', async () => {
      const today = (await api('get', '/reports/dashboard?range=today&top=10&compare=1', A).expect(200)).body;
      expect(today.hourly).toHaveLength(24);
      const hourSum = today.hourly.reduce((s: number, h: any) => s + h.netSales, 0);
      expect(Math.round(hourSum * 100) / 100).toBe(today.sales.netSales);
      expect(today.hourly.reduce((s: number, h: any) => s + h.orders, 0)).toBe(today.sales.completedCount);
      expect(today.previous).toMatchObject({ netSales: expect.any(Number), completedCount: expect.any(Number) });
      expect(today.topProducts.length).toBeLessThanOrEqual(10);
      const plain = (await api('get', '/reports/dashboard?range=today', A)).body;
      expect(plain.previous).toBeNull();
      expect(plain.sales.netSales).toBe(today.sales.netSales);
      expect((await api('get', '/reports/dashboard?range=7days', A)).body.hourly).toBeNull();
    });

    it('bill detail never carries the password / PIN hashes', async () => {
      const list = (await api('get', '/orders?limit=1', A)).body;
      const o = (await api('get', `/orders/${list.data[0].id}`, A).expect(200)).body;
      expect(o.user.fullName).toBeTruthy();
      expect(o.user.password).toBeUndefined();
      expect(o.user.pinCode).toBeUndefined();
    });
  });

  /**
   * Edge cases written straight into the database (shapes the POS rarely makes but old data has):
   * Bangkok midnight borders, PENDING / payment-less / zero-subtotal / voided bills, packs (base qty),
   * returns without lines, DEBT_REDUCTION / TRANSFER refunds, return-only products, equal best
   * sellers, same-name customers (debt by name), imported customer figures as strings, debts of every
   * age, oversold / zero-cost / inactive / bundle products, open + closed shifts, claims with string
   * figures, cancelled return notes, expense reversals, drawer vs bank adjustments, write-offs.
   * Then the parity check runs again, and the P&L parts moved to SQL are checked against the old loops.
   */
  describe('reports: tricky dataset (old JS == new SQL)', () => {
    const day = 86400000;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    it('adds edge-case rows straight into the database', async () => {
      const db = new PrismaClient();
      try {
        const now = Date.now();
        const bkkToday = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
        const todayStart = Date.parse(`${bkkToday}T00:00:00+07:00`);
        const monthStart = Date.parse(`${bkkToday.slice(0, 8)}01T00:00:00+07:00`);
        const admin = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
        const cat = await db.category.create({ data: { name: 'E2E หมวดพิเศษ' } });
        const mk = (sku: string, data: any = {}) => db.product.create({ data: { name: `E2E ${sku}`, sku, basePrice: 100, costPrice: 40, categoryId: cat.id, ...data } });
        const pA = await mk('TRK-A');
        const pB = await mk('TRK-B');
        const pPack = await mk('TRK-PACK', { unit: '', priceLevel1: 0, basePrice: 55.5 });
        const pRet = await mk('TRK-RET', { categoryId: null });
        const pDead = await mk('TRK-DEAD');
        const pNew = await mk('TRK-NEW', { priceLevel1: 77.77 });
        const pOver = await mk('TRK-OVER');
        const pZero = await mk('TRK-ZERO', { costPrice: 12.34 });
        const pOff = await mk('TRK-OFF', { isActive: false });
        await mk('TRK-BUNDLE', { isBundle: true });
        const batch = (p: any, qty: number, cost: number, daysAgo: number, rem = qty) =>
          db.stockBatch.create({ data: { productId: p.id, quantityReceived: qty, quantityRemaining: rem, unitCost: cost, receivedAt: new Date(now - daysAgo * day) } });
        await batch(pA, 100, 33.3333, 60);
        await batch(pB, 100, 33.3333, 60);
        await batch(pPack, 240, 3.5, 50);
        await batch(pDead, 10, 30, 40);
        await batch(pNew, 3, 20, 2);
        await batch(pOver, 2, 10, 45);
        await batch(pOver, 0, 10, 44, -5);
        await batch(pZero, 4, 0, 45);
        await batch(pOff, 6, 9.99, 45);

        const sup = await db.supplier.create({ data: { name: 'E2E Tricky Supplier' } });
        const mkCustomer = (name: string, phone: string | null, profile: any = null) => db.customer.create({ data: { name, phone, profile } });
        const cCode = await mkCustomer('E2E รหัส', '0811111111', { code: 'VIP-1', totalSpent: '1234.5', totalOrders: 3, lastPurchaseDate: '2026-01-02' });
        const cDup1 = await mkCustomer('E2E ซ้ำ', '0822222222');
        const cDup2 = await mkCustomer('E2E ซ้ำ', null, { customerCode: 'DUP-2' });
        await mkCustomer('E2E แคตตาล็อก', '0833333333', { totalSpent: 500, totalOrders: '2', customerCode: 'C-9' });

        const shiftOpen = await db.shift.create({ data: { shiftNumber: 'TRK-S1', userId: admin.id, terminalId: 'trk-1', startingCash: 200, openedAt: new Date(todayStart + 3600000) } });
        const shiftClosed = await db.shift.create({ data: {
          shiftNumber: 'TRK-S2', userId: admin.id, terminalId: 'trk-2', startingCash: 500, status: 'CLOSED', actualCash: 632.55,
          openedAt: new Date(now - 3 * day), closedAt: new Date(now - 2 * day),
        } });
        await db.cashMovement.createMany({ data: [
          { shiftId: shiftOpen.id, type: 'IN', amount: 100, reason: 'เงินทอน' },
          { shiftId: shiftOpen.id, type: 'OUT', amount: 30, category: 'REFUND', reason: 'คืนเงิน' },
        ] });

        let n = 0;
        const order = async (o: { at: number; status?: any; customerId?: string; shiftId?: string; discount?: number; vat?: number; cogs?: number; subtotal?: number;
          items: { p: any; qty: number; price: number; base?: number; unitName?: string; disc?: number; cost?: number }[]; pays?: { method: any; amount: number }[] }) => {
          const lines = o.items.map((i) => ({ productId: i.p.id, quantity: i.qty, baseQuantity: i.base ?? null, unitName: i.unitName ?? null, unitPrice: i.price, discountAmount: i.disc ?? 0, unitCost: i.cost ?? 40, total: r2(i.qty * i.price - (i.disc ?? 0)) }));
          const subtotal = o.subtotal ?? r2(lines.reduce((s, l) => s + l.total, 0));
          return db.order.create({
            data: {
              orderNumber: `TRK-${++n}`, userId: admin.id, customerId: o.customerId, shiftId: o.shiftId, status: o.status ?? 'COMPLETED',
              subtotal, discountAmount: o.discount ?? 0, totalAmount: r2(subtotal - (o.discount ?? 0)), totalCogs: o.cogs ?? 0, vatAmount: o.vat ?? 0, vatRate: o.vat ? 7 : 0,
              createdAt: new Date(o.at), items: { create: lines }, payments: { create: o.pays ?? [] },
            },
            include: { items: true },
          });
        };
        const ret = (o: any, at: number, method: string, amount: number, extra: { vat?: number; cogs?: number; items?: any[] } = {}) =>
          db.orderReturn.create({ data: {
            returnNumber: `TRK-R${++n}`, orderId: o.id, refundMethod: method, refundAmount: amount, vatAmount: extra.vat ?? 0, cogsReturned: extra.cogs ?? 0,
            reason: 'tricky', createdAt: new Date(at), items: { create: extra.items ?? [] },
          } });

        // midnight borders: exactly 00:00 Bangkok today, 1 ms before (yesterday); start of the month and 1 ms before
        const o1 = await order({ at: todayStart, shiftId: shiftOpen.id, discount: 10.55, vat: 18.61, cogs: 120,
          items: [{ p: pA, qty: 3, price: 100, disc: 5 }], pays: [{ method: 'CASH', amount: 100 }, { method: 'CREDIT_CARD', amount: 184.45 }] });
        await order({ at: todayStart - 1, discount: 10.55, cogs: 120, items: [{ p: pB, qty: 3, price: 100, disc: 5 }], pays: [{ method: 'CREDIT_NOTE', amount: 284.45 }] });
        await order({ at: monthStart, cogs: 12.34, items: [{ p: pZero, qty: 1, price: 19.5, cost: 12.34 }], pays: [{ method: 'QR_PROMPTPAY', amount: 19.5 }] });
        await order({ at: monthStart - 1, cogs: 12.34, items: [{ p: pZero, qty: 1, price: 19.5, cost: 12.34 }], pays: [{ method: 'TRANSFER', amount: 19.5 }] });
        // PENDING bill of packs (12 per pack) without any payment row: counts as a cash sale
        await order({ at: now - 3600000, status: 'PENDING', customerId: cDup1.id, cogs: 84, items: [{ p: pPack, qty: 2, base: 24, unitName: 'โหล', price: 600, cost: 3.5 }] });
        // zero subtotal (free goods) and a voided bill (with a return that must be ignored) from the closed shift
        await order({ at: now - 2 * 3600000, subtotal: 0, items: [{ p: pA, qty: 1, price: 0 }] });
        const o5 = await order({ at: now - 2.5 * day, status: 'VOIDED', shiftId: shiftClosed.id, cogs: 40, items: [{ p: pA, qty: 1, price: 77 }], pays: [{ method: 'CASH', amount: 77 }] });
        await ret(o5, now - 2 * 3600000, 'CASH', 77, { items: [{ orderItemId: o5.items[0].id, productId: pA.id, quantity: 1, baseQuantity: 1, refundAmount: 77, unitCost: 40 }] });
        // credit sales of every age; same-name customers; a debt that is PAID
        const o6 = await order({ at: now - 40 * day, customerId: cCode.id, cogs: 80, items: [{ p: pRet, qty: 2, price: 50 }], pays: [{ method: 'CREDIT_DEBT', amount: 100 }] });
        const o7 = await order({ at: now - 20 * day, customerId: cDup2.id, cogs: 40, items: [{ p: pB, qty: 1, price: 99.99 }], pays: [{ method: 'CREDIT_DEBT', amount: 50 }, { method: 'TRANSFER', amount: 49.99 }] });
        const o8 = await order({ at: now - 90 * day, customerId: cDup1.id, cogs: 40, items: [{ p: pA, qty: 1, price: 70 }], pays: [{ method: 'CREDIT_DEBT', amount: 70 }] });
        const o9 = await order({ at: now - 100 * day, customerId: cDup1.id, cogs: 40, items: [{ p: pB, qty: 1, price: 70 }], pays: [{ method: 'CREDIT_DEBT', amount: 70 }] });
        const debt = (o: any, customerId: string, total: number, remaining: number, status: any) =>
          db.customerDebt.create({ data: { customerId, orderId: o.id, totalDebt: total, paidAmount: total - remaining, remainingAmount: remaining, status, createdAt: o.createdAt } });
        const d6 = await debt(o6, cCode.id, 100, 50, 'PARTIALLY_PAID');
        await debt(o7, cDup2.id, 50, 50, 'PENDING');
        await debt(o8, cDup1.id, 70, 70, 'PAID');
        await debt(o9, cDup1.id, 70, 70, 'OVERDUE');
        await db.debtPayment.createMany({ data: [
          { debtId: d6.id, amount: 10, paymentMethod: 'CASH', cashierName: 'e2e', paymentDate: new Date(now - 3600000) },
          { debtId: d6.id, amount: 15, paymentMethod: 'TRANSFER', cashierName: 'e2e', paymentDate: new Date(now - 3600000), cancelledAt: new Date() },
        ] });
        // returns made today: of a 40-day-old bill (debt reduction, not restocked: return-only product of the period),
        // a refund without lines (VAT bill), and yesterday a transfer refund of a restocked line
        await ret(o6, now - 60000, 'DEBT_REDUCTION', 50, { items: [{ orderItemId: o6.items[0].id, productId: pRet.id, quantity: 1, baseQuantity: 1, refundAmount: 50, unitCost: 40, restock: false }] });
        await ret(o1, now - 30000, 'CASH', 10, { vat: 0.65 });
        await ret(o7, todayStart - 1000, 'TRANSFER', 99.99, { cogs: 40, items: [{ orderItemId: o7.items[0].id, productId: pB.id, quantity: 1, baseQuantity: 1, refundAmount: 99.99, unitCost: 40 }] });
        await db.order.update({ where: { id: o6.id }, data: { returnedAmount: 50 } });
        await db.order.update({ where: { id: o1.id }, data: { returnedAmount: 10 } });
        await db.order.update({ where: { id: o7.id }, data: { returnedAmount: 99.99 } });

        // claims (string figures, zero figures, no metadata) and supplier return notes (one cancelled)
        const claim = (no: string, at: number, metadata: any) =>
          db.customerClaim.create({ data: { claimNumber: no, productId: pA.id, claimType: 'EXCHANGE', problemDescription: 'tricky', supplierId: sup.id, createdAt: new Date(at), metadata } });
        await claim('TRK-C1', now - 60000, { accounting: { replacementCost: '12.5', refundPaid: 3 } });
        await claim('TRK-C2', todayStart - 60000, { accounting: { replacementCost: 0, refundPaid: 0 } });
        await claim('TRK-C3', now - 10 * day, null);
        await claim('TRK-C4', now - 5 * day, { accounting: { replacementCost: 40.25, refundPaid: '0' } });
        const note = (no: string, status: any, total: number) =>
          db.supplierReturnNote.create({ data: { returnNumber: no, supplierId: sup.id, totalAmount: total, remainingCreditAmount: total, status, items: { create: [{ itemType: 'DEFECTIVE', quantity: 1, unitCost: total, total }, { itemType: 'OVERSTOCK', quantity: 1, unitCost: 3, total: 3 }] } } });
        await note('TRK-N1', 'PENDING', 7.25);
        await note('TRK-N2', 'CANCELLED', 100);

        // ledger rows of the P&L
        const accounts = await db.moneyAccount.findMany();
        const safe = accounts.find((a) => a.type === 'CASH_SAFE')!;
        const bank = accounts.find((a) => a.type === 'BANK')!;
        const drawer = accounts.find((a) => a.type === 'CASH_DRAWER')!;
        const cats = await db.expenseCategory.findMany({ take: 2, orderBy: { sortOrder: 'asc' } });
        const tx = (data: any) => db.moneyTransaction.create({ data: { occurredAt: new Date(now - 60000), ...data } });
        const exp = await tx({ accountId: safe.id, direction: 'OUT', amount: 120, type: 'EXPENSE', categoryId: cats[0].id });
        await tx({ accountId: safe.id, direction: 'IN', amount: 120, type: 'REVERSAL', reversalOfId: exp.id, categoryId: cats[0].id });
        await tx({ accountId: safe.id, direction: 'OUT', amount: 45.5, type: 'EXPENSE', categoryId: cats[1].id });
        await tx({ accountId: bank.id, direction: 'OUT', amount: 10, type: 'EXPENSE' });
        await tx({ accountId: bank.id, direction: 'IN', amount: 33, type: 'OTHER_INCOME' });
        await tx({ accountId: drawer.id, direction: 'OUT', amount: 2.5, type: 'SHIFT_OVER_SHORT' });
        await tx({ accountId: bank.id, direction: 'IN', amount: 7, type: 'ADJUSTMENT' });
        await tx({ accountId: drawer.id, direction: 'OUT', amount: 5, type: 'ADJUSTMENT' });
        await tx({ accountId: bank.id, direction: 'OUT', amount: 8, type: 'EXPENSE', categoryId: cats[1].id, occurredAt: new Date(now - 50 * day) });
        await db.auditLog.createMany({ data: [
          { action: 'STOCK_ADJUST_SUB', entity: 'Product', details: { costValue: -25.5 }, createdAt: new Date(now - 60000) },
          { action: 'STOCK_ADJUST_SUB', entity: 'Product', details: { costValue: '-4.5' }, createdAt: new Date(now - 60000) },
          { action: 'STOCK_ADJUST_SUB', entity: 'Product', details: { costValue: 3 }, createdAt: new Date(now - 60000) },
          { action: 'STOCK_ADJUST_SUB', entity: 'Product', details: { costValue: -9 }, createdAt: new Date(now - 50 * day) },
        ] });
      } finally {
        await db.$disconnect();
      }
    });

    it('every tab, every period: still the same numbers as the old client-side functions', async () => {
      await state.expectParity();
    });

    it('P&L claims / write-offs / ledger: same as the old row-by-row sums', async () => {
      const db = new PrismaClient();
      try {
        const bkk = (t: number) => new Date(t + 7 * 3600000).toISOString().slice(0, 10);
        for (const [from, to] of [[bkk(Date.now()), bkk(Date.now())], [bkk(Date.now() - 60 * day), bkk(Date.now())], ['2020-01-01', '2030-01-01']]) {
          const pl = (await api('get', `/finance/profit-loss?from=${from}&to=${to}`, A).expect(200)).body;
          const period = { gte: new Date(`${from}T00:00:00+07:00`), lt: new Date(Date.parse(`${to}T00:00:00+07:00`) + day) };
          // the loops /finance/profit-loss ran before (planning.service.ts at c60c929)
          let replacementCost = 0, refundsPaid = 0;
          for (const c of await db.customerClaim.findMany({ where: { createdAt: period }, select: { metadata: true } })) {
            const acc = ((c.metadata as any) || {}).accounting || {};
            replacementCost += Number(acc.replacementCost) || 0;
            refundsPaid += Number(acc.refundPaid) || 0;
          }
          const rec = await db.supplierReturnNoteItem.aggregate({ where: { itemType: 'DEFECTIVE', note: { status: { not: 'CANCELLED' }, createdAt: period } }, _sum: { total: true } });
          const supplierRecovery = Number(rec._sum.total || 0);
          const adj = await db.auditLog.findMany({ where: { action: 'STOCK_ADJUST_SUB', createdAt: period }, select: { details: true } });
          const stockWriteOff = r2(adj.reduce((s, a) => s + Math.max(0, -Number((a.details as any)?.costValue || 0)), 0));
          const rows = await db.moneyTransaction.findMany({
            where: { occurredAt: period, type: { in: ['EXPENSE', 'OTHER_INCOME', 'SHIFT_OVER_SHORT', 'ADJUSTMENT', 'REVERSAL'] } },
            select: { type: true, direction: true, amount: true, reversalOfId: true, category: { select: { name: true } }, account: { select: { type: true } } },
          });
          const originals = new Map((await db.moneyTransaction.findMany({ where: { id: { in: rows.filter((r) => r.reversalOfId).map((r) => r.reversalOfId!) } } })).map((o) => [o.id, o.type]));
          const expenses: Record<string, number> = {};
          let otherIncome = 0, overShort = 0, adjustments = 0;
          for (const r of rows) {
            const kind = r.type === 'REVERSAL' ? originals.get(r.reversalOfId || '') : r.type;
            const signed = (r.direction === 'IN' ? 1 : -1) * Number(r.amount);
            if (kind === 'EXPENSE') { const k = r.category?.name || 'อื่นๆ'; expenses[k] = r2((expenses[k] || 0) - signed); }
            else if (kind === 'OTHER_INCOME') otherIncome += signed;
            else if (kind === 'SHIFT_OVER_SHORT') overShort += signed;
            else if (kind === 'ADJUSTMENT' && r.account.type !== 'CASH_DRAWER') adjustments += signed;
          }
          for (const k of Object.keys(expenses)) if (Math.abs(expenses[k]) < 0.005) delete expenses[k];
          expect({ from, to, claims: pl.claims, stockWriteOff: pl.stockWriteOff, expenses: pl.expenses, otherIncome: pl.otherIncome, cashOverShort: pl.cashOverShort, accountAdjustments: pl.accountAdjustments }).toEqual({
            from, to,
            claims: { replacementCost: r2(replacementCost), refundsPaid: r2(refundsPaid), supplierRecovery: r2(supplierRecovery), net: r2(replacementCost + refundsPaid - supplierRecovery) },
            stockWriteOff, expenses, otherIncome: r2(otherIncome), cashOverShort: r2(overShort), accountAdjustments: r2(adjustments),
          });
        }
        // the data really has these cases
        const today = (await api('get', '/finance/profit-loss', A)).body;
        expect(today.claims.replacementCost).toBeGreaterThan(0);
        expect(today.stockWriteOff).toBeGreaterThan(0);
        expect(Object.keys(today.expenses).length).toBeGreaterThan(0);
      } finally {
        await db.$disconnect();
      }
    });

    it('dashboard stock position: same as the old loop over batches', async () => {
      const db = new PrismaClient();
      try {
        const [threshold, products, batches] = await Promise.all([
          db.storeSettings.findFirst().then((s: any) => (Number.isFinite(Number(s?.lowStockThreshold)) ? Number(s.lowStockThreshold) : 5)),
          db.product.findMany({ where: { isActive: true }, select: { id: true, isBundle: true, costPrice: true, basePrice: true, priceLevel1: true } }),
          db.stockBatch.findMany({ where: { quantityRemaining: { not: 0 } }, select: { productId: true, quantityRemaining: true, unitCost: true } }),
        ]);
        const val = valueStock(batches);
        let stockCostValue = 0, stockRetailValue = 0, lowStockCount = 0, outOfStockCount = 0;
        for (const p of products) {
          if (p.isBundle) continue;
          const v = val[p.id];
          const qty = v?.quantityRemaining || 0;
          stockCostValue += qty > 0 ? (v!.totalCostValue > 0 ? v!.totalCostValue : qty * Number(p.costPrice || 0)) : 0;
          stockRetailValue += qty * Number(p.priceLevel1 || p.basePrice || 0);
          if (qty <= 0) outOfStockCount++;
          else if (qty <= threshold) lowStockCount++;
        }
        const dash = (await api('get', '/reports/dashboard?range=today', A).expect(200)).body;
        expect(dash.inventory).toEqual({ lowStockThreshold: threshold, totalProducts: products.length, lowStockCount, outOfStockCount, stockCostValue: r2(stockCostValue), stockRetailValue: r2(stockRetailValue) });
      } finally {
        await db.$disconnect();
      }
    });

    it('paging, search and sort parameters', async () => {
      const get = async (q: string) => (await api('get', `/reports/tabs?range=all&${q}`, A).expect(200)).body;
      const b = (await get('tab=bestsellers&q=TRK-&limit=2&sort=revenue')).bestsellers;
      expect(b.allProducts).toHaveLength(2);
      expect(b.total).toBeGreaterThan(2);
      expect(b.allProducts.every((p: any) => p.sku.startsWith('TRK-'))).toBe(true);
      expect(b.allProducts[0].totalRevenue).toBeGreaterThanOrEqual(b.allProducts[1].totalRevenue);
      expect(b.productCount).toBeGreaterThan(b.total);
      const c = (await get('tab=customers&q=ซ้ำ&sort=debt')).customers;
      expect(c.allCustomers.length).toBeGreaterThan(0);
      expect(c.allCustomers.every((x: any) => x.name.includes('ซ้ำ'))).toBe(true);
      expect(c.total).toBe(c.allCustomers.length);
      const i = (await get('tab=inventory&list=deadstock&q=TRK-DEAD')).inventory;
      expect(i.items.map((x: any) => x.sku)).toEqual(['TRK-DEAD']);
      expect((await get('tab=inventory&limit=100000')).inventory.limit).toBe(500);
      await api('get', '/reports/tabs?tab=bestsellers&sort=nope', A).expect(400);
      await api('get', '/reports/tabs?tab=inventory&list=nope', A).expect(400);
      await api('get', '/reports/tabs?tab=customers&page=0', A).expect(400);
      await api('get', '/reports/tabs?tab=customers&limit=abc', A).expect(400);
    });

    it('Round 1 upgrades: real inventory suppliers, category & supplier filters, margin sort, payment details, and VIEW_COST masking', async () => {
      const get = async (q: string, tok = A) => (await api('get', `/reports/tabs?range=all&${q}`, tok).expect(200)).body;

      // 1) Inventory resolves real suppliers (not hardcoded 'ทั่วไป') + categoryId & supplierId filters + filteredTotals
      const invAll = await get('tab=inventory&limit=500');
      expect(invAll.canViewCost).toBe(true);
      expect(Array.isArray(invAll.filterOptions?.categories)).toBe(true);
      expect(Array.isArray(invAll.filterOptions?.suppliers)).toBe(true);
      expect(invAll.filterOptions.suppliers.some((s: any) => s.id === UNKNOWN_SUPPLIER_ID && s.name === UNKNOWN_SUPPLIER_NAME)).toBe(true);
      expect(invAll.inventory.items.every((x: any) => x.supplierName !== 'ทั่วไป')).toBe(true);
      expect(invAll.inventory.items.some((x: any) => x.supplierName !== UNKNOWN_SUPPLIER_NAME)).toBe(true);

      const itemWithSup = invAll.inventory.items.find((x: any) => x.supplierName !== UNKNOWN_SUPPLIER_NAME);
      expect(itemWithSup).toBeDefined();
      const realSup = invAll.filterOptions.suppliers.find((s: any) => s.name === itemWithSup.supplierName);
      expect(realSup).toBeDefined();
      const invBySup = (await get(`tab=inventory&supplierId=${encodeURIComponent(realSup.id)}&limit=500`)).inventory;
      expect(invBySup.items.length).toBeGreaterThan(0);
      expect(invBySup.items.every((x: any) => x.supplierName === realSup.name)).toBe(true);
      expect(invBySup.filteredTotals.stock).toBeCloseTo(invBySup.items.reduce((s: number, x: any) => s + x.stock, 0), 5);

      // 2) Best sellers: sort=margin, categoryId filter, filteredTotals
      const bsMargin = (await get('tab=bestsellers&sort=margin&limit=50')).bestsellers;
      expect(bsMargin.sort).toBe('margin');
      for (let idx = 1; idx < bsMargin.allProducts.length; idx++) {
        expect(bsMargin.allProducts[idx - 1].profitMarginPercent).toBeGreaterThanOrEqual(bsMargin.allProducts[idx].profitMarginPercent);
      }
      const cat = invAll.filterOptions.categories.find((c: any) => bsMargin.allProducts.some((p: any) => p.category === c.name));
      if (cat) {
        const bsCat = (await get(`tab=bestsellers&categoryId=${encodeURIComponent(cat.id)}&limit=50`)).bestsellers;
        expect(bsCat.allProducts.length).toBeGreaterThan(0);
        expect(bsCat.allProducts.every((x: any) => x.category === cat.name)).toBe(true);
      }

      // 3) Sales period comparison (salesPrevious) + Payments per-bank & shift list (paymentDetails)
      const salesToday = (await api('get', '/reports/tabs?range=today&tab=sales', A).expect(200)).body;
      expect(salesToday.salesPrevious).toMatchObject({
        totalOrders: expect.any(Number),
        totalNetSales: expect.any(Number),
        totalGrossProfit: expect.any(Number),
      });
      const payAll = await get('tab=payments');
      expect(payAll.paymentDetails).toBeDefined();
      expect(Array.isArray(payAll.paymentDetails.transferAccounts)).toBe(true);
      expect(Array.isArray(payAll.paymentDetails.shiftList)).toBe(true);
      expect(payAll.paymentDetails.shiftList.length).toBeGreaterThan(0);

      // 4) VIEW_COST masking across dashboard and report tabs for VIEW_REPORTS-only user (viewer1)
      const V = (await api('post', '/auth/login', undefined, { username: 'viewer1', password: 'View@test99' }).expect(201)).body.access_token;
      const dashV = (await api('get', '/reports/dashboard?range=today&compare=1', V).expect(200)).body;
      expect(dashV.canViewCost).toBe(false);
      expect(dashV.sales.cogs).toBe(0);
      expect(dashV.sales.grossProfit).toBe(0);
      expect(dashV.sales.grossProfitInclVat).toBe(0);
      expect(dashV.previous.grossProfit).toBe(0);
      expect(dashV.inventory.stockCostValue).toBe(0);
      expect(dashV.topProducts.every((p: any) => p.cost === 0)).toBe(true);

      const salesV = await get('tab=sales', V);
      expect(salesV.canViewCost).toBe(false);
      expect(salesV.sales.totalCogs).toBe(0);
      expect(salesV.sales.totalGrossProfit).toBe(0);
      expect(salesV.sales.overallMargin).toBe(0);
      expect(salesV.sales.dailyBreakdown.every((d: any) => d.cogs === 0 && d.grossProfit === 0 && d.profitMarginPercent === 0)).toBe(true);

      const bsV = await get('tab=bestsellers', V);
      expect(bsV.bestsellers.totals.cost).toBe(0);
      expect(bsV.bestsellers.totals.profit).toBe(0);
      expect(bsV.bestsellers.topByProfit).toEqual([]);
      expect(bsV.bestsellers.allProducts.every((p: any) => p.totalCost === 0 && p.totalProfit === 0 && p.profitMarginPercent === 0)).toBe(true);

      const invV = await get('tab=inventory', V);
      expect(invV.inventory.totalCostVal).toBe(0);
      expect(invV.inventory.totalPotentialProfit).toBe(0);
      expect(invV.inventory.deadstockCostVal).toBe(0);
      expect(invV.inventory.items.every((p: any) => p.costPrice === 0 && p.totalCostValue === 0 && p.potentialProfit === 0)).toBe(true);
    });
  });

  describe('POS catalogue: delta sync and photos by URL', () => {
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const THUMB = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    /** a photo's bytes (base64) as GET /product-images/:id serves them (`thumb`: ?size=thumb) */
    const photoB64 = async (id: string, thumb = false) =>
      ((await http.get(`/api/product-images/${id}${thumb ? '?size=thumb' : ''}`).buffer(true)
        .parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); })
        .expect(200)).body as Buffer).toString('base64');
    const sync = async (since?: string, token = A) =>
      (await api('get', `/products/sync${since !== undefined ? `?since=${encodeURIComponent(since)}` : ''}`, token).expect(200)).body;
    /** the client side: full load, then deltas merged by id */
    const client = new Map<string, any>();
    let cursor = '';
    const pull = async () => {
      const b = await sync(cursor);
      if (b.full) client.clear();
      for (const p of b.products) client.set(p.id, p);
      for (const id of b.deleted) client.delete(id);
      cursor = b.cursor;
      return b;
    };
    const ids = (b: any) => b.products.map((p: any) => p.id).sort();
    const sk = { child: '', bundle: '', x: '', gone: '', cat: '', sup: '' };

    it('first call: every product (same rows as GET /products) and a cursor; then an empty delta', async () => {
      const b = await pull();
      expect(b.full).toBe(true);
      expect(typeof b.cursor).toBe('string');
      const list = (await api('get', '/products', A).expect(200)).body;
      expect(b.products).toEqual(list);
      expect(b.products.every((p: any) => !('stockBatches' in p))).toBe(true);
      const again = await pull();
      expect(again).toMatchObject({ full: false, products: [], deleted: [] });
    });

    it('new products, photos, bundles and stock show up in the delta', async () => {
      sk.cat = (await api('post', '/categories', A, { name: 'SYNC หมวด' }).expect(201)).body.id;
      const mk = async (body: any) => (await api('post', '/products', A, { basePrice: 20, priceLevel1: 20, costPrice: 8, unit: 'ชิ้น', ...body }).expect(201)).body;
      const child = await mk({ name: 'SYNC ลูก', barcodes: ['SYNC-BC-1'] });
      sk.child = child.id;
      sk.x = (await mk({
        name: 'SYNC รูป', categoryId: sk.cat,
        images: [{ dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${THUMB}`, name: 'a.png', isCover: true }],
      })).id;
      sk.bundle = (await mk({ name: 'SYNC ชุด', isBundle: true, bundleItems: [{ childProductId: sk.child, quantity: 2 }] })).id;
      await api('post', '/inventory/adjust', A, { productId: sk.child, type: 'SET', amount: 9, reason: 'e2e' }).expect(201);
      const b = await pull();
      expect(b.full).toBe(false);
      expect(ids(b)).toEqual([sk.bundle, sk.child, sk.x].sort());
      expect(client.get(sk.child).stock).toBe(9);
      expect(client.get(sk.bundle).stock).toBe(4); // floor(9 / 2) sets
      expect(client.get(sk.bundle).bundleItems[0].childProduct).toMatchObject({ id: sk.child, name: 'SYNC ลูก', sku: child.sku });
      const img = client.get(sk.x).images[0];
      expect(img).toMatchObject({ name: 'a.png', isCover: true, url: `/api/product-images/${img.id}`, thumbUrl: `/api/product-images/${img.id}?size=thumb` });
      expect(img.dataUrl).toBeUndefined();
      expect(client.get(sk.x).category.name).toBe('SYNC หมวด');
    });

    it('a sale changes the product and the bundles it is part of', async () => {
      await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: state.shift2.id, items: [{ productId: sk.child, quantity: 3, unitPrice: 20 }], payments: [{ method: 'CASH', amount: 60 }] }).expect(201);
      const b = await pull();
      expect(ids(b)).toEqual([sk.bundle, sk.child].sort());
      expect(client.get(sk.child).stock).toBe(6);
      expect(client.get(sk.bundle).stock).toBe(3);
    });

    it('price, barcode, category rename, deactivation, receiving and deletes all bump the cursor', async () => {
      await api('patch', `/products/${sk.x}`, A, { basePrice: 25, priceLevel1: 25 }).expect(200);
      expect(ids(await pull())).toEqual([sk.x]);
      expect(client.get(sk.x).priceLevel1).toBe('25');
      await api('patch', `/products/${sk.child}`, A, { barcodes: ['SYNC-BC-2'] }).expect(200);
      expect(ids(await pull())).toEqual([sk.bundle, sk.child].sort());
      expect(client.get(sk.child).barcodes.map((x: any) => x.barcode)).toEqual(['SYNC-BC-2']);
      await api('patch', `/categories/${sk.cat}`, A, { name: 'SYNC หมวดใหม่' }).expect(200);
      expect(ids(await pull())).toEqual([sk.x]);
      expect(client.get(sk.x).category.name).toBe('SYNC หมวดใหม่');
      await api('patch', `/products/${sk.x}`, A, { isActive: false }).expect(200);
      expect(ids(await pull())).toEqual([sk.x]);
      expect(client.get(sk.x).isActive).toBe(false);
      const sup = (await api('post', '/suppliers', A, { name: 'SYNC Supplier', creditTerms: 0 })).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: sk.child, quantity: 4, unitCost: 7 }] }).expect(201)).body;
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 4, unitCost: 7 }] }).expect(201);
      const r = await pull();
      expect(ids(r)).toEqual(expect.arrayContaining([sk.bundle, sk.child]));
      expect(client.get(sk.child).stock).toBe(10);
      sk.gone = (await api('post', '/products', A, { name: 'SYNC ลบ', basePrice: 1 }).expect(201)).body.id;
      expect(ids(await pull())).toEqual([sk.gone]);
      await api('delete' as any, `/products/${sk.gone}`, A).expect(200);
      const d = await pull();
      expect(d).toMatchObject({ full: false, products: [], deleted: [sk.gone] });
      expect(client.has(sk.gone)).toBe(false);
    });

    it('full load + deltas == a fresh full load', async () => {
      const fresh = await sync();
      expect(fresh.full).toBe(true);
      expect(client.size).toBe(fresh.products.length);
      for (const p of fresh.products) expect(client.get(p.id)).toEqual(p);
    });

    it('bad, foreign or very old cursors give a full reload; cost fields only with VIEW_COST', async () => {
      for (const bad of ['', 'nope', 'v1.1-2.0.' + Buffer.from('1:2:').toString('base64url'), cursor.replace(/^v1\.\d+-\d+(-\d+)?\./, 'v1.1-2.'), cursor.replace(/^v1\.(\d+-\d+)-\d+\./, 'v1.$1.'), cursor.replace(/^(v1\.\d+-\d+(?:-\d+)?\.)\d+/, '$1' + (Date.now() - 8 * 86400_000))]) {
        expect((await sync(bad)).full).toBe(true);
      }
      expect((await sync(cursor)).full).toBe(false);
      const asCashier = await sync(undefined, C);
      const row = asCashier.products.find((p: any) => p.id === sk.child);
      expect(row.costPrice).toBeUndefined();
      expect(row.stock).toBe(10);
      expect(JSON.stringify(asCashier.products)).not.toMatch(/"(costPrice|unitCost|lastCost)"/);
    });

    it('round 2: after the change log is emptied (reset database = TRUNCATE) an old cursor gets a full catalogue', async () => {
      const before = await sync();
      expect((await sync(before.cursor)).full).toBe(false);
      const db = new PrismaClient();
      try {
        await db.$executeRawUnsafe('TRUNCATE TABLE product_changes RESTART IDENTITY');
      } finally {
        await db.$disconnect();
      }
      expect((await sync(before.cursor)).full).toBe(true);
    });

    it('GET /product-images/:id serves the photo without login, cacheable; ?size=thumb the small copy', async () => {
      const img = client.get(sk.x).images[0];
      const r = await http.get(img.url).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect(r.headers['content-type']).toBe('image/png');
      expect(r.headers['cache-control']).toContain('immutable');
      expect(Buffer.compare(r.body, Buffer.from(PNG, 'base64'))).toBe(0);
      await http.get(img.url).set('If-None-Match', r.headers.etag).expect(304);
      const t = await http.get(img.thumbUrl).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
      expect(Buffer.compare(t.body, Buffer.from(THUMB, 'base64'))).toBe(0);
      await http.get('/api/product-images/does-not-exist').expect(404);
      // only image data URLs are served
      const html = (await api('post', '/products', A, { name: 'SYNC html', basePrice: 1, images: [{ dataUrl: 'data:text/html;base64,PGgxPng8L2gxPg==' }] }).expect(201)).body;
      await http.get(`/api/product-images/${html.images[0].id}`).expect(404);
    });

    it('photo editor: one photo is replaced by its edited copy in place; the other photos and the product stay', async () => {
      const photo = (name: string, isCover: boolean) => ({ dataUrl: `data:image/png;base64,${PNG}`, name, isCover });
      const p = (await api('post', '/products', A, { name: 'SYNC แต่งรูป', basePrice: 25, priceLevel1: 25, images: [photo('1.png', false), photo('2.png', true), photo('3.png', false)] }).expect(201)).body;
      const bare = (await api('post', '/products', A, { name: 'SYNC ไม่มีรูป', basePrice: 1 }).expect(201)).body;
      await pull();
      // photo URLs of the ticked products, in the order asked; unknown ids left out
      const list = (await api('post', '/products/photos', A, { ids: [bare.id, 'nope', p.id] }).expect(201)).body;
      expect(list.map((r: any) => [r.id, r.images.map((i: any) => i.name)])).toEqual([[bare.id, []], [p.id, ['1.png', '2.png', '3.png']]]);
      expect(list[1].images[1]).toMatchObject({ isCover: true, url: `/api/product-images/${p.images[1].id}` });
      expect(list[1].images[1].dataUrl).toBeUndefined();
      await api('post', '/products/photos', A, { ids: 'x' }).expect(400);

      const old = p.images[1].id;
      const edited = { dataUrl: `data:image/png;base64,${THUMB}`, thumbDataUrl: `data:image/png;base64,${THUMB}` };
      await api('post', `/products/photos/${old}/replace`, A, { dataUrl: 'data:text/html;base64,PGgxPg==' }).expect(400);
      await api('post', `/products/photos/${old}/replace`, A, {}).expect(400);
      await api('post', `/products/photos/${old}/replace`, C, edited).expect(403);
      const now = (await api('post', `/products/photos/${old}/replace`, A, edited).expect(201)).body;
      expect(now.id).not.toBe(old); // a photo URL is cached for good
      const after = (await api('get', `/products/${p.id}`, A).expect(200)).body;
      expect(after.images.map((i: any) => [i.id, i.name, i.isCover])).toEqual([[p.images[0].id, '1.png', false], [now.id, '2.png', true], [p.images[2].id, '3.png', false]]);
      expect(after.images[1].dataUrl).toBeUndefined();
      expect(await photoB64(now.id)).toBe(THUMB);
      expect(await photoB64(now.id, true)).toBe(THUMB);
      expect(Number(after.priceLevel1)).toBe(25);
      await http.get(`/api/product-images/${old}`).expect(404);
      expect(ids(await pull())).toContain(p.id); // the POS gets the new photo
      // somebody else edited it first
      await api('post', `/products/photos/${old}/replace`, A, edited).expect(404);
      expect((await api('get', `/products/${p.id}`, A)).body.images).toHaveLength(3);
    });

    it('saving the photo list by id keeps the photo data; new photos are added; an old-style list replaces', async () => {
      const before = (await api('get', `/products/${sk.x}`, A).expect(200)).body.images;
      expect(before).toHaveLength(1);
      await api('patch', `/products/${sk.x}`, A, {
        images: [{ id: before[0].id, name: 'a.png', isCover: false }, { dataUrl: `data:image/png;base64,${THUMB}`, name: 'b.png', isCover: true }],
      }).expect(200);
      const after = (await api('get', `/products/${sk.x}`, A).expect(200)).body.images;
      expect(after.map((i: any) => [i.name, i.isCover, i.sortOrder])).toEqual([['a.png', false, 0], ['b.png', true, 1]]);
      expect(after[0].id).toBe(before[0].id);
      // the product answer carries photo metadata + urls only (2026-12-24: the data URLs made every product read MBs)
      expect(after[0].dataUrl).toBeUndefined();
      expect(after[0].url).toBe(`/api/product-images/${after[0].id}`);
      expect(await photoB64(after[0].id)).toBe(PNG);
      expect(await photoB64(after[0].id, true)).toBe(THUMB);
      expect(ids(await pull())).toContain(sk.x);
      // an unknown id (another product's photo) is not taken over
      const other = (await api('post', '/products', A, { name: 'SYNC other', basePrice: 1, images: [{ dataUrl: `data:image/png;base64,${PNG}` }] }).expect(201)).body;
      await api('patch', `/products/${sk.x}`, A, { images: [{ id: other.images[0].id }, { id: after[1].id }] }).expect(200);
      expect((await api('get', `/products/${sk.x}`, A)).body.images.map((i: any) => i.id)).toEqual([after[1].id]);
      expect((await api('get', `/products/${other.id}`, A)).body.images).toHaveLength(1);
      // clients that send every photo as data (older frontends) still replace the list
      await api('patch', `/products/${sk.x}`, A, { images: [{ dataUrl: `data:image/png;base64,${PNG}`, name: 'c.png' }] }).expect(200);
      const c = (await api('get', `/products/${sk.x}`, A)).body.images;
      expect(c.map((i: any) => i.name)).toEqual(['c.png']);
      // saved without a small copy: ?size=thumb serves the full photo
      expect(c[0].thumbDataUrl).toBeUndefined();
      expect(await photoB64(c[0].id, true)).toBe(PNG);
      expect(client.size).toBeGreaterThan(0);
    });

    it('up to 8 photos per product (owner 2026-12-10, docs/product-photos.md): order kept, a 9th refused on create and edit', async () => {
      const photo = (i: number) => ({ dataUrl: `data:image/png;base64,${PNG}`, name: `ลาย ${i}.png`, isCover: i === 1 });
      const eight = [1, 2, 3, 4, 5, 6, 7, 8].map(photo);
      const p = (await api('post', '/products', A, { name: 'สินค้าแปดลาย', basePrice: 10, priceLevel1: 10, unit: 'ชิ้น', images: eight }).expect(201)).body;
      expect(p.images.map((i: any) => i.name)).toEqual(eight.map((i) => i.name));
      const nine = [...eight, photo(9)];
      expect(String((await api('post', '/products', A, { name: 'สินค้าเก้าลาย', basePrice: 10, priceLevel1: 10, unit: 'ชิ้น', images: nine }).expect(400)).body.message)).toContain('สูงสุด 8 รูป');
      await api('patch', `/products/${p.id}`, A, { images: [...p.images.map((i: any) => ({ id: i.id, name: i.name, isCover: i.isCover })), photo(9)] }).expect(400);
      // the 8 saved photos kept by id, in a new order
      const reordered = [...p.images].reverse().map((i: any) => ({ id: i.id, name: i.name, isCover: i.isCover }));
      const saved = (await api('patch', `/products/${p.id}`, A, { images: reordered }).expect(200)).body;
      expect(saved.images.map((i: any) => i.name)).toEqual([...eight].reverse().map((i) => i.name));
    });

    it('catalogue rows carry the same data as the full product (GET /products/:id), minus batches and photo data', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'SYNC ผู้ขาย', creditTerms: 0 })).body;
      const full = (await api('post', '/products', A, {
        name: 'SYNC ครบ', basePrice: 12.5, priceLevel1: 12.5, priceLevel2: 11, costPrice: 7.25, unit: 'ขวด', categoryId: sk.cat,
        barcodes: ['SYNC-FULL-1', 'SYNC-FULL-2'],
        packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, barcode: 'SYNC-FULL-P', priceLevel1: 70.5 }, { name: 'ลัง', qtyPerPrev: 4, priceLevel1: 270, priceLevel3: 260 }],
        wholesalePrices: [{ minQuantity: 10, unitPrice: 12 }, { minQuantity: 50.5, unitPrice: 11.75 }],
        supplierEntries: [{ supplierId: sup.id, supplierSku: 'S-1', lastCost: 6.5, isPreferred: true }],
        images: [{ dataUrl: `data:image/png;base64,${PNG}`, name: 'z.png', isCover: true }],
      }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: full.id, type: 'SET', amount: 7, reason: 'e2e' }).expect(201);
      const list = (await api('get', '/products', A).expect(200)).body;
      const pick = (x: any, ks: string[]) => Object.fromEntries(ks.map((k) => [k, x?.[k]]));
      for (const id of [full.id, sk.child, sk.bundle, sk.x]) {
        const row = list.find((p: any) => p.id === id);
        const d = (await api('get', `/products/${id}`, A).expect(200)).body;
        for (const k of Object.keys(d)) {
          if (['barcodes', 'images', 'stockBatches', 'suppliers', 'bundleItems', 'supplierEntries'].includes(k)) continue;
          expect([k, row[k]]).toEqual([k, d[k]]);
        }
        const byCode = (a: any[]) => [...a].sort((x, y) => x.barcode.localeCompare(y.barcode));
        expect(byCode(row.barcodes)).toEqual(byCode(d.barcodes.map((b: any) => pick(b, ['barcode', 'label']))));
        expect(row.images.map((i: any) => pick(i, ['id', 'name', 'isCover', 'sortOrder']))).toEqual(d.images.map((i: any) => pick(i, ['id', 'name', 'isCover', 'sortOrder'])));
        const slim = (e: any) => ({ ...e, supplier: e.supplier ? pick(e.supplier, ['id', 'name']) : null });
        expect(row.supplierEntries.map(slim)).toEqual(d.supplierEntries.map(slim));
        expect(row.suppliers).toEqual(d.suppliers.map((x: any) => ({ ...pick(x, ['id', 'supplierId', 'supplierSku', 'supplierProductName', 'barcodes', 'unitCost', 'isPreferred']), supplier: pick(x.supplier, ['id', 'name']) })));
        expect(row.bundleItems).toEqual(d.bundleItems.map((b: any) => ({ ...pick(b, ['id', 'childProductId', 'quantity']), childProduct: pick(b.childProduct, ['id', 'name', 'sku', 'unit', 'basePrice', 'priceLevel1']) })));
      }
      const fullRow = list.find((p: any) => p.id === full.id);
      expect(fullRow).toMatchObject({ stock: 7, priceLevel1: '12.5', costPrice: '7.25', supplierId: sup.id });
      expect(fullRow.wholesalePrices.map((w: any) => [w.minQuantity, w.unitPrice])).toEqual([[10, '12'], [50.5, '11.75']]);
      expect(fullRow.packagingUnits.map((u: any) => [u.name, u.qtyPerPrev, u.priceLevel1, u.priceLevel3])).toEqual([['แพ็ค', 6, '70.5', null], ['ลัง', 4, '270', '260']]);
      expect((await pull()).products.map((p: any) => p.id)).toContain(full.id);
      expect(client.get(full.id)).toEqual(fullRow);
    });

    it('/inventory/stock: stock per product without the batch rows', async () => {
      const rows = (await api('get', '/inventory/stock', A).expect(200)).body;
      const child = rows.find((p: any) => p.id === sk.child);
      expect(child.computedStock).toBe(10);
      expect(child.stockBatches).toBeUndefined();
      expect(rows.find((p: any) => p.id === sk.bundle).computedStock).toBe(0); // own batches only (as before)
    });
  });
  describe('payables: GET /payables/bills equals the bills the page built in the browser', () => {
    const allBills = async (query = '') => {
      const out: any[] = [];
      let first: any;
      for (let page = 1; page < 1000; page++) {
        const body = (await api('get', `/payables/bills?page=${page}&limit=3${query}`, A).expect(200)).body;
        if (page === 1) first = body;
        out.push(...body.data);
        if (body.data.length < 3) break;
      }
      return { rows: out, first };
    };
    /** numbers rounded (float summing order may differ), undefined dropped (JSON) */
    const norm = (v: any) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x)));
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      const s1 = (await api('post', '/suppliers', A, { name: 'AP ผู้ขาย หนึ่ง', contactName: 'คุณเอ', phone: '021112222', creditTerms: 30 }).expect(201)).body;
      const s2 = (await api('post', '/suppliers', A, { name: 'AP Supplier Two', creditTerms: 0 }).expect(201)).body;
      ids.s1 = s1.id; ids.s2 = s2.id;
      const mkPo = async (supplierId: string, items: any[], receive: number[] | null, invoice?: string) => {
        const po = (await api('post', '/purchase-orders', A, { supplierId, status: 'ISSUED', items: items.map((i) => ({ productId: state.p.id, ...i })) }).expect(201)).body;
        if (receive) {
          await api('post', `/purchase-orders/${po.id}/receive`, A, {
            clientReceiptId: randomUUID(), ...(invoice ? { supplierInvoiceNo: invoice } : {}),
            items: po.items.map((i: any, k: number) => ({ purchaseOrderItemId: i.id, receivedQty: receive[k], unitCost: Number(i.unitCost) })),
          }).expect(201);
        }
        return po.id as string;
      };
      ids.a = await mkPo(s1.id, [{ quantity: 10, unitCost: 20 }], [10]);
      ids.b = await mkPo(s1.id, [{ quantity: 10, unitCost: 30 }], [4]); // partially received
      ids.c = await mkPo(s2.id, [{ quantity: 10, unitCost: 10, vatType: 'EXCLUDED', vatRate: 7 }], [10]); // 107 incl. VAT
      ids.d = await mkPo(s2.id, [{ quantity: 5, unitCost: 40 }], null); // not received: not a bill
      ids.e = await mkPo(s1.id, [{ quantity: 3, unitCost: 50 }], [3], 'INV-ภาษี-77');
      await api('post', '/supplier-returns', A, { supplierId: s1.id, items: [{ productId: state.p.id, itemType: 'OVERSTOCK', quantity: 1, unitCost: 10, total: 10 }], totalCreditAmount: 10, deductStock: true }).expect(201);
      await api('post', '/supplier-returns', A, { supplierId: s1.id, items: [{ productId: state.p.id, itemType: 'OVERSTOCK', quantity: 1, unitCost: 15, total: 15 }], totalCreditAmount: 15, deductStock: true }).expect(201);
      const notes = (await api('get', `/supplier-returns?supplierId=${s1.id}&limit=50`, A)).body.data;
      const note10 = notes.find((n: any) => Number(n.totalAmount) === 10).id;
      const pay = (body: any) => api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id, ...body }).expect(201);
      // full payment with a discount and a credit note; a partial payment; a multi-bill voucher with a discount
      await pay({ supplierId: s1.id, billsToSettle: [{ poId: ids.a, amountToPay: 200 }], matchedDebitNotes: [{ returnNoteId: note10, amountToDeduct: 10 }], discountAmount: 5 });
      await pay({ supplierId: s1.id, billsToSettle: [{ poId: ids.b, amountToPay: 50 }] });
      await pay({ supplierId: s1.id, billsToSettle: [{ poId: ids.e, amountToPay: 100 }, { poId: ids.b, amountToPay: 20 }], discountAmount: 3 });
      // the VAT bill can be paid in full (107): the payable cap counts VAT; then a cancelled voucher
      const v4 = (await pay({ supplierId: s2.id, billsToSettle: [{ poId: ids.c, amountToPay: 107 }] })).body.voucher;
      await api('post', `/payables/vouchers/${v4.id}/cancel`, A, { reason: 'e2e' }).expect(201);
    });

    /** what the old page computed from its downloads (POs with each line's gross per unit as unitCost = the one intended change) */
    const oldPage = async () => {
      const pos = (await api('get', '/purchase-orders?limit=1000', A).expect(200)).body.data as any[];
      const suppliers = (await api('get', '/suppliers', A).expect(200)).body;
      const vouchers = ((await api('get', '/payables/vouchers?limit=200', A).expect(200)).body.data as any[]).map(legacyPayables.normalizeVoucherRow);
      const notes = ((await api('get', '/supplier-returns?limit=200', A).expect(200)).body.data as any[]).map((n) => ({ status: n.frontendStatus || n.status, remainingCreditAmount: Number(n.remainingCreditAmount ?? n.totalAmount ?? 0), supplierId: n.supplierId }));
      const original = legacyPayables.mapPosToPayableBills(pos, suppliers, vouchers);
      const grossPos = pos.map((po) => ({ ...po, items: po.items.map((i: any) => ({ ...i, unitCost: Number(i.quantity) ? Number(i.total) / Number(i.quantity) : Number(i.unitCost) })) }));
      const bills = legacyPayables.mapPosToPayableBills(grossPos, suppliers, vouchers).map((b: any, k: number) => ({ ...b, items: original[k].items }));
      return { original, bills, notes };
    };

    it('every bill, its figures, payments and order', async () => {
      const { original, bills } = await oldPage();
      const { rows } = await allBills();
      expect(rows.map((b) => b.poNumber)).toEqual(bills.map((b: any) => b.poNumber));
      expect(norm(rows)).toEqual(norm(bills));
      expect(rows.find((b) => b.poId === ids.d)).toBeUndefined();
      // the one intended difference: the VAT bill counted quantity x unitCost (100) in the browser
      const oldC = original.find((b: any) => b.poId === ids.c);
      const newC = rows.find((b) => b.poId === ids.c);
      expect([oldC.receivedAmount, oldC.remainingPayable]).toEqual([100, 100]);
      expect([newC.receivedAmount, newC.remainingPayable, newC.paymentStatus]).toEqual([107, 107, 'UNPAID']);
      const a = rows.find((b) => b.poId === ids.a);
      expect([a.paymentStatus, a.remainingPayable, a.alreadyPaidAmount, a.alreadyDiscountAmount, a.payments.length]).toEqual(['PAID', 0, 200, 5, 1]);
      const b = rows.find((x) => x.poId === ids.b);
      expect([b.paymentStatus, b.remainingPayable, b.alreadyPaidAmount, b.payments.length]).toEqual(['PARTIALLY_PAID', 50, 70, 2]);
      expect(b.payments[0].discountAmount).toBe(3);
      expect(b.payments[0].netCashOrTransferPaid).toBe(20);
      // a page of 3 and slim rows
      const p2 = (await api('get', '/payables/bills?page=2&limit=3&slim=1', A).expect(200)).body;
      expect(norm(p2.data)).toEqual(norm(bills.slice(3, 6).map((x: any) => ({ ...x, items: [], payments: [] }))));
      expect(p2.meta).toMatchObject({ total: bills.length, page: 2, limit: 3, totalPages: Math.ceil(bills.length / 3) });
    });

    it('cards and per-supplier summary over every bill; filters equal the page filter', async () => {
      const { bills, notes } = await oldPage();
      const { first } = await allBills('&search=zzz-none');
      const cards = legacyPayables.pageCards(bills, notes);
      expect(first.summary.billCount).toBe(bills.length);
      expect(first.summary.unpaidCount).toBe(cards.unpaidBillsCount);
      expect(first.summary.totalOutstanding).toBeCloseTo(cards.totalOutstandingDebt, 6);
      expect(first.summary.totalPaid).toBeCloseTo(cards.totalPaidAmount, 6);
      expect(first.summary.availableCredit).toBeCloseTo(cards.totalAvailableDebitCredit, 6);
      expect(first.summary.availableCreditCount).toBe(cards.availableCreditCount);
      for (const sid of [ids.s1, ids.s2]) {
        const open = bills.filter((b: any) => b.supplierId === sid && b.remainingPayable > 0);
        const credit = notes.filter((n) => n.supplierId === sid && n.status !== 'CANCELLED' && n.remainingCreditAmount > 0);
        const row = first.summary.suppliers.find((x: any) => x.supplierId === sid) || { openCount: 0, debt: 0, creditCount: 0, creditTotal: 0 };
        expect(row.openCount).toBe(open.length);
        expect(row.debt).toBeCloseTo(open.reduce((s: number, b: any) => s + b.remainingPayable, 0), 6);
        expect(row.creditCount).toBe(credit.length);
        expect(row.creditTotal).toBeCloseTo(credit.reduce((s, n) => s + n.remainingCreditAmount, 0), 6);
      }
      expect(first.summary.suppliers.find((x: any) => x.supplierId === ids.s1).creditTotal).toBe(15);
      const cases: [string, string, string][] = [
        ['', 'ALL', 'UNPAID'], ['', 'ALL', 'PARTIALLY_PAID'], ['', 'ALL', 'PAID'], ['', ids.s1, 'ALL'], ['', ids.s2, 'PAID'],
        ['ap ผู้ขาย', 'ALL', 'ALL'], ['ap supplier', 'ALL', 'ALL'], ['PO', ids.s1, 'UNPAID'],
      ];
      for (const [search, sup, status] of cases) {
        const q = `&search=${encodeURIComponent(search)}&supplierId=${sup}&paymentStatus=${status}`;
        const { rows, first: f } = await allBills(q);
        const expected = legacyPayables.pageFilter(bills, search, sup, status);
        expect({ search, sup, status, ids: rows.map((b) => b.poId) }).toEqual({ search, sup, status, ids: expected.map((b: any) => b.poId) });
        expect(f.meta.total).toBe(expected.length);
      }
      // the supplier's invoice number is searchable too (new); open=1 = something payable now
      const inv = await allBills('&search=' + encodeURIComponent('ภาษี-77'));
      expect(inv.rows.map((b) => b.poId)).toEqual([ids.e]);
      const open = await allBills('&open=1');
      expect(open.rows.map((b) => b.poId)).toEqual(bills.filter((b: any) => b.remainingPayable > 0).map((b: any) => b.poId));
      await api('get', '/payables/bills?paymentStatus=bad', A).expect(400);
      expect((await api('get', '/payables/bills?limit=5000&slim=1', A).expect(200)).body.meta.limit).toBe(5000);
      expect((await api('get', '/payables/bills?limit=5000', A).expect(200)).body.meta.limit).toBe(500);
    });

    it('SQL figures (slim rows, filters, cards) equal billFigures (full rows) on edge-case bills', async () => {
      const db = new PrismaClient();
      try {
        const sup = await db.supplier.create({ data: { name: '' } }); // empty name -> "ไม่ระบุผู้จำหน่าย"
        const p = await db.product.findFirstOrThrow({ where: { id: state.p.id } });
        let at = Date.now() + 60000;
        const mk = async (no: string, po: any, items: any[]) => db.purchaseOrder.create({
          data: { poNumber: no, supplierId: sup.id, status: 'RECEIVED', createdAt: new Date((at += 1000)), ...po, items: { create: items.map((i) => ({ productId: p.id, ...i })) } },
        });
        await mk('EDGE-THIRDS', { totalAmount: 100, remainingPayable: 100 }, [{ quantity: 3, unitCost: 33.33, total: 100, receivedQty: 1 }]);
        await mk('EDGE-NOITEMS', { totalAmount: 55.55, remainingPayable: 55.55 }, []);
        await mk('EDGE-ZEROQTY', { totalAmount: 10, remainingPayable: 10 }, [{ quantity: 0, unitCost: 10, total: 0, receivedQty: 1 }]);
        await mk('EDGE-OVERPAID', { status: 'PARTIALLY_RECEIVED', totalAmount: 200, paidAmount: 150, remainingPayable: 50 }, [{ quantity: 10, unitCost: 20, total: 200, receivedQty: 5 }]);
        await mk('EDGE-NEGREM', { totalAmount: 30, paidAmount: 40, remainingPayable: -10, paymentStatus: 'PAID' }, [{ quantity: 1, unitCost: 30, total: 30, receivedQty: 1 }]);
        await mk('EDGE-DBSTATUS', { totalAmount: 0, remainingPayable: 0, paymentStatus: 'PARTIALLY_PAID' }, [{ quantity: 1, unitCost: 0, total: 0, receivedQty: 1 }]);
        await mk('EDGE-HALF', { totalAmount: 1.25, remainingPayable: 1.25 }, [{ quantity: 8, unitCost: 0.16, total: 1, receivedQty: 1 }, { quantity: 2, unitCost: 0.13, total: 0.25, receivedQty: 2 }]);
      } finally {
        await db.$disconnect();
      }
      const { rows: full } = await allBills();
      const slim: any[] = (await api('get', '/payables/bills?limit=5000&slim=1', A).expect(200)).body.data;
      const figures = (b: any) => ({ poId: b.poId, supplierName: b.supplierName, billDate: b.billDate, status: b.status, paymentStatus: b.paymentStatus, totalAmount: b.totalAmount, receivedAmount: b.receivedAmount, alreadyPaidAmount: b.alreadyPaidAmount, alreadyDiscountAmount: b.alreadyDiscountAmount, remainingPayable: b.remainingPayable, itemsCount: b.itemsCount });
      expect(norm(slim.map(figures))).toEqual(norm(full.map(figures)));
      const edge = full.filter((b) => String(b.poNumber).startsWith('EDGE-'));
      expect(edge.map((b) => [b.poNumber, b.supplierName, b.receivedAmount, b.remainingPayable, b.paymentStatus])).toEqual([
        ['EDGE-HALF', 'ไม่ระบุผู้จำหน่าย', 0.38, 0.38, 'UNPAID'],
        ['EDGE-DBSTATUS', 'ไม่ระบุผู้จำหน่าย', 0, 0, 'PARTIALLY_PAID'],
        ['EDGE-NEGREM', 'ไม่ระบุผู้จำหน่าย', 30, 0, 'PAID'],
        ['EDGE-OVERPAID', 'ไม่ระบุผู้จำหน่าย', 100, 0, 'PARTIALLY_PAID'],
        ['EDGE-ZEROQTY', 'ไม่ระบุผู้จำหน่าย', 10, 10, 'UNPAID'],
        ['EDGE-NOITEMS', 'ไม่ระบุผู้จำหน่าย', 55.55, 55.55, 'UNPAID'],
        ['EDGE-THIRDS', 'ไม่ระบุผู้จำหน่าย', 33.33, 33.33, 'UNPAID'],
      ]);
      // filters / cards over the SQL figures = the same rules applied to the full rows
      for (const st of ['UNPAID', 'PARTIALLY_PAID', 'PAID']) {
        expect((await allBills(`&paymentStatus=${st}`)).rows.map((b) => b.poId)).toEqual(full.filter((b) => b.paymentStatus === st).map((b) => b.poId));
      }
      expect((await allBills('&search=' + encodeURIComponent('ไม่ระบุ'))).rows.map((b) => b.poNumber)).toEqual(edge.map((b) => b.poNumber));
      const { first } = await allBills('&open=1');
      expect(first.summary.billCount).toBe(full.length);
      expect(first.summary.unpaidCount).toBe(full.filter((b) => b.paymentStatus !== 'PAID').length);
      expect(first.summary.totalOutstanding).toBeCloseTo(full.reduce((s, b) => s + b.remainingPayable, 0), 6);
      expect(first.summary.totalPaid).toBeCloseTo(full.reduce((s, b) => s + b.alreadyPaidAmount, 0), 6);
      const supRow = first.summary.suppliers.find((x: any) => x.supplierId === edge[0].supplierId);
      expect([supRow.openCount, supRow.debt]).toEqual([4, 99.26]);
      // purchase_order_item_totals (trigger-kept) == the sums over the current lines, after every write of the suite
      // plus an update, a move, a delete and a PO deletion here
      const db2 = new PrismaClient();
      try {
        const lines = await db2.purchaseOrderItem.findMany({ where: { purchaseOrder: { poNumber: { startsWith: 'EDGE-' } } }, include: { purchaseOrder: true }, orderBy: { id: 'asc' } });
        const half = lines.filter((l) => l.purchaseOrder.poNumber === 'EDGE-HALF');
        const thirds = lines.find((l) => l.purchaseOrder.poNumber === 'EDGE-THIRDS')!;
        await db2.purchaseOrderItem.updateMany({ where: { purchaseOrderId: half[0].purchaseOrderId }, data: { receivedQty: { increment: 1 } } });
        const eighths = half.find((l) => Number(l.quantity) === 8)!; // received 2 of 8 for 1.00 -> 0.25
        await db2.purchaseOrderItem.update({ where: { id: eighths.id }, data: { purchaseOrderId: thirds.purchaseOrderId } });
        await db2.purchaseOrderItem.delete({ where: { id: half.find((l) => l.id !== eighths.id)!.id } }); // EDGE-HALF has no lines left -> bill amount = total
        await db2.purchaseOrder.delete({ where: { id: lines.find((l) => l.purchaseOrder.poNumber === 'EDGE-ZEROQTY')!.purchaseOrderId } });
        const diff = await db2.$queryRaw<any[]>`
          SELECT COALESCE(t.purchase_order_id, x.purchase_order_id) AS po, t.item_count, x.n, t.received_value::text AS kept, x.v::text AS fresh
            FROM purchase_order_item_totals t
            FULL JOIN (SELECT purchase_order_id, COUNT(*)::int AS n, SUM(received_qty * CASE WHEN quantity > 0 THEN total / quantity ELSE unit_cost END) AS v
                         FROM purchase_order_items GROUP BY 1) x ON x.purchase_order_id = t.purchase_order_id
           WHERE t.item_count IS DISTINCT FROM COALESCE(x.n, 0) OR (x.n IS NOT NULL AND t.received_value IS DISTINCT FROM x.v)`;
        expect(diff).toEqual([]);
        expect(await db2.purchaseOrderItemTotal.count()).toBeGreaterThan(5);
      } finally {
        await db2.$disconnect();
      }
      const after = (await allBills('&search=EDGE-')).rows;
      expect(after.map((b) => [b.poNumber, b.itemsCount, b.receivedAmount, b.remainingPayable])).toEqual([
        ['EDGE-HALF', 0, 1.25, 1.25],
        ['EDGE-DBSTATUS', 1, 0, 0],
        ['EDGE-NEGREM', 1, 30, 0],
        ['EDGE-OVERPAID', 1, 100, 0],
        ['EDGE-NOITEMS', 0, 55.55, 55.55],
        ['EDGE-THIRDS', 2, 33.58, 33.58],
      ]);
      const slimAfter: any[] = (await api('get', '/payables/bills?limit=5000&slim=1&search=EDGE-', A).expect(200)).body.data;
      expect(norm(slimAfter.map(figures))).toEqual(norm(after.map(figures)));
    });

    it('credit notes with credit left (?available=1) and the newest PO supplier per product', async () => {
      const all = (await api('get', '/supplier-returns?limit=500', A).expect(200)).body.data as any[];
      const avail = (await api('get', '/supplier-returns?available=1&limit=500', A).expect(200)).body.data as any[];
      expect(avail.map((n) => n.id)).toEqual(all.filter((n) => n.status !== 'CANCELLED' && Number(n.remainingCreditAmount) > 0).map((n) => n.id));
      const pos = (await api('get', '/purchase-orders?limit=500', A).expect(200)).body.data as any[];
      const newest = pos.find((po) => po.items.some((i: any) => i.productId === state.p.id));
      const rows = (await api('get', `/purchase-orders/product-suppliers?ids=${state.p.id},nope`, A).expect(200)).body;
      expect(rows).toEqual([{ productId: state.p.id, supplierId: newest.supplierId, supplierName: newest.supplier.name }]);
      expect((await api('get', '/purchase-orders/product-suppliers', A).expect(200)).body).toEqual([]);
      // a supplier's POs, all pages
      const s1 = (await api('get', `/purchase-orders?supplierId=${ids.s1}&limit=2&page=2`, A).expect(200)).body;
      expect(s1.meta.total).toBe(3);
      expect(s1.data.map((p: any) => p.id)).toEqual(pos.filter((p) => p.supplierId === ids.s1).slice(2).map((p) => p.id));
    });
  });

  describe('management lists: server paging / search / sort equal the old in-browser lists', () => {
    /** every page of a paged endpoint, concatenated */
    const allPages = async (path: string, limit: number) => {
      const out: any[] = [];
      let first: any;
      for (let page = 1; page < 1000; page++) {
        const body = (await api('get', `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=${limit}`, A).expect(200)).body;
        if (page === 1) first = body;
        out.push(...body.data);
        if (body.data.length < limit) break;
      }
      return { rows: out, first };
    };

    beforeAll(async () => {
      // Thai names / barcodes / pack barcodes / suppliers / customers with profiles
      const sup = (await api('post', '/suppliers', A, { name: 'LIST ผู้ขาย', creditTerms: 0 })).body;
      state.listSup = sup.id;
      const cat = (await api('post', '/categories', A, { name: 'LIST หมวด' }).expect(201)).body.id;
      state.listCat = cat;
      // the SKU is generated by the server; these rows stand for older / imported products with hand-made codes
      // (search must still find them by code, including "_" and "%"), so the code is set directly in the DB
      const mk = async ({ sku, ...body }: any) => {
        const made = (await api('post', '/products', A, { basePrice: 20, unit: 'ชิ้น', ...body }).expect(201)).body;
        const pdb = new PrismaClient();
        try { await pdb.product.update({ where: { id: made.id }, data: { sku } }); } finally { await pdb.$disconnect(); }
        return { ...made, sku };
      };
      const a = await mk({ name: 'เอ ปากกาลูกลื่น 50%', sku: 'LIST-A_1', priceLevel1: 15, priceLevel2: 14, categoryId: cat, barcodes: ['8850001112223'] });
      await mk({ name: 'ไม้บรรทัด รุ่น ก', sku: 'LIST-B', priceLevel1: 0, categoryId: cat, packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 12, barcode: 'PACK-LIST-777' }] });
      await mk({ name: 'ยางลบ', sku: 'list-c', basePrice: 7, supplierEntries: [{ supplierId: sup.id, supplierSku: 'S-LIST', lastCost: 3, isPreferred: true }] });
      await api('post', '/inventory/adjust', A, { productId: a.id, type: 'SET', amount: 3, reason: 'e2e' }).expect(201);
      const custs = [
        { name: 'LIST บริษัท ก', phone: '0811110001', type: 'COMPANY', companyName: 'บจก. ทดสอบรายการ', taxId: '0105551234567', creditLimit: 5000, priceLevel: 3, code: 'CUST-0042' },
        { name: 'LIST คุณ ข', phone: '0811110002', creditLimit: '100', priceLevel: 2, contactPerson: 'สมศรี' },
        { name: 'LIST คุณ ค', phone: '0811110003' },
      ];
      for (const c of custs) await api('post', '/customers', A, c).expect(201);
    });

    it('products: every filter / sort / search gives the same rows in the same order as the old table', async () => {
      const catalog = (await api('get', '/products', A).expect(200)).body as any[];
      const meta = (await api('get', '/products/page?page=1&limit=5', A).expect(200)).body.meta;
      expect(meta.allCount).toBe(catalog.length);
      const threshold = meta.lowStockThreshold;
      // the store mapping (toStoreProduct) and the old useProductFilters
      const rows = catalog.map((p) => {
        const basePrice = Number(p.priceLevel1 || p.basePrice || 0);
        return {
          id: p.id, name: p.name, sku: p.sku, categoryId: p.categoryId, stock: Number(p.computedStock),
          basePrice, priceLevel1: p.priceLevel1 != null ? Number(p.priceLevel1) : basePrice,
          priceLevel2: p.priceLevel2 != null ? Number(p.priceLevel2) : null, priceLevel3: p.priceLevel3 != null ? Number(p.priceLevel3) : null,
          priceLevel4: p.priceLevel4 != null ? Number(p.priceLevel4) : null, priceLevel5: p.priceLevel5 != null ? Number(p.priceLevel5) : null,
          barcodes: [...p.barcodes.map((b: any) => b.barcode), ...p.packagingUnits.map((u: any) => u.barcode).filter(Boolean)],
          suppliers: p.supplierEntries.map((e: any) => e.supplierId),
        };
      });
      const old = (o: { q?: string; cat?: string; sup?: string; stock?: string; sort?: string; dir?: string }) => {
        const q = (o.q || '').toLowerCase();
        let list = rows.filter((p) => {
          const matchSearch = p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.barcodes.some((b: string) => b.trim().toLowerCase().includes(q));
          const matchStock = !o.stock ? true : o.stock === 'out' ? p.stock === 0 : o.stock === 'low' ? p.stock > 0 && p.stock <= threshold
            : o.stock === 'normal' ? p.stock > threshold : o.stock === 'negative' ? p.stock < 0 : p.stock <= threshold;
          return matchSearch && (!o.cat || p.categoryId === o.cat) && (!o.sup || p.suppliers.includes(o.sup)) && matchStock;
        });
        if (o.sort) {
          const k = o.sort as keyof (typeof rows)[number];
          list = [...list].sort((a, b) => {
            const av = a[k] ?? 0, bv = b[k] ?? 0;
            if (typeof av === 'string') return o.dir === 'asc' ? av.localeCompare(String(bv), 'th') : String(bv).localeCompare(av, 'th');
            return o.dir === 'asc' ? Number(av) - Number(bv) : Number(bv) - Number(av);
          });
        }
        return list.map((p) => p.id);
      };
      const cases: { q?: string; cat?: string; sup?: string; stock?: string; sort?: string; dir?: string }[] = [
        {}, { q: 'ปากกา' }, { q: 'list-' }, { q: '50%' }, { q: 'a_1' }, { q: '1112' }, { q: 'pack-list' }, { q: 'ไม่มีสินค้านี้' },
        { cat: state.listCat }, { sup: state.listSup }, { stock: 'out' }, { stock: 'low' }, { stock: 'normal' }, { stock: 'negative' }, { stock: 'reorder' },
        { sort: 'name', dir: 'asc' }, { sort: 'name', dir: 'desc' }, { sort: 'stock', dir: 'asc' }, { sort: 'stock', dir: 'desc' },
        { sort: 'basePrice', dir: 'desc' }, { sort: 'priceLevel1', dir: 'asc' }, { sort: 'priceLevel2', dir: 'desc' }, { sort: 'priceLevel5', dir: 'asc' },
        { q: 'list', sort: 'name', dir: 'asc', stock: 'out' },
      ];
      for (const c of cases) {
        const qs = new URLSearchParams();
        if (c.q) qs.set('q', c.q);
        if (c.cat) qs.set('categoryId', c.cat);
        if (c.sup) qs.set('supplierId', c.sup);
        if (c.stock) qs.set('stock', c.stock);
        if (c.sort) { qs.set('sort', c.sort); qs.set('dir', c.dir!); }
        const { rows: got, first } = await allPages(`/products/page?${qs.toString()}`, 7);
        expect({ c, ids: got.map((p) => p.id) }).toEqual({ c, ids: old(c) });
        expect(first.meta.total).toBe(old(c).length);
      }
      // rows are the catalogue rows
      const one = (await api('get', '/products/page?page=1&limit=1&q=LIST-A_1', A).expect(200)).body.data[0];
      const { unitCost: oneCost, ...oneRow } = one;
      expect(oneRow).toEqual(catalog.find((p) => p.sku === 'LIST-A_1'));
      expect(typeof oneCost === 'number' || oneCost === null).toBe(true);
      // inventory cards over every product
      const st = (await api('get', '/products/page?page=1&limit=1&stats=1', A).expect(200)).body.stats;
      // BUG-05 v1.5.3: valued at cost (FIFO pool of the stock on hand, else the reference cost), never the selling price
      const pdb = new PrismaClient();
      const batches = await pdb.stockBatch.findMany({ select: { productId: true, quantityRemaining: true, unitCost: true } });
      const prods = await pdb.product.findMany({ select: { id: true, isBundle: true, costPrice: true } });
      await pdb.$disconnect();
      const val = prods.reduce((sum, p) => {
        if (p.isBundle) return sum;
        const mine = batches.filter((b) => b.productId === p.id);
        const stockQ = mine.reduce((t, b) => t + Number(b.quantityRemaining), 0);
        if (stockQ <= 0) return sum;
        const pos = mine.filter((b) => Number(b.quantityRemaining) > 0);
        const posQ = pos.reduce((t, b) => t + Number(b.quantityRemaining), 0);
        const posV = pos.reduce((t, b) => t + Number(b.quantityRemaining) * Number(b.unitCost), 0);
        const unit = posQ > 0 && posV > 0 ? posV / posQ : Number(p.costPrice ?? 0);
        return sum + stockQ * unit;
      }, 0);
      expect(st.totalItems).toBe(rows.length);
      expect(st.totalBaseUnits).toBeCloseTo(rows.reduce((s, p) => s + p.stock, 0), 6);
      expect(st.totalValuation).toBeCloseTo(val, 6);
      expect(st.outOfStockCount).toBe(rows.filter((p) => p.stock === 0).length);
      expect(st.lowStockCount).toBe(rows.filter((p) => p.stock > 0 && p.stock <= threshold).length);
      expect(st.negativeStockCount).toBe(rows.filter((p) => p.stock < 0).length);
      await api('get', '/products/page?stock=bad', A).expect(400);
      await api('get', '/products/page?sort=costPrice', A).expect(400);
      // cashier: no cost fields
      const cRow = (await api('get', '/products/page?page=1&limit=1&q=LIST-A_1', C).expect(200)).body.data[0];
      expect(cRow.costPrice).toBeUndefined();
      // past the last page: empty rows, real total
      const past = (await api('get', '/products/page?page=999&limit=50&q=LIST', A).expect(200)).body;
      expect(past.data).toEqual([]);
      expect(past.meta.total).toBe(old({ q: 'list' }).length);
    });

    it('customers: paged list == old page filters over the full list; cards + next code over every customer', async () => {
      const full = (await api('get', '/customers', A).expect(200)).body as any[];
      expect(full.every((c) => c.debts === undefined && typeof c.currentDebt === 'number')).toBe(true);
      const norm = full.map((c, idx) => ({
        ...c, type: c.type === 'COMPANY' ? 'COMPANY' : 'INDIVIDUAL', code: c.code || `CUST-${String(idx + 1).padStart(4, '0')}`,
        creditLimit: Number(c.creditLimit ?? 0), priceLevel: [1, 2, 3, 4, 5].includes(Number(c.priceLevel)) ? Number(c.priceLevel) : 1,
      }));
      const old = (search: string, type: string, level: string) => norm.filter((c) => {
        const q = search.toLowerCase();
        const m = c.name.toLowerCase().includes(q) || c.phone.includes(q) || (c.code && c.code.toLowerCase().includes(q))
          || (c.companyName && c.companyName.toLowerCase().includes(q)) || (c.taxId && c.taxId.includes(q)) || (c.contactPerson && c.contactPerson.toLowerCase().includes(q));
        const t = type === 'all' || (type === 'credit' ? c.creditLimit > 0 : type === 'hasDebt' ? c.currentDebt > 0 : c.type === type);
        return m && t && (level === 'all' || c.priceLevel === Number(level));
      }).map((c) => c.id);
      for (const [search, type, level] of [['', 'all', 'all'], ['list', 'all', 'all'], ['บจก', 'all', 'all'], ['0105551', 'all', 'all'], ['สมศรี', 'all', 'all'],
        ['cust-0042', 'all', 'all'], ['', 'COMPANY', 'all'], ['', 'INDIVIDUAL', 'all'], ['', 'credit', 'all'], ['', 'hasDebt', 'all'], ['', 'all', '2'], ['list', 'credit', '3']]) {
        const qs = new URLSearchParams({ type, priceLevel: level });
        if (search) qs.set('search', search);
        const { rows, first } = await allPages(`/customers?${qs.toString()}`, 2);
        expect({ search, type, level, ids: rows.map((c) => c.id) }).toEqual({ search, type, level, ids: old(search, type, level) });
        expect(rows.map((c) => c.currentDebt)).toEqual(rows.map((c) => full.find((f) => f.id === c.id).currentDebt));
        const stats = first.stats;
        expect(stats).toMatchObject({
          total: norm.length, companyCount: norm.filter((c) => c.type === 'COMPANY').length,
          totalCreditCustomers: norm.filter((c) => c.creditLimit > 0).length,
          totalPoints: norm.reduce((s, c) => s + Number(c.points || 0), 0),
        });
        expect(stats.totalDebt).toBeCloseTo(norm.reduce((s, c) => s + c.currentDebt, 0), 6);
        const maxCode = Math.max(0, ...norm.map((c) => Number((/CUST-(\d+)/i.exec(c.code) || [])[1] || 0)));
        expect(stats.nextCode).toBe(`CUST-${String(maxCode + 1).padStart(4, '0')}`);
      }
      await api('get', '/customers?page=1&type=bad', A).expect(400);
    });

    it('orders: pages, status tab, search and range counts', async () => {
      const all = (await api('get', '/orders?limit=1000', A).expect(200)).body.data as any[];
      const { rows, first } = await allPages('/orders?counts=1', 3);
      expect(rows.map((o) => o.id)).toEqual(all.map((o) => o.id));
      const nonVoid = all.filter((o) => o.status !== 'VOIDED');
      expect(first.meta.counts).toEqual({
        all: all.length, completed: nonVoid.length, voided: all.length - nonVoid.length,
        revenue: Math.round(nonVoid.reduce((s, o) => s + Number(o.totalAmount), 0) * 100) / 100,
      });
      const voided = await allPages('/orders?statusGroup=voided', 3);
      expect(voided.rows.map((o) => o.id)).toEqual(all.filter((o) => o.status === 'VOIDED').map((o) => o.id));
      const done = await allPages('/orders?statusGroup=completed', 3);
      expect(done.rows.map((o) => o.id)).toEqual(nonVoid.map((o) => o.id));
      // search by a product name on the bill (the old page searched item names)
      const withItem = all.find((o) => o.items.length > 0);
      const name = withItem.items[0].product.name;
      const found = await allPages(`/orders?search=${encodeURIComponent(name)}`, 50);
      expect(found.rows.map((o) => o.id)).toEqual(all.filter((o) => o.items.some((i: any) => i.product.name.toLowerCase().includes(name.toLowerCase()))
        || o.orderNumber.toLowerCase().includes(name.toLowerCase()) || (o.note || '').toLowerCase().includes(name.toLowerCase())
        || (o.customer?.name || '').toLowerCase().includes(name.toLowerCase())).map((o) => o.id));
      expect((await api('get', `/orders?search=${encodeURIComponent(withItem.orderNumber)}`, A).expect(200)).body.data.map((o: any) => o.id)).toEqual([withItem.id]);
      await api('get', '/orders?statusGroup=bad', A).expect(400);
    });

    it('debts: status groups / customer filter / stats == old page logic over every debt', async () => {
      const all = (await api('get', '/debts?limit=500', A).expect(200)).body.data as any[];
      const now = Date.now();
      const paid = (d: any) => d.status === 'PAID' || Number(d.remainingAmount) <= 0;
      const groups: Record<string, (d: any) => boolean> = {
        all: () => true, unpaid: (d) => !paid(d), paid,
        overdue: (d) => !paid(d) && !!d.dueDate && new Date(d.dueDate).getTime() < now,
      };
      for (const [g, f] of Object.entries(groups)) {
        const { rows, first } = await allPages(`/debts?statusGroup=${g}&stats=1`, 2);
        expect({ g, ids: rows.map((d) => d.id) }).toEqual({ g, ids: all.filter(f).map((d) => d.id) });
        expect(first.stats).toMatchObject({
          totalBills: all.length, paidCount: all.filter(paid).length, unpaidCount: all.filter((d) => !paid(d)).length,
          overdueCount: all.filter(groups.overdue).length,
        });
        expect(first.stats.totalOutstanding).toBeCloseTo(all.reduce((s, d) => s + Number(d.remainingAmount), 0), 6);
      }
      if (all.length) {
        const d0 = all[0];
        const byCust = await allPages(`/debts?customerId=${d0.customerId}`, 50);
        expect(byCust.rows.map((d) => d.id)).toEqual(all.filter((d) => d.customerId === d0.customerId).map((d) => d.id));
        const byName = await allPages(`/debts?search=${encodeURIComponent(d0.customer.name)}`, 50);
        expect(byName.rows.map((d) => d.id)).toContain(d0.id);
        expect(byName.rows[0].customer).toHaveProperty('profile');
      }
      // POS debt picker: owing (remaining > 0) for a customer; orders page: the debts of given bills
      const owing = await allPages('/debts?statusGroup=owing', 50);
      expect(owing.rows.map((d) => d.id)).toEqual(all.filter((d) => Number(d.remainingAmount) > 0).map((d) => d.id));
      if (all.length) {
        const some = all.slice(0, 2).map((d) => d.orderId);
        const byOrders = (await api('get', `/debts?limit=500&orderIds=${some.join(',')},missing-id`, A).expect(200)).body.data as any[];
        expect(byOrders.map((d) => d.orderId).sort()).toEqual([...some].sort());
      }
      expect((await api('get', '/debts?orderIds=', A).expect(200)).body.data).toEqual([]);
      const company = await allPages('/debts?customerType=COMPANY', 50);
      expect(company.rows.every((d) => d.customer?.profile?.type === 'COMPANY')).toBe(true);
      await api('get', '/debts?statusGroup=bad', A).expect(400);
    });

    it('purchase orders: pages and status counts', async () => {
      const all = (await api('get', '/purchase-orders?limit=500', A).expect(200)).body.data as any[];
      const { rows, first } = await allPages('/purchase-orders?counts=1', 2);
      expect(rows.map((p) => p.id)).toEqual(all.map((p) => p.id));
      const expected: Record<string, number> = { ALL: all.length };
      for (const p of all) expected[p.status] = (expected[p.status] || 0) + 1;
      expect(first.meta.counts).toEqual(expected);
    });

    it('"ย้อนเป็นร่าง": an issued PO with nothing received / paid goes back to DRAFT to edit; received or cancelled = refused (docs/po-revert-copy.md)', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E Revert Supplier', creditTerms: 30 })).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, items: [{ productId: state.p.id, quantity: 10, unitCost: 5 }] }).expect(201)).body;
      await api('post', `/purchase-orders/${po.id}/issue`, A).expect(201);
      // issued: lines locked
      await api('patch', `/purchase-orders/${po.id}`, A, { items: [{ productId: state.p.id, quantity: 12, unitCost: 5 }] }).expect(400);
      const back = (await api('post', `/purchase-orders/${po.id}/revert`, A, { reason: 'ร้านขอเปลี่ยนจำนวน' }).expect(201)).body;
      expect(back.status).toBe('DRAFT');
      expect(back.notes).toContain('ย้อนเป็นร่าง: ร้านขอเปลี่ยนจำนวน');
      const edited = (await api('patch', `/purchase-orders/${po.id}`, A, { items: [{ productId: state.p.id, quantity: 12, unitCost: 5 }] }).expect(200)).body;
      expect(Number(edited.totalAmount)).toBe(60);
      await api('post', `/purchase-orders/${po.id}/revert`, A).expect(201); // already a draft: nothing changes
      await api('post', `/purchase-orders/${po.id}/issue`, A).expect(201);
      // part received: refused (cancel / return only)
      const items = (await api('get', `/purchase-orders/${po.id}`, A)).body.items;
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: items[0].id, receivedQty: 4, unitCost: 5 }] }).expect(201);
      expect((await api('post', `/purchase-orders/${po.id}/revert`, A).expect(400)).body.message).toContain('รับสินค้าแล้ว');
      // cancelled: refused (copy it instead)
      const po2 = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: state.p.id, quantity: 1, unitCost: 5 }] }).expect(201)).body;
      await api('post', `/purchase-orders/${po2.id}/cancel`, A, { reason: 'ทดสอบ' }).expect(201);
      expect((await api('post', `/purchase-orders/${po2.id}/revert`, A).expect(400)).body.message).toContain('ยกเลิกแล้ว');
      // a seller without MANAGE_PURCHASES may not
      await api('post', `/purchase-orders/${po2.id}/revert`, C).expect(403);
    });

    it('cancel a received PO: its stock goes out, it leaves the payables; paid or sold since = refused (docs/po-cancel-received.md)', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E Cancel Received Supplier', creditTerms: 30 })).body;
      const prod = (await api('post', '/products', A, { name: 'E2E PO cancel item', basePrice: 20, priceLevel1: 20, costPrice: 5, unit: 'ชิ้น' }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'SET', amount: 3, reason: 'e2e po cancel' }).expect(201);
      const stockOf = async () => Number((await api('get', `/products/${prod.id}`, A).expect(200)).body.stock);
      const received = async (qty: number) => {
        const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: prod.id, quantity: qty, unitCost: 5 }] }).expect(201)).body;
        await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: qty, unitCost: 5 }] }).expect(201);
        return po;
      };
      const billOf = async (id: string) => {
        const bills = (await api('get', `/payables/bills?supplierId=${sup.id}`, A)).body;
        return (bills.data || bills).find((b: any) => b.poId === id);
      };

      const po = await received(5);
      expect(await stockOf()).toBe(8);
      expect(Number((await billOf(po.id)).remainingPayable)).toBe(25);
      await api('post', `/purchase-orders/${po.id}/cancel`, C, { reason: 'x' }).expect(403); // a seller may not
      const cancelled = (await api('post', `/purchase-orders/${po.id}/cancel`, A, { reason: 'รับผิดใบ' }).expect(201)).body;
      expect(cancelled.status).toBe('CANCELLED');
      expect(Number(cancelled.remainingPayable)).toBe(0);
      expect(cancelled.notes).toContain('ยกเลิก: รับผิดใบ');
      expect(await stockOf()).toBe(3);
      expect(await billOf(po.id)).toBeUndefined();
      const moves = (await api('get', `/inventory/movements/page?page=1&limit=50&productId=${prod.id}`, A).expect(200)).body;
      const out = (moves.data || moves.items || moves).find((m: any) => m.type === 'OUT_PO_CANCEL');
      expect(out).toMatchObject({ quantityChange: -5, referenceNo: po.poNumber }); // its own type, not a write-off
      await api('post', `/purchase-orders/${po.id}/cancel`, A).expect(201); // again: nothing changes
      expect(await stockOf()).toBe(3);

      // paid (even partly): roll the payment back first
      const paid = await received(4);
      await api('post', '/payables/settle-multiple', A, { clientVoucherId: randomUUID(), supplierId: sup.id, billsToSettle: [{ poId: paid.id, amountToPay: 10 }], paymentMethod: 'TRANSFER', moneyAccountId: state.bank.id }).expect(201);
      expect((await api('post', `/purchase-orders/${paid.id}/cancel`, A).expect(400)).body.message).toContain('ชำระเงิน');
      expect(await stockOf()).toBe(7);

      // sold since: less stock left than it brought in -> refused, nothing changes
      const sold = await received(6);
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'SET', amount: 2, reason: 'e2e sold' }).expect(201);
      expect((await api('post', `/purchase-orders/${sold.id}/cancel`, A).expect(400)).body.message).toContain('คืนสินค้าให้บริษัท');
      expect(await stockOf()).toBe(2);
      expect((await api('get', `/purchase-orders/${sold.id}`, A)).body.status).toBe('COMPLETED');
    });
  });
  describe('customer list: delta sync', () => {
    const sync = async (since?: string) =>
      (await api('get', `/customers/sync${since !== undefined ? `?since=${encodeURIComponent(since)}` : ''}`, A).expect(200)).body;
    const client = new Map<string, any>();
    let cursor = '';
    const pull = async () => {
      const b = await sync(cursor);
      if (b.full) client.clear();
      for (const c of b.customers) client.set(c.id, c);
      cursor = b.cursor;
      return b;
    };
    /** a delta row = the full-list row + its position in the full list */
    const strip = (rows: any[]) => rows.map(({ listIndex: _l, ...r }) => r);

    it('full list = GET /customers; deltas: new / edited customers, points, debts; deletion = full reload', async () => {
      const first = await pull();
      expect(first.full).toBe(true);
      expect(first.customers).toEqual((await api('get', '/customers', A).expect(200)).body);
      expect(await pull()).toMatchObject({ full: false, customers: [], deleted: [] });

      const created = (await api('post', '/customers', A, { name: 'SYNC ลูกค้า', phone: '0899990001' }).expect(201)).body;
      let d = await pull();
      expect(d.full).toBe(false);
      expect(d.customers.map((c: any) => c.id)).toEqual([created.id]);
      const list = (await api('get', '/customers', A).expect(200)).body as any[];
      expect(d.customers[0].listIndex).toBe(list.findIndex((c) => c.id === created.id));
      expect(strip(d.customers)).toEqual([list.find((c) => c.id === created.id)]);

      await api('patch', `/customers/${created.id}`, A, { name: 'SYNC ลูกค้า แก้ไข' }).expect(200);
      d = await pull();
      expect(d.customers.map((c: any) => c.name)).toEqual(['SYNC ลูกค้า แก้ไข']);

      // points (sale / redeem) and a debt's remaining amount (credit sale / receipt) change the row too
      const prisma = new PrismaClient();
      try {
        await prisma.customer.update({ where: { id: created.id }, data: { points: 42 } });
        const debt = await prisma.customerDebt.findFirst({ where: { remainingAmount: { gt: 0 } } });
        expect(debt).toBeTruthy();
        await prisma.customerDebt.update({ where: { id: debt!.id }, data: { remainingAmount: { decrement: 1 } } });
        d = await pull();
        expect(d.customers.map((c: any) => c.id).sort()).toEqual([created.id, debt!.customerId].sort());
        await prisma.customerDebt.update({ where: { id: debt!.id }, data: { remainingAmount: { increment: 1 }, status: debt!.status } });
        await pull();
        // a status-only debt update (overdue marking) is not a change of the list row
        await prisma.customerDebt.update({ where: { id: debt!.id }, data: { note: 'x' } });
        expect((await pull()).customers).toEqual([]);
      } finally {
        await prisma.$disconnect();
      }

      await api('delete', `/customers/${created.id}`, A).expect(200);
      d = await pull();
      expect(d.full).toBe(true);
      expect(d.customers.some((c: any) => c.id === created.id)).toBe(false);
      // client copy == a fresh full list; bad cursors give a full reload
      expect(strip([...client.values()])).toEqual((await api('get', '/customers', A).expect(200)).body);
      for (const bad of ['garbage', 'v1.1-2.0.AAAA', cursor.replace(/^v1\.\d+-\d+/, 'v1.1-1')]) expect((await sync(bad)).full).toBe(true);
    });
  });
  // ─── claims screens over every claim (task 6): the server endpoints == the old page logic over the list ───
  const screens = {
    /** every page of a paged endpoint (`data` rows) */
    pages: async (path: string, limit: number, token = A) => {
      const out: any[] = [];
      let first: any;
      for (let page = 1; page < 10000; page++) {
        const body = (await api('get', `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=${limit}`, token).expect(200)).body;
        first = first || body;
        const rows = Array.isArray(body.data) ? body.data : body.products.data;
        out.push(...rows);
        if (rows.length < limit) break;
      }
      return { rows: out, first };
    },
    /** what the pages had loaded: store products, suppliers, product-suppliers of the returnable claims */
    state: async (returnableMapped: any[] | null) => {
      const catalog = (await api('get', '/products/sync', A).expect(200)).body.products as any[];
      const storeProducts = catalog.map(legacyScreens.toStoreProduct);
      const suppliers = (await api('get', '/suppliers', A).expect(200)).body as any[];
      const productPoSupplier = new Map<string, any>();
      if (returnableMapped) {
        const ids = [...new Set(returnableMapped.filter((c) => !c.returnDocId && c.status !== 'SCRAPPED').map((c) => c.productId).filter(Boolean))];
        for (let i = 0; i < ids.length; i += 200) {
          const rows = (await api('get', `/purchase-orders/product-suppliers?ids=${ids.slice(i, i + 200).join(',')}`, A).expect(200)).body;
          for (const r of rows) productPoSupplier.set(r.productId, { supplierId: r.supplierId, supplierName: r.supplierName });
        }
      }
      return { storeProducts, suppliers, productPoSupplier, purchaseOrders: [] as any[] };
    },
    near: (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)),
    /** every screen: server == legacy logic over `claimRows` (GET /claims rows the page would have had) */
    compare: async (claimRows: any[]) => {
      const near = screens.near;
      const expectNear = (a: number, b: number, what: string) => { if (!near(Number(a), Number(b))) throw new Error(`${what}: ${a} != ${b}`); };
      const st0 = await screens.state(null);
      // a CLAIM_META bill number that is not text (12345) is text on the server; the old pages threw on it when searching
      const mapped = claimRows.map((c) => legacyScreens.mapServerClaim(c, st0.storeProducts))
        .map((c) => (typeof c.orderNumber === 'number' ? { ...c, orderNumber: String(c.orderNumber) } : c));

      // claims page: rows of every filter, cards over every claim
      const filters = [
        { resolutionFilter: 'ALL', startDate: '', endDate: '', search: '' },
        { resolutionFilter: 'REFUND_CASH', startDate: '', endDate: '', search: '' },
        { resolutionFilter: 'ALL', startDate: '', endDate: '', search: 'scr' },
        { resolutionFilter: 'ALL', startDate: '', endDate: '', search: '  CLM-SCR-0  ' },
        { resolutionFilter: 'SUPPLIER_RMA', startDate: '2026-01-01', endDate: '2026-12-31', search: 'สินค้า' },
        { resolutionFilter: 'ALL', startDate: '2020-01-01', endDate: '2020-01-05', search: '' },
      ];
      const byNo = new Map(claimRows.map((c) => [c.claimNumber, c]));
      for (const f of filters) {
        const qs = new URLSearchParams({ resolutionType: f.resolutionFilter, ...(f.startDate ? { startDate: f.startDate, endDate: f.endDate } : {}), ...(f.search ? { search: f.search } : {}) });
        const { rows, first } = await screens.pages(`/claims/list?${qs}`, 7);
        const expected = legacyScreens.claimsPageFilter(mapped, f).map((c) => c.id);
        expect(rows.map((r: any) => r.claimNumber)).toEqual(expected);
        expect(first.meta.total).toBe(expected.length);
        expect(rows).toEqual(expected.map((no) => byNo.get(no)));
        const sum = legacyScreens.getClaimStockSummary(mapped);
        for (const k of Object.keys(sum) as (keyof typeof sum)[]) expectNear(first.summary[k], sum[k], `summary ${k}`);
      }
      const oldest = (await api('get', '/claims/list?sort=oldest&limit=500', A).expect(200)).body.data;
      expect(oldest.map((r: any) => r.claimNumber)).toEqual([...mapped].reverse().slice(0, 500).map((c) => c.id));

      // dashboard claim refunds
      for (const from of [undefined, Date.parse('2026-01-01T00:00:00+07:00'), Date.now() - 86400000, Date.now() + 86400000]) {
        const body = (await api('get', `/claims/refund-summary${from === undefined ? '' : `?from=${from}`}`, A).expect(200)).body;
        const old = legacyScreens.dashboardClaimRefunds(mapped, from === undefined ? -Infinity : from);
        expect(body.count).toBe(old.count);
        expectNear(body.amount, old.amount, 'refund amount');
      }

      // claims of bills (eligibility check): every claim matching a bill by id / number
      const orders = (await api('get', '/orders?limit=100', A).expect(200)).body.data as any[];
      const ids = orders.map((o) => o.id);
      const got = (await api('get', `/claims/by-orders?orderIds=${ids.join(',')}`, A).expect(200)).body.data as any[];
      const gotMapped = got.map((c) => legacyScreens.mapServerClaim(c, st0.storeProducts));
      const matches = (c: any) => orders.some((o) => c.orderId === o.id || c.orderNumber === (o.orderNumber || o.id));
      expect(gotMapped.filter(matches).map((c) => c.id).sort()).toEqual(mapped.filter(matches).map((c) => c.id).sort());

      // supplier returns page: cards
      const returnable = mapped.filter((c) => !c.returnDocId && c.status !== 'SCRAPPED');
      const st = await screens.state(returnable);
      const pending = legacyScreens.getEligibleClaimsForReturn(st, mapped);
      const cards = legacyScreens.supplierReturnsCards(pending, st.suppliers);
      expect(pending.length).toBeGreaterThan(8);
      expect(cards.cards.length).toBeGreaterThan(1);
      const summary = (await api('get', '/claims/returnable/summary', A).expect(200)).body;
      expect(summary.total).toBe(cards.count);
      expectNear(summary.totalCostValue, cards.totalPendingClaimsCost, 'pending cost');
      const groupsBySupplier = new Map(summary.suppliers.map((g: any) => [g.supplierId, g]));
      const shown = st.suppliers.filter((s: any) => groupsBySupplier.has(s.id)).map((s: any) => s.id);
      expect(shown).toEqual(cards.cards.map((c) => c.supplierId));
      for (const card of cards.cards) {
        const g: any = groupsBySupplier.get(card.supplierId);
        expect(g.count).toBe(card.count);
        expectNear(g.totalCostValue, card.totalVal, `card ${card.supplierId}`);
        expect(g.top.map((t: any) => [t.id, t.productName])).toEqual(card.top.map((t) => [t.id, t.productName]));
        g.top.forEach((t: any, k: number) => expectNear(t.quantity, card.top[k].quantity, 'top qty'));
      }

      // create-return dialog for each supplier: its claims and the other claims, grouped by product
      const all = pending;
      for (const supp of st.suppliers.slice(0, 12)) {
        const pos: any[] = [];
        for (let page = 1; page < 100; page++) {
          const list = (await api('get', `/purchase-orders?supplierId=${supp.id}&limit=500&page=${page}`, A).expect(200)).body.data;
          pos.push(...list);
          if (list.length < 500) break;
        }
        const dst = { ...st, purchaseOrders: pos };
        const available = legacyScreens.getEligibleClaimsForReturn(dst, mapped, supp.id);
        const other = legacyScreens.getEligibleClaimsForReturn(dst, mapped).filter((c) => !available.some((ac) => ac.id === c.id));
        void all;
        for (const [scope, claims] of [['supplier', available], ['other', other]] as const) {
          const expectedGroups = legacyScreens.groupClaimsByProduct(claims as any[]);
          const { rows, first } = await screens.pages(`/claims/returnable/groups?supplierId=${supp.id}&scope=${scope}`, 3);
          expect(first.totals.groups).toBe(expectedGroups.length);
          expect(first.totals.claims).toBe((claims as any[]).length);
          const hund = (v: any) => { const n = Number(v); const q = Number.isFinite(n) ? n : 0; return Math.round(q * 100 + (q >= 0 ? 1e-7 : -1e-7)); };
          expectNear(first.totals.pieces, (claims as any[]).reduce((s, c) => s + hund(c.quantity || 1), 0) / 100, 'pieces');
          expect(rows.map((g: any) => g.groupKey)).toEqual(expectedGroups.map((g) => g.groupKey));
          rows.forEach((g: any, k: number) => {
            const e = expectedGroups[k];
            for (const f of ['productId', 'productName', 'sku', 'unitName', 'claimCount', 'claimIds', 'defectReasons', 'orderNumbers', 'supplierId']) expect([f, g[f]]).toEqual([f, e[f]]);
            expect(g.supplierName ?? null).toEqual(e.supplierName ?? null);
            expectNear(g.totalQuantity, e.totalQuantity, 'group qty');
            expectNear(g.costPrice, e.costPrice, 'group cost');
          });
          if (expectedGroups.length) {
            const term = String(expectedGroups[expectedGroups.length - 1].sku).toLowerCase();
            const hit = (await api('get', `/claims/returnable/groups?supplierId=${supp.id}&scope=${scope}&search=${encodeURIComponent(term.toUpperCase())}&limit=500`, A).expect(200)).body;
            const want = expectedGroups.filter((eg) => (claims as any[]).some((c) => `PID_${c.productId}` === eg.groupKey && [c.productName, c.sku, c.id, c.orderNumber].some((x) => String(x || '').toLowerCase().includes(term))));
            expect(hit.data.map((g: any) => g.groupKey)).toEqual(want.map((g) => g.groupKey));
          }
        }
      }

      // claim stock page (fresh page: no PO suppliers asked, no POs loaded)
      const items = legacyScreens.claimInventoryItems(st0, mapped);
      const cats = [...new Set(items.map((i) => i.category))];
      const views = [
        { statusFilter: 'IN_STOCK', selectedSupplierId: 'ALL', categoryFilter: 'ALL', search: '' },
        { statusFilter: 'ALL', selectedSupplierId: 'ALL', categoryFilter: 'ALL', search: '' },
        { statusFilter: 'RETURNED', selectedSupplierId: 'ALL', categoryFilter: 'ALL', search: '' },
        { statusFilter: 'ALL', selectedSupplierId: items[0]?.supplierId || 'ALL', categoryFilter: 'ALL', search: '' },
        { statusFilter: 'ALL', selectedSupplierId: 'ALL', categoryFilter: cats[cats.length - 1] || 'ALL', search: '' },
        { statusFilter: 'IN_STOCK', selectedSupplierId: 'ALL', categoryFilter: 'ALL', search: 'scr' },
      ];
      const sameDate = (a: any, b: any) => expect(new Date(a).getTime()).toBe(new Date(b).getTime());
      const sameItem = (g: any, e: any) => {
        for (const f of ['id', 'claimId', 'orderNumber', 'customerName', 'customerPhone', 'productId', 'productName', 'sku', 'category', 'supplierId', 'supplierName', 'defectReason', 'unitName', 'status']) expect([f, g[f]]).toEqual([f, e[f]]);
        for (const f of ['quantity', 'costPrice', 'unitPrice', 'totalCostValue', 'totalClaimValue']) expectNear(g[f], e[f], f);
        expect(!!g.returnDocId).toBe(!!e.returnDocId);
        sameDate(g.claimDate, e.claimDate);
      };
      for (const v of views) {
        const old = legacyScreens.claimInventoryView(items, st0.suppliers, v);
        const qs = new URLSearchParams({ status: v.statusFilter, supplierId: v.selectedSupplierId, category: v.categoryFilter, ...(v.search ? { search: v.search } : {}) });
        const { rows: products, first } = await screens.pages(`/claims/claim-stock?${qs}&recordsLimit=500`, 4);
        expect(first.categories).toEqual(old.categoryOptions);
        expect(first.filteredCount).toBe(old.filteredClaims.length);
        expect(first.stats.uniqueProducts).toBe(old.stats.uniqueProducts);
        expect(first.stats.suppliersCount).toBe(old.stats.suppliersCount);
        expectNear(first.stats.pieces, old.stats.pieces, 'pieces');
        expectNear(first.stats.costValue, old.stats.costValue, 'cost');
        expect(products.map((p: any) => `${p.productId}_${p.sku}_${p.supplierId}`)).toEqual(old.productSummaries.map((p) => `${p.productId}_${p.sku}_${p.supplierId}`));
        expect(first.products.total).toBe(old.productSummaries.length);
        products.forEach((p: any, k: number) => {
          const e = old.productSummaries[k];
          for (const f of ['productName', 'category', 'supplierName', 'unitName']) expect([f, p[f]]).toEqual([f, e[f]]);
          for (const f of ['costPrice', 'unitPrice', 'totalPieces', 'inStockPieces', 'totalCostValue', 'inStockCostValue', 'totalClaimValue']) expectNear(p[f], e[f], f);
          expect(p.claimCount).toBe(e.claims.length);
          sameDate(p.latestClaimDate, e.latestClaimDate);
        });
        expect(first.suppliers.map((s: any) => s.supplierId)).toEqual(old.supplierSummaries.map((s) => s.supplierId));
        first.suppliers.forEach((s: any, k: number) => {
          const e = old.supplierSummaries[k];
          expect([s.supplierName, s.supplierPhone ?? null, s.productCount]).toEqual([e.supplierName, e.supplierPhone ?? null, e.productCount]);
          for (const f of ['totalPieces', 'inStockPieces', 'totalCostValue', 'inStockCostValue', 'totalClaimValue']) expectNear(s[f], e[f], f);
          sameDate(s.latestClaimDate, e.latestClaimDate);
        });
        expect(first.records.total).toBe(old.filteredClaims.length);
        expect(first.records.data.map((r: any) => r.id)).toEqual(old.filteredClaims.slice(0, 500).map((r) => r.id));
        first.records.data.forEach((r: any, k: number) => sameItem(r, old.filteredClaims[k]));
        for (const p of old.productSummaries.slice(0, 3)) {
          const pq = new URLSearchParams({ productId: p.productId, sku: p.sku, rowSupplierId: p.supplierId });
          const list = (await api('get', `/claims/claim-stock/claims?${qs}&${pq}`, A).expect(200)).body;
          expect(list.map((r: any) => r.id)).toEqual(p.claims.map((c: any) => c.id));
          list.forEach((r: any, k: number) => sameItem(r, p.claims[k]));
        }
      }
      return { mapped, pending };
    },
    seed: async () => {
      const db = new PrismaClient();
      try {
        const admin = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
        const cat = await db.category.create({ data: { name: 'SCR หมวดเคลม' } });
        const sup = async (name: string, isActive = true) => db.supplier.create({ data: { name, isActive } });
        const s1 = await sup('SCR ผู้จำหน่าย หนึ่ง');
        const s2 = await sup('  scr ผู้จำหน่าย สอง ');
        const s3 = await sup('SCR ผู้จำหน่าย ปิด', false);
        const s4 = await sup('SCR ผู้จำหน่าย สี่');
        const prod = (k: string, data: any = {}) => db.product.create({ data: { name: `SCR สินค้า ${k}`, sku: `SCR-${k}`, basePrice: 120, costPrice: 70, priceLevel1: 110, ...data } });
        const pA = await prod('A', { categoryId: cat.id, unit: 'กล่อง' });
        const pB = await prod('B', { costPrice: 0 });
        const pC = await prod('C', { costPrice: 0, priceLevel1: null, basePrice: 0 });
        const pD = await prod('D', { name: 'SCR ชื่อซ้ำ' });
        const pE = await prod('E', { name: 'SCR ชื่อซ้ำ', priceLevel1: 0 });
        const pF = await prod('F', { unit: '' });
        await db.productSupplier.create({ data: { productId: pA.id, supplierId: s1.id, isPreferred: true, unitCost: 65 } });
        await db.productSupplier.create({ data: { productId: pA.id, supplierId: s4.id } });
        await db.productSupplier.create({ data: { productId: pB.id, supplierId: s3.id } }); // inactive supplier
        await db.productSupplier.create({ data: { productId: pC.id, supplierId: s4.id, unitCost: null } });
        // POs: newest PO of pB is from s2; pD on an s4 PO (pE shares its name)
        const po = async (supplierId: string, items: any[], ago: number) => db.purchaseOrder.create({ data: {
          poNumber: `SCR-PO-${supplierId.slice(0, 6)}-${ago}`, supplierId, status: 'COMPLETED', totalAmount: 100, createdAt: new Date(Date.now() - ago * 1000),
          items: { create: items.map((p) => ({ productId: p.id, quantity: 1, unitCost: 50, receivedQty: 1, total: 50 })) },
        } });
        await po(s4.id, [pB], 50);
        await po(s2.id, [pB, pF], 10);
        await po(s4.id, [pD], 20);
        await po(s3.id, [pF], 5); // newest PO of pF: inactive supplier -> by name: none -> next rule
        const cust = await db.customer.create({ data: { name: 'SCR ลูกค้า', phone: '0890000001' } });
        const ord = await db.order.create({ data: { orderNumber: 'SCR-ORD-1', userId: admin.id, customerId: cust.id, subtotal: 100, totalAmount: 100, status: 'COMPLETED' } });
        let t = Date.parse('2026-06-01T00:00:00Z');
        let n = 0;
        const claim = async (p: any, data: any, metas: any[], exch?: any) => {
          const no = `CLM-SCR-${String(++n).padStart(3, '0')}`;
          const c = await db.customerClaim.create({ data: { claimNumber: no, productId: p.id, claimType: 'WARRANTY', problemDescription: 'scr e2e', receivedDate: new Date((t -= 3600000)), ...data } });
          for (const [k, details] of metas.entries()) {
            await db.auditLog.create({ data: { action: 'CLAIM_META', entity: 'CustomerClaim', entityId: c.id, details, createdAt: new Date(t + k * 1000) } });
          }
          if (exch) await db.auditLog.create({ data: { action: 'EXCHANGE', entity: 'CustomerClaim', entityId: c.id, details: { result: exch }, createdAt: new Date(t - 1000) } });
          return c;
        };
        const m = (x: any) => ({ frontendStatus: 'PENDING_SUPPLIER', resolutionType: 'SUPPLIER_RMA', quantity: 1, unitPrice: 100, totalClaimValue: 100, ...x });
        await claim(pA, {}, [m({ supplierId: s1.id, supplierName: s1.name, costPrice: 60 })]);
        await claim(pA, {}, [m({ quantity: 2, baseQuantity: 24, conversionFactor: 12, unitName: 'โหล', replacementUnitName: 'ชิ้น', totalClaimValue: 2400 })]);
        await claim(pB, {}, [m({ costPrice: '45.5' })]); // entry supplier inactive -> newest PO s2
        await claim(pC, {}, [m({ unitPrice: undefined, totalClaimValue: undefined, costPrice: 0 })]); // entry s4, cost 0 everywhere
        await claim(pD, {}, [m({ supplierName: ' scr ผู้จำหน่าย สอง', supplierId: 'not-a-supplier' })]);
        await claim(pE, {}, [m({ costPrice: null, unitPrice: null })]); // PO name match for s4
        await claim(pF, {}, [m({ quantity: 1.5, baseQuantity: 1.5 })]); // newest PO supplier inactive -> first supplier
        await claim(pA, { orderId: ord.id, customerId: cust.id }, [m({ resolutionType: 'REFUND_CASH', frontendStatus: 'COMPLETED', refundAmount: 90, totalClaimValue: 0 })]);
        await claim(pB, {}, [m({ resolutionType: 'REFUND_TRANSFER', frontendStatus: 'COMPLETED', totalClaimValue: null, refundAmount: '77.25', claimDate: '2025-12-31T23:00:00.000Z' })]);
        await claim(pA, {}, [m({ returnDocId: 'SRN-SCR-1', frontendStatus: 'SENT_TO_SUPPLIER' })]);
        await claim(pA, {}, [m({ frontendStatus: 'SCRAPPED' })]);
        await claim(pC, { status: 'IN_PROGRESS' }, [{ orderNumber: 'SCR-ORD-1', supplierId: s4.id }]); // meta without status
        await claim(pD, { status: 'PENDING', claimType: 'REFUND' }, []); // no meta at all
        await claim(pE, {}, [m({ resolutionType: 'STORE_DISCOUNT', frontendStatus: 'PENDING_CHECKOUT', discountAmount: 30 })]);
        await claim(pF, {}, [m({ quantity: '3', unitPrice: '12.5', totalClaimValue: undefined, defectReason: 'จอแตก' })]);
        await claim(pA, { claimType: 'EXCHANGE' }, [m({ resolutionType: undefined, quantity: undefined, unitPrice: undefined, totalClaimValue: undefined })], { quantity: 4, unitPrice: 33, baseQuantity: 4 });
        await claim(pB, {}, [m({ frontendStatus: 'SUPPLIER_REPLACED' }), { note: 'later', supplierId: s2.id }]);
        await claim(pC, {}, [m({ frontendStatus: 'COMPLETED', resolutionType: 'REPLACE_ITEM', customerName: 'SCR คนเดินผ่าน', orderNumber: 'SCR-NO-BILL' })]);
        await claim(pD, { receivedDate: new Date('2020-01-03T10:00:00Z') }, [m({ costPrice: 12 })]);
        await claim(pE, {}, [m({ frontendStatus: 'REJECTED' })]);
      } finally {
        await db.$disconnect();
      }
    },
  };

  describe('claims screens under the cap: every server figure == the old page logic (task 6)', () => {
    beforeAll(async () => { await screens.seed(); });

    it('claims page, dashboard refunds, claims of bills, supplier returns cards + dialog, claim stock', async () => {
      const capped = (await api('get', '/claims?limit=500', A).expect(200)).body.data as any[];
      expect(capped.length).toBeLessThan(500);
      expect(capped.length).toBeGreaterThan(15);
      await screens.compare(capped);
    });

    it('claim numbers come from the database: unique and in sequence under concurrent creates', async () => {
      const p = (await api('get', '/products/sync', A).expect(200)).body.products.find((x: any) => x.sku === 'SCR-A');
      const made = await Promise.all(Array.from({ length: 6 }, () =>
        api('post', '/claims', A, { productId: p.id, quantity: 1, claimType: 'WARRANTY', resolutionType: 'SUPPLIER_RMA', problemDescription: 'scr seq' }).expect(201)));
      const nos = made.map((r) => r.body.claimNumber as string).sort();
      expect(new Set(nos).size).toBe(6);
      const seqs = nos.map((no) => Number(no.slice(-4)));
      expect(seqs.slice(1).map((s, k) => s - seqs[k])).toEqual([1, 1, 1, 1, 1]);
      expect(nos[0]).toMatch(/^CL\d{4}-\d{4}$/); // round 4: CL<YYMM>-<NNNN>
      // the new claims are in the facts at once (trigger), with the status the server gave them
      const list = (await api('get', '/claims/list?search=scr%20seq&limit=50', A).expect(200)).body;
      expect(list.meta.total).toBe(6);
    });

    it('rejects bad parameters with 400', async () => {
      await api('get', '/claims/list?limit=0', A).expect(400);
      await api('get', '/claims/list?resolutionType=NOPE', A).expect(400);
      await api('get', '/claims/list?sort=x', A).expect(400);
      await api('get', '/claims/refund-summary?from=abc', A).expect(400);
      await api('get', '/claims/returnable/groups', A).expect(400);
      await api('get', '/claims/returnable/groups?supplierId=x&scope=all', A).expect(400);
      await api('get', '/claims/claim-stock?status=x', A).expect(400);
      await api('get', '/claims/claim-stock/claims?productId=x', A).expect(400);
      await api('get', `/claims/by-orders?orderIds=${Array.from({ length: 501 }, (_, k) => `x${k}`).join(',')}`, A).expect(400);
    });
  });

  describe('claims: claimed bills and returnable claims over every claim (was the newest 500)', () => {
    const o: any[] = [];
    const claimNo: Record<string, string> = {};
    const allOrders = async () => {
      const out: any[] = [];
      for (let page = 1; page < 1000; page++) {
        const body = (await api('get', `/orders?page=${page}&limit=100`, A).expect(200)).body;
        out.push(...body.data);
        if (body.data.length < 100) break;
      }
      return out;
    };
    const claimedIds = async (ids: string[]) => {
      const out = new Set<string>();
      for (let i = 0; i < ids.length; i += 500) {
        for (const id of (await api('get', `/claims/claimed-orders?orderIds=${ids.slice(i, i + 500).join(',')}`, A).expect(200)).body) out.add(id);
      }
      return out;
    };
    /** new page logic: linked claims come with the order, the server adds bills claimed by number */
    const newHasClaims = (row: any, claimed: Set<string>) => (Array.isArray(row.claims) && row.claims.length > 0) || claimed.has(row.id);
    const compare = async (claimRows: any[]) => {
      const orders = await allOrders();
      const keys = legacyClaims.claimedKeys(claimRows);
      const claimed = await claimedIds(orders.map((x) => x.id));
      const expected = orders.filter((x) => legacyClaims.orderHasClaims(x, keys)).map((x) => x.id);
      expect(orders.filter((x) => newHasClaims(x, claimed)).map((x) => x.id)).toEqual(expected);
      const returnable = (await api('get', '/claims/returnable', A).expect(200)).body;
      const eligible = legacyClaims.eligibleClaimIds(claimRows);
      expect(returnable.data.map((c: any) => c.claimNumber)).toEqual(eligible);
      expect(returnable.meta.total).toBe(eligible.length);
      const byNo = new Map(claimRows.map((c) => [c.claimNumber, c]));
      expect(returnable.data).toEqual(eligible.map((no) => byNo.get(no)));
      return { orders, claimed, eligible };
    };

    beforeAll(async () => {
      const db = new PrismaClient();
      try {
        const admin = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
        const p = await db.product.create({ data: { name: 'CLM สินค้าเคลม', sku: 'CLM-E2E-P', basePrice: 100, costPrice: 40 } });
        for (let k = 1; k <= 10; k++) {
          o.push(await db.order.create({ data: { orderNumber: `CLM-E2E-ORD-${k}`, userId: admin.id, subtotal: 100, totalAmount: 100, status: 'COMPLETED', createdAt: new Date(Date.now() - k * 1000) } }));
        }
        let t = Date.now() - 3600000;
        const claim = async (key: string, data: any, metas: any[]) => {
          const no = `CLM-E2E-${key}`;
          claimNo[key] = no;
          const c = await db.customerClaim.create({ data: { claimNumber: no, productId: p.id, claimType: 'EXCHANGE', problemDescription: 'e2e', receivedDate: new Date((t -= 1000)), ...data } });
          for (const [k, details] of metas.entries()) {
            await db.auditLog.create({ data: { action: 'CLAIM_META', entity: 'CustomerClaim', entityId: c.id, details, createdAt: new Date(t + k) } });
          }
          return c;
        };
        const meta = (extra: any) => ({ frontendStatus: 'PENDING_SUPPLIER', status: 'PENDING_SUPPLIER', ...extra });
        await claim('c1', { orderId: o[0].id }, [meta({ orderNumber: o[0].orderNumber })]); // linked
        await claim('c2', {}, [meta({ orderNumber: o[1].orderNumber })]); // by bill number only
        await claim('c3', {}, [meta({ orderNumber: o[2].id })]); // "bill number" = the order id
        await claim('c4', {}, [meta({ orderNumber: o[3].orderNumber }), meta({ orderNumber: o[4].orderNumber })]); // later log wins: o[4]
        await claim('c5', {}, [meta({ orderNumber: o[5].orderNumber, returnDocId: 'SRN-E2E-1' })]); // on a return note
        await claim('c6', {}, [meta({ returnDocId: '', frontendStatus: 'SCRAPPED' })]);
        await claim('c7', { status: 'REJECTED' }, []); // no metadata, rejected
        await claim('c8', { status: 'PENDING' }, []); // no metadata: bill number "-"
        await claim('c9', {}, [{ status: 'SCRAPPED' }]); // status only
        await claim('c10', {}, [meta({ returnDocId: null })]);
        await claim('c11', {}, [meta({ returnDocId: 'SRN-E2E-2' }), { note: 'later log without returnDocId' }]);
        await claim('c12', {}, [meta({ frontendStatus: 'REJECTED' })]);
        await claim('c13', { orderId: o[6].id }, [meta({ orderNumber: o[7].orderNumber })]); // linked order wins over metadata
        await claim('c14', { status: 'IN_PROGRESS' }, [{ orderNumber: 12345 }]); // non-string bill number
      } finally {
        await db.$disconnect();
      }
    });

    it('under the cap: same claimed bills and returnable claims as the old page logic', async () => {
      const claimRows = (await api('get', '/claims?limit=500', A).expect(200)).body.data as any[];
      expect(claimRows.length).toBeLessThan(500);
      const { claimed, eligible } = await compare(claimRows);
      expect([1, 2, 4].map((k) => claimed.has(o[k].id))).toEqual([true, true, true]);
      expect([3, 5, 7, 8].map((k) => claimed.has(o[k].id))).toEqual([false, true, false, false]);
      for (const k of ['c2', 'c3', 'c8', 'c10', 'c14']) expect(eligible).toContain(claimNo[k]);
      for (const k of ['c5', 'c6', 'c7', 'c9', 'c11', 'c12']) expect(eligible).not.toContain(claimNo[k]);
      expect((await api('get', '/claims/claimed-orders', A).expect(200)).body).toEqual([]);
      expect((await api('get', `/claims/claimed-orders?orderIds=${o[1].id},nope,${o[1].id}`, A).expect(200)).body).toEqual([o[1].id]);
      await api('get', `/claims/claimed-orders?orderIds=${Array.from({ length: 501 }, (_, k) => `x${k}`).join(',')}`, A).expect(400);
    });

    it('above the cap: older claims are found (the old 500-claim list missed them)', async () => {
      const db = new PrismaClient();
      try {
        const p = await db.product.findFirstOrThrow({ where: { sku: 'CLM-E2E-P' } });
        const old = new Date('2020-01-01T00:00:00Z');
        await db.customerClaim.createMany({
          data: Array.from({ length: 600 }, (_, k) => ({ id: `clm-bulk-${k}`, claimNumber: `CLM-BULK-${k}`, productId: p.id, claimType: 'REFUND' as const, problemDescription: 'bulk', receivedDate: new Date(old.getTime() + k * 60000) })),
        });
        await db.auditLog.createMany({
          data: Array.from({ length: 600 }, (_, k) => ({
            action: 'CLAIM_META', entity: 'CustomerClaim', entityId: `clm-bulk-${k}`,
            details: k === 0 ? { orderNumber: o[8].orderNumber, frontendStatus: 'PENDING_SUPPLIER' } : { orderNumber: 'NONE', frontendStatus: k % 2 ? 'SCRAPPED' : 'PENDING_SUPPLIER', ...(k % 4 === 0 ? { returnDocId: 'SRN-B' } : {}) },
          })),
        });
      } finally {
        await db.$disconnect();
      }
      const capped = (await api('get', '/claims?limit=500', A).expect(200)).body.data as any[];
      const every = (await api('get', '/claims?limit=5000', A).expect(200)).body.data as any[];
      expect(every.length).toBeGreaterThan(600);
      // the old page (newest 500) did not see the oldest claim on bill o[8], nor the oldest returnable claim
      expect(legacyClaims.orderHasClaims({ id: o[8].id, orderNumber: o[8].orderNumber, claims: [] }, legacyClaims.claimedKeys(capped))).toBe(false);
      expect(legacyClaims.eligibleClaimIds(capped)).not.toContain('CLM-BULK-0');
      // the new queries see every claim: equal to the old rules over the complete list
      const { claimed, eligible } = await compare(every);
      expect(claimed.has(o[8].id)).toBe(true);
      expect(eligible).toContain('CLM-BULK-0');
      expect(eligible.filter((no) => no.startsWith('CLM-BULK-')).length).toBe(151);
    });
  });

  describe('claims screens above the cap: complete over every claim (task 6)', () => {
    it('the old pages (newest 500) missed claims; the server figures == the old logic over every claim', async () => {
      const db = new PrismaClient();
      try {
        const ps = await db.product.findMany({ where: { sku: { startsWith: 'SCR-' } }, orderBy: { sku: 'asc' } });
        const sups = await db.supplier.findMany({ where: { name: { contains: 'SCR' } }, orderBy: { name: 'asc' } });
        const old = Date.parse('2019-06-01T00:00:00Z');
        await db.customerClaim.createMany({
          data: Array.from({ length: 700 }, (_, k) => ({ id: `scr-bulk-${k}`, claimNumber: `CLM-SCRB-${String(k).padStart(4, '0')}`, productId: ps[k % ps.length].id,
            claimType: (k % 3 === 0 ? 'REFUND' : k % 3 === 1 ? 'EXCHANGE' : 'WARRANTY') as any, problemDescription: k % 7 ? 'bulk' : 'scr bulk', receivedDate: new Date(old + k * 60000) })),
        });
        await db.auditLog.createMany({
          data: Array.from({ length: 700 }, (_, k) => ({
            action: 'CLAIM_META', entity: 'CustomerClaim', entityId: `scr-bulk-${k}`, createdAt: new Date(old + k * 60000),
            details: {
              frontendStatus: ['PENDING_SUPPLIER', 'COMPLETED', 'SCRAPPED', 'SENT_TO_SUPPLIER'][k % 4], quantity: 1 + (k % 3), unitPrice: 10 + (k % 11),
              totalClaimValue: (1 + (k % 3)) * (10 + (k % 11)), resolutionType: ['SUPPLIER_RMA', 'REFUND_CASH', 'REPLACE_ITEM', 'REFUND_TRANSFER', 'STORE_DISCOUNT'][k % 5],
              ...(k % 5 === 0 ? { supplierId: sups[k % sups.length].id, supplierName: sups[k % sups.length].name } : {}),
              ...(k % 6 === 0 ? { costPrice: 5 + (k % 4) } : {}), ...(k % 9 === 0 ? { returnDocId: 'SRN-SCRB' } : {}),
              ...(k % 8 === 0 ? { conversionFactor: 6, baseQuantity: 6 * (1 + (k % 3)), replacementUnitName: 'ชิ้น' } : {}),
            },
          })),
        });
      } finally {
        await db.$disconnect();
      }
      const capped = (await api('get', '/claims?limit=500', A).expect(200)).body.data as any[];
      const every = (await api('get', '/claims?limit=5000', A).expect(200)).body.data as any[];
      expect(every.length).toBeGreaterThan(1300);
      const st = await screens.state(null);
      const sumOld = legacyScreens.getClaimStockSummary(capped.map((c) => legacyScreens.mapServerClaim(c, st.storeProducts)));
      const sumAll = legacyScreens.getClaimStockSummary(every.map((c) => legacyScreens.mapServerClaim(c, st.storeProducts)));
      expect(sumOld.totalClaims).toBe(500);
      expect(sumAll.totalClaims).toBe(every.length);
      const list = (await api('get', '/claims/list?limit=1', A).expect(200)).body;
      expect(list.summary.totalClaims).toBe(every.length);
      expect(list.meta.total).toBe(every.length);
      await screens.compare(every);
    });
  });

  describe('claim search over every bill (was the newest 500 bills)', () => {
    it('GET /orders?scope=claim finds a bill older than the newest 500 by bill number, phone, name, product, bundle part, customer', async () => {
      const db = new PrismaClient();
      const tag = `CLS${Date.now()}`;
      let oldId = '';
      let voidId = '';
      let customerId = '';
      try {
        const admin = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
        const product = await db.product.create({ data: { name: `สินค้าเก่า ${tag}`, sku: `${tag}-P`, basePrice: 50, costPrice: 20, unit: 'ชิ้น' } });
        const customer = await db.customer.create({ data: { name: `ลูกค้าเก่า ${tag}`, phone: `09${String(Date.now()).slice(-8)}` } });
        customerId = customer.id;
        const old = new Date('2018-03-01T03:00:00Z');
        const line = { productId: product.id, quantity: 1, unitPrice: 50, total: 50, bundleData: [{ productId: product.id, productName: `ชิ้นส่วน ${tag}`, sku: `${tag}-PART`, quantityPerBundle: 1, totalQuantity: 1, unitPrice: 50 }] };
        const o1 = await db.order.create({ data: { orderNumber: `${tag}-OLD`, userId: admin.id, customerId: customer.id, subtotal: 50, totalAmount: 50, createdAt: old, items: { create: [line] } } });
        const o2 = await db.order.create({ data: { orderNumber: `${tag}-VOID`, userId: admin.id, customerId: customer.id, status: 'VOIDED', subtotal: 50, totalAmount: 50, createdAt: old, items: { create: [{ ...line, bundleData: undefined }] } } });
        oldId = o1.id;
        voidId = o2.id;
        const newer = new Date();
        await db.order.createMany({
          data: Array.from({ length: 520 }, (_, k) => ({ orderNumber: `${tag}-N${k}`, userId: admin.id, subtotal: 1, totalAmount: 1, createdAt: new Date(newer.getTime() - k * 1000) })),
        });
      } finally {
        await db.$disconnect();
      }
      // the old claim screen read only these
      const capped = (await api('get', '/orders?limit=500', A).expect(200)).body.data as any[];
      expect(capped.some((o) => o.id === oldId)).toBe(false);
      const ids = async (q: string, token = A) => ((await api('get', `/orders?scope=claim&statusGroup=completed&limit=500&${q}`, token).expect(200)).body.data as any[]).map((o) => o.id);
      const phone = (await api('get', `/orders/${oldId}`, A).expect(200)).body.customer.phone;
      for (const q of [`${tag}-OLD`, phone, `ลูกค้าเก่า ${tag}`, `สินค้าเก่า ${tag}`, `${tag}-P`, `ชิ้นส่วน ${tag}`, `${tag}-PART`]) {
        const found = await ids('search=' + encodeURIComponent(q));
        expect(found).toContain(oldId);
        expect(found).not.toContain(voidId); // voided bills are never claimable
      }
      expect(await ids(`customerId=${customerId}`)).toEqual([oldId]);
      // bundle snapshot only in claim scope; the orders page search is unchanged
      expect(((await api('get', `/orders?search=${encodeURIComponent(`ชิ้นส่วน ${tag}`)}`, A).expect(200)).body.data as any[]).length).toBe(0);
      // the walk-in name matches bills without a customer (as the claim screen's rule does)
      const walkIn = await ids('search=' + encodeURIComponent('ลูกค้าทั่วไป'));
      expect(walkIn.length).toBe(500);
      // a cashier (POS_SELL) can search too
      expect(await ids('search=' + encodeURIComponent(`${tag}-OLD`), C)).toEqual([oldId]);
    });
  });

  describe('backups: ADMIN and MANAGER (owner 2026-11-15)', () => {
    it('a manager lists / creates backups; download and the off-site folder stay ADMIN; a cashier gets 403', async () => {
      const tag = String(Date.now()).slice(-6);
      await api('post', '/auth/register', A, {
        username: `bkmgr${tag}`, password: `Mgr#Bk${tag}`, fullName: `ผู้จัดการ ${tag}`, role: 'MANAGER',
        pinCode: String(5000 + (Number(tag) % 4000)), permissions: ['MANAGE_SETTINGS'],
      }).expect(201);
      let login = await api('post', '/auth/login', undefined, { username: `bkmgr${tag}`, password: `Mgr#Bk${tag}` }).expect(201);
      if (login.body.user.mustChangePassword) {
        await api('post', '/auth/change-password', login.body.access_token, { currentPassword: `Mgr#Bk${tag}`, newPassword: `Mgr#Bk2${tag}`, newPin: String(1000 + (Number(tag) % 4000)) }).expect(201);
        login = await api('post', '/auth/login', undefined, { username: `bkmgr${tag}`, password: `Mgr#Bk2${tag}` }).expect(201);
      }
      const M = login.body.access_token;
      const made = (await api('post', '/server-control/backup', M).expect(201)).body;
      expect(made.fileName).toMatch(/^backup-/);
      const list = (await api('get', '/server-control/backups', M).expect(200)).body.map((f: any) => f.fileName);
      expect(list).toContain(made.fileName);
      await api('get', '/server-control/backup-status', M).expect(200);
      await api('get', `/server-control/backups/${encodeURIComponent(made.fileName)}/download`, M).expect(403);
      await api('put', '/server-control/backup-settings', M, { offsiteDir: '' }).expect(403);
      await api('post', '/server-control/backup', C).expect(403);
      await api('get', '/server-control/backups', C).expect(403);
      await api('delete', '/products', M).expect(403);
    });
  });

  describe('delete all products: backup first, like the full reset (owner 2026-11-15)', () => {
    it('no backup -> 400 and nothing deleted; only ADMIN; with a backup the delete runs after it', async () => {
      const svc = app.get(ServerControlService);
      const products = app.get(ProductsService);
      const db = new PrismaClient();
      try {
        const before = await db.product.count();
        expect(before).toBeGreaterThan(0);
        await api('delete', '/products', C).expect(403);

        // backup fails -> nothing is deleted
        const failing = jest.spyOn(svc, 'createBackup').mockRejectedValueOnce(new Error('disk full'));
        const removeSpy = jest.spyOn(products, 'removeAll');
        const r = await api('delete', '/products', A).expect(400);
        expect(String(r.body.message)).toContain('สำรองข้อมูลก่อนลบไม่สำเร็จ');
        expect(failing).toHaveBeenCalledTimes(1);
        expect(removeSpy).not.toHaveBeenCalled();
        expect(await db.product.count()).toBe(before);
        failing.mockRestore();
        removeSpy.mockRestore();

        // a real backup is written first, then the delete runs (stubbed: this database has sales,
        // whose products cannot be deleted) and the answer names the backup file
        const backup = jest.spyOn(svc, 'createBackup');
        const remove = jest.spyOn(products, 'removeAll').mockResolvedValueOnce({ deleted: 0 });
        const ok = await api('delete', '/products', A).expect(200);
        expect(backup).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(backup.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
        expect(ok.body.backupFile).toMatch(/^backup-/);
        const files = (await api('get', '/server-control/backups', A).expect(200)).body.map((f: any) => f.fileName);
        expect(files).toContain(ok.body.backupFile);
        backup.mockRestore();
        remove.mockRestore();
      } finally {
        await db.$disconnect();
      }
    });
  });

  describe('online shop (LINE LIFF): tunnel isolation, catalogue, orders, links, POS payment', () => {
    const shop: Record<string, any> = {};
    const pub = (method: 'get' | 'post', path: string, token?: string, body?: any, headers: Record<string, string> = {}) => {
      const r = (http as any)[method]('/api/public/shop' + path);
      if (token) r.set('Authorization', 'Bearer ' + token);
      for (const [k, v] of Object.entries(headers)) r.set(k, v);
      return body ? r.send(body) : r;
    };
    const lineCalls: { path: string; auth?: string; body: string }[] = [];
    let lineServer: httpModule.Server;

    beforeAll(async () => {
      // mock of api.line.me: ID-token verify ("good-token" -> U123...) and message push
      lineServer = httpModule.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          lineCalls.push({ path: req.url || '', auth: req.headers.authorization, body });
          res.setHeader('content-type', 'application/json');
          if (req.url === '/oauth2/v2.1/verify') {
            const q = new URLSearchParams(body);
            if (q.get('id_token') === 'good-token' && q.get('client_id') === '1650000000') {
              res.end(JSON.stringify({ iss: 'https://access.line.me', sub: 'U1234567890abcdef', aud: '1650000000', exp: 9999999999, name: 'คุณสมชาย LINE' }));
            } else {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'invalid_request', error_description: 'Invalid IdToken.' }));
            }
          } else if (req.url === '/v2/bot/message/push') {
            res.end('{}');
          } else if (req.url === '/v2/bot/info') {
            res.end(JSON.stringify({ displayName: 'ร้านทดสอบ OA' }));
          } else {
            res.statusCode = 404;
            res.end('{}');
          }
        });
      });
      await new Promise<void>((r) => lineServer.listen(0, '127.0.0.1', () => r()));
      process.env.LINE_API_BASE = `http://127.0.0.1:${(lineServer.address() as any).port}`;

      shop.cat = (await api('post', '/categories', A, { name: 'ร้านออนไลน์ หมวดปูน' }).expect(201)).body.id;
      const mk = async (body: any) => (await api('post', '/products', A, { costPrice: 40, unit: 'ถุง', categoryId: shop.cat, ...body }).expect(201)).body;
      const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      shop.p1 = await mk({
        name: 'ปูนซีเมนต์ออนไลน์', basePrice: 100, priceLevel1: 100, priceLevel2: 90, priceLevel3: 85,
        packagingUnits: [{ name: 'แพค', qtyPerPrev: 6, priceLevel1: 570, priceLevel3: 480 }, { name: 'ลัง', qtyPerPrev: 4, priceLevel2: 2000 }],
        images: [{ dataUrl: `data:image/png;base64,${PNG1}`, thumbDataUrl: `data:image/png;base64,${PNG1}`, name: 'c.png', isCover: true }],
      });
      shop.p2 = await mk({ name: 'ทรายออนไลน์ (หมด)', basePrice: 50, priceLevel1: 50 });
      shop.p3 = await mk({ name: 'สินค้าออนไลน์ปิดขาย', basePrice: 10, priceLevel1: 10 });
      await api('patch', `/products/${shop.p3.id}`, A, { isActive: false }).expect(200);
      await api('post', '/inventory/adjust', A, { productId: shop.p1.id, type: 'SET', amount: 50, reason: 'e2e online' }).expect(201);
      const full = (await api('get', `/products/${shop.p1.id}`, A).expect(200)).body;
      shop.pack = full.packagingUnits.find((u: any) => u.name === 'แพค').id;
      shop.case = full.packagingUnits.find((u: any) => u.name === 'ลัง').id;
    });
    afterAll(async () => {
      delete process.env.LINE_API_BASE;
      await new Promise((r) => lineServer?.close(r));
    });

    it('tunnel isolation: requests that came through Cloudflare / the gateway reach only /api/public/shop/*', async () => {
      const tunnel: Record<string, string>[] = [{ 'cf-ray': '8f00aa-SIN' }, { 'cf-connecting-ip': '203.0.113.9' }, { 'x-purim-public': '1' }, { 'cdn-loop': 'cloudflare' }, { 'cf-visitor': '{"scheme":"https"}' }];
      for (const h of tunnel) {
        for (const path of ['/products', '/auth/me', '/settings', '/orders', '/online-shop/orders', '/events/stream', '/product-images/x', '/auth/default-pin']) {
          const r = (http as any).get('/api' + path).set('Authorization', 'Bearer ' + A);
          for (const [k, v] of Object.entries(h)) r.set(k, v);
          await r.expect(404);
        }
        await (http as any).post('/api/auth/login').set(h).send({ username: 'admin', password: 'Admin@test99' }).expect(404);
        await (http as any).get('/api/public/shopx').set(h).expect(404);
        await (http as any).get('/api/public/shop/..%2F..%2Fproducts').set(h).expect(404);
        await pub('get', '/config', undefined, undefined, h).expect(200);
      }
      // the shop's own host name (SHOP_PUBLIC_HOST) is public too, whatever the headers
      process.env.SHOP_PUBLIC_HOST = 'shop.example.com';
      try {
        await (http as any).get('/api/products').set('Host', 'shop.example.com').set('Authorization', 'Bearer ' + A).expect(404);
        await (http as any).get('/api/products').set('X-Forwarded-Host', 'SHOP.example.com:443').set('Authorization', 'Bearer ' + A).expect(404);
        await pub('get', '/config', undefined, undefined, { Host: 'shop.example.com' }).expect(200);
      } finally {
        delete process.env.SHOP_PUBLIC_HOST;
      }
      // the LAN back office is unchanged
      await api('get', '/products?limit=1', A).expect(200);
    });

    it('closed until an admin turns it on; LINE settings are ADMIN only and the token is never returned', async () => {
      expect((await pub('get', '/config').expect(200)).body).toMatchObject({ open: false, liffId: null, devLogin: true });
      await pub('get', '/products').expect(403);
      await api('get', '/online-shop/config', C).expect(403);
      await api('put', '/online-shop/config', C, { enabled: true }).expect(403);
      await api('put', '/online-shop/config', A, { liffId: 'bad id' }).expect(400);
      await api('put', '/online-shop/config', A, { publicBaseUrl: 'http://shop.example.com' }).expect(400);
      const saved = (await api('put', '/online-shop/config', A, { enabled: true, messagingToken: 'tok-' + 'x'.repeat(40) + 'WXYZ', publicBaseUrl: 'https://shop.example.com/', levelNames: { 3: 'ส่งพิเศษช่าง' } }).expect(200)).body;
      expect(saved).toMatchObject({ enabled: true, hasMessagingToken: true, messagingTokenHint: '••••WXYZ', publicBaseUrl: 'https://shop.example.com' });
      expect(JSON.stringify(saved)).not.toContain('xxxxxxxx');
      expect(JSON.stringify((await api('get', '/online-shop/config', A).expect(200)).body)).not.toContain('xxxxxxxx');
      expect((await api('post', '/online-shop/config/test-line', A).expect(201)).body).toEqual({ ok: true, name: 'ร้านทดสอบ OA' });
      const cfg = (await pub('get', '/config').expect(200)).body;
      expect(cfg).toMatchObject({ open: true, devLogin: true, allowPickup: true, allowDelivery: true });
      expect(cfg.levelNames[3]).toBe('ส่งพิเศษช่าง');
      expect(JSON.stringify(cfg)).not.toMatch(/tok-|messaging/i);
    });

    it('test profile only from the LAN while LINE login is not configured', async () => {
      await pub('post', '/session', undefined, { dev: { id: 'guest1', name: 'ลูกค้าทดสอบ' } }, { 'cf-ray': 'x' }).expect(403);
      await pub('post', '/session', undefined, {}).expect(400);
      const s = (await pub('post', '/session', undefined, { dev: { id: 'guest1', name: 'ลูกค้าทดสอบ' } }).expect(201)).body;
      expect(s.token).toBeTruthy();
      expect(s.member).toBeNull();
      expect(s.profile).toMatchObject({ name: 'ลูกค้าทดสอบ', test: true });
      shop.guest = s.token;
      await pub('get', '/me', s.token, undefined, { 'cf-ray': 'x' }).expect(401); // a test profile is LAN only
      await pub('get', '/me', 'garbage.token').expect(401);
      await pub('get', '/me', s.token.slice(0, -2) + 'xx').expect(401);
    });

    it('catalogue: retail prices for guests, units, in-stock flag only; no cost / stock / inactive / service products', async () => {
      const r = (await pub('get', '/products?q=ออนไลน์').expect(200)).body;
      const names = r.items.map((i: any) => i.name);
      expect(names).toEqual(expect.arrayContaining(['ปูนซีเมนต์ออนไลน์', 'ทรายออนไลน์ (หมด)']));
      expect(names).not.toContain('สินค้าออนไลน์ปิดขาย');
      const cement = r.items.find((i: any) => i.name === 'ปูนซีเมนต์ออนไลน์');
      expect(Object.keys(cement).sort()).toEqual(['categoryId', 'id', 'imageUrl', 'inStock', 'name', 'units']);
      expect(cement.units).toEqual([
        { id: null, name: 'ถุง', price: 100, inStock: true },
        { id: shop.pack, name: 'แพค', price: 570, inStock: true },
        { id: shop.case, name: 'ลัง', price: 2400, inStock: true }, // 24 per case, 50 in stock
      ]);
      expect(cement.inStock).toBe(true);
      const json = JSON.stringify(r);
      for (const banned of ['cost', 'stock"', 'supplier', 'sku', 'barcode']) expect(json).not.toContain(banned);
      expect(json).not.toMatch(/"50(\.0+)?"/); // the stock quantity as a decimal string (a uuid may start with 50)
      expect(r.items.find((i: any) => i.name === 'ทรายออนไลน์ (หมด)').inStock).toBe(false);
      // photo through the public prefix (thumbnail)
      expect(cement.imageUrl).toMatch(/^\/api\/public\/shop\/images\/[0-9a-f-]{36}$/);
      const img = await (http as any).get(cement.imageUrl).set('cf-ray', 'x').expect(200);
      expect(img.headers['content-type']).toBe('image/png');
      // category tiles and category filter
      const cats = (await pub('get', '/categories').expect(200)).body;
      expect(cats.find((c: any) => c.id === shop.cat)).toMatchObject({ name: 'ร้านออนไลน์ หมวดปูน', count: 2, imageUrl: cement.imageUrl });
      const inCat = (await pub('get', `/products?categoryId=${shop.cat}`).expect(200)).body;
      expect(inCat.items.map((i: any) => i.name).sort()).toEqual(['ทรายออนไลน์ (หมด)', 'ปูนซีเมนต์ออนไลน์']);
      // paging
      const p1 = (await pub('get', `/products?categoryId=${shop.cat}&limit=1`).expect(200)).body;
      expect(p1).toMatchObject({ total: 2, hasMore: true, page: 1 });
    });

    it('orders: server prices (client prices ignored), stock / unit / size checks, pickup = 0, guest delivery = shop will tell', async () => {
      await pub('post', '/orders', undefined, { items: [] }).expect(401);
      const base = { contactName: 'คุณแขก', contactPhone: '081-111-2222', fulfillment: 'PICKUP' };
      await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p2.id, unitId: null, quantity: 1 }] }).expect(400); // out of stock
      await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p3.id, unitId: null, quantity: 1 }] }).expect(400); // inactive
      await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p1.id, unitId: 'nope', quantity: 1 }] }).expect(400);
      await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p1.id, unitId: null, quantity: 1.5 }] }).expect(400);
      await pub('post', '/orders', shop.guest, { ...base, items: Array.from({ length: 61 }, () => ({ productId: shop.p1.id, unitId: null, quantity: 1 })) }).expect(400);
      await pub('post', '/orders', shop.guest, { ...base, contactPhone: '12', items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(400);
      await pub('post', '/orders', shop.guest, { ...base, fulfillment: 'DELIVERY', address: '', items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(400);
      const o = (await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p1.id, unitId: null, quantity: 2, unitPrice: 1 }, { productId: shop.p1.id, unitId: shop.pack, quantity: 1, price: 1 }] }).expect(201)).body;
      expect(o).toMatchObject({ status: 'NEW', fulfillment: 'PICKUP', subtotal: 770, deliveryFee: 0, feePending: false, totalAmount: 770 });
      expect(o.orderNo).toMatch(/^WB\d{4}-\d{4}$/); // round 4: WB<YYMM>-<NNNN>
      expect(o.items.map((i: any) => [i.name, i.unitName, i.quantity, i.unitPrice])).toEqual([['ปูนซีเมนต์ออนไลน์', 'ถุง', 2, 100], ['ปูนซีเมนต์ออนไลน์', 'แพค', 1, 570]]);
      shop.pickup = o;
      const d = (await pub('post', '/orders', shop.guest, { ...base, fulfillment: 'DELIVERY', address: '99 หมู่ 1 ต.ทดสอบ', items: [{ productId: shop.p1.id, unitId: shop.case, quantity: 1 }] }).expect(201)).body;
      expect(d).toMatchObject({ deliveryFee: null, feePending: true, subtotal: 2400, totalAmount: 2400 });
      shop.guestDelivery = d;
      // contact remembered for next time
      expect((await pub('get', '/me', shop.guest).expect(200)).body.contact).toEqual({ name: 'คุณแขก', phone: '0811112222', address: '99 หมู่ 1 ต.ทดสอบ' });
      // only the owner sees an order
      const other = (await pub('post', '/session', undefined, { dev: { id: 'other' } }).expect(201)).body.token;
      await pub('get', `/orders/${o.id}`, other).expect(404);
      expect((await pub('get', '/orders', other).expect(200)).body).toEqual([]);
      expect((await pub('get', '/orders', shop.guest).expect(200)).body).toHaveLength(2);
      // the realtime badge count
      expect((await api('get', '/online-shop/counts', C).expect(200)).body).toMatchObject({ new: 2 });
    });

    it('link request -> staff approval (managers / discount rights only) -> member prices and the member delivery fee', async () => {
      const member = (await api('post', '/customers', A, { name: 'ช่างสมศักดิ์ ออนไลน์', phone: '089-555-0001', priceLevel: 3, deliveryFee: 'abc' }).expect(400));
      expect(String(member.body.message)).toContain('ค่าส่ง');
      shop.member = (await api('post', '/customers', A, { name: 'ช่างสมศักดิ์ ออนไลน์', phone: '089-555-0001', priceLevel: 3, deliveryFee: 80 }).expect(201)).body;
      expect(shop.member.deliveryFee).toBe(80);
      expect((await api('patch', `/customers/${shop.member.id}`, A, { deliveryFee: 10001 }).expect(400)).body.message).toContain('ค่าส่ง');
      // map link for deliveries (docs/member-address-map-link.md): a web link is kept (pasted text dropped), other text refused, '' clears
      expect((await api('patch', `/customers/${shop.member.id}`, A, { mapUrl: 'ซอย 5 ข้างวัด' }).expect(400)).body.message).toContain('ลิงก์แผนที่');
      expect((await api('patch', `/customers/${shop.member.id}`, A, { mapUrl: 'javascript:alert(1)' }).expect(400)).body.message).toContain('ลิงก์แผนที่');
      const mapped = (await api('patch', `/customers/${shop.member.id}`, A, { address: '12 ถนนช่าง', mapUrl: 'บ้านช่าง https://maps.app.goo.gl/Sk8mWq' }).expect(200)).body;
      expect(mapped).toMatchObject({ address: '12 ถนนช่าง', mapUrl: 'https://maps.app.goo.gl/Sk8mWq', deliveryFee: 80 });
      expect((await api('get', `/customers/${shop.member.id}`, A).expect(200)).body.profile).toMatchObject({ mapUrl: 'https://maps.app.goo.gl/Sk8mWq' });
      expect((await api('patch', `/customers/${shop.member.id}`, A, { mapUrl: '' }).expect(200)).body.mapUrl).toBeNull();
      await api('post', '/customers', A, { name: 'แผนที่ผิด', phone: '089-555-0002', mapUrl: 'ไม่ใช่ลิงก์' }).expect(400);
      const s = (await pub('post', '/session', undefined, { dev: { id: 'member1', name: 'สมศักดิ์' } }).expect(201)).body;
      shop.memberToken = s.token;
      await pub('post', '/link', s.token, { phone: '12' }).expect(400);
      const me = (await pub('post', '/link', s.token, { phone: '0895550001' }).expect(201)).body;
      expect(me.linkRequest).toMatchObject({ status: 'PENDING', phone: '0895550001' });
      expect(me.member).toBeNull(); // never linked by phone alone
      const reqs = (await api('get', '/online-shop/link-requests', C).expect(200)).body;
      const r = reqs.find((x: any) => x.lineUserId === 'dev-member1');
      // the member's level (and its shop name) is shown to the staff approving
      expect(r.matches).toEqual([{ id: shop.member.id, name: 'ช่างสมศักดิ์ ออนไลน์', phone: '089-555-0001', priceLevel: 3, levelName: 'ส่งพิเศษช่าง' }]);
      // a seller without discount rights may see the request but not approve it (approval grants member prices)
      await api('post', '/auth/register', A, { username: 'seller1', password: 'Sell@test99', fullName: 'พนักงานขายล้วน', role: 'CASHIER', permissions: ['POS_SELL'] }).expect(201);
      const S = (await api('post', '/auth/login', undefined, { username: 'seller1', password: 'Sell@test99' }).expect(201)).body.access_token;
      expect((await api('get', '/online-shop/link-requests', S).expect(200)).body.length).toBeGreaterThan(0);
      await api('post', `/online-shop/link-requests/${r.id}/decide`, S, { approve: true, customerId: shop.member.id }).expect(403);
      await api('get', '/online-shop/config', S).expect(403);
      await api('post', `/online-shop/link-requests/${r.id}/decide`, A, { approve: true }).expect(400);
      await api('post', `/online-shop/link-requests/${r.id}/decide`, A, { approve: true, customerId: shop.member.id }).expect(201);
      await api('post', `/online-shop/link-requests/${r.id}/decide`, A, { approve: true, customerId: shop.member.id }).expect(400);
      const me2 = (await pub('get', '/me', s.token).expect(200)).body;
      expect(me2.member).toEqual({ name: 'ช่างสมศักดิ์ ออนไลน์', level: 3, levelName: 'ส่งพิเศษช่าง', deliveryFee: 80 });
      expect((await api('get', `/online-shop/customers/${shop.member.id}/line`, C).expect(200)).body.map((v: any) => v.lineUserId)).toEqual(['dev-member1']);
      // level 3 prices: base 85, pack own 480, case = 85 x 24
      const cement = (await pub('get', '/products?q=ปูนซีเมนต์ออนไลน์', s.token).expect(200)).body.items[0];
      expect(cement.units.map((u: any) => u.price)).toEqual([85, 480, 2040]);
      // guests still see retail
      expect((await pub('get', '/products?q=ปูนซีเมนต์ออนไลน์', shop.guest).expect(200)).body.items[0].units[0].price).toBe(100);
      const o = (await pub('post', '/orders', s.token, { contactName: 'สมศักดิ์', contactPhone: '0895550001', fulfillment: 'DELIVERY', address: 'ไซต์งาน ซอย 5', items: [{ productId: shop.p1.id, unitId: null, quantity: 4 }] }).expect(201)).body;
      expect(o).toMatchObject({ subtotal: 340, deliveryFee: 80, totalAmount: 420, feePending: false });
      shop.memberOrder = o;
      // a rejected request can be made again; a linked account cannot ask again
      await pub('post', '/link', s.token, { phone: '0895550001' }).expect(400);
    });

    it('ordered before the LINE account was linked: NEW orders take the member price at the link, accepted ones on "คิดราคาสมาชิกใหม่" (docs/online-order-member-level.md)', async () => {
      const member = (await api('post', '/customers', A, { name: 'ช่างผูกทีหลัง', phone: '089-555-0888', priceLevel: 3 }).expect(201)).body;
      const s = (await pub('post', '/session', undefined, { dev: { id: 'latelink', name: 'ผูกทีหลัง' } }).expect(201)).body.token;
      const base = { contactName: 'ผูกทีหลัง', contactPhone: '0895550888', fulfillment: 'PICKUP' };
      // not linked yet: retail (ราคา 1 = 100)
      const a = (await pub('post', '/orders', s, { ...base, items: [{ productId: shop.p1.id, unitId: null, quantity: 2 }] }).expect(201)).body;
      const b = (await pub('post', '/orders', s, { ...base, items: [{ productId: shop.p1.id, unitId: null, quantity: 3 }] }).expect(201)).body;
      expect([a.subtotal, b.subtotal]).toEqual([200, 300]);
      await api('post', `/online-shop/orders/${b.id}/accept`, A, {}).expect(201);
      await api('post', `/online-shop/orders/${b.id}/release`, A).expect(201);
      // linked at the counter (QR)
      const qr = (await api('post', `/online-shop/customers/${member.id}/line-qr`, A).expect(201)).body;
      await pub('post', '/join', s, { t: qr.token }).expect(201);
      // the order the shop had not accepted: member + member price (ราคา 3 = 85)
      const da = (await api('get', `/online-shop/orders/${a.id}`, A).expect(200)).body;
      expect(da).toMatchObject({ priceLevel: 3, subtotal: 170, totalAmount: 170, customer: { id: member.id, priceLevel: 3 } });
      expect(da.items.map((i: any) => i.unitPrice)).toEqual([85]);
      // the accepted one keeps its agreed prices, gets the member; the POS sees the two levels
      const db = (await api('get', `/online-shop/orders/${b.id}`, A).expect(200)).body;
      expect(db).toMatchObject({ priceLevel: 1, subtotal: 300, customer: { id: member.id, priceLevel: 3 } });
      const S = (await api('post', '/auth/login', undefined, { username: 'seller1', password: 'Sell@test99' }).expect(201)).body.access_token;
      const p1 = (await api('post', `/online-shop/orders/${b.id}/pos`, S, { terminalId: 'T-LATE' }).expect(201)).body;
      expect(p1).toMatchObject({ priceLevel: 1, memberLevel: 3, customer: { id: member.id, name: 'ช่างผูกทีหลัง' } });
      expect(p1.customer.profile).toBeUndefined();
      // "คิดราคาสมาชิกใหม่": any POS seller (no picking claim needed), every line at the member's level
      const re = (await api('post', `/online-shop/orders/${b.id}/member-price`, S).expect(201)).body;
      expect(re).toMatchObject({ priceLevel: 3, subtotal: 255, totalAmount: 255, status: 'ACCEPTED' });
      const p2 = (await api('post', `/online-shop/orders/${b.id}/pos`, S, { terminalId: 'T-LATE' }).expect(201)).body;
      expect(p2).toMatchObject({ priceLevel: 3, memberLevel: 3 });
      expect(p2.lines.map((l: any) => l.unitPrice)).toEqual([85]);
      // no member = nothing to re-price
      const g = (await pub('post', '/orders', shop.guest, { ...base, items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(201)).body;
      expect((await api('post', `/online-shop/orders/${g.id}/member-price`, S).expect(400)).body.message).toContain('ผูกสมาชิก');
      await api('post', `/online-shop/orders/${g.id}/reject`, A, { reason: 'ทดสอบ' }).expect(201);
      await api('post', `/online-shop/orders/${a.id}/reject`, A, { reason: 'ทดสอบ' }).expect(201);
      await api('post', `/online-shop/orders/${b.id}/reject`, A, { reason: 'ทดสอบ' }).expect(201);
    });

    it('"ผูก LINE" QR at the counter: links at once without a phone or approval, also while the shop is closed (docs/line-link-qr.md)', async () => {
      const member = (await api('post', '/customers', A, { name: 'ลูกค้าผูกด้วยคิวอาร์', phone: '089-555-0777', priceLevel: 2 }).expect(201)).body;
      // the right to approve link requests (the account gets member prices): a seller without discount rights may not
      const S = (await api('post', '/auth/login', undefined, { username: 'seller1', password: 'Sell@test99' }).expect(201)).body.access_token;
      expect((await api('post', `/online-shop/customers/${member.id}/line-qr`, S).expect(403)).body.message).toContain('ผู้จัดการ');
      await api('post', '/online-shop/customers/00000000-0000-0000-0000-000000000000/line-qr', A).expect(404);
      // (no phone request here: /link has a small per-address budget the later tests use)
      const s1 = (await pub('post', '/session', undefined, { dev: { id: 'qrjoin1', name: 'คิวอาร์หนึ่ง' } }).expect(201)).body.token;
      const qr = (await api('post', `/online-shop/customers/${member.id}/line-qr`, A).expect(201)).body;
      expect(qr).toMatchObject({ customerName: 'ลูกค้าผูกด้วยคิวอาร์', url: null, lineReady: false, linked: [] });
      expect(qr.path).toBe(`/shop/join?t=${encodeURIComponent(qr.token)}`);

      // the shop stops taking orders: the join page can still sign in and link
      await api('put', '/online-shop/config', A, { enabled: false }).expect(200);
      try {
        expect((await pub('get', '/config').expect(200)).body).toMatchObject({ open: false, joinOpen: true });
        await pub('get', `/join?t=${encodeURIComponent(qr.token)}`).expect(401);
        await pub('post', '/join', undefined, { t: qr.token }).expect(401);
        for (const bad of ['', 'x.y', `${qr.token.slice(0, -2)}xx`, s1]) {
          expect((await pub('get', `/join?t=${encodeURIComponent(bad)}`, s1).expect(400)).body.message).toContain('QR');
        }
        expect((await pub('get', `/join?t=${encodeURIComponent(qr.token)}`, s1).expect(200)).body).toMatchObject({ memberName: 'ลูกค้าผูกด้วยคิวอาร์', state: 'ready', currentMember: null });
        const me = (await pub('post', '/join', s1, { t: qr.token }).expect(201)).body;
        expect(me.member).toMatchObject({ name: 'ลูกค้าผูกด้วยคิวอาร์', level: 2 });
        expect((await api('get', `/online-shop/customers/${member.id}/line`, A).expect(200)).body.map((v: any) => v.lineUserId)).toEqual(['dev-qrjoin1']);
        // scanning again with the same account: nothing changes
        expect((await pub('get', `/join?t=${encodeURIComponent(qr.token)}`, s1).expect(200)).body.state).toBe('already');
        await pub('post', '/join', s1, { t: qr.token }).expect(201);
        // one QR links one account: a second account needs a new QR
        const s2 = (await pub('post', '/session', undefined, { dev: { id: 'qrjoin2' } }).expect(201)).body.token;
        expect((await pub('get', `/join?t=${encodeURIComponent(qr.token)}`, s2).expect(200)).body.state).toBe('used');
        expect((await pub('post', '/join', s2, { t: qr.token }).expect(400)).body.message).toContain('ใช้ผูกบัญชี LINE อื่นไปแล้ว');
        const qr2 = (await api('post', `/online-shop/customers/${member.id}/line-qr`, A).expect(201)).body;
        expect(qr2.linked.map((v: any) => v.lineUserId)).toEqual(['dev-qrjoin1']);
        await pub('post', '/join', s2, { t: qr2.token }).expect(201);
        expect((await api('get', `/online-shop/customers/${member.id}/line`, A).expect(200)).body.map((v: any) => v.lineUserId).sort()).toEqual(['dev-qrjoin1', 'dev-qrjoin2']);
        // an account linked to another member is told before it moves
        expect((await pub('get', `/join?t=${encodeURIComponent(qr2.token)}`, shop.memberToken).expect(200)).body.state).toBe('used');
        const qr3 = (await api('post', `/online-shop/customers/${member.id}/line-qr`, A).expect(201)).body;
        expect((await pub('get', `/join?t=${encodeURIComponent(qr3.token)}`, shop.memberToken).expect(200)).body).toMatchObject({ state: 'move', currentMember: 'ช่างสมศักดิ์ ออนไลน์' });
        // ordering stays closed
        await pub('get', '/products', s2).expect(403);
      } finally {
        await api('put', '/online-shop/config', A, { enabled: true }).expect(200);
      }
    });

    it('"สมัครสมาชิก" QR: a new phone becomes a level-1 member linked at once; a known phone goes to staff approval (owner 2026-12-23)', async () => {
      const S = (await api('post', '/auth/login', undefined, { username: 'seller1', password: 'Sell@test99' }).expect(201)).body.access_token;
      // any seller may open it (it grants no member price)
      const qr = (await api('post', '/online-shop/line-signup-qr', S).expect(201)).body;
      expect(qr).toMatchObject({ url: null, lineReady: false });
      expect(qr.path).toBe(`/shop/signup?t=${encodeURIComponent(qr.token)}`);
      expect((await api('get', `/online-shop/line-signup-qr/${qr.nonce}`, S).expect(200)).body).toEqual({ state: 'waiting' });
      await api('get', '/online-shop/line-signup-qr/x', S).expect(400);
      await api('put', '/online-shop/config', A, { enabled: false }).expect(200);
      try {
        const s1 = (await pub('post', '/session', undefined, { dev: { id: 'signup1', name: 'สมัครเองหนึ่ง' } }).expect(201)).body.token;
        await pub('get', `/signup?t=${encodeURIComponent(qr.token)}`).expect(401);
        // a "ผูก LINE" token is not a sign-up token
        const joinQr = (await api('post', `/online-shop/customers/${shop.member.id}/line-qr`, A).expect(201)).body;
        expect((await pub('get', `/signup?t=${encodeURIComponent(joinQr.token)}`, s1).expect(400)).body.message).toContain('QR');
        expect((await pub('get', `/signup?t=${encodeURIComponent(qr.token)}`, s1).expect(200)).body).toMatchObject({ state: 'ready', memberName: null });
        expect((await pub('post', '/signup', s1, { t: qr.token, name: 'ก', phone: '0812345678' }).expect(400)).body.message).toContain('ชื่อ');
        expect((await pub('post', '/signup', s1, { t: qr.token, name: 'สมัครเอง ใหม่', phone: '12' }).expect(400)).body.message).toContain('เบอร์');
        const r = (await pub('post', '/signup', s1, { t: qr.token, name: 'สมัครเอง ใหม่', phone: '081-777-1212' }).expect(201)).body;
        expect(r).toMatchObject({ state: 'member', name: 'สมัครเอง ใหม่' });
        expect(r.me.member).toMatchObject({ name: 'สมัครเอง ใหม่', level: 1 });
        const st = (await api('get', `/online-shop/line-signup-qr/${qr.nonce}`, S).expect(200)).body;
        expect(st).toMatchObject({ state: 'member', displayName: 'สมัครเองหนึ่ง', customer: { name: 'สมัครเอง ใหม่', phone: '0817771212', priceLevel: 1 } });
        expect((await api('get', `/online-shop/customers/${st.customer.id}/line`, A).expect(200)).body.map((v: any) => v.lineUserId)).toEqual(['dev-signup1']);
        // the same account again: already a member; another account: the QR is used
        expect((await pub('get', `/signup?t=${encodeURIComponent(qr.token)}`, s1).expect(200)).body).toMatchObject({ state: 'member', memberName: 'สมัครเอง ใหม่' });
        const s2 = (await pub('post', '/session', undefined, { dev: { id: 'signup2', name: 'สมัครเองสอง' } }).expect(201)).body.token;
        expect((await pub('get', `/signup?t=${encodeURIComponent(qr.token)}`, s2).expect(200)).body.state).toBe('used');
        expect((await pub('post', '/signup', s2, { t: qr.token, name: 'อีกคน', phone: '0817771313' }).expect(400)).body.message).toContain('ใช้สมัครไปแล้ว');
        // a phone already on a member (typed another way): no member made, no link, a request for staff
        const qr2 = (await api('post', '/online-shop/line-signup-qr', S).expect(201)).body;
        const before = (await api('get', '/customers?search=0817771212', A).expect(200)).body;
        const r2 = (await pub('post', '/signup', s2, { t: qr2.token, name: 'อ้างเบอร์คนอื่น', phone: '+66817771212' }).expect(201)).body;
        expect(r2.state).toBe('pending');
        expect(r2.me.member).toBeNull();
        expect((await api('get', '/customers?search=0817771212', A).expect(200)).body).toEqual(before);
        expect((await api('get', `/online-shop/line-signup-qr/${qr2.nonce}`, S).expect(200)).body).toMatchObject({ state: 'pending', name: 'อ้างเบอร์คนอื่น', phone: '0817771212' });
        const reqs = (await api('get', '/online-shop/link-requests?status=PENDING', A).expect(200)).body;
        const list = Array.isArray(reqs) ? reqs : reqs.items;
        expect(list.find((x: any) => x.lineUserId === 'dev-signup2')).toMatchObject({ phone: '0817771212', status: 'PENDING' });
        // ordering stays closed
        await pub('get', '/products', s1).expect(403);
      } finally {
        await api('put', '/online-shop/config', A, { enabled: true }).expect(200);
      }
    });

    it('member price follows the member level at once, same session; answers never cached; level shown (owner 2026-11-18)', async () => {
      const tok = shop.memberToken;
      const cementQ = '/products?q=ปูนซีเมนต์ออนไลน์';
      // shop answers depend on the session: never stored by a browser / proxy / Cloudflare
      for (const path of [cementQ, '/me', '/categories', '/config']) {
        const res = await pub('get', path, tok).expect(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.headers.vary).toContain('Authorization');
      }
      const q = await pub('post', '/quote', tok, { items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(201);
      expect(q.headers['cache-control']).toContain('no-store');
      expect(q.body).toMatchObject({ level: 3, subtotal: 85 });
      // photos stay cacheable for everyone
      const cement = (await pub('get', cementQ, tok).expect(200)).body.items[0];
      const img = await (http as any).get(cement.imageUrl).expect(200);
      expect(img.headers['cache-control']).toContain('public');
      expect(String(img.headers.vary || '')).not.toContain('Authorization');
      // levelPrice (members only): which units carry the member's own price; guests get no such field
      expect(cement.units.map((u: any) => [u.price, u.levelPrice])).toEqual([[85, true], [480, true], [2040, true]]);
      const sand = (await pub('get', '/products?q=ทรายออนไลน์', tok).expect(200)).body.items[0];
      expect(sand.units).toEqual([{ id: null, name: 'ถุง', price: 50, inStock: false, levelPrice: false }]); // no ราคา 3 -> retail
      expect((await pub('get', cementQ, shop.guest).expect(200)).body.items[0].units.every((u: any) => !('levelPrice' in u))).toBe(true);
      // staff change the level on the customers page: the SAME session sees it on the next request
      await api('patch', `/customers/${shop.member.id}`, A, { name: 'ช่างสมศักดิ์ ออนไลน์', priceLevel: 2 }).expect(200);
      expect((await pub('get', '/me', tok).expect(200)).body.member).toMatchObject({ level: 2, levelName: 'ราคาส่ง' });
      const lv2 = (await pub('get', cementQ, tok).expect(200)).body;
      expect(lv2.level).toBe(2);
      expect(lv2.items[0].units.map((u: any) => u.price)).toEqual([90, 540, 2000]);
      expect((await pub('post', '/quote', tok, { items: [{ productId: shop.p1.id, unitId: shop.case, quantity: 1 }] }).expect(201)).body).toMatchObject({ level: 2, subtotal: 2000 });
      // a string level from an old client is read the same way
      await api('patch', `/customers/${shop.member.id}`, A, { name: 'ช่างสมศักดิ์ ออนไลน์', priceLevel: '2' }).expect(200);
      expect((await pub('get', cementQ, tok).expect(200)).body.level).toBe(2);
      await api('patch', `/customers/${shop.member.id}`, A, { name: 'ช่างสมศักดิ์ ออนไลน์', priceLevel: 3 }).expect(200);
      expect((await pub('get', cementQ, tok).expect(200)).body.items[0].units[0].price).toBe(85);
      // customers page note: products without a price at each member level (any staff, counts only)
      const cov = (await api('get', '/online-shop/level-coverage', C).expect(200)).body;
      expect(cov.levelNames).toMatchObject({ 1: 'ราคาปลีก', 2: 'ราคาส่ง', 3: 'ส่งพิเศษช่าง' });
      expect(cov.total).toBeGreaterThan(0);
      await api('patch', `/products/${shop.p2.id}`, A, { priceLevel2: 45 }).expect(200);
      const cov2 = (await api('get', '/online-shop/level-coverage', C).expect(200)).body;
      expect(cov2.missing[2]).toBe(cov.missing[2] - 1);
      expect(cov2.missing[3]).toBe(cov.missing[3]);
      await api('patch', `/products/${shop.p2.id}`, A, { priceLevel2: null }).expect(200);
      await (http as any).get('/api/online-shop/level-coverage').expect(401);
    });

    it('staff: guest delivery needs a fee before accepting; edits re-price on the server; LINE messages are pushed', async () => {
      const id = shop.guestDelivery.id;
      await api('post', `/online-shop/orders/${id}/accept`, C, {}).expect(400); // fee unknown
      await api('post', `/online-shop/orders/${id}/accept`, C, { deliveryFee: -5 }).expect(400);
      // staff changes the quantity, sets a price and the fee, picks the member (customer level kept unless asked)
      const upd = (await api('patch', `/online-shop/orders/${id}`, C, { items: [{ productId: shop.p1.id, unitId: shop.case, quantity: 2, unitPrice: 2300 }, { productId: shop.p1.id, unitId: null, quantity: 1 }], deliveryFee: 120 }).expect(200)).body;
      expect(upd).toMatchObject({ subtotal: 4700, deliveryFee: 120, totalAmount: 4820, status: 'NEW' });
      const before = lineCalls.length;
      const acc = (await api('post', `/online-shop/orders/${id}/accept`, C, {}).expect(201)).body;
      expect(acc.status).toBe('ACCEPTED');
      // accept -> wait for payment (owner 2027-01-02, docs/online-orders-accept-then-pay.md): no จัดของ / ส่งของ steps
      expect(acc.nextStatuses).toEqual(['DONE', 'CANCELLED']);
      await api('post', `/online-shop/orders/${id}/accept`, C, {}).expect(400);
      // dev profiles are never pushed to LINE
      await new Promise((r) => setTimeout(r, 300));
      expect(lineCalls.slice(before).filter((c) => c.path === '/v2/bot/message/push')).toHaveLength(0);
      expect((await api('get', `/online-shop/orders/${id}`, C).expect(200)).body.lineNotice).toContain('โปรไฟล์ทดสอบ');
      // the customer sees the total and a PromptPay QR (default bank with a PromptPay ID) with the amount locked
      await api('post', '/bank-accounts', A, { bankName: 'กสิกรไทย', accountName: 'ร้าน Online E2E', accountNumber: '777-0-00001-1', promptpayType: 'MOBILE', promptpayId: '0812345678', isDefault: true }).expect(201);
      const mine = (await pub('get', `/orders/${id}`, shop.guest).expect(200)).body;
      expect(mine).toMatchObject({ status: 'ACCEPTED', totalAmount: 4820, deliveryFee: 120 });
      expect(mine.payment).toMatchObject({ amount: 4820, accountName: 'ร้าน Online E2E', maskedId: expect.stringContaining('5678') });
      expect(mine.payment.payload).toContain('54074820.00');
      // pickup order rejected with a reason -> customer sees it
      await api('post', `/online-shop/orders/${shop.pickup.id}/reject`, C, { reason: '' }).expect(400);
      await api('post', `/online-shop/orders/${shop.pickup.id}/reject`, C, { reason: 'ของหมดชั่วคราว' }).expect(201);
      expect((await pub('get', `/orders/${shop.pickup.id}`, shop.guest).expect(200)).body).toMatchObject({ status: 'CANCELLED', rejectReason: 'ของหมดชั่วคราว' });
      await api('patch', `/online-shop/orders/${shop.pickup.id}`, C, { deliveryFee: 10 }).expect(400);
    });

    it('accepted order -> POS bill with a ค่าส่ง service line (no stock) -> paid once; void reopens it', async () => {
      const id = shop.memberOrder.id;
      await api('post', `/online-shop/orders/${id}/pos`, C, {}).expect(400); // not accepted yet
      await api('post', `/online-shop/orders/${id}/accept`, C, {}).expect(201);
      const pos = (await api('post', `/online-shop/orders/${id}/pos`, C, {}).expect(201)).body;
      expect(pos.customer).toMatchObject({ id: shop.member.id });
      expect(pos.lines.map((l: any) => [l.name, l.quantity, l.unitPrice])).toEqual([['ปูนซีเมนต์ออนไลน์', 4, 85], ['ค่าส่ง', 1, 80]]);
      const fee = pos.lines[1];
      const db = new PrismaClient();
      try {
        const svc = await db.product.findUnique({ where: { id: fee.productId } });
        expect(svc).toMatchObject({ sku: 'SYS-DELIVERY-FEE', isService: true });
        // not in the shop catalogue, not in stock filters
        expect((await pub('get', '/products?q=ค่าส่ง', shop.guest).expect(200)).body.items).toEqual([]);
        const outIds = (await api('get', '/products/page?stock=out&limit=500', A).expect(200)).body.data.map((p: any) => p.id);
        expect(outIds).not.toContain(fee.productId);
        let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
        if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-online' }).expect(201)).body.shift;
        const stockBefore = Number((await api('get', `/products/${shop.p1.id}/stock`, A)).body.computedStock);
        const sale = {
          clientOrderId: randomUUID(), shiftId: open!.id, customerId: shop.member.id, onlineOrderId: id,
          items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })),
          payments: [{ method: 'CASH', amount: 420 }],
        };
        const bill = (await api('post', '/orders/checkout', C, sale).expect(201)).body;
        expect(Number(bill.totalAmount)).toBe(420);
        expect(Number((await api('get', `/products/${shop.p1.id}/stock`, A)).body.computedStock)).toBe(stockBefore - 4);
        expect(await db.stockBatch.count({ where: { productId: fee.productId } })).toBe(0);
        expect(await db.auditLog.count({ where: { entityId: fee.productId, action: { startsWith: 'STOCK' } } })).toBe(0);
        const paid = (await api('get', `/online-shop/orders/${id}`, C).expect(200)).body;
        // the POS payment closes a delivery order too (owner 2027-01-02, docs/online-orders-accept-then-pay.md)
        expect(paid).toMatchObject({ status: 'DONE', posOrder: { id: bill.id, totalAmount: 420 } });
        expect((await pub('get', `/orders/${id}`, shop.memberToken).expect(200)).body).toMatchObject({ paid: true, payment: null });
        await api('post', '/orders/checkout', C, { ...sale, clientOrderId: randomUUID() }).expect(409); // paid once
        await api('patch', `/online-shop/orders/${id}`, C, { deliveryFee: 10 }).expect(400); // paid: no edits
        // voiding the POS bill: stock back for the cement only, the online order is payable again
        await api('post', `/orders/${bill.id}/void`, A, { reason: 'e2e online void' }).expect(201);
        expect(await db.stockBatch.count({ where: { productId: fee.productId } })).toBe(0);
        expect((await api('get', `/online-shop/orders/${id}`, C).expect(200)).body).toMatchObject({ posOrder: null, status: 'ACCEPTED' });
        // the old steps are gone: กำลังส่ง / จัดของ are refused; paying again closes it
        await api('post', `/online-shop/orders/${id}/status`, C, { status: 'DELIVERING' }).expect(400);
        await api('post', `/online-shop/orders/${id}/status`, C, { status: 'PREPARING' }).expect(400);
        await api('post', '/orders/checkout', C, { ...sale, clientOrderId: randomUUID() }).expect(201);
        expect((await api('get', `/online-shop/orders/${id}`, C).expect(200)).body.status).toBe('DONE');
        await api('post', `/online-shop/orders/${id}/status`, C, { status: 'NEW' }).expect(400);
        await api('post', `/online-shop/orders/${id}/status`, C, { status: 'DONE' }).expect(400);
        // the guest's accepted order is unpaid: closing it needs a confirmation
        await api('post', `/online-shop/orders/${shop.guestDelivery.id}/status`, C, { status: 'DONE' }).expect(409);
      } finally {
        await db.$disconnect();
      }
    });

    it('colour / pattern options: set on the product, picked in the LINE shop, kept through staff edits, the picking slip and the POS bill (docs/product-variant-options.md)', async () => {
      const cat = (await api('post', '/categories', A, { name: 'ร้านออนไลน์ หมวดของเล่นสี' }).expect(201)).body.id;
      // options cleaned on save: trimmed, no repeats / blanks
      const toy = (await api('post', '/products', A, { name: 'ลูกบอลหลายสี', basePrice: 20, priceLevel1: 20, costPrice: 8, unit: 'ลูก', categoryId: cat, variantOptions: [' แดง ', 'น้ำเงิน', 'แดง', '', 'เขียว'] }).expect(201)).body;
      expect(toy.variantOptions).toEqual(['แดง', 'น้ำเงิน', 'เขียว']);
      await api('post', '/inventory/adjust', A, { productId: toy.id, type: 'SET', amount: 30, reason: 'e2e variants' }).expect(201);
      // the POS catalogue row and the full product carry the options
      const row = (await api('get', '/products?limit=500', A).expect(200)).body;
      expect((Array.isArray(row) ? row : row.data).find((p: any) => p.id === toy.id).variantOptions).toEqual(['แดง', 'น้ำเงิน', 'เขียว']);
      // the shop lists them; products without options have none
      const listed = (await pub('get', `/products?categoryId=${cat}`).expect(200)).body.items;
      expect(listed[0].variantOptions).toEqual(['แดง', 'น้ำเงิน', 'เขียว']);
      expect((await pub('get', `/products?categoryId=${shop.cat}`).expect(200)).body.items.every((p: any) => p.variantOptions === undefined)).toBe(true);

      // LINE order: unknown option dropped, each line's picks fitted to that line (3: แดง 2 + น้ำเงิน 1), then lines of the
      // same unit merged (เขียว 1 from the second line kept)
      const tok = (await pub('post', '/session', undefined, { dev: { id: 'variant1', name: 'ลูกค้าสี' } }).expect(201)).body.token;
      const o = (await pub('post', '/orders', tok, {
        contactName: 'คุณสี', contactPhone: '081-222-3333', fulfillment: 'PICKUP',
        items: [
          { productId: toy.id, unitId: null, quantity: 3, variantPicks: [{ name: 'แดง', qty: 2 }, { name: 'ม่วง', qty: 1 }, { name: 'น้ำเงิน', qty: 5 }] },
          { productId: toy.id, unitId: null, quantity: 2, variantPicks: [{ name: 'เขียว', qty: 1 }] },
        ],
      }).expect(201)).body;
      expect(o.items).toHaveLength(1);
      expect(o.items[0]).toMatchObject({ quantity: 5, variantPicks: [{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }, { name: 'เขียว', qty: 1 }] });
      // no pick = mixed: nothing stored
      const mixed = (await pub('post', '/orders', tok, { contactName: 'คุณสี', contactPhone: '081-222-3333', fulfillment: 'PICKUP', items: [{ productId: toy.id, unitId: null, quantity: 1 }] }).expect(201)).body;
      expect(mixed.items[0].variantPicks).toBeUndefined();

      // staff edit keeps the picks it is sent (quantity lowered: picks cut to fit)
      const upd = (await api('patch', `/online-shop/orders/${o.id}`, C, { items: [{ productId: toy.id, unitId: null, quantity: 3, variantPicks: o.items[0].variantPicks }] }).expect(200)).body;
      expect(upd.subtotal).toBe(60);
      const staff = (await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body;
      expect(staff.items[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
      await api('post', `/online-shop/orders/${o.id}/accept`, C, {}).expect(201);
      // picking slip and delivery note print them
      const slip = (await api('post', `/online-shop/orders/${o.id}/picking-slip`, C, {}).expect(201)).body;
      expect(slip.items[0].note).toBe('สี/ลาย: แดง 2 · น้ำเงิน 1');
      expect((await api('get', `/online-shop/orders/${o.id}/delivery-note`, C).expect(200)).body.lines[0].note).toBe('สี/ลาย: แดง 2 · น้ำเงิน 1');
      // to the POS with the picks, and the bill keeps them (checked again against the product)
      const pos = (await api('post', `/online-shop/orders/${o.id}/pos`, C, {}).expect(201)).body;
      expect(pos.lines[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
      const db = new PrismaClient();
      try {
        let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
        if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-variants' }).expect(201)).body.shift;
        const bill = (await api('post', '/orders/checkout', C, {
          clientOrderId: randomUUID(), shiftId: open!.id, onlineOrderId: o.id,
          items: [{ productId: toy.id, quantity: 3, unitPrice: 20, variantPicks: [...pos.lines[0].variantPicks, { name: 'ม่วง', qty: 1 }, { name: 'เขียว', qty: 9 }] }],
          payments: [{ method: 'CASH', amount: 60 }],
        }).expect(201)).body;
        const items = await db.orderItem.findMany({ where: { orderId: bill.id } });
        expect(items[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
        // a POS sale without picks stores nothing (mixed); a product without options never stores picks
        const plain = (await api('post', '/orders/checkout', C, {
          clientOrderId: randomUUID(), shiftId: open!.id,
          items: [{ productId: toy.id, quantity: 1, unitPrice: 20 }, { productId: shop.p1.id, quantity: 1, unitPrice: 100, variantPicks: [{ name: 'แดง', qty: 1 }] }],
          payments: [{ method: 'CASH', amount: 120 }],
        }).expect(201)).body;
        expect((await db.orderItem.findMany({ where: { orderId: plain.id } })).map((i) => i.variantPicks)).toEqual([null, null]);
        // the bill answer (history / reprint) carries them
        const read = (await api('get', `/orders/${bill.id}`, C).expect(200)).body;
        expect(read.items[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
        // quotations take no picks (no column): a line sent with picks still saves
        await api('post', '/quotations', A, { contactName: 'ลูกค้าใบเสนอราคา', fulfillment: 'PICKUP', items: [{ productId: toy.id, unitId: null, quantity: 2, variantPicks: [{ name: 'แดง', qty: 1 }] }] }).expect(201);
      } finally {
        await db.$disconnect();
      }
    });

    it('customer note on a LINE order line: cleaned, merged, kept through staff edits, on the slip, delivery note and POS bill note (docs/online-shop-line-note.md)', async () => {
      const tok = (await pub('post', '/session', undefined, { dev: { id: 'linenote1', name: 'ลูกค้าโน้ต' } }).expect(201)).body.token;
      const long = 'ย'.repeat(150);
      const o = (await pub('post', '/orders', tok, {
        contactName: 'คุณโน้ต', contactPhone: '081-444-5555', fulfillment: 'PICKUP',
        items: [
          { productId: shop.p1.id, unitId: null, quantity: 1, note: '  ขอสี\nเข้ม  ' },
          { productId: shop.p1.id, unitId: null, quantity: 1, note: 'ขอสี เข้ม' },
          { productId: shop.p1.id, unitId: null, quantity: 1, note: 'ห่อแยก' },
          { productId: shop.p1.id, unitId: shop.pack, quantity: 1, note: long },
        ],
      }).expect(201)).body;
      expect(o.items.map((i: any) => [i.quantity, i.note])).toEqual([[3, 'ขอสี เข้ม / ห่อแยก'], [1, 'ย'.repeat(120)]]);
      // a line without a note answers none
      const plain = (await pub('post', '/orders', tok, { contactName: 'คุณโน้ต', contactPhone: '081-444-5555', fulfillment: 'PICKUP', items: [{ productId: shop.p1.id, unitId: null, quantity: 1, note: '   ' }] }).expect(201)).body;
      expect(plain.items[0].note).toBeUndefined();
      // the customer's order page and the staff screen show it; a staff edit keeps the note it is sent
      expect((await pub('get', `/orders/${o.id}`, tok).expect(200)).body.items[0].note).toBe('ขอสี เข้ม / ห่อแยก');
      const staff = (await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body;
      expect(staff.items.map((i: any) => i.note)).toEqual(['ขอสี เข้ม / ห่อแยก', 'ย'.repeat(120)]);
      await api('patch', `/online-shop/orders/${o.id}`, C, { items: staff.items.map((i: any) => ({ productId: i.productId, unitId: i.unitId, quantity: i.quantity, unitPrice: i.unitPrice, note: i.note })) }).expect(200);
      expect((await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body.items[0].note).toBe('ขอสี เข้ม / ห่อแยก');
      await api('post', `/online-shop/orders/${o.id}/accept`, C, {}).expect(201);
      const slip = (await api('post', `/online-shop/orders/${o.id}/picking-slip`, C, {}).expect(201)).body;
      expect(slip.items[0].note).toBe('หมายเหตุ: ขอสี เข้ม / ห่อแยก');
      expect((await api('get', `/online-shop/orders/${o.id}/delivery-note`, C).expect(200)).body.lines[0].note).toBe('หมายเหตุ: ขอสี เข้ม / ห่อแยก');
      // to the POS: the notes go on the bill note (printed on the receipt)
      const pos = (await api('post', `/online-shop/orders/${o.id}/pos`, C, {}).expect(201)).body;
      expect(pos.note).toContain(`${shop.p1.name}: ขอสี เข้ม / ห่อแยก`);
      expect(pos.note.startsWith(`ออเดอร์ออนไลน์ ${o.orderNo}`)).toBe(true);
      // quotations keep no line note (no column): a line sent with one still saves
      await api('post', '/quotations', A, { contactName: 'ลูกค้าใบเสนอราคา', fulfillment: 'PICKUP', items: [{ productId: shop.p1.id, unitId: null, quantity: 1, note: 'x' }] }).expect(201);
    });

    it('LIFF ID token verified with LINE; the test profile is off once LINE login is configured; pushes go to LINE with the token', async () => {
      await api('put', '/online-shop/config', A, { liffId: '1650000000-AbCdEfGh', loginChannelId: '1650000000' }).expect(200);
      expect((await pub('get', '/config').expect(200)).body).toMatchObject({ open: true, liffId: '1650000000-AbCdEfGh', devLogin: false });
      await pub('post', '/session', undefined, { dev: { id: 'x' } }).expect(403);
      await pub('post', '/session', undefined, { idToken: 'forged' }).expect(401);
      const s = (await pub('post', '/session', undefined, { idToken: 'good-token' }, { 'cf-ray': 'abc', 'cf-connecting-ip': '198.51.100.7' }).expect(201)).body;
      expect(s.profile).toMatchObject({ name: 'คุณสมชาย LINE', test: false });
      const before = lineCalls.length;
      const o = (await pub('post', '/orders', s.token, { contactName: 'สมชาย', contactPhone: '0899999999', fulfillment: 'PICKUP', items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }, { 'cf-ray': 'abc' }).expect(201)).body;
      await api('post', `/online-shop/orders/${o.id}/accept`, C, {}).expect(201);
      await new Promise((r) => setTimeout(r, 500));
      // only the acceptance is pushed: no "ได้รับออเดอร์" message when the customer orders (owner 2027-01-02,
      // docs/online-orders-accept-then-pay.md)
      const pushes = lineCalls.slice(before).filter((c) => c.path === '/v2/bot/message/push');
      expect(pushes).toHaveLength(1);
      expect(pushes[0].auth).toBe('Bearer tok-' + 'x'.repeat(40) + 'WXYZ');
      const accepted = JSON.parse(pushes[0].body);
      expect(accepted.to).toBe('U1234567890abcdef');
      expect(accepted.messages[0].text).toContain('ยืนยันออเดอร์');
      expect(accepted.messages[0].text).toContain('100.00');
      const image = accepted.messages[1];
      expect(image.type).toBe('image');
      expect(image.originalContentUrl).toMatch(new RegExp(`^https://shop.example.com/api/public/shop/qr/${o.id}.png\\?a=100.00&s=`));
      // the QR image link works through the tunnel; a changed amount or signature does not
      const path = image.originalContentUrl.replace('https://shop.example.com', '');
      const png = await (http as any).get(path).set('cf-ray', 'x').buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
      expect(png.headers['content-type']).toBe('image/png');
      expect((png.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
      await (http as any).get(path.replace('a=100.00', 'a=1.00')).expect(404);
      await (http as any).get(path.slice(0, -3) + 'xyz').expect(404);
      expect((await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body.lineNotice).toContain('ส่ง LINE แล้ว');
      // link approved -> LINE message with the member's price level name (owner 2026-11-18)
      await pub('post', '/link', s.token, { phone: '0895550001' }, { 'cf-ray': 'abc' }).expect(201);
      const req = (await api('get', '/online-shop/link-requests', A).expect(200)).body.find((x: any) => x.lineUserId === 'U1234567890abcdef');
      const beforeLink = lineCalls.length;
      await api('post', `/online-shop/link-requests/${req.id}/decide`, A, { approve: true, customerId: shop.member.id }).expect(201);
      await new Promise((r) => setTimeout(r, 500));
      const linkPush = lineCalls.slice(beforeLink).filter((c) => c.path === '/v2/bot/message/push').map((c) => JSON.parse(c.body));
      expect(linkPush).toHaveLength(1);
      expect(linkPush[0].to).toBe('U1234567890abcdef');
      expect(linkPush[0].messages[0].text).toContain('ช่างสมศักดิ์ ออนไลน์');
      expect(linkPush[0].messages[0].text).toContain('ส่งพิเศษช่าง');
      // LINE login configured: message links open through LIFF (owner bug 2026-11-26, d584aa1), not the web address
      expect(linkPush[0].messages[0].text).toContain('https://liff.line.me/1650000000-AbCdEfGh');
      expect(linkPush[0].messages[0].text).not.toContain('https://shop.example.com/shop');
      expect((await pub('get', '/me', s.token, undefined, { 'cf-ray': 'abc' }).expect(200)).body.member).toMatchObject({ level: 3 });
      await api('delete', '/online-shop/line/U1234567890abcdef', A).expect(200);
      // put the shop back in test mode for the rest of the suite
      await api('put', '/online-shop/config', A, { liffId: '', loginChannelId: '' }).expect(200);
    });

    describe('catalogue grid: ♥ favourites per member + "สั่งบ่อย" from online orders and POS bills (2026-12-03)', () => {
      const g: Record<string, any> = {};
      const ip = { 'x-forwarded-for': '203.0.113.77' }; // own rate-limit bucket (orders per IP)
      const P = (method: 'get' | 'post', path: string, token?: string, body?: any) => pub(method, path, token, body, ip);
      const names = (r: any) => r.body.items.map((i: any) => i.name);
      const linkMember = async (devId: string, name: string, phone: string, priceLevel = 1) => {
        const member = (await api('post', '/customers', A, { name, phone, priceLevel }).expect(201)).body;
        const token = (await P('post', '/session', undefined, { dev: { id: devId, name } }).expect(201)).body.token;
        await P('post', '/link', token, { phone: phone.replace(/-/g, '') }).expect(201);
        const req = (await api('get', '/online-shop/link-requests', A).expect(200)).body.find((x: any) => x.lineUserId === `dev-${devId}`);
        await api('post', `/online-shop/link-requests/${req.id}/decide`, A, { approve: true, customerId: member.id }).expect(201);
        return { member, token };
      };

      beforeAll(async () => {
        g.tag = 'กริด' + String(Date.now()).slice(-5);
        const cat = (await api('post', '/categories', A, { name: `หมวด ${g.tag}` }).expect(201)).body.id;
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const mk = async (name: string, extra: any = {}) => (await api('post', '/products', A, { name: `${name} ${g.tag}`, unit: 'ชิ้น', categoryId: cat, basePrice: 100, priceLevel1: 100, priceLevel2: 90, costPrice: 61.37, ...extra }).expect(201)).body;
        g.a = await mk('ค้อนกริด', {
          images: [
            { dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${PNG}`, name: 'a1.png', isCover: false },
            { dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${PNG}`, name: 'a2.png', isCover: true },
          ],
        });
        g.b = await mk('ตลับเมตรกริด');
        g.c = await mk('ไขควงกริด');
        g.d = await mk('เลื่อยกริด');
        g.r = await mk('คีมเก่ากริด'); // no stock: replaced later
        g.hidden = await mk('เลิกขายกริด');
        await api('patch', `/products/${g.hidden.id}`, A, { isActive: false }).expect(200);
        for (const p of [g.a, g.b, g.c, g.d]) await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 100, reason: 'e2e grid' }).expect(201);
        ({ member: g.m1, token: g.t1 } = await linkMember('gridm1', 'สมาชิกกริดหนึ่ง', '086-700-0001', 2));
        ({ member: g.m2, token: g.t2 } = await linkMember('gridm2', 'สมาชิกกริดสอง', '086-700-0002'));
        g.guest = (await P('post', '/session', undefined, { dev: { id: 'gridguest' } }).expect(201)).body.token;
        const db = new PrismaClient();
        try {
          g.service = (await db.product.findFirst({ where: { isService: true }, select: { id: true } }))!.id;
        } finally {
          await db.$disconnect();
        }
      });

      it('♥: linked members only, public products only, never another member\'s list; inactive favourites hidden; remove', async () => {
        await P('post', `/favorites/${g.a.id}`).expect(401);
        await P('get', '/favorites').expect(401);
        // a LINE account not linked to a member is asked to link first
        const notLinked = (await P('post', `/favorites/${g.a.id}`, g.guest).expect(403)).body;
        expect(notLinked).toMatchObject({ code: 'LINK_REQUIRED' });
        await P('get', '/favorites', g.guest).expect(403);
        await P('get', '/products?view=favorites', g.guest).expect(403);
        // not public: inactive, the ค่าส่ง service product, unknown
        await P('post', `/favorites/${g.hidden.id}`, g.t1).expect(404);
        await P('post', `/favorites/${g.service}`, g.t1).expect(404);
        await P('post', '/favorites/nope', g.t1).expect(404);
        expect((await P('post', `/favorites/${g.a.id}`, g.t1).expect(201)).body).toEqual({ productId: g.a.id, favorite: true });
        await new Promise((r) => setTimeout(r, 20));
        await P('post', `/favorites/${g.b.id}`, g.t1).expect(201);
        await P('post', `/favorites/${g.a.id}`, g.t1).expect(201); // again: still one row
        const fav = await P('get', '/favorites', g.t1).expect(200);
        expect(names(fav)).toEqual([g.b.name, g.a.name]); // newest first
        expect(fav.body).toMatchObject({ total: 2, view: 'favorites', level: 2 });
        expect(fav.body.items.every((i: any) => i.favorite === true)).toBe(true);
        expect(fav.body.items[0].units[0]).toMatchObject({ price: 90, levelPrice: true }); // member level
        expect(fav.headers['cache-control']).toContain('no-store');
        expect(JSON.stringify(fav.body)).not.toMatch(/cost|61\.37|"stock"/i);
        expect(names(await P('get', '/products?view=favorites', g.t1).expect(200))).toEqual([g.b.name, g.a.name]);
        // the ♥ state on the normal grid (members only; guests get no such field)
        const grid = (await P('get', `/products?q=${encodeURIComponent(g.tag)}`, g.t1).expect(200)).body.items;
        expect(Object.fromEntries(grid.map((i: any) => [i.name, i.favorite]))).toEqual({ [g.a.name]: true, [g.b.name]: true, [g.c.name]: false, [g.d.name]: false, [g.r.name]: false });
        expect((await P('get', `/products?q=${encodeURIComponent(g.tag)}`, g.guest).expect(200)).body.items.every((i: any) => !('favorite' in i))).toBe(true);
        // another member sees only their own (empty) list
        expect((await P('get', '/favorites', g.t2).expect(200)).body).toMatchObject({ items: [], total: 0 });
        expect((await P('get', `/products?q=${encodeURIComponent(g.tag)}`, g.t2).expect(200)).body.items.every((i: any) => i.favorite === false)).toBe(true);
        // a favourite that is no longer sold is not shown (and comes back when sold again)
        await api('patch', `/products/${g.b.id}`, A, { isActive: false }).expect(200);
        expect(names(await P('get', '/favorites', g.t1).expect(200))).toEqual([g.a.name]);
        await api('patch', `/products/${g.b.id}`, A, { isActive: true }).expect(200);
        // disabling set its stock to 0 (docs/product-disable-zero-stock.md): counted again
        await api('post', '/inventory/adjust', A, { productId: g.b.id, type: 'SET', amount: 100, reason: 'e2e grid' }).expect(201);
        expect(names(await P('get', '/favorites', g.t1).expect(200))).toEqual([g.b.name, g.a.name]);
        // category + search narrow the list too
        expect(names(await P('get', `/favorites?q=${encodeURIComponent('ค้อนกริด')}`, g.t1).expect(200))).toEqual([g.a.name]);
        // remove
        expect((await P('post', `/favorites/${g.a.id}/remove`, g.t1).expect(201)).body).toEqual({ productId: g.a.id, favorite: false });
        expect(names(await P('get', '/favorites', g.t1).expect(200))).toEqual([g.b.name]);
        await P('post', `/favorites/${g.a.id}/remove`, g.guest).expect(403);
        // kept per member: a second LINE account linked to the same member sees the same list
        const t1b = (await P('post', '/session', undefined, { dev: { id: 'gridm1b' } }).expect(201)).body.token;
        await P('post', '/link', t1b, { phone: '0867000001' }).expect(201);
        const req = (await api('get', '/online-shop/link-requests', A).expect(200)).body.find((x: any) => x.lineUserId === 'dev-gridm1b');
        await api('post', `/online-shop/link-requests/${req.id}/decide`, A, { approve: true, customerId: g.m1.id }).expect(201);
        expect(names(await P('get', '/favorites', t1b).expect(200))).toEqual([g.b.name]);
      });

      it('a product deleted with a replacement: its favourites move to the replacement', async () => {
        await P('post', `/favorites/${g.r.id}`, g.t2).expect(201);
        await api('post', `/products/${g.r.id}/replace`, A, { replacementId: g.d.id }).expect(201);
        expect(names(await P('get', '/favorites', g.t2).expect(200))).toEqual([g.d.name]);
        await P('post', `/favorites/${g.d.id}/remove`, g.t2).expect(201);
      });

      it('สั่งบ่อย: online orders + POS bills of the member, most often first; cancelled / voided left out; paid online order counted once; public products only', async () => {
        await P('get', '/frequent').expect(401);
        const order = async (token: string, items: { p: any; q?: number }[]) =>
          (await P('post', '/orders', token, { contactName: 'สมาชิกกริด', contactPhone: '0867000001', fulfillment: 'PICKUP', items: items.map((i) => ({ productId: i.p.id, unitId: null, quantity: i.q || 1 })) }).expect(201)).body;
        await order(g.t1, [{ p: g.a, q: 2 }, { p: g.b }]);
        await order(g.t1, [{ p: g.a }]);
        const cancelled = await order(g.t1, [{ p: g.c }]);
        await P('post', `/orders/${cancelled.id}/cancel`, g.t1).expect(201);
        const paidOnline = await order(g.t1, [{ p: g.c }]);
        const db = new PrismaClient();
        try {
          let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
          if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-grid' }).expect(201)).body.shift;
          const bill = async (lines: { p: any; q?: number }[], extra: any = {}) => {
            const items = lines.map((l) => ({ productId: l.p.id, quantity: l.q || 1, unitPrice: 90 }));
            const total = items.reduce((s, i) => s + i.quantity * 90, 0);
            return (await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: open!.id, customerId: g.m1.id, items, payments: [{ method: 'CASH', amount: total }], ...extra }).expect(201)).body;
          };
          await bill([{ p: g.a }, { p: g.c }]);
          const voided = await bill([{ p: g.c }, { p: g.d }]);
          await api('post', `/orders/${voided.id}/void`, A, { reason: 'e2e grid void' }).expect(201);
          await bill([{ p: g.b }]); // b: 1 online order + 1 POS bill
          // the online order paid through a POS bill: counted once (the bill)
          await api('post', `/online-shop/orders/${paidOnline.id}/accept`, C, {}).expect(201);
          const pos = (await api('post', `/online-shop/orders/${paidOnline.id}/pos`, C, {}).expect(201)).body;
          await bill([{ p: g.c }], { onlineOrderId: paidOnline.id, items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })), payments: [{ method: 'CASH', amount: pos.lines.reduce((s: number, l: any) => s + l.quantity * l.unitPrice, 0) }] });
          // a product bought before but no longer sold online
          await db.product.update({ where: { id: g.hidden.id }, data: { isActive: true } });
          await api('post', '/inventory/adjust', A, { productId: g.hidden.id, type: 'SET', amount: 5, reason: 'e2e grid' }).expect(201);
          await bill([{ p: g.hidden }]);
          await db.product.update({ where: { id: g.hidden.id }, data: { isActive: false } });
        } finally {
          await db.$disconnect();
        }
        const f = await P('get', '/frequent', g.t1).expect(200);
        // a: 2 online orders + 1 bill = 3; b: 1 online order + 1 bill = 2; c: 1 bill + the bill that paid the online order = 2
        // (the cancelled order and the voided bill are not counted); c and b tie at 2: c was bought last -> first
        expect(f.body.items.map((i: any) => [i.name, i.boughtCount])).toEqual([[g.a.name, 3], [g.c.name, 2], [g.b.name, 2]]);
        expect(f.body).toMatchObject({ view: 'frequent', total: 3, level: 2 });
        expect(f.headers['cache-control']).toContain('no-store');
        expect(JSON.stringify(f.body)).not.toMatch(/cost|61\.37|"stock"/i);
        expect(names(await P('get', '/products?view=frequent', g.t1).expect(200))).toEqual([g.a.name, g.c.name, g.b.name]);
        expect(names(await P('get', '/frequent?limit=1&page=2', g.t1).expect(200))).toEqual([g.c.name]);
        expect(names(await P('get', `/frequent?q=${encodeURIComponent('ตลับเมตรกริด')}`, g.t1).expect(200))).toEqual([g.b.name]);
        // another member: nothing; a LINE account not linked: its own online orders only
        expect((await P('get', '/frequent', g.t2).expect(200)).body.items).toEqual([]);
        await order(g.guest, [{ p: g.d }]);
        expect(names(await P('get', '/frequent', g.guest).expect(200))).toEqual([g.d.name]);
      });

      it('zoom viewer photos: cover first, full size through the public prefix; not for products that are not public', async () => {
        const r = (await P('get', `/products/${g.a.id}/images`).expect(200)).body;
        expect(r.images).toHaveLength(2);
        expect(r.images[0].url).toMatch(/^\/api\/public\/shop\/images\/[0-9a-f-]{36}\?size=full$/);
        const cover = (await P('get', `/products?q=${encodeURIComponent('ค้อนกริด')}`).expect(200)).body.items[0].imageUrl;
        expect(r.images[0].thumbUrl).toBe(cover);
        const full = await (http as any).get(r.images[0].url).set('cf-ray', 'x').expect(200);
        expect(full.headers['content-type']).toBe('image/png');
        await P('get', `/products/${g.hidden.id}/images`).expect(404);
        await P('get', `/products/${g.service}/images`).expect(404);
        // the new paths are public-shop paths: reachable through the tunnel, nothing else is
        await (http as any).get(`/api/public/shop/products/${g.a.id}/images`).set('cf-ray', 'x').expect(200);
      });
    });

    describe('product card layout (owner 2026-12-05, docs/online-shop-card-layout.md)', () => {
      const ip = { 'x-forwarded-for': '203.0.113.78' };
      let product: any;
      beforeAll(async () => {
        const tag = 'การ์ด' + String(Date.now()).slice(-5);
        product = (await api('post', '/products', A, { name: `ไม้บรรทัด ${tag}`, sku: `CARD-${tag.slice(-5)}`, unit: 'อัน', basePrice: 25, priceLevel1: 25, costPrice: 10 }).expect(201)).body;
      });
      afterAll(async () => {
        await api('put', '/online-shop/card-layout', A, { layout: {} }).expect(200);
      });

      it('staff only with MANAGE_SETTINGS; nothing saved = the default card', async () => {
        await api('get', '/online-shop/card-layout').expect(401);
        await api('get', '/online-shop/card-layout', C).expect(403);
        await api('put', '/online-shop/card-layout', C, { layout: { showSku: true } }).expect(403);
        await api('get', '/online-shop/card-layout/sample', C).expect(403);
        const r = (await api('get', '/online-shop/card-layout', A).expect(200)).body;
        expect(r.layout).toMatchObject({ columns: 2, imageSize: 'medium', showSku: false, showPrice: true, nameSize: 'lg' });
        const cfg = (await pub('get', '/config', undefined, undefined, ip).expect(200)).body;
        expect(cfg.cardLayout).toEqual(r.layout);
      });

      it('saves a normalized layout (bad values = default, unknown fields dropped), audit-logged, sent to the shop page', async () => {
        const saved = (await api('put', '/online-shop/card-layout', A, { layout: { columns: 3, showSku: true, skuSize: 'lg', nameSize: 'huge', showFavorite: false, evil: '<x>' } }).expect(200)).body;
        expect(saved.layout).toMatchObject({ columns: 3, showSku: true, skuSize: 'lg', nameSize: 'lg', showFavorite: false });
        expect('evil' in saved.layout).toBe(false);
        expect((await pub('get', '/config', undefined, undefined, ip).expect(200)).body.cardLayout).toEqual(saved.layout);
        const db = new PrismaClient();
        try {
          const log = await db.auditLog.findFirst({ where: { action: 'ONLINE_SHOP_CARD_LAYOUT' }, orderBy: { createdAt: 'desc' } });
          expect((log?.details as any)?.after).toMatchObject({ columns: 3, showSku: true });
        } finally {
          await db.$disconnect();
        }
      });

      it('the SKU reaches customers only while the card shows it', async () => {
        const q = `/products?q=${encodeURIComponent(product.sku)}`;
        await api('put', '/online-shop/card-layout', A, { layout: { showSku: true } }).expect(200);
        const on = (await pub('get', q, undefined, undefined, ip).expect(200)).body;
        expect(on.items.map((i: any) => i.sku)).toEqual([product.sku]);
        await api('put', '/online-shop/card-layout', A, { layout: { showSku: false } }).expect(200);
        const off = (await pub('get', q, undefined, undefined, ip).expect(200)).body;
        expect(off.items).toHaveLength(1);
        expect('sku' in off.items[0]).toBe(false);
      });

      it('preview sample: public products with SKU and retail price, never cost; search; works while the shop is closed', async () => {
        const cfg = (await api('get', '/online-shop/config', A).expect(200)).body;
        await api('put', '/online-shop/config', A, { enabled: false }).expect(200);
        try {
          const r = (await api('get', `/online-shop/card-layout/sample?q=${encodeURIComponent(product.sku)}`, A).expect(200)).body;
          expect(r.items).toHaveLength(1);
          expect(r.items[0]).toMatchObject({ id: product.id, sku: product.sku, units: [{ name: 'อัน', price: 25 }] });
          expect(JSON.stringify(r)).not.toMatch(/cost|"stock"/i);
          expect((await api('get', '/online-shop/card-layout/sample', A).expect(200)).body.items.length).toBeLessThanOrEqual(8);
        } finally {
          await api('put', '/online-shop/config', A, { enabled: cfg.enabled }).expect(200);
        }
      });
    });

    describe('show in LINE shop per product + owner-chosen home sections (owner 2026-12-23, docs/online-shop-photos-home-visibility.md)', () => {
      const ip = { 'x-forwarded-for': '203.0.113.79' };
      const P = (method: 'get' | 'post', path: string, token?: string, body?: any) => pub(method, path, token, body, ip);
      const g: Record<string, any> = {};
      beforeAll(async () => {
        g.tag = 'ซ่อน' + String(Date.now()).slice(-5);
        g.cat = (await api('post', '/categories', A, { name: `หมวด ${g.tag}` }).expect(201)).body.id;
        g.cat2 = (await api('post', '/categories', A, { name: `หมวดสอง ${g.tag}` }).expect(201)).body.id;
        const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const mk = async (name: string, extra: any = {}) =>
          (await api('post', '/products', A, { name: `${name} ${g.tag}`, unit: 'ชิ้น', categoryId: g.cat, basePrice: 50, priceLevel1: 50, costPrice: 20, ...extra }).expect(201)).body;
        g.shown = await mk('แสดงร้าน');
        g.hidden = await mk('ขายหน้าร้านอย่างเดียว', { showOnline: false, images: [{ dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${PNG}`, name: 'h.png', isCover: true }] });
        for (const p of [g.shown, g.hidden]) await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 20, reason: 'e2e show online' }).expect(201);
        g.guest = (await P('post', '/session', undefined, { dev: { id: 'showonline-guest' } }).expect(201)).body.token;
      });
      afterAll(async () => {
        await api('put', '/online-shop/home/sections', A, { sections: null }).expect(200);
      });

      it('new products are shown by default; the flag is saved, read back and editable', async () => {
        expect(g.shown.showOnline).toBe(true);
        expect(g.hidden.showOnline).toBe(false);
        expect((await api('get', `/products/${g.hidden.id}`, A).expect(200)).body.showOnline).toBe(false);
      });

      it('a hidden product is nowhere in the shop (list, search, category count, detail, photos, ♥, order) but staff still see it', async () => {
        const list = (await P('get', `/products?categoryId=${g.cat}`).expect(200)).body;
        expect(list.items.map((i: any) => i.id)).toEqual([g.shown.id]);
        expect((await P('get', `/products?q=${encodeURIComponent(g.tag)}`).expect(200)).body.items.map((i: any) => i.id)).toEqual([g.shown.id]);
        await P('get', `/products/${g.hidden.id}`).expect(404);
        await P('get', `/products/${g.hidden.id}/images`).expect(404);
        const img = (await api('get', `/products/${g.hidden.id}`, A).expect(200)).body.images[0].id;
        await P('get', `/images/${img}`).expect(404);
        const base = { contactName: 'คุณซ่อน', contactPhone: '081-333-4444', fulfillment: 'PICKUP' };
        await P('post', '/orders', g.guest, { ...base, items: [{ productId: g.hidden.id, unitId: null, quantity: 1 }] }).expect(400);
        // staff still sell it at the POS
        expect((await api('get', `/products/lookup?q=${encodeURIComponent('ขายหน้าร้านอย่างเดียว ' + g.tag)}`, A).expect(200)).body.data.map((i: any) => i.id)).toContain(g.hidden.id);
        // turned back on: in the shop again
        await api('patch', `/products/${g.hidden.id}`, A, { showOnline: true }).expect(200);
        expect((await P('get', `/products?categoryId=${g.cat}`).expect(200)).body.items.map((i: any) => i.id).sort()).toEqual([g.shown.id, g.hidden.id].sort());
        await P('get', `/images/${img}`).expect(200);
        await api('patch', `/products/${g.hidden.id}`, A, { showOnline: false }).expect(200);
      });

      it('home sections: MANAGE_SETTINGS only, default = auto, saved normalized + audit-logged, sent to the shop page', async () => {
        await api('put', '/online-shop/home/sections', C, { sections: { newest: 'top' } }).expect(403);
        const before = (await api('get', '/online-shop/home', A).expect(200)).body;
        expect(before.homeSections).toEqual({ categories: 'auto', newest: 'bottom' });
        expect((await P('get', '/config').expect(200)).body.homeSections).toEqual({ categories: 'auto', newest: 'bottom' });
        await api('put', '/online-shop/home/sections', A, { sections: { categories: ['nope'] } }).expect(400);
        const saved = (await api('put', '/online-shop/home/sections', A, { sections: { categories: [g.cat2, g.cat, g.cat2], newest: 'top', evil: 1 } }).expect(200)).body;
        expect(saved.homeSections).toEqual({ categories: [g.cat2, g.cat], newest: 'top' });
        expect((await P('get', '/config').expect(200)).body.homeSections).toEqual({ categories: [g.cat2, g.cat], newest: 'top' });
        const db = new PrismaClient();
        try {
          const log = await db.auditLog.findFirst({ where: { action: 'ONLINE_SHOP_HOME_SECTIONS' }, orderBy: { createdAt: 'desc' } });
          expect((log?.details as any)?.after).toEqual({ categories: [g.cat2, g.cat], newest: 'top' });
        } finally {
          await db.$disconnect();
        }
      });
    });

    describe('claim lock + one POS bill per online order (owner 2026-11-16)', () => {
      const staff: Record<string, { token: string; id: string; name: string }> = {};
      const mkUser = async (key: string, role: 'CASHIER' | 'MANAGER', perms: string[]) => {
        const tag = String(Date.now()).slice(-6) + key.length;
        const username = `cl${key}${tag}`;
        const fullName = `${role === 'MANAGER' ? 'ผู้จัดการ' : 'แคชเชียร์'} ${key}`;
        await api('post', '/auth/register', A, { username, password: `Cl#Pw${tag}`, fullName, role, pinCode: String(2000 + ((Number(tag) + key.length * 977) % 7000)), permissions: perms }).expect(201);
        let login = await api('post', '/auth/login', undefined, { username, password: `Cl#Pw${tag}` }).expect(201);
        if (login.body.user.mustChangePassword) {
          await api('post', '/auth/change-password', login.body.access_token, { currentPassword: `Cl#Pw${tag}`, newPassword: `Cl#Pw2${tag}`, newPin: String(1000 + ((Number(tag) + key.length * 311) % 8000)) }).expect(201);
          login = await api('post', '/auth/login', undefined, { username, password: `Cl#Pw2${tag}` }).expect(201);
        }
        staff[key] = { token: login.body.access_token, id: login.body.user.id, name: fullName };
      };
      const place = async (who: string, fulfillment: 'PICKUP' | 'DELIVERY' = 'PICKUP') => {
        const t = (await pub('post', '/session', undefined, { dev: { id: who } }).expect(201)).body.token;
        return (await pub('post', '/orders', t, { contactName: `ลูกค้า ${who}`, contactPhone: '0822222222', fulfillment, address: fulfillment === 'DELIVERY' ? '99 ถนนทดสอบ' : undefined, items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(201)).body;
      };
      let me = '';

      beforeAll(async () => {
        await mkUser('two', 'CASHIER', ['POS_SELL']);
        await mkUser('mgr', 'MANAGER', ['POS_SELL']);
        me = (await api('get', '/auth/me', C).expect(200)).body.id;
      });

      it('two cashiers claim at the same moment: one wins, the other gets 409 with the holder and is refused everything', async () => {
        const o = await place('claim-race');
        const C2 = staff.two.token;
        const [r1, r2] = await Promise.all([api('post', `/online-shop/orders/${o.id}/claim`, C, {}), api('post', `/online-shop/orders/${o.id}/claim`, C2, {})]);
        expect([r1.status, r2.status].sort()).toEqual([201, 409]);
        const [winner, loser, loserToken] = r1.status === 201 ? [me, r2, C2] : [staff.two.id, r1, C];
        const winnerToken = loserToken === C ? C2 : C;
        expect(loser.body).toMatchObject({ code: 'ONLINE_ORDER_CLAIMED', canTakeOver: false, claimedBy: { id: winner } });
        expect(loser.body.message).toContain('กำลังจัดโดย');
        // claiming again by the holder is fine (same claim time)
        const d1 = (await api('post', `/online-shop/orders/${o.id}/claim`, winnerToken, {}).expect(201)).body;
        expect(d1.claim).toMatchObject({ userId: winner });
        const d2 = (await api('get', `/online-shop/orders/${o.id}`, loserToken).expect(200)).body;
        expect(d2.claim.at).toBe(d1.claim.at);
        const row = (await api('get', '/online-shop/orders?status=open&limit=100', loserToken).expect(200)).body.data.find((r: any) => r.id === o.id);
        expect(row.claim).toMatchObject({ userId: winner });
        // everything else is refused for the other cashier
        await api('patch', `/online-shop/orders/${o.id}`, loserToken, { note: 'x' }).expect(409);
        await api('post', `/online-shop/orders/${o.id}/accept`, loserToken, {}).expect(409);
        await api('post', `/online-shop/orders/${o.id}/reject`, loserToken, { reason: 'ไม่' }).expect(409);
        await api('post', `/online-shop/orders/${o.id}/picking-slip`, loserToken).expect(409);
        await api('post', `/online-shop/orders/${o.id}/release`, loserToken).expect(409);
        await api('post', `/online-shop/orders/${o.id}/claim`, loserToken, { takeover: true }).expect(403);
        // the holder accepts; "จัดของเสร็จ" is a picking step: refused for the other cashier (the เตรียมของ status is gone
        // since 2027-01-02, docs/online-orders-accept-then-pay.md)
        await api('post', `/online-shop/orders/${o.id}/accept`, winnerToken, {}).expect(201);
        await api('post', `/online-shop/orders/${o.id}/status`, loserToken, { status: 'PREPARING' }).expect(400);
        await api('post', `/online-shop/orders/${o.id}/picked`, loserToken).expect(409);
        // ... but opening it as a POS bill is not (owner 2026-11-17: payment is for every cashier); the claim stays
        const posOther = (await api('post', `/online-shop/orders/${o.id}/pos`, loserToken, {}).expect(201)).body;
        expect(posOther).toMatchObject({ id: o.id, picked: null, claim: { userId: winner } });
        // the customer cannot cancel an order the shop is preparing
        const t = (await pub('post', '/session', undefined, { dev: { id: 'claim-race' } }).expect(201)).body.token;
        await pub('post', `/orders/${o.id}/cancel`, t).expect(400);
        // the holder releases ("ปล่อยงาน"); the other may now take it
        expect((await api('post', `/online-shop/orders/${o.id}/release`, winnerToken).expect(201)).body.claim).toBeNull();
        expect((await api('post', `/online-shop/orders/${o.id}/claim`, loserToken, {}).expect(201)).body.claim).toMatchObject({ userId: loserToken === C ? me : staff.two.id });
        // reject releases the claim
        const rej = (await api('post', `/online-shop/orders/${o.id}/reject`, loserToken, { reason: 'ทดสอบ' }).expect(201)).body;
        expect(rej).toMatchObject({ status: 'CANCELLED', claim: null });
        await api('post', `/online-shop/orders/${o.id}/claim`, C, {}).expect(400); // closed
      });

      it('accept / picking slip claim automatically; slip has no prices and counts reprints; manager takeover is audited', async () => {
        const o = await place('claim-slip', 'DELIVERY');
        const slip = (await api('post', `/online-shop/orders/${o.id}/picking-slip`, C).expect(201)).body;
        expect(slip).toMatchObject({ orderNo: o.orderNo, fulfillment: 'DELIVERY', address: '99 ถนนทดสอบ', phone: '0822222222', reprint: false, printCount: 1 });
        expect(slip.items).toEqual([{ name: 'ปูนซีเมนต์ออนไลน์', unitName: 'ถุง', quantity: 1, parts: [] }]);
        expect(JSON.stringify(slip)).not.toMatch(/price|total|amount|subtotal|fee/i);
        expect((await api('post', `/online-shop/orders/${o.id}/picking-slip`, C).expect(201)).body).toMatchObject({ reprint: true, printCount: 2 });
        expect((await api('get', `/online-shop/orders/${o.id}`, staff.two.token).expect(200)).body).toMatchObject({ claim: { userId: me }, pickingPrintCount: 2 });
        // a manager is told who holds it, then takes it over explicitly
        const M = staff.mgr.token;
        const refused = (await api('post', `/online-shop/orders/${o.id}/accept`, M, { deliveryFee: 50 }).expect(409)).body;
        expect(refused).toMatchObject({ code: 'ONLINE_ORDER_CLAIMED', canTakeOver: true });
        const took = (await api('post', `/online-shop/orders/${o.id}/claim`, M, { takeover: true }).expect(201)).body;
        expect(took.claim).toMatchObject({ userId: staff.mgr.id, name: staff.mgr.name });
        const db = new PrismaClient();
        try {
          const log = await db.auditLog.findFirst({ where: { action: 'ONLINE_ORDER_TAKEOVER', entityId: o.id } });
          expect(log?.userId).toBe(staff.mgr.id);
          expect(log?.details).toMatchObject({ orderNo: o.orderNo, fromUserId: me, toUserId: staff.mgr.id });
        } finally {
          await db.$disconnect();
        }
        await api('post', `/online-shop/orders/${o.id}/accept`, C, { deliveryFee: 50 }).expect(409);
        expect((await api('post', `/online-shop/orders/${o.id}/accept`, M, { deliveryFee: 50 }).expect(201)).body).toMatchObject({ status: 'ACCEPTED', claim: { userId: staff.mgr.id } });
        // done releases
        const done = (await api('post', `/online-shop/orders/${o.id}/status`, M, { status: 'DONE', unpaidOk: true }).expect(201)).body;
        expect(done).toMatchObject({ status: 'DONE', claim: null });
        await api('post', `/online-shop/orders/${o.id}/picking-slip`, M).expect(400);
      });

      it('one POS bill per online order: other terminal refused at open and at checkout; concurrent checkouts -> one bill', async () => {
        const o = await place('claim-pos');
        await api('post', `/online-shop/orders/${o.id}/accept`, C, {}).expect(201);
        const db = new PrismaClient();
        try {
          let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
          if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-online' }).expect(201)).body.shift;
          const here = open!.terminalId || 'e2e-online';
          const pos = (await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: here }).expect(201)).body;
          const other = (await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: 'e2e-other-terminal' }).expect(409)).body;
          expect(other).toMatchObject({ code: 'ONLINE_ORDER_OPEN_ELSEWHERE', terminalId: here });
          // another cashier may open it on the same terminal (no claim on payment)
          await api('post', `/online-shop/orders/${o.id}/pos`, staff.two.token, { terminalId: here }).expect(201);
          // moved to another terminal: this terminal's checkout is refused
          await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: 'e2e-other-terminal', force: true }).expect(201);
          // own bill numbers: the refusal must come from the online-order link, not a bill-number clash
          const sale = (clientOrderId: string) => ({
            clientOrderId, orderNumber: `ORD-E2E${clientOrderId.slice(0, 8)}`, shiftId: open!.id, onlineOrderId: o.id,
            items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })),
            payments: [{ method: 'CASH', amount: 100 }],
          });
          if (open!.terminalId) await api('post', '/orders/checkout', C, sale(randomUUID())).expect(409);
          await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: here, force: true }).expect(201);
          // two checkouts of the same online order at the same moment: one bill, the other refused
          const ids = [randomUUID(), randomUUID()];
          const rs = await Promise.all(ids.map((id) => api('post', '/orders/checkout', C, sale(id))));
          expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
          const ok = rs.find((r) => r.status === 201)!;
          expect(rs.find((r) => r.status === 409)!.body.message).toContain(o.orderNo);
          const bills = await db.order.count({ where: { clientOrderId: { in: ids } } });
          expect(bills).toBe(1);
          const after = (await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body;
          expect(after).toMatchObject({ status: 'DONE', posOrder: { id: ok.body.id }, claim: null });
          // a retry of the SAME bill returns it (idempotent), a new bill is refused
          expect((await api('post', '/orders/checkout', C, sale(ids[rs.indexOf(ok)])).expect(201)).body.id).toBe(ok.body.id);
          await api('post', '/orders/checkout', C, sale(randomUUID())).expect(409);
        } finally {
          await db.$disconnect();
        }
      });

      it('POS "พักบิล" saves to the order even when someone else picks it (this machine has the bill); a cancelled order = ONLINE_ORDER_GONE at checkout (docs/pos-stale-build-and-online-hold.md)', async () => {
        const o = await place('pos-hold', 'DELIVERY');
        // the picker (staff.two) claims it by accepting
        await api('post', `/online-shop/orders/${o.id}/accept`, staff.two.token, { deliveryFee: 30 }).expect(201);
        const here = 'e2e-hold-terminal';
        await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: here }).expect(201);
        const items = [{ productId: shop.p1.id, unitId: null, quantity: 3 }];
        // the plain edit is the picker's (claim) ...
        await api('patch', `/online-shop/orders/${o.id}`, C, { items, usePriceLevel: false }).expect(409);
        // ... the hold from the machine that opened the bill is not
        await api('post', `/online-shop/orders/${o.id}/pos-hold`, C, { terminalId: 'e2e-somewhere-else', items }).expect(409);
        const held = (await api('post', `/online-shop/orders/${o.id}/pos-hold`, C, { terminalId: here, items, deliveryFee: 30 }).expect(201)).body;
        expect(held.items.map((i: any) => Number(i.quantity))).toEqual([3]);
        expect(held.claim).toMatchObject({ userId: staff.two.id }); // the picker keeps the claim
        // without a terminal it is the normal edit (claim rules)
        await api('post', `/online-shop/orders/${o.id}/pos-hold`, C, { items }).expect(409);

        // cancelled while a copy waits at a POS: checkout says ONLINE_ORDER_GONE (the POS offers a normal bill)
        const c = await place('pos-gone');
        await api('post', `/online-shop/orders/${c.id}/accept`, C, {}).expect(201);
        const pos = (await api('post', `/online-shop/orders/${c.id}/pos`, C, { terminalId: here }).expect(201)).body;
        await api('post', `/online-shop/orders/${c.id}/reject`, C, { reason: 'ลูกค้ายกเลิก' }).expect(201); // C accepted it: C holds the claim
        const db = new PrismaClient();
        try {
          let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
          if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: here }).expect(201)).body.shift;
          const gone = await api('post', '/orders/checkout', C, {
            clientOrderId: randomUUID(), shiftId: open!.id, onlineOrderId: c.id,
            items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })),
            payments: [{ method: 'CASH', amount: pos.lines.reduce((t: number, l: any) => t + l.quantity * l.unitPrice, 0) }],
          });
          expect(gone.status).toBe(400);
          expect(gone.body).toMatchObject({ code: 'ONLINE_ORDER_GONE' });
          expect(gone.body.message).toContain('ยกเลิก');
        } finally {
          await db.$disconnect();
        }
      });

      describe('picking is for the picker, payment for every cashier (owner 2026-11-17)', () => {
        it('A claims and picks; B cannot edit / print / mark picked but CAN open the bill and pay; double checkout -> one bill', async () => {
          const A1 = staff.two;
          const B = C; // cashier1
          const t = (await pub('post', '/session', undefined, { dev: { id: 'pick-pay' } }).expect(201)).body.token;
          const o = (await pub('post', '/orders', t, { contactName: 'ลูกค้า pick-pay', contactPhone: '0833333333', fulfillment: 'DELIVERY', address: '1 ถนนจัดของ', items: [{ productId: shop.p1.id, unitId: null, quantity: 2 }] }).expect(201)).body;
          // NEW: "จัดของเสร็จ" needs an accepted order
          await api('post', `/online-shop/orders/${o.id}/picked`, A1.token).expect(400);
          expect((await api('post', `/online-shop/orders/${o.id}/accept`, A1.token, { deliveryFee: 40 }).expect(201)).body).toMatchObject({ status: 'ACCEPTED', claim: { userId: A1.id }, picked: null });
          await api('post', `/online-shop/orders/${o.id}/picking-slip`, A1.token).expect(201);
          // B: picking actions refused
          await api('patch', `/online-shop/orders/${o.id}`, B, { items: [{ productId: shop.p1.id, unitId: null, quantity: 3 }] }).expect(409);
          await api('patch', `/online-shop/orders/${o.id}`, B, { deliveryFee: 10 }).expect(409);
          await api('post', `/online-shop/orders/${o.id}/picking-slip`, B).expect(409);
          await api('post', `/online-shop/orders/${o.id}/picked`, B).expect(409);
          await api('post', `/online-shop/orders/${o.id}/reject`, B, { reason: 'ไม่' }).expect(409);
          // B: the payable list shows the order (not picked yet, held by A)
          const row = (await api('get', '/online-shop/orders?status=payable&limit=100', B).expect(200)).body.data.find((r: any) => r.id === o.id);
          expect(row).toMatchObject({ claim: { userId: A1.id }, picked: null });
          // A: "จัดของเสร็จ" -> READY, picker recorded, claim ended
          const picked = (await api('post', `/online-shop/orders/${o.id}/picked`, A1.token).expect(201)).body;
          expect(picked).toMatchObject({ status: 'READY', claim: null, picked: { userId: A1.id, name: A1.name }, nextStatuses: ['DONE', 'CANCELLED'] });
          expect(new Date(picked.picked.at).getTime()).toBeGreaterThan(Date.now() - 60000);
          await api('post', `/online-shop/orders/${o.id}/picked`, A1.token).expect(400); // already READY
          const listed = (await api('get', '/online-shop/orders?status=READY&limit=100', B).expect(200)).body.data.find((r: any) => r.id === o.id);
          expect(listed).toMatchObject({ status: 'READY', picked: { name: A1.name } });

          // B opens it as a bill and pays (twice at once: one bill)
          const db = new PrismaClient();
          try {
            let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
            if (!open) open = (await api('post', '/shifts/open', B, { startingCash: 500, terminalId: 'e2e-online' }).expect(201)).body.shift;
            const here = open!.terminalId || 'e2e-online';
            const pos = (await api('post', `/online-shop/orders/${o.id}/pos`, B, { terminalId: here }).expect(201)).body;
            expect(pos).toMatchObject({ fulfillment: 'DELIVERY', picked: { userId: A1.id }, claim: null });
            expect(pos.lines.map((l: any) => l.unitPrice * l.quantity).reduce((a: number, b: number) => a + b, 0)).toBe(o.subtotal + 40);
            const sale = (clientOrderId: string) => ({
              clientOrderId, orderNumber: `ORD-E2P${clientOrderId.slice(0, 8)}`, shiftId: open!.id, onlineOrderId: o.id,
              items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })),
              payments: [{ method: 'CASH', amount: o.subtotal + 40 }],
            });
            const ids = [randomUUID(), randomUUID()];
            const rs = await Promise.all(ids.map((id) => api('post', '/orders/checkout', B, sale(id))));
            expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
            const ok = rs.find((r) => r.status === 201)!;
            expect(await db.order.count({ where: { clientOrderId: { in: ids } } })).toBe(1);
            // the payment closes the delivery order too (owner 2027-01-02, docs/online-orders-accept-then-pay.md); it
            // does not claim it
            const paid = (await api('get', `/online-shop/orders/${o.id}`, A1.token).expect(200)).body;
            expect(paid).toMatchObject({ status: 'DONE', posOrder: { id: ok.body.id }, claim: null, picked: { userId: A1.id } });
            expect(paid.paidAt).toBeTruthy();
            // edits after payment stay impossible, for everyone
            await api('patch', `/online-shop/orders/${o.id}`, A1.token, { note: 'x' }).expect(400);
            await api('patch', `/online-shop/orders/${o.id}`, B, { note: 'x' }).expect(400);
            // idempotent retry returns the bill
            expect((await api('post', '/orders/checkout', B, sale(ids[rs.indexOf(ok)])).expect(201)).body.id).toBe(ok.body.id);
            // no delivery steps after it: the order is done
            await api('post', `/online-shop/orders/${o.id}/status`, B, { status: 'DELIVERING' }).expect(400);
          } finally {
            await db.$disconnect();
          }
        });

        it('B may pay before picking (QR right after acceptance); the pickup order is then done; READY item edits send it back to picking', async () => {
          const A1 = staff.two;
          const t = (await pub('post', '/session', undefined, { dev: { id: 'pay-first' } }).expect(201)).body.token;
          const place2 = async () => (await pub('post', '/orders', t, { contactName: 'ลูกค้า pay-first', contactPhone: '0844444444', fulfillment: 'PICKUP', items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] }).expect(201)).body;
          const o = await place2();
          await api('post', `/online-shop/orders/${o.id}/accept`, A1.token, {}).expect(201);
          const db = new PrismaClient();
          try {
            let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
            if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-online' }).expect(201)).body.shift;
            const pos = (await api('post', `/online-shop/orders/${o.id}/pos`, C, { terminalId: open!.terminalId || 'e2e-online' }).expect(201)).body;
            expect(pos).toMatchObject({ picked: null, claim: { userId: A1.id } });
            await api('post', '/orders/checkout', C, {
              clientOrderId: randomUUID(), shiftId: open!.id, onlineOrderId: o.id,
              items: pos.lines.map((l: any) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor })),
              payments: [{ method: 'CASH', amount: o.subtotal }],
            }).expect(201);
            expect((await api('get', `/online-shop/orders/${o.id}`, C).expect(200)).body).toMatchObject({ status: 'DONE', claim: null, picked: null });
          } finally {
            await db.$disconnect();
          }
          // READY + items edited: back to picking (ACCEPTED, picker cleared, the editor holds it)
          const o2 = await place2();
          await api('post', `/online-shop/orders/${o2.id}/accept`, A1.token, {}).expect(201);
          await api('post', `/online-shop/orders/${o2.id}/picked`, A1.token).expect(201);
          expect((await api('patch', `/online-shop/orders/${o2.id}`, C, { note: 'โทรก่อน' }).expect(200)).body).toMatchObject({ status: 'READY', claim: { userId: me } });
          await api('post', `/online-shop/orders/${o2.id}/release`, C).expect(201);
          const edited = (await api('patch', `/online-shop/orders/${o2.id}`, A1.token, { items: [{ productId: shop.p1.id, unitId: null, quantity: 2 }] }).expect(200)).body;
          expect(edited).toMatchObject({ status: 'ACCEPTED', picked: null, claim: { userId: A1.id } });
          await api('post', `/online-shop/orders/${o2.id}/reject`, A1.token, { reason: 'ทดสอบ' }).expect(201);
        });
      });
    });

    it('customer may cancel only while new; open-order limit', async () => {
      const t = (await pub('post', '/session', undefined, { dev: { id: 'canceller' } }).expect(201)).body.token;
      const body = { contactName: 'ยกเลิก', contactPhone: '0811111111', fulfillment: 'PICKUP', items: [{ productId: shop.p1.id, unitId: null, quantity: 1 }] };
      const o = (await pub('post', '/orders', t, body).expect(201)).body;
      expect((await pub('post', `/orders/${o.id}/cancel`, t).expect(201)).body.status).toBe('CANCELLED');
      await pub('post', `/orders/${o.id}/cancel`, t).expect(400);
      for (let i = 0; i < 5; i++) await pub('post', '/orders', t, body).expect(201);
      await pub('post', '/orders', t, body).expect(429); // 6 per 10 minutes per LINE account
    });
  });

  describe('staff remote access through Cloudflare Access (owner 2026-12-04, docs/staff-remote-access.md)', () => {
    let fake: FakeAccess;
    let restore: () => void = () => undefined;
    beforeAll(async () => { fake = await startFakeAccess(); });
    afterAll(async () => { restore(); await fake?.close(); });
    const remote = (method: 'get' | 'post', path: string, opts: { jwt?: string; token?: string; host?: string; headers?: Record<string, string> } = {}) => {
      const r = (http as any)[method]('/api' + path)
        .set('Host', opts.host || FAKE_STAFF_HOST)
        .set('cf-ray', '8f00bb-SIN')
        .set('cf-connecting-ip', '203.0.113.77');
      if (opts.jwt) r.set('cf-access-jwt-assertion', opts.jwt);
      if (opts.token) r.set('Authorization', 'Bearer ' + opts.token);
      for (const [k, v] of Object.entries(opts.headers || {})) r.set(k, v);
      return r;
    };

    it('feature off (STAFF_REMOTE_HOST empty): the staff host is just Cloudflare traffic = shop rule, LAN unchanged', async () => {
      restore = withEnv({ STAFF_REMOTE_HOST: undefined, CF_ACCESS_TEAM_DOMAIN: fake.env.CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD: fake.env.CF_ACCESS_AUD, CF_ACCESS_CERTS_URL: fake.certsUrl });
      await remote('get', '/products', { jwt: fake.sign(), token: A }).expect(404);
      await remote('post', '/auth/login', { jwt: fake.sign() }).send({ username: 'admin', password: 'Admin@test99' }).expect(404);
      await remote('get', '/public/shop/config', { jwt: fake.sign() }).expect(200);
      await api('get', '/products?limit=1', A).expect(200);
      expect(fake.calls()).toBe(0); // nothing was verified: the feature is off
      restore();
    });

    it('staff host without a valid Access JWT: 403 on every path (bad aud / iss / expired / wrong key / alg none / tampered)', async () => {
      restore = withEnv({ ...fake.env, SHOP_PUBLIC_HOST: 'shop.example.com' });
      const now = Math.floor(Date.now() / 1000);
      const [h, , s] = fake.sign().split('.');
      const tampered = `${h}.${Buffer.from(JSON.stringify({ aud: [fake.env.CF_ACCESS_AUD], email: 'x@example.com', exp: now + 999, iss: `https://${fake.env.CF_ACCESS_TEAM_DOMAIN}.cloudflareaccess.com` })).toString('base64url')}.${s}`;
      const unsigned = `${Buffer.from('{"alg":"none","kid":"e2e-k1"}').toString('base64url')}.${fake.sign().split('.')[1]}.`;
      const bad = [undefined, 'not-a-jwt', tampered, unsigned, fake.sign({ aud: ['f'.repeat(64)] }), fake.sign({ iss: 'https://evil.cloudflareaccess.com' }), fake.sign({ exp: now - 600 }), fake.sign({ nbf: now + 600 }), fake.sign({}, { key: fake.otherKey }), fake.sign({}, { kid: 'other-kid' })];
      for (const jwt of bad) {
        for (const path of ['/products', '/auth/me', '/events/stream', '/public/shop/config']) {
          const r = await remote('get', path, { jwt, token: A });
          expect([String(jwt).slice(0, 16), path, r.status]).toEqual([String(jwt).slice(0, 16), path, 403]);
        }
        await remote('post', '/auth/login', { jwt }).send({ username: 'admin', password: 'Admin@test99' }).expect(403);
      }
      // the JWT also via cookie: a bad cookie is still refused
      await remote('get', '/products', { token: A, headers: { cookie: `CF_Authorization=${fake.sign({ exp: now - 600 })}` } }).expect(403);
      await (http as any).get('/api/auth/default-pin').set('Host', FAKE_STAFF_HOST).expect(403); // plain Host, no Cloudflare headers
      // misconfigured (AUD missing): every staff request refused, even with a token that would be fine
      const back = withEnv({ CF_ACCESS_AUD: '' });
      try { await remote('get', '/products', { jwt: fake.sign(), token: A }).expect(403); } finally { back(); }
    });

    it('valid Access JWT: the full API works, logins are audited as remote, the monitor sees the visitor address', async () => {
      const jwt = fake.sign({ email: 'Owner@Example.com' });
      const login = await remote('post', '/auth/login', { jwt }).send({ username: 'admin', password: 'Admin@test99' }).expect(201);
      const RA = login.body.access_token;
      await remote('get', '/products?limit=1', { jwt, token: RA }).expect(200);
      await remote('get', '/auth/me', { jwt, token: RA }).expect(200);
      await remote('get', '/products?limit=1', { token: RA, headers: { cookie: `a=1; CF_Authorization=${jwt}` } }).expect(200);
      // the app's own login is still required behind Access
      await remote('get', '/products?limit=1', { jwt }).expect(401);
      const db = new PrismaClient();
      try {
        const audit = await db.auditLog.findFirst({ where: { action: 'LOGIN_REMOTE' }, orderBy: { createdAt: 'desc' } });
        expect(audit?.details).toMatchObject({ method: 'password', via: 'remote', host: FAKE_STAFF_HOST, accessEmail: 'owner@example.com', ip: '203.0.113.77' });
      } finally {
        await db.$disconnect();
      }
      await remote('post', '/server-control/ping', { jwt, token: RA }).send({ terminalId: 'e2e-remote-phone', terminalName: 'มือถือนอกร้าน' }).expect(201);
      const tele = (await api('get', '/server-control/telemetry', A).expect(200)).body;
      expect(JSON.stringify(tele)).toContain('203.0.113.77');
      // exports still need the manager PIN token (no token -> refused)
      await remote('post', '/exports/products', { jwt, token: RA }).send({ filters: {} }).expect(403);
      // the shop host keeps its exact allow list
      await (http as any).get('/api/products').set('Host', 'shop.example.com').set('cf-access-jwt-assertion', jwt).set('Authorization', 'Bearer ' + A).expect(404);
      await (http as any).get('/api/public/shop/config').set('Host', 'shop.example.com').expect(200);
      // a spoofed host through Cloudflare with a valid JWT keeps the shop-only rule
      await remote('get', '/products?limit=1', { jwt, token: RA, host: 'evil.example.com' }).expect(404);
      // the shop gateway mark always wins over the staff host
      await remote('get', '/products?limit=1', { jwt, token: RA, headers: { 'x-purim-public': '1' } }).expect(404);
      // LAN unchanged
      await api('get', '/products?limit=1', A).expect(200);
    });

    it('Google login (owner 2026-12-22, docs/google-login.md): the verified Access e-mail signs in as the linked user; LAN and unlinked e-mails refused', async () => {
      // link: cleaned, unique, cleared with ''; listed for the admin; bad addresses refused
      const u = (await api('post', '/auth/register', A, { username: 'gmail_cashier', password: 'Cashier@test99', fullName: 'แคชเชียร์ Gmail', role: 'CASHIER', googleEmail: ' Somchai.Shop@Gmail.com ' }).expect(201)).body;
      expect(u.googleEmail).toBe('somchai.shop@gmail.com');
      await api('post', '/auth/register', A, { username: 'gmail_dup', password: 'Cashier@test99', fullName: 'ซ้ำ', googleEmail: 'somchai.shop@gmail.com' }).expect(400);
      await api('patch', `/auth/users/${u.id}`, A, { googleEmail: 'not-an-email' }).expect(400);
      const admin = (await api('get', '/auth/users', A).expect(200)).body.find((x: any) => x.username === 'admin');
      await api('patch', `/auth/users/${admin.id}`, A, { googleEmail: 'SOMCHAI.shop@gmail.com' }).expect(400); // taken
      expect((await api('get', '/auth/users', A).expect(200)).body.find((x: any) => x.id === u.id).googleEmail).toBe('somchai.shop@gmail.com');

      // LAN (no Access JWT): no identity, Google login refused
      expect((await (http as any).get('/api/auth/remote-identity').expect(200)).body).toEqual({ remote: false, email: null, user: null });
      await (http as any).post('/api/auth/login-google').send({ email: 'somchai.shop@gmail.com' }).expect(401);

      // remote with the linked e-mail: the login page learns who, and the login gives the user's own token
      const jwt = fake.sign({ email: 'Somchai.Shop@gmail.com' });
      expect((await remote('get', '/auth/remote-identity', { jwt }).expect(200)).body).toEqual({ remote: true, email: 'somchai.shop@gmail.com', user: { username: 'gmail_cashier', fullName: 'แคชเชียร์ Gmail' } });
      const login = (await remote('post', '/auth/login-google', { jwt }).send({ email: 'admin@example.com' }).expect(201)).body;
      expect(login.user).toMatchObject({ username: 'gmail_cashier', role: 'CASHIER' });
      expect(login.user.password).toBeUndefined();
      expect(login.user.pinCode).toBeUndefined();
      expect((await remote('get', '/auth/me', { jwt, token: login.access_token }).expect(200)).body.username).toBe('gmail_cashier');
      // a cashier's permissions still apply (admin-only route refused)
      await remote('get', '/auth/users', { jwt, token: login.access_token }).expect(403);
      const db = new PrismaClient();
      try {
        const audit = await db.auditLog.findFirst({ where: { action: 'LOGIN_REMOTE', userId: u.id }, orderBy: { createdAt: 'desc' } });
        expect(audit?.details).toMatchObject({ method: 'google', via: 'remote', accessEmail: 'somchai.shop@gmail.com' });
      } finally {
        await db.$disconnect();
      }

      // an e-mail not linked: identity without a user, login refused with the reason
      const other = fake.sign({ email: 'stranger@gmail.com' });
      expect((await remote('get', '/auth/remote-identity', { jwt: other }).expect(200)).body).toEqual({ remote: true, email: 'stranger@gmail.com', user: null });
      const refused = await remote('post', '/auth/login-google', { jwt: other }).expect(401);
      expect(JSON.stringify(refused.body)).toContain('ยังไม่ได้ผูกกับผู้ใช้ของร้าน');
      // suspended user: refused and not offered
      await api('patch', `/auth/users/${u.id}/toggle-active`, A).expect(200);
      expect((await remote('get', '/auth/remote-identity', { jwt }).expect(200)).body.user).toBeNull();
      await remote('post', '/auth/login-google', { jwt }).expect(401);
      // the old token was revoked with the suspension
      await remote('get', '/auth/me', { jwt, token: login.access_token }).expect(401);
      // unlinking ('') frees the address
      await api('patch', `/auth/users/${u.id}`, A, { googleEmail: '' }).expect(200);
      await api('patch', `/auth/users/${admin.id}`, A, { googleEmail: 'somchai.shop@gmail.com' }).expect(200);
      await api('patch', `/auth/users/${admin.id}`, A, { googleEmail: null }).expect(200);
    });

    it('remote PIN attempts are counted per Access e-mail, never with the shop LAN (LAN PIN lock from "security" does not apply)', async () => {
      const jwt = fake.sign({ email: 'pin-tester@example.com' });
      // the LAN PIN counter is locked by the security test above; remote PIN login is separate
      await api('post', '/auth/login-pin', undefined, { pin: '8264' }).expect(429);
      await remote('post', '/auth/login-pin', { jwt }).send({ pin: '8264' }).expect(201);
      for (let i = 0; i < 5; i++) await remote('post', '/auth/login-pin', { jwt }).send({ pin: String(9980 + i) }).expect(401);
      await remote('post', '/auth/login-pin', { jwt }).send({ pin: '8264' }).expect(429);
      // a new address does not reset it (same Access identity)
      await remote('post', '/auth/login-pin', { jwt, headers: { 'cf-connecting-ip': '198.51.100.9' } }).send({ pin: '8264' }).expect(429);
      // another person (another Access e-mail) is not locked out
      await remote('post', '/auth/login-pin', { jwt: fake.sign({ email: 'other@example.com' }) }).send({ pin: '8264' }).expect(201);
    });

    it('CF_ACCESS_ALLOWED_EMAILS: only listed e-mails get in', async () => {
      const back = withEnv({ CF_ACCESS_ALLOWED_EMAILS: 'owner@example.com,staff@example.com' });
      try {
        await remote('get', '/auth/default-pin', { jwt: fake.sign({ email: 'STAFF@example.com' }) }).expect(401); // passed Access, then the app's own auth
        await remote('get', '/auth/default-pin', { jwt: fake.sign({ email: 'stranger@example.com' }) }).expect(403);
        await remote('get', '/auth/default-pin', { jwt: fake.sign({ email: undefined }) }).expect(403);
      } finally {
        back();
      }
      restore();
    });
  });

  describe('bank account delete (docs/bank-account-delete.md)', () => {
    it('never used = deleted; used = "เลิกใช้" (kept, not default, balance must be 0); กลับมาใช้; cashier 403', async () => {
      const banks = async () => (await api('get', '/bank-accounts', A).expect(200)).body as any[];
      const originalDefault = (await banks()).find((b) => b.isDefault);
      const unused = (await api('post', '/bank-accounts', A, { bankName: 'กรุงไทย', accountName: 'ร้าน E2E ลบ', accountNumber: '555-0-00001-1' }).expect(201)).body;
      expect((await banks()).find((b) => b.id === unused.id).isActive).toBe(true);
      await api('delete', `/bank-accounts/${unused.id}`, C).expect(403);
      expect((await api('delete', `/bank-accounts/${unused.id}`, A).expect(200)).body).toMatchObject({ deleted: true, retired: false });
      expect((await banks()).some((b) => b.id === unused.id)).toBe(false);

      const used = (await api('post', '/bank-accounts', A, { bankName: 'ออมสิน', accountName: 'ร้าน E2E เลิกใช้', accountNumber: '555-0-00002-2', isDefault: true }).expect(201)).body;
      const money = ((await api('get', '/finance/accounts', A).expect(200)).body as any[]).find((a) => a.bankAccountId === used.id);
      await api('post', `/finance/accounts/${money.id}/opening`, A, { clientId: randomUUID(), amount: 500 }).expect(201);
      // money still in it: refused, nothing changes
      expect((await api('delete', `/bank-accounts/${used.id}`, A).expect(400)).body.message).toContain('ยอดคงเหลือ');
      expect((await banks()).find((b) => b.id === used.id)).toMatchObject({ isActive: true, isDefault: true });
      await api('post', `/finance/accounts/${money.id}/adjust`, A, { clientId: randomUUID(), actualBalance: 0, reason: 'ปิดบัญชีที่ธนาคารแล้ว' }).expect(201);
      expect((await api('delete', `/bank-accounts/${used.id}`, A).expect(200)).body).toMatchObject({ deleted: false, retired: true });
      const after = await banks();
      expect(after.find((b) => b.id === used.id)).toMatchObject({ isActive: false, isDefault: false }); // kept for old records
      expect(after.filter((b) => b.isDefault && b.isActive)).toHaveLength(1); // the default moved to an active account
      expect(((await api('get', '/finance/accounts', A)).body as any[]).find((a) => a.id === money.id).isActive).toBe(false);
      expect((await api('patch', `/bank-accounts/${used.id}/set-default`, A).expect(400)).body.message).toContain('เลิกใช้');
      expect((await api('delete', `/bank-accounts/${used.id}`, A).expect(200)).body.retired).toBe(true); // again: no change
      await api('patch', `/bank-accounts/${used.id}/reactivate`, C).expect(403);
      expect((await api('patch', `/bank-accounts/${used.id}/reactivate`, A).expect(200)).body.isActive).toBe(true);
      expect((await banks()).find((b) => b.id === used.id).isActive).toBe(true);
      // leave it retired, the original default back
      await api('delete', `/bank-accounts/${used.id}`, A).expect(200);
      if (originalDefault) await api('patch', `/bank-accounts/${originalDefault.id}/set-default`, A).expect(200);
    });
  });

  describe('bank account PromptPay ID (QR with the amount locked)', () => {
    it('stores a validated ID, rejects bad ones, clears it, cashier cannot set it', async () => {
      const created = (await api('post', '/bank-accounts', A, { bankName: 'พร้อมเพย์ (PromptPay)', accountName: 'ร้าน E2E', accountNumber: '999-0-00001-1', promptpayType: 'MOBILE', promptpayId: '081-234-5678' }).expect(201)).body;
      expect(created.promptpayType).toBe('MOBILE');
      expect(created.promptpayId).toBe('0812345678');
      const listed = (await api('get', '/bank-accounts', C).expect(200)).body.find((b: any) => b.id === created.id);
      expect(listed).toMatchObject({ promptpayType: 'MOBILE', promptpayId: '0812345678' });

      // 13-digit ID with a wrong check digit, wrong length, unknown type, half a pair
      await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: 'NATIONAL_ID', promptpayId: '1234567890122' }).expect(400);
      await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: 'EWALLET', promptpayId: '12345' }).expect(400);
      await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: 'BANK', promptpayId: '0812345678' }).expect(400);
      await api('patch', `/bank-accounts/${created.id}`, A, { promptpayId: '0812345678' }).expect(400);
      await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: 'MOBILE', promptpayId: '0212345678' }).expect(400);
      expect((await api('get', '/bank-accounts', A)).body.find((b: any) => b.id === created.id).promptpayId).toBe('0812345678');

      const tax = (await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: 'NATIONAL_ID', promptpayId: '0-1055-36092-64-1' }).expect(200)).body;
      expect(tax).toMatchObject({ promptpayType: 'NATIONAL_ID', promptpayId: '0105536092641' });
      // other fields can change without touching the ID
      expect((await api('patch', `/bank-accounts/${created.id}`, A, { accountName: 'ร้าน E2E 2' }).expect(200)).body.promptpayId).toBe('0105536092641');

      await api('patch', `/bank-accounts/${created.id}`, C, { promptpayType: 'MOBILE', promptpayId: '0812345678' }).expect(403);

      const cleared = (await api('patch', `/bank-accounts/${created.id}`, A, { promptpayType: null, promptpayId: '' }).expect(200)).body;
      expect(cleared.promptpayType).toBeNull();
      expect(cleared.promptpayId).toBeNull();

      // the table keeps the pair together even outside the API
      const db = new PrismaClient();
      try {
        await expect(db.$executeRawUnsafe(`UPDATE bank_accounts SET promptpay_id = '0812345678' WHERE id = $1`, created.id)).rejects.toThrow();
      } finally {
        await db.$disconnect();
      }
      await api('delete', `/bank-accounts/${created.id}`, A).expect(200);
    });
  });

  describe('product code (SKU): typed by the user on create / edit, blank = generated (owner, Round B)', () => {
    const EAN = /^200\d{10}$/;
    const get = async (id: string) => (await api('get', `/products/${id}`, A).expect(200)).body;

    it('create keeps a typed SKU (trimmed); blank / missing -> generated internal EAN-13; duplicates of any SKU / barcode = 409', async () => {
      const a = (await api('post', '/products', A, { name: 'SKU ระบบ ก', sku: '  MY-OWN-CODE  ', basePrice: 10, priceLevel1: 10, unit: 'ชิ้น' }).expect(201)).body;
      expect(a.sku).toBe('MY-OWN-CODE');
      const b = (await api('post', '/products', A, { name: 'SKU ระบบ ข', basePrice: 10, priceLevel1: 10, unit: 'ชิ้น', barcodes: ['8859999000035'], packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, barcode: 'PACK-SKU-B' }] }).expect(201)).body;
      const c = (await api('post', '/products', A, { name: 'SKU ระบบ ค', sku: '   ', basePrice: 1 }).expect(201)).body;
      for (const p of [b, c]) expect(p.sku).toMatch(EAN);
      expect(b.sku).not.toBe(c.sku);
      const digits = b.sku.split('').map(Number);
      const sum = digits.slice(0, 12).reduce((t: number, d: number, i: number) => t + d * (i % 2 === 0 ? 1 : 3), 0);
      expect((10 - (sum % 10)) % 10).toBe(digits[12]);
      // unique against another product's SKU, barcode and pack barcode
      for (const sku of ['MY-OWN-CODE', '8859999000035', 'PACK-SKU-B']) {
        const r = await api('post', '/products', A, { name: 'SKU ซ้ำ', sku, basePrice: 1 }).expect(409);
        expect(String(r.body.message)).toContain(sku);
      }
      // nor one of its own barcodes
      await api('post', '/products', A, { name: 'SKU ซ้ำตัวเอง', sku: '8859999000042', basePrice: 1, barcodes: ['8859999000042'] }).expect(409);
      await api('post', '/products', A, { name: 'SKU ยาว', sku: 'X'.repeat(65), basePrice: 1 }).expect(400);
      state.skuA = a;
      state.skuB = b;
    });

    it('PATCH renames to a free SKU; blank keeps the stored one; a taken one = 409 and nothing is saved', async () => {
      const a = state.skuA;
      const b = state.skuB;
      for (const sku of [b.sku, '8859999000035', 'PACK-SKU-B']) {
        await api('patch', `/products/${a.id}`, A, { name: 'SKU ระบบ ก (แก้)', sku }).expect(409);
      }
      expect(await get(a.id)).toMatchObject({ sku: 'MY-OWN-CODE', name: 'SKU ระบบ ก' }); // refused request saved nothing
      await api('patch', `/products/${a.id}`, A, { name: 'SKU ระบบ ก (แก้)', sku: '' }).expect(200);
      expect(await get(a.id)).toMatchObject({ sku: 'MY-OWN-CODE', name: 'SKU ระบบ ก (แก้)' });
      await api('patch', `/products/${a.id}`, A, { sku: ' NEW-CODE-A ' }).expect(200);
      await api('patch', `/products/${a.id}`, A, { priceLevel1: 12 }).expect(200);
      expect(await get(a.id)).toMatchObject({ sku: 'NEW-CODE-A', priceLevel1: '12' });
      // the old code is free again; the scan lookup follows the new code
      expect((await api('get', '/products/barcode/NEW-CODE-A', A).expect(200)).body.id).toBe(a.id);
      // a cashier cannot edit products at all
      await api('patch', `/products/${a.id}`, C, { sku: 'X' }).expect(403);
      state.skuA = await get(a.id);
    });

    it('import: match id -> SKU -> barcode; a row matched by id renames the SKU, one matched by barcode keeps it', async () => {
      const a = state.skuA;
      const withBc = (await api('post', '/products', A, { name: 'SKU นำเข้า บาร์โค้ด', basePrice: 5, priceLevel1: 5, unit: 'ชิ้น', barcodes: ['8859999000011'] }).expect(201)).body;
      const before = (await api('get', '/products', A).expect(200)).body.length;
      const res = (await api('post', '/products/bulk-upsert', A, { products: [
        { id: a.id, sku: 'RENAMED-BY-ID', name: 'SKU ระบบ ก (ไฟล์)', priceLevel1: 13 }, // matched by id, other SKU -> renamed
        { sku: 'RENAMED-BY-BC', barcode: '8859999000011', priceLevel1: 6 }, // matched by barcode, other SKU -> kept
        { sku: 'RENAMED-BY-ID', priceLevel2: 11 }, // matched by the (new) SKU
        { sku: 'FILE-NEW-1', name: 'SKU ใหม่จากไฟล์', priceLevel1: 20 }, // new, file SKU kept
        { barcode: '8859999000028', name: 'SKU ใหม่ไม่มีรหัส', priceLevel1: 30 }, // new, no SKU -> generated
      ] }).expect(201)).body;
      expect(res).toMatchObject({ created: 2, updated: 3, skuKept: 1, skuRenamed: 1 });
      expect(await get(a.id)).toMatchObject({ sku: 'RENAMED-BY-ID', name: 'SKU ระบบ ก (ไฟล์)', priceLevel1: '13', priceLevel2: '11' });
      expect(await get(withBc.id)).toMatchObject({ sku: withBc.sku, priceLevel1: '6' });
      const list = (await api('get', '/products', A).expect(200)).body as any[];
      expect(list).toHaveLength(before + 2);
      expect(list.some((p) => p.sku === 'RENAMED-BY-BC')).toBe(false);
      expect(list.find((p) => p.name === 'SKU ใหม่จากไฟล์').sku).toBe('FILE-NEW-1');
      expect(list.find((p) => p.name === 'SKU ใหม่ไม่มีรหัส').sku).toMatch(EAN);
      // a rename by id onto another product's code is refused (whole file, nothing saved)
      await api('post', '/products/bulk-upsert', A, { products: [{ id: a.id, sku: 'FILE-NEW-1', priceLevel1: 99 }] }).expect(409);
      expect((await get(a.id)).priceLevel1).toBe('13');
      // round trip: the exported rows (id + SKU) import back as updates, nothing new
      const exported = list.filter((p) => p.name.startsWith('SKU ')).map((p) => ({ id: p.id, sku: p.sku, name: p.name, priceLevel1: p.priceLevel1 }));
      const again = (await api('post', '/products/bulk-upsert', A, { products: exported }).expect(201)).body;
      expect(again).toMatchObject({ created: 0, updated: exported.length, skuKept: 0, skuRenamed: 0 });
      // the same file without the id column matches by SKU
      const bySku = (await api('post', '/products/bulk-upsert', A, { products: exported.map(({ id: _id, ...r }) => r) }).expect(201)).body;
      expect(bySku).toMatchObject({ created: 0, updated: exported.length });
      expect((await api('get', '/products', A).expect(200)).body).toHaveLength(before + 2);
    });

    it('search by SKU still finds the product (list page, lookup)', async () => {
      const a = state.skuB; // generated EAN-13 (skuA was renamed above)
      const page = (await api('get', `/products/page?page=1&limit=5&q=${a.sku}`, A).expect(200)).body;
      expect(page.data.map((p: any) => p.id)).toEqual([a.id]);
      const part = (await api('get', `/products/page?page=1&limit=5&q=${a.sku.slice(3, 10)}`, A).expect(200)).body;
      expect(part.data.map((p: any) => p.id)).toContain(a.id);
      const lk = (await api('get', `/products/lookup?q=${encodeURIComponent(a.sku)}`, A).expect(200)).body;
      expect(lk.data[0].id).toBe(a.id);
    });
  });
  describe('document numbers <PP><YYMM>-<NNNN> (round 4, docs/document-numbers.md)', () => {
    const db = new PrismaClient();
    const period = docPeriod(new Date());
    const shape = (prefix: string) => new RegExp(`^${prefix}${period}-\\d{4,}$`);
    let shiftId = '';
    let product: any;
    const sell = (extra: Record<string, unknown> = {}) => api('post', '/orders/checkout', A, {
      clientOrderId: randomUUID(), shiftId, items: [{ productId: product.id, quantity: 1, unitPrice: Number(product.priceLevel1 ?? product.basePrice) }],
      payments: [{ method: 'CASH', amount: Number(product.priceLevel1 ?? product.basePrice) }], ...extra,
    });
    beforeAll(async () => {
      const cur = (await api('get', '/shifts/current', A)).body;
      shiftId = cur?.id || cur?.shift?.id || (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-docno' }).expect(201)).body.shift.id;
      const list = (await api('get', '/products?limit=100', A)).body;
      product = (Array.isArray(list) ? list : list.data).find((p: any) => !p.isBundle && Number(p.priceLevel1 ?? p.basePrice) > 0);
      await api('post', '/inventory/adjust', A, { productId: product.id, type: 'ADD', amount: 500, reason: 'e2e เลขเอกสาร' }).expect(201);
    });
    afterAll(async () => { await db.$disconnect(); });

    it('every document type created by the suite in this month uses its 2-letter prefix + CE YYMM + 4 digits', async () => {
      // documents numbered by the server (fixtures written straight into the database use names like "TRK-R13")
      const newest = async (rows: Promise<any[]>, key: string) => (await rows).map((r) => r[key]).filter((n: string | null) => n && !/^[A-Z]+-/.test(n));
      const checks: [string, Promise<any[]>, string][] = [
        ['IN', db.order.findMany({ where: { orderNumber: { startsWith: 'IN' } }, take: 5 }), 'orderNumber'],
        ['CN', db.orderReturn.findMany({ take: 50, orderBy: { createdAt: 'desc' } }), 'returnNumber'],
        ['RC', db.debtPayment.findMany({ take: 50, orderBy: { createdAt: 'desc' } }), 'receiptNo'],
        ['PV', db.paymentVoucher.findMany({ take: 50, orderBy: { createdAt: 'desc' } }), 'voucherNumber'],
        ['SH', db.shift.findMany({ take: 50, orderBy: { createdAt: 'desc' } }), 'shiftNumber'],
        ['CL', db.customerClaim.findMany({ where: { claimNumber: { startsWith: 'CL2' } }, take: 5 }), 'claimNumber'],
        ['WB', db.onlineOrder.findMany({ take: 50, orderBy: { createdAt: 'desc' } }), 'orderNo'],
      ];
      for (const [prefix, rows, key] of checks) {
        const nos = await newest(rows, key);
        expect({ prefix, any: nos.length > 0 }).toEqual({ prefix, any: true });
        // (some suite sales are dated in earlier months: any YYMM, but this month's form)
        for (const n of nos) expect(n).toMatch(new RegExp(`^${prefix}\\d{4}-\\d{4,}$`));
      }
      // purchase order (generated; a typed number is kept), supplier return, expense
      const sup = (await api('post', '/suppliers', A, { name: 'ผู้จำหน่าย เลขเอกสาร' }).expect(201)).body;
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, items: [{ productId: product.id, quantity: 2, unitCost: 10 }] }).expect(201)).body;
      expect(po.poNumber).toMatch(shape('PO'));
      const typed = (await api('post', '/purchase-orders', A, { supplierId: sup.id, poNumber: 'PO-มือ-001', items: [{ productId: product.id, quantity: 1, unitCost: 10 }] }).expect(201)).body;
      expect(typed.poNumber).toBe('PO-มือ-001');
      const sr = (await api('post', '/supplier-returns', A, { supplierId: sup.id, items: [{ productId: product.id, quantity: 1, unitCost: 10, reason: 'ชำรุด' }], deductStock: false }));
      expect([200, 201]).toContain(sr.status);
      expect(sr.body.returnNumber || sr.body.data?.returnNumber).toMatch(shape('SR'));
      const cat = (await api('get', '/finance/expense-categories', A).expect(200)).body[0];
      const safe = (await api('get', '/finance/accounts', A).expect(200)).body.find((a: any) => a.type === 'CASH_SAFE');
      const ex = await api('post', '/finance/expenses', A, { clientId: randomUUID(), categoryId: cat.id, accountId: safe.id, amount: 1, description: 'e2e เลขเอกสาร' });
      expect([200, 201]).toContain(ex.status);
      expect(ex.body.expenseNumber || ex.body.expense?.expenseNumber).toMatch(shape('EX'));
    });

    it('parallel creates get unique, consecutive numbers (counter row lock)', async () => {
      const made = await Promise.all(Array.from({ length: 12 }, () => sell().expect(201)));
      const nos = made.map((r) => r.body.orderNumber as string).sort();
      expect(new Set(nos).size).toBe(12);
      for (const n of nos) expect(n).toMatch(shape('IN'));
      const seqs = nos.map((n) => Number(n.split('-')[1]));
      expect(seqs.slice(1).map((v, k) => v - seqs[k])).toEqual(Array(11).fill(1));
      // the counter equals the last number given
      const row = await db.documentCounter.findUnique({ where: { docType_period: { docType: 'SALE', period } } });
      expect(row?.lastValue).toBe(Math.max(...seqs));
    });

    it('monthly reset: each month starts at 0001 (helper and a sale dated in an earlier month)', async () => {
      const a = await db.$transaction((tx) => nextDocNumber(tx, 'EXPENSE', { at: '2031-01-31T16:59:00Z' })); // 23:59 31 Jan Bangkok
      const b = await db.$transaction((tx) => nextDocNumber(tx, 'EXPENSE', { at: '2031-01-15T03:00:00Z' }));
      const c = await db.$transaction((tx) => nextDocNumber(tx, 'EXPENSE', { at: '2031-01-31T17:00:00Z' })); // 00:00 1 Feb Bangkok
      expect([a, b, c]).toEqual(['EX3101-0001', 'EX3101-0002', 'EX3102-0001']);
      // a rolled back create gives its number back
      await db.$transaction(async (tx) => { await nextDocNumber(tx, 'EXPENSE', { at: '2031-03-01T05:00:00Z' }); throw new Error('rollback'); }).catch(() => undefined);
      expect(await db.$transaction((tx) => nextDocNumber(tx, 'EXPENSE', { at: '2031-03-01T05:00:00Z' }))).toBe('EX3103-0001');
    });

    it('offline sync: the server gives the number (sale month), ignores a number sent by the terminal, a retry returns the same bill', async () => {
      const clientOrderId = randomUUID();
      const soldAt = '2026-09-30T16:30:00Z'; // 23:30 30 Sep Bangkok, synced later
      // what the outbox sends (order-sync-service payload(): the local "OFFLINE-..." reference is left out)
      const body = { clientOrderId, createdAt: soldAt };
      const first = (await sell(body).expect(201)).body;
      expect(first.orderNumber).toBe('IN2609-0001');
      const again = (await sell(body).expect(201)).body; // terminal resends after a lost answer
      expect(again).toMatchObject({ id: first.id, orderNumber: 'IN2609-0001' });
      // a terminal cannot choose (or duplicate) a number
      const forged = (await sell({ clientOrderId: randomUUID(), createdAt: soldAt, orderNumber: 'IN2609-0001' }).expect(201)).body;
      expect(forged.orderNumber).toBe('IN2609-0002');
      expect(await db.order.count({ where: { orderNumber: 'IN2609-0001' } })).toBe(1);
      // the offline slip's reference (part of clientOrderId) still finds the synced bill
      const found = (await api('get', `/documents/search?q=${clientOrderId.slice(0, 8)}`, A).expect(200)).body;
      expect(found.map((d: any) => d.docNumber)).toContain('IN2609-0001');
    });

    it('old-format numbers stay searchable and sortable next to new ones', async () => {
      const u = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
      await db.order.create({ data: { orderNumber: 'ORD-261000077', userId: u.id, subtotal: 50, totalAmount: 50, status: 'COMPLETED', createdAt: new Date('2026-10-20T05:00:00Z') } });
      for (const q of ['ORD-261000077', '261000077', 'ORD-2610']) {
        const docs = (await api('get', `/documents/search?q=${encodeURIComponent(q)}`, A).expect(200)).body;
        expect({ q, hit: docs.some((d: any) => d.docNumber === 'ORD-261000077') }).toEqual({ q, hit: true });
      }
      const list = (await api('get', '/orders?search=ORD-261000077&limit=5', A).expect(200)).body;
      expect((list.data ?? list).map((o: any) => o.orderNumber)).toContain('ORD-261000077');
      const newOne = (await api('get', '/orders?search=IN2609-0002&limit=5', A).expect(200)).body;
      expect((newOne.data ?? newOne).map((o: any) => o.orderNumber)).toEqual(['IN2609-0002']);
    });
  });

  describe('product names: ชื่อผู้ผลิต, supplier product names / codes, document name mode (docs/product-names.md)', () => {
    const db = new PrismaClient();
    afterAll(async () => { await db.$disconnect(); });
    const pn: Record<string, any> = {};

    it('create + edit save the manufacturer name and the supplier name / code (trimmed, limits)', async () => {
      pn.s1 = (await api('post', '/suppliers', A, { name: 'บริษัท ท่อไทย ซัพพลาย จำกัด' }).expect(201)).body;
      pn.s2 = (await api('post', '/suppliers', A, { name: 'หจก. วัสดุก่อสร้างรุ่งเรือง' }).expect(201)).body;
      const created = (await api('post', '/products', A, {
        name: 'ท่อพีวีซี ชั้น 8.5 ขนาด 1 นิ้ว ตราช้าง', basePrice: 120, priceLevel1: 120, costPrice: 80, unit: 'เส้น',
        manufacturerName: '  SCG   PVC Pipe Class 8.5  1"  ',
        supplierEntries: [
          { supplierId: pn.s1.id, unitCost: 80, supplierProductName: '  ท่อ PVC 8.5 1นิ้ว (ฟ้า) ', supplierSku: ' TT-PV0185 ' },
          { supplierId: pn.s2.id, unitCost: 82, supplierSku: 'RR-5521' },
        ],
      }).expect(201)).body;
      pn.pipe = created;
      const full = (await api('get', `/products/${created.id}`, A).expect(200)).body;
      expect(full.manufacturerName).toBe('SCG PVC Pipe Class 8.5 1"');
      const bySupplier = Object.fromEntries(full.supplierEntries.map((e: any) => [e.supplierId, e]));
      expect(bySupplier[pn.s1.id]).toMatchObject({ supplierProductName: 'ท่อ PVC 8.5 1นิ้ว (ฟ้า)', supplierSku: 'TT-PV0185' });
      expect(bySupplier[pn.s2.id]).toMatchObject({ supplierProductName: '', supplierSku: 'RR-5521' });
      // the catalogue row (POS / product page / export) carries the same names
      const rows = (await api('get', `/products?search=${encodeURIComponent('ท่อพีวีซี ชั้น 8.5')}`, A).expect(200)).body;
      const row = rows.find((r: any) => r.id === created.id);
      expect(row.manufacturerName).toBe('SCG PVC Pipe Class 8.5 1"');
      expect(row.supplierEntries.find((e: any) => e.supplierId === pn.s1.id).supplierProductName).toBe('ท่อ PVC 8.5 1นิ้ว (ฟ้า)');
      // edit: change, then clear (null / blank)
      await api('patch', `/products/${created.id}`, A, { manufacturerName: 'SCG PVC Pipe 8.5 1in' }).expect(200);
      expect((await api('get', `/products/${created.id}`, A)).body.manufacturerName).toBe('SCG PVC Pipe 8.5 1in');
      await api('patch', `/products/${created.id}`, A, { manufacturerName: null }).expect(200);
      expect((await api('get', `/products/${created.id}`, A)).body.manufacturerName).toBeNull();
      await api('patch', `/products/${created.id}`, A, {
        manufacturerName: 'SCG PVC Pipe Class 8.5 1"',
        supplierEntries: [
          { supplierId: pn.s1.id, unitCost: 80, supplierProductName: 'ท่อ PVC 8.5 1นิ้ว (ฟ้า)', supplierSku: 'TT-PV0185' },
          { supplierId: pn.s2.id, unitCost: 82, supplierSku: 'RR-5521', supplierProductName: '   ' },
        ],
      }).expect(200);
      const again = (await api('get', `/products/${created.id}`, A)).body;
      expect(again.supplierEntries.find((e: any) => e.supplierId === pn.s2.id).supplierProductName).toBe('');
      // limits: 200 / 200 / 100 characters
      await api('patch', `/products/${created.id}`, A, { manufacturerName: 'ก'.repeat(201) }).expect(400);
      await api('patch', `/products/${created.id}`, A, { supplierEntries: [{ supplierId: pn.s1.id, supplierSku: 'X'.repeat(101) }] }).expect(400);
      await api('post', '/products', A, { name: 'ยาวเกิน', basePrice: 1, supplierEntries: [{ supplierId: pn.s1.id, supplierProductName: 'ข'.repeat(201) }] }).expect(400);
      expect((await api('get', `/products/${created.id}`, A)).body.manufacturerName).toBe('SCG PVC Pipe Class 8.5 1"');
      // a product with only a manufacturer name, and a plain one, both from supplier 1
      pn.cement = (await api('post', '/products', A, { name: 'ปูนซีเมนต์ผสม ตราเสือ 50 กก.', basePrice: 150, costPrice: 120, manufacturerName: 'TPI Mortar M200 50kg', supplierEntries: [{ supplierId: pn.s1.id, unitCost: 120 }] }).expect(201)).body;
      pn.plain = (await api('post', '/products', A, { name: 'ข้อต่อตรง PVC 1 นิ้ว', basePrice: 15, costPrice: 9, supplierEntries: [{ supplierId: pn.s1.id, unitCost: 9, supplierSku: 'TT-CN01' }] }).expect(201)).body;
    });

    it('import: ชื่อผู้ผลิต column updates / creates; blank keeps it; export -> import round trip changes nothing', async () => {
      const r = (await api('post', '/products/bulk-upsert', A, { products: [
        { rowNo: 2, id: pn.plain.id, name: pn.plain.name, manufacturerName: '  Thai Pipe Coupling 1"  ' },
        { rowNo: 3, sku: 'PN-IMPORT-001', name: 'สายไฟ THW 1x2.5 ตร.มม. ม้วน 100 ม.', unit: 'ม้วน', priceLevel1: 1590, manufacturerName: 'Yazaki THW 1x2.5 sq.mm 100m' },
        { rowNo: 4, id: pn.cement.id, name: pn.cement.name },
      ] }).expect(201)).body;
      expect(r).toMatchObject({ created: 1, updated: 2 });
      expect((await api('get', `/products/${pn.plain.id}`, A)).body.manufacturerName).toBe('Thai Pipe Coupling 1"');
      expect((await api('get', `/products/${pn.cement.id}`, A)).body.manufacturerName).toBe('TPI Mortar M200 50kg'); // blank = unchanged
      const wire = await db.product.findUniqueOrThrow({ where: { sku: 'PN-IMPORT-001' } });
      expect(wire.manufacturerName).toBe('Yazaki THW 1x2.5 sq.mm 100m');
      pn.wire = wire;
      // round trip: what the export reads (catalogue rows) imported back = the same values
      const rows = (await api('get', '/products', A)).body.filter((x: any) => [pn.plain.id, pn.cement.id, wire.id].includes(x.id));
      const before = await db.product.findMany({ where: { id: { in: rows.map((x: any) => x.id) } }, select: { id: true, manufacturerName: true, updatedAt: true } });
      await api('post', '/products/bulk-upsert', A, { products: rows.map((x: any, i: number) => ({ rowNo: i + 2, id: x.id, sku: x.sku, name: x.name, manufacturerName: x.manufacturerName })) }).expect(201);
      const after = await db.product.findMany({ where: { id: { in: rows.map((x: any) => x.id) } }, select: { id: true, manufacturerName: true } });
      expect(after.sort((a, b) => a.id.localeCompare(b.id))).toEqual(before.map(({ id, manufacturerName }) => ({ id, manufacturerName })).sort((a, b) => a.id.localeCompare(b.id)));
      // a too-long name names the row, nothing saved
      const bad = await api('post', '/products/bulk-upsert', A, { products: [{ rowNo: 7, sku: 'PN-IMPORT-002', name: 'x', manufacturerName: 'ก'.repeat(201) }] }).expect(400);
      expect(bad.body.message).toContain('แถวที่ 7');
      expect(await db.product.count({ where: { sku: 'PN-IMPORT-002' } })).toBe(0);
    });

    it('every search finds by manufacturer name and by supplier product name / code (any case)', async () => {
      const ids = (body: any) => (Array.isArray(body) ? body : body.data).map((x: any) => x.id);
      for (const q of ['scg pvc pipe', 'TT-PV0185', 'tt-pv0185', '1นิ้ว (ฟ้า)', 'RR-5521']) {
        expect({ q, page: ids((await api('get', `/products/page?q=${encodeURIComponent(q)}`, A).expect(200)).body) }).toEqual({ q, page: [pn.pipe.id] });
        expect({ q, list: ids((await api('get', `/products?search=${encodeURIComponent(q)}`, A).expect(200)).body) }).toEqual({ q, list: [pn.pipe.id] });
        expect({ q, m: ids((await api('get', `/products/lookup?q=${encodeURIComponent(q)}`, A).expect(200)).body) }).toEqual({ q, m: [pn.pipe.id] });
      }
      // mobile lookup carries the other names for the "ผู้ผลิต: … / รหัสผู้ขาย: …" hint
      const m = (await api('get', `/products/lookup?q=${encodeURIComponent('yazaki')}`, A).expect(200)).body.data[0];
      expect(m).toMatchObject({ id: pn.wire.id, name: pn.wire.name, manufacturerName: 'Yazaki THW 1x2.5 sq.mm 100m' });
      expect(ids((await api('get', '/products/page?q=TT-CN01', A)).body)).toEqual([pn.plain.id]);
      // the new columns have trigram indexes (pg_trgm installed on the test server)
      const idx = await db.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE indexname IN ('products_manufacturer_name_trgm_idx', 'product_suppliers_supplier_sku_trgm_idx', 'product_suppliers_supplier_product_name_trgm_idx') ORDER BY 1`;
      expect(idx.map((i) => i.indexname)).toEqual(['product_suppliers_supplier_product_name_trgm_idx', 'product_suppliers_supplier_sku_trgm_idx', 'products_manufacturer_name_trgm_idx']);
    });

    it('PO name mode: default from settings, stored, per-line names (supplier -> manufacturer -> shop), switchable, reprint stays', async () => {
      expect((await api('get', '/settings', A)).body.supplierDocNameMode).toBe('SHOP');
      await api('patch', '/settings', A, { supplierDocNameMode: 'BOGUS' }).expect(400);
      await api('patch', '/settings', A, { supplierDocNameMode: 'SUPPLIER' }).expect(200);
      const items = [
        { productId: pn.pipe.id, quantity: 10, unitCost: 80 },
        { productId: pn.cement.id, quantity: 5, unitCost: 120 },
        { productId: pn.plain.id, quantity: 20, unitCost: 9 },
      ];
      const po = (await api('post', '/purchase-orders', A, { supplierId: pn.s1.id, status: 'ISSUED', items }).expect(201)).body;
      expect(po.docNameMode).toBe('SUPPLIER');
      const lines = (p: any) => p.items.map((i: any) => [i.productId, i.docName, i.docCode]).sort((a: any, b: any) => a[0].localeCompare(b[0]));
      const supplierNames = [
        [pn.pipe.id, 'ท่อ PVC 8.5 1นิ้ว (ฟ้า)', 'TT-PV0185'],
        [pn.cement.id, 'TPI Mortar M200 50kg', null],
        [pn.plain.id, 'Thai Pipe Coupling 1"', 'TT-CN01'],
      ].sort((a: any, b: any) => a[0].localeCompare(b[0]));
      expect(lines(po)).toEqual(supplierNames);
      // the same lines from the other supplier: its code, no name of its own -> manufacturer name
      const po2 = (await api('post', '/purchase-orders', A, { supplierId: pn.s2.id, docNameMode: 'SUPPLIER', items: [{ productId: pn.pipe.id, quantity: 1, unitCost: 82 }] }).expect(201)).body;
      expect(lines(po2)).toEqual([[pn.pipe.id, 'SCG PVC Pipe Class 8.5 1"', 'RR-5521']]);
      // the stored mode wins over a later settings change (reprints are consistent)
      await api('patch', '/settings', A, { supplierDocNameMode: 'SHOP' }).expect(200);
      expect(lines((await api('get', `/purchase-orders/${po.id}`, A).expect(200)).body)).toEqual(supplierNames);
      // switch this PO to the shop names, any status; then back
      await api('patch', `/purchase-orders/${po.id}/doc-name-mode`, A, { mode: 'NOPE' }).expect(400);
      const shop = (await api('patch', `/purchase-orders/${po.id}/doc-name-mode`, A, { mode: 'SHOP' }).expect(200)).body;
      expect(shop.docNameMode).toBe('SHOP');
      expect(lines(shop)).toEqual([[pn.pipe.id, pn.pipe.name, null], [pn.cement.id, pn.cement.name, null], [pn.plain.id, pn.plain.name, null]].sort((a: any, b: any) => a[0].localeCompare(b[0])));
      expect((await api('get', `/purchase-orders?search=${po.poNumber}`, A)).body.data[0].items.every((i: any) => [pn.pipe.name, pn.cement.name, pn.plain.name].includes(i.docName))).toBe(true);
      await api('patch', `/purchase-orders/${po.id}/doc-name-mode`, A, { mode: 'SUPPLIER' }).expect(200);
      // receiving answers with the same names; the PO PDF opened from the document search too
      const full = (await api('get', `/purchase-orders/${po.id}`, A)).body;
      const rec = (await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: full.items.map((i: any) => ({ purchaseOrderItemId: i.id, receivedQty: Number(i.quantity), unitCost: Number(i.unitCost) })) }).expect(201)).body;
      expect(lines(rec)).toEqual(supplierNames);
      const found = (await api('get', `/documents/search?q=${po.poNumber}`, A)).body.find((d: any) => d.docNumber === po.poNumber);
      expect(lines(found.rawData)).toEqual(supplierNames);
      // a new PO without a mode now takes the SHOP default; customer documents are untouched (receipt = shop name)
      const po3 = (await api('post', '/purchase-orders', A, { supplierId: pn.s1.id, items: [{ productId: pn.pipe.id, quantity: 1, unitCost: 80 }] }).expect(201)).body;
      expect(po3.docNameMode).toBe('SHOP');
      expect(po3.items[0].docName).toBe(pn.pipe.name);
      pn.po = po;
    });

    it('supplier return note: name mode stored, lines named like the PO, switchable', async () => {
      const note = (await api('post', '/supplier-returns', A, {
        supplierId: pn.s1.id, docNameMode: 'SUPPLIER',
        items: [{ productId: pn.pipe.id, productName: pn.pipe.name, quantity: 2, unitCost: 80, itemType: 'OVERSTOCK' }, { productId: pn.cement.id, productName: pn.cement.name, quantity: 1, unitCost: 120, itemType: 'OVERSTOCK' }],
      }).expect(201)).body;
      expect(note.docNameMode).toBe('SUPPLIER');
      const names = (n: any) => n.items.map((i: any) => [i.docName, i.docCode]);
      expect(names(note)).toEqual([['ท่อ PVC 8.5 1นิ้ว (ฟ้า)', 'TT-PV0185'], ['TPI Mortar M200 50kg', null]]);
      expect(names((await api('get', `/supplier-returns/${note.returnNumber}`, A)).body)).toEqual(names(note));
      const shop = (await api('patch', `/supplier-returns/${note.returnNumber}/doc-name-mode`, A, { mode: 'SHOP' }).expect(200)).body;
      expect(names(shop)).toEqual([[pn.pipe.name, null], [pn.cement.name, null]]);
      const listed = (await api('get', `/supplier-returns?supplierId=${pn.s1.id}`, A)).body.data.find((n: any) => n.returnNumber === note.returnNumber);
      expect(names(listed)).toEqual([[pn.pipe.name, null], [pn.cement.name, null]]);
    });

    it('invoice-line matching helper: supplier code exact, then name similarity; limited to the supplier / PO', async () => {
      const match = async (q: string) => (await api('get', `/purchase-orders/match-line?${q}`, A).expect(200)).body;
      const byCode = await match(`supplierId=${pn.s1.id}&text=${encodeURIComponent(' tt-pv0185 ')}`);
      expect(byCode[0]).toMatchObject({ productId: pn.pipe.id, matchedBy: 'supplierCode', score: 1 });
      // the name as printed on the supplier's invoice, slightly different
      const byName = await match(`supplierId=${pn.s1.id}&text=${encodeURIComponent('ท่อ PVC 8.5 1 นิ้ว ฟ้า')}`);
      expect(byName[0]).toMatchObject({ productId: pn.pipe.id, matchedBy: 'supplierName' });
      expect(byName[0].score).toBeGreaterThan(0.3);
      const byMaker = await match(`supplierId=${pn.s1.id}&text=${encodeURIComponent('TPI MORTAR M200')}`);
      expect(byMaker[0]).toMatchObject({ productId: pn.cement.id, matchedBy: 'manufacturerName' });
      const byBarcode = await match(`supplierId=${pn.s1.id}&text=${pn.plain.sku}`);
      expect(byBarcode[0]).toMatchObject({ productId: pn.plain.id, matchedBy: 'barcode' });
      // another supplier's code is not a match for this supplier; the wire is not this supplier's product
      expect((await match(`supplierId=${pn.s1.id}&text=RR-5521`)).find((m: any) => m.matchedBy === 'supplierCode')).toBeUndefined();
      expect((await match(`supplierId=${pn.s1.id}&text=${encodeURIComponent('Yazaki THW 1x2.5')}`)).map((m: any) => m.productId)).not.toContain(pn.wire.id);
      // limited to one PO's lines, with the line id
      const onPo = await match(`supplierId=${pn.s1.id}&poId=${pn.po.id}&text=TT-CN01`);
      expect(onPo[0]).toMatchObject({ productId: pn.plain.id, matchedBy: 'supplierCode' });
      expect(onPo[0].purchaseOrderItemId).toBe(pn.po.items.find((i: any) => i.productId === pn.plain.id).id);
      await api('get', `/purchase-orders/match-line?text=x`, A).expect(400);
      await api('get', `/purchase-orders/match-line?supplierId=${pn.s1.id}&text=x`, C).expect(403);
    });
  });

  describe('product delete / disable (owner 2026-11-19, docs/product-delete.md)', () => {
    const pd: Record<string, any> = {};
    const check = async (id: string, token = A) => (await api('get', `/products/${id}/delete-check`, token).expect(200)).body;
    const sync = async (since: string) => (await api('get', `/products/sync?since=${encodeURIComponent(since)}`, A).expect(200)).body;
    const make = async (name: string, extra: Record<string, unknown> = {}) =>
      (await api('post', '/products', A, { name, basePrice: 20, costPrice: 12, priceLevel1: 20, ...extra }).expect(201)).body;

    it('never-sold product with an opening stock adjustment and a supplier: hard delete removes its own data', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'ผู้ขายลบสินค้า e2e' }).expect(201)).body;
      const p = await make('สินค้าไม่เคยขาย e2e ลบได้', {
        supplierEntries: [{ supplierId: sup.id, unitCost: 12, supplierSku: 'DEL-01' }],
        barcodes: ['8850000990011'],
        packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, barcode: '8850000990028', priceLevel1: 110 }],
        wholesalePrices: [{ minQuantity: 10, unitPrice: 18 }],
      });
      await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 24, reason: 'ยอดยกมา' }).expect(201);
      const before = (await sync('')).cursor;

      const c = await check(p.id);
      expect(c).toMatchObject({ canDelete: true, blockers: [], stock: 24, stockValue: 288, unit: 'ชิ้น', isActive: true });
      // stock on hand must be confirmed; nothing is deleted without it
      const r409 = await api('delete', `/products/${p.id}`, A).expect(409);
      expect(r409.body).toMatchObject({ code: 'STOCK_CONFIRM_REQUIRED', stock: 24 });
      expect(r409.body.message).toContain('ยังมีสต็อก 24 ชิ้น');
      await api('delete', `/products/${p.id}?confirmStock=1`, C).expect(403); // cashier
      const ok = (await api('delete', `/products/${p.id}?confirmStock=1`, A).expect(200)).body;
      expect(ok).toMatchObject({ deleted: true, id: p.id, stock: 24, stockValue: 288 });

      const db = new PrismaClient();
      try {
        expect(await db.product.count({ where: { id: p.id } })).toBe(0);
        expect(await db.stockBatch.count({ where: { productId: p.id } })).toBe(0);
        expect(await db.productSupplier.count({ where: { productId: p.id } })).toBe(0);
        expect(await db.productBarcode.count({ where: { productId: p.id } })).toBe(0);
        expect(await db.productPackagingUnit.count({ where: { productId: p.id } })).toBe(0);
        expect(await db.productWholesalePrice.count({ where: { productId: p.id } })).toBe(0);
        expect(await db.supplier.count({ where: { id: sup.id } })).toBe(1); // the supplier stays
        const logs = await db.auditLog.findMany({ where: { entityId: p.id }, orderBy: { createdAt: 'asc' } });
        const del = logs.find((l) => l.action === 'PRODUCT_DELETE');
        expect(del?.details).toMatchObject({ productName: p.name, stock: 24, stockValue: 288, removed: { stockBatches: 1, suppliers: 1, barcodes: 1, packs: 1, wholesalePrices: 1 } });
        // the stock card keeps its history and shows the stock leaving with the product
        expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['STOCK_ADJUST_ADD', 'STOCK_PRODUCT_DELETE']));
      } finally {
        await db.$disconnect();
      }
      // POS terminals drop it on their next delta sync; barcode lookup no longer finds it
      const delta = await sync(before);
      expect(delta.deleted).toContain(p.id);
      await api('get', `/products/${p.id}/delete-check`, A).expect(404);
      await api('delete', `/products/${p.id}?confirmStock=1`, A).expect(404);
    });

    it('a sold product is refused with the documents named, and stays', async () => {
      const c = await check(state.p.id);
      expect(c.canDelete).toBe(false);
      expect(c.blockers.map((b: any) => b.code)).toContain('SALE');
      const sale = c.blockers.find((b: any) => b.code === 'SALE');
      expect(sale.text).toBe(`บิลขาย ${sale.count} ใบ`);
      const r = await api('delete', `/products/${state.p.id}?confirmStock=1`, A).expect(409);
      expect(r.body.code).toBe('PRODUCT_IN_USE');
      expect(r.body.message).toContain(`มีบิลขาย ${sale.count} ใบ`);
      expect(r.body.message).toContain('ปิดการใช้งาน');
      expect(r.body.blockers.length).toBeGreaterThan(0);
      await api('get', `/products/${state.p.id}`, A).expect(200);
      // a PO line alone blocks too; a product that is part of a bundle as well
      const onPo = await make('สินค้าอยู่ในใบสั่งซื้อ e2e');
      const sup = (await api('post', '/suppliers', A, { name: 'ผู้ขาย PO ลบ e2e' }).expect(201)).body;
      await api('post', '/purchase-orders', A, { supplierId: sup.id, items: [{ productId: onPo.id, quantity: 2, unitCost: 10 }] }).expect(201);
      expect((await check(onPo.id)).blockers.map((b: any) => b.text)).toEqual(['ใบสั่งซื้อ 1 ใบ']);
      const child = await make('สินค้าส่วนประกอบชุด e2e');
      await make('ชุดสินค้า e2e ลบ', { isBundle: true, bundleItems: [{ childProductId: child.id, quantity: 2 }] });
      expect((await check(child.id)).blockers.map((b: any) => b.code)).toEqual(['BUNDLE']);
      pd.onPo = onPo;
      await api('get', `/products/${onPo.id}/delete-check`, C).expect(403); // MANAGE_INVENTORY
    });

    it('disable hides a product from the POS catalogue, checkout, the mobile lookup and the active list; enable brings it back', async () => {
      const p = await make('สินค้าปิดใช้งาน e2e');
      await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 5, reason: 'e2e' }).expect(201);
      const cursor = (await sync('')).cursor;
      await api('post', '/products/set-active', C, { ids: [p.id], isActive: false }).expect(403);
      await api('post', '/products/set-active', A, { ids: [p.id], isActive: 'no' }).expect(400);
      const off = (await api('post', '/products/set-active', A, { ids: [p.id, 'missing-id'], isActive: false }).expect(201)).body;
      expect(off).toMatchObject({ updated: 1, zeroed: 1, notFound: ['missing-id'], isActive: false });
      // owner 2027-01-02 (docs/product-disable-zero-stock.md): the stock is set to 0 at once, one stock card row
      expect(Number((await api('get', `/products/${p.id}`, A).expect(200)).body.computedStock)).toBe(0);
      // delta sync carries the row with isActive false: terminals take it off sale
      const d1 = await sync(cursor);
      expect(d1.products.find((x: any) => x.id === p.id)?.isActive).toBe(false);
      const active = (await api('get', `/products/page?status=active&q=${encodeURIComponent(p.name)}`, A).expect(200)).body;
      expect(active.data.map((x: any) => x.id)).not.toContain(p.id);
      const inactive = (await api('get', `/products/page?status=inactive&q=${encodeURIComponent(p.name)}`, A).expect(200)).body;
      expect(inactive.data.map((x: any) => x.id)).toEqual([p.id]);
      expect(inactive.meta.inactiveCount).toBeGreaterThanOrEqual(1);
      const all = (await api('get', `/products/page?q=${encodeURIComponent(p.name)}`, A).expect(200)).body;
      expect(all.data.map((x: any) => x.id)).toEqual([p.id]); // default: every product (inventory page)
      await api('get', '/products/page?status=x', A).expect(400);
      expect((await api('get', `/products/lookup?q=${encodeURIComponent(p.name)}`, A).expect(200)).body.data).toEqual([]);
      const shift = (await api('post', '/shifts/open', C, { startingCash: 0, terminalId: 'e2e-del' }).expect(201)).body.shift;
      const sell = () => api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId: p.id, quantity: 1, unitPrice: 20 }], payments: [{ method: 'CASH', amount: 20 }] });
      expect((await sell().expect(400)).body.message).toContain('ปิดใช้งาน');
      const db = new PrismaClient();
      try {
        expect((await db.auditLog.findFirst({ where: { entityId: p.id, action: 'PRODUCT_DISABLE' } }))).toBeTruthy();
        const zero: any = await db.auditLog.findFirst({ where: { entityId: p.id, action: 'STOCK_ADJUST_SUB' }, orderBy: { createdAt: 'desc' } });
        expect(zero?.details).toMatchObject({ previousStock: 5, currentStock: 0, reason: 'ปิดใช้งานสินค้า' });
      } finally {
        await db.$disconnect();
      }

      const c2 = (await sync('')).cursor;
      const on = (await api('post', '/products/set-active', A, { ids: [p.id], isActive: true }).expect(201)).body;
      expect(on.updated).toBe(1);
      // enabling does not bring the stock back; a count does
      await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 5, reason: 'e2e' }).expect(201);
      expect((await sync(c2)).products.find((x: any) => x.id === p.id)?.isActive).toBe(true);
      expect((await api('get', `/products/lookup?q=${encodeURIComponent(p.name)}`, A).expect(200)).body.data.map((x: any) => x.id)).toEqual([p.id]);
      await sell().expect(201);
      // the product now has a sale: it can only be disabled
      expect((await check(p.id)).canDelete).toBe(false);
      const sum = (await api('get', `/shifts/${shift.id}/summary`, C)).body;
      await api('post', `/shifts/${shift.id}/close`, C, { actualCash: sum.expectedCash }).expect(201);
    });

    it('ยังไม่ได้นับ (docs/stock-uncounted.md): review + mark the 999 products; sells without a PIN; no value / low alert; first count = opening stock, not a write-off; disabling one is not a write-off', async () => {
      const p = await make('สินค้ายังไม่นับ e2e', { minStockAlert: 5000 });
      const counted = await make('สินค้านับแล้ว 999 e2e');
      await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 999, reason: 'ตั้งไว้ก่อน' }).expect(201);
      await api('post', '/inventory/adjust', A, { productId: counted.id, type: 'SET', amount: 999, reason: 'ตั้งไว้ก่อน' }).expect(201);
      const statsNow = async () => (await api('get', '/products/page?status=active&stats=1', A).expect(200)).body.stats;
      const valueBefore = (await statsNow()).totalValuation;
      await api('get', '/products/uncounted-candidates', C).expect(403);
      await api('get', '/products/uncounted-candidates?min=0', A).expect(400);
      const cand = (await api('get', '/products/uncounted-candidates', A).expect(200)).body;
      expect(cand.min).toBe(999);
      expect(cand.items.map((i: any) => i.id)).toEqual(expect.arrayContaining([p.id, counted.id]));
      expect(cand.items.find((i: any) => i.id === p.id)).toMatchObject({ stock: 999, unit: 'ชิ้น' });
      await api('post', '/products/mark-uncounted', C, { ids: [p.id] }).expect(403);
      await api('post', '/products/mark-uncounted', A, { ids: [] }).expect(400);
      // the owner unticked `counted` (it really has 999): only p is marked
      expect((await api('post', '/products/mark-uncounted', A, { ids: [p.id, 'missing-id'] }).expect(201)).body).toEqual({ marked: 1, skipped: 1 });
      const again = (await api('get', '/products/uncounted-candidates', A).expect(200)).body;
      expect(again.items.map((i: any) => i.id)).not.toContain(p.id);
      expect(again.uncountedCount).toBeGreaterThanOrEqual(1);
      expect((await api('get', `/products/${p.id}`, A).expect(200)).body.stockUncounted).toBe(true);
      const q = encodeURIComponent('e2e');
      const list = async (stock: string) => (await api('get', `/products/page?status=active&stock=${stock}&q=${q}&limit=500`, A).expect(200)).body.data.map((x: any) => x.id);
      expect(await list('uncounted')).toEqual([p.id]);
      expect(await list('reorder')).not.toContain(p.id); // 999 <= 5000 would be reorder when counted
      expect(await list('low')).not.toContain(p.id);
      // its 999 x 12 left the stock value
      const stats = await statsNow();
      expect(Math.round((valueBefore - stats.totalValuation) * 100) / 100).toBe(999 * 12);
      expect(stats.uncountedCount).toBeGreaterThanOrEqual(1);
      const low = (await api('get', '/inventory/low-stock', A).expect(200)).body.map((x: any) => x.id);
      expect(low).not.toContain(p.id);
      // nothing moved on its stock card when marked
      const db = new PrismaClient();
      try {
        expect(await db.auditLog.count({ where: { entityId: p.id, action: { startsWith: 'STOCK_' } } })).toBe(1);
        expect(await db.auditLog.count({ where: { entityId: p.id, action: 'PRODUCT_MARK_UNCOUNTED' } })).toBe(1);

        // selling more than the stock needs no manager PIN while it is not counted
        const shift = (await api('post', '/shifts/open', C, { startingCash: 0, terminalId: 'e2e-uncounted' }).expect(201)).body.shift;
        await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId: p.id, quantity: 1000, unitPrice: 20 }], payments: [{ method: 'CASH', amount: 20000 }] }).expect(201);
        const sum = (await api('get', `/shifts/${shift.id}/summary`, C)).body;
        await api('post', `/shifts/${shift.id}/close`, C, { actualCash: sum.expectedCash }).expect(201);
        expect(Number((await api('get', `/products/${p.id}`, A).expect(200)).body.computedStock)).toBe(-1);

        // first count: the opening stock, not a gain / write-off; the flag is cleared
        const before = await db.auditLog.count({ where: { action: 'STOCK_ADJUST_SUB' } });
        const r = (await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 40, reason: 'นับจริง' }).expect(201)).body;
        expect(r).toMatchObject({ previousStock: -1, newStock: 40 });
        const opening: any = await db.auditLog.findFirst({ where: { entityId: p.id }, orderBy: { createdAt: 'desc' } });
        expect(opening).toMatchObject({ action: 'STOCK_OPENING' });
        expect(opening.details).toMatchObject({ type: 'OPENING', previousStock: -1, currentStock: 40 });
        expect((await api('get', `/products/${p.id}`, A).expect(200)).body.stockUncounted).toBe(false);
        expect(await list('reorder')).toContain(p.id); // counted now: 40 <= 5000
        // the next count is a normal adjustment
        await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 38, reason: 'นับซ้ำ' }).expect(201);
        expect(await db.auditLog.count({ where: { action: 'STOCK_ADJUST_SUB' } })).toBe(before + 1);

        // disabling a product that was never counted: stock to 0 without a write-off
        const p2 = await make('สินค้ายังไม่นับ ปิดใช้ e2e');
        await api('post', '/inventory/adjust', A, { productId: p2.id, type: 'SET', amount: 999, reason: 'ตั้งไว้ก่อน' }).expect(201);
        await api('post', '/products/mark-uncounted', A, { ids: [p2.id] }).expect(201);
        const subBefore = await db.auditLog.count({ where: { action: 'STOCK_ADJUST_SUB' } });
        expect((await api('post', '/products/set-active', A, { ids: [p2.id], isActive: false }).expect(201)).body.zeroed).toBe(1);
        expect(await db.auditLog.count({ where: { action: 'STOCK_ADJUST_SUB' } })).toBe(subBefore);
        const z: any = await db.auditLog.findFirst({ where: { entityId: p2.id, action: { startsWith: 'STOCK_' } }, orderBy: { createdAt: 'desc' } });
        expect(z).toMatchObject({ action: 'STOCK_OPENING', details: expect.objectContaining({ previousStock: 999, currentStock: 0, reason: 'ปิดใช้งานสินค้า' }) });
        // a disabled product is not offered
        expect((await api('post', '/products/mark-uncounted', A, { ids: [p2.id] }).expect(201)).body.marked).toBe(0);
      } finally {
        await db.$disconnect();
      }
    });

    it('bulk delete: deletes the allowed ones, reports the rest per product, then disables them', async () => {
      const free = await make('ลบหลายรายการ ไม่มีสต็อก e2e');
      const stocked = await make('ลบหลายรายการ มีสต็อก e2e');
      await api('post', '/inventory/adjust', A, { productId: stocked.id, type: 'SET', amount: 3, reason: 'e2e' }).expect(201);
      const ids = [free.id, stocked.id, state.p.id, pd.onPo.id, 'missing-id'];
      const checks = (await api('post', '/products/delete-check', A, { ids }).expect(201)).body;
      expect(checks.map((c: any) => [c.id, c.canDelete])).toEqual([[free.id, true], [stocked.id, true], [state.p.id, false], [pd.onPo.id, false]]);
      await api('post', '/products/bulk-delete', A, { ids: [] }).expect(400);
      await api('post', '/products/bulk-delete', C, { ids }).expect(403);

      const r1 = (await api('post', '/products/bulk-delete', A, { ids }).expect(201)).body;
      expect(r1.deleted.map((d: any) => d.id)).toEqual([free.id]);
      expect(r1.needsStockConfirm).toEqual([{ id: stocked.id, name: stocked.name, stock: 3, unit: 'ชิ้น' }]);
      expect(r1.blocked.map((b: any) => b.id)).toEqual([state.p.id, pd.onPo.id]);
      expect(r1.blocked[1].message).toContain('ใบสั่งซื้อ 1 ใบ');
      expect(r1.notFound).toEqual(['missing-id']);

      const r2 = (await api('post', '/products/bulk-delete', A, { ids: [stocked.id, pd.onPo.id], confirmStock: true }).expect(201)).body;
      expect(r2.deleted.map((d: any) => d.id)).toEqual([stocked.id]);
      expect(r2.blocked.map((b: any) => b.id)).toEqual([pd.onPo.id]);

      const off = (await api('post', '/products/set-active', A, { ids: r1.blocked.map((b: any) => b.id), isActive: false }).expect(201)).body;
      expect(off.updated).toBe(2);
      // sold product: still in its bill and in the reports
      expect((await api('get', `/orders/${state.order.id}`, A).expect(200)).body.items[0].productId).toBe(state.p.id);
      await api('post', '/products/set-active', A, { ids: r1.blocked.map((b: any) => b.id), isActive: true }).expect(201);
    });
  });
  describe('debt payment into a chosen cashier shift / no shift; dashboard credit summary (round start, docs/round-start-dashboard.md)', () => {
    const rs: Record<string, any> = {};
    let db: PrismaClient;
    beforeAll(() => { db = new PrismaClient(); });
    afterAll(async () => { await db?.$disconnect(); });
    const balance = async (id: string) => Number((await api('get', '/finance/accounts', A)).body.find((a: any) => a.id === id).balance);
    const summary = async (shiftId: string) => (await api('get', `/shifts/${shiftId}/summary`, A).expect(200)).body;
    const pay = (token: string, orderId: string, body: Record<string, unknown>) =>
      api('post', `/debts/${orderId}/pay`, token, { clientPaymentId: randomUUID(), ...body });

    it('setup: cashier shift, two customers with credit bills', async () => {
      rs.p = (await api('post', '/products', A, { name: 'สินค้าเงินเชื่อ e2e', basePrice: 400, priceLevel1: 400, unit: 'ชิ้น' }).expect(201)).body;
      // in stock: selling more than the stock needs a manager PIN (docs/pos-stock-short.md)
      await api('post', '/inventory/adjust', A, { productId: rs.p.id, type: 'SET', amount: 50, reason: 'e2e' }).expect(201);
      rs.shift = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'rs-term-1' }).expect(201)).body.shift;
      rs.cust1 = (await api('post', '/customers', A, { name: 'ลูกค้าเงินเชื่อกะ e2e', phone: '0810000001' }).expect(201)).body;
      rs.cust2 = (await api('post', '/customers', A, { name: 'ลูกค้าเงินเชื่อไม่เข้ากะ e2e', phone: '0810000002' }).expect(201)).body;
      const credit = async (customerId: string, qty: number) => (await api('post', '/orders/checkout', C, {
        clientOrderId: randomUUID(), shiftId: rs.shift.id, customerId,
        items: [{ productId: rs.p.id, quantity: qty, unitPrice: 400 }], payments: [{ method: 'CREDIT_DEBT', amount: 400 * qty }],
      }).expect(201)).body;
      rs.o1 = await credit(rs.cust1.id, 3);
      rs.o2 = await credit(rs.cust2.id, 2);
      rs.safe = (await api('get', '/finance/accounts', A)).body.find((a: any) => a.type === 'CASH_SAFE');
      rs.bank = (await api('get', '/finance/accounts', A)).body.find((a: any) => a.type === 'BANK' && a.bankAccountId);
    });

    it('lists the OPEN shifts with cashier, terminal and opening time (debts permission)', async () => {
      const list = (await api('get', '/debts/open-shifts', A).expect(200)).body;
      const row = list.find((x: any) => x.id === rs.shift.id);
      expect(row).toMatchObject({ shiftNumber: rs.shift.shiftNumber, terminalId: 'rs-term-1', cashierName: expect.any(String) });
      expect(new Date(row.openedAt).getTime()).toBe(new Date(rs.shift.openedAt).getTime());
      expect(list.every((x: any) => typeof x.terminalName === 'string')).toBe(true);
      await api('get', '/debts/open-shifts', C).expect(403); // cashier1 has no MANAGE_DEBTS
    });

    it('back office: cash + QR into a chosen open shift count in that shift exactly like a POS receipt, close matches', async () => {
      const s0 = await summary(rs.shift.id);
      const cash = (await pay(A, rs.o1.id, { amount: 150, paymentMethod: 'CASH', shiftChoice: rs.shift.id }).expect(201)).body;
      expect(cash.payment.shiftId).toBe(rs.shift.id);
      expect(cash.payment.shift.shiftNumber).toBe(rs.shift.shiftNumber);
      const qr = (await pay(A, rs.o1.id, { amount: 60, paymentMethod: 'QR_PROMPTPAY', shiftChoice: rs.shift.id, bankAccountId: rs.bank.bankAccountId }).expect(201)).body;
      expect(qr.payment.shiftId).toBe(rs.shift.id);
      // the same as the cashier taking it at the POS
      const posCash = (await pay(C, rs.o1.id, { amount: 40, paymentMethod: 'CASH', shiftId: rs.shift.id, shiftChoice: 'POS' }).expect(201)).body;
      expect(posCash.payment.shiftId).toBe(rs.shift.id);
      const s1 = await summary(rs.shift.id);
      expect(s1.debtCollectionCash).toBeCloseTo(s0.debtCollectionCash + 190, 2);
      expect(s1.debtCollectionQrTransfer).toBeCloseTo(s0.debtCollectionQrTransfer + 60, 2);
      expect(s1.debtCollectionCount).toBe(s0.debtCollectionCount + 3);
      expect(s1.expectedCash).toBeCloseTo(s0.expectedCash + 190, 2);
      // cash ledger went into this terminal's drawer
      const drawer = (await api('get', '/finance/accounts', A)).body.find((a: any) => a.terminalId === 'rs-term-1');
      expect(Number(drawer.balance)).toBeCloseTo(500 + 190, 2);
      rs.expected = s1.expectedCash;
    });

    it('back office: no shift -> ledger entry (cash to the safe, transfer to the bank), no shift changes', async () => {
      const adminShift = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'rs-term-admin' }).expect(201)).body.shift;
      const before = { c: await summary(rs.shift.id), a: await summary(adminShift.id), safe: await balance(rs.safe.id), bank: await balance(rs.bank.id) };
      const cash = (await pay(A, rs.o2.id, { amount: 70, paymentMethod: 'CASH', shiftChoice: 'NONE' }).expect(201)).body;
      const tr = (await pay(A, rs.o2.id, { amount: 30, paymentMethod: 'TRANSFER', shiftChoice: 'NONE', bankAccountId: rs.bank.bankAccountId }).expect(201)).body;
      expect(cash.payment.shiftId).toBeNull();
      expect(tr.payment.shiftId).toBeNull();
      rs.tr = tr.payment;
      expect(cash.payment.receiptNo).toMatch(/^RC\d{4}-\d{4,}$/);
      expect(await balance(rs.safe.id)).toBeCloseTo(before.safe + 70, 2);
      expect(await balance(rs.bank.id)).toBeCloseTo(before.bank + 30, 2);
      const rows = await db.moneyTransaction.findMany({ where: { refType: 'DEBT_PAYMENT', refId: { in: [cash.payment.id, tr.payment.id] } }, include: { account: true } });
      expect(rows.map((r) => [r.type, r.account.type, Number(r.amount)]).sort()).toEqual([['DEBT_RECEIPT', 'BANK', 30], ['DEBT_RECEIPT', 'CASH_SAFE', 70]]);
      expect(await db.cashMovement.count({ where: { id: { in: ['debt-' + cash.payment.id, 'debt-' + tr.payment.id] } } })).toBe(0);
      for (const [id, prev] of [[rs.shift.id, before.c], [adminShift.id, before.a]] as const) {
        const now = await summary(id);
        expect([now.expectedCash, now.debtCollectionCash, now.debtCollectionQrTransfer, now.debtCollectionCount])
          .toEqual([prev.expectedCash, prev.debtCollectionCash, prev.debtCollectionQrTransfer, prev.debtCollectionCount]);
      }
      // cancelling the no-shift cash receipt takes it back out of the safe (not twice)
      await api('post', `/debts/payments/${cash.payment.id}/cancel`, A, { reason: 'e2e ไม่เข้ากะ' }).expect(201);
      expect(await balance(rs.safe.id)).toBeCloseTo(before.safe, 2);
      await api('post', `/shifts/${adminShift.id}/close`, A, { actualCash: 0 }).expect(201);
    });

    it('a transfer receipt names the account it went into; the payments report lists who transferred into which account (docs/transfer-receipts-report.md)', async () => {
      const bank = (await api('get', '/bank-accounts', A).expect(200)).body.find((b: any) => b.id === rs.bank.bankAccountId);
      expect(rs.tr.bankAccount).toEqual({ id: bank.id, bankName: bank.bankName, bankCode: bank.bankCode ?? null, accountName: bank.accountName, accountNumber: bank.accountNumber });
      // reprint: the debt detail carries it too; a cash payment has none
      const detail = (await api('get', `/debts/${rs.o2.id}`, A).expect(200)).body;
      const pays = detail.payments ?? detail.debt?.payments ?? [];
      expect(pays.find((p: any) => p.id === rs.tr.id)?.bankAccount?.accountNumber).toBe(bank.accountNumber);
      expect(pays.filter((p: any) => p.paymentMethod === 'CASH').every((p: any) => p.bankAccount === null)).toBe(true);
      // the report: one line per transfer, with the customer and the account; lines of an account add up to its summary row
      const rep = (await api('get', '/reports/tabs?range=today&tab=payments', A).expect(200)).body;
      const line = rep.transferReceipts.lines.find((l: any) => l.docNo === rs.tr.receiptNo);
      expect(line).toMatchObject({ kind: 'DEBT', customerName: 'ลูกค้าเงินเชื่อไม่เข้ากะ e2e', orderNumber: rs.o2.orderNumber, method: 'TRANSFER', bankAccountId: bank.id, accountNumber: bank.accountNumber, amount: 30 });
      expect(rep.transferReceipts.truncated).toBe(false);
      for (const acc of rep.paymentDetails.transferAccounts) {
        const sum = rep.transferReceipts.lines.filter((l: any) => l.bankAccountId === acc.bankAccountId).reduce((t: number, l: any) => t + l.amount, 0);
        expect(sum).toBeCloseTo(acc.netTotal, 2);
      }
      // a cancelled receipt leaves the list
      const extra = (await pay(A, rs.o2.id, { amount: 5, paymentMethod: 'TRANSFER', shiftChoice: 'NONE', bankAccountId: rs.bank.bankAccountId }).expect(201)).body.payment;
      await api('post', `/debts/payments/${extra.id}/cancel`, A, { reason: 'e2e โอนผิด' }).expect(201);
      const after = (await api('get', '/reports/tabs?range=today&tab=payments', A).expect(200)).body;
      expect(after.transferReceipts.lines.some((l: any) => l.docNo === extra.receiptNo)).toBe(false);
      // an account a debt payment went into is kept (เลิกใช้), never deleted
      expect(await db.debtPayment.count({ where: { bankAccountId: bank.id } })).toBeGreaterThan(0);
    });

    it('no explicit shift choice -> 400 SHIFT_CHOICE_REQUIRED, nothing written (owner 2026-11-20: no default)', async () => {
      const before = await db.customerDebt.findUnique({ where: { orderId: rs.o2.id } });
      const payments = await db.debtPayment.count();
      for (const body of [
        { amount: 10, paymentMethod: 'CASH' },
        { amount: 10, paymentMethod: 'CASH', shiftId: rs.shift.id }, // a shift id alone is not a choice
        { amount: 10, paymentMethod: 'TRANSFER', bankAccountId: rs.bank.bankAccountId },
        { amount: 10, paymentMethod: 'CASH', noShift: true }, // the old field is not a choice either
        { amount: 10, paymentMethod: 'CASH', shiftChoice: '  ' },
        { amount: 10, paymentMethod: 'CASH', shiftChoice: 5 },
      ]) {
        const r = await pay(A, rs.o2.id, body).expect(400);
        expect(r.body.code).toBe('SHIFT_CHOICE_REQUIRED');
      }
      // an explicit shift id that disagrees with shiftId
      await pay(A, rs.o2.id, { amount: 10, paymentMethod: 'CASH', shiftId: rs.shift.id, shiftChoice: randomUUID() }).expect(400);
      // a card is still refused
      await pay(A, rs.o2.id, { amount: 10, paymentMethod: 'CREDIT_CARD', shiftChoice: 'NONE' }).expect(400);
      expect(await db.debtPayment.count()).toBe(payments);
      expect(Number((await db.customerDebt.findUnique({ where: { orderId: rs.o2.id } }))!.remainingAmount)).toBe(Number(before!.remainingAmount));
    });

    it('rights: a cashier cannot pay into another shift or into no shift; POS keeps its own shift', async () => {
      await pay(C, rs.o2.id, { amount: 10, paymentMethod: 'CASH', shiftChoice: 'NONE' }).expect(403);
      const other = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'rs-term-admin2' }).expect(201)).body.shift;
      await pay(C, rs.o2.id, { amount: 10, paymentMethod: 'CASH', shiftChoice: other.id }).expect(403);
      await pay(A, rs.o2.id, { amount: 10, paymentMethod: 'CASH', shiftId: rs.shift.id, shiftChoice: 'NONE' }).expect(400);
      await api('post', `/shifts/${other.id}/close`, A, { actualCash: 0 }).expect(201);
      // the POS with no current shift on the device for a QR receipt: the cashier's own open shift (old summary rule)
      const legacy = (await pay(C, rs.o2.id, { amount: 5, paymentMethod: 'QR_PROMPTPAY', shiftChoice: 'POS', bankAccountId: rs.bank.bankAccountId }).expect(201)).body;
      expect(legacy.payment.shiftId).toBe(rs.shift.id);
      rs.expectedQr = (await summary(rs.shift.id)).debtCollectionQrTransfer;
    });

    it('the chosen shift closed in the meantime -> refused (409 SHIFT_NOT_OPEN), nothing recorded', async () => {
      const s = await summary(rs.shift.id);
      expect(s.expectedCash).toBeCloseTo(rs.expected, 2);
      const closed = (await api('post', `/shifts/${rs.shift.id}/close`, C, { actualCash: s.expectedCash }).expect(201)).body;
      expect(Number(closed.expectedCash)).toBeCloseTo(rs.expected, 2);
      expect(Number(closed.cashDifference)).toBeCloseTo(0, 2);
      const debtBefore = await db.customerDebt.findUnique({ where: { orderId: rs.o2.id } });
      const r = await pay(A, rs.o2.id, { amount: 20, paymentMethod: 'CASH', shiftChoice: rs.shift.id }).expect(409);
      expect(r.body.code).toBe('SHIFT_NOT_OPEN');
      expect(r.body.message).toContain(rs.shift.shiftNumber);
      expect(Number((await db.customerDebt.findUnique({ where: { orderId: rs.o2.id } }))!.remainingAmount)).toBe(Number(debtBefore!.remainingAmount));
      expect((await api('get', '/debts/open-shifts', A)).body.some((x: any) => x.id === rs.shift.id)).toBe(false);
      // closed shift history keeps the QR receipts
      expect((await summary(rs.shift.id)).debtCollectionQrTransfer).toBeCloseTo(rs.expectedQr, 2);
    });

    it('dashboard credit summary == the debts page totals (same rule), owing list adds up', async () => {
      await db.customerDebt.update({ where: { orderId: rs.o1.id }, data: { dueDate: new Date(Date.now() - 5 * 86400000) } });
      const sum = (await api('get', '/debts/credit-summary', A).expect(200)).body;
      const page = (await api('get', '/debts?stats=1&limit=1', A).expect(200)).body;
      const unpaid = (await api('get', '/debts?statusGroup=unpaid&limit=500', A).expect(200)).body;
      const overdue = (await api('get', '/debts?statusGroup=overdue&limit=500', A).expect(200)).body;
      expect(sum.billCount).toBe(page.stats.unpaidCount);
      expect(sum.overdueBillCount).toBe(page.stats.overdueCount);
      expect(sum.totalOutstanding).toBeCloseTo(unpaid.summary.totalRemaining, 2);
      // (page.stats.totalOutstanding also sums the remaining of a debt stored as PAID with money left, which the
      // tricky dataset above creates on purpose; the card / tab counts and the unpaid tab exclude it, like the card)
      expect(sum.overdueAmount).toBeCloseTo(overdue.summary.totalRemaining, 2);
      expect(sum.customerCount).toBe(new Set(unpaid.data.map((d: any) => d.customerId)).size);
      expect(sum.overdueCustomerCount).toBe(new Set(overdue.data.map((d: any) => d.customerId)).size);
      expect(sum.overdueBillCount).toBeGreaterThan(0);
      // VIEW_REPORTS-only users (dashboard) may read it as well
      const list = (await api('get', '/debts/owing-customers?limit=200', A).expect(200)).body;
      expect(list.meta.total).toBe(sum.customerCount);
      expect(list.data.reduce((t: number, r: any) => t + r.owed, 0)).toBeCloseTo(sum.totalOutstanding, 2);
      const mine = list.data.find((r: any) => r.customerId === rs.cust1.id);
      const d1 = (await api('get', `/debts?customerId=${rs.cust1.id}&statusGroup=unpaid`, A)).body;
      expect(mine).toMatchObject({ name: 'ลูกค้าเงินเชื่อกะ e2e', phone: '0810000001', bills: d1.data.length, overdueBills: 1 });
      expect(mine.owed).toBeCloseTo(d1.summary.totalRemaining, 2);
      expect(mine.overdueAmount).toBeCloseTo(d1.summary.totalRemaining, 2);
      const sorted = list.data.map((r: any) => r.owed);
      expect(sorted).toEqual([...sorted].sort((a, b) => b - a));
      const od = (await api('get', '/debts/owing-customers?overdue=1&limit=200', A)).body;
      expect(od.meta.total).toBe(sum.overdueCustomerCount);
      expect((await api('get', '/debts/owing-customers?search=0810000001', A)).body.data.map((r: any) => r.customerId)).toEqual([rs.cust1.id]);
    });
  });
  describe('stock card paging (style pass 2026-11-22): GET /inventory/movements/page', () => {
    it('total / allCount agree with the rows, filters by type / search / from / product, newest first', async () => {
      const tag = randomUUID().slice(0, 6);
      const prod = (await api('post', '/products', A, { name: `สินค้าสต็อกการ์ด ${tag}`, basePrice: 10, priceLevel1: 10, unit: 'ชิ้น' }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'SET', amount: 20, reason: 'ยอดยกมา' }).expect(201);
      for (let i = 0; i < 3; i++) await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'ADD', amount: 1 + i, reason: `รับเพิ่ม ${i}` }).expect(201);
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'SUB', amount: 2, reason: 'ชำรุด' }).expect(201);

      // everything: allCount = total = every STOCK_* audit row; pages cover it without overlap
      const all = (await api('get', '/inventory/movements/page?page=1&limit=500', A).expect(200)).body;
      const prisma = new PrismaClient();
      const dbCount = await prisma.auditLog.count({ where: { action: { startsWith: 'STOCK_' } } });
      await prisma.$disconnect();
      expect(all.meta).toMatchObject({ page: 1, limit: 500, total: dbCount, allCount: dbCount });
      expect(all.data).toHaveLength(Math.min(dbCount, 500));
      const times = all.data.map((m: any) => new Date(m.createdAt).getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const p1 = (await api('get', '/inventory/movements/page?page=1&limit=3', A)).body;
      const p2 = (await api('get', '/inventory/movements/page?page=2&limit=3', A)).body;
      expect([...p1.data, ...p2.data].map((m: any) => m.id)).toEqual(all.data.slice(0, 6).map((m: any) => m.id));

      // search (product name), type, product id: total = the filtered rows
      const mine = (await api('get', `/inventory/movements/page?q=${encodeURIComponent(tag)}&limit=50`, A)).body;
      // filtered: the second count of every movement only when asked (owner 2026-12-24: the tab no longer shows it)
      expect(mine.meta).toMatchObject({ total: 5, allCount: null });
      expect((await api('get', `/inventory/movements/page?q=${encodeURIComponent(tag)}&limit=50&allCount=1`, A)).body.meta).toMatchObject({ total: 5, allCount: dbCount });
      // the opening count (SET from 0) is logged as ADJUST_ADD
      expect(mine.data.map((m: any) => m.type)).toEqual(['ADJUST_SUB', 'ADJUST_ADD', 'ADJUST_ADD', 'ADJUST_ADD', 'ADJUST_ADD']);
      const adds = (await api('get', `/inventory/movements/page?q=${encodeURIComponent(tag)}&type=ADJUST_ADD`, A)).body;
      expect(adds.meta.total).toBe(4);
      expect(adds.data.every((m: any) => m.type === 'ADJUST_ADD' && m.productId === prod.id)).toBe(true);
      const byProduct = (await api('get', `/inventory/movements/page?productId=${prod.id}`, A)).body;
      expect(byProduct.meta).toMatchObject({ total: 5, allCount: 5 });
      // the reason is searchable too; the same rows as the old list endpoint for the product
      expect((await api('get', `/inventory/movements/page?productId=${prod.id}&q=${encodeURIComponent('ชำรุด')}`, A)).body.meta.total).toBe(1);
      const old = (await api('get', `/inventory/movements?productId=${prod.id}`, A)).body;
      expect(old.map((m: any) => m.id)).toEqual(byProduct.data.map((m: any) => m.id));
      // from: in the future -> nothing; a bad type is ignored (no SQL from the query string)
      const future = new Date(Date.now() + 3600_000).toISOString();
      expect((await api('get', `/inventory/movements/page?productId=${prod.id}&from=${encodeURIComponent(future)}`, A)).body.meta.total).toBe(0);
      expect((await api('get', `/inventory/movements/page?productId=${prod.id}&type=${encodeURIComponent("X' OR 1=1")}`, A)).body.meta.total).toBe(5);
      // like % / _ in the search are literal
      expect((await api('get', '/inventory/movements/page?q=%25%25%25', A)).body.meta.total).toBe(0);
      // cashier without MANAGE_INVENTORY / VIEW_REPORTS: refused
      await api('get', '/inventory/movements/page', C).expect(403);
    });
  });

  describe('POS price level: checkout validates the level price (owner bug 2026-11-23, docs/pos-price-level.md)', () => {
    const lv: Record<string, any> = {};
    const sell = (token: string, items: any[], extra: any = {}) => {
      const total = Math.round(items.reduce((t, i) => t + i.quantity * i.unitPrice, 0) * 100) / 100;
      return api('post', '/orders/checkout', token, {
        clientOrderId: randomUUID(), shiftId: token === A ? lv.shiftA.id : lv.shift.id, items, payments: [{ method: 'CASH', amount: total }], ...extra,
      });
    };
    beforeAll(async () => {
      await api('post', '/auth/register', A, { username: 'levelseller', password: 'Level@test99', fullName: 'แคชเชียร์ไม่มีสิทธิ์ลด', role: 'CASHIER', pinCode: '5813', permissions: ['POS_SELL'] }).expect(201);
      lv.S = (await api('post', '/auth/login', undefined, { username: 'levelseller', password: 'Level@test99' }).expect(201)).body.access_token;
      lv.shift = (await api('post', '/shifts/open', lv.S, { startingCash: 0, terminalId: 'e2e-level' }).expect(201)).body.shift;
      lv.shiftA = (await api('get', '/shifts/current?terminalId=e2e-term-admin', A).expect(200)).body.shift
        || (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-level-admin' }).expect(201)).body.shift;
      const mk = async (body: any) => {
        const p = (await api('post', '/products', A, { unit: 'ชิ้น', costPrice: 5, ...body }).expect(201)).body;
        await api('post', '/inventory/adjust', A, { productId: p.id, type: 'ADD', amount: 200, reason: 'ปรับยอดเริ่มต้น' }).expect(201);
        return (await api('get', `/products/${p.id}`, A).expect(200)).body;
      };
      lv.dish = await mk({
        name: 'น้ำยาล้างจานระดับราคา e2e', basePrice: 20, priceLevel1: 20, priceLevel2: 18, priceLevel3: 16,
        packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, priceLevel1: 110, priceLevel2: 100 }],
      });
      lv.pack = lv.dish.packagingUnits[0];
      lv.tape = await mk({ name: 'เทปมีแต่ราคา 3 e2e', basePrice: 0, priceLevel1: 0, priceLevel3: 30 });
      lv.zero = await mk({ name: 'สินค้ายังไม่ตั้งราคา e2e', basePrice: 0, priceLevel1: 0 });
      lv.m2 = (await api('post', '/customers', A, { name: 'สมาชิกราคาส่ง e2e', phone: '0899990002', priceLevel: 2 }).expect(201)).body;
      lv.m3 = (await api('post', '/customers', A, { name: 'สมาชิกส่งพิเศษ e2e', phone: '0899990003', priceLevel: 3 }).expect(201)).body;
    });
    const base = (unitPrice: number, quantity = 1) => ({ productId: lv.dish.id, quantity, unitPrice });
    const pack = (unitPrice: number) => ({ productId: lv.dish.id, quantity: 1, unitPrice, unitId: lv.pack.id, unitName: 'แพ็ค', conversionFactor: 6 });

    it('member level 2: ราคา 2 accepted and stored on the order; ราคา 3 needs approval', async () => {
      const o = (await sell(lv.S, [base(18, 2), pack(100)], { customerId: lv.m2.id, priceLevel: 2 }).expect(201)).body;
      expect(o.priceLevel).toBe(2);
      expect(Number(o.totalAmount)).toBe(136);
      // the client claims level 3 for a level-2 member: the server uses the member's own level
      const r = await sell(lv.S, [base(16)], { customerId: lv.m2.id, priceLevel: 3 }).expect(409);
      expect(r.body.code).toBe('APPROVAL_REQUIRED');
      expect(r.body.reasons.map((x: any) => x.code)).toEqual(['BELOW_PRICE_FLOOR']);
      expect(r.body.message).toContain('ราคาระดับ 2');
      await sell(lv.S, [pack(96)], { customerId: lv.m2.id }).expect(409);
      // a level-3 member: pack without its own ราคา 3 = 16 x 6
      expect((await sell(lv.S, [base(16), pack(96)], { customerId: lv.m3.id }).expect(201)).body.priceLevel).toBe(3);
    });
    it('walk-in level: accepted at the chosen level, stored; level 1 (or an old client without a level) rejects lower prices', async () => {
      const o = (await sell(lv.S, [base(16)], { priceLevel: 3 }).expect(201)).body;
      expect(o.priceLevel).toBe(3);
      expect((await api('get', `/orders/${o.id}`, A).expect(200)).body.priceLevel).toBe(3);
      await sell(lv.S, [base(16)], { priceLevel: 1 }).expect(409);
      await sell(lv.S, [base(16)]).expect(409);
      expect((await sell(lv.S, [base(20)]).expect(201)).body.priceLevel).toBe(1);
      // missing price at the level: ราคา 1; only ราคา 3: everyone pays 30 (never 0)
      await sell(lv.S, [{ productId: lv.tape.id, quantity: 1, unitPrice: 30 }], { priceLevel: 2 }).expect(201);
      await sell(lv.S, [{ productId: lv.tape.id, quantity: 1, unitPrice: 0 }], { priceLevel: 1 }).expect(409);
      // a higher price than the level is not a discount
      await sell(lv.S, [base(20)], { customerId: lv.m3.id }).expect(201);
    });
    it('setting "walk-in ราคา 2-5 needs the discount right": a seller without it is checked at ราคา 1; members too', async () => {
      await api('patch', '/settings', A, { walkInLevelNeedsDiscount: true }).expect(200);
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ walkInLevelNeedsDiscount: true });
      await sell(lv.S, [base(16)], { priceLevel: 3 }).expect(409);
      expect((await sell(A, [base(16)], { priceLevel: 3 }).expect(201)).body.priceLevel).toBe(3);
      await api('post', '/customers', lv.S, { name: 'สมาชิกใหม่ระดับ 3', phone: '0899990004', priceLevel: 3 }).expect(403);
      await api('post', '/customers', lv.S, { name: 'สมาชิกใหม่ระดับ 1', phone: '0899990005', priceLevel: 1 }).expect(201);
      await api('patch', '/settings', A, { walkInLevelNeedsDiscount: false }).expect(200);
      const q = (await api('post', '/customers', lv.S, { name: 'สมาชิกด่วนระดับ 3', phone: '0899990006', priceLevel: '3' }).expect(201)).body;
      expect(q.priceLevel).toBe(3);
      expect((await sell(lv.S, [base(16)], { customerId: q.id }).expect(201)).body.priceLevel).toBe(3);
    });
    it('setting "member picker after payment" (docs/pos-member-picker.md): off by default, boolean only, managers set it', async () => {
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posPickMemberAfterSale: false });
      await api('patch', '/settings', A, { posPickMemberAfterSale: 'yes' }).expect(400);
      await api('patch', '/settings', lv.S, { posPickMemberAfterSale: true }).expect(403);
      await api('patch', '/settings', A, { posPickMemberAfterSale: true }).expect(200);
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posPickMemberAfterSale: true });
      await api('patch', '/settings', A, { posPickMemberAfterSale: false }).expect(200);
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posPickMemberAfterSale: false });
    });
    it('setting "change screen time" (docs/pos-switch-drawer-member-change.md): 5 s by default, 0-120 whole seconds, managers set it', async () => {
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posChangeScreenSeconds: 5 });
      for (const bad of [-1, 121, 2.5, 'ten']) await api('patch', '/settings', A, { posChangeScreenSeconds: bad }).expect(400);
      await api('patch', '/settings', lv.S, { posChangeScreenSeconds: 30 }).expect(403);
      await api('patch', '/settings', A, { posChangeScreenSeconds: 30 }).expect(200);
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posChangeScreenSeconds: 30 });
      await api('patch', '/settings', A, { posChangeScreenSeconds: 0 }).expect(200);
      expect((await api('get', '/settings').expect(200)).body).toMatchObject({ posChangeScreenSeconds: 0 });
      await api('patch', '/settings', A, { posChangeScreenSeconds: 5 }).expect(200);
    });
    it('a member bill in the sales history list (GET /orders, read by the POS history): the member comes with the bill', async () => {
      const bill = (await sell(lv.S, [base(20)], { customerId: lv.m3.id }).expect(201)).body;
      const list = (await api('get', '/orders?limit=100', lv.S).expect(200)).body.data;
      const row = list.find((o: any) => o.id === bill.id);
      expect(row.customerId).toBe(lv.m3.id);
      expect(row.customer).toMatchObject({ id: lv.m3.id, name: expect.any(String) });
      expect(row.customer.name.length).toBeGreaterThan(0);
      const walkIn = (await sell(lv.S, [base(20)]).expect(201)).body;
      expect((await api('get', '/orders?limit=100', lv.S).expect(200)).body.data.find((o: any) => o.id === walkIn.id).customer).toBeNull();
    });
    it('a product without any price: 0 rejected; a manual price needs the right or an approval (then accepted)', async () => {
      const r0 = await sell(lv.S, [{ productId: lv.zero.id, quantity: 1, unitPrice: 0 }]).expect(409);
      expect(r0.body.message).toContain('ยังไม่ได้ตั้งราคา');
      const r = await sell(lv.S, [{ productId: lv.zero.id, quantity: 1, unitPrice: 25 }]).expect(409);
      expect(r.body.reasons.map((x: any) => x.code)).toEqual(['BELOW_PRICE_FLOOR']);
      const ok = await api('post', '/approvals/pin', lv.S, { ticket: r.body.ticket, pin: '7391' }).expect(201);
      const o = (await sell(lv.S, [{ productId: lv.zero.id, quantity: 1, unitPrice: 25 }], { approvalId: ok.body.approvalId }).expect(201)).body;
      expect((await api('get', `/orders/${o.id}`, A).expect(200)).body.approvalId).toBe(ok.body.approvalId);
      // the owner / a user with POS_DISCOUNT may type the price
      await sell(A, [{ productId: lv.zero.id, quantity: 1, unitPrice: 25 }]).expect(201);
      // with the approval rule off, a 0 for an unpriced product is still refused
      await api('put', '/approvals/rules/current', A, { belowPriceFloorNeedsApproval: false }).expect((res: any) => expect([200, 201]).toContain(res.status));
      await sell(lv.S, [{ productId: lv.zero.id, quantity: 1, unitPrice: 0 }]).expect(400);
      await api('put', '/approvals/rules/current', A, { belowPriceFloorNeedsApproval: true }).expect((res: any) => expect([200, 201]).toContain(res.status));
    });
    it('settings: start-of-bill dialog flag, level names and the levels in use (offline mirror for the POS)', async () => {
      await api('patch', '/settings', A, { posAskCustomerAtStart: true }).expect(200);
      const st = (await api('get', '/settings').expect(200)).body;
      expect(st.posAskCustomerAtStart).toBe(true);
      expect(st.levelNames[2]).toBeTruthy();
      expect(st.usedLevels).toEqual(expect.arrayContaining([1, 2, 3]));
      await api('patch', '/settings', lv.S, { posAskCustomerAtStart: false }).expect(403);
      await api('patch', '/settings', A, { posAskCustomerAtStart: false }).expect(200);
    });
    it('how many price levels: 1-5, fewer refused while a member uses a hidden level, members above it refused, prices kept', async () => {
      expect((await api('get', '/settings').expect(200)).body.priceLevelCount).toBe(5);
      for (const bad of [0, 6, 2.5, 'x']) await api('patch', '/settings', A, { priceLevelCount: bad }).expect(400);
      // a product priced at ราคา 4 keeps it after the count goes down
      const p4 = (await api('post', '/products', A, { name: 'สินค้าราคา 4 ' + Date.now(), unit: 'ชิ้น', basePrice: 50, priceLevel1: 50, priceLevel4: 41 }).expect(201)).body;
      // a member at ระดับ 4 blocks 3 levels; moved to 2 -> allowed
      const m4 = (await api('post', '/customers', A, { name: 'สมาชิกระดับ 4 ' + Date.now(), phone: '08' + String(Date.now()).slice(-8), priceLevel: 4 }).expect(201)).body;
      const refused = await api('patch', '/settings', A, { priceLevelCount: 3 }).expect(400);
      expect(refused.body.message).toContain('ระดับ 4');
      await api('patch', `/customers/${m4.id}`, A, { priceLevel: 2 }).expect(200);
      // other members of earlier tests may sit at 4-5 too: move them the same way before checking the saved count
      const db = new PrismaClient();
      const above = await db.$queryRaw<{ id: string }[]>`SELECT id FROM customers WHERE profile->>'priceLevel' IN ('4','5')`;
      for (const r of above) await api('patch', `/customers/${r.id}`, A, { priceLevel: 3 }).expect(200);
      await db.$disconnect();
      const saved = (await api('patch', '/settings', A, { priceLevelCount: 3 }).expect(200)).body;
      expect(saved.priceLevelCount).toBe(3);
      expect(saved.usedLevels.every((l: number) => l <= 3)).toBe(true);
      // a member can no longer be set above 3; an unchanged level is fine
      await api('post', '/customers', A, { name: 'สมาชิกระดับ 5 ' + Date.now(), phone: '09' + String(Date.now()).slice(-8), priceLevel: 5 }).expect(400);
      await api('patch', `/customers/${m4.id}`, A, { priceLevel: 4 }).expect(400);
      expect(Number((await api('get', `/products/${p4.id}`, A).expect(200)).body.priceLevel4)).toBe(41);
      await api('patch', '/settings', A, { priceLevelCount: 5 }).expect(200);
      expect((await api('get', '/settings').expect(200)).body.usedLevels).toEqual(expect.arrayContaining([1, 4]));
    });
  });
  describe('POS live data: every back-office edit reaches the delta syncs (docs/pos-keys-refresh.md)', () => {
    const db = new PrismaClient();
    afterAll(async () => { await db.$disconnect(); });
    const events: RealtimeEvent[] = [];
    const sub = realtimeBus.subscribe((e) => events.push(e));
    afterAll(() => sub.unsubscribe());
    let pCursor = '';
    let cCursor = '';
    const pull = async () => {
      const b = (await api('get', `/products/sync${pCursor ? `?since=${encodeURIComponent(pCursor)}` : ''}`, C).expect(200)).body;
      pCursor = b.cursor;
      return b;
    };
    const pullCustomers = async () => {
      const b = (await api('get', `/customers/sync${cCursor ? `?since=${encodeURIComponent(cCursor)}` : ''}`, C).expect(200)).body;
      cCursor = b.cursor;
      return b;
    };
    const logRows = async (table: 'product_changes' | 'customer_changes', col: string, id: string) =>
      Number((await db.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${col} = $1`, id))[0].n);
    /** one edit: a new change-log row for the product and the product (as the POS reads it) in the next delta */
    const productEdit = async (id: string, edit: () => Promise<unknown>, check: (row: any) => void) => {
      const before = await logRows('product_changes', 'product_id', id);
      await edit();
      expect(await logRows('product_changes', 'product_id', id)).toBeGreaterThan(before);
      const d = await pull();
      expect(d.full).toBe(false);
      const row = d.products.find((p: any) => p.id === id);
      expect(row).toBeDefined();
      check(row);
    };
    const tag = String(Date.now()).slice(-6);
    const ids = { p: '', cat: '', cust: '' };

    it('setup: a product with ราคา 1-5, a pack, barcode, stock; a member; first full loads', async () => {
      ids.cat = (await api('post', '/categories', A, { name: `LIVE หมวด ${tag}` }).expect(201)).body.id;
      ids.p = (await api('post', '/products', A, {
        name: `LIVE น้ำยาล้างจาน ${tag}`, unit: 'ขวด', barcodes: [`LIVE${tag}1`], basePrice: 20, priceLevel1: 20, priceLevel2: 18, priceLevel3: 16, costPrice: 8,
        packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, barcode: `LIVE${tag}6`, priceLevel1: 110, priceLevel2: 100 }],
      }).expect(201)).body.id;
      ids.cust = (await api('post', '/customers', A, { name: `LIVE ร้านส่ง ${tag}`, phone: `07${tag}12`, priceLevel: 1 }).expect(201)).body.id;
      expect((await pull()).full).toBe(true);
      expect((await pullCustomers()).full).toBe(true);
      expect(await pull()).toMatchObject({ full: false, products: [], deleted: [] });
    });

    it('ราคา 1-5 and pack prices', async () => {
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { basePrice: 25, priceLevel1: 25, priceLevel2: 22, priceLevel3: 19, priceLevel4: 17, priceLevel5: 15 }).expect(200),
        (r) => expect([r.priceLevel1, r.priceLevel2, r.priceLevel3, r.priceLevel4, r.priceLevel5].map(Number)).toEqual([25, 22, 19, 17, 15]));
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, barcode: `LIVE${tag}6`, priceLevel1: 125, priceLevel2: 105 }] }).expect(200),
        (r) => expect([Number(r.packagingUnits[0].priceLevel1), Number(r.packagingUnits[0].priceLevel2)]).toEqual([125, 105]));
    });

    it('name, manufacturer name, barcode added / changed', async () => {
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { name: `LIVE ชื่อใหม่ ${tag}`, manufacturerName: 'ผู้ผลิต LIVE' }).expect(200),
        (r) => expect([r.name, r.manufacturerName]).toEqual([`LIVE ชื่อใหม่ ${tag}`, 'ผู้ผลิต LIVE']));
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { barcodes: [`LIVE${tag}1`, `LIVE${tag}2`] }).expect(200),
        (r) => expect(r.barcodes.map((b: any) => b.barcode).sort()).toEqual([`LIVE${tag}1`, `LIVE${tag}2`]));
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { barcodes: [`LIVE${tag}3`] }).expect(200),
        (r) => expect(r.barcodes.map((b: any) => b.barcode)).toEqual([`LIVE${tag}3`]));
    });

    it('category, active / inactive, stock adjustment', async () => {
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { categoryId: ids.cat }).expect(200), (r) => expect(r.categoryId).toBe(ids.cat));
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { isActive: false }).expect(200), (r) => expect(r.isActive).toBe(false));
      await productEdit(ids.p, () => api('patch', `/products/${ids.p}`, A, { isActive: true }).expect(200), (r) => expect(r.isActive).toBe(true));
      await productEdit(ids.p, () => api('post', '/inventory/adjust', A, { productId: ids.p, type: 'SET', amount: 42, reason: 'นับสต็อก' }).expect(201), (r) => expect(Number(r.stock)).toBe(42));
    });

    it('new product and deleted product', async () => {
      const id = (await api('post', '/products', A, { name: `LIVE ใหม่ ${tag}`, unit: 'ชิ้น', basePrice: 9, priceLevel1: 9 }).expect(201)).body.id;
      expect(await logRows('product_changes', 'product_id', id)).toBeGreaterThan(0);
      expect((await pull()).products.map((p: any) => p.id)).toEqual([id]);
      await api('delete', `/products/${id}`, A).expect(200);
      expect(await pull()).toMatchObject({ full: false, products: [], deleted: [id] });
    });

    it('member price level and customer edits: customer_changes + the customer delta', async () => {
      const edit = async (body: any, check: (row: any) => void) => {
        const before = await logRows('customer_changes', 'customer_id', ids.cust);
        await api('patch', `/customers/${ids.cust}`, A, body).expect(200);
        expect(await logRows('customer_changes', 'customer_id', ids.cust)).toBeGreaterThan(before);
        const d = await pullCustomers();
        expect(d.full).toBe(false);
        const row = d.customers.find((c: any) => c.id === ids.cust);
        expect(row).toBeDefined();
        check(row);
      };
      await edit({ priceLevel: 3 }, (r) => expect(Number(r.priceLevel ?? r.profile?.priceLevel)).toBe(3));
      await edit({ name: `LIVE ร้านส่ง แก้ชื่อ ${tag}`, phone: `07${tag}13` }, (r) => expect([r.name, r.phone]).toEqual([`LIVE ร้านส่ง แก้ชื่อ ${tag}`, `07${tag}13`]));
    });

    it('settings (VAT, receipt options, price level names): settingsVersion changes and a realtime "settings" event is sent', async () => {
      const version = async () => (await api('get', '/settings', C).expect(200)).body;
      const settingsEvent = async (edit: () => Promise<unknown>) => {
        const before = (await version()).settingsVersion;
        expect(typeof before).toBe('string');
        events.length = 0;
        await new Promise((r) => setTimeout(r, 5)); // updated_at has millisecond precision
        await edit();
        await new Promise((r) => setTimeout(r, 400)); // debounce of the announcement
        expect(events.some((e) => e.entity === 'settings')).toBe(true);
        const after = await version();
        expect(after.settingsVersion).not.toBe(before);
        return after;
      };
      expect((await settingsEvent(() => api('patch', '/settings', A, { vatEnabled: true }).expect(200))).vatEnabled).toBe(true);
      expect((await settingsEvent(() => api('patch', '/settings', A, { receiptOptions: { slip: { showAddress: false } } }).expect(200))).receiptOptions.slip.showAddress).toBe(false);
      const names = { 1: 'ปลีก LIVE', 2: 'ส่ง LIVE', 3: 'ส่งพิเศษ LIVE', 4: 'ราคา 4', 5: 'ราคา 5' };
      expect((await settingsEvent(() => api('put', '/online-shop/config', A, { levelNames: names }).expect(200))).levelNames[2]).toBe('ส่ง LIVE');
      await api('patch', '/settings', A, { vatEnabled: false, receiptOptions: null }).expect(200);
    });
  });
  describe('data exports: manager PIN every time, server-enforced, audited (Round B item 6)', () => {
    const db = new PrismaClient();
    afterAll(() => db.$disconnect());
    const approve = (tok: string, kind: string, filters: unknown, pin: string) => api('post', '/exports/approve', tok, { kind, filters, pin });
    const exp = (tok: string, path: string, body: unknown, approval?: string) => {
      const r = request(app.getHttpServer()).post(`/api${path}`).set('Authorization', `Bearer ${tok}`).send(body as object);
      return approval ? r.set('x-export-approval', approval) : r;
    };

    it('products: no / wrong / reused / other-filter approval = 403; filters applied by the server; audit row', async () => {
      const tag = String(Date.now()).slice(-6);
      const cat1 = (await api('post', '/categories', A, { name: `EXP หมวด1 ${tag}` }).expect(201)).body;
      const cat2 = (await api('post', '/categories', A, { name: `EXP หมวด2 ${tag}` }).expect(201)).body;
      const mk = async (name: string, categoryId: string, stock: number, isActive = true) => {
        const p = (await api('post', '/products', A, { name: `EXP ${name} ${tag}`, categoryId, basePrice: 10, priceLevel1: 10, unit: 'ชิ้น' }).expect(201)).body;
        if (stock) await api('post', '/inventory/adjust', A, { productId: p.id, type: 'ADD', amount: stock, reason: 'e2e export' }).expect(201);
        if (!isActive) await api('post', '/products/set-active', A, { ids: [p.id], isActive: false }).expect(201);
        return p;
      };
      const a = await mk('มีของ', cat1.id, 50);
      const b = await mk('ใกล้หมด', cat1.id, 2);
      const c = await mk('หมด', cat2.id, 0);
      const d2 = await mk('ปิดใช้', cat2.id, 30, false);
      const filters = { categoryIds: [cat1.id, cat2.id].sort(), stock: 'all', status: 'all' };

      await exp(A, '/exports/products', { filters }).expect(403);
      await exp(A, '/exports/products', { filters }, randomUUID()).expect(403);
      await approve(A, 'products', filters, '0000').expect(403);
      await approve(C, 'products', filters, '7391').expect(403); // cashier: no MANAGE_INVENTORY
      await approve(A, 'nope', filters, '7391').expect(400);
      // the cashier's PIN is not a manager PIN
      await approve(A, 'products', filters, '8264').expect(403);
      const ok = (await approve(A, 'products', filters, '7391').expect(201)).body;
      expect(ok).toMatchObject({ approvedBy: expect.any(String), approvalId: expect.any(String) });
      // another filter set with this approval: refused, and it is not used up by that
      await exp(A, '/exports/products', { filters: { ...filters, stock: 'low' } }, ok.approvalId).expect(403);
      const all = (await exp(A, '/exports/products', { filters }, ok.approvalId).expect(201)).body;
      expect(all.data.map((p: any) => p.id).sort()).toEqual([a.id, b.id, c.id, d2.id].sort());
      expect(all.data.find((p: any) => p.id === a.id)).toMatchObject({ sku: a.sku, name: a.name });
      await exp(A, '/exports/products', { filters }, ok.approvalId).expect(403); // single use

      const run = async (f: any) => {
        const t = (await approve(A, 'products', f, '7391').expect(201)).body.approvalId;
        return ((await exp(A, '/exports/products', { filters: f }, t).expect(201)).body.data as any[]).map((p) => p.id).sort();
      };
      expect(await run({ categoryIds: [cat1.id], stock: 'all', status: 'all' })).toEqual([a.id, b.id].sort());
      // the disabled product's stock was set to 0 when it was disabled (docs/product-disable-zero-stock.md)
      expect(await run({ ...filters, stock: 'instock' })).toEqual([a.id, b.id].sort());
      expect(await run({ ...filters, stock: 'low' })).toEqual([b.id]);
      expect(await run({ ...filters, stock: 'nostock' })).toEqual([c.id, d2.id].sort());
      expect(await run({ ...filters, status: 'inactive' })).toEqual([d2.id]);
      expect(await run({ ...filters, status: 'active', stock: 'instock' })).toEqual([a.id, b.id].sort());

      const log = await db.auditLog.findFirst({ where: { action: 'DATA_EXPORT', entityId: ok.approvalId } });
      expect(log?.details).toMatchObject({ kind: 'products', rowCount: 4, filters, approvedBy: ok.approvedBy });
      const reqRow = await db.approvalRequest.findUnique({ where: { id: ok.approvalId } });
      expect(reqRow).toMatchObject({ type: 'DATA_EXPORT', status: 'USED', channel: 'PIN' });
    });

    it('an expired approval is refused', async () => {
      const f = { categoryIds: [], stock: 'all', status: 'all' };
      const ok = (await approve(A, 'products', f, '7391').expect(201)).body;
      await db.approvalRequest.update({ where: { id: ok.approvalId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await exp(A, '/exports/products', { filters: f }, ok.approvalId).expect(403);
    });

    it('reports: every row of a list tab in one export (not one page), equal to the paged report; P&L', async () => {
      const params = { range: 'all', start: '', end: '' };
      for (const tab of ['bestsellers', 'inventory', 'customers', 'sales', 'payments', 'purchases']) {
        const filters = { tab, params };
        await exp(A, '/exports/report', filters).expect(403);
        const t = (await approve(A, 'report', filters, '7391').expect(201)).body.approvalId;
        const r = (await exp(A, '/exports/report', filters, t).expect(201)).body;
        const key = ({ bestsellers: 'allProducts', inventory: 'items', customers: 'allCustomers' } as Record<string, string>)[tab];
        if (key) {
          const one = (await api('get', `/reports/tabs?range=all&tab=${tab}&page=1&limit=500`, A).expect(200)).body[tab];
          expect(r.data[key]).toHaveLength(one.total);
          expect(r.rowCount).toBe(one.total);
        }
      }
      const filters = { from: '2020-01-01', to: '2099-12-31' };
      const t = (await approve(A, 'profit-loss', filters, '7391').expect(201)).body.approvalId;
      const pl = (await exp(A, '/exports/profit-loss', filters, t).expect(201)).body.data;
      const direct = (await api('get', '/finance/profit-loss?from=2020-01-01&to=2099-12-31', A).expect(200)).body;
      expect(pl.netProfit).toBe(direct.netProfit);
    });
  });
  describe('dashboard creditors / upcoming expenses (Round B item 8): server numbers equal the payables page', () => {
    it('creditors total = payables card; overdue / due soon by the due date; window from the setting or ?days', async () => {
      const tag = String(Date.now()).slice(-6);
      const sup = (await api('post', '/suppliers', A, { name: `เจ้าหนี้แดชบอร์ด ${tag}`, creditTerms: 30 }).expect(201)).body;
      const prod = (await api('post', '/products', A, { name: `OBL สินค้า ${tag}`, basePrice: 20, priceLevel1: 20, unit: 'ชิ้น' }).expect(201)).body;
      const day = 86400000;
      const ymd = (t: number) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
      const mkPo = async (qty: number, cost: number, dueDate: string) => {
        const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', dueDate, items: [{ productId: prod.id, quantity: qty, unitCost: cost }] }).expect(201)).body;
        await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: qty, unitCost: cost }] }).expect(201);
        return po;
      };
      const late = await mkPo(2, 100, ymd(Date.now() - 3 * day)); // overdue 200
      const soon = await mkPo(3, 50, ymd(Date.now() + 2 * day)); // due in 2 days 150
      const later = await mkPo(1, 70, ymd(Date.now() + 20 * day)); // outside 7 days 70
      const cats = (await api('get', '/finance/expense-categories', A).expect(200)).body;
      await api('post', '/finance/recurring', A, { name: `ค่าเช่า ${tag}`, categoryId: cats[0].id, amount: 5000, frequency: 'MONTHLY', dayOfMonth: 1, firstDueDate: ymd(Date.now() + 3 * day) }).expect(201);
      await api('post', '/finance/recurring', A, { name: `ค่าเน็ต ${tag}`, categoryId: cats[0].id, amount: 600, frequency: 'MONTHLY', dayOfMonth: 1, firstDueDate: ymd(Date.now() - 3 * day) }).expect(201);

      const o = (await api('get', '/dashboard/obligations', A).expect(200)).body;
      const pay = (await api('get', '/payables/bills?limit=1', A).expect(200)).body;
      expect(o.days).toBe(7);
      expect(o.creditors.total).toBeCloseTo(pay.summary.totalOutstanding, 2);
      const mine = o.creditors.suppliers.find((r: any) => r.supplierId === sup.id);
      expect(mine).toMatchObject({ billCount: 3, owed: 420, overdueCount: 1, overdueAmount: 200 });
      expect(o.creditors.overdueAmount).toBeGreaterThanOrEqual(200);
      const ids = o.upcoming.items.map((i: any) => i.id);
      expect(ids).toContain(late.id);
      expect(ids).toContain(soon.id);
      expect(ids).not.toContain(later.id);
      expect(o.upcoming.items.find((i: any) => i.id === late.id)).toMatchObject({ overdue: true, amount: 200, link: `/payables?search=${encodeURIComponent(late.poNumber)}` });
      const rent = o.upcoming.items.find((i: any) => i.label === `ค่าเช่า ${tag}`);
      expect(rent).toMatchObject({ kind: 'RECURRING', overdue: false, amount: 5000, link: '/finance?view=recurring' });
      expect(o.upcoming.items.find((i: any) => i.label === `ค่าเน็ต ${tag}`)).toMatchObject({ overdue: true, amount: 600 });
      expect(o.upcoming.overdueAmount).toBeCloseTo(o.upcoming.items.filter((i: any) => i.overdue).reduce((t: number, i: any) => t + i.amount, 0), 2);
      // a wider window from ?days and from the setting
      expect((await api('get', '/dashboard/obligations?days=30', A).expect(200)).body.upcoming.items.map((i: any) => i.id)).toContain(later.id);
      await api('patch', '/settings', A, { dashboardDueDays: 30 }).expect(200);
      expect((await api('get', '/dashboard/obligations', A).expect(200)).body.days).toBe(30);
      await api('patch', '/settings', A, { dashboardDueDays: 0 }).expect(400);
      await api('patch', '/settings', A, { dashboardDueDays: 7 }).expect(200);
      // the dashboard right (VIEW_REPORTS); a plain cashier is refused
      await api('get', '/dashboard/obligations', C).expect(403);
    });
  });
  describe('LINE staff group: webhook (signature), group pick, test message, new-order alert + reminders (Round B item 10)', () => {
    const db = new PrismaClient();
    const SECRET = '0123456789abcdef0123456789abcdef';
    const GROUP = 'C' + 'a1'.repeat(16);
    const CHAT_USER = 'U' + 'c3'.repeat(16);
    const CHAT_MEMBER = 'U' + 'e7'.repeat(16);
    const pushes: { to: string; text: string; messages: any[] }[] = [];
    const quota = { type: 'limited', value: 200, used: 10 };
    let lineServer: httpModule.Server;
    let staff: LineStaffService;
    const sign = (raw: string) => createHmac('sha256', SECRET).update(raw).digest('base64');
    const hook = (raw: string, sig?: string, headers: Record<string, string> = {}) => {
      const r = request(app.getHttpServer()).post('/api/public/line/webhook').set('content-type', 'application/json');
      if (sig !== undefined) r.set('x-line-signature', sig);
      for (const [k, v] of Object.entries(headers)) r.set(k, v);
      return r.send(raw);
    };
    const mkOrder = async (n: number) => db.onlineOrder.create({
      data: {
        orderNo: `WBTEST-${Date.now()}-${n}`, lineUserId: 'U' + 'b2'.repeat(16), fulfillment: 'PICKUP', contactName: `ลูกค้ากลุ่ม ${n}`, contactPhone: '0812345678',
        subtotal: 300, deliveryFee: 0, totalAmount: 300,
      },
    });

    beforeAll(async () => {
      lineServer = httpModule.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          res.setHeader('content-type', 'application/json');
          if (req.url === '/v2/bot/message/push') {
            const b = JSON.parse(body);
            pushes.push({ to: b.to, text: b.messages?.[0]?.text || '', messages: b.messages || [] });
            res.end('{}');
          } else if (req.url === `/v2/bot/profile/${CHAT_USER}`) {
            res.end(JSON.stringify({ userId: CHAT_USER, displayName: 'คุณแชต ทดสอบ' }));
          } else if (req.url === `/v2/bot/group/${GROUP}/summary`) {
            res.end(JSON.stringify({ groupId: GROUP, groupName: 'พนักงานร้าน ทดสอบ' }));
          } else if (req.url === '/v2/bot/message/quota') {
            res.end(JSON.stringify({ type: quota.type, value: quota.value }));
          } else if (req.url === '/v2/bot/message/quota/consumption') {
            res.end(JSON.stringify({ totalUsage: quota.used }));
          } else {
            res.statusCode = 404;
            res.end('{}');
          }
        });
      });
      await new Promise<void>((r) => lineServer.listen(0, '127.0.0.1', () => r()));
      process.env.LINE_API_BASE = `http://127.0.0.1:${(lineServer.address() as any).port}`;
      staff = app.get(LineStaffService);
    });
    afterAll(async () => {
      delete process.env.LINE_API_BASE;
      await new Promise((r) => lineServer?.close(r));
      await db.$disconnect();
    });

    it('webhook: no secret / bad signature = 401; a signed join records the group (also through the tunnel); other paths stay closed', async () => {
      const raw = JSON.stringify({ destination: 'Uxx', events: [{ type: 'join', source: { type: 'group', groupId: GROUP }, timestamp: Date.now() }] });
      await api('put', '/online-shop/config', A, { channelSecret: '' }).expect(200);
      await hook(raw, sign(raw)).expect(401); // no secret configured yet
      await api('put', '/online-shop/config', A, { channelSecret: 'not-a-secret' }).expect(400);
      await api('put', '/online-shop/config', A, { channelSecret: SECRET, messagingToken: 'x'.repeat(40) }).expect(200);
      await hook(raw).expect(401);
      await hook(raw, 'AAAA').expect(401);
      await hook(raw, sign(raw + ' ')).expect(401);
      expect(await db.lineGroup.count()).toBe(0);
      // LINE's "Verify" button: empty events, signed
      const verify = JSON.stringify({ destination: 'Uxx', events: [] });
      expect((await hook(verify, sign(verify)).expect(200)).body).toEqual({ ok: true });
      // through the Cloudflare tunnel (cf-ray): this exact path is open
      await hook(raw, sign(raw), { 'cf-ray': '8f00aa-SIN' }).expect(200);
      expect(await db.lineGroup.findUnique({ where: { groupId: GROUP } })).toMatchObject({ name: 'พนักงานร้าน ทดสอบ', leftAt: null });
      expect(lineSignatureOk(raw, sign(raw), SECRET)).toBe(true);
      // the rest of the API stays closed to the tunnel
      await request(app.getHttpServer()).post('/api/public/line/other').set('cf-ray', 'x').send({}).expect(404);
      await request(app.getHttpServer()).get('/api/online-shop/line/groups').set('cf-ray', 'x').set('Authorization', `Bearer ${A}`).expect(404);
      // the admin sees the group; the secret is never sent back
      const g = (await api('get', '/online-shop/line/groups', A).expect(200)).body;
      expect(g).toMatchObject({ hasChannelSecret: true, staffGroupId: null, webhookPath: '/api/public/line/webhook' });
      expect(g.groups).toEqual([expect.objectContaining({ groupId: GROUP, name: 'พนักงานร้าน ทดสอบ', left: false, selected: false })]);
      const cfg = (await api('get', '/online-shop/config', A).expect(200)).body;
      expect(cfg.hasChannelSecret).toBe(true);
      expect(JSON.stringify(cfg)).not.toContain(SECRET);
      await api('get', '/online-shop/line/groups', C).expect(403);
    });

    it('customer chats (1:1) are recorded for the POS alert; the server never answers; "ตอบแล้ว" clears (docs/pos-line-chat-alert.md)', async () => {
      const msg = (userId: string, id: string, message: Record<string, unknown>, at = Date.now()) =>
        ({ type: 'message', mode: 'active', timestamp: at, webhookEventId: `ev${id}`, replyToken: `rt${id}`, source: { type: 'user', userId }, message: { id, ...message } });
      const send = (events: unknown[]) => { const raw = JSON.stringify({ destination: 'Uxx', events }); return hook(raw, sign(raw)); };
      const waiting = async (token = C) => (await api('get', '/online-shop/line-chats/waiting', token).expect(200)).body;
      const pushed = pushes.length;
      expect(await waiting()).toEqual({ count: 0, latestAt: null, chats: [] });
      // a forged call records nothing
      const forged = JSON.stringify({ destination: 'Uxx', events: [msg(CHAT_USER, '9001', { type: 'text', text: 'ปลอม' })] });
      await hook(forged, 'AAAA').expect(401);
      expect((await waiting()).count).toBe(0);
      // a text message: the name comes from LINE's profile
      const t1 = Date.now() - 60_000;
      await send([msg(CHAT_USER, '1001', { type: 'text', text: '  มีถ่าน AA\nไหมคะ  ' }, t1)]).expect(200);
      let w = await waiting();
      expect(w).toMatchObject({ count: 1, latestAt: new Date(t1).toISOString() });
      expect(w.chats).toEqual([{ lineUserId: CHAT_USER, name: 'คุณแชต ทดสอบ', text: 'มีถ่าน AA ไหมคะ', at: new Date(t1).toISOString(), waiting: 1 }]);
      // LINE re-sends the same event: counted once; a sticker adds one; group messages are not customer chats
      await send([msg(CHAT_USER, '1001', { type: 'text', text: 'มีถ่าน AA ไหมคะ' }, t1)]).expect(200);
      await send([msg(CHAT_USER, '1002', { type: 'sticker', packageId: '1', stickerId: '2' }), { ...msg(CHAT_USER, '1003', { type: 'text', text: 'ในกลุ่ม' }), source: { type: 'group', groupId: GROUP, userId: CHAT_USER } }]).expect(200);
      w = await waiting();
      expect(w.count).toBe(1);
      expect(w.chats[0]).toMatchObject({ text: '[สติกเกอร์]', waiting: 2 });
      // a member who used the shop: the member's name
      const cust = (await api('post', '/customers', A, { name: 'คุณสมาชิก แชต', phone: '0899000111' }).expect(201)).body;
      await db.shopVisitor.create({ data: { lineUserId: CHAT_MEMBER, displayName: 'line-name', customerId: cust.id } });
      await send([msg(CHAT_MEMBER, '2001', { type: 'image', contentProvider: { type: 'line' } })]).expect(200);
      w = await waiting();
      expect(w.count).toBe(2);
      expect(w.chats[0]).toMatchObject({ lineUserId: CHAT_MEMBER, name: 'คุณสมาชิก แชต', text: '[รูปภาพ]', waiting: 1 });
      // the server never replies or pushes to the customer (OA Manager chat stays the shop's)
      expect(pushes.length).toBe(pushed);
      // "ตอบแล้ว" for one chat, then for all - but a message newer than what the cashier saw keeps waiting
      expect((await api('post', '/online-shop/line-chats/seen', C, { lineUserId: CHAT_MEMBER }).expect(201)).body).toEqual({ cleared: 1 });
      expect((await waiting()).count).toBe(1);
      const sawAt = (await waiting()).latestAt;
      await send([msg(CHAT_USER, '1004', { type: 'text', text: 'ยังอยู่ไหมคะ' }, Date.now() + 1000)]).expect(200);
      expect((await api('post', '/online-shop/line-chats/seen', C, { before: sawAt }).expect(201)).body).toEqual({ cleared: 0 });
      expect((await waiting()).chats[0]).toMatchObject({ text: 'ยังอยู่ไหมคะ', waiting: 3 });
      expect((await api('post', '/online-shop/line-chats/seen', C, {}).expect(201)).body).toEqual({ cleared: 1 });
      expect(await waiting()).toEqual({ count: 0, latestAt: null, chats: [] });
      expect(await db.lineChat.findUnique({ where: { lineUserId: CHAT_USER } })).toMatchObject({ waiting: 0, seenById: expect.any(String) });
      // POS_SELL only; previews are short
      await request(app.getHttpServer()).get('/api/online-shop/line-chats/waiting').expect(401);
      expect(linePreview({ type: 'text', text: 'ก'.repeat(300) })).toHaveLength(120);
      expect(linePreview({ type: 'location' })).toBe('[ตำแหน่ง]');
      expect(linePreview({ type: 'unknown' })).toBe('[ข้อความ]');
    });

    it('pick the group (only a known one), send a test message', async () => {
      await api('put', '/online-shop/config', A, { staffGroupId: 'C' + 'ff'.repeat(16) }).expect(400);
      await api('put', '/online-shop/config', A, { staffGroupId: 'bad' }).expect(400);
      await api('put', '/online-shop/config', A, { staffGroupId: GROUP, backOfficeUrl: 'http://192.168.1.10:3000' }).expect(200);
      expect((await api('get', '/online-shop/line/groups', A).expect(200)).body).toMatchObject({ staffGroupId: GROUP, backOfficeUrl: 'http://192.168.1.10:3000' });
      pushes.length = 0;
      const r = (await api('post', `/online-shop/line/groups/${GROUP}/test`, A).expect(201)).body;
      expect(r.ok).toBe(true);
      expect(pushes).toEqual([expect.objectContaining({ to: GROUP, text: expect.stringContaining('ทดสอบ') })]);
    });

    it('new order: alert at once, then a reminder every 10 min while NEW and unclaimed, max 6; logged on the order; survives a restart', async () => {
      pushes.length = 0;
      const o = await mkOrder(1);
      await staff.orderPlaced(o.id);
      await staff.runDue(new Date());
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({ to: GROUP });
      expect(pushes[0].text).toContain(`ออเดอร์ออนไลน์ใหม่ ${o.orderNo}`);
      expect(pushes[0].text).toContain('ลูกค้ากลุ่ม 1');
      expect(pushes[0].text).toContain('฿300.00');
      expect(pushes[0].text).toContain('รับเองที่ร้าน');
      expect(pushes[0].text).toContain(`http://192.168.1.10:3000/online-orders?id=${o.id}`);
      const t0 = Date.now();
      await staff.runDue(new Date(t0 + 5 * 60_000));
      expect(pushes).toHaveLength(1); // not yet
      // a "restart": a fresh service instance reads the schedule from the database
      const fresh = new LineStaffService(app.get(PrismaService), app.get(LineService), app.get(LineChatService));
      for (let i = 1; i <= 8; i++) await fresh.runDue(new Date(t0 + i * 10 * 60_000 + 1000));
      expect(pushes).toHaveLength(7); // 1 alert + 6 reminders, then it stops
      expect(pushes[1].text).toContain('เตือนครั้งที่ 1/6');
      expect(pushes[6].text).toContain('เตือนครั้งที่ 6/6');
      const row = await db.onlineOrder.findUniqueOrThrow({ where: { id: o.id } });
      expect(row).toMatchObject({ staffAlertCount: 7, staffAlertNextAt: null });
      const d = (await api('get', `/online-shop/orders/${o.id}`, A).expect(200)).body;
      expect(d.staffAlerts.log).toHaveLength(7);
      expect(d.staffAlerts.log.every((l: any) => l.ok)).toBe(true);
      expect(d.staffAlerts.log[0].result).toContain('เตือนครั้งที่ 6');
    });

    it('new order with an https shop address: the alert carries the bill picture (lines, picks, notes); reminders are text (docs/online-order-staff-image.md)', async () => {
      const before = await db.onlineShopConfig.findUnique({ where: { id: 1 }, select: { publicBaseUrl: true } });
      await db.onlineShopConfig.update({ where: { id: 1 }, data: { publicBaseUrl: 'https://shop.example.com' } });
      try {
        const product = await db.product.findFirstOrThrow({ where: { isActive: true }, select: { id: true } });
        const o = await db.onlineOrder.create({
          data: {
            orderNo: `WBPIC-${Date.now()}`, lineUserId: 'U' + 'b2'.repeat(16), fulfillment: 'DELIVERY', contactName: 'ลูกค้ารูปบิล', contactPhone: '0812345678', address: '9 ถนนทดสอบ',
            subtotal: 290, deliveryFee: 40, totalAmount: 330,
            items: { create: [
              { productId: product.id, productName: 'สีทาบ้าน', unitName: 'กระป๋อง', quantity: 2, unitPrice: 120, total: 240, sortOrder: 0, note: 'ขอสีเข้ม', variantPicks: [{ name: 'ขาว', qty: 1 }, { name: 'ครีม', qty: 1 }] },
              { productId: product.id, productName: 'แปรง', unitName: 'อัน', quantity: 1, unitPrice: 50, total: 50, sortOrder: 1 },
            ] },
          },
        });
        pushes.length = 0;
        await staff.orderPlaced(o.id);
        await staff.runDue(new Date());
        expect(pushes).toHaveLength(1); // one push: the text, then the picture
        const [text, pic, ...rest] = pushes[0].messages;
        expect(rest).toEqual([]);
        expect(text.text).toContain(`ออเดอร์ออนไลน์ใหม่ ${o.orderNo}`);
        expect(pic).toMatchObject({ type: 'image', originalContentUrl: expect.stringMatching(/^https:\/\/shop\.example\.com\/api\/public\/shop\/bill\/[0-9a-f-]{36}\.jpg\?s=/), previewImageUrl: expect.stringMatching(/-p\.jpg\?s=/) });
        // LINE loads it through the signed link (a wrong signature gets nothing)
        const url = new URL(pic.originalContentUrl);
        const img = await request(app.getHttpServer()).get(url.pathname + url.search).expect(200);
        expect(img.headers['content-type']).toContain('image/jpeg');
        expect(img.body.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        await request(app.getHttpServer()).get(url.pathname + '?s=AAAA').expect(404);
        const log = (await api('get', `/online-shop/orders/${o.id}`, A).expect(200)).body.staffAlerts.log;
        expect(log[0].result).toContain('พร้อมรูปบิล 1 รูป');
        // a reminder: text only
        await staff.runDue(new Date(Date.now() + 11 * 60_000));
        expect(pushes).toHaveLength(2);
        expect(pushes[1].messages).toHaveLength(1);
        expect(pushes[1].text).toContain('เตือนครั้งที่ 1/6');
        await db.onlineOrder.update({ where: { id: o.id }, data: { staffAlertNextAt: null } });
      } finally {
        await db.onlineShopConfig.update({ where: { id: 1 }, data: { publicBaseUrl: before?.publicBaseUrl ?? null } });
      }
    });

    it('claimed or accepted: no more reminders; quota used up: nothing sent, logged', async () => {
      pushes.length = 0;
      const o = await mkOrder(2);
      await staff.orderPlaced(o.id);
      await staff.runDue(new Date());
      expect(pushes).toHaveLength(1);
      await api('post', `/online-shop/orders/${o.id}/claim`, A, {}).expect(201);
      await staff.runDue(new Date(Date.now() + 11 * 60_000));
      expect(pushes).toHaveLength(1);
      expect((await db.onlineOrder.findUniqueOrThrow({ where: { id: o.id } })).staffAlertNextAt).toBeNull();

      quota.used = 200; // this month's quota is used up
      const q = await mkOrder(3);
      const fresh = new LineStaffService(app.get(PrismaService), app.get(LineService), app.get(LineChatService)); // no cached quota
      await fresh.orderPlaced(q.id);
      await fresh.runDue(new Date());
      expect(pushes).toHaveLength(1);
      const logs = await db.onlineOrderLineLog.findMany({ where: { onlineOrderId: q.id } });
      expect(logs).toEqual([expect.objectContaining({ ok: false, result: expect.stringContaining('โควตา') })]);
      quota.used = 10;
      // no group chosen: nothing sent, logged, schedule stopped
      await api('put', '/online-shop/config', A, { staffGroupId: '' }).expect(200);
      const r = await mkOrder(4);
      await staff.orderPlaced(r.id);
      await staff.runDue(new Date());
      expect(pushes).toHaveLength(1);
      expect((await db.onlineOrderLineLog.findFirstOrThrow({ where: { onlineOrderId: r.id } })).result).toContain('ยังไม่ได้เลือกกลุ่ม');
      await api('put', '/online-shop/config', A, { messagingToken: '', channelSecret: '' }).expect(200);
    });
  });
  describe('product form stock field: opening stock on create, adjustment on edit (docs/product-form-bank-logos.md)', () => {
    const sp: Record<string, any> = {};
    const movesOf = async (id: string) => (await api('get', `/inventory/movements?productId=${id}`, A).expect(200)).body;
    const stockOf = async (id: string) => Number((await api('get', `/products/${id}/stock`, A).expect(200)).body.computedStock);
    it('create with stockQuantity = one opening movement (cost = the form cost, user recorded)', async () => {
      const tag = randomUUID().slice(0, 6);
      sp.p = (await api('post', '/products', A, { name: `สต็อกจากฟอร์ม ${tag}`, basePrice: 50, priceLevel1: 50, costPrice: 30, unit: 'ชิ้น', stockQuantity: 24 }).expect(201)).body;
      expect(await stockOf(sp.p.id)).toBe(24);
      const moves = await movesOf(sp.p.id);
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ type: 'ADJUST_ADD', quantityChange: 24, reason: 'สต็อกเริ่มต้น (เพิ่มสินค้าใหม่)' });
      expect(moves[0].userName).toBeTruthy();
      // no stock field = no movement
      const plain = (await api('post', '/products', A, { name: `ไม่มีสต็อก ${tag}`, basePrice: 5, unit: 'ชิ้น' }).expect(201)).body;
      expect(await movesOf(plain.id)).toHaveLength(0);
      sp.tag = tag;
    });
    it('edit: a changed stock goes through the adjustment service (difference, reason, stock card); unchanged = nothing', async () => {
      await api('patch', `/products/${sp.p.id}`, A, { name: `สต็อกจากฟอร์ม ${sp.tag} แก้`, stockQuantity: 20, expectedStock: 24 }).expect(200);
      expect(await stockOf(sp.p.id)).toBe(20);
      const moves = await movesOf(sp.p.id);
      expect(moves[0]).toMatchObject({ type: 'ADJUST_SUB', quantityChange: -4, previousStock: 24, currentStock: 20, reason: 'ปรับจากหน้าแก้ไขสินค้า' });
      // same value: no new movement; no stock field: none either
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: 20, expectedStock: 20 }).expect(200);
      await api('patch', `/products/${sp.p.id}`, A, { name: `สต็อกจากฟอร์ม ${sp.tag} แก้ 2` }).expect(200);
      expect(await movesOf(sp.p.id)).toHaveLength(2);
      // the paged stock card shows it too
      const card = (await api('get', `/inventory/movements/page?productId=${sp.p.id}`, A).expect(200)).body;
      expect(card.data[0].reason).toBe('ปรับจากหน้าแก้ไขสินค้า');
    });
    it('concurrency: stock changed after the form opened -> 409 STOCK_CHANGED, nothing of the form saved', async () => {
      // a sale happened meanwhile (another terminal): 20 -> 19
      await api('post', '/inventory/adjust', A, { productId: sp.p.id, type: 'SUB', amount: 1, reason: 'ขายจากอีกเครื่อง' }).expect(201);
      const r = await api('patch', `/products/${sp.p.id}`, A, { name: 'ชื่อที่ไม่ควรถูกบันทึก', stockQuantity: 30, expectedStock: 20 }).expect(409);
      expect(r.body).toMatchObject({ code: 'STOCK_CHANGED', currentStock: 19, expectedStock: 20 });
      expect(await stockOf(sp.p.id)).toBe(19);
      expect((await api('get', `/products/${sp.p.id}`, A)).body.name).toBe(`สต็อกจากฟอร์ม ${sp.tag} แก้ 2`);
      // without the value the user saw: refused (never overwrite blindly)
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: 30 }).expect(400);
      // with the new value: applied
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: 30, expectedStock: 19 }).expect(200);
      expect(await stockOf(sp.p.id)).toBe(30);
    });
    it('permission (same as stock adjustment), validation, bundles', async () => {
      await api('patch', `/products/${sp.p.id}`, C, { stockQuantity: 1, expectedStock: 30 }).expect(403);
      await api('post', '/products', C, { name: 'x', basePrice: 1, stockQuantity: 5 }).expect(403);
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: -1, expectedStock: 30 }).expect(400);
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: 1.234, expectedStock: 30 }).expect(400);
      await api('patch', `/products/${sp.p.id}`, A, { stockQuantity: '5', expectedStock: 30 }).expect(400);
      const bundle = await api('post', '/products', A, { name: `ชุด ${sp.tag}`, basePrice: 99, isBundle: true, bundleItems: [{ childProductId: sp.p.id, quantity: 2 }], stockQuantity: 3 });
      expect(bundle.status).toBe(400);
      expect(await stockOf(sp.p.id)).toBe(30);
    });
  });
  describe('bank logos + receiving account on transfer payments (docs/product-form-bank-logos.md)', () => {
    const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const bl: Record<string, any> = {};
    it('bank field + own logo: validated (codes, PNG/JPEG/WebP by bytes, size), SVG refused, cleared with null', async () => {
      const scb = (await api('post', '/bank-accounts', A, { bankName: 'ธนาคารไทยพาณิชย์ (SCB)', bankCode: 'SCB', accountName: 'ร้าน E2E โลโก้', accountNumber: '777-1-00001-1' }).expect(201)).body;
      expect(scb).toMatchObject({ bankCode: 'SCB', logoUrl: null });
      await api('patch', `/bank-accounts/${scb.id}`, A, { bankCode: 'XYZ' }).expect(400);
      await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+' }).expect(400);
      await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: 'data:image/png;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+' }).expect(400);
      await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: 'https://example.com/x.png' }).expect(400);
      // too big: refused (400 by the check; the test app's 100 KB body limit may answer 413 first)
      expect([400, 413]).toContain((await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: `data:image/png;base64,iVBORw0KGgo${'A'.repeat(210000)}` })).status);
      await api('patch', `/bank-accounts/${scb.id}`, C, { logoUrl: `data:image/png;base64,${PNG_1PX}` }).expect(403);
      const withLogo = (await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: `data:image/png;base64,${PNG_1PX}` }).expect(200)).body;
      expect(withLogo.logoUrl).toBe(`data:image/png;base64,${PNG_1PX}`);
      expect((await api('get', '/bank-accounts', C).expect(200)).body.find((b: any) => b.id === scb.id)).toMatchObject({ bankCode: 'SCB' });
      expect((await api('patch', `/bank-accounts/${scb.id}`, A, { logoUrl: null }).expect(200)).body.logoUrl).toBeNull();
      bl.scb = scb;
      bl.kbank = (await api('post', '/bank-accounts', A, { bankName: 'ธนาคารกสิกรไทย (KBank)', bankCode: 'KBANK', accountName: 'ร้าน E2E โลโก้ 2', accountNumber: '777-1-00002-2' }).expect(201)).body;
    });
    it('a transfer / QR payment records the chosen account (order payment + that bank in the ledger)', async () => {
      const shift = (await api('post', '/shifts/open', C, { startingCash: 0, terminalId: `e2e-bank-${randomUUID().slice(0, 6)}` }).expect(201)).body.shift;
      const prod = (await api('post', '/products', A, { name: `โอนเข้าบัญชี ${randomUUID().slice(0, 6)}`, basePrice: 120, priceLevel1: 120, unit: 'ชิ้น', stockQuantity: 10 }).expect(201)).body;
      const accounts = async () => (await api('get', '/finance/accounts', A).expect(200)).body;
      const bankBal = async (bankId: string) => Number((await accounts()).find((a: any) => a.bankAccountId === bankId)?.balance || 0);
      const before = { scb: await bankBal(bl.scb.id), kbank: await bankBal(bl.kbank.id) };
      const order = (await api('post', '/orders/checkout', C, {
        clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId: prod.id, quantity: 2, unitPrice: 120 }],
        payments: [{ method: 'QR_PROMPTPAY', amount: 240, bankAccountId: bl.scb.id, referenceNo: 'ธนาคารไทยพาณิชย์ (SCB) (777-1-00001-1)' }],
      }).expect(201)).body;
      const full = (await api('get', `/orders/${order.id}`, A).expect(200)).body;
      expect(full.payments).toHaveLength(1);
      expect(full.payments[0]).toMatchObject({ method: 'QR_PROMPTPAY', bankAccountId: bl.scb.id });
      expect(await bankBal(bl.scb.id)).toBeCloseTo(before.scb + 240, 2);
      expect(await bankBal(bl.kbank.id)).toBeCloseTo(before.kbank, 2);
      // an unknown account id is not recorded (the default bank takes the money)
      const other = (await api('post', '/orders/checkout', C, {
        clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId: prod.id, quantity: 1, unitPrice: 120 }],
        payments: [{ method: 'QR_PROMPTPAY', amount: 120, bankAccountId: randomUUID() }],
      }).expect(201)).body;
      expect((await api('get', `/orders/${other.id}`, A)).body.payments[0].bankAccountId).toBeNull();
    });
  });
  describe('delete a used product with a replacement (owner 2026-11-26, docs/round-shift-today-bundle-replace.md)', () => {
    const r: Record<string, any> = {};
    const mk = async (name: string, extra: any = {}) =>
      (await api('post', '/products', A, { name, basePrice: 50, priceLevel1: 50, costPrice: 30, unit: 'ชิ้น', ...extra }).expect(201)).body;
    it('setup: an old product sold, in a bundle and with a supplier; a replacement', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'ผู้ขายสินค้าทดแทน e2e' }).expect(201)).body;
      r.sup = sup;
      r.old = await mk('ท่อพีวีซี 1 นิ้ว รุ่นเก่า e2e', { sku: 'OLD-RPL-E2E', barcodes: ['8850000099001'], supplierEntries: [{ supplierId: sup.id, unitCost: 30 }] });
      r.neo = await mk('ท่อพีวีซี 1 นิ้ว รุ่นใหม่ e2e', { sku: 'NEW-RPL-E2E', basePrice: 55, priceLevel1: 55 });
      r.bundle = await mk('ชุดท่อ e2e แทนที่', { isBundle: true, bundleItems: [{ childProductId: r.old.id, quantity: 2 }, { childProductId: r.neo.id, quantity: 1 }] });
      r.otherBundle = await mk('ชุดอื่น e2e แทนที่', { isBundle: true, bundleItems: [{ childProductId: r.neo.id, quantity: 1 }] });
      await api('post', '/inventory/adjust', A, { productId: r.old.id, type: 'ADD', amount: 5, reason: 'ยอดยกมา' }).expect(201);
      r.shift = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-replace' }).expect(201)).body.shift;
      r.order = (await api('post', '/orders/checkout', A, {
        clientOrderId: randomUUID(), shiftId: r.shift.id,
        items: [{ productId: r.old.id, quantity: 2, unitPrice: 48 }], payments: [{ method: 'CASH', amount: 96 }],
      }).expect(201)).body;
    });
    it('check: counts what moves; stock not 0 / same product / a bundle as replacement / cashier are refused', async () => {
      const c = (await api('get', `/products/${r.old.id}/replace-check?replacementId=${r.neo.id}`, A).expect(200)).body;
      expect(c.counts).toMatchObject({ SALE: 1, SALE_LINE: 1, BUNDLE: 1 });
      expect(c.counts.MOVEMENT).toBeGreaterThanOrEqual(2);
      expect(c.texts).toEqual(expect.arrayContaining(['บิลขาย 1 ใบ', 'ชุดสินค้าที่มีสินค้านี้ 1 ชุด']));
      expect(c.problems.map((p: any) => p.code)).toEqual(['STOCK_NOT_ZERO']);
      const refused = await api('post', `/products/${r.old.id}/replace`, A, { replacementId: r.neo.id }).expect(409);
      expect(refused.body.code).toBe('STOCK_NOT_ZERO');
      expect(refused.body.message).toContain('ยังมีสต็อก 3 ชิ้น');
      await api('post', '/inventory/adjust', A, { productId: r.old.id, type: 'SET', amount: 0, reason: 'ปรับก่อนลบ' }).expect(201);
      expect((await api('post', `/products/${r.old.id}/replace`, A, { replacementId: r.old.id }).expect(409)).body.code).toBe('SAME_PRODUCT');
      expect((await api('post', `/products/${r.old.id}/replace`, A, { replacementId: r.otherBundle.id }).expect(409)).body.code).toBe('KIND_MISMATCH');
      await api('post', `/products/${r.old.id}/replace`, C, { replacementId: r.neo.id }).expect(403);
      const ok = (await api('get', `/products/${r.old.id}/replace-check?replacementId=${r.neo.id}`, A).expect(200)).body;
      expect(ok.canReplace).toBe(true);
    });
    it('replace: one transaction moves the history; bills keep the original name / code / prices', async () => {
      const done = (await api('post', `/products/${r.old.id}/replace`, A, { replacementId: r.neo.id, moveBarcodes: true }).expect(201)).body;
      expect(done).toMatchObject({ replaced: true, id: r.old.id });
      // the old bill: original name / code, amounts unchanged
      const bill = (await api('get', `/orders/${r.order.id}`, A).expect(200)).body;
      expect(bill.items[0].product.name).toBe('ท่อพีวีซี 1 นิ้ว รุ่นเก่า e2e');
      expect(bill.items[0].product.sku).toBe('OLD-RPL-E2E');
      expect(bill.items[0].product.id).toBe(r.neo.id);
      expect(Number(bill.items[0].unitPrice)).toBe(48);
      expect(Number(bill.totalAmount)).toBe(96);
      const db = new PrismaClient();
      try {
        expect(await db.product.count({ where: { id: r.old.id } })).toBe(0);
        expect(await db.orderItem.count({ where: { productId: r.neo.id, orderId: r.order.id } })).toBe(1);
        // the bundle now holds the replacement once (2 + 1)
        const rows = await db.productBundleItem.findMany({ where: { bundleProductId: r.bundle.id } });
        expect(rows.map((x) => [x.childProductId, Number(x.quantity)])).toEqual([[r.neo.id, 3]]);
        expect(await db.productSupplier.count({ where: { productId: r.neo.id, supplierId: r.sup.id } })).toBe(1);
        expect((await db.productReplacement.findUnique({ where: { oldProductId: r.old.id } }))?.replacementProductId).toBe(r.neo.id);
        expect(await db.auditLog.count({ where: { action: 'PRODUCT_REPLACE', entityId: r.old.id } })).toBe(1);
        // replacement stock unchanged (0), its stock card has the old movements with their original names
        const moves = (await api('get', `/inventory/movements?productId=${r.neo.id}`, A).expect(200)).body;
        expect(moves.some((m: any) => m.productName === 'ท่อพีวีซี 1 นิ้ว รุ่นเก่า e2e')).toBe(true);
        expect((await api('get', `/products/${r.neo.id}/stock`, A).expect(200)).body).toBeDefined();
      } finally {
        await db.$disconnect();
      }
      // barcode moved: scanning the old code finds the replacement
      expect((await api('get', '/products/barcode/8850000099001', A).expect(200)).body.id).toBe(r.neo.id);
      await api('get', `/products/${r.old.id}`, A).expect(404);
      // sales by product count the history under the replacement
      const best = (await api('get', `/reports/tabs?tab=bestsellers&range=today&q=${encodeURIComponent('รุ่นใหม่ e2e')}`, A).expect(200)).body;
      expect(JSON.stringify(best)).toContain(r.neo.id);
    });
    it('a held bill / offline sale with the old id is sold as the replacement', async () => {
      await api('post', '/inventory/adjust', A, { productId: r.neo.id, type: 'ADD', amount: 4, reason: 'รับเข้า' }).expect(201);
      const late = (await api('post', '/orders/checkout', A, {
        clientOrderId: randomUUID(), shiftId: r.shift.id,
        items: [{ productId: r.old.id, quantity: 1, unitPrice: 55 }], payments: [{ method: 'CASH', amount: 55 }],
      }).expect(201)).body;
      expect(late.items[0].productId).toBe(r.neo.id);
      // an unknown id is still refused
      await api('post', '/orders/checkout', A, {
        clientOrderId: randomUUID(), shiftId: r.shift.id,
        items: [{ productId: 'no-such-product', quantity: 1, unitPrice: 55 }], payments: [{ method: 'CASH', amount: 55 }],
      }).expect((res: any) => { if (res.status < 400) throw new Error('unknown product sold'); });
      const sum = (await api('get', `/shifts/${r.shift.id}/summary`, A).expect(200)).body;
      await api('post', `/shifts/${r.shift.id}/close`, A, { actualCash: sum.expectedCash }).expect(201);
    });
    it('bundle items: a bundle or a disabled product cannot be added to a bundle (server)', async () => {
      const off = await mk('สินค้าปิดใช้งาน e2e ชุด');
      await api('post', '/products/set-active', A, { ids: [off.id], isActive: false }).expect(201);
      await api('patch', `/products/${r.bundle.id}`, A, { bundleItems: [{ childProductId: r.otherBundle.id, quantity: 1 }] }).expect(400);
      await api('patch', `/products/${r.bundle.id}`, A, { bundleItems: [{ childProductId: off.id, quantity: 1 }] }).expect(400);
      await api('patch', `/products/${r.bundle.id}`, A, { bundleItems: [{ childProductId: r.neo.id, quantity: 2 }] }).expect(200);
    });
  });
  describe('member points: shop-wide rate unless the member has their own; member import (docs/round-shift-today-bundle-replace.md 5)', () => {
    const st: Record<string, any> = {};
    const sell = (customerId: string, total: number, extra: any = {}) =>
      api('post', '/orders/checkout', A, {
        clientOrderId: randomUUID(), shiftId: st.shift.id, customerId,
        items: [{ productId: st.p.id, quantity: 1, unitPrice: total }],
        payments: [{ method: 'CASH', amount: total - (extra.discountAmount || 0) }], ...extra,
      });
    it('setup: shop rate 100 baht -> 5 points, 50 points -> 2 baht; one member with their own earn rate', async () => {
      st.before = (await api('get', '/settings', A).expect(200)).body.loyaltyConfig;
      await api('patch', '/settings', A, { loyaltyConfig: { ...(st.before || {}), defaultPointEarnRateBaht: 100, defaultPointEarnUnits: 5, defaultPointRedeemRatePoints: 50, defaultPointRedeemDiscountBaht: 2, minRedeemPoints: 0, isLoyaltyEnabled: true } }).expect(200);
      st.p = (await api('post', '/products', A, { name: 'สินค้าแต้ม e2e', basePrice: 450, priceLevel1: 450, costPrice: 1, unit: 'ชิ้น' }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: st.p.id, type: 'ADD', amount: 50, reason: 'ยอดยกมา' }).expect(201);
      st.shop = (await api('post', '/customers', A, { name: 'สมาชิกเรทกลาง e2e', phone: '0613955001' }).expect(201)).body;
      st.own = (await api('post', '/customers', A, { name: 'สมาชิกเรทเฉพาะ e2e', phone: '0613955002', pointEarnRateBaht: 200, pointEarnUnits: 1, pointRedeemRatePoints: '' }).expect(201)).body;
      expect(st.own.pointRedeemRatePoints).toBeNull(); // '' = the shop's rate
      await api('post', '/customers', A, { name: 'x', phone: '0613955003', pointEarnUnits: -1 }).expect(400);
      st.shift = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-points' }).expect(201)).body.shift;
    });
    it('earning: the shop rate for a member without one, the member rate otherwise (same rule as the POS)', async () => {
      expect((await sell(st.shop.id, 450).expect(201)).body.pointsEarned).toBe(20); // 4 x 5
      expect((await sell(st.own.id, 450).expect(201)).body.pointsEarned).toBe(2); // 2 x 1
    });
    it('redeeming: the shop redeem rate (member field empty); the minimum points per use', async () => {
      await sell(st.shop.id, 450, { pointsUsed: 10, pointsDiscountAmount: 0.4, discountAmount: 0.4 }).expect(400); // not a multiple of 50
      await sell(st.shop.id, 450, { pointsUsed: 50, pointsDiscountAmount: 1, discountAmount: 1 }).expect(400); // 50 points = 2 baht
      await api('patch', '/settings', A, { loyaltyConfig: { defaultPointEarnRateBaht: 100, defaultPointEarnUnits: 5, defaultPointRedeemRatePoints: 10, defaultPointRedeemDiscountBaht: 1, minRedeemPoints: 20, isLoyaltyEnabled: true } }).expect(200);
      const low = await sell(st.shop.id, 450, { pointsUsed: 10, pointsDiscountAmount: 1, discountAmount: 1 }).expect(400);
      expect(low.body.message).toContain('20 แต้ม');
      await sell(st.shop.id, 450, { pointsUsed: 20, pointsDiscountAmount: 2, discountAmount: 2 }).expect(201);
      await api('patch', '/settings', A, { loyaltyConfig: st.before || { isLoyaltyEnabled: true } }).expect(200);
      const sum = (await api('get', `/shifts/${st.shift.id}/summary`, A).expect(200)).body;
      await api('post', `/shifts/${st.shift.id}/close`, A, { actualCash: sum.expectedCash }).expect(201);
    });
    it('import preview: create / update by phone / update by code; Thai text, leading zeros, duplicates and bad cells are errors', async () => {
      await api('patch', `/customers/${st.shop.id}`, A, { code: 'MEM-E2E-01' }).expect(200);
      const rows = [
        { rowNo: 2, values: { name: 'ร้านวัสดุก่อสร้าง สมหญิง ใหม่ e2e', phone: '613952233', points: '150', priceLevel: '2', address: 'ที่อยู่ไทย ๑๒๓' } },
        { rowNo: 3, values: { name: 'สมาชิกเรทเฉพาะ e2e', phone: '0613955002', points: '7', creditLimit: '5000' } },
        { rowNo: 4, values: { code: 'mem-e2e-01', name: 'สมาชิกเรทกลาง e2e', points: '0' } },
        { rowNo: 5, values: { name: 'ซ้ำเบอร์', phone: '0613952233' } },
        { rowNo: 6, values: { name: 'ระดับผิด', phone: '0613952200', priceLevel: '9' } },
        { rowNo: 7, values: { phone: '0613952201' } },
      ];
      const plan = (await api('post', '/customers/import/preview', A, { rows }).expect(201)).body;
      const by = (n: number) => plan.rows.find((r: any) => r.rowNo === n);
      expect(by(2)).toMatchObject({ action: 'create', phone: '0613952233', pointsAfter: 150 });
      expect(by(3)).toMatchObject({ action: 'update', matchedBy: 'phone', customerId: st.own.id, pointsAfter: 7 });
      expect(by(4)).toMatchObject({ action: 'update', matchedBy: 'code', customerId: st.shop.id, pointsAfter: 0 });
      expect(by(5).errors.join()).toContain('ซ้ำกับแถว 2');
      expect(by(6).errors.join()).toContain('1-5');
      expect(by(7).errors.join()).toContain('ไม่มีชื่อ');
      expect(plan.counts).toEqual({ create: 1, update: 2, unchanged: 0, error: 3 });
      // any error: nothing is saved
      await api('post', '/customers/import', A, { rows }).expect(400);
      expect((await api('get', '/customers?search=0613952233', A).expect(200)).body.length ?? 0).toBe(0);
      st.rows = rows.slice(0, 3);
    });
    it('import: creates / updates, points set through the "นำเข้าคะแนน" history; re-import = unchanged; credit needs the right', async () => {
      const before = (await api('get', `/customers/${st.shop.id}`, A).expect(200)).body.points;
      const done = (await api('post', '/customers/import', A, { rows: st.rows, fileName: 'สมาชิก.xlsx' }).expect(201)).body;
      expect(done).toMatchObject({ created: 1, updated: 2, pointsAdjusted: 3 });
      const created = (await api('get', '/customers?search=0613952233', A).expect(200)).body[0];
      expect(created).toMatchObject({ name: 'ร้านวัสดุก่อสร้าง สมหญิง ใหม่ e2e', phone: '0613952233', points: 150, priceLevel: 2 });
      expect(created.code).toMatch(/^CUST-\d{4}$/);
      expect((await api('get', `/customers/${st.own.id}`, A).expect(200)).body.points).toBe(7);
      expect((await api('get', `/customers/${st.shop.id}`, A).expect(200)).body.points).toBe(0);
      const db = new PrismaClient();
      try {
        const h = await db.auditLog.findMany({ where: { action: 'CUSTOMER_POINTS_ADJUST', entityId: st.shop.id } });
        expect(h.map((x: any) => x.details)).toEqual([expect.objectContaining({ reason: 'นำเข้าคะแนน', before, after: 0, delta: -before, fileName: 'สมาชิก.xlsx' })]);
        expect(await db.auditLog.count({ where: { action: 'CUSTOMER_IMPORT' } })).toBe(1);
      } finally {
        await db.$disconnect();
      }
      const again = (await api('post', '/customers/import/preview', A, { rows: st.rows }).expect(201)).body;
      expect(again.counts).toMatchObject({ create: 0, update: 0, unchanged: 3, error: 0 });
      // a cashier may import members, but not set credit
      const r = (await api('post', '/customers/import/preview', C, { rows: [{ rowNo: 2, values: { name: 'x', phone: '0613955002', creditLimit: '9999' } }] }).expect(201)).body;
      expect(r.rows[0].errors.join()).toContain('สิทธิ์');
    });
    it('import: a few thousand rows in one go', async () => {
      const rows = Array.from({ length: 3000 }, (_, i) => ({ rowNo: i + 2, values: { name: `สมาชิกนำเข้าจำนวนมาก ${i}`, phone: `0655${String(i).padStart(6, '0')}`, points: String(i % 100) } }));
      const t0 = Date.now();
      const plan = (await api('post', '/customers/import/preview', A, { rows }).expect(201)).body;
      expect(plan.counts.create).toBe(3000);
      const done = (await api('post', '/customers/import', A, { rows }).expect(201)).body;
      expect(done.created).toBe(3000);
      expect(Date.now() - t0).toBeLessThan(90_000);
    });
  });

  describe('PO lines in a pack unit + per-unit discount (owner 2026-11-27, docs/po-grid-entry.md)', () => {
    const pk: Record<string, any> = {};
    const stockOf = async (id: string) => Number((await api('get', `/products/${id}/stock`, A).expect(200)).body.computedStock);

    it('setup: a product with กล่อง (x12) and ลัง (x10 กล่อง); an old-style PO line stays in the base unit', async () => {
      pk.sup = (await api('post', '/suppliers', A, { name: 'E2E Pack Supplier', creditTerms: 30 }).expect(201)).body;
      pk.p = (await api('post', '/products', A, {
        name: 'เทปพันเกลียว E2E แพ็ก', sku: 'E2E-PACK-1', unit: 'ม้วน', basePrice: 15, priceLevel1: 15, costPrice: 8.5, barcodes: ['8850000077001'],
        packagingUnits: [{ name: 'กล่อง', qtyPerPrev: 12, barcode: '8850000077018' }, { name: 'ลัง', qtyPerPrev: 10 }],
      }).expect(201)).body;
      const full = (await api('get', `/products/${pk.p.id}`, A).expect(200)).body;
      pk.box = full.packagingUnits.find((u: any) => u.name === 'กล่อง');
      pk.crate = full.packagingUnits.find((u: any) => u.name === 'ลัง');
      const old = (await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, status: 'ISSUED', items: [{ productId: pk.p.id, quantity: 5, unitCost: 9 }] }).expect(201)).body;
      expect(old.items[0]).toMatchObject({ unitId: null, unitName: null, unitFactor: 1 });
      const before = await stockOf(pk.p.id);
      await api('post', `/purchase-orders/${old.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: old.items[0].id, receivedQty: 5, unitCost: 9 }] }).expect(201);
      expect(await stockOf(pk.p.id)).toBe(before + 5);
      const d = (await api('get', `/purchase-orders/${old.id}`, A)).body;
      expect(d.stockBatches.map((b: any) => [Number(b.quantityReceived), Number(b.unitCost)])).toEqual([[5, 9]]);
    });

    it('exact code search: SKU any case, barcode, pack barcode; not a part of a code', async () => {
      const ex = async (q: string) => (await api('get', `/products/page?status=active&exact=1&q=${encodeURIComponent(q)}`, A).expect(200)).body.data.map((r: any) => r.id);
      expect(await ex('e2e-pack-1')).toEqual([pk.p.id]);
      expect(await ex('8850000077001')).toEqual([pk.p.id]);
      expect(await ex('8850000077018')).toEqual([pk.p.id]);
      expect(await ex('88500000770')).toEqual([]);
      expect((await api('get', `/products/page?status=active&q=88500000770`, A).expect(200)).body.data.map((r: any) => r.id)).toContain(pk.p.id);
    });

    it('2 กล่อง (x12) @ 120 less 5 per กล่อง + 1 ลัง (x120) @ 1,000 less 10%: totals in packs; the server sets the unit', async () => {
      const po = (await api('post', '/purchase-orders', A, {
        supplierId: pk.sup.id, status: 'ISSUED',
        items: [
          // the client's factor is ignored: the server takes it from the product's packs
          { productId: pk.p.id, quantity: 2, unitCost: 120, unitId: pk.box.id, unitName: 'กล่อง', unitFactor: 99, discountType: 'unit', discountValue: 5 },
          { productId: pk.p.id, quantity: 1, unitCost: 1000, unitName: 'ลัง', unitFactor: 120, discountType: 'percent', discountValue: 10 },
        ],
      }).expect(201)).body;
      pk.po = po;
      expect(po.items.map((i: any) => [i.unitName, i.unitFactor, Number(i.quantity), Number(i.unitCost), i.discountType, Number(i.discountAmount), Number(i.total)])).toEqual([
        ['กล่อง', 12, 2, 120, 'unit', 10, 230],
        ['ลัง', 120, 1, 1000, 'percent', 100, 900],
      ]);
      expect(Number(po.totalAmount)).toBe(1130);
      // unknown unit / bad factor / per-unit discount above the price
      await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, items: [{ productId: pk.p.id, quantity: 1, unitCost: 10, unitName: 'พาเลท' }] }).expect(400);
      await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, items: [{ productId: pk.p.id, quantity: 1, unitCost: 10, unitFactor: 1.5 }] }).expect(400);
      await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, items: [{ productId: pk.p.id, quantity: 1, unitCost: 10, discountType: 'unit', discountValue: 11 }] }).expect(400);
    });

    it('receiving 1 of 2 กล่อง adds 12 base units at (230 / 2) / 12 each; then the rest + the ลัง', async () => {
      const before = await stockOf(pk.p.id);
      const [box, crate] = pk.po.items;
      // more than ordered (in the line's unit) is refused
      await api('post', `/purchase-orders/${pk.po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: box.id, receivedQty: 3, unitCost: 120 }] }).expect(400);
      await api('post', `/purchase-orders/${pk.po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: box.id, receivedQty: 1, unitCost: 120 }] }).expect(201);
      expect(await stockOf(pk.p.id)).toBe(before + 12);
      let d = (await api('get', `/purchase-orders/${pk.po.id}`, A)).body;
      expect(d.status).toBe('PARTIALLY_RECEIVED');
      expect(Number(d.items.find((i: any) => i.id === box.id).receivedQty)).toBe(1);
      expect(d.stockBatches.map((b: any) => [Number(b.quantityReceived), Number(b.unitCost)])).toEqual([[12, 9.5833]]);
      // payable = value received (1 of 2 กล่อง)
      const bills = (await api('get', `/payables/bills?supplierId=${pk.sup.id}`, A)).body;
      expect(Number((bills.data || bills).find((b: any) => b.poId === pk.po.id).receivedAmount)).toBe(115);
      await api('post', `/purchase-orders/${pk.po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [
        { purchaseOrderItemId: box.id, receivedQty: 1, unitCost: 120 },
        { purchaseOrderItemId: crate.id, receivedQty: 1, unitCost: 1000 },
      ] }).expect(201);
      expect(await stockOf(pk.p.id)).toBe(before + 24 + 120);
      d = (await api('get', `/purchase-orders/${pk.po.id}`, A)).body;
      expect(d.status).toBe('COMPLETED');
      expect(d.stockBatches.map((b: any) => [Number(b.quantityReceived), Number(b.unitCost)]).sort((a: number[], b: number[]) => a[0] - b[0])).toEqual([[12, 9.5833], [12, 9.5833], [120, 7.5]]);
      // stock card: base units, the pack in the reason
      const mv = (await api('get', `/inventory/movements?productId=${pk.p.id}&limit=20`, A).expect(200)).body;
      const rows = (mv.data || mv) as any[];
      const crateIn = rows.find((m: any) => Number(m.quantityChange) === 120);
      expect(crateIn).toBeTruthy();
      expect(String(crateIn.reason)).toContain('ลัง');
    });

    it('last prices per unit from this supplier, newest first (default price of a new line)', async () => {
      const r = (await api('get', `/purchase-orders/last-prices?productId=${pk.p.id}&supplierId=${pk.sup.id}`, A).expect(200)).body;
      expect(r.costPrice).toBe(8.5);
      expect(r.history.map((h: any) => [h.unitFactor, h.unitCost]).sort((a: number[], b: number[]) => a[0] - b[0])).toEqual([[1, 9], [12, 120], [120, 1000]]);
      expect(r.history[r.history.length - 1].unitFactor).toBe(1); // the old base-unit PO is the oldest
      const other = (await api('get', `/purchase-orders/last-prices?productId=${pk.p.id}&supplierId=nope`, A).expect(200)).body;
      expect(other.history).toEqual([]);
      await api('get', `/purchase-orders/last-prices?supplierId=${pk.sup.id}`, A).expect(400);
      await api('get', `/purchase-orders/last-prices?productId=${pk.p.id}`, C).expect(403);
    });

    it('editing a DRAFT keeps a line\'s stored pack after the product\'s packs changed; adjust-and-complete re-prices per unit', async () => {
      const draft = (await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, items: [{ productId: pk.p.id, quantity: 3, unitCost: 120, unitId: pk.box.id, discountType: 'unit', discountValue: 2 }] }).expect(201)).body;
      expect(draft.items[0]).toMatchObject({ unitName: 'กล่อง', unitFactor: 12 });
      // the product's packs are rewritten (new ids, กล่อง now x24)
      await api('patch', `/products/${pk.p.id}`, A, { name: pk.p.name, sku: 'E2E-PACK-1', basePrice: 15, packagingUnits: [{ name: 'กล่อง', qtyPerPrev: 24, barcode: '8850000077018' }] }).expect(200);
      const kept = (await api('patch', `/purchase-orders/${draft.id}`, A, { items: [{ productId: pk.p.id, quantity: 4, unitCost: 120, unitId: draft.items[0].unitId, unitName: 'กล่อง', unitFactor: 12, discountType: 'unit', discountValue: 2 }] }).expect(200)).body;
      expect(kept.items[0]).toMatchObject({ unitName: 'กล่อง', unitFactor: 12 });
      expect(Number(kept.totalAmount)).toBe(472);
      // a new line by name takes the current pack (x24)
      const now = (await api('patch', `/purchase-orders/${draft.id}`, A, { items: [{ productId: pk.p.id, quantity: 1, unitCost: 240, unitName: 'กล่อง', unitFactor: 24 }] }).expect(200)).body;
      expect(now.items[0]).toMatchObject({ unitName: 'กล่อง', unitFactor: 24 });
      // partial delivery + adjust and complete: the per-unit discount follows the delivered quantity
      const po = (await api('post', '/purchase-orders', A, { supplierId: pk.sup.id, status: 'ISSUED', items: [{ productId: pk.p.id, quantity: 4, unitCost: 240, unitName: 'กล่อง', unitFactor: 24, discountType: 'unit', discountValue: 10 }] }).expect(201)).body;
      expect(Number(po.totalAmount)).toBe(920);
      const before = await stockOf(pk.p.id);
      const done = (await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), adjustAndComplete: true, items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 1, unitCost: 240 }] }).expect(201)).body;
      expect(Number(done.totalAmount)).toBe(230);
      expect(done.items[0]).toMatchObject({ unitName: 'กล่อง', unitFactor: 24 });
      expect(await stockOf(pk.p.id)).toBe(before + 24);
    });
  });

  describe('products by supplier (owner 2027-01-02, docs/supplier-products-report.md)', () => {
    it('every active product bound to the supplier or bought from it: stock, low-stock level, sold 30 days, on order, last purchase; low first', async () => {
      const sup = (await api('post', '/suppliers', A, { name: 'E2E ผู้จำหน่ายรายงานสินค้า' }).expect(201)).body;
      const other = (await api('post', '/suppliers', A, { name: 'E2E ผู้จำหน่ายอื่น' }).expect(201)).body;
      const mk = async (name: string, extra: Record<string, unknown> = {}) => (await api('post', '/products', A, { name, unit: 'ชิ้น', basePrice: 20, priceLevel1: 20, costPrice: 10, ...extra }).expect(201)).body;
      const plenty = await mk('ตะปู รายงานผู้จำหน่าย', { minStockAlert: 3 }); // stock 10 > 3: not low, still listed
      const short = await mk('สกรู รายงานผู้จำหน่าย', { minStockAlert: 2 }); // stock 1 <= 2: low
      const bought = await mk('น็อต รายงานผู้จำหน่าย'); // not bound, only on a PO
      const gone = await mk('เลิกขาย รายงานผู้จำหน่าย');
      const notOurs = await mk('ของผู้จำหน่ายอื่น รายงาน');
      for (const [p, n] of [[plenty, 10], [short, 1]] as const) await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: n, reason: 'e2e supplier report' }).expect(201);
      await api('post', `/suppliers/${sup.id}/products`, A, { productId: plenty.id, supplierSku: 'SUP-NAIL' }).expect(201);
      await api('post', `/suppliers/${sup.id}/products`, A, { productId: short.id }).expect(201);
      await api('post', `/suppliers/${sup.id}/products`, A, { productId: gone.id }).expect(201);
      await api('patch', `/products/${gone.id}`, A, { isActive: false }).expect(200);
      await api('post', `/suppliers/${other.id}/products`, A, { productId: notOurs.id }).expect(201);
      // a PO of 4 not received yet (on order), and the last purchase of the bound product
      const po = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: bought.id, quantity: 4, unitCost: 7 }, { productId: plenty.id, quantity: 6, unitCost: 9.5 }] }).expect(201)).body;
      // a cancelled PO does not count
      const cancelled = (await api('post', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId: notOurs.id, quantity: 1, unitCost: 1 }] }).expect(201)).body;
      await api('post', `/purchase-orders/${cancelled.id}/cancel`, A, { reason: 'e2e ยกเลิก' }).expect(201);
      // sold 3 of the bound product today
      const db = new PrismaClient();
      try {
        let sh = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'admin' } } });
        if (!sh) sh = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-supprod' }).expect(201)).body.shift;
        await api('post', '/orders/checkout', A, { clientOrderId: randomUUID(), shiftId: sh!.id, items: [{ productId: plenty.id, quantity: 3, unitPrice: 20 }], payments: [{ method: 'CASH', amount: 60 }] }).expect(201);
      } finally {
        await db.$disconnect();
      }

      const r = (await api('get', `/reports/supplier-products?supplierId=${sup.id}`, A).expect(200)).body;
      expect(r.supplier).toMatchObject({ id: sup.id, name: sup.name });
      // low ones first (the screw 1 <= 2, the nut 0 <= the shop's level), then the rest
      expect(r.items.slice(0, 2).map((i: any) => i.id).sort()).toEqual([short.id, bought.id].sort());
      expect(r.items[2].id).toBe(plenty.id);
      expect(r.items.find((i: any) => i.id === short.id)).toMatchObject({ low: true, stock: 1, threshold: 2, linked: true, lastBought: null });
      const nail = r.items.find((i: any) => i.id === plenty.id);
      expect(nail).toMatchObject({ low: false, stock: 7, threshold: 3, sold30: 3, onOrder: 6, linked: true, supplierSku: 'SUP-NAIL', lastBought: { poNumber: po.poNumber, quantity: 6, unitName: 'ชิ้น', unitCost: 9.5 } });
      expect(r.items.find((i: any) => i.id === bought.id)).toMatchObject({ linked: false, low: true, onOrder: 4, stock: 0, lastBought: { poNumber: po.poNumber, quantity: 4 } });
      expect(r.counts).toEqual({ all: 3, low: 2 });
      expect(r.items.some((i: any) => i.id === gone.id || i.id === notOurs.id)).toBe(false);
      // cost only for cost viewers; the cashier has no report / purchase permission
      await api('get', `/reports/supplier-products?supplierId=${sup.id}`, C).expect(403);
      await api('get', '/reports/supplier-products', A).expect(400);
      await api('get', `/reports/supplier-products?supplierId=${randomUUID()}`, A).expect(404);
    });
  });

  describe('product supplier barcodes & supplier Excel import/export', () => {
    const sb: { s1?: any; s2?: any; p1?: any; p2?: any } = {};

    it('saves supplier barcodes onto product_suppliers and product_barcodes, allows shared barcode on same product, blocks cross-product duplicates', async () => {
      sb.s1 = (await api('post', '/suppliers', A, { name: 'บจก. ซัพบาร์โค้ด 1' }).expect(201)).body;
      sb.s2 = (await api('post', '/suppliers', A, { name: 'บจก. ซัพบาร์โค้ด 2' }).expect(201)).body;

      // Two suppliers sharing factory barcode 8857770001111 + supplier 2 having an extra barcode 6907770002222
      sb.p1 = (await api('post', '/products', A, {
        name: 'สินค้าทดสอบบาร์โค้ดผู้จำหน่าย 1',
        basePrice: 50,
        priceLevel1: 50,
        costPrice: 30,
        unit: 'ชิ้น',
        barcodes: ['8857770001111', '8857770009999'], // 9999 = unassigned barcode
        supplierEntries: [
          { supplierId: sb.s1.id, unitCost: 30, barcodes: ['8857770001111'], supplierSku: 'S1-01' },
          { supplierId: sb.s2.id, unitCost: 28.5, barcodes: ['8857770001111', '6907770002222'], supplierSku: 'S2-01' },
        ],
      }).expect(201)).body;

      expect(sb.p1.supplierEntries.map((e: any) => [e.supplierId, e.barcodes, Number(e.unitCost)])).toEqual([
        [sb.s1.id, ['8857770001111'], 30],
        [sb.s2.id, ['8857770001111', '6907770002222'], 28.5],
      ]);

      // Every barcode (shared, supplier-specific, unassigned) resolves to p1
      for (const code of ['8857770001111', '6907770002222', '8857770009999']) {
        expect((await api('get', `/products/barcode/${code}`, A).expect(200)).body.id).toBe(sb.p1.id);
      }

      // Another product cannot claim p1's supplier barcode
      await api('post', '/products', A, {
        name: 'สินค้าชนบาร์โค้ดซัพ',
        basePrice: 20,
        supplierEntries: [{ supplierId: sb.s1.id, unitCost: 10, barcodes: ['6907770002222'] }],
      }).expect(409);

      // Merging two rows with the same supplierId in PATCH keeps both barcodes
      const patched = (await api('patch', `/products/${sb.p1.id}`, A, {
        barcodes: ['8857770001111', '8857770009999'],
        supplierEntries: [
          { supplierId: sb.s1.id, unitCost: 29, barcodes: ['8857770001111'] },
          { supplierId: sb.s1.id, barcodes: ['8857770009999'] },
        ],
      }).expect(200)).body;
      expect(patched.supplierEntries).toHaveLength(1);
      expect(patched.supplierEntries[0].barcodes).toEqual(['8857770001111', '8857770009999']);
    });

    it('supplier Excel import matches by permanent systemId even after SKU changes, warns/creates new suppliers, updates cost by mode, and stays atomic on errors', async () => {
      sb.p2 = (await api('post', '/products', A, {
        name: 'สินค้านำเข้าซัพด้วยรหัสระบบ',
        sku: 'OLD-SKU-SUP-01',
        basePrice: 100,
        priceLevel1: 100,
        costPrice: 0, // zero cost -> zero_only mode will fill it
        unit: 'อัน',
      }).expect(201)).body;

      // Rename SKU after "exporting" the file: systemId still points to p2!
      await api('patch', `/products/${sb.p2.id}`, A, { sku: 'NEW-SKU-SUP-01' }).expect(200);

      // Bad batch: row 2 valid, row 3 unknown systemId -> preview flags error, commit refuses & writes nothing
      const badRows = [
        { rowNo: 2, values: { systemId: sb.p2.id, sku: 'OLD-SKU-SUP-01', supplierName: 'บจก. ซัพใหม่จาก Excel', supplierBarcodes: '8858880001111', unitCost: '44' } },
        { rowNo: 3, values: { systemId: 'missing-uuid-999', supplierName: sb.s1.name, unitCost: '20' } },
      ];
      const badPlan = (await api('post', '/products/supplier-import/preview', A, { rows: badRows }).expect(201)).body;
      expect(badPlan.counts).toMatchObject({ create: 1, error: 1 });
      await api('post', '/products/supplier-import', A, { rows: badRows }).expect(400);
      expect((await api('get', `/products/${sb.p2.id}`, A).expect(200)).body.supplierEntries).toEqual([]);

      // Valid batch:
      // - row 2 matches p2 by systemId (despite OLD-SKU-SUP-01 in file!), creates a brand-new supplier + barcode in scientific notation + cost 44
      // - row 3 adds existing supplier s2 to p1 without wiping s1!
      // - row 4 is an untouched unlinked export row (blank supplierName) -> skipped as unchanged
      const goodRows = [
        {
          rowNo: 2,
          values: {
            systemId: sb.p2.id,
            sku: 'OLD-SKU-SUP-01',
            supplierName: 'บจก. ซัพใหม่จาก Excel',
            supplierBarcodes: '8.85888E+12, 8858880001112',
            unitCost: '44.50',
            supplierProductName: 'ชื่อจากซัพใหม่',
            supplierSku: 'NEW-01',
          },
        },
        {
          rowNo: 3,
          values: {
            systemId: sb.p1.id,
            supplierName: sb.s2.name,
            supplierBarcodes: '8858880002222',
            unitCost: '27',
          },
        },
        {
          rowNo: 4,
          values: {
            systemId: sb.p1.id,
            sku: sb.p1.sku,
            productName: sb.p1.name,
            supplierBarcodes: '8857770001111',
          },
        },
      ];

      const plan = (await api('post', '/products/supplier-import/preview', A, { rows: goodRows, costMode: 'zero_only' }).expect(201)).body;
      expect(plan.counts).toEqual({ create: 2, update: 0, delete: 0, unchanged: 1, error: 0 });
      expect(plan.newSuppliers).toEqual(['บจก. ซัพใหม่จาก Excel']);
      expect(plan.rows[0].matchedBy).toBe('systemId');

      const res = (await api('post', '/products/supplier-import', A, { rows: goodRows, costMode: 'zero_only', fileName: 'suppliers.xlsx' }).expect(201)).body;
      expect(res).toMatchObject({ created: 2, updated: 0, deleted: 0, unchanged: 1, suppliersCreated: 1, productsCostUpdated: 1 });

      // p2 got costPrice = 44.50 (was 0), p1 kept costPrice = 30 (was non-zero under zero_only) and NOW has BOTH s1 and s2!
      const p2After = (await api('get', `/products/${sb.p2.id}`, A).expect(200)).body;
      expect(Number(p2After.costPrice)).toBe(44.5);
      expect(p2After.supplierEntries[0]).toMatchObject({
        supplierName: 'บจก. ซัพใหม่จาก Excel',
        barcodes: ['8858880000000', '8858880001112'],
        unitCost: 44.5,
        supplierProductName: 'ชื่อจากซัพใหม่',
        supplierSku: 'NEW-01',
      });
      expect((await api('get', '/products/barcode/8858880000000', A).expect(200)).body.id).toBe(sb.p2.id);

      const p1After = (await api('get', `/products/${sb.p1.id}`, A).expect(200)).body;
      expect(Number(p1After.costPrice)).toBe(30);
      expect(p1After.supplierEntries.map((e: any) => e.supplierId).sort()).toEqual([sb.s1.id, sb.s2.id].sort());

      // Now update s2 with costMode: 'average' (29 + 25 -> avg 27), then delete s2 with command: 'ลบ'
      await api('post', '/products/supplier-import', A, {
        rows: [{ rowNo: 2, values: { systemId: sb.p1.id, supplierName: sb.s2.name, unitCost: '25' } }],
        costMode: 'average',
      }).expect(201);
      expect(Number((await api('get', `/products/${sb.p1.id}`, A).expect(200)).body.costPrice)).toBe(27);

      const delRes = (await api('post', '/products/supplier-import', A, {
        rows: [{ rowNo: 2, values: { systemId: sb.p1.id, supplierName: sb.s2.name, command: 'ลบ' } }],
        costMode: 'none',
      }).expect(201)).body;
      expect(delRes.deleted).toBe(1);
      const p1Final = (await api('get', `/products/${sb.p1.id}`, A).expect(200)).body;
      expect(p1Final.supplierEntries.map((e: any) => e.supplierId)).toEqual([sb.s1.id]);
      await api('get', '/products/barcode/8858880002222', A).expect(404); // exclusive barcode of deleted s2 removed

      // Multi-barcode rows of the SAME (product, supplier) from an unassigned-barcodes export merge cleanly,
      // while conflicting unitCost values on the same (product, supplier) are flagged as error!
      const conflictPlan = (await api('post', '/products/supplier-import/preview', A, {
        rows: [
          { rowNo: 2, values: { systemId: sb.p1.id, supplierName: sb.s2.name, supplierBarcodes: '8859990001111', unitCost: '25' } },
          { rowNo: 3, values: { systemId: sb.p1.id, supplierName: sb.s2.name, supplierBarcodes: '8859990002222', unitCost: '28' } },
        ],
        costMode: 'none',
      }).expect(201)).body;
      expect(conflictPlan.counts.error).toBe(1);

      const mergedRes = (await api('post', '/products/supplier-import', A, {
        rows: [
          { rowNo: 2, values: { systemId: sb.p1.id, supplierName: sb.s2.name, supplierBarcodes: '8859990001111', unitCost: '26' } },
          { rowNo: 3, values: { systemId: sb.p1.id, supplierName: sb.s2.name, supplierBarcodes: '8859990002222' } },
        ],
        costMode: 'none',
      }).expect(201)).body;
      expect(mergedRes).toMatchObject({ created: 1, unchanged: 1 });
      const p1Merged = (await api('get', `/products/${sb.p1.id}`, A).expect(200)).body;
      const s2Merged = p1Merged.supplierEntries.find((e: any) => e.supplierId === sb.s2.id);
      expect(s2Merged.barcodes).toEqual(['8859990001111', '8859990002222']);
      expect((await api('get', '/products/barcode/8859990002222', A).expect(200)).body.id).toBe(sb.p1.id);
    });

    it('POST /exports/product-suppliers requires manager PIN approval and logs DATA_EXPORT', async () => {
      const filters = { categoryIds: [], stock: 'all', status: 'active', includeUnlinked: false };
      await api('post', '/exports/product-suppliers', A, { filters }).expect(403);
      const ok = (await api('post', '/exports/approve', A, { kind: 'product-suppliers', filters, pin: '7391' }).expect(201)).body;
      const exported = (
        await request(app.getHttpServer())
          .post('/api/exports/product-suppliers')
          .set('Authorization', `Bearer ${A}`)
          .set('x-export-approval', ok.approvalId)
          .send({ filters })
          .expect(201)
      ).body;
      expect(exported.data.some((p: any) => p.id === sb.p2.id)).toBe(true);
      expect(Array.isArray(exported.suppliers)).toBe(true);
      // Single-use token
      await request(app.getHttpServer())
        .post('/api/exports/product-suppliers')
        .set('Authorization', `Bearer ${A}`)
        .set('x-export-approval', ok.approvalId)
        .send({ filters })
        .expect(403);
    });
  });

  describe('shift multi-bank transfer breakdown and combined debt-collection transfer total', () => {
    it('separates transfers across multiple bank accounts and includes shift debt-collection transfers', async () => {
      const bankA = (await api('post', '/bank-accounts', A, {
        bankName: 'ธนาคารกสิกรไทย (KBANK)',
        bankCode: 'KBANK',
        accountName: 'บัญชีร้าน A',
        accountNumber: '801-2-34567-1',
        isDefault: true,
      }).expect(201)).body;
      const bankB = (await api('post', '/bank-accounts', A, {
        bankName: 'ธนาคารไทยพาณิชย์ (SCB)',
        bankCode: 'SCB',
        accountName: 'บัญชีร้าน B',
        accountNumber: '902-3-45678-2',
      }).expect(201)).body;

      const prod = (await api('post', '/products', A, {
        name: 'สินค้าโอนหลายบัญชี E2E',
        sku: 'E2E-SHIFT-TR',
        unit: 'ชิ้น',
        costPrice: 50,
        basePrice: 100,
        priceLevel1: 100,
      }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'ADD', amount: 100, reason: 'สต็อกตั้งต้น' }).expect(201);
      const cust = (await api('post', '/customers', A, { name: 'ลูกหนี้โอนเข้ากะ E2E', phone: '0819998877' }).expect(201)).body;

      const term = 'e2e-multi-bank-term';
      const sh = (await api('post', '/shifts/open', A, { startingCash: 500, terminalId: term }).expect(201)).body.shift;

      // QR sale to Bank A (300), QR sale to Bank B (400), Transfer sale to Bank B (200), Credit sale (1000)
      const sell = (qty: number, payments: any[], extra: any = {}) =>
        api('post', '/orders/checkout', A, {
          clientOrderId: randomUUID(),
          shiftId: sh.id,
          terminalId: term,
          items: [{ productId: prod.id, quantity: qty, unitPrice: 100 }],
          payments,
          ...extra,
        }).expect(201);

      await sell(3, [{ method: 'QR_PROMPTPAY', amount: 300, bankAccountId: bankA.id }]);
      await sell(4, [{ method: 'QR_PROMPTPAY', amount: 400, bankAccountId: bankB.id }]);
      await sell(2, [{ method: 'TRANSFER', amount: 200, bankAccountId: bankB.id }]);
      const creditOrder = (await sell(10, [{ method: 'CREDIT_DEBT', amount: 1000 }], { customerId: cust.id })).body;

      // Debt payments assigned to this shift: 250 TRANSFER -> Bank B (back-office shift choice), 150 QR -> Bank A (POS shift);
      // plus 100 NOT in any shift ('NONE', excluded from shift!)
      await api('post', `/debts/${creditOrder.id}/pay`, A, {
        amount: 250,
        paymentMethod: 'TRANSFER',
        bankAccountId: bankB.id,
        clientPaymentId: randomUUID(),
        shiftId: sh.id,
        shiftChoice: sh.id,
      }).expect(201);
      const cancelTarget = (await api('post', `/debts/${creditOrder.id}/pay`, A, {
        amount: 90,
        paymentMethod: 'TRANSFER',
        bankAccountId: bankA.id,
        clientPaymentId: randomUUID(),
        shiftId: sh.id,
        shiftChoice: sh.id,
      }).expect(201)).body;
      await api('post', `/debts/payments/${cancelTarget.payment.id}/cancel`, A, { reason: 'โอนผิดรายการ' }).expect(201);
      await api('post', `/debts/${creditOrder.id}/pay`, A, {
        amount: 150,
        paymentMethod: 'QR_PROMPTPAY',
        bankAccountId: bankA.id,
        clientPaymentId: randomUUID(),
        shiftId: sh.id,
        shiftChoice: 'POS',
      }).expect(201);
      await api('post', `/debts/${creditOrder.id}/pay`, A, {
        amount: 100,
        paymentMethod: 'TRANSFER',
        bankAccountId: bankA.id,
        clientPaymentId: randomUUID(),
        shiftChoice: 'NONE',
      }).expect(201);

      const sum = (await api('get', `/shifts/${sh.id}/summary`, A).expect(200)).body;
      expect(sum.qrSales).toBe(700);
      expect(sum.transferSales).toBe(200);
      expect(sum.transferSalesTotal).toBe(900);
      expect(sum.debtCollectionQrTransfer).toBe(400); // 250 + 150 (cancelled 90 & NO_SHIFT 100 excluded)
      expect(sum.transferGrandTotal).toBe(1300); // 900 + 400
      expect(sum.expectedCash).toBe(500); // drawer untouched by transfers

      const aRow = sum.transferAccounts.find((r: any) => r.bankAccountId === bankA.id);
      const bRow = sum.transferAccounts.find((r: any) => r.bankAccountId === bankB.id);
      expect(aRow).toMatchObject({ salesAmount: 300, debtAmount: 150, total: 450, accountNumber: '801-2-34567-1' });
      expect(bRow).toMatchObject({ salesAmount: 600, debtAmount: 250, total: 850, accountNumber: '902-3-45678-2' });

      // Close shift and check /shifts/history carries the identical per-bank breakdown
      await api('post', `/shifts/${sh.id}/close`, A, { actualCash: 500 }).expect(201);
      const hist = (await api('get', `/shifts/history?search=${encodeURIComponent(sh.shiftNumber)}`, A).expect(200)).body;
      const histRow = hist.data.find((r: any) => r.id === sh.id);
      expect(histRow).toMatchObject({
        transferSalesTotal: 900,
        debtCollectionQrTransfer: 400,
        transferGrandTotal: 1300,
      });
      expect(histRow.transferAccounts).toEqual(sum.transferAccounts);
    });
  });

  describe('Round 6: per-product minStockAlert & shift cashMovements', () => {
    it('persists per-product minStockAlert and applies it across /products/page, /products/lookup, /inventory/low-stock, and /reports', async () => {
      const tag = `R6M${Date.now().toString().slice(-6)}`;
      // Store global threshold defaults to 5; create product with stock = 12 and minStockAlert = 15 -> must be low stock!
      const pHigh = (
        await api('post', '/products', A, {
          name: `สินค้าเตือนสูง ${tag}`,
          sku: `${tag}-HI`,
          basePrice: 100,
          priceLevel1: 100,
          costPrice: 50,
          stockQuantity: 12,
          minStockAlert: 15,
        }).expect(201)
      ).body;
      expect(pHigh.minStockAlert).toBe(15);

      // Product with stock = 3 and minStockAlert = 1 -> NOT low stock (even though 3 <= global 5)!
      const pLowAlert = (
        await api('post', '/products', A, {
          name: `สินค้าเตือนต่ำ ${tag}`,
          sku: `${tag}-LO`,
          basePrice: 80,
          priceLevel1: 80,
          costPrice: 40,
          stockQuantity: 3,
          minStockAlert: 1,
        }).expect(201)
      ).body;
      expect(pLowAlert.minStockAlert).toBe(1);

      // Catalogue row (GET /products) matches GET /products/:id
      const catList = (await api('get', `/products?search=${encodeURIComponent(tag)}`, A).expect(200)).body;
      expect(catList.find((x: any) => x.id === pHigh.id)?.minStockAlert).toBe(15);
      expect(catList.find((x: any) => x.id === pLowAlert.id)?.minStockAlert).toBe(1);

      // /products/page?stock=low includes pHigh (12 <= 15) and excludes pLowAlert (3 > 1)
      const lowPage = (await api('get', `/products/page?stock=low&q=${encodeURIComponent(tag)}`, A).expect(200)).body;
      const lowIds = lowPage.data.map((r: any) => r.id);
      expect(lowIds).toContain(pHigh.id);
      expect(lowIds).not.toContain(pLowAlert.id);

      // /products/lookup?filter=low includes pHigh and excludes pLowAlert
      const lookupLow = (await api('get', `/products/lookup?filter=low&q=${encodeURIComponent(tag)}`, A).expect(200)).body;
      const lookupIds = lookupLow.data.map((r: any) => r.id);
      expect(lookupIds).toContain(pHigh.id);
      expect(lookupIds).not.toContain(pLowAlert.id);

      // /inventory/low-stock includes pHigh and excludes pLowAlert
      const invLow = (await api('get', '/inventory/low-stock', A).expect(200)).body;
      expect(invLow.some((r: any) => r.id === pHigh.id)).toBe(true);
      expect(invLow.some((r: any) => r.id === pLowAlert.id)).toBe(false);

      // /reports/tabs?tab=inventory&list=lowstock includes pHigh and excludes pLowAlert
      const repInv = (
        await api('get', `/reports/tabs?tab=inventory&list=lowstock&q=${encodeURIComponent(tag)}`, A).expect(200)
      ).body.inventory;
      expect(repInv.items.some((r: any) => r.id === pHigh.id)).toBe(true);
      expect(repInv.items.some((r: any) => r.id === pLowAlert.id)).toBe(false);

      // Clearing minStockAlert with null falls back to store global threshold (stock 12 > 5 -> no longer low)
      const cleared = (await api('patch', `/products/${pHigh.id}`, A, { minStockAlert: null }).expect(200)).body;
      expect(cleared.minStockAlert).toBeNull();
      const lowAfterClear = (await api('get', `/products/page?stock=low&q=${encodeURIComponent(tag)}`, A).expect(200)).body;
      expect(lowAfterClear.data.some((r: any) => r.id === pHigh.id)).toBe(false);
    });

    it('returns chronological cashMovements in /shifts/:id/summary and /shifts/history', async () => {
      const term = `r6-cm-${Date.now()}`;
      const sh = (await api('post', '/shifts/open', A, { startingCash: 1000, terminalId: term }).expect(201)).body.shift;
      await api('post', `/shifts/${sh.id}/cash-movements`, A, {
        type: 'in',
        amount: 250,
        purpose: 'OTHER',
        reason: 'เติมเหรียญทอน',
        clientMovementId: randomUUID(),
      }).expect(201);
      await api('post', `/shifts/${sh.id}/cash-movements`, A, {
        type: 'out',
        amount: 80,
        purpose: 'OTHER',
        reason: 'ซื้อน้ำดื่ม',
        clientMovementId: randomUUID(),
      }).expect(201);

      const summary = (await api('get', `/shifts/${sh.id}/summary`, A).expect(200)).body;
      expect(summary.cashMovements).toHaveLength(2);
      expect(summary.cashMovements[0]).toMatchObject({ type: 'IN', amount: 250, reason: 'เติมเหรียญทอน' });
      expect(summary.cashMovements[1]).toMatchObject({ type: 'OUT', amount: 80, reason: 'ซื้อน้ำดื่ม' });

      const hist = (await api('get', `/shifts/history?search=${encodeURIComponent(sh.shiftNumber)}`, A).expect(200)).body;
      const row = hist.data.find((r: any) => r.id === sh.id);
      expect(row.isOpen).toBe(true);
      expect(row.cashMovements).toHaveLength(2);
      await api('post', `/shifts/${sh.id}/close`, A, { actualCash: summary.expectedCash }).expect(201);
    });
  });

  describe('POS line discount is per unit (owner 2026-12-02, docs/pos-line-discount-per-unit.md)', () => {
    const lpu: Record<string, any> = {};
    // the POS payload of a cart: each line carries its TOTAL baht discount (shared checkoutLineDiscount)
    const payload = (lines: CartLineInput[], productId: string, shiftId: string, extra: any = {}) => {
      const t = cartTotals({ lines, vatRate: 0 });
      return {
        clientOrderId: randomUUID(), shiftId,
        items: lines.map((l) => ({ productId, quantity: l.quantity, unitPrice: l.unitPrice, discountAmount: checkoutLineDiscount(l) })),
        payments: [{ method: 'CASH', amount: t.totalAmount }], totalAmount: t.totalAmount, ...extra,
      };
    };
    it('setup: a product at 120 (cost 50) and a cashier shift', async () => {
      const tag = `LPU${Date.now().toString().slice(-6)}`;
      lpu.p = (await api('post', '/products', A, { name: `ปูนซีเมนต์ ${tag}`, sku: tag, unit: 'ถุง', basePrice: 120, priceLevel1: 120, costPrice: 50, stockQuantity: 100 }).expect(201)).body;
      lpu.shift = (await api('post', '/shifts/open', C, { startingCash: 0, terminalId: 'e2e-line-per-unit' }).expect(201)).body.shift;
    });
    it('5 baht off each of 3 bags: the order stores the line total 345 and a 15-baht line discount', async () => {
      const line: CartLineInput = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 5 };
      const body = payload([line], lpu.p.id, lpu.shift.id);
      expect(body.items[0].discountAmount).toBe(15);
      const o = (await api('post', '/orders/checkout', C, body).expect(201)).body;
      expect(Number(o.subtotal)).toBe(345);
      expect(Number(o.totalAmount)).toBe(345);
      const full = (await api('get', `/orders/${o.id}`, A).expect(200)).body;
      expect(Number(full.items[0].discountAmount)).toBe(15);
      expect(Number(full.items[0].unitPrice)).toBe(120);
      expect(Number(full.items[0].total)).toBe(345);
      expect(Number(full.items[0].quantity)).toBe(3);
    });
    it('a legacy payload (offline outbox / held bill from before the change: 10 off the whole line of 3) is accepted unchanged', async () => {
      // outbox payloads already hold the final line discount; held bills are converted on load to the same total
      const legacy = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 10 } as const;
      const line: CartLineInput = { ...legacy, ...migrateLegacyLineDiscount(legacy) };
      expect(line.discountType).toBe('baht_line');
      const body = payload([line], lpu.p.id, lpu.shift.id);
      expect(body.items[0].discountAmount).toBe(10);
      const o = (await api('post', '/orders/checkout', C, body).expect(201)).body;
      expect(Number(o.totalAmount)).toBe(350);
      const full = (await api('get', `/orders/${o.id}`, A).expect(200)).body;
      expect(Number(full.items[0].discountAmount)).toBe(10);
      expect(Number(full.items[0].total)).toBe(350);
      // a raw old-style payload without totalAmount (as stored in an old outbox) is still valid
      const raw = { clientOrderId: randomUUID(), shiftId: lpu.shift.id, items: [{ productId: lpu.p.id, quantity: 3, unitPrice: 120, discountAmount: 10 }], payments: [{ method: 'CASH', amount: 350 }] };
      expect(Number((await api('post', '/orders/checkout', C, raw).expect(201)).body.totalAmount)).toBe(350);
    });
    it('the per-unit value is stored with the line for reprints (baht + percent); the totals stay the server\'s', async () => {
      const lines: CartLineInput[] = [
        { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 5 },
        { unitPrice: 120, quantity: 2, discountType: 'percent', discountValue: 5 },
      ];
      const body = payload(lines, lpu.p.id, lpu.shift.id);
      body.items = body.items.map((it: any, i: number) => ({ ...it, discountType: lines[i].discountType, discountValue: lines[i].discountValue }));
      const o = (await api('post', '/orders/checkout', C, body).expect(201)).body;
      expect(Number(o.totalAmount)).toBe(345 + 228);
      const full = (await api('get', `/orders/${o.id}`, A).expect(200)).body;
      expect(full.items.map((i: any) => [i.lineDiscountType, Number(i.lineDiscountValue), Number(i.discountAmount), Number(i.total)])).toEqual([
        ['baht', 5, 15, 345],
        ['percent', 5, 12, 228],
      ]);
      // reprint data from the history list carries it too
      const page = (await api('get', `/orders?search=${encodeURIComponent(o.orderNumber)}`, A).expect(200)).body;
      const row = (page.data || []).find((r: any) => r.id === o.id);
      expect(row.items.find((i: any) => i.lineDiscountType === 'baht')).toBeTruthy();
    });
    it('an inconsistent or legacy per-unit value is dropped (null = receipts show the total only); old payloads are unchanged', async () => {
      const base = { productId: lpu.p.id, quantity: 3, unitPrice: 120 };
      const items = [
        { ...base, discountAmount: 10, discountType: 'baht', discountValue: 5 }, // 5 x 3 = 15, not 10
        { ...base, discountAmount: 10, discountType: 'baht_line', discountValue: 10 }, // legacy whole-line kind
        { ...base, discountAmount: 15, discountType: 'baht', discountValue: 200 }, // above the unit price
        { ...base, discountAmount: 15 }, // old offline outbox payload: no kind at all
      ];
      const total = 4 * 360 - 10 - 10 - 15 - 15;
      const o = (await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: lpu.shift.id, items, payments: [{ method: 'CASH', amount: total }], totalAmount: total }).expect(201)).body;
      expect(Number(o.totalAmount)).toBe(total);
      const full = (await api('get', `/orders/${o.id}`, A).expect(200)).body;
      expect(full.items.map((i: any) => [i.lineDiscountType, i.lineDiscountValue, Number(i.discountAmount)])).toEqual([
        [null, null, 10], [null, null, 10], [null, null, 15], [null, null, 15],
      ]);
    });
    it('approval checks use the effective per-unit price: 80 off each unit = sold at 40 < cost 50', async () => {
      const line: CartLineInput = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 80 };
      const r = await api('post', '/orders/checkout', C, payload([line], lpu.p.id, lpu.shift.id)).expect(409);
      const codes = r.body.reasons.map((x: any) => x.code);
      expect(codes).toContain('BELOW_COST');
      expect(codes).toContain('DISCOUNT_LIMIT'); // 240 / 360 = 66.7% > 10%
      expect(r.body.reasons.find((x: any) => x.code === 'BELOW_COST').message).toContain('฿40.00');
      expect(r.body.reasons.find((x: any) => x.code === 'DISCOUNT_LIMIT').message).toContain('66.7%');
    });
    it('a line discount above the line value is refused', async () => {
      await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: lpu.shift.id, items: [{ productId: lpu.p.id, quantity: 3, unitPrice: 120, discountAmount: 361 }], payments: [{ method: 'CASH', amount: 0 }] }).expect(400);
      const sum = (await api('get', `/shifts/${lpu.shift.id}/summary`, C)).body;
      await api('post', `/shifts/${lpu.shift.id}/close`, C, { actualCash: sum.expectedCash }).expect(201);
    });
  });

  // ─── claim stock (2026-12-03, docs/claim-stock-supplier-and-adjust.md): the supplier rule + defective stock adjustments ───
  describe('claim stock: one supplier rule, defective stock adjustments', () => {
    const cs: Record<string, any> = {};
    const db = new PrismaClient();
    afterAll(async () => { await db.$disconnect(); });
    const stockOf = async (productId: string) => Number((await api('get', `/products/${productId}/stock`, A).expect(200)).body.computedStock);
    /** claim-stock product rows of the CSX products (every status) */
    const rows = async (status = 'ALL') => (await api('get', `/claims/claim-stock?status=${status}&search=CSX-&limit=100&recordsLimit=500`, A).expect(200)).body;
    const row = async (productId: string, status = 'ALL') => (await rows(status)).products.data.filter((p: any) => p.productId === productId);
    /** a claim as the POS sends it: its supplier resolved on the device (UNKNOWN, or the FIRST supplier of the list) */
    const posClaim = (p: any, sup: { id: string; name: string }, qty = 1) => api('post', '/claims', C, {
      productId: p.id, quantity: qty, conversionFactor: 1, claimType: 'WARRANTY', resolutionType: 'SUPPLIER_RMA', problemDescription: 'csx เสีย',
      defectReason: 'csx เสีย', status: 'PENDING', frontendStatus: 'PENDING_SUPPLIER', productName: p.name, sku: p.sku, unitName: 'ชิ้น',
      supplierId: sup.id, supplierName: sup.name, costPrice: 0, totalCostValue: 0,
    }).expect(201);

    beforeAll(async () => {
      const sup = (name: string, isActive = true) => db.supplier.create({ data: { name, isActive } });
      cs.first = await sup('CSX ผู้จำหน่ายรายแรก (ไม่เกี่ยว)'); // what the old POS fell back to
      cs.sA = await sup('CSX บริษัท เอ วัสดุภัณฑ์');
      cs.sB = await sup('CSX ห้าง บี การไฟฟ้า');
      cs.sOff = await sup('CSX ผู้จำหน่าย ปิดใช้งาน', false);
      const prod = (k: string) => db.product.create({ data: { name: `CSX สินค้า ${k}`, sku: `CSX-${k}`, basePrice: 200, priceLevel1: 200, costPrice: 120, unit: 'ชิ้น' } });
      cs.pEntry = await prod('ENTRY');
      cs.pBar = await prod('BARCODE');
      cs.pPo = await prod('PO');
      cs.pNone = await prod('NONE');
      // pEntry: preferred entry sA (an inactive preferred entry comes after the active one)
      await db.productSupplier.create({ data: { productId: cs.pEntry.id, supplierId: cs.sOff.id, isPreferred: true } });
      await db.productSupplier.create({ data: { productId: cs.pEntry.id, supplierId: cs.sA.id, isPreferred: true, unitCost: 110 } });
      // pBar: no preferred entry; the entry with supplier barcodes wins over an older one without
      await db.productSupplier.create({ data: { productId: cs.pBar.id, supplierId: cs.sA.id, createdAt: new Date(Date.now() - 86400000) } });
      await db.productSupplier.create({ data: { productId: cs.pBar.id, supplierId: cs.sB.id, barcodes: ['8850000000777'] } });
      // pPo: no entry; newest (not cancelled) PO is from sB
      const po = (supplierId: string, ago: number, status: any = 'COMPLETED') => db.purchaseOrder.create({ data: {
        poNumber: `CSX-PO-${ago}-${status}`, supplierId, status, totalAmount: 100, createdAt: new Date(Date.now() - ago * 1000),
        items: { create: [{ productId: cs.pPo.id, quantity: 1, unitCost: 50, receivedQty: 1, total: 50 }] },
      } });
      await po(cs.sA.id, 300);
      await po(cs.sB.id, 200);
      await po(cs.first.id, 100, 'CANCELLED');
      // normal stock of pEntry for "deduct from the normal stock"
      await api('post', '/inventory/adjust', A, { productId: cs.pEntry.id, type: 'ADD', amount: 5, unitCost: 100, reason: 'csx stock' }).expect(201);
    });

    it('a claim made like the POS (supplier UNKNOWN / the first supplier) gets the product\'s supplier from the server', async () => {
      const a = (await posClaim(cs.pEntry, { id: 'UNKNOWN', name: 'ไม่ระบุผู้จำหน่าย' })).body;
      const b = (await posClaim(cs.pEntry, cs.first)).body; // the old POS fallback: a real but wrong supplier
      for (const c of [a, b]) {
        const stored = await db.customerClaim.findUniqueOrThrow({ where: { claimNumber: c.claimNumber } });
        expect(stored.supplierId).toBe(cs.sA.id);
        const fact = await db.claimFact.findUniqueOrThrow({ where: { claimId: stored.id } });
        expect([fact.supplierId, fact.supplierName]).toEqual([cs.sA.id, cs.sA.name]);
        const one = (await api('get', `/claims/${c.claimNumber}`, A).expect(200)).body;
        expect([one.supplierId, one.supplierName]).toEqual([cs.sA.id, cs.sA.name]);
      }
      const r = await row(cs.pEntry.id);
      expect(r.map((x: any) => [x.supplierId, x.supplierName, x.claimCount])).toEqual([[cs.sA.id, cs.sA.name, 2]]);
      // supplier entries with barcodes / newest PO / nothing at all: never the first supplier of the list
      await posClaim(cs.pBar, { id: 'UNKNOWN', name: 'ไม่ระบุผู้จำหน่าย' });
      await posClaim(cs.pPo, cs.first);
      await posClaim(cs.pNone, cs.first);
      expect((await row(cs.pBar.id)).map((x: any) => x.supplierId)).toEqual([cs.sB.id]);
      expect((await row(cs.pPo.id)).map((x: any) => x.supplierId)).toEqual([cs.sB.id]);
      expect((await row(cs.pNone.id)).map((x: any) => [x.supplierId, x.supplierName])).toEqual([['UNKNOWN', 'ไม่ระบุผู้จำหน่าย']]);
    });

    it('old claims stored with UNKNOWN / an empty or deleted supplier are resolved from the product when read', async () => {
      let n = 0;
      for (const own of ['UNKNOWN', '', 'deleted-supplier-id']) {
        const c = await db.customerClaim.create({ data: { claimNumber: `CSX-OLD-${++n}`, productId: cs.pPo.id, claimType: 'WARRANTY', problemDescription: 'csx old' } });
        await db.auditLog.create({ data: { action: 'CLAIM_META', entity: 'CustomerClaim', entityId: c.id, details: { frontendStatus: 'PENDING_SUPPLIER', resolutionType: 'SUPPLIER_RMA', supplierId: own, supplierName: 'ไม่ระบุผู้จำหน่าย' } } });
        // nothing is rewritten: the stored value stays, the screens resolve it
        expect((await db.claimFact.findUniqueOrThrow({ where: { claimId: c.id } })).supplierId).toBe(own === '' ? null : own);
      }
      const r = await row(cs.pPo.id);
      expect(r.map((x: any) => [x.supplierId, x.claimCount])).toEqual([[cs.sB.id, 4]]);
      // the claims list / GET /claims rows / supplier returns use the same rule
      const list = (await api('get', '/claims/list?search=CSX-OLD&limit=50', A).expect(200)).body.data;
      expect(list.map((c: any) => c.supplierId)).toEqual([cs.sB.id, cs.sB.id, cs.sB.id]);
      const sum = (await api('get', '/claims/returnable/summary', A).expect(200)).body;
      expect(sum.suppliers.some((s: any) => s.supplierId === cs.first.id)).toBe(false);
      const groups = (await api('get', `/claims/returnable/groups?supplierId=${cs.sB.id}&scope=supplier&search=CSX-PO&limit=50`, A).expect(200)).body.data;
      expect(groups.map((g: any) => [g.productId, g.supplierId, g.claimCount])).toEqual([[cs.pPo.id, cs.sB.id, 4]]);
    });

    it('the supplier of a claim-stock row can be changed (claims keep it as their own supplier)', async () => {
      const [r] = await row(cs.pNone.id);
      await api('patch', '/claims/claim-stock/supplier', A, { productId: cs.pNone.id, sku: r.sku, fromSupplierId: 'UNKNOWN', supplierId: 'nope' }).expect(400);
      const res = (await api('patch', '/claims/claim-stock/supplier', C, { productId: cs.pNone.id, sku: r.sku, fromSupplierId: 'UNKNOWN', supplierId: cs.sA.id }).expect(200)).body;
      expect(res).toMatchObject({ moved: 1, claims: 1, supplierId: cs.sA.id });
      expect((await row(cs.pNone.id)).map((x: any) => x.supplierId)).toEqual([cs.sA.id]);
      const log = await db.auditLog.findFirst({ where: { action: 'CLAIM_STOCK_SUPPLIER', entityId: cs.pNone.id } });
      expect(log).toBeTruthy();
    });

    it('adjusts the defective stock: add (with / without the normal stock), decrease, count; never below 0', async () => {
      const key = { productId: cs.pEntry.id, supplierId: cs.sA.id };
      const inStock = async () => (await row(cs.pEntry.id, 'IN_STOCK'))[0]?.inStockPieces ?? 0;
      expect(await inStock()).toBe(2);
      // permission = the normal stock adjustment (MANAGE_INVENTORY): the cashier is refused
      await api('post', '/claims/claim-stock/adjust', C, { ...key, kind: 'ADD', quantity: 1, reason: 'x' }).expect(403);
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'ADD', quantity: 1, reason: '  ' }).expect(400);
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'MOVE', quantity: 1, reason: 'x' }).expect(400);
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'ADD', quantity: 0, reason: 'x' }).expect(400);
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'SUB', quantity: 3, reason: 'นับผิด' }).expect(400);

      const normal0 = await stockOf(cs.pEntry.id);
      const add = (await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'ADD', quantity: 1, reason: 'พบของเสียในชั้นวาง' }).expect(201)).body;
      expect(add).toMatchObject({ kind: 'ADD', quantity: 1, previousQuantity: 2, newQuantity: 3, deductedFromStock: false, supplierId: cs.sA.id });
      expect(add.adjustNumber).toMatch(/^DA\d{4}-\d{4}$/);
      expect(await stockOf(cs.pEntry.id)).toBe(normal0);

      const moved = (await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'ADD', quantity: 2, reason: 'ของชำรุดจากหน้าร้าน', deductFromStock: true }).expect(201)).body;
      expect(moved).toMatchObject({ quantity: 2, newQuantity: 5, deductedFromStock: true });
      expect(await stockOf(cs.pEntry.id)).toBe(normal0 - 2);
      const mv = (await api('get', `/inventory/movements/page?page=1&limit=5&productId=${cs.pEntry.id}`, A).expect(200)).body.data[0];
      expect(mv).toMatchObject({ type: 'ADJUST_SUB', quantityChange: -2, referenceType: 'CLAIM_STOCK', referenceNo: moved.adjustNumber });
      // not enough normal stock: refused, nothing written
      const before = await db.claimStockAdjustment.count();
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'ADD', quantity: 50, reason: 'x', deductFromStock: true }).expect(400);
      expect(await db.claimStockAdjustment.count()).toBe(before);
      expect(await stockOf(cs.pEntry.id)).toBe(normal0 - 2);

      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'SUB', quantity: 1, reason: 'ทิ้ง / ทำลาย' }).expect(201);
      expect(await inStock()).toBe(4);
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'SUB', quantity: 5, reason: 'นับผิด' }).expect(400);
      const set = (await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'SET', quantity: 3, reason: 'ตรวจนับจริง' }).expect(201)).body;
      expect(set).toMatchObject({ kind: 'SET', quantity: -1, previousQuantity: 4, newQuantity: 3 });
      await api('post', '/claims/claim-stock/adjust', A, { ...key, kind: 'SET', quantity: -1, reason: 'x' }).expect(400);
      const [r] = await row(cs.pEntry.id, 'IN_STOCK');
      expect([r.inStockPieces, r.claimCount, r.adjustCount]).toEqual([3, 2, 4]);
      // stats count the pieces of the adjustments too
      const stats = (await rows('IN_STOCK')).stats;
      expect(stats.pieces).toBeGreaterThanOrEqual(3);

      // history (newest first) + audit log
      const hist = (await api('get', `/claims/claim-stock/adjustments?productId=${cs.pEntry.id}`, C).expect(200)).body;
      expect(hist.meta.total).toBe(4);
      expect(hist.data.map((h: any) => [h.kind, h.quantity, h.reason])).toEqual([
        ['SET', -1, 'ตรวจนับจริง'], ['SUB', -1, 'ทิ้ง / ทำลาย'], ['ADD', 2, 'ของชำรุดจากหน้าร้าน'], ['ADD', 1, 'พบของเสียในชั้นวาง'],
      ]);
      expect(hist.data[0].userName).toBeTruthy();
      expect(await db.auditLog.count({ where: { action: 'CLAIM_STOCK_ADJUST' } })).toBe(4);
      cs.adjNumbers = hist.data.map((h: any) => h.adjustNumber);
    });

    it('an adjustment goes back to the supplier with the claims of the product (return note) and comes back on cancel', async () => {
      const groups = (await api('get', `/claims/returnable/groups?supplierId=${cs.sA.id}&scope=supplier&search=CSX-ENTRY&limit=50`, A).expect(200)).body.data;
      expect(groups).toHaveLength(1);
      const g = groups[0];
      expect(g.totalQuantity).toBe(3);
      expect([...g.claimIds].sort()).toEqual(expect.arrayContaining(cs.adjNumbers));
      const note = (await api('post', '/supplier-returns', A, {
        supplierId: cs.sA.id, deductStock: false,
        items: [{ productId: cs.pEntry.id, itemType: 'DEFECTIVE', quantity: g.totalQuantity, unitCost: 100, claimId: g.claimIds.join(',') }],
      }).expect(201)).body;
      expect((await row(cs.pEntry.id, 'IN_STOCK'))).toEqual([]);
      expect(await db.claimStockAdjustment.count({ where: { productId: cs.pEntry.id, returnDocId: note.returnNumber } })).toBe(4);
      await api('post', `/supplier-returns/${note.returnNumber}/cancel`, A, { reason: 'csx' }).expect(201);
      expect((await row(cs.pEntry.id, 'IN_STOCK'))[0].inStockPieces).toBe(3);
      expect(await db.claimStockAdjustment.count({ where: { productId: cs.pEntry.id, returnDocId: null } })).toBe(4);
    });
  });

  describe('POS "ส่ง LINE": the bill picture goes to the member\'s linked LINE accounts (docs/pos-bill-image.md)', () => {
    const db = new PrismaClient();
    const pushes: { to: string; messages: any[] }[] = [];
    let lineServer: httpModule.Server;
    let lineFails = false;
    const jpeg = (n: number) => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]).toString('base64')}`;
    const send = (token: string, body: any) => api('post', '/online-shop/bill-image/line', token, body);

    beforeAll(async () => {
      lineServer = httpModule.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          res.setHeader('content-type', 'application/json');
          if (req.url === '/v2/bot/message/push') {
            if (lineFails) { res.statusCode = 429; res.end(JSON.stringify({ message: 'You have reached your monthly limit.' })); return; }
            const b = JSON.parse(body);
            pushes.push({ to: b.to, messages: b.messages });
            res.end('{}');
          } else { res.statusCode = 404; res.end('{}'); }
        });
      });
      await new Promise<void>((r) => lineServer.listen(0, '127.0.0.1', () => r()));
      process.env.LINE_API_BASE = `http://127.0.0.1:${(lineServer.address() as any).port}`;
    });
    afterAll(async () => {
      delete process.env.LINE_API_BASE;
      await new Promise((r) => lineServer?.close(r));
      await db.$disconnect();
    });

    it('linked member: text + picture to every linked account; LINE loads the picture by its signed link (also through the tunnel); logged', async () => {
      await api('put', '/online-shop/config', A, { messagingToken: 'tok-' + 'x'.repeat(40), publicBaseUrl: 'https://shop.example.com' }).expect(200);
      const cust = (await api('post', '/customers', A, { name: 'สมาชิกรูปบิล', phone: '0861112222' }).expect(201)).body;
      const other = (await api('post', '/customers', A, { name: 'สมาชิกไม่มีไลน์', phone: '0861113333' }).expect(201)).body;
      const U1 = 'U' + 'c3'.repeat(16);
      const U2 = 'U' + 'd4'.repeat(16);
      await db.shopVisitor.createMany({ data: [
        { lineUserId: U1, customerId: cust.id }, { lineUserId: U2, customerId: cust.id }, { lineUserId: 'dev-test-profile', customerId: cust.id },
      ] });

      // the POS asks first whether the member is linked
      expect((await api('get', `/online-shop/bill-image/status?customerId=${cust.id}`, C).expect(200)).body).toEqual({ linked: 2, ready: true });
      expect((await api('get', `/online-shop/bill-image/status?customerId=${other.id}`, C).expect(200)).body).toEqual({ linked: 0, ready: true });

      pushes.length = 0;
      const r = (await send(C, { customerId: cust.id, pictures: [{ image: jpeg(5000), preview: jpeg(500) }] }).expect(201)).body;
      expect(r).toEqual({ sent: 2, recipients: 2, message: null });
      expect(pushes.map((p) => p.to).sort()).toEqual([U1, U2].sort()); // never the test profile
      const [text, image] = pushes[0].messages;
      expect(text).toMatchObject({ type: 'text', text: expect.stringContaining('สมาชิกรูปบิล') });
      expect(image.type).toBe('image');
      expect(image.originalContentUrl).toMatch(/^https:\/\/shop\.example\.com\/api\/public\/shop\/bill\/[0-9a-f-]{36}\.jpg\?s=/);
      expect(image.previewImageUrl).toMatch(/-p\.jpg\?s=/);

      // LINE's servers fetch it through the shop tunnel: the signed link works, anything else is 404
      const path = (u: string) => u.replace('https://shop.example.com', '');
      const full = await request(app.getHttpServer()).get(path(image.originalContentUrl)).set('cf-ray', '8f00bb-SIN').buffer(true).expect(200);
      expect(full.headers['content-type']).toBe('image/jpeg');
      expect(full.body.length).toBe(5004);
      const prev = await request(app.getHttpServer()).get(path(image.previewImageUrl)).set('cf-ray', '8f00bb-SIN').buffer(true).expect(200);
      expect(prev.body.length).toBe(504);
      await request(app.getHttpServer()).get(path(image.originalContentUrl).replace(/s=[^&]+/, 's=AAAA')).set('cf-ray', 'x').expect(404);
      await request(app.getHttpServer()).get(path(image.originalContentUrl).split('?')[0]).set('cf-ray', 'x').expect(404);
      // the staff endpoints are not reachable through the tunnel
      await request(app.getHttpServer()).post('/api/online-shop/bill-image/line').set('cf-ray', 'x').set('Authorization', `Bearer ${C}`).send({}).expect(404);

      const log = await db.auditLog.findFirst({ where: { action: 'LINE_SEND_BILL_IMAGE', entityId: cust.id } });
      expect(log?.details).toMatchObject({ recipients: 2, sent: 2 });

      // a member without LINE, no member, not a picture: refused with the reason
      expect((await send(C, { customerId: other.id, pictures: [{ image: jpeg(100), preview: jpeg(50) }] }).expect(400)).body.message).toContain('ยังไม่ได้เชื่อม LINE');
      expect((await send(C, { pictures: [{ image: jpeg(100), preview: jpeg(50) }] }).expect(400)).body.message).toContain('เลือกลูกค้าสมาชิก');
      await send(C, { customerId: cust.id, pictures: [{ image: 'data:image/jpeg;base64,PHN2Zz4=', preview: jpeg(50) }] }).expect(400);
      await send(C, { customerId: cust.id, pictures: [{ image: 'data:image/svg+xml;base64,PHN2Zz4=', preview: jpeg(50) }] }).expect(400);
      await send(C, { customerId: cust.id, pictures: [{ image: jpeg(100), preview: jpeg(1024 * 1024 + 10) }] }).expect(400);

      // LINE refuses (monthly quota): nothing sent, the reason comes back
      lineFails = true;
      const q = (await send(C, { customerId: cust.id, pictures: [{ image: jpeg(100), preview: jpeg(50) }] }).expect(201)).body;
      expect(q).toMatchObject({ sent: 0, recipients: 2, message: expect.stringContaining('429') });
      lineFails = false;

      // pictures older than 30 days are removed when the next one is sent
      await db.posBillImage.updateMany({ data: { createdAt: new Date(Date.now() - 31 * 86400_000) } });
      await send(C, { customerId: cust.id, pictures: [{ image: jpeg(100), preview: jpeg(50) }] }).expect(201);
      expect(await db.posBillImage.count()).toBe(1);

      // no public address: LINE could not load the picture, so the POS is told before anything is stored
      await db.onlineShopConfig.update({ where: { id: 1 }, data: { publicBaseUrl: null } });
      expect((await send(C, { customerId: cust.id, pictures: [{ image: jpeg(100), preview: jpeg(50) }] }).expect(400)).body.message).toContain('https');
      expect((await api('get', `/online-shop/bill-image/status?customerId=${cust.id}`, C).expect(200)).body).toEqual({ linked: 2, ready: false });
      await db.onlineShopConfig.update({ where: { id: 1 }, data: { publicBaseUrl: 'https://shop.example.com' } });
    });

    it('payment choice: cash on delivery / transfer (account details + its QR picture) for the cart; closed bills: what is still owed, or paid', async () => {
      const cust = (await api('post', '/customers', A, { name: 'สมาชิกชำระบิล', phone: '0861114444' }).expect(201)).body;
      const other = (await api('post', '/customers', A, { name: 'สมาชิกคนอื่น', phone: '0861115555' }).expect(201)).body;
      const U3 = 'U' + 'e5'.repeat(16);
      await db.shopVisitor.create({ data: { lineUserId: U3, customerId: cust.id } });
      const pp = (await api('post', '/bank-accounts', A, { bankName: 'ธนาคารกสิกรไทย', accountName: 'บจก. ปุริม พร้อมเพย์', accountNumber: '555-1-11111-1', promptpayType: 'MOBILE', promptpayId: '0899999999' }).expect(201)).body;
      const plain = (await api('post', '/bank-accounts', A, { bankName: 'ธนาคารไทยพาณิชย์', accountName: 'บจก. ปุริม', accountNumber: '555-2-22222-2' }).expect(201)).body;
      const pic = { pictures: [{ image: jpeg(300), preview: jpeg(30) }] };
      const last = () => pushes[pushes.length - 1];

      // the cart, cash on delivery: the amount the POS shows
      pushes.length = 0;
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'COD', amount: 1234.5 } }).expect(201);
      expect(last().messages).toHaveLength(2);
      expect(last().messages[0].text).toMatch(/^รายการสินค้าในบิลของคุณสมาชิกชำระบิล จาก.+\nยอดที่ต้องชำระ ฿1,234\.50\nวิธีชำระ: เงินสด เก็บเงินปลายทาง \(ชำระตอนรับสินค้า\)$/);

      // transfer to a PromptPay account: the account from the server, then the lines and the total/QR pictures
      await send(C, { customerId: cust.id, pictures: [...pic.pictures, { image: jpeg(400), preview: jpeg(40) }], payment: { method: 'TRANSFER', amount: 99, bankAccountId: pp.id } }).expect(201);
      const [t, bill, qr] = last().messages;
      expect(t.text).toContain('ธนาคารกสิกรไทย\nเลขที่บัญชี 555-1-11111-1\nชื่อบัญชี บจก. ปุริม พร้อมเพย์');
      expect(t.text).toContain('ล็อกยอด ฿99.00');
      expect(bill.type).toBe('image');
      expect(qr.type).toBe('image');
      expect(qr.originalContentUrl).not.toBe(bill.originalContentUrl);
      const got = await request(app.getHttpServer()).get(qr.originalContentUrl.replace('https://shop.example.com', '')).set('cf-ray', 'x').buffer(true).expect(200);
      expect(got.body.length).toBe(404);
      const log = await db.auditLog.findFirst({ where: { action: 'LINE_SEND_BILL_IMAGE', entityId: cust.id }, orderBy: { createdAt: 'desc' } });
      expect(log?.details).toMatchObject({ method: 'TRANSFER', amount: 99, bankAccountId: pp.id, sent: 1 });

      // an account without QR: number and name only
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'TRANSFER', amount: 50, bankAccountId: plain.id } }).expect(201);
      expect(last().messages).toHaveLength(2);
      expect(last().messages[0].text).toContain('เลขที่บัญชี 555-2-22222-2');
      expect(last().messages[0].text).not.toContain('QR');

      // refused: unknown method / account, no amount, PAID for an open cart, no picture, too many
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'CASH', amount: 10 } }).expect(400);
      expect((await send(C, { customerId: cust.id, ...pic, payment: { method: 'TRANSFER', amount: 10 } }).expect(400)).body.message).toContain('เลือกบัญชี');
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'TRANSFER', amount: 10, bankAccountId: cust.id } }).expect(400);
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'COD', amount: 0 } }).expect(400);
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'COD', amount: 'x' } }).expect(400);
      await send(C, { customerId: cust.id, ...pic, payment: { method: 'PAID' } }).expect(400);
      await send(C, { customerId: cust.id, ...pic, pictures: [], payment: { method: 'COD', amount: 10 } }).expect(400);
      await send(C, { customerId: cust.id, pictures: Array(41).fill(pic.pictures[0]), payment: { method: 'COD', amount: 10 } }).expect(400);

      // closed bills
      const prod = (await api('post', '/products', A, { name: 'สินค้าบิลปิด', unit: 'ชิ้น', basePrice: 120, priceLevel1: 120, costPrice: 1 }).expect(201)).body;
      await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'ADD', amount: 20, reason: 'e2e' }).expect(201);
      const sh = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-billshare' }).expect(201)).body.shift;
      const sell = async (payments: any[], customerId = cust.id, qty = 3) =>
        (await api('post', '/orders/checkout', A, { clientOrderId: randomUUID(), shiftId: sh.id, customerId, items: [{ productId: prod.id, quantity: qty, unitPrice: 120 }], payments }).expect(201)).body;
      const credit = await sell([{ method: 'CASH', amount: 60 }, { method: 'CREDIT_DEBT', amount: 300 }]);
      const paid = await sell([{ method: 'CASH', amount: 360 }]);
      const others = await sell([{ method: 'CASH', amount: 120 }], other.id, 1);

      // credit: the remaining debt, whatever amount the POS sent
      await send(C, { customerId: cust.id, ...pic, orderId: credit.id, payment: { method: 'COD', amount: 1 } }).expect(201);
      expect(last().messages[0].text).toContain(`บิลเลขที่ ${credit.orderNumber}\nยอดค้างชำระ ฿300.00 (ชำระแล้ว ฿60.00)`);
      expect((await send(C, { customerId: cust.id, ...pic, orderId: credit.id, payment: { method: 'PAID' } }).expect(400)).body.message).toContain('ยอดค้าง');
      // paid: sent as paid (no QR, no account)
      await send(C, { customerId: cust.id, ...pic, orderId: paid.id }).expect(201);
      expect(last().messages[0].text).toContain('บิลนี้ชำระเงินครบแล้ว');
      await send(C, { customerId: cust.id, ...pic, orderId: paid.id, payment: { method: 'TRANSFER', bankAccountId: pp.id } }).expect(201);
      expect(last().messages[0].text).toContain('บิลนี้ชำระเงินครบแล้ว');
      // someone else's bill, an unknown one, a voided one
      expect((await send(C, { customerId: cust.id, ...pic, orderId: others.id }).expect(400)).body.message).toContain('ไม่ใช่ของลูกค้า');
      await send(C, { customerId: cust.id, ...pic, orderId: randomUUID() }).expect(404);
      await api('post', `/orders/${paid.id}/void`, A, { reason: 'e2e' }).expect(201);
      expect((await send(C, { customerId: cust.id, ...pic, orderId: paid.id }).expect(400)).body.message).toContain('ยกเลิก');
    });

    it('ไลน์ร้าน: any bill goes to the shop\'s LINE group (walk-in, member without LINE), long bills in several pushes, never without a group', async () => {
      const G = 'C' + 'ab'.repeat(16);
      const pic = { pictures: [{ image: jpeg(300), preview: jpeg(30) }, { image: jpeg(310), preview: jpeg(31) }] };
      const status = async () => (await api('get', '/online-shop/bill-image/shop-status', C).expect(200)).body;
      const was = await db.onlineShopConfig.findUnique({ where: { id: 1 }, select: { staffGroupId: true } });
      const member = (await api('post', '/customers', A, { name: 'สมาชิกยังไม่ผูก', phone: '0861116666' }).expect(201)).body;
      try {
        // no group chosen: the reason, nothing sent or stored
        await db.onlineShopConfig.update({ where: { id: 1 }, data: { staffGroupId: null } });
        expect(await status()).toMatchObject({ ready: false, reason: expect.stringContaining('กลุ่ม LINE') });
        pushes.length = 0;
        const stored = await db.posBillImage.count();
        expect((await send(C, { target: 'shop', ...pic, payment: { method: 'COD', amount: 50 } }).expect(400)).body.message).toContain('กลุ่ม LINE');
        expect(pushes).toHaveLength(0);
        expect(await db.posBillImage.count()).toBe(stored);
        // the bot has left the group
        await db.lineGroup.create({ data: { groupId: G, name: 'กลุ่มหน้าร้าน', leftAt: new Date() } });
        await db.onlineShopConfig.update({ where: { id: 1 }, data: { staffGroupId: G } });
        expect(await status()).toMatchObject({ ready: false, reason: expect.stringContaining('ออกจากกลุ่ม') });
        await db.lineGroup.update({ where: { groupId: G }, data: { leftAt: null } });
        expect(await status()).toEqual({ ready: true, groupName: 'กลุ่มหน้าร้าน', reason: null });

        // walk-in cart
        expect((await send(C, { target: 'shop', ...pic, payment: { method: 'COD', amount: 50 } }).expect(201)).body).toEqual({ sent: 1, recipients: 1, message: null });
        expect(pushes[0].to).toBe(G);
        expect(pushes[0].messages.map((m) => m.type)).toEqual(['text', 'text', 'image', 'image']);
        expect(pushes[0].messages[0].text).toContain('ลูกค้า: ลูกค้าทั่วไป');
        expect(pushes[0].messages[1].text).toMatch(/^รายการสินค้าในบิล จาก.+\nยอดที่ต้องชำระ ฿50\.00/);
        await request(app.getHttpServer()).get(pushes[0].messages[2].originalContentUrl.replace('https://shop.example.com', '')).set('cf-ray', 'x').expect(200);
        const log = await db.auditLog.findFirst({ where: { action: 'LINE_SEND_BILL_IMAGE' }, orderBy: { createdAt: 'desc' } });
        expect(log).toMatchObject({ entity: 'PosBillImage', details: { target: 'shop', sent: 1 } });

        // a member without LINE: name and phone for the staff
        await send(C, { target: 'shop', customerId: member.id, ...pic, payment: { method: 'COD', amount: 50 } }).expect(201);
        expect(pushes[1].messages[0].text).toContain('ลูกค้า: สมาชิกยังไม่ผูก 0861116666');

        // 6 pictures + 2 texts = 5 + 3 messages, in order
        pushes.length = 0;
        const six = Array.from({ length: 6 }, (_, i) => ({ image: jpeg(100 + i), preview: jpeg(10) }));
        await send(C, { target: 'shop', pictures: six, payment: { method: 'COD', amount: 50 } }).expect(201);
        expect(pushes.map((p) => p.messages.length)).toEqual([5, 3]);
        const lastPic = await request(app.getHttpServer()).get(pushes[1].messages[2].originalContentUrl.replace('https://shop.example.com', '')).buffer(true).expect(200);
        expect(lastPic.body.length).toBe(109);

        // a closed walk-in bill: the customer comes from the bill; another member's id is refused
        const prod = (await api('post', '/products', A, { name: 'สินค้าไลน์ร้าน', unit: 'ชิ้น', basePrice: 10, priceLevel1: 10, costPrice: 1 }).expect(201)).body;
        await api('post', '/inventory/adjust', A, { productId: prod.id, type: 'ADD', amount: 20, reason: 'e2e' }).expect(201);
        const sh = (await api('post', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-term-lineshop' }).expect(201)).body.shift;
        const sell = async (customerId?: string) => (await api('post', '/orders/checkout', A, { clientOrderId: randomUUID(), shiftId: sh.id, customerId, items: [{ productId: prod.id, quantity: 1, unitPrice: 10 }], payments: [{ method: 'CASH', amount: 10 }] }).expect(201)).body;
        const walkIn = await sell();
        const owned = await sell(member.id);
        pushes.length = 0;
        await send(C, { target: 'shop', ...pic, orderId: walkIn.id }).expect(201);
        expect(pushes[0].messages[0].text).toContain(`ลูกค้า: ลูกค้าทั่วไป\nบิลเลขที่ ${walkIn.orderNumber}`);
        expect(pushes[0].messages[1].text).toContain('บิลนี้ชำระเงินครบแล้ว');
        await send(C, { target: 'shop', ...pic, orderId: owned.id }).expect(201);
        expect(pushes[1].messages[0].text).toContain('ลูกค้า: สมาชิกยังไม่ผูก');
        await send(C, { target: 'shop', customerId: member.id, ...pic, orderId: walkIn.id }).expect(400);
        // the customer way still needs a member; no other target
        await send(C, { ...pic, orderId: walkIn.id }).expect(400);
        await send(C, { target: G, ...pic }).expect(400);
      } finally {
        await db.onlineShopConfig.update({ where: { id: 1 }, data: { staffGroupId: was?.staffGroupId ?? null } });
        await db.lineGroup.deleteMany({ where: { groupId: G } });
      }
    });
  });

  describe('bill lines, POS ค่าส่ง, quotations -> back-office orders (owner 2026-12-11, docs/quotations-and-picking-check.md)', () => {
    const qs: Record<string, any> = {};
    it('a bill reads back its lines in the order they were sold (ค่าส่ง made last stays last)', async () => {
      const mk = async (name: string, price: number) => {
        const p = (await api('post', '/products', A, { name, basePrice: price, priceLevel1: price, costPrice: 1, unit: 'ชิ้น' }).expect(201)).body;
        // in stock: selling more than the stock needs a manager PIN (docs/pos-stock-short.md)
        await api('post', '/inventory/adjust', A, { productId: p.id, type: 'SET', amount: 100, reason: 'e2e' }).expect(201);
        return p;
      };
      qs.a = await mk('QT สินค้า A', 30);
      qs.b = await mk('QT สินค้า B', 45);
      qs.c = await mk('QT สินค้า C', 12);
      // the POS "ค่าส่ง" button gets the system service product (created on first use)
      qs.fee = (await api('get', '/online-shop/delivery-product', C).expect(200)).body;
      expect(qs.fee).toMatchObject({ sku: 'SYS-DELIVERY-FEE', name: 'ค่าส่ง' });
      const db = new PrismaClient();
      try {
        let open = await db.shift.findFirst({ where: { status: 'OPEN', user: { username: 'cashier1' } } });
        if (!open) open = (await api('post', '/shifts/open', C, { startingCash: 500, terminalId: 'e2e-qt' }).expect(201)).body.shift;
        // many bills: storage order of rows is not the bill order; the reads must follow line_no
        for (let n = 0; n < 3; n++) {
          const items = [
            { productId: qs.c.id, quantity: 1, unitPrice: 12 }, { productId: qs.a.id, quantity: 2, unitPrice: 30 },
            { productId: qs.b.id, quantity: 1, unitPrice: 45 }, { productId: qs.fee.id, quantity: 1, unitPrice: 50 },
          ];
          const total = 12 + 60 + 45 + 50;
          // ค่าส่ง is a service: no stock, never 'more than the stock' (docs/pos-stock-short.md)
          const r = await api('post', '/orders/checkout', C, { clientOrderId: randomUUID(), shiftId: open!.id, items, payments: [{ method: 'CASH', amount: total }] }).expect(201);
          const names = (rows: any[]) => rows.map((i: any) => i.productId);
          expect(names(r.body.items)).toEqual(items.map((i) => i.productId));
          expect((await db.orderItem.findMany({ where: { orderId: r.body.id }, orderBy: { lineNo: 'asc' } })).map((i) => i.lineNo)).toEqual([0, 1, 2, 3]);
          // a later change of the first lines (as an UPDATE would) moves rows in storage; the bill keeps its order
          await db.$executeRaw`UPDATE order_items SET unit_cost = unit_cost WHERE order_id = ${r.body.id} AND line_no < 3`;
          expect(names((await api('get', `/orders/${r.body.id}`, A).expect(200)).body.items)).toEqual(items.map((i) => i.productId));
        }
      } finally {
        await db.$disconnect();
      }
    });

    it('quotation: priced at the customer level or typed, edited, converted once to a back-office order (no LINE)', async () => {
      qs.member = (await api('post', '/customers', A, { name: 'QT ลูกค้าส่ง', phone: '0811122233', priceLevel: 1, deliveryFee: 70 }).expect(201)).body;
      await api('post', '/quotations', C, { contactName: '', items: [{ productId: qs.a.id, quantity: 1 }] }).expect(400); // no name, no member
      const q = (await api('post', '/quotations', C, {
        customerId: qs.member.id, fulfillment: 'DELIVERY', deliveryFee: 70, validUntil: '2026-12-31', note: 'ราคารวมติดตั้ง',
        items: [{ productId: qs.a.id, quantity: 3 }, { productId: qs.b.id, quantity: 2, unitPrice: 40 }],
      }).expect(201)).body;
      expect(q.quotationNo).toMatch(/^QT\d{4}-\d{4}$/);
      expect(q).toMatchObject({ status: 'OPEN', contactName: 'QT ลูกค้าส่ง', contactPhone: '0811122233', subtotal: 170, deliveryFee: 70, totalAmount: 240 });
      expect(q.items.map((i: any) => [i.name, i.quantity, i.unitPrice, i.total])).toEqual([['QT สินค้า A', 3, 30, 90], ['QT สินค้า B', 2, 40, 80]]);
      // edit: one more line
      const e = (await api('patch', `/quotations/${q.id}`, C, {
        customerId: qs.member.id, fulfillment: 'DELIVERY', deliveryFee: 70, validUntil: '2026-12-31',
        items: [{ productId: qs.a.id, quantity: 3, unitPrice: 30 }, { productId: qs.b.id, quantity: 2, unitPrice: 40 }, { productId: qs.c.id, quantity: 5 }],
      }).expect(200)).body;
      expect(e.totalAmount).toBe(170 + 60 + 70);
      const list = (await api('get', '/quotations?status=OPEN&search=QT%20ลูกค้าส่ง', C).expect(200)).body;
      expect(list.data.map((r: any) => r.id)).toContain(q.id);
      // convert -> SO order, accepted, at the quoted prices, LINE untouched
      const c = (await api('post', `/quotations/${q.id}/convert`, C).expect(201)).body;
      expect(c.quotation).toMatchObject({ status: 'CONVERTED', order: { orderNo: c.order.orderNo } });
      expect(c.order).toMatchObject({ source: 'BACKOFFICE', status: 'ACCEPTED', totalAmount: 300, deliveryFee: 70, quotation: { id: q.id, quotationNo: q.quotationNo } });
      expect(c.order.orderNo).toMatch(/^SO\d{4}-\d{4}$/);
      expect(c.order.items.map((i: any) => [i.name, i.quantity, i.unitPrice])).toEqual([['QT สินค้า A', 3, 30], ['QT สินค้า B', 2, 40], ['QT สินค้า C', 5, 12]]);
      expect(c.order.lineNotice).toBeNull();
      qs.order = c.order;
      // once only; read only after
      await api('post', `/quotations/${q.id}/convert`, C).expect(400);
      await api('patch', `/quotations/${q.id}`, C, { contactName: 'x', items: [{ productId: qs.a.id, quantity: 1 }] }).expect(400);
      await api('post', `/quotations/${q.id}/cancel`, C).expect(400);
    });

    it('back-office orders have their own list / counts; the POS gets them like LINE orders (picking, check, payment)', async () => {
      const bo = (await api('get', '/online-shop/orders?status=all&source=BACKOFFICE&limit=100', C).expect(200)).body.data;
      expect(bo.map((r: any) => r.id)).toContain(qs.order.id);
      expect(bo.every((r: any) => r.source === 'BACKOFFICE')).toBe(true);
      const line = (await api('get', '/online-shop/orders?status=all&source=LINE&limit=100', C).expect(200)).body.data;
      expect(line.map((r: any) => r.id)).not.toContain(qs.order.id);
      expect((await api('get', '/online-shop/counts?source=BACKOFFICE', C).expect(200)).body.statuses.ACCEPTED).toBeGreaterThanOrEqual(1);
      // picking slip + picked + the POS bill: the same steps as a LINE order
      const slip = (await api('post', `/online-shop/orders/${qs.order.id}/picking-slip`, C).expect(201)).body;
      expect(slip.items.map((i: any) => i.name)).toEqual(['QT สินค้า A', 'QT สินค้า B', 'QT สินค้า C']);
      // picking check substitute: the line becomes the scanned product at its own price
      const sub = (await api('patch', `/online-shop/orders/${qs.order.id}`, C, {
        items: [{ productId: qs.a.id, unitId: null, quantity: 3, unitPrice: 30 }, { productId: qs.b.id, unitId: null, quantity: 2, unitPrice: 40 }, { productId: qs.a.id, unitId: null, quantity: 5 }],
      }).expect(200)).body;
      expect(sub.items.map((i: any) => [i.name, i.quantity, i.unitPrice])).toEqual([['QT สินค้า A', 8, 30], ['QT สินค้า B', 2, 40]]);
      const pos = (await api('post', `/online-shop/orders/${qs.order.id}/pos`, C, {}).expect(201)).body;
      expect(pos.note).toContain('บิลสั่งของ');
      expect(pos.lines[pos.lines.length - 1]).toMatchObject({ name: 'ค่าส่ง', unitPrice: 70 });
      // directly keyed order (no quotation)
      const direct = (await api('post', '/online-shop/backoffice-orders', C, { contactName: 'ลูกค้าหน้าร้าน', fulfillment: 'PICKUP', items: [{ productId: qs.c.id, quantity: 2 }] }).expect(201)).body;
      expect(direct).toMatchObject({ source: 'BACKOFFICE', status: 'ACCEPTED', totalAmount: 24, deliveryFee: 0, quotation: null });
      await api('post', '/online-shop/backoffice-orders', C, { contactName: 'x', items: [] }).expect(400);
    });

    it('a cancelled quotation cannot be converted', async () => {
      const q = (await api('post', '/quotations', C, { contactName: 'ยกเลิกทดสอบ', items: [{ productId: qs.c.id, quantity: 1 }] }).expect(201)).body;
      expect(q).toMatchObject({ fulfillment: 'PICKUP', deliveryFee: 0, totalAmount: 12 });
      await api('post', `/quotations/${q.id}/cancel`, C).expect(201);
      await api('post', `/quotations/${q.id}/convert`, C).expect(400);
    });
  });

  describe('customer display (iPad): pairing, live relay, token scope, unpair, LAN only', () => {
    type SseEvent = { type: string; data: any };
    let base = '';
    beforeAll(async () => {
      const server = app.getHttpServer() as httpModule.Server;
      if (!server.listening) await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      base = `http://127.0.0.1:${(server.address() as any).port}`;
    });

    /** Opens the display stream and parses its events (Nest SSE: "event: x\ndata: {...}\n\n"). */
    const openStream = (token: string) =>
      new Promise<{ status: number; events: SseEvent[]; ended: () => boolean; close: () => void; waitFor: (pred: (e: SseEvent) => boolean, ms?: number) => Promise<SseEvent> }>((resolve, reject) => {
        const req = httpModule.get(`${base}/api/customer-display/stream?t=${encodeURIComponent(token)}`, (res) => {
          const events: SseEvent[] = [];
          const waiters: Array<() => void> = [];
          let buf = '';
          let ended = false;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buf += chunk;
            let i: number;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const blockText = buf.slice(0, i);
              buf = buf.slice(i + 2);
              let type = 'message';
              let data = '';
              for (const line of blockText.split('\n')) {
                if (line.startsWith('event: ')) type = line.slice(7);
                else if (line.startsWith('data: ')) data += line.slice(6);
              }
              let parsed: any = null;
              try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
              events.push({ type, data: parsed });
              waiters.slice().forEach((w) => w());
            }
          });
          res.on('end', () => { ended = true; waiters.slice().forEach((w) => w()); });
          resolve({
            status: res.statusCode || 0,
            events,
            ended: () => ended,
            close: () => req.destroy(),
            waitFor: (pred, ms = 3000) => new Promise((ok, fail) => {
              const check = () => { const e = events.find(pred); if (e) { ok(e); return true; } return false; };
              if (check()) return;
              const t = setTimeout(() => fail(new Error('no matching display event: ' + JSON.stringify(events))), ms);
              waiters.push(() => { if (check()) clearTimeout(t); });
            }),
          });
        });
        req.on('error', reject);
      });

    const snapshot = (seq: number, over: Record<string, any> = {}) => ({
      v: 1, session: 'e2e-session', seq, mode: 'cart', storeName: 'ร้าน E2E',
      lines: [{ key: 'p:u:0', name: 'ปูนซีเมนต์', qty: 2, unitName: 'ถุง', unitPrice: 150, lineTotal: 300, discountNote: null, thumbUrl: null }],
      lineCount: 1, itemCount: 2, discount: 0, total: 300, member: null, payment: null, ...over,
    });
    const TERMINAL = 'e2e-display-till-1';
    const state2: { token?: string; deviceId?: string } = {};

    it('pairs an iPad: code -> cashier enters it on the till -> the iPad collects its token once', async () => {
      const start = (await http.post('/api/customer-display/pair/start').expect(200)).body;
      expect(start.code).toMatch(/^\d{6}$/);
      expect(typeof start.secret).toBe('string');
      const status = (q: string) => http.get(`/api/customer-display/pair/status?${q}`);
      expect((await status(`code=${start.code}&s=${start.secret}`).expect(200)).body).toMatchObject({ status: 'waiting' });
      await status(`code=${start.code}&s=wrong`).expect(404);

      // no login -> 401; wrong code -> 400; bad terminal id -> 400
      await http.post('/api/customer-display/pair').send({ code: start.code, terminalId: TERMINAL }).expect(401);
      const wrong = start.code === '000000' ? '000001' : '000000';
      await api('post', '/customer-display/pair', C, { code: wrong, terminalId: TERMINAL }).expect(400);
      await api('post', '/customer-display/pair', C, { code: start.code, terminalId: 'bad id!' }).expect(400);

      const paired = (await api('post', '/customer-display/pair', C, { code: start.code, terminalId: TERMINAL, terminalName: 'เคาน์เตอร์ 1' }).expect(200)).body;
      expect(paired.label).toBe('จอลูกค้า เคาน์เตอร์ 1');
      // the same code cannot pair a second time
      await api('post', '/customer-display/pair', C, { code: start.code, terminalId: TERMINAL }).expect(400);

      const done = (await status(`code=${start.code}&s=${start.secret}`).expect(200)).body;
      expect(done).toMatchObject({ status: 'paired', deviceId: paired.id, label: paired.label });
      expect(done.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await status(`code=${start.code}&s=${start.secret}`).expect(404); // handed over once only
      state2.token = done.token;
      state2.deviceId = paired.id;

      // only the hash is stored
      const prisma = new PrismaClient();
      const row = await prisma.customerDisplayDevice.findUnique({ where: { id: paired.id } });
      const audit = await prisma.auditLog.count({ where: { action: 'CUSTOMER_DISPLAY_PAIR', entityId: paired.id } });
      await prisma.$disconnect();
      expect(row?.tokenHash).toHaveLength(64);
      expect(row?.tokenHash).not.toContain(done.token);
      expect(audit).toBe(1);

      expect((await http.get(`/api/customer-display/me?t=${done.token}`).expect(200)).body).toMatchObject({ id: paired.id, terminalId: TERMINAL });
      await http.get(`/api/customer-display/me?t=${'x'.repeat(43)}`).expect(401);
      await http.get('/api/customer-display/me').expect(401);
      const till = (await api('get', `/customer-display/terminal?terminalId=${TERMINAL}`, C).expect(200)).body.devices;
      expect(till.map((x: any) => x.id)).toEqual([paired.id]);
    });

    it('relays the till\'s snapshots live to its display only; drops older / invalid ones', async () => {
      const s = await openStream(state2.token!);
      try {
        expect(s.status).toBe(200);
        await s.waitFor((e) => e.type === 'closed'); // nothing published yet
        expect((await api('get', '/customer-display/devices', A).expect(200)).body.devices.find((x: any) => x.id === state2.deviceId).connected).toBe(true);

        expect((await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(1) }).expect(200)).body).toEqual({ forwarded: true });
        const got = await s.waitFor((e) => e.type === 'snapshot' && e.data.seq === 1);
        expect(got.data).toMatchObject({ total: 300, lines: [{ name: 'ปูนซีเมนต์' }] });

        expect((await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(1, { total: 1 }) }).expect(200)).body).toEqual({ forwarded: false });
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: { ...snapshot(2), v: 9 } }).expect(400);
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(2, { lines: new Array(201).fill(snapshot(1).lines[0]) }) }).expect(400);
        await http.post('/api/customer-display/publish').send({ terminalId: TERMINAL, snapshot: snapshot(3) }).expect(401);
        // another till's snapshot never reaches this display
        await api('post', '/customer-display/publish', C, { terminalId: 'e2e-other-till', snapshot: snapshot(50, { total: 999 }) }).expect(200);

        const pay = { method: 'QR', amount: 300, qrPayload: '00020101021229370016A000000677010111011300668123456785802TH530376454063000.006304ABCD', qrImageUrl: null, accountName: 'ร้าน E2E', bankName: null, accountNumber: null };
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(4, { mode: 'payment', payment: pay }) }).expect(200);
        expect((await s.waitFor((e) => e.type === 'snapshot' && e.data.seq === 4)).data.payment).toEqual(pay);
        expect(s.events.some((e) => e.type === 'snapshot' && e.data.total === 999)).toBe(false);
        expect(s.events.some((e) => e.type === 'snapshot' && e.data.total === 1)).toBe(false);
      } finally {
        s.close();
      }
      // a reconnecting display gets the latest snapshot at once
      const again = await openStream(state2.token!);
      try {
        expect((await again.waitFor((e) => e.type === 'snapshot')).data.seq).toBe(4);
      } finally {
        again.close();
      }
    });

    it('LINE add-friend link setting and the idle / thank-you extras on the relayed snapshot', async () => {
      // settings: only a LINE OA link is stored; '' clears it
      await api('patch', '/settings', A, { lineFriendUrl: 'https://evil.example/x' }).expect(400);
      await api('patch', '/settings', A, { lineFriendUrl: 'http://lin.ee/AbCd123' }).expect(400);
      expect((await api('patch', '/settings', A, { lineFriendUrl: ' https://lin.ee/AbCd123 ' }).expect(200)).body.lineFriendUrl).toBe('https://lin.ee/AbCd123');
      expect((await api('get', '/settings', C).expect(200)).body.lineFriendUrl).toBe('https://lin.ee/AbCd123');
      expect((await api('patch', '/settings', A, { lineFriendUrl: '' }).expect(200)).body.lineFriendUrl).toBeNull();

      const s = await openStream(state2.token!);
      try {
        await s.waitFor((e) => e.type === 'snapshot');
        const member = { maskedName: 'สมชาย ก***', points: 10 };
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(5, { mode: 'thanks', member, pointsEarned: 3 }) }).expect(200);
        expect((await s.waitFor((e) => e.type === 'snapshot' && e.data.seq === 5)).data).toMatchObject({ mode: 'thanks', pointsEarned: 3 });
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(6, { mode: 'idle', lines: [], lineFriendUrl: 'https://lin.ee/AbCd123' }) }).expect(200);
        expect((await s.waitFor((e) => e.type === 'snapshot' && e.data.seq === 6)).data.lineFriendUrl).toBe('https://lin.ee/AbCd123');
        // a foreign link never reaches the customer screen
        await api('post', '/customer-display/publish', C, { terminalId: TERMINAL, snapshot: snapshot(7, { mode: 'idle', lines: [], lineFriendUrl: 'https://evil.example/x' }) }).expect(200);
        expect((await s.waitFor((e) => e.type === 'snapshot' && e.data.seq === 7)).data.lineFriendUrl).toBeNull();
      } finally {
        s.close();
      }
    });

    it('fixed bank QR picture only with a display token', async () => {
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const acc = (await api('post', '/bank-accounts', A, { bankName: 'กสิกรไทย', accountName: 'ร้าน QR รูป', accountNumber: '555-0-00001-1', qrCodeUrl: png }).expect(201)).body;
      const r = await http.get(`/api/customer-display/bank-qr/${acc.id}?t=${state2.token}`).expect(200);
      expect(r.headers['content-type']).toBe('image/png');
      expect(Buffer.isBuffer(r.body) ? r.body.length : 0).toBeGreaterThan(10);
      await http.get(`/api/customer-display/bank-qr/${acc.id}`).expect(401);
      await http.get(`/api/customer-display/bank-qr/${randomUUID()}?t=${state2.token}`).expect(404);
      await api('delete', `/bank-accounts/${acc.id}`, A);
    });

    it('back office: list / rename for ADMIN and MANAGER only', async () => {
      await api('get', '/customer-display/devices', C).expect(403);
      await api('patch', `/customer-display/devices/${state2.deviceId}`, C, { label: 'x' }).expect(403);
      await api('patch', `/customer-display/devices/${state2.deviceId}`, A, { label: '  ' }).expect(400);
      expect((await api('patch', `/customer-display/devices/${state2.deviceId}`, A, { label: 'ไอแพดหน้าร้าน' }).expect(200)).body.label).toBe('ไอแพดหน้าร้าน');
      const row = (await api('get', '/customer-display/devices', A).expect(200)).body.devices.find((x: any) => x.id === state2.deviceId);
      expect(row).toMatchObject({ label: 'ไอแพดหน้าร้าน', terminalId: TERMINAL });
      expect(row.lastSeenAt).toBeTruthy();
    });

    it('LAN only: every customer display path is 404 through the tunnel', async () => {
      const h = { 'cf-ray': '8f00aa-SIN' };
      await http.post('/api/customer-display/pair/start').set(h).expect(404);
      await http.get(`/api/customer-display/me?t=${state2.token}`).set(h).expect(404);
      await http.get(`/api/customer-display/stream?t=${state2.token}`).set(h).expect(404);
      await http.get('/api/customer-display/pair/status?code=123456&s=x').set(h).expect(404);
      await (http as any).post('/api/customer-display/publish').set(h).set('Authorization', 'Bearer ' + C).send({ terminalId: TERMINAL, snapshot: snapshot(9) }).expect(404);
    });

    it('unpair from the till: the display is told, its stream ends, its token stops working', async () => {
      const s = await openStream(state2.token!);
      try {
        await s.waitFor((e) => e.type === 'snapshot' || e.type === 'closed');
        await api('delete', `/customer-display/terminal/devices/${state2.deviceId}?terminalId=other-till`, C).expect(404);
        await api('delete', `/customer-display/terminal/devices/${state2.deviceId}?terminalId=${TERMINAL}`, C).expect(200);
        await s.waitFor((e) => e.type === 'revoked');
      } finally {
        s.close();
      }
      await http.get(`/api/customer-display/me?t=${state2.token}`).expect(401);
      await http.get(`/api/customer-display/stream?t=${state2.token}`).expect(401);
      expect((await api('get', `/customer-display/terminal?terminalId=${TERMINAL}`, C).expect(200)).body.devices).toEqual([]);
      await api('delete', `/customer-display/devices/${state2.deviceId}`, A).expect(404);
    });
  });

  /** docs/member-purchase-report.md: customers tab "members only" + one member's purchases. */
  describe('reports: member purchases', () => {
    it('one member: summary net of returns, monthly totals, bills, products; members-only list', async () => {
      const db = new PrismaClient();
      try {
        const now = Date.now();
        const day = 86400000;
        const admin = await db.user.findFirstOrThrow({ where: { username: 'admin' } });
        const mk = (sku: string, price: number) => db.product.create({ data: { name: `E2E ${sku}`, sku, basePrice: price, costPrice: 10 } });
        const pA = await mk('MBR-A', 100);
        const pB = await mk('MBR-B', 50);
        const m = await db.customer.create({ data: { name: 'E2E สมาชิกยอดซื้อ', phone: '0861207731', points: 7, profile: { code: 'MB-77' } } });
        const other = await db.customer.create({ data: { name: 'E2E สมาชิกอื่น', phone: '0861207732' } });
        let n = 0;
        const bill = (customerId: string | undefined, at: number, lines: { p: any; qty: number; price: number }[], discount = 0, status: any = 'COMPLETED', method: any = 'CASH') => {
          const subtotal = lines.reduce((s, l) => s + l.qty * l.price, 0);
          return db.order.create({
            data: {
              orderNumber: `MBR-${++n}`, userId: admin.id, customerId, status, subtotal, discountAmount: discount, totalAmount: subtotal - discount, createdAt: new Date(at),
              items: { create: lines.map((l) => ({ productId: l.p.id, quantity: l.qty, unitPrice: l.price, total: l.qty * l.price })) },
              payments: { create: [{ method, amount: subtotal - discount }] },
            },
            include: { items: true },
          });
        };
        // 1 h ago: 2 x A + 1 x B with a 10% bill discount (250 -> 225), then one A returned (90 = its share)
        const b1 = await bill(m.id, now - 3600000, [{ p: pA, qty: 2, price: 100 }, { p: pB, qty: 1, price: 50 }], 25);
        await db.orderReturn.create({ data: {
          returnNumber: 'MBR-R1', orderId: b1.id, refundMethod: 'CASH', refundAmount: 90, reason: 'e2e', createdAt: new Date(now - 1800000),
          items: { create: [{ orderItemId: b1.items[0].id, productId: pA.id, quantity: 1, baseQuantity: 1, refundAmount: 90, unitCost: 10 }] },
        } });
        await db.order.update({ where: { id: b1.id }, data: { returnedAmount: 90 } });
        // 40 days ago on credit, still owed; a voided bill and another member's bill never count
        const b2 = await bill(m.id, now - 40 * day, [{ p: pA, qty: 1, price: 100 }], 0, 'COMPLETED', 'CREDIT_DEBT');
        await db.customerDebt.create({ data: { customerId: m.id, orderId: b2.id, totalDebt: 100, paidAmount: 0, remainingAmount: 100, status: 'PENDING' } });
        await bill(m.id, now - 7200000, [{ p: pA, qty: 5, price: 100 }], 0, 'VOIDED');
        await bill(other.id, now - 7200000, [{ p: pB, qty: 3, price: 50 }]);
        await bill(undefined, now - 7200000, [{ p: pB, qty: 1, price: 50 }]); // walk-in ("ลูกค้าทั่วไป")

        const get = async (q: string) => (await api('get', `/reports/member-purchases?customerId=${m.id}&${q}`, A).expect(200)).body;
        const r30 = await get('range=30days');
        expect(r30.customer).toMatchObject({ id: m.id, code: 'MB-77', name: 'E2E สมาชิกยอดซื้อ', phone: '0861207731', points: 7, outstandingDebt: 100 });
        expect(r30.summary).toMatchObject({ orderCount: 1, grossAmount: 225, returnedAmount: 90, totalSpent: 135, averageTicket: 135 });
        expect(r30.monthly).toHaveLength(1);
        expect(r30.monthly[0]).toMatchObject({ orderCount: 1, totalSpent: 135 });
        expect(r30.bills.total).toBe(1);
        expect(r30.bills.items[0]).toMatchObject({ orderNumber: b1.orderNumber, lineCount: 2, totalAmount: 225, returnedAmount: 90, netAmount: 135, paymentMethods: ['CASH'] });
        expect(r30.products.items.map((p: any) => [p.sku, p.quantity, p.amount, p.billCount])).toEqual([['MBR-A', 1, 90, 1], ['MBR-B', 1, 45, 1]]);

        const all = await get('range=all');
        expect(all.summary).toMatchObject({ orderCount: 2, grossAmount: 325, returnedAmount: 90, totalSpent: 235, averageTicket: 118 });
        expect(all.bills.items.map((b: any) => b.orderNumber)).toEqual([b1.orderNumber, b2.orderNumber]);
        expect(all.bills.items[1].paymentMethods).toEqual(['CREDIT_DEBT']);
        expect(all.monthly.reduce((s: number, x: any) => s + x.totalSpent, 0)).toBeCloseTo(235, 2);
        expect(all.monthly.reduce((s: number, x: any) => s + x.orderCount, 0)).toBe(2);
        expect(all.products.items[0]).toMatchObject({ sku: 'MBR-A', quantity: 2, amount: 190, billCount: 2 });
        expect(all.products.items.reduce((s: number, p: any) => s + p.amount, 0)).toBeCloseTo(all.summary.totalSpent, 2);
        // custom period = the day of the credit bill only
        const day2 = new Date(now - 40 * day + 7 * 3600000).toISOString().slice(0, 10);
        expect((await get(`range=custom&start=${day2}&end=${day2}`)).summary).toMatchObject({ orderCount: 1, totalSpent: 100 });

        // same figure as the member's row of the customers tab; members only drops the walk-in row
        const tab = async (q: string) => (await api('get', `/reports/tabs?range=all&tab=customers&${q}`, A).expect(200)).body.customers;
        const row = (await tab('q=0861207731&list=members')).allCustomers;
        expect(row).toHaveLength(1);
        expect(row[0]).toMatchObject({ id: m.id, orderCount: 2, totalSpent: 235 });
        const everyone = await tab('limit=500');
        const members = await tab('limit=500&list=members');
        expect(everyone.allCustomers.some((c: any) => c.id === 'GENERAL')).toBe(true);
        expect(members.list).toBe('members');
        expect(members.allCustomers.some((c: any) => c.id === 'GENERAL')).toBe(false);
        expect(members.total).toBe(everyone.total - 1);
        await api('get', '/reports/tabs?tab=customers&list=nope', A).expect(400);

        await api('get', '/reports/member-purchases?range=all', A).expect(400);
        await api('get', '/reports/member-purchases?customerId=GENERAL', A).expect(400);
        await api('get', `/reports/member-purchases?customerId=${m.id}&range=nope`, A).expect(400);
        await api('get', `/reports/member-purchases?customerId=${m.id}&range=custom&start=2026-13-40`, A).expect(400);
        await api('get', `/reports/member-purchases?customerId=${randomUUID()}`, A).expect(404);
        await api('get', `/reports/member-purchases?customerId=${m.id}`).expect(401);
      } finally {
        await db.$disconnect();
      }
    });
  });

  // docs/bundle-stock.md: a bundle has no stock of its own, every stock movement of a bundle acts on its parts
  describe('bundle stock: receive, adjust, supplier return, claim, import, leftovers (owner bug 2026-12-25)', () => {
    const b: Record<string, any> = {};
    const mk = async (name: string, extra: any = {}) => (await api('post', '/products', A, { name: `${name} ${b.tag}`, unit: 'ชิ้น', basePrice: 50, priceLevel1: 50, ...extra }).expect(201)).body;
    const stock = async (id: string) => Number((await api('get', `/products/${id}`, A).expect(200)).body.stock);
    const own = async (id: string) => {
      const db = new PrismaClient();
      try { return Number((await db.stockBatch.aggregate({ where: { productId: id }, _sum: { quantityRemaining: true } }))._sum.quantityRemaining || 0); } finally { await db.$disconnect(); }
    };
    const moves = async (id: string) => (await api('get', `/inventory/movements?productId=${id}`, A).expect(200)).body;

    beforeAll(async () => {
      b.tag = randomUUID().slice(0, 6);
      b.a = await mk('ชิ้นส่วน A', { costPrice: 30 });
      b.b = await mk('ชิ้นส่วน B', { costPrice: 10 });
      // C starts as a normal product with a made-up stock of 999, later it becomes the set A + 2 B
      b.c = await mk('ชุด C', { stockQuantity: 999, basePrice: 120, priceLevel1: 120 });
      await api('patch', `/products/${b.c.id}`, A, { isBundle: true, bundleItems: [{ childProductId: b.a.id, quantity: 1 }, { childProductId: b.b.id, quantity: 2 }] }).expect(200);
      b.sup = (await api('post', '/suppliers', A, { name: `ผู้ส่งชุด ${b.tag}`, creditTerms: 30 }).expect(201)).body;
    });

    it('PO of 24 sets: the parts go up (24 A, 48 B) with the set cost split, the set itself gets nothing', async () => {
      expect(await stock(b.c.id)).toBe(0);
      const po = (await api('post', '/purchase-orders', A, { supplierId: b.sup.id, status: 'ISSUED', items: [{ productId: b.c.id, quantity: 24, unitCost: 60 }] }).expect(201)).body;
      b.po = po;
      await api('post', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 24, unitCost: 60 }] }).expect(201);
      expect(await stock(b.a.id)).toBe(24);
      expect(await stock(b.b.id)).toBe(48);
      expect(await stock(b.c.id)).toBe(24);
      expect(await own(b.c.id)).toBe(999);
      // 60 per set split by the parts' own cost (30 : 2 x 10) = 36 + 2 x 12
      const batches = (await api('get', `/purchase-orders/${po.id}`, A)).body.stockBatches;
      expect(batches.map((x: any) => [x.productId, Number(x.quantityReceived), Number(x.unitCost)]).sort()).toEqual([[b.a.id, 24, 36], [b.b.id, 48, 12]].sort());
      expect((await moves(b.a.id))[0]).toMatchObject({ type: 'IN_PO', quantityChange: 24, previousStock: 0, currentStock: 24, referenceNo: po.poNumber });
      expect((await moves(b.b.id))[0]).toMatchObject({ type: 'IN_PO', quantityChange: 48, currentStock: 48 });
      expect((await moves(b.a.id))[0].reason).toContain(b.c.name);
      expect((await moves(b.c.id)).filter((m: any) => m.type === 'IN_PO')).toHaveLength(0);
    });

    it('adjust: + / - in sets act on the parts, a counted value is refused', async () => {
      const add = (await api('post', '/inventory/adjust', A, { productId: b.c.id, type: 'ADD', amount: 2, reason: 'พบเกิน' }).expect(201)).body;
      expect(add).toMatchObject({ previousStock: 24, newStock: 26, delta: 2 });
      expect([await stock(b.a.id), await stock(b.b.id)]).toEqual([26, 52]);
      await api('post', '/inventory/adjust', A, { productId: b.c.id, type: 'SUB', amount: 2, reason: 'ชำรุด' }).expect(201);
      expect([await stock(b.a.id), await stock(b.b.id)]).toEqual([24, 48]);
      const r = await api('post', '/inventory/adjust', A, { productId: b.c.id, type: 'SET', amount: 5, reason: 'นับ' }).expect(400);
      expect(r.body.message).toContain('จัดชุด');
      // more sets than the parts allow: refused, no part changed
      await api('post', '/inventory/adjust', A, { productId: b.c.id, type: 'SUB', amount: 25, reason: 'ชำรุด' }).expect(400);
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([24, 48, 999]);
    });

    it('supplier return of sets takes the parts out, cancelling puts them back', async () => {
      const note = (await api('post', '/supplier-returns', A, { supplierId: b.sup.id, items: [{ productId: b.c.id, itemType: 'OVERSTOCK', quantity: 4, unitCost: 60 }], deductStock: true }).expect(201)).body;
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([20, 40, 999]);
      await api('patch', `/supplier-returns/${note.id}`, A, { status: 'CANCELLED' }).expect(200);
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([24, 48, 999]);
    });

    it('claim: a set handed out as replacement leaves the parts, rejecting brings them back', async () => {
      const claim = (await api('post', '/claims', A, { clientClaimId: randomUUID(), productId: b.c.id, quantity: 1, claimType: 'EXCHANGE', resolutionType: 'REPLACE_ITEM', replacementProductId: b.c.id, problemDescription: 'เปลี่ยนชุด' }).expect(201)).body;
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([23, 46, 999]);
      expect((await moves(b.b.id))[0]).toMatchObject({ type: 'OUT_CLAIM', quantityChange: -2, previousStock: 48, currentStock: 46 });
      await api('patch', `/claims/${claim.id}`, A, { status: 'REJECTED' }).expect(200);
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([24, 48, 999]);
      expect((await moves(b.b.id))[0]).toMatchObject({ type: 'IN_CLAIM_REVERSAL', quantityChange: 2, previousStock: 46, currentStock: 48 });
    });

    it('sale and void of a set still move the parts', async () => {
      const shift = (await api('post', '/shifts/open', A, { startingCash: 500, terminalId: `e2e-bundle-${b.tag}` })).body.shift;
      const o = (await api('post', '/orders/checkout', A, { clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId: b.c.id, quantity: 3, unitPrice: 120 }], payments: [{ method: 'CASH', amount: 360 }] }).expect(201)).body;
      expect([await stock(b.a.id), await stock(b.b.id)]).toEqual([21, 42]);
      await api('post', `/orders/${o.id}/void`, A, { reason: 'ทดสอบชุด' }).expect(201);
      expect([await stock(b.a.id), await stock(b.b.id), await own(b.c.id)]).toEqual([24, 48, 999]);
    });

    it('product file import: the stock column of a set is not written to the set', async () => {
      await api('post', '/products/bulk-upsert', A, { products: [{ sku: b.c.sku, name: b.c.name, basePrice: 120, stock: 7 }] }).expect(201);
      expect(await own(b.c.id)).toBe(999);
    });

    it('leftovers: stock wrongly kept on the set is listed, moved to the parts by choice, the rest cleared', async () => {
      const db = new PrismaClient();
      try {
        // what the old version did when it received the PO: 24 on the set itself (999 -> 1023)
        await db.stockBatch.create({ data: { productId: b.c.id, quantityReceived: 24, quantityRemaining: 24, unitCost: 60, supplierId: b.sup.id, purchaseOrderId: b.po.id, note: 'รับเข้าจาก PO เดิม' } });
      } finally { await db.$disconnect(); }
      const before = [await stock(b.a.id), await stock(b.b.id)];
      await api('get', '/inventory/bundle-leftovers', C).expect(403);
      const row = (await api('get', '/inventory/bundle-leftovers', A).expect(200)).body.find((r: any) => r.productId === b.c.id);
      expect(row).toMatchObject({ ownStock: 1023, fromPo: 24, suggestedMove: 24 });
      expect(row.parts.map((p: any) => [p.productId, p.perSet]).sort()).toEqual([[b.a.id, 1], [b.b.id, 2]].sort());
      const url = `/inventory/bundle-leftovers/${b.c.id}/resolve`;
      await api('post', url, C, { moveSets: 24, expectedStock: 1023 }).expect(403);
      await api('post', url, A, { moveSets: 24, expectedStock: 999 }).expect(409);
      await api('post', url, A, { moveSets: 1024, expectedStock: 1023 }).expect(400);
      await api('post', url, A, { moveSets: -1, expectedStock: 1023 }).expect(400);
      expect(await own(b.c.id)).toBe(1023);
      await api('post', url, A, { moveSets: 24, expectedStock: 1023 }).expect(201);
      expect([await stock(b.a.id), await stock(b.b.id)]).toEqual([before[0] + 24, before[1] + 48]);
      expect(await own(b.c.id)).toBe(0);
      expect((await moves(b.c.id))[0]).toMatchObject({ type: 'ADJUST_SUB', quantityChange: -1023, previousStock: 1023, currentStock: 0 });
      expect((await moves(b.a.id))[0]).toMatchObject({ type: 'ADJUST_ADD', quantityChange: 24, currentStock: before[0] + 24 });
      // done once: gone from the list, a second click cannot add the goods again
      expect((await api('get', '/inventory/bundle-leftovers', A)).body.some((r: any) => r.productId === b.c.id)).toBe(false);
      await api('post', url, A, { moveSets: 24, expectedStock: 1023 }).expect(409);
      expect(await stock(b.a.id)).toBe(before[0] + 24);
    });
  });

});
