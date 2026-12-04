import * as http from 'http';
import { createPublicKey, verify as rsaVerify } from 'crypto';

import {
  AccessVerifier,
  accessConfigFromEnv,
  accessConfigKey,
  staffRemoteDeniedPage,
  staffRemoteHosts,
  verifyStaffRequest,
  type AccessDeps,
  type AccessResult,
} from '../../../shared/src/cf-access';
import { classifyRequest, parseHosts, requestHostNames, type RequestExposure } from '../../../shared/src/public-exposure';

/**
 * Staff remote access through Cloudflare Access (docs/staff-remote-access.md): the backend half.
 *  - `requestExposure`: lan / shop / staff (shared/src/public-exposure.ts classifyRequest)
 *  - `verifyStaffRemote`: the Access JWT check (shared/src/cf-access.ts) with node:crypto + fetch
 *  - `startStaffGateway`: the port cloudflared points the staff host at; verifies the JWT before anything is
 *    forwarded to the web server, so without a valid Access login not even the login page is reached.
 * Off (no listener, no behaviour change) while STAFF_REMOTE_HOST is empty.
 */

type HeaderBag = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';
const getter = (headers: HeaderBag) => (n: string) => (headers[n] === undefined ? undefined : first(headers[n]));

/** Signature check + key download for the shared verifier. */
export const nodeAccessDeps: AccessDeps = {
  async fetchJson(url: string) {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  },
  verifyRs256(jwk, signingInput, signature) {
    const key = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
    return rsaVerify('RSA-SHA256', Buffer.from(signingInput, 'utf8'), key, signature);
  },
  now: () => Date.now(),
};

let current: { key: string; verifier: AccessVerifier | null } | null = null;

/** The verifier for the current environment (rebuilt when the settings change; null = not configured). */
export function staffAccessVerifier(): AccessVerifier | null {
  const key = accessConfigKey(process.env);
  if (!current || current.key !== key) {
    const cfg = accessConfigFromEnv(process.env);
    current = { key, verifier: cfg ? new AccessVerifier(cfg, nodeAccessDeps) : null };
    if (!cfg && staffRemoteHosts(process.env).length) {
      console.warn('STAFF_REMOTE_HOST is set but CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD are missing or invalid: every request for the staff host is refused (403).');
    }
  }
  return current.verifier;
}

export function requestExposure(headers: HeaderBag): RequestExposure {
  return classifyRequest(getter(headers), parseHosts(process.env.SHOP_PUBLIC_HOST), staffRemoteHosts(process.env));
}

export function verifyStaffRemote(headers: HeaderBag): Promise<AccessResult> {
  return verifyStaffRequest(getter(headers), staffAccessVerifier());
}

const IP_RE = /^[0-9a-fA-F.:]{2,45}$/;

/** The remote visitor's address: Cloudflare's header (only trusted after the Access JWT checked out). */
export function remoteVisitorIp(headers: HeaderBag, socketIp?: string | null): string {
  for (const v of [first(headers['cf-connecting-ip']), first(headers['x-forwarded-for']).split(',')[0]]) {
    const ip = v.trim().replace(/^::ffff:/, '');
    if (ip && IP_RE.test(ip)) return ip;
  }
  return String(socketIp || '').replace(/^::ffff:/, '') || 'unknown';
}

/** Set on the request by the backend middleware once a staff-host request passed the Access check. */
export interface StaffRemoteInfo {
  email: string | null;
  ip: string;
  host: string;
}

export function staffRemoteInfo(headers: HeaderBag, email: string | null, socketIp?: string | null): StaffRemoteInfo {
  const staff = staffRemoteHosts(process.env);
  const host = requestHostNames(getter(headers)).find((h) => staff.includes(h)) || staff[0] || '';
  return { email, ip: remoteVisitorIp(headers, socketIp), host };
}

const HOP = new Set(['connection', 'keep-alive', 'upgrade', 'proxy-connection', 'proxy-authorization']);

/**
 * The port cloudflared points the staff host at (127.0.0.1 only). A request is forwarded to the web server only
 * when its Host is the staff host AND it carries a valid Cloudflare Access JWT; otherwise this answers itself:
 * 404 for another host name, the Thai 403 page for a missing / invalid Access login. Client-sent `x-purim-*`
 * headers are dropped; the visitor address (cf-connecting-ip) goes on as x-forwarded-for. No time limit on the
 * answer (the realtime event stream stays open).
 */
export function startStaffGateway(opts: { port: number; host?: string; target: string; log?: (m: string) => void }): http.Server {
  const target = new URL(opts.target);
  const server = http.createServer((req, res) => {
    const deny = (status: number, body: string, type: string) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    const staff = staffRemoteHosts(process.env);
    const host = first(req.headers.host).trim().toLowerCase().replace(/:\d+$/, '');
    if (!staff.length || !staff.includes(host)) {
      deny(404, 'Not Found', 'text/plain; charset=utf-8');
      return;
    }
    verifyStaffRemote(req.headers as HeaderBag).then(
      (r) => {
        if (!r.ok) {
          deny(403, staffRemoteDeniedPage(r.reason), 'text/html; charset=utf-8');
          return;
        }
        const headers: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.startsWith('x-purim-') || HOP.has(k)) continue;
          headers[k] = v;
        }
        headers['x-forwarded-for'] = remoteVisitorIp(req.headers as HeaderBag, req.socket.remoteAddress);
        headers['x-forwarded-proto'] = 'https';
        const upstream = http.request(
          { protocol: target.protocol, hostname: target.hostname, port: target.port, method: req.method, path: req.url || '/', headers },
          (up) => {
            res.writeHead(up.statusCode || 502, up.headers);
            up.pipe(res);
          },
        );
        res.on('close', () => {
          if (!res.writableFinished) upstream.destroy();
        });
        upstream.on('error', () => {
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('เครื่องแม่ไม่ตอบ กรุณาลองใหม่');
        });
        req.pipe(upstream);
      },
      () => deny(403, staffRemoteDeniedPage('malformed'), 'text/html; charset=utf-8'),
    );
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on('clientError', (_e, socket) => socket.destroy());
  server.listen(opts.port, opts.host || '127.0.0.1', () =>
    opts.log?.(`🔐 Staff remote gateway (Cloudflare Access, ${staffRemoteHosts(process.env).join(', ')}): http://${opts.host || '127.0.0.1'}:${opts.port}`),
  );
  server.on('error', (e) => opts.log?.(`Staff remote gateway not started: ${e.message}`));
  return server;
}
