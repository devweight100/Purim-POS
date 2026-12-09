/**
 * Web app icon from the shop's own logo (owner 2026-12-09: "เอาโลโก้ที่ให้ไปใส่ที่ไอคอนของเว็บด้วย เวลาทำทางลัดบนมือถือ
 * จะได้เป็นรูปโลโก้"). The logo set in ตั้งค่า > ข้อมูลร้าน (StoreSettings.logoUrl) becomes the browser tab icon, the
 * iPhone "เพิ่มไปยังหน้าจอโฮม" icon and the Android / installed-app icon: a square PNG, the logo centred on white with
 * a margin (Android crops "maskable" icons to a circle or rounded shape; the margin keeps the logo whole). No logo,
 * or one that cannot be read: the built-in Purim POS icon (public/icon.svg). docs/app-icon.md
 */

/** Sizes served (px): tab icon, iPhone home screen, Android / installed app. Anything else is refused. */
export const APP_ICON_SIZES = [32, 180, 192, 512] as const;
export type AppIconSize = (typeof APP_ICON_SIZES)[number];

export function parseIconSize(raw: string): AppIconSize | null {
  const n = Number(raw);
  return (APP_ICON_SIZES as readonly number[]).includes(n) && String(n) === raw ? (n as AppIconSize) : null;
}

/** Share of each side left empty around the logo (maskable safe zone: the middle 80 % circle). */
export const APP_ICON_MARGIN = 0.12;

/**
 * Where the logo bytes come from: an uploaded file of the back end (`/uploads/<file name>`) or an inline data URL.
 * Anything else (another site, a path with "..", SVG data) is not used.
 */
export type LogoSource = { kind: 'upload'; path: string } | { kind: 'data'; bytes: Buffer } | null;

export function logoSource(logoUrl: unknown): LogoSource {
  if (typeof logoUrl !== 'string') return null;
  const url = logoUrl.trim();
  if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(url) && !url.includes('..')) return { kind: 'upload', path: url };
  const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  if (m) return { kind: 'data', bytes: Buffer.from(m[2].replace(/\s+/g, ''), 'base64') };
  return null;
}

type Sharp = typeof import('sharp').default;

/** The logo as a square PNG of `size` px (white background, margin around it). Throws when the image is unreadable. */
export async function renderLogoIcon(sharp: Sharp, logo: Buffer, size: AppIconSize): Promise<Buffer> {
  const inner = Math.max(1, Math.round(size * (1 - 2 * APP_ICON_MARGIN)));
  // first frame only (an animated GIF), the logo fitted inside the inner square, transparent around it
  const fitted = await sharp(logo, { animated: false, limitInputPixels: 40_000_000 })
    .rotate()
    .resize(inner, inner, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png()
    .toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: fitted, gravity: 'centre' }])
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer();
}

/** The built-in icon (public/icon.svg) as a PNG of `size` px. */
export async function renderDefaultIcon(sharp: Sharp, svg: Buffer, size: AppIconSize): Promise<Buffer> {
  return sharp(svg, { density: Math.max(72, Math.ceil((72 * size) / 512) * 2) })
    .resize(size, size, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png()
    .toBuffer();
}
