'use client';

import React, { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';
import {
  formatStickerMoney,
  pickWholesaleLevelPrice,
  type BarcodeLabelConfig,
  type LabelAlign,
  type LabelQueueItem,
  type LabelUnitChoice,
} from './barcode-label-types';

const MM_TO_PX = 96 / 25.4;

export interface StickerRenderModel {
  headerLine: string;
  productName: string;
  unitName: string;
  codeValue: string;
  retailText: string | null;
  wholesaleTexts: string[];
}

export function buildStickerModel(
  item: LabelQueueItem,
  config: BarcodeLabelConfig,
  fallbackStoreName: string,
): StickerRenderModel {
  const unit: LabelUnitChoice | undefined =
    item.product.units.find((u) => u.key === item.unitKey) || item.product.units[0];
  const unitName = unit?.unitName || item.product.unit || 'ชิ้น';
  const codeValue =
    item.codeSource === 'SKU'
      ? item.product.sku
      : (item.selectedBarcode || unit?.barcodes[0] || item.product.sku || '').trim();

  const unitSuffix = config.showUnitOnPrice && unitName ? `/${unitName}` : '';
  const retailAmount = unit?.priceLevel1 ?? 0;
  const retailText = config.showRetailPrice
    ? `${config.retailPrefix}${formatStickerMoney(retailAmount, config.showDecimals)}${unitSuffix}`
    : null;

  const wholesaleTexts: string[] = [];
  if (config.showWholesalePrice) {
    if (config.wholesaleSource === 'PRICE_LEVEL' || config.wholesaleSource === 'BOTH') {
      const lvlPrice = pickWholesaleLevelPrice(unit, config.wholesalePriceLevel);
      if (lvlPrice !== null && lvlPrice > 0) {
        wholesaleTexts.push(`${config.wholesalePrefix}${formatStickerMoney(lvlPrice, config.showDecimals)}${unitSuffix}`);
      }
    }
    if (config.wholesaleSource === 'QTY_STEPS' || config.wholesaleSource === 'BOTH') {
      const steps = unit?.multiplier === 1 ? item.product.wholesalePrices : [];
      for (const st of steps.slice(0, 2)) {
        if (st.minQuantity > 0 && st.unitPrice > 0) {
          wholesaleTexts.push(`${st.minQuantity}+ ${unitName} ${formatStickerMoney(st.unitPrice, config.showDecimals)}`);
        }
      }
    }
  }

  return {
    headerLine: (config.headerText || fallbackStoreName || '').trim(),
    productName: unit && unit.multiplier > 1 ? `${item.product.name} (${unitName})` : item.product.name,
    unitName,
    codeValue: codeValue || '0000',
    retailText,
    wholesaleTexts,
  };
}

function alignJustify(align: LabelAlign): string {
  if (align === 'left') return 'flex-start';
  if (align === 'right') return 'flex-end';
  return 'center';
}

function renderBarcodeSvgMarkup(
  value: string,
  moduleWidth: number,
  heightPx: number,
  showText: boolean,
  fontSize: number,
): string {
  if (typeof document === 'undefined' || !value) return '';
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, value, {
      format: 'CODE128',
      width: moduleWidth,
      height: heightPx,
      displayValue: showText,
      fontSize,
      font: 'monospace',
      fontOptions: 'bold',
      textMargin: 1.5,
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
    });
    svg.style.maxWidth = '100%';
    svg.style.height = 'auto';
    svg.style.display = 'block';
    return svg.outerHTML;
  } catch {
    return `<div style="font-family:monospace;font-size:${fontSize}px;font-weight:700;">${escapeHtml(value)}</div>`;
  }
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function BarcodeInlineSvg({
  value,
  moduleWidth,
  heightPx,
  showText,
  fontSize,
}: {
  value: string;
  moduleWidth: number;
  heightPx: number;
  showText: boolean;
  fontSize: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!svgRef.current || !value) return;
    try {
      JsBarcode(svgRef.current, value, {
        format: 'CODE128',
        width: moduleWidth,
        height: heightPx,
        displayValue: showText,
        fontSize,
        font: 'monospace',
        fontOptions: 'bold',
        textMargin: 1.5,
        margin: 0,
        background: '#ffffff',
        lineColor: '#000000',
      });
    } catch {
      // ignore transient invalid characters while typing
    }
  }, [value, moduleWidth, heightPx, showText, fontSize]);

  return (
    <div className="w-full flex justify-center overflow-hidden">
      <svg ref={svgRef} className="max-w-full h-auto block" />
    </div>
  );
}

/**
 * Real-time WYSIWYG single sticker card rendered at `scale` × physical 96-DPI millimeter dimensions.
 */
