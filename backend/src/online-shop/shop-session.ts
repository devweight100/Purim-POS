import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { getJwtSecret } from '../auth/jwt-secret';

/**
 * Shop session tokens (not staff JWTs): `<base64url payload>.<base64url HMAC>` signed with a key derived from
 * the server secret. Payload: { sub: LINE user id, n: display name, p: picture, dev: test profile, exp }.
 */
export interface ShopSession {
  sub: string;
  n?: string;
  p?: string;
  dev?: boolean;
  exp: number;
}

export const SESSION_DAYS = 7;
const key = () => createHmac('sha256', getJwtSecret()).update('purim-online-shop-session-v1').digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signValue(text: string): string {
  return createHmac('sha256', key()).update(text).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function issueSession(s: Omit<ShopSession, 'exp'>, now = Date.now()): { token: string; expiresAt: string } {
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const body = b64(JSON.stringify({ ...s, exp }));
  return { token: `${body}.${signValue(body)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export function readSession(token: unknown, now = Date.now()): ShopSession | null {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined || !safeEqual(sig, signValue(body))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ShopSession;
    if (typeof s.sub !== 'string' || !s.sub || typeof s.exp !== 'number' || s.exp * 1000 < now) return null;
    return s;
  } catch {
    return null;
  }
}

/** Simple fixed-window rate limiter (in memory, one backend process). */
export class RateLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  /** true = one more would be allowed (does not count) */
  allowed(key: string, now = Date.now()): boolean {
    const cur = this.hits.get(key);
    return !cur || cur.until <= now || cur.n < this.max;
  }

  /** true = allowed */
  take(key: string, now = Date.now()): boolean {
    if (this.hits.size > 20000) {
      for (const [k, v] of this.hits) if (v.until <= now) this.hits.delete(k);
      if (this.hits.size > 20000) this.hits.clear();
    }
    const cur = this.hits.get(key);
    if (!cur || cur.until <= now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    cur.n++;
    return cur.n <= this.max;
  }
}

/**
 * "ผูก LINE" QR shown at the counter (docs/line-link-qr.md): `<base64url payload>.<HMAC>` for one member, signed with
 * the shop key under its own label so a session token can never pass as one (and the other way round).
 * Payload: { k: 'link', c: customer id, u: staff user id, iat: made at (ms, compared with link times), exp (s) }.
 */
export interface LinkToken {
  k: 'link';
  c: string;
  u: string | null;
  iat: number;
  exp: number;
}

export const LINK_TOKEN_MINUTES = 15;
const linkSig = (body: string) => signValue(`line-link:${body}`);

export function issueLinkToken(customerId: string, userId: string | null, now = Date.now()): { token: string; expiresAt: string } {
  const iat = now;
  const exp = Math.floor(now / 1000) + LINK_TOKEN_MINUTES * 60;
  const body = b64(JSON.stringify({ k: 'link', c: customerId, u: userId, iat, exp } satisfies LinkToken));
  return { token: `${body}.${linkSig(body)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export function readLinkToken(token: unknown, now = Date.now()): LinkToken | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined || !safeEqual(sig, linkSig(body))) return null;
  try {
    const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LinkToken;
    if (t.k !== 'link' || typeof t.c !== 'string' || !t.c || typeof t.iat !== 'number' || typeof t.exp !== 'number' || t.exp * 1000 < now) return null;
    return t;
  } catch {
    return null;
  }
}

/**
 * "สมัครสมาชิก" QR from the counter (docs/line-link-qr.md, owner 2026-12-23): a walk-in with no member record scans
 * it, types name + phone, and becomes a member linked to that LINE account. Signed under its own label; `n` is a
 * random nonce: one QR makes one sign-up (the sign-up is recorded with it), and the POS watches it.
 */
export interface SignupToken {
  k: 'signup';
  n: string;
  u: string | null;
  iat: number;
  exp: number;
}

const signupSig = (body: string) => signValue(`line-signup:${body}`);

export function issueSignupToken(userId: string | null, now = Date.now()): { token: string; nonce: string; expiresAt: string } {
  const n = randomBytes(12).toString('base64url');
  const exp = Math.floor(now / 1000) + LINK_TOKEN_MINUTES * 60;
  const body = b64(JSON.stringify({ k: 'signup', n, u: userId, iat: now, exp } satisfies SignupToken));
  return { token: `${body}.${signupSig(body)}`, nonce: n, expiresAt: new Date(exp * 1000).toISOString() };
}

export function readSignupToken(token: unknown, now = Date.now()): SignupToken | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined || !safeEqual(sig, signupSig(body))) return null;
  try {
    const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignupToken;
    if (t.k !== 'signup' || typeof t.n !== 'string' || !/^[A-Za-z0-9_-]{8,32}$/.test(t.n) || typeof t.iat !== 'number' || typeof t.exp !== 'number' || t.exp * 1000 < now) return null;
    return t;
  } catch {
    return null;
  }
}
