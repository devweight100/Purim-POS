/**
 * What the internet may reach through the Cloudflare Tunnel (online shop). Used by the backend (middleware +
 * gateway port) and the Next.js proxy. docs/online-shop.md "Tunnel isolation".
 *
 * A request is PUBLIC when it came through the tunnel: it carries our gateway mark (`x-purim-public`), any header
 * Cloudflare adds to proxied requests, or its Host is one of the shop's public host names. Public requests may
 * only reach the shop page, its public API and the static files the page needs. Fail closed: a LAN request that
 * fakes those headers only restricts itself.
 *
 * The optional staff remote host (STAFF_REMOTE_HOST, docs/staff-remote-access.md) is the one exception: requests
 * for it are 'staff' (classifyRequest) and reach the full app only with a valid Cloudflare Access JWT (cf-access.ts).
 */
export const PUBLIC_MARK = 'x-purim-public';
export const CF_HEADERS = ['cf-ray', 'cf-connecting-ip', 'cf-visitor', 'cf-ipcountry', 'cf-worker', 'cf-access-jwt-assertion'];
export const PUBLIC_API_PREFIX = '/api/public/shop/';
/** LINE Messaging API webhook (staff-group alerts, docs/round-b.md): the one public API path outside the shop. */
export const LINE_WEBHOOK_PATH = '/api/public/line/webhook';

/** Reads a header (lower-case name); '' when missing. */
export type HeaderGet = (name: string) => string | null | undefined;

export function parseHosts(raw: string | null | undefined): string[] {
  return String(raw || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/** Host names a request was addressed to (Host, X-Forwarded-Host), lower-case, without port. */
export function requestHostNames(get: HeaderGet): string[] {
  return [get('host') || '', get('x-forwarded-host') || '']
    .map((h) => h.split(',')[0].trim().toLowerCase().replace(/:\d+$/, ''))
    .filter(Boolean);
}

/**
 * Who a request is for (docs/online-shop.md "Tunnel isolation", docs/staff-remote-access.md):
 *  - 'shop'  came through the tunnel for the online shop: gateway mark, the shop host name, or any Cloudflare
 *            header on a request that is not for the staff host. Reaches only the shop allow list.
 *  - 'staff' addressed to the staff remote host (STAFF_REMOTE_HOST, Cloudflare Access in front). Reaches the
 *            full app ONLY with a valid Access JWT (cf-access.ts), else 403. Never when the shop gateway marked it
 *            or when it also names a shop host.
 *  - 'lan'   everything else (the shop's own network), unchanged.
 * With no staff host configured the answer is exactly the old shop / LAN rule.
 */
export type RequestExposure = 'lan' | 'shop' | 'staff';

export function classifyRequest(get: HeaderGet, shopHosts: string[], staffHosts: string[] = []): RequestExposure {
  const has = (n: string) => {
    const v = get(n);
    return v !== null && v !== undefined;
  };
  if (has(PUBLIC_MARK)) return 'shop';
  const hosts = requestHostNames(get);
  if (shopHosts.length && hosts.some((h) => shopHosts.includes(h))) return 'shop';
  if (staffHosts.length && hosts.some((h) => staffHosts.includes(h))) return 'staff';
  for (const h of CF_HEADERS) if (has(h)) return 'shop';
  if (/cloudflare/i.test(get('cdn-loop') || '')) return 'shop';
  return 'lan';
}

/** Came through the tunnel (shop rule only; the staff host is not considered). */
export function isPublicHeaders(get: HeaderGet, publicHosts: string[]): boolean {
  return classifyRequest(get, publicHosts, []) !== 'lan';
}

/** Path part of a URL without query, decoded once; '' when it cannot be decoded or looks like traversal. */
export function cleanPath(url: string): string {
  const p = String(url || '').split('?')[0].split('#')[0];
  try {
    const d = decodeURIComponent(p);
    if (d.includes('..') || d.includes('\\') || d.includes('\0')) return '';
    return d;
  } catch {
    return '';
  }
}

/** Backend: the only API paths a public request may call (the shop API and the exact LINE webhook path). */
export function publicApiAllowed(path: string): boolean {
  const p = cleanPath(path);
  return (p.startsWith(PUBLIC_API_PREFIX) && p.length > PUBLIC_API_PREFIX.length) || p === LINE_WEBHOOK_PATH;
}

/** Gateway / Next: every path the shop page needs (page, its API, static build files, icon). */
export function publicPathAllowed(path: string): boolean {
  const p = cleanPath(path);
  if (!p) return false;
  return (
    p === '/shop' ||
    p.startsWith('/shop/') ||
    publicApiAllowed(p) ||
    /^\/_next\/static\/[A-Za-z0-9._\-/~[\]()@+]+$/.test(p) ||
    p === '/favicon.ico' ||
    p === '/icon.svg'
  );
}
