/**
 * Customer display (iPad facing the customer) — wire format between the cashier POS, the server relay and the
 * display page (docs/customer-display-ipad.md). Used by the backend (validates every publish) and by the display
 * page (validates every message it receives), so both sides accept exactly the same shape.
 *
 * The cashier sends a FULL snapshot on every change (never deltas): a display that reconnects needs one message.
 * Amounts are computed by the cashier's cart getters (shared/src/pricing.ts) and only drawn by the display.
 */

export const DISPLAY_PROTOCOL_VERSION = 1;

/** closed = the till has no open shift; idle = no customer; cart = scanning; payment = paying; thanks = sale saved */
export const DISPLAY_MODES = ['closed', 'idle', 'cart', 'payment', 'thanks'] as const;
export type DisplayMode = (typeof DISPLAY_MODES)[number];

/** Most lines a snapshot carries (newest first; the display shows the count of all lines separately). */
export const DISPLAY_MAX_LINES = 200;
/** Largest JSON body the server accepts for one snapshot. */
export const DISPLAY_MAX_SNAPSHOT_BYTES = 96 * 1024;
/** The cashier republishes at least this often so the server knows the till is alive. */
export const DISPLAY_HEARTBEAT_MS = 60_000;
/** No publish for this long: the server tells the display the till is closed. */
export const DISPLAY_STALE_MS = 3 * 60_000;
/** Empty cart for this long: idle screen. */
export const DISPLAY_IDLE_AFTER_MS = 30_000;
/**
 * Thank-you / change screen after a sale (owner 2026-12-20: keep the change up 10 s; the next sale's first scan ends it
 * at once; afterwards the idle screen, never the bill that was just paid).
 */
export const DISPLAY_THANKS_MS = 10_000;
/** The server pings every open display stream this often. */
export const DISPLAY_PING_MS = 5_000;
/** No message (snapshot / ping) for this long: the display treats the stream as dropped (two pings missed + margin). */
export const DISPLAY_WATCHDOG_MS = 12_000;

export interface DisplayLine {
  key: string;
  name: string;
  qty: number;
  unitName: string;
  unitPrice: number;
  lineTotal: number;
  /** e.g. "ลด ฿5.00/หน่วย" */
  discountNote: string | null;
  /** relative /api/product-images/... URL only */
  thumbUrl: string | null;
}

export type DisplayMember = null | { maskedName: string; points: number | null };

export type DisplayPayment =
  | null
  | { method: 'CASH'; total: number; received: number; change: number }
  | ({ method: 'QR'; amount: number } & TransferTarget)
  | ({ method: 'SPLIT'; total: number; cash: number; qrAmount: number } & TransferTarget);

/**
 * Where the customer transfers to. bankName / accountNumber are filled only when the account has no QR at all (no
 * PromptPay ID, no QR picture): the customer screen then shows the bank and account number as text instead.
 */
export interface TransferTarget {
  qrPayload: string | null;
  qrImageUrl: string | null;
  accountName: string;
  bankName: string | null;
  accountNumber: string | null;
}

export interface DisplaySnapshot {
  v: 1;
  /** random id of one POS page load; with seq it orders snapshots */
  session: string;
  seq: number;
  mode: DisplayMode;
  storeName: string;
  lines: DisplayLine[];
  /** number of lines in the cart (lines[] may be capped) */
  lineCount: number;
  itemCount: number;
  discount: number;
  total: number;
  member: DisplayMember;
  payment: DisplayPayment;
  /** thank-you screen only: points this sale earned for the member (null = no member / none / sale not on the server) */
  pointsEarned: number | null;
  /** idle screen only: the shop's LINE OA "add friend" link (ตั้งค่า > ข้อมูลร้าน), drawn as a QR */
  lineFriendUrl: string | null;
  /** cart screen only: the product scanned last, shown large (owner 2026-12-20) */
  featured: DisplayFeatured;
  /** a LINE QR the cashier put on the customer screen (any mode but closed / payment), drawn full screen */
  lineQr: DisplayLineQr;
}

