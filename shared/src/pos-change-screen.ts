/**
 * How long the POS "ชำระเงินสำเร็จ / เงินทอน" screen stays before it closes by itself (shop setting
 * `posChangeScreenSeconds`, docs/pos-switch-drawer-member-change.md). 0 = it never closes by itself (Enter / Esc /
 * the next scan closes it). Default 5 s = the screen before the setting existed.
 */
export const POS_CHANGE_SCREEN_DEFAULT_SECONDS = 5;
export const POS_CHANGE_SCREEN_MAX_SECONDS = 120;
/** the choices offered in ตั้งค่า > การขายและใบเสร็จ (0 = ไม่ปิดเอง) */
export const POS_CHANGE_SCREEN_CHOICES = [3, 5, 10, 15, 20, 30, 60, 0] as const;

/** A stored / typed value -> whole seconds 0..120; anything else -> the default. */
export function normalizeChangeScreenSeconds(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isInteger(n) || n < 0 || n > POS_CHANGE_SCREEN_MAX_SECONDS) return POS_CHANGE_SCREEN_DEFAULT_SECONDS;
  return n;
}

/** Thai label of a choice */
export function changeScreenLabel(seconds: number): string {
  return seconds === 0 ? 'ไม่ปิดเอง (กด Enter / Esc หรือสแกนบิลถัดไป)' : `${seconds} วินาที`;
}
