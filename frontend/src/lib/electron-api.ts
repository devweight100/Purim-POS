import type { DisplayEvent, DisplaySnapshot } from '@/lib/customer-display/protocol';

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
  /** 'android' = the Android WebView app (also isDesktop: true); missing = the Windows Electron app */
  platform?: 'windows' | 'android';
  /** second screen of the Android app; missing everywhere else */
  customerDisplay?: {
    /** a secondary display is attached */
    available: () => boolean;
    /** fire-and-forget: latest cashier state for the customer screen */
    publish: (snapshot: DisplaySnapshot) => void;
    /** fire-and-forget: customer screen -> cashier */
    send: (event: DisplayEvent) => void;
    /** events coming back from the other screen; returns the unsubscribe function */
    onEvent: (cb: (e: unknown) => void) => () => void;
  };
  /** print features of this app version (missing before the label route: treat as none) */
  printCapabilities?: { labelPages?: number };
  /** desktop app version (1.2.3+) */
  getAppVersion?: () => Promise<string>;
  saveConfig?: (config: { printerName?: string; kickMethod?: string }) => Promise<unknown>;
  kickDrawer?: (options: { printerName?: string; method?: string }) => Promise<{ success?: boolean; printer?: string; output?: string; error?: string } | null>;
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

/** True inside the Android WebView app. */
export function isAndroidApp(): boolean {
  return getElectronAPI()?.platform === 'android';
}

/** The Android customer-display bridge, or undefined everywhere else. */
export function getCustomerDisplay(): ElectronAPI['customerDisplay'] | undefined {
  return getElectronAPI()?.customerDisplay;
}
