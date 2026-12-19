/**
 * Goods receipts: a receipt the server rejects is never kept (it used to stay in the status bar for good),
 * one whose result is unknown keeps its key for the retry (docs/po-over-receive.md).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('./api', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a), getAuthToken: () => 'token' }));
vi.mock('./order-sync-service', () => ({ newOperationId: () => 'op-0123456789abcdef' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

class MemoryStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

const KEY = 'purim-pending-po-receipt:';
const body = { items: [{ purchaseOrderItemId: 'i1', receivedQty: 12, unitCost: 5 }] };

beforeEach(() => {
  const ls = new MemoryStorage();
  ls.setItem('auth-storage', JSON.stringify({ state: { user: { id: 'u1' } } }));
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('window', { dispatchEvent: vi.fn() });
  vi.stubGlobal('navigator', {});
  apiFetch.mockReset();
});

async function load() {
  vi.resetModules();
  const m = await import('./purchase-receipt-sync');
  // the same ApiError class the reloaded module checks with instanceof
  const { ApiError } = await import('./api-error');
  return { ...m, ApiError };
}

describe('purchase receipt store', () => {
  it('a receipt the server rejects (over the PO) is not kept: no stuck status bar row', async () => {
    const m = await load();
    apiFetch.mockRejectedValueOnce(new m.ApiError('จำนวนรับเกินใบสั่งซื้อ', 400));
    await expect(m.submitPurchaseReceipt('po1', body)).rejects.toThrow('จำนวนรับเกินใบสั่งซื้อ');
    expect(localStorage.getItem(KEY + 'po1')).toBeNull();
    expect(m.useReceiptSyncStatus.getState().rows).toEqual([]);
  });

  it('a receipt whose result is unknown keeps its key; the retry sends the same key', async () => {
    const m = await load();
    apiFetch.mockRejectedValueOnce(new m.ApiError('network', 0));
    await expect(m.submitPurchaseReceipt('po1', body)).rejects.toThrow();
    const kept = JSON.parse(localStorage.getItem(KEY + 'po1')!);
    expect(kept.body.clientReceiptId).toBe('op-0123456789abcdef');
    expect(kept.failed).toBeUndefined();
    expect(m.useReceiptSyncStatus.getState().rows).toHaveLength(1);
    apiFetch.mockResolvedValueOnce({ id: 'po1', poNumber: 'PO-1' });
    await expect(m.submitPurchaseReceipt('po1', body)).resolves.toMatchObject({ id: 'po1' });
    expect(JSON.parse(apiFetch.mock.calls[1][1].body).clientReceiptId).toBe('op-0123456789abcdef');
    expect(localStorage.getItem(KEY + 'po1')).toBeNull();
  });

  it('rows rejected under an older version are removed when the page loads (stuck banner clears by itself)', async () => {
    localStorage.setItem(KEY + 'd15af356-016d-46f7-b6ac-3df23d07dad8', JSON.stringify({ poId: 'd15af356-016d-46f7-b6ac-3df23d07dad8', ownerId: 'u1', body, failed: true, error: 'รายการรับไม่อยู่ในใบสั่งซื้อหรือจำนวนรับเกินยอดคงเหลือ' }));
    localStorage.setItem(KEY + 'po2', JSON.stringify({ poId: 'po2', ownerId: 'u1', body: { ...body, clientReceiptId: 'k-0123456789abcdef' } }));
    localStorage.setItem(KEY + 'bad', '{not json');
    const m = await load();
    m.refreshReceiptSyncStatus();
    expect(localStorage.getItem(KEY + 'd15af356-016d-46f7-b6ac-3df23d07dad8')).toBeNull();
    expect(localStorage.getItem(KEY + 'bad')).toBeNull();
    // unknown result: still kept for the retry
    expect(m.useReceiptSyncStatus.getState().rows.map((r) => r.poId)).toEqual(['po2']);
  });
});
