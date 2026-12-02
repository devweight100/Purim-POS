'use client';

export type LabelBlockId = 'header' | 'name' | 'barcode' | 'prices';
export type LabelAlign = 'left' | 'center' | 'right';
export type BarcodeCodeSource = 'BARCODE' | 'SKU';
export type WholesalePriceSource = 'PRICE_LEVEL' | 'QTY_STEPS' | 'BOTH';

export interface BarcodeLabelPreset {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
  columns: 1 | 2 | 3;
  gapMm: number;
  paddingMm: number;
}

export const BARCODE_LABEL_PRESETS: BarcodeLabelPreset[] = [
  { id: '32x25x3', label: '32 × 25 มม. (3 ดวง/แถว · ES-9920 ยอดนิยม)', widthMm: 32, heightMm: 25, columns: 3, gapMm: 2, paddingMm: 1.2 },
  { id: '50x25x2', label: '50 × 25 มม. (2 ดวง/แถว)', widthMm: 50, heightMm: 25, columns: 2, gapMm: 2, paddingMm: 1.5 },
  { id: '50x30x1', label: '50 × 30 มม. (1 ดวง/แถว)', widthMm: 50, heightMm: 30, columns: 1, gapMm: 0, paddingMm: 1.8 },
  { id: '40x30x1', label: '40 × 30 มม. (1 ดวง/แถว)', widthMm: 40, heightMm: 30, columns: 1, gapMm: 0, paddingMm: 1.5 },
  { id: '60x40x1', label: '60 × 40 มม. (1 ดวง/แถว · ป้ายใหญ่)', widthMm: 60, heightMm: 40, columns: 1, gapMm: 0, paddingMm: 2.2 },
];

export interface BarcodeLabelConfig {
  widthMm: number;
  heightMm: number;
  columns: 1 | 2 | 3;
  gapMm: number;
  paddingMm: number;

  defaultCodeSource: BarcodeCodeSource;
  blockOrder: LabelBlockId[];

  showHeader: boolean;
  headerText: string;
  headerFontSize: number;
  headerAlign: LabelAlign;

  showName: boolean;
  nameFontSize: number;
  nameMaxLines: 1 | 2;
  nameBold: boolean;
  nameAlign: LabelAlign;

  showBarcode: boolean;
  barcodeHeightPx: number;
  barcodeModuleWidth: number;
  showBarcodeText: boolean;
  barcodeTextFontSize: number;

  showRetailPrice: boolean;
  retailPrefix: string;
  retailFontSize: number;
  showUnitOnPrice: boolean;
  showDecimals: boolean;

  showWholesalePrice: boolean;
  wholesaleSource: WholesalePriceSource;
  wholesalePriceLevel: 2 | 3 | 4 | 5;
  wholesalePrefix: string;
  wholesaleFontSize: number;

  pricesInline: boolean;
  priceAlign: LabelAlign;
  printerName: string;
}

export const BARCODE_LABEL_STORAGE_KEY = 'purim_barcode_label_config_v1';

export const DEFAULT_BARCODE_LABEL_CONFIG: BarcodeLabelConfig = {
  widthMm: 32,
  heightMm: 25,
  columns: 3,
  gapMm: 2,
  paddingMm: 1.2,

  defaultCodeSource: 'BARCODE',
  blockOrder: ['name', 'barcode', 'prices', 'header'],

  showHeader: false,
  headerText: '',
  headerFontSize: 8,
  headerAlign: 'center',

  showName: true,
  nameFontSize: 9,
  nameMaxLines: 1,
  nameBold: true,
  nameAlign: 'center',

  showBarcode: true,
  barcodeHeightPx: 26,
  barcodeModuleWidth: 1.3,
  showBarcodeText: true,
  barcodeTextFontSize: 8,

  showRetailPrice: true,
  retailPrefix: 'ปลีก ',
  retailFontSize: 10,
  showUnitOnPrice: false,
  showDecimals: false,

  showWholesalePrice: true,
  wholesaleSource: 'PRICE_LEVEL',
  wholesalePriceLevel: 2,
  wholesalePrefix: 'ส่ง ',
  wholesaleFontSize: 9,

  pricesInline: true,
  priceAlign: 'center',
  printerName: '',
};

