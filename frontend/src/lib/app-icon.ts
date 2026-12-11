/**
 * Web app icon = the shop's rainbow "P" (public/brand/purim-logo.png). Owner 2026-12-11: "เปลี่ยนไอคอนโปรแกรมเป็นรูปที่
 * ส่งให้ … ทุกที่รวมไอคอนเว็บ" (it was the logo of ตั้งค่า > ข้อมูลร้าน since 2026-12-09; that logo stays on slips and
 * documents). The browser tab icon, the iPhone home-screen icon and the Android / installed-app icon are a square PNG,
 * the P centred on white with a margin (Android crops "maskable" icons to a circle; the margin keeps it whole).
 * docs/app-icon.md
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

type Sharp = typeof import('sharp').default;

/** The picture as a square PNG of `size` px (white background, margin around it). Throws when the image is unreadable. */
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
