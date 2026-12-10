import { expect, test, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-10 (docs/product-photos.md): "อยากให้เพิ่มรูปสินค้าได้สินค้าละ 8 ภาพ เพราะสินค้าบางอย่างมีหลายลาย แต่ไม่ต้อง
 * แสดงทีเดียว 8 ภาพ กรอบทำรอไว้ 3 อันเหมือนเดิม แล้วให้ทำปุ่มเพิ่ม ถ้าสินค้าตัวไหนมีรูปมากกว่า 3 อันก็ให้เลื่อนดูได้แบบกดลูกศร"
 */
test.describe.configure({ mode: 'serial' });

const TAG = `PX${Date.now().toString(36).slice(-5)}`;
const NAME = `สินค้าหลายลาย ${TAG}`;
const COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#0ea5e9', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];
let token = '';
let productId = '';

const png = async (i: number) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="${COLORS[i]}"/></svg>`)).png().toBuffer();

test.beforeAll(async () => {
  token = await apiLogin(ADMIN);
  const images = [];
  for (let i = 0; i < 3; i++) images.push({ dataUrl: `data:image/png;base64,${(await png(i)).toString('base64')}`, name: `ลาย ${i + 1}.png`, isCover: i === 0 });
  productId = (await api<{ id: string }>('POST', '/products', token, { name: NAME, basePrice: 50, priceLevel1: 50, unit: 'ชิ้น', images })).id;
});

async function openForm(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  const row = page.locator('[data-row-nav]').filter({ hasText: NAME });
  await expect(row).toHaveCount(1);
  await row.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  await expect(form).toBeVisible();
  return form;
}

const shown = async (form: Locator) => form.getByTestId('product-image-tile').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-index'))));

test('3 frames as before; "เพิ่มรูป" up to 8; more than 3 = ‹ › arrows; saved in order; 3 window sizes', async ({ page }) => {
  const form = await openForm(page);
  const strip = form.getByTestId('product-images-strip');
  // 3 photos: the 3 frames, no arrows; the add button next to the count
  await expect(form).toContainText('3 / 8 รูป');
  expect(await shown(form)).toEqual([0, 1, 2]);
  await expect(form.getByTestId('product-images-next')).toHaveCount(0);
  const add = form.getByTestId('product-images-add');
  await expect(add).toBeEnabled();

  // add 4 more through the button (file picker): the window moves to the newest
  const files = [];
  for (let i = 3; i < 7; i++) files.push({ name: `ลาย ${i + 1}.png`, mimeType: 'image/png', buffer: await png(i) });
  const chooser = page.waitForEvent('filechooser');
  await add.click();
  await (await chooser).setFiles(files);
  await expect(form).toContainText('7 / 8 รูป');
  await expect(strip.locator('> *')).toHaveCount(3); // never more than 3 frames
  expect(await shown(form)).toEqual([5, 6]);
  await expect(form.getByTestId('product-images-add-tile')).toBeVisible(); // 8th frame = add
  await expect(form.getByTestId('product-images-range')).toContainText('รูปที่ 6–7 จาก 7');

  // ‹ / › move one frame; disabled at the ends; keyboard works (Enter on an arrow does not save the form)
  const prev = form.getByTestId('product-images-prev');
  const next = form.getByTestId('product-images-next');
  await expect(next).toBeDisabled();
  await prev.focus();
  await page.keyboard.press('Enter');
  await expect(form).toBeVisible();
  expect(await shown(form)).toEqual([4, 5, 6]);
  for (let i = 0; i < 4; i++) await prev.click();
  expect(await shown(form)).toEqual([0, 1, 2]);
  await expect(prev).toBeDisabled();
  await next.click();
  expect(await shown(form)).toEqual([1, 2, 3]);

  // the 3 sizes: arrows and frames inside the window, 8 px between buttons, no sideways scroll
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await strip.scrollIntoViewIfNeeded();
    const [p, st, n] = [await prev.boundingBox(), await strip.boundingBox(), await next.boundingBox()];
    expect(st!.x - (p!.x + p!.width), `${s.width} ‹ gap`).toBeGreaterThanOrEqual(8);
    expect(n!.x - (st!.x + st!.width), `${s.width} › gap`).toBeGreaterThanOrEqual(8);
    expect(n!.x + n!.width, `${s.width}`).toBeLessThanOrEqual(s.width - 16);
    expect({ s, overflow: await horizontalOverflow(page) }).toEqual({ s, overflow: [] });
  }

  // 2 more files for 1 free place: the first is taken, then the add button is off
  const chooser2 = page.waitForEvent('filechooser');
  await add.click();
  await (await chooser2).setFiles([{ name: 'ลาย 8.png', mimeType: 'image/png', buffer: await png(7) }, { name: 'ลาย 9.png', mimeType: 'image/png', buffer: await png(0) }]);
  await expect(form).toContainText('8 / 8 รูป');
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'สูงสุด 8 รูป' }).first()).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(form.getByTestId('product-images-add-tile')).toHaveCount(0);
  expect(await shown(form)).toEqual([5, 6, 7]);

  await form.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect(form).toBeHidden();
  const saved = await api<{ images: { name: string; isCover: boolean }[] }>('GET', `/products/${productId}`, token);
  expect(saved.images.map((i) => i.name)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((i) => `ลาย ${i}.png`));
  expect(saved.images.filter((i) => i.isCover).map((i) => i.name)).toEqual(['ลาย 1.png']);
});
