import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseIconSize, renderLogoIcon, type AppIconSize } from '@/lib/app-icon';

/**
 * GET /app-icon/<32|180|192|512>: the web app icon as a PNG, made from the shop's rainbow "P"
 * (public/brand/purim-logo.png). Used by the root layout (tab icon, iPhone home screen) and the manifest (Android /
 * installed app). No login needed (a phone asks for it on the login page too). docs/app-icon.md
 */
export const dynamic = 'force-dynamic';

const CACHE = 'public, max-age=300';
const rendered = new Map<AppIconSize, Buffer>();

export async function GET(_req: Request, { params }: { params: Promise<{ size: string }> }) {
  const size: AppIconSize | null = parseIconSize((await params).size);
  if (!size) return new Response('Not Found', { status: 404 });
  let body = rendered.get(size);
  if (!body) {
    let sharp: typeof import('sharp').default;
    try {
      sharp = (await import('sharp')).default;
    } catch {
      // no image library on this machine: the same P as a vector file
      return Response.redirect(new URL('/icon.svg', _req.url), 302);
    }
    body = await renderLogoIcon(sharp, await readFile(join(process.cwd(), 'public', 'brand', 'purim-logo.png')), size);
    rendered.set(size, body);
  }
  return new Response(new Uint8Array(body), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': CACHE, 'X-Icon-Source': 'brand' },
  });
}
