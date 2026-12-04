import { AccessVerifier, accessConfigFromEnv, accessConfigKey, type AccessDeps } from '@shared/cf-access';

/**
 * Cloudflare Access JWT verifier for the Next proxy (server side only; docs/staff-remote-access.md). The rules
 * live in shared/src/cf-access.ts; this file only supplies WebCrypto (RS256) and fetch for the team's keys.
 */
const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(jwk: { kid: string; n: string; e: string }): Promise<CryptoKey> {
  const id = `${jwk.kid}:${jwk.n}:${jwk.e}`;
  let p = keyCache.get(id);
  if (!p) {
    p = crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    p.catch(() => keyCache.delete(id));
    if (keyCache.size > 20) keyCache.clear();
    keyCache.set(id, p);
  }
  return p;
}

export const webAccessDeps: AccessDeps = {
  async fetchJson(url: string) {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  },
  async verifyRs256(jwk, signingInput, signature) {
    const key = await importKey(jwk);
    const sig = new Uint8Array(signature.byteLength);
    sig.set(signature);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(signingInput));
  },
  now: () => Date.now(),
};

let current: { key: string; verifier: AccessVerifier | null } | null = null;

/** The verifier for the current environment (null = staff remote access not configured: refuse). */
export function staffAccessVerifier(): AccessVerifier | null {
  const key = accessConfigKey(process.env);
  if (!current || current.key !== key) {
    const cfg = accessConfigFromEnv(process.env);
    current = { key, verifier: cfg ? new AccessVerifier(cfg, webAccessDeps) : null };
  }
  return current.verifier;
}
