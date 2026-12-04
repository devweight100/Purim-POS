/**
 * Staff remote access through Cloudflare Access (docs/staff-remote-access.md).
 *
 * The staff app may be opened from the internet on ONE separate host name (STAFF_REMOTE_HOST, e.g. pos.<domain>)
 * that sits behind a Cloudflare Access application (e-mail one-time PIN). Cloudflare puts a signed JWT on every
 * request it lets through (header `Cf-Access-Jwt-Assertion`, cookie `CF_Authorization`). Every layer (staff
 * gateway, Next proxy, backend middleware) verifies that JWT itself before the request may reach the app:
 *   - RS256 signature against the team's public keys (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`,
 *     cached, refreshed when an unknown key id shows up)
 *   - `iss` = the team domain, `aud` contains the Access application's AUD tag, `exp` / `nbf` (60 s leeway)
 *   - optionally the `email` claim is in CF_ACCESS_ALLOWED_EMAILS
 * Missing or invalid -> 403, never the app. Incomplete configuration -> every staff-host request is refused.
 *
 * Pure code (no Node / browser APIs): the signature check and the HTTP fetch of the keys are passed in by the
 * backend (node:crypto) and the Next proxy (WebCrypto).
 */
import { parseHosts, type HeaderGet } from './public-exposure';

export const CF_ACCESS_HEADER = 'cf-access-jwt-assertion';
export const CF_ACCESS_COOKIE = 'CF_Authorization';
/** Clock skew tolerated on exp / nbf. */
export const CF_ACCESS_LEEWAY_SEC = 60;

export interface AccessConfig {
  /** `https://<team>.cloudflareaccess.com` (the JWT `iss`). */
  issuer: string;
  /** Accepted Application AUD tags (one normally). */
  audiences: string[];
  /** Where the public keys are fetched (team certs URL; CF_ACCESS_CERTS_URL overrides it for tests only). */
  certsUrl: string;
  /** Lower-case e-mails allowed in; empty = trust the Access policy. */
  allowedEmails: string[];
}

export type StaffEnv = Record<string, string | undefined>;

/** `myteam`, `myteam.cloudflareaccess.com` or `https://myteam.cloudflareaccess.com/` -> `https://myteam.cloudflareaccess.com`. */
export function normalizeTeamDomain(raw: string | null | undefined): string | null {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https:\/\//, '').replace(/\/+$/, '');
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) s = `${s}.cloudflareaccess.com`;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(s)) return null;
  return `https://${s}`;
}

/** The staff host names (STAFF_REMOTE_HOST); empty = the feature is off (today's behaviour exactly). */
export function staffRemoteHosts(env: StaffEnv): string[] {
  return parseHosts(env.STAFF_REMOTE_HOST);
}

/** Access settings from the environment; null when anything required is missing or malformed (fail closed). */
export function accessConfigFromEnv(env: StaffEnv): AccessConfig | null {
  const issuer = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN);
  const audiences = String(env.CF_ACCESS_AUD || '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
  if (!issuer || !audiences.length || audiences.some((a) => !/^[a-z0-9]{16,128}$/.test(a))) return null;
  const override = String(env.CF_ACCESS_CERTS_URL || '').trim();
  const allowedEmails = String(env.CF_ACCESS_ALLOWED_EMAILS || '')
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return { issuer, audiences, certsUrl: override || `${issuer}/cdn-cgi/access/certs`, allowedEmails };
}

