'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  Barcode,
  Download,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Settings2,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import jsPDF from 'jspdf';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusChip } from '@/components/ui/status-chip';
import { apiFetch } from '@/lib/api';
import { getElectronAPI } from '@/lib/electron-api';
import {
  buildLabelPrintRequest,
  desktopSupportsLabelPrint,
  interpretPrintResult,
  labelRowSizeMm,
  loadLabelRenderMode,
  oldClientLabelHint,
  saveLabelRenderMode,
  type LabelRenderMode,
} from '@/lib/label-print';
import { capturePrintable as html2canvas } from '@/lib/pdf-print-service';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { formatCurrency } from '@/lib/utils';
import type { ProductRecord } from '@/components/products/types';
import {
  DEFAULT_BARCODE_LABEL_CONFIG,
  STICKER_PRESETS,
  getStickerUnitOptions,
  loadBarcodeLabelConfig,
  loadSavedBarcodePrinter,
  resolveStickerData,
  saveBarcodeLabelConfig,
  saveBarcodePrinter,
  type BarcodeLabelConfig,
  type BarcodeSourceMode,
  type LabelBlockId,
  type StickerQueueItem,
  type TextAlignMode,
  type WholesalePriceSource,
} from '@/components/barcode-labels/barcode-label-config';
import {
  MM_TO_PX,
  StickerCard,
  buildThermalStickerPrintHtml,
} from '@/components/barcode-labels/StickerCard';

const BLOCK_TITLES: Record<LabelBlockId, string> = {
  header: 'หัวป้าย / ชื่อร้าน',
  name: 'ชื่อสินค้า',
  barcode: 'แทบบาร์โค้ด & รหัส',
  prices: 'ราคาปลีก & ราคาส่ง',
};

function printRawHtmlInIframe(html: string) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 2500);
    }
  }, 250);
}

const noopSubscribe = () => () => {};
/** 'new' = desktop app that prints label pages at their real size; 'old' = older desktop app */
function readDesktopKind(): 'none' | 'old' | 'new' {
  const electron = getElectronAPI();
  if (!electron?.printSilent) return 'none';
  return desktopSupportsLabelPrint(electron) ? 'new' : 'old';
}

