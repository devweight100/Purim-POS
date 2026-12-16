import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner (2026-12-16): "a button that backs up ALL data, and a restore button for lost data or moving the server PC;
 * everything must come back" (docs/full-backup-restore.md).
 * ตั้งค่า > ระบบ: สำรองข้อมูลทั้งหมด downloads one .purimbak file; กู้คืนจากไฟล์... uploads it (in pieces), shows what
 * it holds, needs the admin's password and a ticked warning, then shows every step until the data is back.
 * Last spec on purpose: it replaces the shared e2e database with the copy it has just made.
 * Needs pg_dump / pg_restore / psql: local ones (PG_TOOLS=local) or inside the database container (POSTGRES_CONTAINER,
 * as CI sets — the same way the shop server runs them).
 */
test.skip(
  (process.env.PG_TOOLS || '').toLowerCase() !== 'local' && !process.env.POSTGRES_CONTAINER,
  'needs PG_TOOLS=local or POSTGRES_CONTAINER (pg_dump / pg_restore / psql)',
);
test.setTimeout(240_000);

test('full backup to a file, then restore it from that file through the dialog', async ({ page }) => {
  const token = await apiLogin(ADMIN);
  const before = `หมวดก่อนสำรอง-e2e-${Date.now()}`;
  const after = `หมวดหลังสำรอง-e2e-${Date.now()}`;
  await api('POST', '/categories', token, { name: before });

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/settings?tab=system');
  await expect(page.getByTestId('full-backup-box')).toBeVisible();

  // 1. one click: the file is made on the server and saved on this computer
  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByTestId('full-backup-button').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^purim-full-.*\.purimbak$/);
  const saved = path.join(os.tmpdir(), `e2e-${download.suggestedFilename()}`);
  await download.saveAs(saved);
  expect(fs.statSync(saved).size).toBeGreaterThan(1000);

  // 2. the data changes after the backup
  await api('POST', '/categories', token, { name: after });
  const cats = await api<{ name: string }[] | { data: { name: string }[] }>('GET', '/categories', token);
  const names = (Array.isArray(cats) ? cats : cats.data).map((c) => c.name);
  expect(names).toContain(after);

  // 3. restore from the downloaded file
  await page.getByTestId('restore-file-input').setInputFiles(saved);
  const dialog = page.getByTestId('restore-dialog');
  await expect(dialog.getByTestId('restore-info')).toContainText('ไฟล์สำรองข้อมูลทั้งหมด', { timeout: 60_000 });
  const startBtn = dialog.getByTestId('restore-start');
  const password = dialog.locator('#restore-password');
  await expect(password).toBeFocused();
  await expect(startBtn).toBeDisabled();
  await password.fill(ADMIN.password);
  await password.press('Enter'); // warning not ticked yet: nothing starts
  await expect(dialog.getByTestId('restore-progress')).toHaveCount(0);
  await dialog.getByTestId('restore-agree').check();
  await password.fill('wrong-password');
  await password.press('Enter');
  await expect(dialog).toContainText('รหัสผ่านไม่ถูกต้อง');
  await password.fill(ADMIN.password);
  await password.press('Enter');
  await expect(dialog.getByTestId('restore-progress')).toBeVisible();
  await expect(dialog.getByTestId('restore-done')).toBeVisible({ timeout: 180_000 });
  await expect(dialog).toContainText('สำรองข้อมูลปัจจุบันไว้ก่อน');
  await dialog.getByRole('button', { name: 'เข้าสู่ระบบใหม่' }).click();
  await expect(page).toHaveURL(/\/login/);

  // 4. the data is the backup's again
  const token2 = await apiLogin(ADMIN);
  const cats2 = await api<{ name: string }[] | { data: { name: string }[] }>('GET', '/categories', token2);
  const names2 = (Array.isArray(cats2) ? cats2 : cats2.data).map((c) => c.name);
  expect(names2).toContain(before);
  expect(names2).not.toContain(after);
  // the state before the restore was kept as a backup
  const files = await api<{ fileName: string }[]>('GET', '/server-control/backups', token2);
  expect(files.some((f) => /-before-restore\.purimbak$/.test(f.fileName))).toBe(true);
  fs.rmSync(saved, { force: true });
});
