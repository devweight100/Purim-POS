import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import * as XLSX from 'xlsx';
import fs from 'node:fs';
import { ADMIN, BACKEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Owner 2026-12-24 (docs/product-photo-edit.md): "ต้องการวิธี การลบราคาออกรูปภาพสินค้า ต้องทำหลายรูป ... โดยจะวาดรูปทรงทับก็ได้
 * หรือลบออกก็ได้". Pictures: a blue-grey background with a red "price" at the lower right.
 */
test.describe.configure({ mode: 'serial' });

const TAG = `PE${Date.now().toString(36).slice(-5)}`;
const BG = [200, 210, 220];
const PRICE = { left: 200, top: 240, width: 80, height: 30 }; // of 300 x 300
let token = '';
const products: string[] = [];

const picture = () => sharp({ create: { width: 300, height: 300, channels: 3, background: { r: BG[0], g: BG[1], b: BG[2] } } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="30"><rect width="80" height="30" fill="#e00000"/></svg>`), left: PRICE.left, top: PRICE.top }])
  .png().toBuffer();

/** The colour of a saved photo at a point (fractions). */
async function colorOf(file: Buffer, x: number, y: number) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 3;
  return { rgb: [data[i], data[i + 1], data[i + 2]], w: info.width, h: info.height };
}
const near = (a: number[], b: number[], d = 8) => a.every((v, i) => Math.abs(v - b[i]) <= d);

async function savedPhotos(id: string) {
  const p = await api<{ images: { id: string }[] }>('GET', `/products/${id}`, token);
  return Promise.all(p.images.map(async (i) => Buffer.from(await (await fetch(`${BACKEND_URL}/api/product-images/${i.id}`)).arrayBuffer())));
}

test.beforeAll(async () => {
  token = await apiLogin(ADMIN);
  const dataUrl = `data:image/png;base64,${(await picture()).toString('base64')}`;
  for (let i = 1; i <= 3; i++) {
    products.push((await api<{ id: string }>('POST', '/products', token, { name: `${TAG} ของเล่น ${i}`, basePrice: 50, priceLevel1: 50, unit: 'ชิ้น', images: [{ dataUrl, name: `p${i}.png`, isCover: true }] })).id);
  }
  await api('POST', '/products', token, { name: `${TAG} ไม่มีรูป`, basePrice: 50, priceLevel1: 50, unit: 'ชิ้น' });
});

/**
 * Where the picture is, once it is at rest. After a window resize it first stays as it was and only then shrinks / grows
 * (the dialog is animated), so two equal measurements are not enough: no animation left and 15 equal frames in a row.
 */
async function pictureBox(page: Page) {
  await page.getByTestId('photo-canvas').evaluate((el) => new Promise<void>((done) => {
    let last = '';
    let still = 0;
    const look = () => {
      const now = JSON.stringify(el.getBoundingClientRect());
      const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
      still = now === last && !moving ? still + 1 : 0;
      last = now;
      if (still >= 15) done(); else requestAnimationFrame(look);
    };
    look();
  }));
  return (await page.getByTestId('photo-canvas').boundingBox())!;
}

async function drag(page: Page, x0: number, y0: number, x1: number, y1: number) {
  const b = await pictureBox(page);
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 4 });
  await page.mouse.up();
}

const canvasColor = (page: Page, x: number, y: number) => page.getByTestId('photo-canvas').evaluate((c, p) => {
  const el = c as HTMLCanvasElement;
  return Array.from(el.getContext('2d')!.getImageData(Math.floor(p.x * el.width), Math.floor(p.y * el.height), 1, 1).data.slice(0, 3));
}, { x, y });

async function openBatch(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  await expect(page.locator('[data-row-nav]').filter({ hasText: TAG })).toHaveCount(4);
  await expect(page.locator('[data-row-nav]')).toHaveCount(4); // the search is done: "tick all" takes only these
  await page.getByRole('checkbox').first().click({ force: true });
  await page.getByTestId('bulk-photo-edit').click();
  await expect(page).toHaveURL(/\/products\/photos$/);
  await expect(page.getByTestId('photo-strip-item')).toHaveCount(3); // the product without a photo is skipped
  await expect(page.getByTestId('photo-canvas')).toBeVisible();
}

test('many products: one frame used on every photo, checked, saved to the products; fits 3 window sizes', async ({ page }) => {
  await openBatch(page);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'ข้ามสินค้าที่ยังไม่มีรูป 1' })).toBeVisible();
  await expect(page.getByTestId('photo-save')).toBeDisabled();
  expect(near(await canvasColor(page, 0.8, 0.85), [224, 0, 0])).toBe(true);

  await drag(page, 0.62, 0.76, 0.97, 0.94);
  expect(near(await canvasColor(page, 0.8, 0.85), BG)).toBe(true);
  // compare with the untouched picture
  await page.getByTestId('photo-original').click();
  await expect.poll(() => canvasColor(page, 0.8, 0.85).then((c) => near(c, [224, 0, 0]))).toBe(true);
  await page.getByTestId('photo-original').click();

  await page.getByTestId('photo-use-on-all').click();
  await expect(page.locator('[data-testid="photo-strip-item"][data-edited="true"]')).toHaveCount(3);
  await page.getByTestId('photo-next').click();
  await expect.poll(() => canvasColor(page, 0.8, 0.85).then((c) => near(c, BG))).toBe(true);
  // the 3rd photo is taken out again: it is not saved
  await page.getByTestId('photo-next').click();
  await page.getByTestId('photo-undo').click();
  await expect(page.locator('[data-testid="photo-strip-item"][data-edited="true"]')).toHaveCount(2);

  for (const s of SIZES) {
    await page.setViewportSize(s);
    expect({ s, overflow: await horizontalOverflow(page) }).toEqual({ s, overflow: [] });
    expect({ s, spacing: await spacingIssues(page, 'main') }).toEqual({ s, spacing: [] });
    const c = await pictureBox(page);
    expect(c.y + c.height, `${s.width} picture on screen`).toBeLessThanOrEqual(s.height);
    expect(c.height, `${s.width} picture big enough to work on`).toBeGreaterThan(200);
  }

  await page.keyboard.press('Control+s');
  const ask = page.getByTestId('confirm-dialog');
  await expect(ask).toContainText('2 รูป');
  await ask.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'บันทึกรูปแล้ว 2 รูป' })).toBeVisible();
  await expect(page.getByTestId('photo-save')).toBeDisabled();
  for (const [i, id] of products.entries()) {
    const [file] = await savedPhotos(id);
    const { rgb, w } = await colorOf(file, 0.8, 0.85);
    expect(near(rgb, i < 2 ? BG : [224, 0, 0]), `product ${i + 1}: ${rgb}`).toBe(true);
    expect(w).toBe(300);
  }
  // reload = the same photos, now the saved ones
  await page.reload();
  await expect(page.getByTestId('photo-strip-item')).toHaveCount(3);
  await expect.poll(() => canvasColor(page, 0.8, 0.85).then((c) => near(c, BG))).toBe(true);
});

test('keyboard only: label with a text, moved, resized, undone; copy to the next photo; crop', async ({ page }) => {
  await openBatch(page);
  await page.getByTestId('photo-stage').focus();
  await page.keyboard.press('2');
  await expect(page.getByTestId('photo-tool-cover')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Insert');
  const frame = page.getByTestId('photo-frame');
  await expect(frame).toHaveAttribute('data-selected', 'true');
  expect(await canvasColor(page, 0.4, 0.45)).toEqual([255, 255, 255]);
  const before = (await frame.boundingBox())!;
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowDown');
  const after = (await frame.boundingBox())!;
  expect(after.x).toBeGreaterThan(before.x);
  expect(after.height).toBeGreaterThan(before.height);
  // the arrows were one undo step
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.round((await frame.boundingBox())!.x)).toBe(Math.round(before.x));
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('PageDown');
  await expect(frame).toHaveCount(0);
  await page.keyboard.press('Control+v');
  await expect(frame).toHaveCount(1);
  // crop the 2nd photo: 80 % of each side
  await page.keyboard.press('3');
  await page.keyboard.press('Insert');
  await expect(frame).toHaveCount(2);

  // download: a ZIP of the 2 edited photos, nothing saved
  const wait = page.waitForEvent('download');
  await page.getByTestId('photo-download').click();
  const zip = XLSX.CFB.read(fs.readFileSync(await (await wait).path()), { type: 'buffer' });
  const files = zip.FileIndex.filter((f: { size: number; name: string }) => f.size > 0 && /jpg$/.test(f.name));
  expect(files).toHaveLength(2);
  const sizes = await Promise.all(files.map(async (f: { content: unknown }) => (await sharp(Buffer.from(f.content as Uint8Array)).metadata()).width));
  expect(sizes.sort()).toEqual([240, 300]);

  // unsaved work: the way back asks first
  await page.getByRole('button', { name: 'กลับหน้าสินค้า' }).click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'แต่งต่อ' }).click();
  await expect(page).toHaveURL(/\/products\/photos$/);
});

test('pictures from the computer: download only', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/products');
  await page.getByTestId('photo-edit-page-btn').click();
  await expect(page.getByText('เริ่มจากเลือกรูป')).toBeVisible();
  await page.getByTestId('photo-file-input').setInputFiles([{ name: 'supplier-1.png', mimeType: 'image/png', buffer: await picture() }]);
  await expect(page.getByTestId('photo-canvas')).toBeVisible();
  await drag(page, 0.62, 0.76, 0.97, 0.94);
  await expect(page.getByTestId('photo-save')).toBeDisabled();
  const wait = page.waitForEvent('download');
  await page.getByTestId('photo-download').click();
  const file = await wait;
  expect(file.suggestedFilename()).toBe('supplier-1.jpg');
  expect(near((await colorOf(fs.readFileSync(await file.path()), 0.8, 0.85)).rgb, BG)).toBe(true);
});

test('product form: "ปิดราคา / แต่งรูป" changes the photo of the form, saved with the product', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(`${TAG} ของเล่น 3`);
  const row = page.locator('[data-row-nav]').filter({ hasText: `${TAG} ของเล่น 3` });
  await expect(row).toHaveCount(1);
  await row.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  await form.getByTestId('product-images-edit').click();
  const editor = page.getByTestId('photo-edit-dialog');
  await expect(editor.getByTestId('photo-canvas')).toBeVisible();
  await page.waitForTimeout(300); // opening animation
  for (const s of SIZES) {
    await page.setViewportSize(s);
    expect({ s, overflow: await horizontalOverflow(page) }).toEqual({ s, overflow: [] });
    expect({ s, spacing: await spacingIssues(page, '[data-testid="photo-edit-dialog"]') }).toEqual({ s, spacing: [] });
  }
  await drag(page, 0.62, 0.76, 0.97, 0.94);
  // Esc lets go of the frame, then asks before throwing the work away
  await page.keyboard.press('Escape');
  await expect(editor.locator('[data-testid="photo-frame"][data-selected="true"]')).toHaveCount(0);
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'แต่งต่อ' }).click();
  await editor.getByTestId('photo-apply').click();
  await expect(editor).toHaveCount(0);
  await expect(form).toBeVisible();
  expect(near((await colorOf((await savedPhotos(products[2]))[0], 0.8, 0.85)).rgb, [224, 0, 0])).toBe(true); // not saved yet
  await form.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect(form).toBeHidden();
  const files = await savedPhotos(products[2]);
  expect(files).toHaveLength(1);
  expect(near((await colorOf(files[0], 0.8, 0.85)).rgb, BG)).toBe(true);
});

test('logo watermark: the shop logo half see-through in a corner, on every photo; other frames of a photo stay', async ({ page }) => {
  const solid = async (background: string) => `data:image/png;base64,${(await sharp({ create: { width: 20, height: 20, channels: 3, background } }).png().toBuffer()).toString('base64')}`;
  const before = await api<{ logoUrl: string | null }>('GET', '/settings', token);
  await api('PATCH', '/settings', token, { logoUrl: await solid('#00c800') });
  try {
    await openBatch(page);
    const half = [100, 205, 110]; // BG and the green logo, half each
    // photo 2 has a label of its own
    await page.getByTestId('photo-next').click();
    await page.getByTestId('photo-tool-cover').click();
    await drag(page, 0.05, 0.05, 0.3, 0.2);
    // photo 1: keyboard only
    await page.getByTestId('photo-stage').focus();
    await page.keyboard.press('PageUp');
    await page.keyboard.press('4');
    await expect(page.getByTestId('photo-tool-logo')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('photo-canvas')).toBeVisible(); // photo 1 is open again
    await page.keyboard.press('Insert');
    await expect.poll(() => canvasColor(page, 0.8, 0.8).then((c) => near(c, half))).toBe(true);
    const panel = page.getByTestId('photo-logo-panel');
    await expect(panel.getByRole('button', { name: 'ขวาล่าง' })).toHaveAttribute('aria-pressed', 'true');

    for (const s of SIZES) {
      await page.setViewportSize(s);
      expect({ s, overflow: await horizontalOverflow(page) }).toEqual({ s, overflow: [] });
      expect({ s, spacing: await spacingIssues(page, 'main') }).toEqual({ s, spacing: [] });
    }

    // another place moves the same logo; the sliders work with the arrow keys and Ctrl+Z undoes a held key at once
    await panel.getByRole('button', { name: 'ซ้ายล่าง' }).click();
    await expect(page.getByTestId('photo-frame')).toHaveCount(1);
    expect(near(await canvasColor(page, 0.8, 0.8), BG)).toBe(true);
    expect(near(await canvasColor(page, 0.2, 0.8), half)).toBe(true);
    await panel.getByLabel('ความเข้มโลโก้').focus();
    await page.keyboard.press('End');
    await expect.poll(() => canvasColor(page, 0.2, 0.8).then((c) => near(c, [0, 200, 0]))).toBe(true);
    await page.keyboard.press('Control+z');
    await expect.poll(() => canvasColor(page, 0.2, 0.8).then((c) => near(c, half))).toBe(true);

    await page.getByTestId('photo-logo-on-all').click();
    await expect(page.locator('[data-testid="photo-strip-item"][data-edited="true"]')).toHaveCount(3);
    await page.getByTestId('photo-next').click();
    await expect(page.getByTestId('photo-frame')).toHaveCount(2);
    await expect.poll(() => canvasColor(page, 0.1, 0.1)).toEqual([255, 255, 255]);

    // photo 3: another logo from the computer
    await page.getByTestId('photo-next').click();
    await page.getByTestId('photo-logo-file').setInputFiles([{ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from((await solid('#0000ff')).split(',')[1], 'base64') }]);
    await expect.poll(() => canvasColor(page, 0.2, 0.8).then((c) => near(c, [100, 105, 238]))).toBe(true);

    await page.getByTestId('photo-save').click();
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'บันทึก' }).click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'บันทึกรูปแล้ว 3 รูป' })).toBeVisible();
    for (const [i, id] of products.entries()) {
      const { rgb } = await colorOf((await savedPhotos(id))[0], 0.2, 0.8);
      expect(near(rgb, i < 2 ? half : [100, 105, 238]), `product ${i + 1}: ${rgb}`).toBe(true);
    }
  } finally {
    await api('PATCH', '/settings', token, { logoUrl: before.logoUrl });
  }
});
