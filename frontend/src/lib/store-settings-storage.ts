import { normalizeChangeScreenSeconds, POS_CHANGE_SCREEN_DEFAULT_SECONDS } from '@shared/pos-change-screen';
import { api } from './api';
import { setShopLoyaltyConfig } from './loyalty-rates';
import type { ApiStoreSettings } from './types';
import { normalizeReceiptOptions, type ReceiptOptions } from '@shared/receipt-options';
import { normDocNameMode, type DocNameMode } from '@shared/product-names';
import { levelNames, normalizeLevel, normalizeLevelCount, type PriceLevel } from '@shared/price-level';

export interface StoreSettings {
  storeName: string;
  branchName: string;
  taxId: string;
  storePhone: string;
  storeEmail: string;
  storeAddress: string;
  receiptHeader: string;
  receiptFooter: string;
  logoUrl?: string | null;
  qrImageUrl?: string | null;
  qrLabel?: string;
  /** LINE OA "add friend" link (https://lin.ee/...), QR on the iPad customer display idle screen */
  lineFriendUrl?: string | null;
  vatRate: number;
  /** the shop charges VAT on sales (prices VAT-inclusive); off = no VAT on bills/receipts */
  vatEnabled: boolean;
  /** one "low stock" level for every page (StoreSettings.lowStockThreshold, default 5) */
  lowStockThreshold?: number;
  /** drawer cash in/out above this needs a manager PIN (0 = always) */
  cashMovementApprovalLimit?: number | string; // Decimal column: the server sends it as a string
  /** dashboard: expenses / supplier bills due within this many days (1-90, default 7) */
  dashboardDueDays?: number;
  /** quantities may have up to 2 decimals (sell by metre / kg); off = whole units only */
  allowDecimalQty?: boolean;
  /** what slips / A4 documents show, every key filled (read it through lib/receipt-options getReceiptOptions) */
  receiptOptions?: ReceiptOptions;
  /** default product names on new supplier documents (PO / receiving / supplier returns): SHOP = ชื่อร้าน */
  supplierDocNameMode?: DocNameMode;
  /** POS: ask for the customer / price level when a new bill starts (ตั้งค่า > การขายและใบเสร็จ), default off */
  posAskCustomerAtStart?: boolean;
  /** POS: a walk-in bill at ราคา 2-5 needs the discount right (POS_DISCOUNT / manager), default off = every cashier */
  walkInLevelNeedsDiscount?: boolean;
  /** POS: open the member picker after every completed sale (docs/pos-member-picker.md), default off */
  posPickMemberAfterSale?: boolean;
  /** POS: seconds the success / change screen stays (0 = until Enter / Esc / next scan), default 5 */
  posChangeScreenSeconds?: number;
  /** names of the price levels (shop settings), read-only here; mirrored for the POS offline */
  levelNames?: Record<PriceLevel, string>;
  /** price levels the shop uses (some product has a price at it); 1 always */
  usedLevels?: PriceLevel[];
  /** how many price levels the screens show (ตั้งค่า > การขายและใบเสร็จ), 1-5, default 5 */
  priceLevelCount?: number;
}

/**
 * READ-ONLY OFFLINE CACHE of the server's store settings (receipt header, VAT, decimal qty…),
 * kept only so the POS and its receipts keep working when the network drops. It is overwritten
 * by every successful server response and never written by local edits.
 */
const STORAGE_KEY = 'pos_store_settings_v2';

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  storeName: 'ร้านปุริม ซุปเปอร์มาร์เก็ต',
  branchName: 'สำนักงานใหญ่',
  // No placeholder business data: a fallback must never print a fake tax id/address/phone.
  taxId: '',
  storePhone: '',
  storeEmail: '',
  storeAddress: '',
  receiptHeader: '',
  receiptFooter: 'ขอบคุณที่ใช้บริการ',
  logoUrl: null,
  vatRate: 7,
  vatEnabled: false,
  lowStockThreshold: 5,
  allowDecimalQty: false,
  receiptOptions: normalizeReceiptOptions(null),
  supplierDocNameMode: 'SHOP',
  posAskCustomerAtStart: false,
  walkInLevelNeedsDiscount: false,
  posPickMemberAfterSale: false,
  posChangeScreenSeconds: POS_CHANGE_SCREEN_DEFAULT_SECONDS,
};

