import { NextResponse, type NextRequest } from 'next/server';
import { classifyRequest, parseHosts, publicPathAllowed } from '@shared/public-exposure';
import { staffRemoteDeniedPage, staffRemoteHosts, verifyStaffRequest } from '@shared/cf-access';
import { staffAccessVerifier } from '@/lib/remote/staff-access';

/**
 * 1. Online shop isolation (docs/online-shop.md): a request that came through the Cloudflare Tunnel (gateway
 *    mark, Cloudflare headers or the shop's public host name SHOP_PUBLIC_HOST) may only reach the shop page, its
 *    public API and the static files it needs; anything else is 404 before any page or rewrite runs. The backend
 *    checks /api again on its side.
 * 2. Staff remote access (docs/staff-remote-access.md): a request for the staff host (STAFF_REMOTE_HOST, behind
 *    Cloudflare Access) reaches the app only with a valid Access JWT, checked here too (not only by the gateway);
 *    otherwise the Thai 403 page. Feature off (empty) = exactly rule 1.
 * 3. `/api` is rewritten to the backend on 127.0.0.1:3001 (next.config.ts). That rewrite forwards only
 *    `x-forwarded-host`, so the backend saw every terminal as 127.0.0.1 (store monitor showed the server's address
 *    for every machine). Pass the caller's address on as `x-forwarded-for`; the backend trusts it only because the
 *    request reaches it from localhost (this server). Verified remote requests use Cloudflare's visitor address.
 */
export async function proxy(request: NextRequest) {
  const get = (n: string) => request.headers.get(n);
  const kind = classifyRequest(get, parseHosts(process.env.SHOP_PUBLIC_HOST), staffRemoteHosts(process.env));
  const path = request.nextUrl.pathname;
  if (kind === 'shop' && !publicPathAllowed(path + request.nextUrl.search)) {
    return new NextResponse('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  let remoteIp = '';
  if (kind === 'staff') {
    const r = await verifyStaffRequest(get, staffAccessVerifier());
    if (!r.ok) {
      return new NextResponse(staffRemoteDeniedPage(r.reason), {
        status: 403,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
      });
    }
    remoteIp = (get('cf-connecting-ip') || '').trim();
  }
  if (!path.startsWith('/api/')) return NextResponse.next();
  const clientIp = remoteIp || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  if (!clientIp) return NextResponse.next();
  const headers = new Headers(request.headers);
  headers.set('x-forwarded-for', clientIp);
  return NextResponse.next({ request: { headers } });
}

// No matcher: the proxy runs for every request (public ones must be checked everywhere, static files included).