/** The Access JWT of a request: the header Cloudflare adds, else the `CF_Authorization` cookie; '' when none. */
export function accessTokenFrom(get: HeaderGet): string {
  const h = String(get(CF_ACCESS_HEADER) || '').trim();
  if (h) return h;
  for (const part of String(get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === CF_ACCESS_COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}

// ---------------------------------------------------------------------------------------------------------------
// JWT parsing (base64url + UTF-8 without platform APIs)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INDEX: Record<string, number> = {};
for (let i = 0; i < B64.length; i++) B64_INDEX[B64[i]] = i;

export function base64UrlToBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let o = 0;
  for (const ch of s) {
    value = (value << 6) | B64_INDEX[ch];
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

function utf8(bytes: Uint8Array): string | null {
  let s = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    let cp: number;
    let n: number;
    if (b < 0x80) [cp, n] = [b, 1];
    else if (b >= 0xc2 && b < 0xe0) [cp, n] = [b & 0x1f, 2];
    else if (b >= 0xe0 && b < 0xf0) [cp, n] = [b & 0x0f, 3];
    else if (b >= 0xf0 && b < 0xf5) [cp, n] = [b & 0x07, 4];
    else return null;
    if (i + n > bytes.length) return null;
    for (let k = 1; k < n; k++) {
      const c = bytes[i + k];
      if ((c & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (c & 0x3f);
    }
    s += String.fromCodePoint(cp);
    i += n;
  }
  return s;
}

function jsonPart(part: string): Record<string, unknown> | null {
  const bytes = base64UrlToBytes(part);
  const text = bytes && utf8(bytes);
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  /** `<header>.<payload>` exactly as received (what the signature covers). */
  signingInput: string;
  signature: Uint8Array;
}

export function decodeJwt(token: string): DecodedJwt | null {
  if (!token || token.length > 16384) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = jsonPart(parts[0]);
  const payload = jsonPart(parts[1]);
  const signature = base64UrlToBytes(parts[2]);
  if (!header || !payload || !signature || !signature.length) return null;
  return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature };
}

// ---------------------------------------------------------------------------------------------------------------
// Claims

export type AccessDenyReason =
  | 'not-configured'
  | 'missing'
  | 'malformed'
  | 'bad-algorithm'
  | 'unknown-key'
  | 'certs-unavailable'
  | 'bad-signature'
  | 'bad-issuer'
  | 'bad-audience'
  | 'expired'
  | 'not-yet-valid'
  | 'email-not-allowed';

export type AccessResult = { ok: true; email: string | null; sub: string | null; exp: number } | { ok: false; reason: AccessDenyReason };

/** iss / aud / exp / nbf / e-mail rules (signature checked separately). `nowSec` = Unix seconds. */
export function checkAccessClaims(payload: Record<string, unknown>, cfg: AccessConfig, nowSec: number): AccessResult {
  if (payload.iss !== cfg.issuer) return { ok: false, reason: 'bad-issuer' };
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.some((a) => typeof a === 'string' && cfg.audiences.includes(a.toLowerCase()))) return { ok: false, reason: 'bad-audience' };
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return { ok: false, reason: 'malformed' };
  if (nowSec > exp + CF_ACCESS_LEEWAY_SEC) return { ok: false, reason: 'expired' };
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || nowSec + CF_ACCESS_LEEWAY_SEC < payload.nbf) return { ok: false, reason: 'not-yet-valid' };
  }
  const email = typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim().toLowerCase() : null;
  if (cfg.allowedEmails.length && (!email || !cfg.allowedEmails.includes(email))) return { ok: false, reason: 'email-not-allowed' };
  return { ok: true, email, sub: typeof payload.sub === 'string' ? payload.sub : null, exp };
}

// ---------------------------------------------------------------------------------------------------------------
// Verifier with a key cache

export interface RsaJwk {
  kid: string;
  kty: 'RSA';
  n: string;
  e: string;
}

export interface AccessDeps {
  /** GET a URL and parse JSON; throws on network / HTTP errors. */
  fetchJson(url: string): Promise<unknown>;
  /** RS256 (RSASSA-PKCS1-v1_5 + SHA-256) check of `signingInput` (ASCII) with the public key. */
  verifyRs256(jwk: RsaJwk, signingInput: string, signature: Uint8Array): Promise<boolean> | boolean;
  /** Milliseconds (Date.now). */
  now(): number;
}

/** Keys older than this are fetched again on the next request (Cloudflare rotates them every few weeks). */
const KEYS_MAX_AGE_MS = 6 * 3600_000;
/** An unknown key id triggers a refetch at most this often (a stream of bogus kids cannot hammer Cloudflare). */
const KEYS_REFETCH_MIN_MS = 30_000;
const VERIFIED_CACHE_MAX = 500;