export function StickerCardPreview({
  model,
  config,
  scale = 1,
}: {
  model: StickerRenderModel;
  config: BarcodeLabelConfig;
  scale?: number;
}) {
  const widthPx = config.widthMm * MM_TO_PX;
  const heightPx = config.heightMm * MM_TO_PX;
  const padPx = config.paddingMm * MM_TO_PX;

  return (
    <div
      style={{
        width: `${widthPx * scale}px`,
        height: `${heightPx * scale}px`,
      }}
      className="relative shrink-0 bg-white rounded-[3px] shadow-xs ring-1 ring-slate-300 overflow-hidden select-none"
    >
      <div
        data-testid="sticker-preview-card"
        style={{
          width: `${widthPx}px`,
          height: `${heightPx}px`,
          padding: `${padPx}px`,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          color: '#000000',
          backgroundColor: '#ffffff',
        }}
        className="box-border flex flex-col justify-between overflow-hidden font-sans leading-tight"
      >
        {config.blockOrder.map((blockId) => {
          if (blockId === 'header') {
            if (!config.showHeader || !model.headerLine) return null;
            return (
              <div
                key="header"
                style={{
                  fontSize: `${config.headerFontSize}px`,
                  textAlign: config.headerAlign,
                }}
                className="font-semibold truncate shrink-0"
              >
                {model.headerLine}
              </div>
            );
          }

          if (blockId === 'name') {
            if (!config.showName) return null;
            return (
              <div
                key="name"
                style={{
                  fontSize: `${config.nameFontSize}px`,
                  fontWeight: config.nameBold ? 700 : 500,
                  textAlign: config.nameAlign,
                  display: '-webkit-box',
                  WebkitLineClamp: config.nameMaxLines,
                  WebkitBoxOrient: 'vertical',
                }}
                className="overflow-hidden break-words leading-[1.15] shrink-0"
              >
                {model.productName}
              </div>
            );
          }

          if (blockId === 'barcode') {
            if (!config.showBarcode) return null;
            return (
              <div key="barcode" className="my-auto py-0.5 flex items-center justify-center overflow-hidden min-h-0">
                <BarcodeInlineSvg
                  value={model.codeValue}
                  moduleWidth={config.barcodeModuleWidth}
                  heightPx={config.barcodeHeightPx}
                  showText={config.showBarcodeText}
                  fontSize={config.barcodeTextFontSize}
                />
              </div>
            );
          }

          if (blockId === 'prices') {
            const hasRetail = Boolean(model.retailText);
            const hasWholesale = model.wholesaleTexts.length > 0;
            if (!hasRetail && !hasWholesale) return null;

            if (config.pricesInline && hasRetail && hasWholesale && model.wholesaleTexts.length === 1) {
              return (
                <div
                  key="prices"
                  className="flex items-baseline justify-between gap-1 shrink-0 whitespace-nowrap overflow-hidden"
                >
                  <span style={{ fontSize: `${config.retailFontSize}px` }} className="font-extrabold tabular-nums truncate">
                    {model.retailText}
                  </span>
                  <span style={{ fontSize: `${config.wholesaleFontSize}px` }} className="font-bold tabular-nums truncate">
                    {model.wholesaleTexts[0]}
                  </span>
                </div>
              );
            }

            return (
              <div
                key="prices"
                style={{ textAlign: config.priceAlign }}
                className="shrink-0 space-y-0.5 leading-tight overflow-hidden"
              >
                {hasRetail && (
                  <div
                    style={{
                      fontSize: `${config.retailFontSize}px`,
                      justifyContent: alignJustify(config.priceAlign),
                    }}
                    className="font-extrabold tabular-nums truncate flex"
                  >
                    {model.retailText}
                  </div>
                )}
                {model.wholesaleTexts.map((wt, idx) => (
                  <div
                    key={idx}
                    style={{
                      fontSize: `${config.wholesaleFontSize}px`,
                      justifyContent: alignJustify(config.priceAlign),
                    }}
                    className="font-bold tabular-nums truncate flex"
                  >
                    {wt}
                  </div>
                ))}
              </div>
            );
          }

          return null;
        })}
      </div>
    </div>
  );
}

/**
 * Generates pure static HTML (no <script> tags, inline vector SVGs) sized to the exact sticker row
 * dimensions (`rowWidthMm × heightMm`) for thermal barcode printers like ES-9920 via Electron driver or browser print.
 */
