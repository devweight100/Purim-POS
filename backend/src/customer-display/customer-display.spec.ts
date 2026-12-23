import { PairingStore } from './pairing-store';
import { DisplayRelay, type RelayEvent } from './display-relay';
import { DISPLAY_STALE_MS, PAIRING_CODE_TTL_MS, type DisplaySnapshot } from '../../../shared/src/customer-display';

const snap = (seq: number, session = 's1', mode: DisplaySnapshot['mode'] = 'cart'): DisplaySnapshot => ({
  v: 1, session, seq, mode, storeName: 'ร้าน', lines: [], lineCount: 0, itemCount: 0, discount: 0, total: seq, member: null, payment: null, pointsEarned: null, lineFriendUrl: null, featured: null, lineQr: null,
});

const result = { token: 't'.repeat(43), deviceId: 'd1', label: 'จอ', terminalName: null };

describe('PairingStore', () => {
  it('hands the token once, only with the right secret', () => {
    const p = new PairingStore();
    const { code, secret } = p.start('1.1.1.1', 0)!;
    expect(code).toMatch(/^\d{6}$/);
    expect(p.status(code, secret, 1)).toMatchObject({ status: 'waiting' });
    expect(p.status(code, 'wrong', 1)).toBeNull();
    expect(p.canApprove(code, 'cashier', 2)).toBe(true);
    p.complete(code, result);
    expect(p.status(code, 'wrong', 3)).toBeNull();
    expect(p.status(code, secret, 3)).toEqual({ status: 'paired', ...result });
    expect(p.status(code, secret, 4)).toBeNull();
  });

  it('expires codes and refuses to approve them twice', () => {
    const p = new PairingStore();
    const { code, secret } = p.start('ip', 0)!;
    expect(p.canApprove(code, 'k', PAIRING_CODE_TTL_MS + 1)).toBe(false);
    expect(p.status(code, secret, PAIRING_CODE_TTL_MS + 1)).toBeNull();
    const b = p.start('ip', 0)!;
    expect(p.canApprove(b.code, 'k', 1)).toBe(true);
    p.complete(b.code, result);
    expect(p.canApprove(b.code, 'k', 2)).toBe(false);
  });

  it('locks a caller after 10 wrong codes', () => {
    const p = new PairingStore();
    for (let i = 0; i < 10; i++) p.canApprove('000000', 'k', 1);
    expect(p.isLocked('k', 2)).toBe(true);
    expect(p.isLocked('other', 2)).toBe(false);
    expect(p.isLocked('k', 16 * 60_000)).toBe(false);
  });

  it('limits code requests per address', () => {
    const p = new PairingStore();
    for (let i = 0; i < 20; i++) expect(p.start('ip', 1000)).not.toBeNull();
    expect(p.start('ip', 1000)).toBeNull();
    expect(p.start('other', 1000)).not.toBeNull();
    expect(p.start('ip', 62_000)).not.toBeNull();
  });
});

describe('DisplayRelay', () => {
  const listen = (relay: DisplayRelay, terminal: string, deviceId = 'd1') => {
    const got: RelayEvent[] = [];
    let ended = false;
    const off = relay.subscribe(terminal, { deviceId, push: (e) => got.push(e), end: () => { ended = true; } });
    return { got, off, ended: () => ended };
  };

  it('forwards newer snapshots of a terminal only to its displays, drops older ones', () => {
    const relay = new DisplayRelay();
    const a = listen(relay, 'T1');
    const b = listen(relay, 'T2', 'd2');
    expect(relay.publish('T1', snap(2), 0)).toBe(true);
    expect(relay.publish('T1', snap(1), 10)).toBe(false);
    expect(relay.publish('T1', snap(1, 's2'), 20)).toBe(true); // POS page reloaded
    expect(a.got.map((e) => (e.type === 'snapshot' ? e.snapshot.seq : e.type))).toEqual([2, 1]);
    expect(b.got).toEqual([]);
  });

  it('current() is closed when nothing was published or the till went quiet', () => {
    const relay = new DisplayRelay();
    expect(relay.current('T1', 0)).toEqual({ type: 'closed' });
    relay.publish('T1', snap(1), 0);
    expect(relay.current('T1', 1000)).toMatchObject({ type: 'snapshot' });
    expect(relay.current('T1', DISPLAY_STALE_MS + 1)).toEqual({ type: 'closed' });
  });

  it('sweep sends closed once per quiet terminal', () => {
    const relay = new DisplayRelay();
    const a = listen(relay, 'T1');
    relay.publish('T1', snap(1), 0);
    relay.sweep(1000);
    relay.sweep(DISPLAY_STALE_MS + 1);
    relay.sweep(DISPLAY_STALE_MS + 2);
    expect(a.got.map((e) => e.type)).toEqual(['snapshot', 'closed']);
    relay.publish('T1', snap(2), DISPLAY_STALE_MS + 3);
    expect(a.got.map((e) => e.type)).toEqual(['snapshot', 'closed', 'snapshot']);
  });

  it('revoke tells the display and ends its stream; connected ids follow subscriptions', () => {
    const relay = new DisplayRelay();
    const a = listen(relay, 'T1', 'd1');
    listen(relay, 'T1', 'd2');
    expect([...relay.connectedDeviceIds()].sort()).toEqual(['d1', 'd2']);
    relay.revoke('d1');
    expect(a.got).toEqual([{ type: 'revoked' }]);
    expect(a.ended()).toBe(true);
    a.off();
    expect([...relay.connectedDeviceIds()]).toEqual(['d2']);
  });
});
