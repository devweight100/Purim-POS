import JsBarcode from 'jsbarcode';
import type { ProductRecord } from '@/components/products/types';
import { computeMultipliers, getBaseProductBarcodes, getProductPackagingUnits } from '@/components/products/product-helpers';

export type BarcodeSourceMode = 'BARCODE' | 'SKU';
export type WholesalePriceSource = 'PRICE_LEVEL' | 'QTY_STEPS' | 'BOTH';
export type LabelBlockId = 'header' | 'name' | 'barcode' | 'prices';
export type TextAlignMode = 'left' | 'center' | 'right';

export interface StickerRollPreset {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
  columns: 1 | 2 | 3;
  gapMm: number;
  paddingMm: number;
}

export const STICKER_PRESETS: StickerRollPreset[] = [
  { id: '32x25x3', label: '32 × 25 มม. (3 ดวง/แถว · ES-9920 ยอดนิยม)', widthMm: 32, heightMm: 25, columns: 3, gapMm: 2, paddingMm: 1.2 },
  { id: '50x30x1', label: '50 × 30 มม. (1 ดวง/แถว)', widthMm: 50, heightMm: 30, columns: 1, gapMm: 0, paddingMm: 2 },
  { id: '40x30x1', label: '40 × 30 มม. (1 ดวง/แถว)', widthMm: 40, heightMm: 30, columns: 1, gapMm: 0, paddingMm: 1.5 },
  { id: '50x25x2', label: '50 × 25 มม. (2 ดวง/แถว)', widthMm: 50, heightMm: 25, columns: 2, gapMm: 2, paddingMm: 1.5 },
  { id: '60x40x1', label: '60 × 40 มม. (1 ดวง/แถว · ป้ายใหญ่)', widthMm: 60, heightMm: 40, columns: 1, gapMm: 0, paddingMm: 2.5 },
];

export interface BarcodeLabelConfig {
  presetId: string;
  widthMm: number;
  heightMm: number;
  columns: 1 | 2 | 3;
  gapMm: number;
  paddingMm: number;

  defaultCodeSource: BarcodeSourceMode;

  blockOrder: LabelBlockId[];

  // 1. Header / Store Name
  showHeader: boolean;
  headerText: string;
  headerFontSize: number;
  headerAlign: TextAlignMode;

  // 2. Product Name
  showName: boolean;
  nameFontSize: number;
  nameMaxLines: 1 | 2;
  nameBold: boolean;
  nameAlign: TextAlignMode;
  showUnitInName: boolean;

  // 3. Barcode
  showBarcode: boolean;
  barcodeHeightPx: number;
  barcodeBarWidth: number;
  showBarcodeText: boolean;
  barcodeTextFontSize: number;

  // 4. Retail & Wholesale Prices
  showRetailPrice: boolean;
  retailPrefix: string;
  retailFontSize: number;
  showWholesalePrice: boolean;
  wholesalePrefix: string;
  wholesaleSource: WholesalePriceSource;
  wholesalePriceLevel: 2 | 3 | 4 | 5;
  wholesaleFontSize: number;
  priceDecimals: boolean;
  pricesInline: boolean;
  priceAlign: TextAlignMode;
}

export const DEFAULT_BARCODE_LABEL_CONFIG: BarcodeLabelConfig = {
  presetId: '50x30x1',
  widthMm: 50,
  heightMm: 30,
  columns: 1,
  gapMm: 2,
  paddingMm: 1.8,

  defaultCodeSource: 'BARCODE',

  blockOrder: ['name', 'barcode', 'prices', 'header'],

  showHeader: false,
  headerText: '',
  headerFontSize: 8,
  headerAlign: 'center',

  showName: true,
  nameFontSize: 10,
  nameMaxLines: 1,
  nameBold: true,
  nameAlign: 'center',
  showUnitInName: true,

  showBarcode: true,
  barcodeHeightPx: 24,
  barcodeBarWidth: 1.4,
  showBarcodeText: true,
  barcodeTextFontSize: 8.5,

  showRetailPrice: true,
  retailPrefix: 'ปลีก',
  retailFontSize: 12,
  showWholesalePrice: true,
  wholesalePrefix: 'ส่ง',
  wholesaleSource: 'BOTH',
  wholesalePriceLevel: 2,
  wholesaleFontSize: 9.5,
  priceDecimals: false,
  pricesInline: true,
  priceAlign: 'center',
};