export function buildThermalStickerPrintHtml(
  models: StickerRenderModel[],
  config: BarcodeLabelConfig,
  docTitle = 'พิมพ์สติ๊กเกอร์บาร์โค้ด',
): { html: string; rowWidthMm: number; rowHeightMm: number; rowCount: number } {
  const cols = config.columns;
  const rowWidthMm = Number((cols * config.widthMm + (cols - 1) * config.gapMm).toFixed(2));
  const rowHeightMm = config.heightMm;

  const rows: StickerRenderModel[][] = [];
  for (let i = 0; i < models.length; i += cols) {
    rows.push(models.slice(i, i + cols));
  }

  const renderSingleCellHtml = (m: StickerRenderModel | undefined): string => {
    if (!m) {
      // Blank trailing slot on the last row of a 2-up or 3-up roll
      return `<div class="sticker empty"></div>`;
    }
    const blocksHtml = config.blockOrder
      .map((blockId) => {
        if (blockId === 'header') {
          if (!config.showHeader || !m.headerLine) return '';
          return `<div class="blk-header" style="font-size:${config.headerFontSize}px;text-align:${config.headerAlign};">${escapeHtml(m.headerLine)}</div>`;
        }
        if (blockId === 'name') {
          if (!config.showName) return '';
          return `<div class="blk-name" style="font-size:${config.nameFontSize}px;font-weight:${config.nameBold ? 700 : 500};text-align:${config.nameAlign};-webkit-line-clamp:${config.nameMaxLines};">${escapeHtml(m.productName)}</div>`;
        }
        if (blockId === 'barcode') {
          if (!config.showBarcode) return '';
          const svgMarkup = renderBarcodeSvgMarkup(
            m.codeValue,
            config.barcodeModuleWidth,
            config.barcodeHeightPx,
            config.showBarcodeText,
            config.barcodeTextFontSize,
          );
          return `<div class="blk-barcode">${svgMarkup}</div>`;
        }
        if (blockId === 'prices') {
          const hasRetail = Boolean(m.retailText);
          const hasWholesale = m.wholesaleTexts.length > 0;
          if (!hasRetail && !hasWholesale) return '';
          if (config.pricesInline && hasRetail && hasWholesale && m.wholesaleTexts.length === 1) {
            return `<div class="blk-prices-inline">
              <span style="font-size:${config.retailFontSize}px;font-weight:800;">${escapeHtml(m.retailText || '')}</span>
              <span style="font-size:${config.wholesaleFontSize}px;font-weight:700;">${escapeHtml(m.wholesaleTexts[0])}</span>
            </div>`;
          }
          const lines: string[] = [];
          if (hasRetail) {
            lines.push(`<div style="font-size:${config.retailFontSize}px;font-weight:800;text-align:${config.priceAlign};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.retailText || '')}</div>`);
          }
          for (const wt of m.wholesaleTexts) {
            lines.push(`<div style="font-size:${config.wholesaleFontSize}px;font-weight:700;text-align:${config.priceAlign};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(wt)}</div>`);
          }
          return `<div class="blk-prices-stack">${lines.join('')}</div>`;
        }
        return '';
      })
      .join('');

    return `<div class="sticker">${blocksHtml}</div>`;
  };

  const rowsHtml = rows
    .map((row, rIdx) => {
      const cells: string[] = [];
      for (let c = 0; c < cols; c++) {
        cells.push(renderSingleCellHtml(row[c]));
      }
      const isLast = rIdx === rows.length - 1;
      return `<div class="sticker-row${isLast ? ' last-row' : ''}">${cells.join('')}</div>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    @page {
      size: ${rowWidthMm}mm ${rowHeightMm}mm;
      margin: 0mm !important;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: ${rowWidthMm}mm;
      background: #ffffff;
      color: #000000;
      font-family: 'Sarabun', 'Noto Sans Thai', 'Tahoma', sans-serif;
    }
    .sticker-row {
      width: ${rowWidthMm}mm;
      height: ${rowHeightMm}mm;
      display: flex;
      flex-direction: row;
      align-items: stretch;
      column-gap: ${config.gapMm}mm;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .sticker-row.last-row {
      page-break-after: auto;
      break-after: auto;
    }
    .sticker {
      width: ${config.widthMm}mm;
      height: ${config.heightMm}mm;
      padding: ${config.paddingMm}mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
      line-height: 1.15;
      color: #000000;
      background: #ffffff;
    }
    .blk-header {
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 0;
    }
    .blk-name {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
      line-height: 1.15;
      flex-shrink: 0;
    }
    .blk-barcode {
      margin: auto 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      min-height: 0;
    }
    .blk-barcode svg {
      max-width: 100%;
      height: auto;
      display: block;
    }
    .blk-prices-inline {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 2px;
      white-space: nowrap;
      overflow: hidden;
      flex-shrink: 0;
    }
    .blk-prices-stack {
      display: flex;
      flex-direction: column;
      gap: 1px;
      overflow: hidden;
      flex-shrink: 0;
    }
  </style>
</head>
<body>${rowsHtml}</body>
</html>`;

  return { html, rowWidthMm, rowHeightMm, rowCount: rows.length };
}
