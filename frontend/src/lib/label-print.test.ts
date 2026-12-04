import { describe, expect, it } from 'vitest';
import {
  buildLabelPrintRequest,
  desktopSupportsLabelPrint,
  interpretPrintResult,
  labelRowSizeMm,
  oldClientLabelHint,
} from './label-print';

describe('labelRowSizeMm', () => {
  it('3-across 32x25 mm with 2 mm gaps is a 100 x 25 mm row', () => {
    expect(labelRowSizeMm({ widthMm: 32, heightMm: 25, columns: 3, gapMm: 2 })).toEqual({ widthMm: 100, heightMm: 25 });
  });
  it('1-across ignores the gap', () => {
    expect(labelRowSizeMm({ widthMm: 50, heightMm: 30, columns: 1, gapMm: 2 })).toEqual({ widthMm: 50, heightMm: 30 });
  });
  it('2-across fractional sizes keep 2 decimals', () => {
    expect(labelRowSizeMm({ widthMm: 33.333, heightMm: 24.999, columns: 2, gapMm: 1.5 })).toEqual({ widthMm: 68.17, heightMm: 25 });
  });
});

describe('desktopSupportsLabelPrint', () => {
  const printSilent = async () => ({ success: true });
  it('only desktop apps that announce label pages get the new format', () => {
    expect(desktopSupportsLabelPrint(undefined)).toBe(false);
    expect(desktopSupportsLabelPrint({ printSilent })).toBe(false); // older desktop app
    expect(desktopSupportsLabelPrint({ printSilent, printCapabilities: {} })).toBe(false);
    expect(desktopSupportsLabelPrint({ printSilent, printCapabilities: { labelPages: 1 } })).toBe(true);
    expect(desktopSupportsLabelPrint({ printCapabilities: { labelPages: 1 } })).toBe(false);
  });
});

describe('buildLabelPrintRequest', () => {
  it('silent job to the chosen printer with the row size, 203 dpi, picture mode by default', () => {
    expect(buildLabelPrintRequest('<html></html>', { widthMm: 100, heightMm: 25 }, { printerName: ' XP-365B ' })).toEqual({
      html: '<html></html>',
      format: 'label',
      printerName: 'XP-365B',
      showDialog: false,
      label: { widthMm: 100, heightMm: 25, dpi: 203, render: 'image' },
    });
  });
  it('no printer -> Windows dialog; vector and dpi pass through when valid', () => {
    const r = buildLabelPrintRequest('x', { widthMm: 50, heightMm: 30 }, { render: 'vector', dpi: 300 });
    expect(r.showDialog).toBe(true);
    expect(r.label).toEqual({ widthMm: 50, heightMm: 30, dpi: 300, render: 'vector' });
    expect(buildLabelPrintRequest('x', { widthMm: 50, heightMm: 30 }, { dpi: 5 }).label.dpi).toBe(203);
  });
});

describe('interpretPrintResult', () => {
  it('reports the driver failure reason', () => {
    expect(interpretPrintResult({ success: false, failureReason: 'Invalid deviceName provided' })).toEqual({
      ok: false,
      reason: 'Invalid deviceName provided',
    });
    expect(interpretPrintResult({ success: false, failureReason: 'cancelled' }).reason).toBe('ยกเลิกการพิมพ์แล้ว');
    expect(interpretPrintResult({ success: false }).ok).toBe(false);
  });
  it('treats success and old apps without a result as sent', () => {
    expect(interpretPrintResult({ success: true })).toEqual({ ok: true, reason: '' });
    expect(interpretPrintResult(undefined)).toEqual({ ok: true, reason: '' });
  });
});

it('old-client hint names the paper size to pick', () => {
  expect(oldClientLabelHint({ widthMm: 100, heightMm: 25 })).toContain('100 × 25 มม.');
});
