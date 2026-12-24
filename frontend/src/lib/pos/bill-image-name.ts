/** "bill-<yyyymmdd>-<hhmm>-<picture number>.png", Bangkok time (UTC+7, no daylight saving). ASCII only: Chromium saves a download with
 *  Thai letters in its name as "download". */
export function billImageFileName(page: number, at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const bkk = new Date(at.getTime() + 7 * 3600_000);
  return `bill-${bkk.getUTCFullYear()}${p(bkk.getUTCMonth() + 1)}${p(bkk.getUTCDate())}-${p(bkk.getUTCHours())}${p(bkk.getUTCMinutes())}-${page}.png`;
}
