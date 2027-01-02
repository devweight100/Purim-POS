import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-02 (docs/member-address-map-link.md): "ในหน้าเพิ่มสมาชิกด่วน ให้มีช่องสำหรับที่อยู่ และ url location ด้วย
 * จะเอาไว้ใส่ลิงค์ google map". POS quick member form: address + Google Maps link, saved on the member; a text that is not
 * a link is refused with the reason; the back office shows the address and opens the map; the member form edits it.
 */
const TAG = String(Date.now()).slice(-6);
const NAME = `ลูกค้าแผนที่ ${TAG}`;
const PHONE = `086${TAG}1`;
const MAP = `https://maps.app.goo.gl/Map${TAG}`;
let admin = '';

type Row = { id: string; name: string; address: string | null; mapUrl?: string | null };
const findMember = async () => (await api<Row[]>('GET', `/customers?search=${encodeURIComponent(PHONE)}`, admin)).find((c) => c.name === NAME);

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).or(page.getByTestId('pos-start-dialog')).first().waitFor();
  if (await dlg.isVisible()) {
    const total = dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(dlg).toBeHidden();
  }
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
});

test('POS quick member: address + Google Maps link saved; not a link = refused; back office opens the map', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  await page.keyboard.press('Control+m');
  const dlg = page.getByRole('dialog').filter({ hasText: 'เลือกลูกค้า' });
  await dlg.getByRole('button', { name: 'เพิ่มด่วน' }).click();
  await dlg.getByPlaceholder('เช่น คุณสมศรี / บริษัท ปุริม จำกัด').fill(NAME);
  await dlg.getByPlaceholder('เช่น 081-999-8888').fill(PHONE);
  await expect(dlg.getByLabel('ที่อยู่ (ถ้ามี)')).toBeVisible();
  await dlg.getByLabel('ที่อยู่ (ถ้ามี)').fill('55/1 ซอยแผนที่ ตำบลทดสอบ');
  const map = dlg.getByLabel('ลิงก์แผนที่ (Google Maps)');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await map.scrollIntoViewIfNeeded();
    await expect(map).toBeInViewport();
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // a text that is not a link: the reason, nothing saved
  await map.fill('หลังวัด ซอย 5');
  await map.press('Enter');
  await expect(page.getByText('ลิงก์แผนที่ต้องขึ้นต้นด้วย https://')).toBeVisible();
  expect(await findMember()).toBeUndefined();

  // the link pasted with text around it (Google Maps share text): Enter saves the member with the link only
  await map.fill(`บ้านลูกค้า ${MAP}`);
  await map.press('Enter');
  await expect(page.getByText(`เพิ่มลูกค้า "${NAME}" สำเร็จ`)).toBeVisible();
  await expect.poll(async () => (await findMember())?.mapUrl ?? null).toBe(MAP);
  expect((await findMember())?.address).toBe('55/1 ซอยแผนที่ ตำบลทดสอบ');

  // back office: the details show the address and open the map; the form edits the link
  await page.goto('/customers');
  await page.getByPlaceholder(/ค้นหาชื่อ, เบอร์โทร/).fill(PHONE);
  await page.getByRole('button', { name: `ดูข้อมูล ${NAME}` }).click();
  await expect(page.getByTestId('member-delivery-address')).toContainText('55/1 ซอยแผนที่ ตำบลทดสอบ');
  const link = page.getByTestId('member-map-link');
  await expect(link).toHaveAttribute('href', MAP);
  await expect(link).toHaveAttribute('target', '_blank');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: `แก้ไข ${NAME}` }).click();
  const field = page.getByTestId('member-map-url');
  await expect(field).toHaveValue(MAP);
  await field.fill('');
  await page.getByRole('button', { name: /บันทึกข้อมูลสมาชิก/ }).click();
  await expect.poll(async () => (await findMember())?.mapUrl ?? null).toBeNull();
});