/**
 * LINE QR the cashier shows on the customer screen (owner 2026-12-23):
 * - friend: the shop's LINE OA "add friend" link (same link as the idle screen);
 * - link: the "ผูก LINE" QR of one member (docs/line-link-qr.md). One scan signs in with LINE (LIFF), links the
 *   account to the member and, with the LIFF app's "Add friend option" on, asks to add the shop's OA in the same go.
 *   state 'linked' = the till saw the new account: the screen says thank you instead of the QR.
 * - signup: the "สมัครสมาชิก" QR for a walk-in with no member record: the customer types name + phone on the phone;
 *   state 'done' = a member was made, 'pending' = the phone is on a member already, staff check it.
 */
export type DisplayLineQr =
  | null
  | { kind: 'friend'; url: string }
  | { kind: 'link'; url: string; maskedName: string; state: 'waiting' | 'linked' }
  | { kind: 'signup'; url: string; state: 'waiting' | 'done' | 'pending' };

/**
 * Is this a "ผูก LINE" link from POST /online-shop/customers/:id/line-qr? The LIFF link
 * (https://liff.line.me/<LIFF ID>/join?t=…), the shop's public https link (…/shop/join?t=…), or the path on this
 * server (/shop/join?t=…, test profile only; the display opens it on its own origin). Nothing else is drawn.
 */
export function isLineLinkUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 900) return false;
  const token = '\\?t=[A-Za-z0-9_.%-]{20,700}$';
  return (
    new RegExp('^https://liff\\.line\\.me/[A-Za-z0-9-]{4,80}/join' + token).test(v) ||
    new RegExp('^https://[A-Za-z0-9.-]+(?::[0-9]{2,5})?/shop/join' + token).test(v) ||
    new RegExp('^/shop/join' + token).test(v)
  );
}

/** Is this a "สมัครสมาชิก" link from POST /online-shop/line-signup-qr? Same three forms as isLineLinkUrl, path /signup. */
export function isLineSignupUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 900) return false;
  const token = '\\?t=[A-Za-z0-9_.%-]{20,700}$';
  return (
    new RegExp('^https://liff\\.line\\.me/[A-Za-z0-9-]{4,80}/signup' + token).test(v) ||
    new RegExp('^https://[A-Za-z0-9.-]+(?::[0-9]{2,5})?/shop/signup' + token).test(v) ||
    new RegExp('^/shop/signup' + token).test(v)
  );
}

/** The product scanned last: its name and its cover photo at full size (same-origin /api/ URL), null = no photo. */
export type DisplayFeatured = null | { name: string; imageUrl: string | null };

// ─── LINE OA "add friend" link (settings + idle screen) ───

/** Longest LINE add-friend link accepted. */
export const LINE_FRIEND_URL_MAX = 200;

/**
 * Is this a LINE Official Account "add friend" link? Only https links on LINE's own hosts:
 * https://lin.ee/xxxx, https://line.me/R/ti/p/@id (or /ti/p/...), https://page.line.me/xxxx.
 * Anything else (another site, http, spaces, quotes) is refused, so the customer screen never shows a QR to
 * a foreign address.
 */
