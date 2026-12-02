'use client';

import React, { useMemo } from 'react';
import {
  renderBarcodeSvgMarkup,
  type BarcodeLabelConfig,
  type LabelBlockId,
  type ResolvedStickerData,
} from './barcode-label-config';

/** 1 mm in CSS pixels at 96 DPI */
export const MM_TO_PX = 3.7795275591;

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Renders one thermal barcode sticker on screen at exact millimeter proportions (`scale` = preview zoom).
 */
export function StickerCard({
  data,
  config,
  scale = 1,
}: {
  data: ResolvedStickerData;
  config: BarcodeLabelConfig;
  scale?: number;
}) {
  const widthPx = config.widthMm * MM_TO_PX;
  const heightPx = config.heightMm * MM_TO_PX;
  const padPx = config.paddingMm * MM_TO_PX;

  const barcodeSvg = useMemo(
    () =>
      config.showBarcode && data.codeValue
        ? renderBarcodeSvgMarkup(data.codeValue, {
            barWidth: config.barcodeBarWidth,
            heightPx: config.barcodeHeightPx,
            showText: config.showBarcodeText,
            fontSize: config.barcodeTextFontSize,
          })
        : '',
    [
      config.showBarcode,
      config.barcodeBarWidth,
      config.barcodeHeightPx,
      config.showBarcodeText,
      config.barcodeTextFontSize,
      data.codeValue,
    ],
  );

  const renderBlock = (blockId: LabelBlockId) => {
    switch (blockId) {
      case 'header': {
        if (!config.showHeader || !data.headerText) return null;
        return (
          <div
            key="header"
            style={{
              fontSize: `${config.headerFontSize}px`,
              textAlign: config.headerAlign,
              lineHeight: 1.35,
              paddingTop: '1px',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {data.headerText}
          </div>
        );
      }
      case 'name': {
        if (!config.showName) return null;
        const displayTitle = config.showUnitInName && data.unitName
          ? `${data.productName} (${data.unitName})`
          : data.productName;
        return (
          <div
            key="name"
            style={{
              fontSize: `${config.nameFontSize}px`,
              fontWeight: config.nameBold ? 700 : 500,
              textAlign: config.nameAlign,
              lineHeight: 1.36,
              paddingTop: '2px',
              display: '-webkit-box',
              WebkitLineClamp: config.nameMaxLines,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              wordBreak: 'break-word',
            }}
          >
            {displayTitle}
          </div>
        );
      }
      case 'barcode': {
        if (!config.showBarcode) return null;
        if (data.codeMissing || !barcodeSvg) {
          return (
            <div
              key="barcode"
              className="rounded border border-dashed border-rose-400 bg-rose-50 px-1 py-0.5 text-center text-[9px] font-bold text-rose-600"
            >
              ยังไม่มีรหัสบาร์โค้ด (สลับใช้ SKU ได้)
            </div>
          );
        }
        return (
          <div
            key="barcode"
            className="w-full flex items-center justify-center overflow-hidden"
            dangerouslySetInnerHTML={{ __html: barcodeSvg }}
          />
        );
      }
      case 'prices': {
        const hasRetail = Boolean(config.showRetailPrice && data.retailText);
        const hasWholesale = Boolean(config.showWholesalePrice && data.wholesaleTexts.length > 0);
        if (!hasRetail && !hasWholesale) return null;

        if (config.pricesInline && hasRetail && hasWholesale && data.wholesaleTexts.length === 1) {
          return (
            <div
              key="prices"
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: '4px',
                lineHeight: 1.32,
                width: '100%',
              }}
            >
              <span style={{ fontSize: `${config.retailFontSize}px`, fontWeight: 800, whiteSpace: 'nowrap' }}>
                {data.retailText}
              </span>
              <span style={{ fontSize: `${config.wholesaleFontSize}px`, fontWeight: 700, whiteSpace: 'nowrap' }}>
                {data.wholesaleTexts[0]}
              </span>
            </div>
          );
        }

        return (
          <div key="prices" style={{ textAlign: config.priceAlign, lineHeight: 1.32 }}>
            {hasRetail && (
              <div style={{ fontSize: `${config.retailFontSize}px`, fontWeight: 800 }}>
                {data.retailText}
              </div>
            )}
            {hasWholesale &&
              data.wholesaleTexts.map((wt, idx) => (
                <div key={idx} style={{ fontSize: `${config.wholesaleFontSize}px`, fontWeight: 700 }}>
                  {wt}
                </div>
              ))}
          </div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div
      style={{
        width: `${widthPx * scale}px`,
        height: `${heightPx * scale}px`,
      }}
      className="relative shrink-0 select-none"
    >
      <div
        data-testid="barcode-sticker-card"
        style={{
          width: `${widthPx}px`,
          height: `${heightPx}px`,
          padding: `${padPx}px`,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          backgroundColor: '#ffffff',
          color: '#000000',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          overflow: 'hidden',
          fontFamily: "'Sarabun', 'Noto Sans Thai', sans-serif",
        }}
        className="rounded-md border border-slate-300 shadow-xs"
      >
        {config.blockOrder.map((blockId) => renderBlock(blockId))}
      </div>
    </div>
  );
}

/**
 * Builds standalone, zero-margin HTML sized strictly in millimeters (`@page { size: <rowWidth>mm <height>mm; margin: 0; }`)
 * for thermal barcode printers such as the `ES-9920` (1, 2, or 3 stickers across per row).
 */
export function buildThermalStickerPrintHtml(
  stickers: ResolvedStickerData[],
  config: BarcodeLabelConfig,
): string {
  const cols = config.columns;
  const rowWidthMm = Number((config.widthMm * cols + config.gapMm * Math.max(0, cols - 1)).toFixed(2));
  const rowHeightMm = Number(config.heightMm.toFixed(2));

  const rows: Array<Array<ResolvedStickerData | null>> = [];
  for (let i = 0; i < stickers.length; i += cols) {
    const r: Array<ResolvedStickerData | null> = stickers.slice(i, i + cols);
    while (r.length < cols) r.push(null);
    rows.push(r);
  }

  const renderStickerHtml = (d: ResolvedStickerData | null): string => {
    if (!d) {
      return `<div class="sticker sticker-empty"></div>`;
    }
    const svg =
      config.showBarcode && d.codeValue
        ? renderBarcodeSvgMarkup(d.codeValue, {
            barWidth: config.barcodeBarWidth,
            heightPx: config.barcodeHeightPx,
            showText: config.showBarcodeText,
            fontSize: config.barcodeTextFontSize,
          })
        : '';

    const blocksHtml = config.blockOrder
      .map((blockId) => {
        if (blockId === 'header') {
          if (!config.showHeader || !d.headerText) return '';
          return `<div style="font-size:${config.headerFontSize}px;font-weight:700;text-align:${config.headerAlign};line-height:1.35;padding-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(d.headerText)}</div>`;
        }
        if (blockId === 'name') {
          if (!config.showName) return '';
          const title = config.showUnitInName && d.unitName ? `${d.productName} (${d.unitName})` : d.productName;
          return `<div style="font-size:${config.nameFontSize}px;font-weight:${config.nameBold ? 700 : 500};text-align:${config.nameAlign};line-height:1.36;padding-top:2px;display:-webkit-box;-webkit-line-clamp:${config.nameMaxLines};-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;">${escapeHtml(title)}</div>`;
        }
        if (blockId === 'barcode') {
          if (!config.showBarcode || !svg) return '';
          return `<div style="width:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;">${svg}</div>`;
        }
        if (blockId === 'prices') {
          const hasRetail = Boolean(config.showRetailPrice && d.retailText);
          const hasWholesale = Boolean(config.showWholesalePrice && d.wholesaleTexts.length > 0);
          if (!hasRetail && !hasWholesale) return '';
          if (config.pricesInline && hasRetail && hasWholesale && d.wholesaleTexts.length === 1) {
            return `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:4px;line-height:1.32;width:100%;">
              <span style="font-size:${config.retailFontSize}px;font-weight:800;white-space:nowrap;">${escapeHtml(d.retailText || '')}</span>
              <span style="font-size:${config.wholesaleFontSize}px;font-weight:700;white-space:nowrap;">${escapeHtml(d.wholesaleTexts[0])}</span>
            </div>`;
          }
          const rHtml = hasRetail
            ? `<div style="font-size:${config.retailFontSize}px;font-weight:800;">${escapeHtml(d.retailText || '')}</div>`
            : '';
          const wHtml = hasWholesale
            ? d.wholesaleTexts
                .map((wt) => `<div style="font-size:${config.wholesaleFontSize}px;font-weight:700;">${escapeHtml(wt)}</div>`)
                .join('')
            : '';
          return `<div style="text-align:${config.priceAlign};line-height:1.32;">${rHtml}${wHtml}</div>`;
        }
        return '';
      })
      .join('');

    return `<div class="sticker">${blocksHtml}</div>`;
  };

  const rowsHtml = rows
    .map(
      (r, idx) =>
        `<div class="sticker-row${idx < rows.length - 1 ? ' page-break' : ''}">${r.map(renderStickerHtml).join('')}</div>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8" />
<title>พิมพ์สติ๊กเกอร์บาร์โค้ด (${rowWidthMm}x${rowHeightMm}mm)</title>
<style>
  @page {
    size: ${rowWidthMm}mm ${rowHeightMm}mm;
    margin: 0mm !important;
  }
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    width: ${rowWidthMm}mm;
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff;
    color: #000000;
    font-family: 'Sarabun', 'Tahoma', 'Noto Sans Thai', sans-serif;
  }
  .sticker-row {
    width: ${rowWidthMm}mm;
    height: ${rowHeightMm}mm;
    display: flex;
    flex-direction: row;
    align-items: stretch;
    gap: ${config.gapMm}mm;
    overflow: hidden;
  }
  .page-break {
    page-break-after: always;
    break-after: page;
  }
  .sticker {
    width: ${config.widthMm}mm;
    height: ${rowHeightMm}mm;
    padding: ${config.paddingMm}mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    background: #ffffff;
    color: #000000;
  }
  .sticker-empty {
    visibility: hidden;
  }
</style>
</head>
<body>${rowsHtml}</body>
</html>`;
}
