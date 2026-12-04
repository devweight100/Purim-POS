import { getCustomerDisplay } from '@/lib/electron-api';
import { DISPLAY_PROTOCOL_VERSION, type DisplaySnapshot } from './protocol';

const MODES = ['idle', 'cart', 'payment', 'thanks'];

/** Narrow check of an untrusted `message` payload: `{ type: 'purim-display', snapshot: { v: 1, mode, ... } }`. */
export function snapshotFromMessage(data: unknown): DisplaySnapshot | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { type?: unknown; snapshot?: unknown };
  if (d.type !== 'purim-display' || !d.snapshot || typeof d.snapshot !== 'object') return null;
  const s = d.snapshot as Partial<DisplaySnapshot>;
  if (s.v !== DISPLAY_PROTOCOL_VERSION || !MODES.includes(s.mode as string) || !Array.isArray(s.lines)) return null;
  const ads = s.ads as { items?: unknown } | null | undefined;
  if (!ads || typeof ads !== 'object' || !Array.isArray(ads.items)) return null;
  if (!('payment' in s) || !('member' in s)) return null; // null is allowed, missing is not
  return s as DisplaySnapshot;
}

/**
 * Listens for snapshots the native side posts to this WebView and asks the cashier for the current one (`hello`).
 * Returns the unsubscribe function.
 */
export function subscribeSnapshots(cb: (s: DisplaySnapshot) => void): () => void {
  const onMessage = (ev: MessageEvent) => {
    const s = snapshotFromMessage(ev.data);
    if (s) cb(s);
  };
  window.addEventListener('message', onMessage);
  getCustomerDisplay()?.send({ v: DISPLAY_PROTOCOL_VERSION, type: 'hello' });
  return () => window.removeEventListener('message', onMessage);
}