export function isLineFriendUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > LINE_FRIEND_URL_MAX || /[\s"'<>\\]/.test(v)) return false;
  // no URL class here: shared code builds without DOM / Node types (shared/tsconfig.json)
  const m = /^https:\/\/([A-Za-z0-9.-]+)(\/[^?#]*)?(?:[?#].*)?$/.exec(v);
  if (!m) return false; // also refuses user@host and :port (not in the host pattern)
  const host = m[1].toLowerCase();
  const path = m[2] ?? '';
  if (host === 'lin.ee') return /^\/[A-Za-z0-9_-]{4,}\/?$/.test(path);
  if (host === 'line.me' || host === 'www.line.me') return /^\/(R\/)?ti\/p\/[%@~A-Za-z0-9._-]{2,}\/?$/.test(path);
  if (host === 'page.line.me') return /^\/[%@~A-Za-z0-9._-]{2,}\/?$/.test(path);
  return false;
}

/** Settings input -> stored value: '' / null clears it, a valid link is kept trimmed, anything else is an error. */
export function normalizeLineFriendUrl(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const t = raw.trim();
  if (!t) return { ok: true, value: null };
  return isLineFriendUrl(t) ? { ok: true, value: t } : { ok: false };
}

// ─── validation (untrusted input on the server AND on the display) ───

const MONEY_MAX = 1e10;

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function num(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

/** Only same-origin API pictures may be drawn on the customer screen (never an outside address). */
export function isDisplayImageUrl(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 300 && /^\/api\/[A-Za-z0-9/_.?=&%-]+$/.test(v) && !v.includes('..');
}

/** EMVCo QR payload characters (PromptPay payloads are digits and upper-case letters). */
function qrPayload(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string' || v.length < 20 || v.length > 512 || !/^[0-9A-Za-z .\-]+$/.test(v)) return undefined;
  return v;
}

function imageOrNull(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  return isDisplayImageUrl(v) ? v : undefined;
}

function parseLine(raw: unknown): DisplayLine | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const key = text(r.key, 120);
  const name = text(r.name, 200);
  const qty = num(r.qty, -1e6, 1e6);
  const unitPrice = num(r.unitPrice, -MONEY_MAX, MONEY_MAX);
  const lineTotal = num(r.lineTotal, -MONEY_MAX, MONEY_MAX);
  if (!key || name === null || qty === null || unitPrice === null || lineTotal === null) return null;
  const thumb = imageOrNull(r.thumbUrl);
  return {
    key,
    name: name || 'สินค้า',
    qty,
    unitName: text(r.unitName, 40) ?? '',
    unitPrice,
    lineTotal,
    discountNote: r.discountNote == null ? null : (text(r.discountNote, 80) || null),
    thumbUrl: thumb === undefined ? null : thumb,
  };
}

function parseMember(raw: unknown): DisplayMember | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const maskedName = text(r.maskedName, 80);
  if (!maskedName) return undefined;
  const points = r.points === null || r.points === undefined ? null : num(r.points, -1e9, 1e9);
  return { maskedName, points: points ?? null };
}

function parsePayment(raw: unknown): DisplayPayment | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const money = (k: string) => num(r[k], 0, MONEY_MAX);
  if (r.method === 'CASH') {
    const total = money('total'), received = money('received'), change = money('change');
    if (total === null || received === null || change === null) return undefined;
    return { method: 'CASH', total, received, change };
  }
  if (r.method === 'QR' || r.method === 'SPLIT') {
    const payload = qrPayload(r.qrPayload);
    const image = imageOrNull(r.qrImageUrl);
    if (payload === undefined || image === undefined) return undefined;
    const accountName = text(r.accountName, 120) ?? '';
    // added later (optional): text bank details, only for an account without any QR
    const noQr = payload === null && image === null;
    const accountNumber = noQr && typeof r.accountNumber === 'string' && /^[0-9][0-9 -]{2,28}[0-9]$/.test(r.accountNumber.trim()) ? r.accountNumber.trim() : null;
    const bankName = accountNumber ? (text(r.bankName, 80) || null) : null;
    const target = { qrPayload: payload, qrImageUrl: image, accountName, bankName, accountNumber };
    if (r.method === 'QR') {
      const amount = money('amount');
      if (amount === null) return undefined;
      return { method: 'QR', amount, ...target };
    }
    const total = money('total'), cash = money('cash'), qrAmount = money('qrAmount');
    if (total === null || cash === null || qrAmount === null) return undefined;
    return { method: 'SPLIT', total, cash, qrAmount, ...target };
  }
  return undefined;
}

/**
 * Untrusted value -> a clean snapshot, or null when it is not a valid v1 snapshot. Strings are trimmed and capped,
 * control characters removed, pictures limited to same-origin /api/ URLs, malformed lines dropped.
 */