const CONFIG_STORAGE_KEY = 'purim_barcode_label_config_v1';
const PRINTER_STORAGE_KEY = 'purim_barcode_printer_name_v1';

export function loadBarcodeLabelConfig(): BarcodeLabelConfig {
  if (typeof window === 'undefined') return DEFAULT_BARCODE_LABEL_CONFIG;
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_BARCODE_LABEL_CONFIG;
    const parsed = JSON.parse(raw) as Partial<BarcodeLabelConfig>;
    const validBlocks: LabelBlockId[] = ['header', 'name', 'barcode', 'prices'];
    const order = Array.isArray(parsed.blockOrder)
      ? [
          ...parsed.blockOrder.filter((b): b is LabelBlockId => validBlocks.includes(b as LabelBlockId)),
          ...validBlocks.filter((b) => !parsed.blockOrder!.includes(b)),
        ]
      : DEFAULT_BARCODE_LABEL_CONFIG.blockOrder;
    return {
      ...DEFAULT_BARCODE_LABEL_CONFIG,
      ...parsed,
      blockOrder: Array.from(new Set(order)) as LabelBlockId[],
    };
  } catch {
    return DEFAULT_BARCODE_LABEL_CONFIG;
  }
}

export function saveBarcodeLabelConfig(cfg: BarcodeLabelConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota / private mode
  }
}

export function loadSavedBarcodePrinter(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(PRINTER_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveBarcodePrinter(name: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PRINTER_STORAGE_KEY, name);
  } catch {
    // Ignore
  }
}

export interface StickerUnitOption {
  unitKey: string; // 'base' | `pack-${idx}`
  unitName: string;
  factor: number;
  barcodes: string[];
  retailPrice: number;
  priceLevels: Record<2 | 3 | 4 | 5, number | null>;
}

export interface StickerQueueItem {
  queueId: string;
  product: ProductRecord;
  unitKey: string;
  codeSource: BarcodeSourceMode;
  selectedBarcode: string;
  copies: number;
}

export function getStickerUnitOptions(p: ProductRecord): StickerUnitOption[] {
  const baseUnitName = String(p.unit || 'ชิ้น').trim() || 'ชิ้น';
  const baseBarcodes = getBaseProductBarcodes(p);
  const numOrNull = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const baseRetail = Number(p.priceLevel1 ?? p.basePrice ?? p.price ?? 0) || 0;
  const options: StickerUnitOption[] = [
    {
      unitKey: 'base',
      unitName: baseUnitName,
      factor: 1,
      barcodes: baseBarcodes,
      retailPrice: baseRetail,
      priceLevels: {
        2: numOrNull(p.priceLevel2),
        3: numOrNull(p.priceLevel3),
        4: numOrNull(p.priceLevel4),
        5: numOrNull(p.priceLevel5),
      },
    },
  ];

  const pkgForms = getProductPackagingUnits(p);
  const mults = computeMultipliers(pkgForms);
  pkgForms.forEach((u, idx) => {
    if (!u.name.trim()) return;
    const factor = mults[idx] || 1;
    const packRetail = numOrNull(u.priceLevel1) ?? baseRetail * factor;
    options.push({
      unitKey: `pack-${idx}`,
      unitName: u.name.trim(),
      factor,
      barcodes: u.barcode.trim() ? [u.barcode.trim()] : [],
      retailPrice: packRetail,
      priceLevels: {
        2: numOrNull(u.priceLevel2),
        3: numOrNull(u.priceLevel3),
        4: numOrNull(u.priceLevel4),
        5: numOrNull(u.priceLevel5),
      },
    });
  });

  return options;
}

