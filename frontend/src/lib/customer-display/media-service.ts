import { apiFetch, getApiBaseUrl, getAuthToken } from '@/lib/api';
import { ApiError } from '@/lib/api-error';

export interface DisplayMediaItem {
  id: string;
  kind: 'IMAGE' | 'VIDEO' | 'image' | 'video';
  url: string;
  durationSec: number;
  isActive: boolean;
  sortOrder: number;
  originalName: string;
  sizeBytes: number;
}

export interface DisplayMediaList {
  items: DisplayMediaItem[];
  version: string | number;
}

export const isVideoKind = (kind: string) => kind.toLowerCase() === 'video';

/** `accept` of the upload button: the same types the server accepts. */
export const MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4';

/** Back-office calls for the customer-display ad playlist (docs/customer-display.md). */
export const displayMediaService = {
  list: () => apiFetch<DisplayMediaList>('/customer-display/media'),

  /** multipart upload; apiFetch forces a JSON Content-Type, so this one talks to fetch directly. */
  async upload(file: File): Promise<DisplayMediaItem> {
    const body = new FormData();
    body.append('file', file);
    let res: Response;
    try {
      res = await fetch(`${getApiBaseUrl()}/customer-display/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
        body,
      });
    } catch {
      throw new ApiError('ติดต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบการเชื่อมต่อ');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
      throw new ApiError(msg || `อัปโหลดไม่สำเร็จ (HTTP ${res.status})`, res.status, data);
    }
    return data as DisplayMediaItem;
  },

  update: (id: string, patch: { durationSec?: number; isActive?: boolean }) =>
    apiFetch<DisplayMediaItem>(`/customer-display/media/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  reorder: (ids: string[]) => apiFetch<unknown>('/customer-display/order', { method: 'PUT', body: JSON.stringify({ ids }) }),

  remove: (id: string) => apiFetch<unknown>(`/customer-display/media/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** Only the two display settings are sent (a partial PATCH leaves every other setting alone). */
  saveSettings: (s: { customerDisplayIdleSec?: number; customerDisplayAdsDuringSale?: boolean }) =>
    apiFetch<unknown>('/settings', { method: 'PATCH', body: JSON.stringify(s) }),
};

/** `ids` with the element at `from` moved one place by `delta` (-1 up, +1 down); same array when it cannot move. */
export function moveId(ids: string[], from: number, delta: -1 | 1): string[] {
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const next = ids.slice();
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}