export function parseJwks(body: unknown): RsaJwk[] {
  const keys = body && typeof body === 'object' ? (body as { keys?: unknown }).keys : null;
  if (!Array.isArray(keys)) return [];
  return keys.filter(
    (k): k is RsaJwk =>
      !!k && typeof k === 'object' && k.kty === 'RSA' && typeof k.kid === 'string' && typeof k.n === 'string' && typeof k.e === 'string' && (k.alg === undefined || k.alg === 'RS256') && (k.use === undefined || k.use === 'sig'),
  );
}

export class AccessVerifier {
  private keys = new Map<string, RsaJwk>();
  private keysAt = 0;
  private lastFetchTry = 0;
  private inflight: Promise<void> | null = null;
  /** token -> payload whose signature already checked out (claims are re-checked every time). */
  private verified = new Map<string, Record<string, unknown>>();

  constructor(
    readonly cfg: AccessConfig,
    private readonly deps: AccessDeps,
  ) {}

  private refreshKeys(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.lastFetchTry = this.deps.now();
    this.inflight = (async () => {
      try {
        const keys = parseJwks(await this.deps.fetchJson(this.cfg.certsUrl));
        if (keys.length) {
          this.keys = new Map(keys.map((k) => [k.kid, k]));
          this.keysAt = this.deps.now();
        }
      } catch {
        /* keep the keys we have (if any); the request is refused when its key is unknown */
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private async keyFor(kid: string): Promise<RsaJwk | null> {
    const now = this.deps.now();
    const stale = !this.keysAt || now - this.keysAt > KEYS_MAX_AGE_MS;
    // every fetch (first one included) is spaced out: forged tokens cannot make the server hammer Cloudflare
    if ((stale || !this.keys.has(kid)) && (!this.lastFetchTry || now - this.lastFetchTry > KEYS_REFETCH_MIN_MS)) await this.refreshKeys();
    else if (this.inflight) await this.inflight;
    return this.keys.get(kid) || null;
  }

  async verify(token: string): Promise<AccessResult> {
    if (!token) return { ok: false, reason: 'missing' };
    const nowSec = Math.floor(this.deps.now() / 1000);
    const cached = this.verified.get(token);
    if (cached) return checkAccessClaims(cached, this.cfg, nowSec);
    const jwt = decodeJwt(token);
    if (!jwt) return { ok: false, reason: 'malformed' };
    if (jwt.header.alg !== 'RS256') return { ok: false, reason: 'bad-algorithm' };
    const kid = jwt.header.kid;
    if (typeof kid !== 'string' || !kid) return { ok: false, reason: 'malformed' };
    // cheap claim checks first: a token for another app / team / expired never costs a key fetch
    const pre = checkAccessClaims(jwt.payload, this.cfg, nowSec);
    if (!pre.ok) return pre;
    const key = await this.keyFor(kid);
    if (!key) return { ok: false, reason: this.keysAt ? 'unknown-key' : 'certs-unavailable' };
    let good = false;
    try {
      good = await this.deps.verifyRs256(key, jwt.signingInput, jwt.signature);
    } catch {
      good = false;
    }
    if (!good) return { ok: false, reason: 'bad-signature' };
    if (this.verified.size >= VERIFIED_CACHE_MAX) {
      const oldest = this.verified.keys().next().value;
      if (oldest !== undefined) this.verified.delete(oldest);
    }
    this.verified.set(token, jwt.payload);
    return pre;
  }
}

/** Verifier for a request on the staff host: config errors refuse everything. */
export async function verifyStaffRequest(get: HeaderGet, verifier: AccessVerifier | null): Promise<AccessResult> {
  if (!verifier) return { ok: false, reason: 'not-configured' };
  return verifier.verify(accessTokenFrom(get));
}

/** Stable cache key of the Access settings (a verifier is rebuilt when the environment changes). */
export function accessConfigKey(env: StaffEnv): string {
  return [env.STAFF_REMOTE_HOST, env.CF_ACCESS_TEAM_DOMAIN, env.CF_ACCESS_AUD, env.CF_ACCESS_CERTS_URL, env.CF_ACCESS_ALLOWED_EMAILS].map((v) => v || '').join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// The refusal page (staff gateway + Next proxy serve the same page)

const REASON_TEXT: Record<AccessDenyReason, string> = {
  'not-configured': 'ระบบยังตั้งค่าการเข้าจากนอกร้านไม่ครบ',
  missing: 'ยังไม่ได้ยืนยันอีเมลกับ Cloudflare',
  malformed: 'ข้อมูลยืนยันตัวตนไม่ถูกต้อง',
  'bad-algorithm': 'ข้อมูลยืนยันตัวตนไม่ถูกต้อง',
  'unknown-key': 'ตรวจลายเซ็นยืนยันตัวตนไม่ได้',
  'certs-unavailable': 'เครื่องแม่ติดต่อ Cloudflare เพื่อตรวจสิทธิ์ไม่ได้ชั่วคราว',
  'bad-signature': 'ลายเซ็นยืนยันตัวตนไม่ถูกต้อง',
  'bad-issuer': 'ยืนยันตัวตนมาจากทีม Cloudflare อื่น',
  'bad-audience': 'ยืนยันตัวตนมาจากแอปอื่น ไม่ใช่แอปของร้าน',
  expired: 'การยืนยันอีเมลหมดอายุแล้ว',
  'not-yet-valid': 'เวลาของเครื่องแม่ไม่ตรง กรุณาตั้งเวลาให้ถูกต้อง',
  'email-not-allowed': 'อีเมลนี้ไม่ได้รับอนุญาตให้เข้าระบบร้าน',
};

/** Thai 403 page for a staff-host request without a valid Access login. Self-contained (no scripts, no assets). */
export function staffRemoteDeniedPage(reason: AccessDenyReason): string {
  const why = REASON_TEXT[reason] || REASON_TEXT.missing;
  return `<!doctype html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>ไม่มีสิทธิ์เข้าใช้งาน · Purim POS</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:#f1f5f9;color:#0f172a;font:16px/1.6 "Sarabun","Noto Sans Thai","Leelawadee UI",Tahoma,sans-serif}
main{width:100%;max-width:520px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 24px;box-shadow:0 10px 30px rgba(15,23,42,.08)}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;background:#fee2e2;color:#b91c1c;font-size:13px;font-weight:700}
h1{font-size:22px;margin:12px 0 8px}
p{margin:0 0 12px}
.why{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:10px 12px;color:#9a3412}
ol{margin:0 0 16px;padding-left:22px}
.actions{display:flex;flex-wrap:wrap;gap:8px}
a.btn{display:inline-block;padding:10px 16px;border-radius:10px;text-decoration:none;font-weight:700;border:1px solid #2563eb}
a.primary{background:#2563eb;color:#fff}
a.secondary{background:#fff;color:#2563eb}
small{display:block;margin-top:16px;color:#64748b}
</style></head>
<body><main role="main">
<span class="badge">403 · ไม่มีสิทธิ์เข้าใช้งาน</span>
<h1>เข้าระบบร้านจากนอกร้านต้องยืนยันอีเมลก่อน</h1>
<p class="why">${why}</p>
<ol>
<li>กด "ลองเข้าใหม่" แล้วใส่อีเมลที่ร้านอนุญาตไว้</li>
<li>เปิดอีเมล ใส่รหัส 6 หลักที่ Cloudflare ส่งไปให้</li>
<li>ถ้ายังเข้าไม่ได้ ให้แจ้งเจ้าของร้านเพื่อเพิ่มอีเมลของคุณ</li>
</ol>
<div class="actions">
<a class="btn primary" href="/">ลองเข้าใหม่</a>
<a class="btn secondary" href="/cdn-cgi/access/logout">ออกจากระบบ / ใช้อีเมลอื่น</a>
</div>
<small>Purim POS · รหัส ${reason}</small>
</main></body></html>`;
}