export function formatStickerMoney(amount: number, showDecimals: boolean): string {
  const n = Number(amount) || 0;
  const hasSatang = Math.abs(Math.round(n * 100) - Math.round(n) * 100) > 0;
  const digits = showDecimals || hasSatang ? 2 : 0;
  return `฿${n.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export interface ResolvedStickerData {
  headerText: string;
  productName: string;
  unitName: string;
  codeValue: string;
  codeMissing: boolean;
  retailText: string | null;
  wholesaleTexts: string[];
}

export function resolveStickerData(
  item: StickerQueueItem,
  cfg: BarcodeLabelConfig,
  storeName: string,
): ResolvedStickerData {
  const units = getStickerUnitOptions(item.product);
  const unit = units.find((u) => u.unitKey === item.unitKey) || units[0];
  const sku = String(item.product.sku || '').trim();
  const chosenBarcode = item.selectedBarcode.trim() || unit.barcodes[0] || '';
  const codeValue = item.codeSource === 'SKU' ? sku : chosenBarcode;

  const retailText = cfg.showRetailPrice
    ? `${cfg.retailPrefix.trim() ? `${cfg.retailPrefix.trim()} ` : ''}${formatStickerMoney(unit.retailPrice, cfg.priceDecimals)}`
    : null;

  const wholesaleTexts: string[] = [];
  if (cfg.showWholesalePrice) {
    const wantLevel = cfg.wholesaleSource === 'PRICE_LEVEL' || cfg.wholesaleSource === 'BOTH';
    const wantSteps = cfg.wholesaleSource === 'QTY_STEPS' || cfg.wholesaleSource === 'BOTH';
    const prefix = cfg.wholesalePrefix.trim();

    if (wantLevel) {
      const lvPrice = unit.priceLevels[cfg.wholesalePriceLevel];
      if (lvPrice !== null && lvPrice > 0) {
        wholesaleTexts.push(`${prefix ? `${prefix} ` : ''}${formatStickerMoney(lvPrice, cfg.priceDecimals)}`);
      }
    }

    if (wantSteps && unit.unitKey === 'base' && Array.isArray(item.product.wholesalePrices)) {
      const validSteps = item.product.wholesalePrices
        .map((s) => ({ minQ: Number(s.minQuantity) || 0, price: Number(s.unitPrice) || 0 }))
        .filter((s) => s.minQ > 0 && s.price > 0)
        .sort((a, b) => a.minQ - b.minQ);
      if (validSteps.length > 0) {
        // Fit cleanly on compact thermal labels (up to 2 tiers)
        for (const st of validSteps.slice(0, 2)) {
          wholesaleTexts.push(`${st.minQ}+ ${unit.unitName} ${formatStickerMoney(st.price, cfg.priceDecimals)}`);
        }
      }
    }
  }

  return {
    headerText: cfg.headerText.trim() || storeName || 'ร้านปุริม POS',
    productName: item.product.name || 'สินค้า',
    unitName: unit.unitName,
    codeValue,
    codeMissing: !codeValue,
    retailText,
    wholesaleTexts,
  };
}

/**
 * Generates crisp vector `<svg>` markup for CODE128 (or EAN13 when valid 13-digit checksum)
 * so both live preview and thermal driver output have razor-sharp 1-bit black bars.
 */
export function renderBarcodeSvgMarkup(
  value: string,
  opts: { barWidth: number; heightPx: number; showText: boolean; fontSize: number },
): string {
  if (typeof document === 'undefined' || !value.trim()) return '';
  const code = value.trim();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  try {
    JsBarcode(svg, code, {
      format: 'CODE128',
      width: Math.max(0.8, Math.min(3, opts.barWidth || 1.4)),
      height: Math.max(12, Math.min(90, opts.heightPx || 30)),
      displayValue: opts.showText,
      fontSize: Math.max(6, Math.min(20, opts.fontSize || 9)),
      font: 'monospace',
      fontOptions: 'bold',
      textMargin: 1.5,
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
    });
    svg.setAttribute('style', 'max-width:100%;height:auto;display:block;margin:0 auto;');
    return svg.outerHTML;
  } catch {
    return '';
  }
}
