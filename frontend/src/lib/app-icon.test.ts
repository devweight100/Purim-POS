import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { APP_ICON_SIZES, logoSource, parseIconSize, renderDefaultIcon, renderLogoIcon } from './app-icon';

/** Web app icon from the shop logo (owner 2026-12-09). */
const wideLogo = () =>
  sharp({ create: { width: 400, height: 100, channels: 3, background: { r: 200, g: 0, b: 0 } } }).png().toBuffer();

describe('app icon', () => {
  it('only the listed sizes', () => {
    expect(APP_ICON_SIZES.map(String).map(parseIconSize)).toEqual([32, 180, 192, 512]);
    for (const bad of ['0', '64', '1000', '192.0', ' 192', 'abc', '-192', '0192']) expect(parseIconSize(bad)).toBeNull();
  });

  it('logo source: an uploaded file or an inline image; nothing else', () => {
    expect(logoSource('/uploads/file-1733-55.png')).toEqual({ kind: 'upload', path: '/uploads/file-1733-55.png' });
    const data = logoSource('data:image/png;base64,iVBORw0KGgo=');
    expect(data?.kind).toBe('data');
    for (const bad of [null, undefined, '', 'https://evil.example/x.png', '/uploads/../.env', '/uploads/a/b.png', '/etc/passwd', 'data:image/svg+xml;base64,PHN2Zz4=', 42]) {
      expect(logoSource(bad)).toBeNull();
    }
  });

  it('the logo becomes a white square of the asked size, whole, with a margin', async () => {
    for (const size of [32, 180, 512] as const) {
      const png = await renderLogoIcon(sharp, await wideLogo(), size);
      const meta = await sharp(png).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['png', size, size]);
    }
    const { data, info } = await sharp(await renderLogoIcon(sharp, await wideLogo(), 512)).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3));
    expect(px(5, 5)).toEqual([255, 255, 255]); // corner: background
    expect(px(256, 256)).toEqual([200, 0, 0]); // middle: the logo
    expect(px(40, 256)).toEqual([255, 255, 255]); // inside the 12 % margin: still background
    expect(px(80, 256)).toEqual([200, 0, 0]); // the logo spans the inner square (fit, not cropped)
  });

  it('an unreadable logo throws (the route then serves the built-in icon)', async () => {
    await expect(renderLogoIcon(sharp, Buffer.from('not an image'), 192)).rejects.toThrow();
  });

  it('the built-in icon renders at every size', async () => {
    const svg = readFileSync(join(__dirname, '../../public/icon.svg'));
    for (const size of APP_ICON_SIZES) {
      const meta = await sharp(await renderDefaultIcon(sharp, svg, size)).metadata();
      expect([meta.width, meta.height]).toEqual([size, size]);
    }
  });
});
