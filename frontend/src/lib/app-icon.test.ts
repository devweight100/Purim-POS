import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { APP_ICON_SIZES, parseIconSize, renderLogoIcon } from './app-icon';

/** Web app icon = the shop's rainbow P (owner 2026-12-11; was the settings logo since 2026-12-09). */
const wideLogo = () =>
  sharp({ create: { width: 400, height: 100, channels: 3, background: { r: 200, g: 0, b: 0 } } }).png().toBuffer();

describe('app icon', () => {
  it('only the listed sizes', () => {
    expect(APP_ICON_SIZES.map(String).map(parseIconSize)).toEqual([32, 180, 192, 512]);
    for (const bad of ['0', '64', '1000', '192.0', ' 192', 'abc', '-192', '0192']) expect(parseIconSize(bad)).toBeNull();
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

  it('an unreadable picture throws', async () => {
    await expect(renderLogoIcon(sharp, Buffer.from('not an image'), 192)).rejects.toThrow();
  });

  it('the rainbow P renders at every size; the corners stay white, the middle is coloured', async () => {
    const p = readFileSync(join(__dirname, '../../public/brand/purim-logo.png'));
    for (const size of APP_ICON_SIZES) {
      const meta = await sharp(await renderLogoIcon(sharp, p, size)).metadata();
      expect([meta.width, meta.height]).toEqual([size, size]);
    }
    const { data, info } = await sharp(await renderLogoIcon(sharp, p, 512)).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3));
    expect(px(3, 3)).toEqual([255, 255, 255]);
    expect(px(256, 400).some((c) => c < 230)).toBe(true);
  });

  it('the vector icon (online shop tab, fallback) is the same P', async () => {
    const svg = readFileSync(join(__dirname, '../../public/icon.svg'), 'utf8');
    expect(svg).toContain('data:image/png;base64,');
    const meta = await sharp(Buffer.from(svg)).metadata();
    expect([meta.width, meta.height]).toEqual([512, 512]);
  });
});