function BarcodeLabelsStudio() {
  const searchParams = useSearchParams();
  const initialProductId = searchParams?.get('productId') || '';

  const [config, setConfig] = useState<BarcodeLabelConfig>(() => loadBarcodeLabelConfig());
  const [storeName] = useState(() => loadStoreSettings().storeName || 'ร้านปุริม POS');

  // Product search & catalog results
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ProductRecord[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeResultIdx, setActiveResultIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Print queue
  const [queue, setQueue] = useState<StickerQueueItem[]>([]);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [zoom, setZoom] = useState<number>(1.4);

  // Printers (Electron desktop bridge for ES-9920)
  const [printers, setPrinters] = useState<Array<{ name: string; displayName?: string; isDefault?: boolean }>>([]);
  const [selectedPrinter, setSelectedPrinter] = useState<string>(() => loadSavedBarcodePrinter());
  const [isPrinting, setIsPrinting] = useState(false);
  const desktopKind = useSyncExternalStore(noopSubscribe, readDesktopKind, () => 'none' as const);
  const [renderMode, setRenderMode] = useState<LabelRenderMode>(() => loadLabelRenderMode());
  const pdfRowsRef = useRef<HTMLDivElement>(null);

  // Persist designer config
  const updateConfig = useCallback((patch: Partial<BarcodeLabelConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveBarcodeLabelConfig(next);
      return next;
    });
  }, []);

  const applyPreset = (presetId: string) => {
    const preset = STICKER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    // Scale defaults harmoniously for compact 25mm 3-up vs larger 50x30 / 60x40 stickers
    const compact = preset.heightMm <= 26 || preset.widthMm <= 35;
    updateConfig({
      presetId: preset.id,
      widthMm: preset.widthMm,
      heightMm: preset.heightMm,
      columns: preset.columns,
      gapMm: preset.gapMm,
      paddingMm: preset.paddingMm,
      nameFontSize: compact ? 8.5 : 10,
      barcodeHeightPx: compact ? 22 : 30,
      barcodeBarWidth: compact ? 1.15 : 1.4,
      barcodeTextFontSize: compact ? 8 : 9,
      retailFontSize: compact ? 10 : 12,
      wholesaleFontSize: compact ? 8.5 : 9.5,
    });
  };

  // Focus search box on open
  useEffect(() => {
    const t = setTimeout(() => searchInputRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, []);

  // Load Windows printers when running inside the Electron desktop app
  useEffect(() => {
    const electron = getElectronAPI();
    if (!electron?.getPrinters) return;
    electron
      .getPrinters()
      .then((list) => {
        if (!Array.isArray(list)) return;
        setPrinters(list);
        setSelectedPrinter((prev) => {
          if (prev && list.some((p) => p.name === prev)) return prev;
          const es = list.find((p) => /9920|barcode|label|tsc|gprinter|xp-|zebra/i.test(`${p.name} ${p.displayName || ''}`));
          if (es) {
            saveBarcodePrinter(es.name);
            return es.name;
          }
          return prev;
        });
      })
      .catch(() => {});
  }, []);

  const addProductToQueue = useCallback(
    (product: ProductRecord, preferredCode?: string) => {
      const units = getStickerUnitOptions(product);
      const matchedPack = preferredCode
        ? units.find((u) => u.barcodes.some((b) => b.toLowerCase() === preferredCode.toLowerCase()))
        : undefined;
      const targetUnit = matchedPack || units[0];
      const defaultBarcode =
        (preferredCode && targetUnit.barcodes.find((b) => b.toLowerCase() === preferredCode.toLowerCase())) ||
        targetUnit.barcodes[0] ||
        '';
      // Fall back to SKU automatically if the product has no barcode yet
      const source: BarcodeSourceMode =
        config.defaultCodeSource === 'BARCODE' && !defaultBarcode ? 'SKU' : config.defaultCodeSource;

      setQueue((prev) => {
        const existingIdx = prev.findIndex(
          (q) =>
            q.product.id === product.id &&
            q.unitKey === targetUnit.unitKey &&
            q.codeSource === source &&
            (source === 'SKU' || q.selectedBarcode === defaultBarcode),
        );
        if (existingIdx >= 0) {
          return prev.map((q, i) => (i === existingIdx ? { ...q, copies: q.copies + 1 } : q));
        }
        const nextItem: StickerQueueItem = {
          queueId: `${product.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          product,
          unitKey: targetUnit.unitKey,
          codeSource: source,
          selectedBarcode: defaultBarcode,
          copies: 1,
        };
        return [...prev, nextItem];
      });
    },
    [config.defaultCodeSource],
  );

  // Preload `?productId=...` when navigated from `/products`
  const loadedInitialRef = useRef<string>('');
  useEffect(() => {
    if (!initialProductId || loadedInitialRef.current === initialProductId) return;
    loadedInitialRef.current = initialProductId;
    apiFetch<ProductRecord>(`/products/${encodeURIComponent(initialProductId)}`)
      .then((prod) => {
        if (prod?.id) addProductToQueue(prod);
      })
      .catch(() => {});
  }, [initialProductId, addProductToQueue]);

  // Search products from server
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const params = new URLSearchParams({
          page: '1',
          limit: '12',
          status: 'active',
          ...(query.trim() ? { q: query.trim() } : {}),
        });
        const res = await apiFetch<{ data?: ProductRecord[] }>(`/products/page?${params.toString()}`);
        if (!cancelled) {
          setSearchResults(Array.isArray(res?.data) ? res.data : []);
          setActiveResultIdx(0);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const handleSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (searchResults.length > 0) {
        setActiveResultIdx((i) => (i + 1) % searchResults.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (searchResults.length > 0) {
        setActiveResultIdx((i) => (i - 1 + searchResults.length) % searchResults.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const q = query.trim();
      if (!q && searchResults[activeResultIdx]) {
        addProductToQueue(searchResults[activeResultIdx]);
        return;
      }
      if (!q) return;
      // Check exact barcode / SKU match first (scanner-friendly)
      try {
        const exactRes = await apiFetch<{ data?: ProductRecord[] }>(
          `/products/page?page=1&limit=5&status=active&exact=1&q=${encodeURIComponent(q)}`,
        );
        if (Array.isArray(exactRes?.data) && exactRes.data.length > 0) {
          addProductToQueue(exactRes.data[0], q);
          setQuery('');
          toast.success(`เพิ่ม "${exactRes.data[0].name}" เข้าคิวพิมพ์สติ๊กเกอร์แล้ว`);
          return;
        }
      } catch {
        // Fallback to current list
      }
      const picked = searchResults[Math.min(activeResultIdx, Math.max(0, searchResults.length - 1))];
      if (picked) {
        addProductToQueue(picked);
        setQuery('');
      } else {
        toast.error(`ไม่พบสินค้า "${q}"`);
      }
    }
  };

  const moveBlock = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= config.blockOrder.length) return;
    const copy = [...config.blockOrder];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    updateConfig({ blockOrder: copy });
  };

  // Resolved stickers for every copy in the queue
  const resolvedPerQueueItem = useMemo(
    () => queue.map((item) => ({ item, resolved: resolveStickerData(item, config, storeName) })),
    [queue, config, storeName],
  );

  const expandedStickers = useMemo(
    () =>
      resolvedPerQueueItem.flatMap(({ item, resolved }) =>
        Array.from({ length: Math.max(1, item.copies) }, () => resolved),
      ),
    [resolvedPerQueueItem],
  );

  // Sample fallback sticker so the live designer works immediately even before adding a product
  const sampleProduct: ProductRecord = useMemo(
    () =>
      searchResults[0] || {
        id: 'sample',
        name: 'ตัวอย่างสินค้า ร้านปุริม POS',
        sku: 'PD68000001',
        unit: 'ชิ้น',
        priceLevel1: 89,
        priceLevel2: 75,
        barcodes: [{ barcode: '8858711813097' }],
        wholesalePrices: [{ minQuantity: 6, unitPrice: 72 }],
      },
    [searchResults],
  );

  const activePreviewData = useMemo(() => {
    if (resolvedPerQueueItem.length > 0) {
      const clamped = Math.min(previewIdx, resolvedPerQueueItem.length - 1);
      return resolvedPerQueueItem[Math.max(0, clamped)].resolved;
    }
    const units = getStickerUnitOptions(sampleProduct);
    const sampleBarcode = units[0]?.barcodes[0] || '';
    return resolveStickerData(
      {
        queueId: 'sample',
        product: sampleProduct,
        unitKey: 'base',
        codeSource: config.defaultCodeSource === 'BARCODE' && !sampleBarcode ? 'SKU' : config.defaultCodeSource,
        selectedBarcode: sampleBarcode,
        copies: 1,
      },
      config,
      storeName,
    );
  }, [resolvedPerQueueItem, previewIdx, sampleProduct, config, storeName]);

  const rollPreviewStickers = useMemo(() => {
    if (expandedStickers.length > 0) return expandedStickers.slice(0, config.columns * 2);
    return Array.from({ length: config.columns }, () => activePreviewData);
  }, [expandedStickers, config.columns, activePreviewData]);

  const rowWidthMm = Number((config.widthMm * config.columns + config.gapMm * Math.max(0, config.columns - 1)).toFixed(2));
  const totalStickersCount = expandedStickers.length;
  const totalRowsCount = Math.ceil(totalStickersCount / config.columns);

  // Clamp preview scale so wide 3-column rolls never overflow narrow cards at 1093x614
  const singleStickerScale = Math.min(zoom, Number((300 / (config.widthMm * MM_TO_PX)).toFixed(2)));
  const rollRowScale = Math.min(1.05, Number((330 / (rowWidthMm * MM_TO_PX)).toFixed(2)));

  const handlePrint = async (opts: { forceSystemDialog?: boolean; testOne?: boolean } = {}) => {
    const forceSystemDialog = Boolean(opts.forceSystemDialog);
    const all = expandedStickers.length > 0 ? expandedStickers : [activePreviewData];
    const stickersToPrint = opts.testOne ? all.slice(0, 1) : all;
    if (stickersToPrint.some((s) => s.codeMissing)) {
      toast.error('มีรายการที่ยังไม่มีบาร์โค้ด กรุณาสลับเป็น "รหัสสินค้า (SKU)" หรือเพิ่มบาร์โค้ดให้สินค้าก่อนพิมพ์');
      return;
    }
    const size = labelRowSizeMm(config);
    const what = opts.testOne ? 'สติ๊กเกอร์ทดสอบ 1 ดวง' : `สติ๊กเกอร์ ${stickersToPrint.length} ดวง`;
    setIsPrinting(true);
    try {
      const html = buildThermalStickerPrintHtml(stickersToPrint, config);
      const electron = getElectronAPI();
      if (electron?.printSilent && desktopSupportsLabelPrint(electron)) {
        // one page per sticker row, exactly row width x label height (docs/barcode-label-printing.md)
        const request = buildLabelPrintRequest(html, size, {
          printerName: forceSystemDialog ? '' : selectedPrinter,
          showDialog: forceSystemDialog,
          render: renderMode,
        });
        const result = interpretPrintResult(await electron.printSilent(request));
        if (!result.ok) {
          toast.error(`พิมพ์${what}ไม่สำเร็จ: ${result.reason}`, { duration: 10000 });
        } else if (request.showDialog) {
          toast.success(`ส่ง${what} (หน้า ${size.widthMm} × ${size.heightMm} มม.) ผ่านหน้าต่างพิมพ์แล้ว`);
        } else {
          toast.success(`ส่งพิมพ์${what} ไปยัง ${request.printerName} แล้ว (หน้า ${size.widthMm} × ${size.heightMm} มม.)`);
        }
      } else if (electron?.printSilent) {
        // Older desktop app: a silent 'a4' job reaches the label driver as an A4 page and the
        // stickers come out blank, so always let the user pick the paper in the Windows dialog.
        toast.warning(oldClientLabelHint(size), { duration: 15000 });
        const result = interpretPrintResult(
          await electron.printSilent({ html, format: 'a4', printerName: '', showDialog: true }),
        );
        if (!result.ok) toast.error(`พิมพ์${what}ไม่สำเร็จ: ${result.reason}`, { duration: 10000 });
      } else {
        printRawHtmlInIframe(html);
      }
    } catch (err) {
      console.error(err);
      toast.error(`ส่งคำสั่งพิมพ์${what}ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!pdfRowsRef.current) return;
    const stickersToPrint = expandedStickers.length > 0 ? expandedStickers : [activePreviewData];
    if (stickersToPrint.some((s) => s.codeMissing)) {
      toast.error('มีรายการที่ยังไม่มีบาร์โค้ด กรุณาสลับเป็น "รหัสสินค้า (SKU)" ก่อนสร้าง PDF');
      return;
    }
    setIsPrinting(true);
    toast.loading('กำลังสร้างไฟล์ PDF สติ๊กเกอร์ขนาดจริง...', { id: 'barcode-pdf' });
    try {
      const rowNodes = Array.from(pdfRowsRef.current.querySelectorAll<HTMLElement>('[data-pdf-sticker-row]'));
      const pdf = new jsPDF({
        orientation: rowWidthMm >= config.heightMm ? 'landscape' : 'portrait',
        unit: 'mm',
        format: [rowWidthMm, config.heightMm],
      });
      for (let i = 0; i < rowNodes.length; i++) {
        if (i > 0) {
          pdf.addPage([rowWidthMm, config.heightMm], rowWidthMm >= config.heightMm ? 'landscape' : 'portrait');
        }
        const canvas = await html2canvas(rowNodes[i], {
          scale: 4,
          backgroundColor: '#ffffff',
          useCORS: true,
        });
        pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, rowWidthMm, config.heightMm);
      }
      pdf.save(`Barcode-Stickers-${rowWidthMm}x${config.heightMm}mm.pdf`);
      toast.success(`ดาวน์โหลด PDF สติ๊กเกอร์ (${stickersToPrint.length} ดวง) เรียบร้อยแล้ว`, { id: 'barcode-pdf' });
    } catch (err) {
      console.error(err);
      toast.error('สร้างไฟล์ PDF ไม่สำเร็จ', { id: 'barcode-pdf' });
    } finally {
      setIsPrinting(false);
    }
  };

  // Build full rows for off-screen exact-mm PDF capture
  const allRowsForPdf = useMemo(() => {
    const list = expandedStickers.length > 0 ? expandedStickers : [activePreviewData];
    const rows: Array<Array<typeof activePreviewData | null>> = [];
    for (let i = 0; i < list.length; i += config.columns) {
      const r: Array<typeof activePreviewData | null> = list.slice(i, i + config.columns);
      while (r.length < config.columns) r.push(null);
      rows.push(r);
    }
    return rows;
  }, [expandedStickers, activePreviewData, config.columns]);

  return (
    <div className="page-shell" data-testid="barcode-labels-page">
      {/* ─── HEADER ─── */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">
            <Barcode />
            พิมพ์สติ๊กเกอร์บาร์โค้ด (Thermal Label Studio)
          </h1>
          <p className="page-subtitle">
            ออกแบบและสั่งพิมพ์สติ๊กเกอร์ความร้อนสำหรับเครื่องพิมพ์บาร์โค้ด (เช่น ES-9920) กำหนดรหัส ขนาดอักษร ราคาปลีก-ส่ง และดูตัวอย่างแบบ Realtime
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-btn shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              saveBarcodeLabelConfig(DEFAULT_BARCODE_LABEL_CONFIG);
              setConfig(DEFAULT_BARCODE_LABEL_CONFIG);
              toast.success('คืนค่าเริ่มต้นของรูปแบบสติ๊กเกอร์แล้ว');
            }}
          >
            <RotateCcw className="w-4 h-4" />
            <span>คืนค่าเริ่มต้น</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={isPrinting}
            onClick={() => void handleDownloadPdf()}
          >
            <Download className="w-4 h-4" />
            <span>ดาวน์โหลด PDF</span>
          </Button>
          <Button
            type="button"
            data-testid="barcode-print-btn"
            disabled={isPrinting}
            onClick={() => void handlePrint()}
            className="bg-primary hover:bg-primary/90 text-white font-bold"
          >
            <Printer className="w-4 h-4" />
            <span>
              พิมพ์สติ๊กเกอร์ {totalStickersCount > 0 ? `(${totalStickersCount} ดวง)` : '(ตัวอย่าง 1 ดวง)'}
            </span>
          </Button>
        </div>
      </div>

      {/* ─── MAIN 2-COLUMN WORKSPACE ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (7/12): 1. Product Picker & Queue + 2. Sticker Designer */}
        <div className="lg:col-span-7 space-y-4 min-w-0">
          {/* SECTION 1: PRODUCT SEARCH & PRINT QUEUE */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                <span>1. เลือกสินค้าและจำนวนดวงที่จะพิมพ์</span>
                {queue.length > 0 && (
                  <StatusChip tone="info">
                    {queue.length} รายการ · รวม {totalStickersCount} ดวง ({totalRowsCount} แถว)
                  </StatusChip>
                )}
              </h2>
              {queue.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setQueue([])}
                  className="text-rose-600 border-rose-200 hover:bg-rose-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>ล้างคิวพิมพ์</span>
                </Button>
              )}
            </div>

            {/* Search / Barcode Scan Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <Input
                ref={searchInputRef}
                data-testid="barcode-product-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => void handleSearchKeyDown(e)}
                placeholder="ยิงบาร์โค้ด หรือพิมพ์ชื่อสินค้า / รหัส SKU แล้วกด Enter เพื่อเพิ่มเข้าคิวพิมพ์..."
                className="pl-10 bg-slate-50 border-slate-300"
              />
            </div>

            {/* Quick pick list from catalog */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 max-h-48 overflow-y-auto divide-y divide-slate-100">
              {searching && searchResults.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">กำลังค้นหาสินค้า...</div>
              ) : searchResults.length === 0 ? (
                <div className="p-3 text-xs text-slate-500 text-center">ไม่พบสินค้าที่ค้นหา</div>
              ) : (
                searchResults.map((p, idx) => {
                  const baseCodes = getStickerUnitOptions(p)[0]?.barcodes || [];
                  const retail = Number(p.priceLevel1 ?? p.basePrice ?? 0) || 0;
                  return (
                    <div
                      key={p.id}
                      className={`px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                        idx === activeResultIdx ? 'bg-sky-50/90' : 'hover:bg-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2">
                          <span className="font-mono">SKU: {p.sku}</span>
                          {baseCodes[0] && <span className="font-mono">บาร์โค้ด: {baseCodes[0]}</span>}
                          <span className="font-semibold text-slate-700">{formatCurrency(retail)}</span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="barcode-add-product"
                        onClick={() => addProductToQueue(p)}
                        className="shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>เพิ่ม</span>
                      </Button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Print Queue Table */}
            {queue.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="text-xs font-bold text-slate-600">รายการในคิวพิมพ์ (คลิกเพื่อสลับดูตัวอย่างทางขวา):</div>
                <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                  {queue.map((qItem, idx) => {
                    const units = getStickerUnitOptions(qItem.product);
                    const currentUnit = units.find((u) => u.unitKey === qItem.unitKey) || units[0];
                    const isPreviewed = idx === Math.min(previewIdx, queue.length - 1);

                    return (
                      <div
                        key={qItem.queueId}
                        data-testid="barcode-queue-row"
                        onClick={() => setPreviewIdx(idx)}
                        className={`rounded-xl border p-3 transition-colors cursor-pointer space-y-2 ${
                          isPreviewed ? 'border-sky-400 bg-sky-50/40' : 'border-slate-200 bg-white hover:bg-slate-50/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-slate-900 truncate">{qItem.product.name}</div>
                            <div className="text-xs text-slate-500 font-mono">SKU: {qItem.product.sku}</div>
                          </div>
                          <div className="flex items-center gap-btn shrink-0" onClick={(e) => e.stopPropagation()}>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="outline"
                              aria-label="ลดจำนวนดวง"
                              onClick={() =>
                                setQueue((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, copies: Math.max(1, x.copies - 1) } : x)),
                                )
                              }
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </Button>
                            <Input
                              type="number"
                              min={1}
                              max={500}
                              aria-label={`จำนวนดวง ${qItem.product.name}`}
                              value={qItem.copies}
                              onChange={(e) => {
                                const v = Math.max(1, Math.min(500, parseInt(e.target.value, 10) || 1));
                                setQueue((prev) => prev.map((x, i) => (i === idx ? { ...x, copies: v } : x)));
                              }}
                              className="w-16 h-8 text-center font-bold tabular-nums px-1"
                            />
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="outline"
                              aria-label="เพิ่มจำนวนดวง"
                              onClick={() =>
                                setQueue((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, copies: Math.min(500, x.copies + 1) } : x)),
                                )
                              }
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="outline"
                              aria-label={`ลบ ${qItem.product.name} ออกจากคิวพิมพ์`}
                              onClick={() => setQueue((prev) => prev.filter((_, i) => i !== idx))}
                              className="text-rose-600 border-rose-200 hover:bg-rose-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>

                        {/* Per-row Unit + Barcode/SKU source selector */}
                        <div
                          className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {units.length > 1 && (
                            <div>
                              <label className="text-[11px] font-semibold text-slate-500 block mb-0.5">หน่วยสินค้า</label>
                              <select
                                value={qItem.unitKey}
                                onChange={(e) => {
                                  const nextU = units.find((u) => u.unitKey === e.target.value) || units[0];
                                  const nextBc = nextU.barcodes[0] || '';
                                  setQueue((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? {
                                            ...x,
                                            unitKey: nextU.unitKey,
                                            selectedBarcode: nextBc,
                                            codeSource: x.codeSource === 'BARCODE' && !nextBc ? 'SKU' : x.codeSource,
                                          }
                                        : x,
                                    ),
                                  );
                                }}
                                className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium"
                              >
                                {units.map((u) => (
                                  <option key={u.unitKey} value={u.unitKey}>
                                    {u.unitName} ({formatCurrency(u.retailPrice)})
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          <div>
                            <label className="text-[11px] font-semibold text-slate-500 block mb-0.5">รหัสที่ใช้ทำบาร์โค้ด</label>
                            <select
                              aria-label={`ที่มาบาร์โค้ด ${qItem.product.name}`}
                              value={qItem.codeSource}
                              onChange={(e) => {
                                const src = e.target.value as BarcodeSourceMode;
                                setQueue((prev) => prev.map((x, i) => (i === idx ? { ...x, codeSource: src } : x)));
                              }}
                              className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium"
                            >
                              <option value="BARCODE">บาร์โค้ดสินค้า</option>
                              <option value="SKU">รหัสสินค้า (SKU)</option>
                            </select>
                          </div>

                          {qItem.codeSource === 'BARCODE' && currentUnit.barcodes.length > 1 && (
                            <div>
                              <label className="text-[11px] font-semibold text-slate-500 block mb-0.5">เลือกบาร์โค้ด</label>
                              <select
                                value={qItem.selectedBarcode}
                                onChange={(e) =>
                                  setQueue((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, selectedBarcode: e.target.value } : x)),
                                  )
                                }
                                className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-mono"
                              >
                                {currentUnit.barcodes.map((bc) => (
                                  <option key={bc} value={bc}>
                                    {bc}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* SECTION 2: STICKER ROLL DIMENSIONS & CONTENT DESIGNER */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4 shadow-2xs">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm border-b border-slate-100 pb-2.5">
              <Settings2 className="w-4 h-4 text-primary" />
              <span>2. ตั้งค่าขนาดม้วนสติ๊กเกอร์ & ออกแบบป้ายบาร์โค้ด (บันทึกอัตโนมัติ)</span>
            </div>

            {/* Preset + Custom Roll Dimensions */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="barcode-preset-select" className="text-xs font-semibold text-slate-700 block mb-1">
                    ขนาดม้วนสติ๊กเกอร์มาตรฐาน (ES-9920)
                  </label>
                  <select
                    id="barcode-preset-select"
                    value={config.presetId}
                    onChange={(e) => applyPreset(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    {STICKER_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                    <option value="custom">กำหนดขนาดเอง (Custom)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="barcode-default-source" className="text-xs font-semibold text-slate-700 block mb-1">
                    รหัสเริ่มต้นสำหรับทำบาร์โค้ด
                  </label>
                  <select
                    id="barcode-default-source"
                    value={config.defaultCodeSource}
                    onChange={(e) => {
                      const src = e.target.value as BarcodeSourceMode;
                      updateConfig({ defaultCodeSource: src });
                      setQueue((prev) => prev.map((q) => ({ ...q, codeSource: src })));
                    }}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="BARCODE">ใช้บาร์โค้ดสินค้า (ถ้าไม่มีสลับเป็น SKU อัตโนมัติ)</option>
                    <option value="SKU">ใช้รหัสสินค้าของระบบ (SKU) ทุกดวง</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">กว้าง/ดวง (มม.)</label>
                  <Input
                    type="number"
                    min={20}
                    max={110}
                    step="0.5"
                    aria-label="ความกว้างสติ๊กเกอร์ (มม.)"
                    value={config.widthMm}
                    onChange={(e) =>
                      updateConfig({ presetId: 'custom', widthMm: Math.max(20, Math.min(110, Number(e.target.value) || 50)) })
                    }
                    className="h-8 bg-white text-right tabular-nums text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">สูง/ดวง (มม.)</label>
                  <Input
                    type="number"
                    min={15}
                    max={150}
                    step="0.5"
                    aria-label="ความสูงสติ๊กเกอร์ (มม.)"
                    value={config.heightMm}
                    onChange={(e) =>
                      updateConfig({ presetId: 'custom', heightMm: Math.max(15, Math.min(150, Number(e.target.value) || 30)) })
                    }
                    className="h-8 bg-white text-right tabular-nums text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">ดวงต่อแถว</label>
                  <select
                    aria-label="จำนวนดวงต่อแถว"
                    value={config.columns}
                    onChange={(e) =>
                      updateConfig({ presetId: 'custom', columns: (Number(e.target.value) as 1 | 2 | 3) || 1 })
                    }
                    className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold"
                  >
                    <option value={1}>1 ดวง/แถว</option>
                    <option value={2}>2 ดวง/แถว</option>
                    <option value={3}>3 ดวง/แถว</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">ช่องไฟ (มม.)</label>
                  <Input
                    type="number"
                    min={0}
                    max={10}
                    step="0.5"
                    aria-label="ระยะห่างระหว่างดวง (มม.)"
                    value={config.gapMm}
                    onChange={(e) =>
                      updateConfig({ presetId: 'custom', gapMm: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })
                    }
                    className="h-8 bg-white text-right tabular-nums text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">ขอบใน (มม.)</label>
                  <Input
                    type="number"
                    min={0.5}
                    max={8}
                    step="0.2"
                    aria-label="ขอบด้านในดวง (มม.)"
                    value={config.paddingMm}
                    onChange={(e) =>
                      updateConfig({ paddingMm: Math.max(0.5, Math.min(8, Number(e.target.value) || 1.5)) })
                    }
                    className="h-8 bg-white text-right tabular-nums text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Reorderable Block Designer */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-slate-700">
                ลำดับบรรทัดและขนาดตัวอักษรบนสติ๊กเกอร์ (กด ↑ / ↓ เพื่อสลับตำแหน่งบน-ล่าง):
              </div>

              {config.blockOrder.map((blockId, idx) => (
                <div key={blockId} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      ลำดับที่ {idx + 1}: {BLOCK_TITLES[blockId]}
                    </span>
                    <div className="flex items-center gap-btn">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        disabled={idx === 0}
                        aria-label={`เลื่อน ${BLOCK_TITLES[blockId]} ขึ้น`}
                        onClick={() => moveBlock(idx, -1)}
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        disabled={idx === config.blockOrder.length - 1}
                        aria-label={`เลื่อน ${BLOCK_TITLES[blockId]} ลง`}
                        onClick={() => moveBlock(idx, 1)}
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Block-specific controls */}
                  {blockId === 'header' && (
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end text-xs">
                      <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                        <input
                          type="checkbox"
                          checked={config.showHeader}
                          onChange={(e) => updateConfig({ showHeader: e.target.checked })}
                        />
                        แสดงหัวป้าย/ชื่อร้าน
                      </label>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ข้อความ (ว่าง = ชื่อร้าน)</label>
                        <Input
                          value={config.headerText}
                          onChange={(e) => updateConfig({ headerText: e.target.value })}
                          placeholder={storeName}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ขนาดอักษร (px)</label>
                        <Input
                          type="number"
                          min={6}
                          max={20}
                          step="0.5"
                          value={config.headerFontSize}
                          onChange={(e) => updateConfig({ headerFontSize: Number(e.target.value) || 8 })}
                          className="h-8 text-xs text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">จัดตำแหน่ง</label>
                        <select
                          value={config.headerAlign}
                          onChange={(e) => updateConfig({ headerAlign: e.target.value as TextAlignMode })}
                          className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                        >
                          <option value="left">ชิดซ้าย</option>
                          <option value="center">กึ่งกลาง</option>
                          <option value="right">ชิดขวา</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {blockId === 'name' && (
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end text-xs">
                      <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                        <input
                          type="checkbox"
                          checked={config.showName}
                          onChange={(e) => updateConfig({ showName: e.target.checked })}
                        />
                        แสดงชื่อสินค้า
                      </label>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ขนาดอักษร (px)</label>
                        <Input
                          type="number"
                          min={6}
                          max={24}
                          step="0.5"
                          aria-label="ขนาดตัวอักษรชื่อสินค้า"
                          value={config.nameFontSize}
                          onChange={(e) => updateConfig({ nameFontSize: Number(e.target.value) || 10 })}
                          className="h-8 text-xs text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">จำนวนบรรทัด</label>
                        <select
                          value={config.nameMaxLines}
                          onChange={(e) => updateConfig({ nameMaxLines: (Number(e.target.value) as 1 | 2) || 1 })}
                          className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                        >
                          <option value={1}>1 บรรทัด</option>
                          <option value={2}>2 บรรทัด</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">จัดตำแหน่ง</label>
                        <select
                          value={config.nameAlign}
                          onChange={(e) => updateConfig({ nameAlign: e.target.value as TextAlignMode })}
                          className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                        >
                          <option value="left">ชิดซ้าย</option>
                          <option value="center">กึ่งกลาง</option>
                          <option value="right">ชิดขวา</option>
                        </select>
                      </div>
                      <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                        <input
                          type="checkbox"
                          checked={config.showUnitInName}
                          onChange={(e) => updateConfig({ showUnitInName: e.target.checked })}
                        />
                        วงเล็บหน่วย
                      </label>
                    </div>
                  )}

                  {blockId === 'barcode' && (
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end text-xs">
                      <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                        <input
                          type="checkbox"
                          checked={config.showBarcode}
                          onChange={(e) => updateConfig({ showBarcode: e.target.checked })}
                        />
                        แสดงบาร์โค้ด
                      </label>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ความสูงแท่ง (px)</label>
                        <Input
                          type="number"
                          min={14}
                          max={80}
                          value={config.barcodeHeightPx}
                          onChange={(e) => updateConfig({ barcodeHeightPx: Number(e.target.value) || 30 })}
                          className="h-8 text-xs text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ความหนาแท่ง</label>
                        <Input
                          type="number"
                          min={0.9}
                          max={2.6}
                          step="0.1"
                          value={config.barcodeBarWidth}
                          onChange={(e) => updateConfig({ barcodeBarWidth: Number(e.target.value) || 1.4 })}
                          className="h-8 text-xs text-right tabular-nums"
                        />
                      </div>
                      <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                        <input
                          type="checkbox"
                          checked={config.showBarcodeText}
                          onChange={(e) => updateConfig({ showBarcodeText: e.target.checked })}
                        />
                        แสดงเลขรหัส
                      </label>
                      <div>
                        <label className="text-[11px] text-slate-500 block mb-0.5">ขนาดเลขรหัส (px)</label>
                        <Input
                          type="number"
                          min={6}
                          max={18}
                          step="0.5"
                          value={config.barcodeTextFontSize}
                          onChange={(e) => updateConfig({ barcodeTextFontSize: Number(e.target.value) || 9 })}
                          className="h-8 text-xs text-right tabular-nums"
                        />
                      </div>
                    </div>
                  )}

                  {blockId === 'prices' && (
                    <div className="space-y-2.5 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-end">
                        <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                          <input
                            type="checkbox"
                            checked={config.showRetailPrice}
                            onChange={(e) => updateConfig({ showRetailPrice: e.target.checked })}
                          />
                          แสดงราคาปลีก
                        </label>
                        <div>
                          <label className="text-[11px] text-slate-500 block mb-0.5">คำนำหน้าราคาปลีก</label>
                          <Input
                            value={config.retailPrefix}
                            onChange={(e) => updateConfig({ retailPrefix: e.target.value })}
                            placeholder="เช่น ปลีก"
                            className="h-8 text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-500 block mb-0.5">ขนาดราคาปลีก (px)</label>
                          <Input
                            type="number"
                            min={7}
                            max={28}
                            step="0.5"
                            aria-label="ขนาดตัวอักษรราคาปลีก"
                            value={config.retailFontSize}
                            onChange={(e) => updateConfig({ retailFontSize: Number(e.target.value) || 12 })}
                            className="h-8 text-xs text-right tabular-nums"
                          />
                        </div>
                        <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                          <input
                            type="checkbox"
                            checked={config.pricesInline}
                            onChange={(e) => updateConfig({ pricesInline: e.target.checked })}
                          />
                          ปลีก-ส่ง บรรทัดเดียวกัน
                        </label>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-end pt-1 border-t border-slate-100">
                        <label className="flex items-center gap-2 font-medium text-slate-700 h-8">
                          <input
                            type="checkbox"
                            checked={config.showWholesalePrice}
                            onChange={(e) => updateConfig({ showWholesalePrice: e.target.checked })}
                          />
                          แสดงราคาส่ง
                        </label>
                        <div>
                          <label className="text-[11px] text-slate-500 block mb-0.5">แหล่งข้อมูลราคาส่ง</label>
                          <select
                            aria-label="แหล่งข้อมูลราคาส่ง"
                            value={config.wholesaleSource}
                            onChange={(e) => updateConfig({ wholesaleSource: e.target.value as WholesalePriceSource })}
                            className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium"
                          >
                            <option value="BOTH">แสดงทั้งคู่ (ระดับราคา + ขั้นจำนวน)</option>
                            <option value="PRICE_LEVEL">ดึงจากระดับราคา 2–5</option>
                            <option value="QTY_STEPS">ดึงจากราคาส่งตามจำนวน</option>
                          </select>
                        </div>
                        {(config.wholesaleSource === 'PRICE_LEVEL' || config.wholesaleSource === 'BOTH') && (
                          <div>
                            <label className="text-[11px] text-slate-500 block mb-0.5">เลือกระดับราคาส่ง</label>
                            <select
                              value={config.wholesalePriceLevel}
                              onChange={(e) =>
                                updateConfig({ wholesalePriceLevel: (Number(e.target.value) as 2 | 3 | 4 | 5) || 2 })
                              }
                              className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-medium"
                            >
                              <option value={2}>ราคา 2</option>
                              <option value={3}>ราคา 3</option>
                              <option value={4}>ราคา 4</option>
                              <option value={5}>ราคา 5</option>
                            </select>
                          </div>
                        )}
                        <div>
                          <label className="text-[11px] text-slate-500 block mb-0.5">ขนาดราคาส่ง (px)</label>
                          <Input
                            type="number"
                            min={6}
                            max={24}
                            step="0.5"
                            aria-label="ขนาดตัวอักษรราคาส่ง"
                            value={config.wholesaleFontSize}
                            onChange={(e) => updateConfig({ wholesaleFontSize: Number(e.target.value) || 9.5 })}
                            className="h-8 text-xs text-right tabular-nums"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN (5/12): REAL-TIME LIVE PREVIEW & ES-9920 PRINTER CONTROLS */}
        <div className="lg:col-span-5 space-y-4 lg:sticky lg:top-4 min-w-0">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4 shadow-2xs overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div>
                <h2 className="font-bold text-slate-900 text-sm">ตัวอย่างก่อนพิมพ์แบบ Realtime</h2>
                <p className="text-[11px] text-slate-500">
                  ขนาดต่อดวง {config.widthMm}×{config.heightMm} มม. · หน้ากว้างรวม {rowWidthMm} มม. ({config.columns} ดวง/แถว)
                </p>
              </div>
              <div className="flex items-center gap-btn">
                {[1, 1.4, 1.8].map((z) => (
                  <Button
                    key={z}
                    type="button"
                    size="sm"
                    variant={zoom === z ? 'default' : 'outline'}
                    onClick={() => setZoom(z)}
                    className="px-2.5 text-xs"
                  >
                    <ZoomIn className="w-3 h-3" />
                    <span>{Math.round(z * 100)}%</span>
                  </Button>
                ))}
              </div>
            </div>

            {/* Single zoomed sticker preview */}
            <div className="rounded-2xl border border-slate-200 bg-slate-100/90 p-4 flex flex-col items-center justify-center min-h-[170px] overflow-hidden">
              <StickerCard data={activePreviewData} config={config} scale={singleStickerScale} />
              <div className="mt-2.5 text-[11px] text-slate-500 text-center">
                รหัสที่เข้ารหัสบาร์โค้ด: <span className="font-mono font-bold text-slate-800">{activePreviewData.codeValue || '(ไม่มีรหัส)'}</span>
              </div>
            </div>

            {/* Roll multi-column row layout preview */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-700">
                ตัวอย่างการเรียงบนม้วนสติ๊กเกอร์ ({config.columns} ดวงต่อแถว):
              </div>
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-3 flex flex-col items-center gap-2 overflow-hidden">
                {Array.from({ length: Math.ceil(rollPreviewStickers.length / config.columns) }).map((_, rIdx) => {
                  const slice = rollPreviewStickers.slice(rIdx * config.columns, (rIdx + 1) * config.columns);
                  return (
                    <div
                      key={rIdx}
                      style={{ gap: `${config.gapMm * MM_TO_PX * rollRowScale}px` }}
                      className="flex items-center justify-center"
                    >
                      {slice.map((st, cIdx) => (
                        <StickerCard key={`${rIdx}-${cIdx}`} data={st} config={config} scale={rollRowScale} />
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Printer selection & Print actions */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
              {printers.length > 0 ? (
                <div>
                  <label htmlFor="barcode-printer-select" className="text-xs font-bold text-slate-700 block mb-1">
                    เลือกเครื่องพิมพ์บาร์โค้ด (เช่น ES-9920)
                  </label>
                  <select
                    id="barcode-printer-select"
                    value={selectedPrinter}
                    onChange={(e) => {
                      setSelectedPrinter(e.target.value);
                      saveBarcodePrinter(e.target.value);
                    }}
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                  >
                    <option value="">-- เลือกผ่านหน้าต่างพิมพ์ของ Windows --</option>
                    {printers.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.displayName || p.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="text-xs text-slate-600 leading-relaxed">
                  <strong>คำแนะนำสำหรับเครื่อง ES-9920:</strong> ระบบกำหนดขนาดหน้ากระดาษเป็น{' '}
                  <span className="font-mono font-bold">{rowWidthMm} × {config.heightMm} มม.</span> แบบไร้ขอบให้อัตโนมัติ เลือกเครื่องพิมพ์{' '}
                  <strong>ES-9920</strong> ในหน้าต่างพิมพ์แล้วสั่งพิมพ์ได้ทันที
                </div>
              )}

              {desktopKind === 'new' && (
                <div className="space-y-2">
                  <div>
                    <label htmlFor="barcode-render-select" className="text-xs font-bold text-slate-700 block mb-1">
                      วิธีส่งงานให้เครื่องพิมพ์
                    </label>
                    <select
                      id="barcode-render-select"
                      data-testid="barcode-render-select"
                      value={renderMode}
                      onChange={(e) => {
                        const next = e.target.value === 'vector' ? 'vector' : 'image';
                        setRenderMode(next);
                        saveLabelRenderMode(next);
                      }}
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold"
                    >
                      <option value="image">ภาพขาวดำ (แนะนำ — ภาษาไทยไม่เพี้ยน)</option>
                      <option value="vector">ตัวอักษร + เส้น (ใช้เมื่อภาพไม่คม)</option>
                    </select>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed" data-testid="barcode-page-size-note">
                    ส่งพิมพ์แถวละ 1 หน้า ขนาด{' '}
                    <span className="font-mono font-bold">{rowWidthMm} × {config.heightMm} มม.</span>{' '}
                    — ในไดรเวอร์เครื่องพิมพ์ควรตั้งขนาดสติ๊กเกอร์ให้ตรงกัน
                  </p>
                </div>
              )}

              {desktopKind === 'old' && (
                <p
                  className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs leading-relaxed text-amber-900"
                  data-testid="barcode-old-client-note"
                >
                  <strong>โปรแกรม POS เครื่องนี้เป็นรุ่นเก่า:</strong> สั่งพิมพ์สติ๊กเกอร์แบบอัตโนมัติจะออกเป็นดวงเปล่า
                  ระบบจะเปิดหน้าต่างพิมพ์ของ Windows ให้เลือกเครื่องพิมพ์สติ๊กเกอร์ ขนาดกระดาษ{' '}
                  <span className="font-mono font-bold">{rowWidthMm} × {config.heightMm} มม.</span> และขนาด 100% —
                  อัปเดตโปรแกรม POS บนเครื่องนี้เพื่อพิมพ์อัตโนมัติ
                </p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-btn">
                {printers.length > 0 && selectedPrinter && desktopKind === 'new' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPrinting}
                    onClick={() => void handlePrint({ forceSystemDialog: true })}
                  >
                    เลือกเครื่องพิมพ์อื่น...
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="barcode-test-print-btn"
                  disabled={isPrinting}
                  onClick={() => void handlePrint({ testOne: true })}
                >
                  พิมพ์ทดสอบ 1 ดวง
                </Button>
                <Button
                  type="button"
                  data-testid="barcode-print-panel-btn"
                  disabled={isPrinting}
                  onClick={() => void handlePrint()}
                  className="bg-primary hover:bg-primary/90 text-white font-bold flex-1 sm:flex-initial"
                >
                  <Printer className="w-4 h-4" />
                  <span>
                    สั่งพิมพ์สติ๊กเกอร์ {totalStickersCount > 0 ? `${totalStickersCount} ดวง` : 'ตัวอย่าง 1 ดวง'}
                  </span>
                </Button>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Off-screen exact-mm sticker rows used for high-DPI PDF export */}
      <div
        ref={pdfRowsRef}
        aria-hidden="true"
        className="fixed -left-[9999px] top-0 pointer-events-none opacity-0"
      >
        {allRowsForPdf.map((row, rIdx) => (
          <div
            key={rIdx}
            data-pdf-sticker-row=""
            style={{
              width: `${rowWidthMm * MM_TO_PX}px`,
              height: `${config.heightMm * MM_TO_PX}px`,
              gap: `${config.gapMm * MM_TO_PX}px`,
              backgroundColor: '#ffffff',
            }}
            className="flex flex-row items-stretch"
          >
            {row.map((cell, cIdx) =>
              cell ? (
                <StickerCard key={cIdx} data={cell} config={config} scale={1} />
              ) : (
                <div
                  key={cIdx}
                  style={{
                    width: `${config.widthMm * MM_TO_PX}px`,
                    height: `${config.heightMm * MM_TO_PX}px`,
                  }}
                />
              ),
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function BarcodeLabelsPage() {
  return (
    <Suspense fallback={<div className="page-shell text-sm text-slate-500">กำลังโหลดหน้าพิมพ์สติ๊กเกอร์บาร์โค้ด...</div>}>
      <BarcodeLabelsStudio />
    </Suspense>
  );
}