export function parseDisplaySnapshot(raw: unknown): DisplaySnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== DISPLAY_PROTOCOL_VERSION) return null;
  if (!DISPLAY_MODES.includes(r.mode as DisplayMode)) return null;
  const session = text(r.session, 64);
  const seq = num(r.seq, 0, Number.MAX_SAFE_INTEGER);
  if (!session || seq === null || !Number.isInteger(seq)) return null;
  if (!Array.isArray(r.lines) || r.lines.length > DISPLAY_MAX_LINES) return null;
  const member = parseMember(r.member);
  const payment = parsePayment(r.payment);
  if (member === undefined || payment === undefined) return null;
  const total = num(r.total, -MONEY_MAX, MONEY_MAX);
  const discount = num(r.discount, -MONEY_MAX, MONEY_MAX);
  const itemCount = num(r.itemCount, -1e9, 1e9);
  if (total === null || discount === null || itemCount === null) return null;
  const lines = r.lines.map(parseLine).filter((l): l is DisplayLine => l !== null);
  const lineCount = num(r.lineCount, 0, 1e6);
  // added after the first release: missing = none (an older POS page still publishes)
  const earned = r.pointsEarned === undefined || r.pointsEarned === null ? null : num(r.pointsEarned, 0, 1e9);
  const lineFriendUrl = isLineFriendUrl(r.lineFriendUrl) ? r.lineFriendUrl : null;
  const featured = parseFeatured(r.featured);
  const lineQr = parseLineQr(r.lineQr);
  return {
    v: 1,
    session,
    seq,
    mode: r.mode as DisplayMode,
    storeName: text(r.storeName, 120) ?? '',
    lines,
    lineCount: lineCount === null ? lines.length : Math.max(Math.floor(lineCount), lines.length),
    itemCount,
    discount,
    total,
    member,
    payment,
    pointsEarned: earned !== null && earned > 0 && member ? earned : null,
    lineFriendUrl,
    featured,
    lineQr,
  };
}

/** Optional (added 2026-12-23): a bad or missing value is "none". */
function parseLineQr(v: unknown): DisplayLineQr {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (r.kind === 'friend') return isLineFriendUrl(r.url) ? { kind: 'friend', url: r.url } : null;
  if (r.kind === 'link') {
    if (!isLineLinkUrl(r.url)) return null;
    return { kind: 'link', url: r.url, maskedName: text(r.maskedName, 80) || 'สมาชิก', state: r.state === 'linked' ? 'linked' : 'waiting' };
  }
  if (r.kind === 'signup') {
    if (!isLineSignupUrl(r.url)) return null;
    return { kind: 'signup', url: r.url, state: r.state === 'done' || r.state === 'pending' ? r.state : 'waiting' };
  }
  return null;
}

/** Optional (added 2026-12-20): a bad or missing value is just "none", never a rejected snapshot. */
function parseFeatured(v: unknown): DisplayFeatured {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const name = text(r.name, 200);
  if (!name) return null;
  return { name, imageUrl: isDisplayImageUrl(r.imageUrl) ? r.imageUrl : null };
}

/** Is `next` newer than `current`? A new POS page load (other session) always wins. */
export function isNewerSnapshot(current: Pick<DisplaySnapshot, 'session' | 'seq'> | null, next: Pick<DisplaySnapshot, 'session' | 'seq'>): boolean {
  if (!current) return true;
  if (current.session !== next.session) return true;
  return next.seq > current.seq;
}

/**
 * Name shown to the customer: never the full name or phone. Person -> first name + first letter of the next word;
 * company -> first 6 characters; a name without letters (a phone number) -> first 3 digits.
 */
export function maskMemberName(name: string, isCompany: boolean): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return '***';
  if (!/\p{L}/u.test(clean)) return `${Array.from(clean.replace(/\D/g, '')).slice(0, 3).join('')}***`;
  if (isCompany) return `${Array.from(clean).slice(0, 6).join('')}***`;
  const [first, second] = clean.split(' ');
  return second ? `${first} ${Array.from(second)[0]}***` : first;
}

// ─── pairing ───

/** 6-digit pairing code shown on the iPad. */
export const PAIRING_CODE_RE = /^\d{6}$/;
/** How long a pairing code stays valid. */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
/** Display token: 43 base64url characters (32 random bytes). */
export const DISPLAY_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Typed code -> 6 digits (spaces / dashes ignored), or null. */
export function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/[\s-]/g, '');
  return PAIRING_CODE_RE.test(digits) ? digits : null;
}
