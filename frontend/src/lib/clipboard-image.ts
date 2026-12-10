/**
 * Copy a PNG to the clipboard (docs/pos-bill-image.md):
 * 1. the desktop app (2026-12-10+) copies it itself: client PCs open the server over plain http://<LAN IP>, where the
 *    browser has no image clipboard;
 * 2. a secure page (the server PC on localhost, a phone over https) uses the browser clipboard; the blob is given as a
 *    promise so Safari keeps the click's permission while the image is still being drawn;
 * 3. otherwise (or if both refuse) the PNG is downloaded, so the cashier can still attach it.
 */
import { getElectronAPI } from './electron-api';

export type CopyImageResult = 'copied' | 'downloaded';

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Can this page put an image on the clipboard without downloading it? */
export function canCopyImage(): boolean {
  if (typeof window === 'undefined') return false;
  if (getElectronAPI()?.copyImage) return true;
  return window.isSecureContext && !!navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';
}

export async function copyImageToClipboard(png: Promise<Blob>, filename: string): Promise<CopyImageResult> {
  const desktop = getElectronAPI()?.copyImage;
  if (desktop) {
    try {
      if (await desktop(await blobToDataUrl(await png))) return 'copied';
    } catch {
      /* fall through */
    }
  } else if (window.isSecureContext && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      // call write() at once (still inside the click); the image arrives when it is drawn
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      return 'copied';
    } catch {
      /* permission refused / not supported: download instead */
    }
  }
  downloadBlob(await png, filename);
  return 'downloaded';
}
