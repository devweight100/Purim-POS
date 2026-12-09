import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { logoSource, parseIconSize, renderDefaultIcon, renderLogoIcon, type AppIconSize } from '@/lib/app-icon';

/**
 * GET /app-icon/<32|180|192|512>: the web app icon as a PNG, made from the shop logo (ตั้งค่า > ข้อมูลร้าน), else
 * the built-in icon. Used by the root layout (tab icon, iPhone home screen) and the manifest (Android / installed
 * app). No login needed (a phone asks for it on the login page too); the logo is already on every printed slip.
 * docs/app-icon.md
 */
export const dynamic = 'force-dynamic';

const api = () => process.env.API_INTERNAL_URL || 'http://127.0.0.1:3001';
/** a changed logo shows within a few minutes (a home-screen icon is copied once, when it is added) */
const CACHE = 'public, max-age=300';
const MAX_LOGO_BYTES = 10 * 1024 * 1024;

async function fetchBytes(url: string): Promise<Buffer | null> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length > 0 && buf.length <= MAX_LOGO_BYTES ? buf : null;
}

/** The shop logo bytes, or null (no logo set, back end not answering, file gone). */
async function shopLogo(): Promise<Buffer | null> {
  try {
    const res = await fetch(`${api()}/api/settings`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const src = logoSource(((await res.json()) as { logoUrl?: unknown })?.logoUrl);
    if (!src) return null;
    return src.kind === 'data' ? src.bytes : await fetchBytes(`${api()}${src.path}`);
  } catch {
    return null;
  }
}

function png(body: Buffer, source: 'logo' | 'default') {
  return new Response(new Uint8Array(body), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': CACHE, 'X-Icon-Source': source },
  });
}

export async function GET(_req: Request, { params }: { params: Promise<{ size: string }> }) {
  const size: AppIconSize | null = parseIconSize((await params).size);
  if (!size) return new Response('Not Found', { status: 404 });
  let sharp: typeof import('sharp').default;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    // no image library on this machine: the built-in vector icon
    return Response.redirect(new URL('/icon.svg', _req.url), 302);
  }
  const logo = await shopLogo();
  if (logo) {
    try {
      return png(await renderLogoIcon(sharp, logo, size), 'logo');
    } catch {
      // unreadable image: fall through to the built-in icon
    }
  }
  const svg = await readFile(join(process.cwd(), 'public', 'icon.svg'));
  return png(await renderDefaultIcon(sharp, svg, size), 'default');
}
