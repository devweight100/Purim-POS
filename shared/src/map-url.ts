/**
 * A member's map link (owner 2027-01-02: "ในหน้าเพิ่มสมาชิกด่วน ให้มีช่องสำหรับที่อยู่ และ url location ด้วย จะเอาไว้ใส่ลิงค์
 * google map"; docs/member-address-map-link.md). Stored in customers.profile.mapUrl.
 * Any web link is kept (Google Maps share links come as maps.app.goo.gl/..., goo.gl/maps/..., google.com/maps/...):
 * pasted text around the link ("ดูแผนที่ https://...") is dropped. Empty = no link.
 */
export const MAP_URL_MAX = 500;

export type MapUrlResult = { ok: true; value: string | null } | { ok: false; error: string };

export function cleanMapUrl(raw: unknown): MapUrlResult {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'ลิงก์แผนที่ไม่ถูกต้อง' };
  const text = raw.trim();
  if (!text) return { ok: true, value: null };
  const found = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!found) return { ok: false, error: 'ลิงก์แผนที่ต้องขึ้นต้นด้วย https:// (คัดลอกจากปุ่มแชร์ใน Google Maps)' };
  const url = found[0].replace(/[),.]+$/, '');
  if (url.length > MAP_URL_MAX) return { ok: false, error: `ลิงก์แผนที่ยาวเกิน ${MAP_URL_MAX} ตัวอักษร` };
  // scheme, optional user@, host name with a dot (letters, digits, - and . ; no URL class: shared code has no DOM /
  // Node types), optional :port, then a path / query / fragment
  const m = /^https?:\/\/(?:[^/?#@\s]*@)?([^/?#:\s]+)(?::\d{1,5})?(?:[/?#]\S*)?$/i.exec(url);
  const host = m?.[1] ?? '';
  if (!host.includes('.') || !/^[a-z0-9.-]+$/i.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    return { ok: false, error: 'ลิงก์แผนที่ไม่ถูกต้อง' };
  }
  return { ok: true, value: url };
}
