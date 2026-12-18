import { appManifest, displayManifest } from '@/lib/app-manifest';

/**
 * GET /manifest.webmanifest — the installable-app manifest (docs/app-icon.md).
 * Served by a route handler instead of the app/manifest.ts file convention, because the convention's <link> has no
 * crossorigin attribute: the browser then fetches the manifest WITHOUT cookies, and on the staff host
 * (pos.<domain>, Cloudflare Access) that request is sent to the Access login, so the phone never sees the manifest
 * (no rainbow "P", no standalone app). The root layout links it with crossOrigin="use-credentials".
 */
export function GET(request: Request) {
  // ?app=display: the customer display iPad (its page swaps the link), so its Home Screen icon opens /customer-display
  const display = new URL(request.url).searchParams.get('app') === 'display';
  return new Response(JSON.stringify(display ? displayManifest() : appManifest()), {
    headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  });
}