export function loadStoreSettings(): StoreSettings {
  if (typeof window === 'undefined') return DEFAULT_STORE_SETTINGS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      // Fallback check for old mock or settings
      return DEFAULT_STORE_SETTINGS;
    }
    return { ...DEFAULT_STORE_SETTINGS, ...JSON.parse(raw) };
  } catch (err) {
    console.error('Failed to load store settings from localStorage:', err);
    return DEFAULT_STORE_SETTINGS;
  }
}

function normalizeStoreSettings(settings: Partial<StoreSettings> | ApiStoreSettings | null | undefined): StoreSettings {
  return {
    ...DEFAULT_STORE_SETTINGS,
    ...(settings || {}),
    vatRate: Number(settings?.vatRate ?? DEFAULT_STORE_SETTINGS.vatRate),
    vatEnabled: settings?.vatEnabled === true,
    allowDecimalQty: settings?.allowDecimalQty === true,
    receiptOptions: normalizeReceiptOptions(settings?.receiptOptions),
    supplierDocNameMode: normDocNameMode(settings?.supplierDocNameMode),
    posAskCustomerAtStart: settings?.posAskCustomerAtStart === true,
    walkInLevelNeedsDiscount: settings?.walkInLevelNeedsDiscount === true,
    posPickMemberAfterSale: settings?.posPickMemberAfterSale === true,
    posChangeScreenSeconds: normalizeChangeScreenSeconds(settings?.posChangeScreenSeconds),
    levelNames: levelNames(settings?.levelNames),
    priceLevelCount: normalizeLevelCount(settings?.priceLevelCount),
    usedLevels: Array.isArray(settings?.usedLevels)
      ? [...new Set([1, ...settings.usedLevels.map((l: unknown) => normalizeLevel(l))])].sort() as PriceLevel[]
      : [1, 2, 3],
    lowStockThreshold: Number.isFinite(Number(settings?.lowStockThreshold)) ? Number(settings?.lowStockThreshold) : 5,
  };
}

function mirrorStoreSettings(settings: StoreSettings) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('purim:store-settings', { detail: settings }));
  } catch (err) {
    console.error('Failed to mirror store settings to localStorage:', err);
  }
}

/** Store settings from the server (refreshes the offline cache). Throws when unreachable. */
export async function loadStoreSettingsFromBackend(): Promise<StoreSettings> {
  const raw = await api.settings.get();
  // shop-wide point rates for the POS points preview (lib/loyalty-rates.ts)
  setShopLoyaltyConfig(raw?.loyaltyConfig);
  const settings = normalizeStoreSettings(raw);
  mirrorStoreSettings(settings);
  return settings;
}

export async function saveStoreSettingsToBackend(settings: Partial<StoreSettings>): Promise<StoreSettings> {
  const updated = normalizeStoreSettings({
    ...loadStoreSettings(),
    ...settings,
  });

  try {
    const saved = normalizeStoreSettings(await api.settings.update(updated));
    mirrorStoreSettings(saved);
    return saved;
  } catch (err) {
    console.error('Failed to save store settings to backend:', err);
    throw err;
  }
}

/** Default "ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต" of a new supplier document (ตั้งค่า > สินค้าและสต็อก). */
export function defaultSupplierDocNameMode(): DocNameMode {
  return normDocNameMode(loadStoreSettings().supplierDocNameMode);
}

/** The store-wide low-stock level (products at or below it are "ใกล้หมด"). */
export function getLowStockThreshold(): number {
  const n = Number(loadStoreSettings().lowStockThreshold);
  return Number.isFinite(n) && n >= 0 ? n : 5;
}
