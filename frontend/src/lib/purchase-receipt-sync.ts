import { create } from 'zustand';
import { apiFetch, getAuthToken } from './api';
import { ApiError, isRetryableError, type UntypedJson } from './api-error';
import { newOperationId } from './order-sync-service';
import { toast } from 'sonner';
import type { ApiPurchaseOrder, PurchaseReceiveRequest } from './types';

// Receiving goods is NOT queued offline: it is sent to the server and any failure is shown.
// Only the idempotency key of a request whose result is unknown (network dropped) is kept, so the
// user's retry (same goods) reuses it and the server can never receive the same delivery twice.
// A receipt the server REJECTED (400: over the PO, wrong cost ...) changed nothing in the database: it is not
// kept. It used to stay in the status bar for good ("ใบรับสินค้ารอฐานข้อมูล ... ต้องเปิดใบสั่งซื้อ"), with no way
// to clear it (docs/po-over-receive.md); such rows left by older versions are removed when the page loads.
type Receipt = { poId: string; ownerId: string; body: PurchaseReceiveRequest; failed?: boolean; error?: string };
const prefix = 'purim-pending-po-receipt:';
export const useReceiptSyncStatus = create<{ rows: Receipt[] }>(() => ({ rows: [] }));
function owner() { return JSON.parse(localStorage.getItem('auth-storage') || '{}').state?.user?.id; }
function read(): Receipt[] {
  const rows: Receipt[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) rows.push(JSON.parse(localStorage.getItem(key)!));
  }
  return rows;
}
function refresh() { useReceiptSyncStatus.setState({ rows: read() }); }
/** Remove rows the server rejected (kept by older versions; nothing was saved for them). Returns how many. */
export function dropRejectedReceipts(): number {
  let dropped = 0;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  for (const key of keys) {
    let row: Receipt | null = null;
    try { row = JSON.parse(localStorage.getItem(key) || 'null'); } catch { row = null; }
    // unreadable or rejected: nothing to re-send with the same key
    if (!row || row.failed || !row.body) { localStorage.removeItem(key); dropped++; }
  }
  return dropped;
}
/** Show receipts with an unknown result in the status bar (no network call). */
export function refreshReceiptSyncStatus() { try { dropRejectedReceipts(); refresh(); } catch { /* storage unavailable */ } }
let sequence: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => navigator.locks ? await navigator.locks.request('purim-po-receipts', work) : await work();
  const next = sequence.then(run, run); sequence = next.catch(() => undefined); return next;
}
async function send(row: Receipt) {
  const key = prefix + row.poId;
  let result: ApiPurchaseOrder | null;
  try {
    result = await apiFetch<ApiPurchaseOrder | null>('/purchase-orders/' + row.poId + '/receive', { method: 'POST', body: JSON.stringify(row.body) });
    if (!result?.id || !result?.poNumber) throw new ApiError('ยังไม่ได้รับการยืนยันใบรับสินค้า', 502);
  } catch (error) {
    const retryable = isRetryableError(error);
    if (retryable) {
      // result unknown: keep the key so the retry cannot receive the same goods twice
      localStorage.setItem(key, JSON.stringify({ ...row, error: error instanceof Error ? error.message : 'รับสินค้าไม่สำเร็จ' }));
      refresh();
      return null;
    }
    // rejected by the server: nothing was saved, the screen shows the reason; nothing stays behind
    localStorage.removeItem(key);
    refresh();
    throw error;
  }
  // The DB has committed. A local cleanup failure must not turn this into a failed receipt.
  try { localStorage.removeItem(key); refresh(); } catch { toast.warning('ฐานข้อมูลรับสินค้าแล้ว แต่ล้างรายการรอส่งในเครื่องไม่ได้ ระบบจะตรวจซ้ำด้วยรหัสเดิม'); }
  window.dispatchEvent(new Event('pos-data-synced'));
  return result;
}
/** Resolves with the received PO from the server (typed loosely: callers map it into their own PO view types). */
export function submitPurchaseReceipt(poId: string, body: PurchaseReceiveRequest): Promise<UntypedJson> {
  return exclusive(async () => {
    const ownerId = owner();
    if (!ownerId || !getAuthToken()) throw new ApiError('กรุณาเข้าสู่ระบบก่อนรับสินค้า', 401);
    const key = prefix + poId;
    const saved = localStorage.getItem(key);
    let row: Receipt = saved ? JSON.parse(saved) : { poId, ownerId, body: { ...body, clientReceiptId: newOperationId() } };
    if (row.ownerId !== ownerId) throw new ApiError('มีใบรับสินค้าค้างของผู้ใช้อื่น กรุณาเข้าสู่ระบบด้วยบัญชีเจ้าของรายการ', 403);
    if (row.failed) row = { poId, ownerId, body: { ...body, clientReceiptId: newOperationId() } }; // left by an older version
    localStorage.setItem(key, JSON.stringify(row));
    refresh();
    const result = await send(row);
    if (!result) {
      throw new ApiError('ยังบันทึกรับสินค้าในฐานข้อมูลไม่ได้ (ติดต่อเซิร์ฟเวอร์ไม่ได้) กรุณากดรับสินค้าอีกครั้งเมื่อเชื่อมต่อได้ ระบบใช้รหัสเดิมจึงไม่รับซ้ำ', 0);
    }
    return result;
  });
}
/** Re-send receipts whose result is unknown (user-initiated from the status bar). */
export function syncPurchaseReceipts() {
  return exclusive(async () => {
    refresh();
    for (const row of read()) {
      if (row.failed || row.ownerId !== owner() || !getAuthToken()) continue;
      try {
        if (await send(row)) toast.success('ฐานข้อมูลยืนยันรับสินค้าที่ค้างส่งแล้ว');
      } catch { /* Persistent banner retains the validation error for manual correction. */ }
    }
  });
}
