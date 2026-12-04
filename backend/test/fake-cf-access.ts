/**
 * A local stand-in for Cloudflare Access in tests (docs/staff-remote-access.md): serves the team's public keys
 * (JWKS) on 127.0.0.1 and signs RS256 Access JWTs like Cloudflare does. Never used by the running app.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as rsaSign, type KeyObject } from 'crypto';
import * as http from 'http';

export const FAKE_AUD = '4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2';
export const FAKE_TEAM = 'purim-e2e';
export const FAKE_ISS = `https://${FAKE_TEAM}.cloudflareaccess.com`;
export const FAKE_STAFF_HOST = 'pos.example.com';

export interface FakeAccess {
  certsUrl: string;
  /** Environment that turns staff remote access on against this fake. */
  env: Record<string, string>;
  /** Number of key downloads. */
  calls(): number;
  sign(payload?: Record<string, unknown>, opts?: { kid?: string; key?: KeyObject; alg?: string }): string;
  otherKey: KeyObject;
  close(): Promise<void>;
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** An Access JWT like Cloudflare's, signed with `key` (defaults: valid for 1 hour, owner@example.com). */
export function signAccessJwt(key: KeyObject | string, payload: Record<string, unknown> = {}, opts: { kid?: string; alg?: string } = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: opts.alg || 'RS256', kid: opts.kid || 'e2e-k1', typ: 'JWT' });
  const body = b64({ aud: [FAKE_AUD], email: 'owner@example.com', exp: now + 3600, iat: now, nbf: now, iss: FAKE_ISS, sub: 'sub-1', type: 'app', ...payload });
  const k = typeof key === 'string' ? createPrivateKey(key) : key;
  return `${head}.${body}.${rsaSign('RSA-SHA256', Buffer.from(`${head}.${body}`), k).toString('base64url')}`;
}

/** `privateKeyPem`: reuse a key (Playwright: the global setup serves it, the specs sign with the same PEM). */
export async function startFakeAccess(opts: { privateKeyPem?: string } = {}): Promise<FakeAccess & { privateKeyPem: string }> {
  const main = opts.privateKeyPem
    ? { privateKey: createPrivateKey(opts.privateKeyPem), publicKey: createPublicKey(opts.privateKeyPem) }
    : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(main.publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'e2e-k1', alg: 'RS256', use: 'sig' };
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls++;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/cdn-cgi/access/certs') res.end(JSON.stringify({ keys: [jwk], public_cert: { kid: 'e2e-k1', cert: '' }, public_certs: [] }));
    else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const certsUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/cdn-cgi/access/certs`;
  return {
    privateKeyPem: main.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    certsUrl,
    env: { STAFF_REMOTE_HOST: FAKE_STAFF_HOST, CF_ACCESS_TEAM_DOMAIN: FAKE_TEAM, CF_ACCESS_AUD: FAKE_AUD, CF_ACCESS_CERTS_URL: certsUrl },
    calls: () => calls,
    sign: (payload = {}, o = {}) => signAccessJwt(o.key || main.privateKey, payload, o),
    otherKey: other.privateKey,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Sets env keys for the duration of a test block; returns the restore function. */
export function withEnv(vars: Record<string, string | undefined>): () => void {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}
