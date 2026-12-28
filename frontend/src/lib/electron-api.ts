/**
 * Bridge the Electron desktop app exposes as `window.electronAPI` (desktop/preload.js).
 * Only the calls the web app uses are listed; every one may be missing in older app versions.
 */
/** What printSilent resolves with (fields may be missing in older app versions). */
export interface ElectronPrintResult {
  success?: boolean;
  printer?: string;
  mode?: string;
  failureReason?: string;
  error?: string;
}

export interface ElectronAPI {
  isDesktop?: boolean;
  /** print features of this app version (missing before the label route: treat as none) */
  printCapabilities?: { labelPages?: number; a4Pdf?: number };
  /** desktop app version (1.2.3+) */
  getAppVersion?: () => Promise<string>;
  saveConfig?: (config: { printerName?: string; kickMethod?: string }) => Promise<unknown>;
  kickDrawer?: (options: { printerName?: string; method?: string }) => Promise<{ success?: boolean; printer?: string; output?: string; error?: string } | null>;
  /** desktop 2026-12-05+: the page does not have the keyboard; the app gives it back when that is its to repair */
  ensurePageFocus?: () => Promise<'none' | 'contents' | 'window'>;
  /** desktop 2026-12-10+: put a PNG (data:image/png;base64 URL) on the system clipboard; false = not an image */
  copyImage?: (dataUrl: string) => Promise<boolean>;
  /** desktop 2026-12-28+: A4 print HTML -> a PDF with real text (desktop/a4-pdf.js; docs/a4-pdf-sharp-text.md) */
  a4Pdf?: (options: { html: string }) => Promise<{ success?: boolean; pdf?: Uint8Array; error?: string } | null>;
  getPrinters?: () => Promise<Array<{ name: string; displayName?: string; isDefault?: boolean }>>;
  printSilent?: (options: {
    html: string;
    printerName?: string;
    showDialog?: boolean;
    format?: string;
    /** format 'label' only (printCapabilities.labelPages >= 1) */
    label?: { widthMm: number; heightMm: number; dpi?: number; render?: 'image' | 'vector' };
  }) => Promise<unknown>;
}

/** The desktop bridge, or undefined in a normal browser / during SSR. */
export function getElectronAPI(): ElectronAPI | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { electronAPI?: ElectronAPI }).electronAPI;
}
