/** Staff remote access: Cloudflare Access JWT rules + host decision. Runs under backend jest and frontend vitest. */
import { createPublicKey, generateKeyPairSync, sign as rsaSign, verify as rsaVerify, type KeyObject } from 'crypto';
import {
  AccessVerifier,
  accessConfigFromEnv,
  accessTokenFrom,
  base64UrlToBytes,
  checkAccessClaims,
  decodeJwt,
  normalizeTeamDomain,
  staffRemoteDeniedPage,
  staffRemoteHosts,
  verifyStaffRequest,
  type AccessDeps,
} from '../src/cf-access';
import { classifyRequest, isPublicHeaders, parseHosts } from '../src/public-exposure';

const AUD = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9';
const ISS = 'https://purim-test.cloudflareaccess.com';
const env = { STAFF_REMOTE_HOST: 'pos.example.com', CF_ACCESS_TEAM_DOMAIN: 'purim-test', CF_ACCESS_AUD: AUD };

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const k1 = pair();
const k2 = pair();
const jwkOf = (pub: KeyObject, kid: string) => ({ ...(pub.export({ format: 'jwk' }) as Record<string, string>), kid, alg: 'RS256', use: 'sig' });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(payload: Record<string, unknown>, opts: { kid?: string; key?: KeyObject; alg?: string } = {}) {
  const head = b64({ alg: opts.alg || 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const body = b64(payload);
  const sig = rsaSign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key || k1.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const NOW = 1_800_000_000;
const good = (extra: Record<string, unknown> = {}) => ({ aud: [AUD], email: 'Owner@Example.com', exp: NOW + 3600, iat: NOW - 10, nbf: NOW - 10, iss: ISS, sub: 'u-1', type: 'app', ...extra });

function deps(keys: unknown[] = [jwkOf(k1.publicKey, 'k1')]) {
  const state = { calls: 0, now: NOW * 1000, keys, fail: false };
  const d: AccessDeps = {
    async fetchJson(url) {
      state.calls++;
      expect(url).toBe(`${ISS}/cdn-cgi/access/certs`);
      if (state.fail) throw new Error('offline');
      return { keys: state.keys, public_cert: {}, public_certs: [] };
    },
    verifyRs256: (jwk, input, sig) => rsaVerify('RSA-SHA256', Buffer.from(input), createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }), sig),
    now: () => state.now,
  };
  return { d, state };
}

describe('Cloudflare Access configuration', () => {
  it('normalizes the team domain and refuses anything that is not <team>.cloudflareaccess.com', () => {
    expect(normalizeTeamDomain('purim-test')).toBe(ISS);
    expect(normalizeTeamDomain(' https://Purim-Test.cloudflareaccess.com/ ')).toBe(ISS);
    expect(normalizeTeamDomain('purim-test.cloudflareaccess.com')).toBe(ISS);
    for (const bad of ['', 'evil.com', 'https://purim.cloudflareaccess.com.evil.com', 'http://x y', 'a.b.cloudflareaccess.com']) expect(normalizeTeamDomain(bad)).toBeNull();
  });
  it('needs the team domain and a well-formed AUD tag (else null = refuse every staff request)', () => {
    expect(accessConfigFromEnv(env)).toEqual({ issuer: ISS, audiences: [AUD], certsUrl: `${ISS}/cdn-cgi/access/certs`, allowedEmails: [] });
    expect(accessConfigFromEnv({ ...env, CF_ACCESS_AUD: '' })).toBeNull();
    expect(accessConfigFromEnv({ ...env, CF_ACCESS_AUD: 'short' })).toBeNull();
    expect(accessConfigFromEnv({ ...env, CF_ACCESS_TEAM_DOMAIN: '' })).toBeNull();
    expect(accessConfigFromEnv({ ...env, CF_ACCESS_ALLOWED_EMAILS: ' A@x.com; b@y.com ,' })?.allowedEmails).toEqual(['a@x.com', 'b@y.com']);
    expect(staffRemoteHosts({})).toEqual([]);
    expect(staffRemoteHosts({ STAFF_REMOTE_HOST: ' POS.example.com ' })).toEqual(['pos.example.com']);
  });
  it('reads the JWT from the Cf-Access-Jwt-Assertion header, else the CF_Authorization cookie', () => {
    const h = (o: Record<string, string>) => (n: string) => o[n];
    expect(accessTokenFrom(h({ 'cf-access-jwt-assertion': 'a.b.c', cookie: 'CF_Authorization=x.y.z' }))).toBe('a.b.c');
    expect(accessTokenFrom(h({ cookie: 'foo=1; CF_Authorization=x.y.z; bar=2' }))).toBe('x.y.z');
    expect(accessTokenFrom(h({ cookie: 'XCF_Authorization=x.y.z' }))).toBe('');
    expect(accessTokenFrom(h({}))).toBe('');
  });
});

describe('Cloudflare Access JWT', () => {
  const cfg = accessConfigFromEnv(env)!;
  it('decodes base64url and the three JWT parts; rejects junk', () => {
    expect(Buffer.from(base64UrlToBytes(Buffer.from('สวัสดี ok').toString('base64url'))!).toString()).toBe('สวัสดี ok');
    expect(base64UrlToBytes('a+b/')).toBeNull();
    const t = token(good());
    expect(decodeJwt(t)?.payload.email).toBe('Owner@Example.com');
    for (const bad of ['', 'a.b', 'a.b.c.d', '!!.x.y', `${b64([1])}.${b64({})}.AA`]) expect(decodeJwt(bad)).toBeNull();
  });
  it('checks iss, aud, exp, nbf (60 s leeway) and the allowed e-mails', () => {
    expect(checkAccessClaims(good(), cfg, NOW)).toEqual({ ok: true, email: 'owner@example.com', sub: 'u-1', exp: NOW + 3600 });
    expect(checkAccessClaims(good({ aud: AUD }), cfg, NOW).ok).toBe(true);
    expect(checkAccessClaims(good({ iss: 'https://other.cloudflareaccess.com' }), cfg, NOW)).toEqual({ ok: false, reason: 'bad-issuer' });
    expect(checkAccessClaims(good({ aud: ['f'.repeat(64)] }), cfg, NOW)).toEqual({ ok: false, reason: 'bad-audience' });
    expect(checkAccessClaims(good({ exp: NOW - 61 }), cfg, NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(checkAccessClaims(good({ exp: NOW - 30 }), cfg, NOW).ok).toBe(true);
    expect(checkAccessClaims(good({ exp: undefined }), cfg, NOW)).toEqual({ ok: false, reason: 'malformed' });
    expect(checkAccessClaims(good({ nbf: NOW + 120 }), cfg, NOW)).toEqual({ ok: false, reason: 'not-yet-valid' });
    const only = { ...cfg, allowedEmails: ['owner@example.com'] };
    expect(checkAccessClaims(good(), only, NOW).ok).toBe(true);
    expect(checkAccessClaims(good({ email: 'stranger@example.com' }), only, NOW)).toEqual({ ok: false, reason: 'email-not-allowed' });
    expect(checkAccessClaims(good({ email: undefined }), only, NOW)).toEqual({ ok: false, reason: 'email-not-allowed' });
  });
  it('verifies the RS256 signature against the team keys; wrong key / alg / tampered payload are refused', async () => {
    const { d } = deps();
    const v = new AccessVerifier(cfg, d);
    expect(await v.verify(token(good()))).toMatchObject({ ok: true, email: 'owner@example.com' });
    expect(await v.verify(token(good(), { key: k2.privateKey }))).toEqual({ ok: false, reason: 'bad-signature' });
    expect(await v.verify(token(good(), { alg: 'HS256' }))).toEqual({ ok: false, reason: 'bad-algorithm' });
    expect(await v.verify(token(good(), { alg: 'none' }))).toEqual({ ok: false, reason: 'bad-algorithm' });
    const [h, , s] = token(good()).split('.');
    expect(await v.verify(`${h}.${b64(good({ email: 'boss@example.com' }))}.${s}`)).toEqual({ ok: false, reason: 'bad-signature' });
    expect(await v.verify('')).toEqual({ ok: false, reason: 'missing' });
    expect(await v.verify('x.y.z')).toEqual({ ok: false, reason: 'malformed' });
    expect(await v.verify(token(good({ aud: ['0'.repeat(64)] })))).toEqual({ ok: false, reason: 'bad-audience' });
  });
  it('caches the keys, refetches on an unknown kid (rate limited) and after 6 hours; a verified token expires', async () => {
    const { d, state } = deps();
    const v = new AccessVerifier(cfg, d);
    expect((await v.verify(token(good()))).ok).toBe(true);
    expect((await v.verify(token(good({ sub: 'u-2' })))).ok).toBe(true);
    expect(state.calls).toBe(1);
    // key rotation: k2 published later
    expect(await v.verify(token(good(), { kid: 'k2', key: k2.privateKey }))).toEqual({ ok: false, reason: 'unknown-key' });
    expect(state.calls).toBe(1); // fetched < 30 s ago: no refetch
    state.keys = [jwkOf(k1.publicKey, 'k1'), jwkOf(k2.publicKey, 'k2')];
    state.now += 31_000;
    expect((await v.verify(token(good(), { kid: 'k2', key: k2.privateKey }))).ok).toBe(true);
    expect(state.calls).toBe(2);
    // a bogus kid right after: no new fetch
    expect((await v.verify(token(good(), { kid: 'zz' }))).ok).toBe(false);
    expect(state.calls).toBe(2);
    // Cloudflare unreachable later: the cached keys still work
    state.fail = true;
    state.now += 7 * 3600_000;
    const later = good({ exp: state.now / 1000 + 600 });
    expect((await v.verify(token(later))).ok).toBe(true);
    expect(state.calls).toBe(3);
    // the cached verified token still expires
    const t = token(good({ exp: NOW + 3600 }));
    state.fail = false;
    state.now = NOW * 1000;
    expect((await v.verify(t)).ok).toBe(true);
    state.now = (NOW + 3600 + 120) * 1000;
    expect(await v.verify(t)).toEqual({ ok: false, reason: 'expired' });
  });
  it('fails closed when the keys cannot be fetched or nothing is configured', async () => {
    const { d, state } = deps();
    state.fail = true;
    const v = new AccessVerifier(cfg, d);
    expect(await v.verify(token(good()))).toEqual({ ok: false, reason: 'certs-unavailable' });
    expect(await v.verify(token(good()))).toEqual({ ok: false, reason: 'certs-unavailable' });
    expect(state.calls).toBe(1); // forged tokens cannot make the server hammer Cloudflare
    expect(await verifyStaffRequest(() => token(good()), null)).toEqual({ ok: false, reason: 'not-configured' });
  });
  it('the 403 page is self-contained Thai text with a retry and an Access logout link', () => {
    const html = staffRemoteDeniedPage('expired');
    expect(html).toContain('การยืนยันอีเมลหมดอายุแล้ว');
    expect(html).toContain('/cdn-cgi/access/logout');
    expect(html).not.toMatch(/<script|https?:\/\//i);
  });
});

describe('host decision: shop / staff / LAN', () => {
  const h = (o: Record<string, string>) => (n: string) => o[n];
  const shop = parseHosts('shop.example.com');
  const staff = parseHosts('pos.example.com');
  it('feature off (no staff host): exactly the old shop rule', () => {
    const cases: Record<string, string>[] = [{}, { host: '192.168.1.5:3000' }, { 'cf-ray': 'x' }, { host: 'pos.example.com', 'cf-ray': 'x' }, { 'x-purim-public': '1' }, { host: 'shop.example.com' }, { 'cdn-loop': 'cloudflare' }];
    for (const c of cases) expect([c, classifyRequest(h(c), shop, []) !== 'lan']).toEqual([c, isPublicHeaders(h(c), shop)]);
    expect(classifyRequest(h({ host: 'pos.example.com', 'cf-ray': 'x', 'cf-access-jwt-assertion': 'a.b.c' }), shop, [])).toBe('shop');
  });
  it('the staff host is "staff" (JWT required); the shop gateway mark / shop host always win', () => {
    expect(classifyRequest(h({ host: 'pos.example.com', 'cf-ray': 'x', 'cf-connecting-ip': '1.2.3.4' }), shop, staff)).toBe('staff');
    expect(classifyRequest(h({ host: 'POS.example.com:443' }), shop, staff)).toBe('staff');
    expect(classifyRequest(h({ host: '127.0.0.1:3001', 'x-forwarded-host': 'pos.example.com' }), shop, staff)).toBe('staff');
    expect(classifyRequest(h({ host: 'pos.example.com', 'x-purim-public': '1' }), shop, staff)).toBe('shop');
    expect(classifyRequest(h({ host: 'pos.example.com', 'x-forwarded-host': 'shop.example.com' }), shop, staff)).toBe('shop');
    // any other Cloudflare-looking request (spoofed / unknown host) keeps the shop-only rule
    expect(classifyRequest(h({ host: 'evil.example.com', 'cf-ray': 'x', 'cf-access-jwt-assertion': 'a.b.c' }), shop, staff)).toBe('shop');
    expect(classifyRequest(h({ host: '192.168.1.5:3000' }), shop, staff)).toBe('lan');
  });
});