export interface LabelUnitChoice {
  key: string;
  unitName: string;
  multiplier: number;
  barcodes: string[];
  priceLevel1: number;
  priceLevel2: number | null;
  priceLevel3: number | null;
  priceLevel4: number | null;
  priceLevel5: number | null;
}

export interface LabelWholesaleTier {
  minQuantity: number;
  unitPrice: number;
}

export interface LabelProductCandidate {
  id: string;
  name: string;
  sku: string;
  unit: string;
  units: LabelUnitChoice[];
  wholesalePrices: LabelWholesaleTier[];
}

export interface LabelQueueItem {
  queueId: string;
  product: LabelProductCandidate;
  unitKey: string;
  codeSource: BarcodeCodeSource;
  selectedBarcode: string;
  copies: number;
}

export interface ResolvedStickerData {
  productName: string;
  unitName: string;
  codeValue: string;
  retailPrice: number;
  wholesaleLevelPrice: number | null;
  wholesaleSteps: LabelWholesaleTier[];
}

export function loadBarcodeLabelConfig(): BarcodeLabelConfig {
  if (typeof window === 'undefined') return DEFAULT_BARCODE_LABEL_CONFIG;
  try {
    const raw = window.localStorage.getItem(BARCODE_LABEL_STORAGE_KEY);
    if (!raw) return DEFAULT_BARCODE_LABEL_CONFIG;
    const parsed = JSON.parse(raw) as Partial<BarcodeLabelConfig>;
    const validBlocks: LabelBlockId[] = ['header', 'name', 'barcode', 'prices'];
    const order = Array.isArray(parsed.blockOrder)
      ? parsed.blockOrder.filter((b): b is LabelBlockId => validBlocks.includes(b as LabelBlockId))
      : [];
    for (const b of validBlocks) {
      if (!order.includes(b)) order.push(b);
    }
    return {
      ...DEFAULT_BARCODE_LABEL_CONFIG,
      ...parsed,
      columns: parsed.columns === 1 || parsed.columns === 2 || parsed.columns === 3 ? parsed.columns : DEFAULT_BARCODE_LABEL_CONFIG.columns,
      widthMm: Math.min(120, Math.max(18, Number(parsed.widthMm) || DEFAULT_BARCODE_LABEL_CONFIG.widthMm)),
      heightMm: Math.min(150, Math.max(12, Number(parsed.heightMm) || DEFAULT_BARCODE_LABEL_CONFIG.heightMm)),
      gapMm: Math.min(15, Math.max(0, Number(parsed.gapMm ?? DEFAULT_BARCODE_LABEL_CONFIG.gapMm))),
      paddingMm: Math.min(10, Math.max(0.5, Number(parsed.paddingMm ?? DEFAULT_BARCODE_LABEL_CONFIG.paddingMm))),
      blockOrder: order,
    };
  } catch {
    return DEFAULT_BARCODE_LABEL_CONFIG;
  }
}

export function saveBarcodeLabelConfig(config: BarcodeLabelConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BARCODE_LABEL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage quota errors
  }
}

export function formatStickerMoney(amount: number, showDecimals: boolean): string {
  const n = Number(amount) || 0;
  const hasSatang = Math.abs(Math.round(n * 100) % 100) > 0;
  const digits = showDecimals || hasSatang ? 2 : 0;
  return `฿${n.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function resolveStickerData(item: LabelQueueItem): ResolvedStickerData {
  const unit = item.product.units.find((u) => u.key === item.unitKey) || item.product.units[0];
  const codeValue =
    item.codeSource === 'SKU'
      ? item.product.sku
      : item.selectedBarcode || unit?.barcodes[0] || item.product.sku;
  return {
    productName: item.product.name,
    unitName: unit?.unitName || item.product.unit || 'ชิ้น',
    codeValue: (codeValue || item.product.sku || '').trim(),
    retailPrice: unit?.priceLevel1 ?? 0,
    wholesaleLevelPrice: null, // resolved dynamically per config.wholesalePriceLevel
    wholesaleSteps: unit?.multiplier === 1 ? item.product.wholesalePrices : [],
  };
}

export function pickWholesaleLevelPrice(unit: LabelUnitChoice | undefined, level: 2 | 3 | 4 | 5): number | null {
  if (!unit) return null;
  if (level === 2) return unit.priceLevel2;
  if (level === 3) return unit.priceLevel3;
  if (level === 4) return unit.priceLevel4;
  return unit.priceLevel5;
}
