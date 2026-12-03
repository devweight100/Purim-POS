'use client';

import { useEffect, useRef, useState } from 'react';
import { calculatePurchaseBill, lineOwnDiscount } from '@shared/po-calc';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Printer, Download, FileText, Building2, FileCheck } from 'lucide-react';
import { formatCurrency, formatDocDate } from '@/lib/utils';
import { toast } from 'sonner';
import { BarcodeView } from '@/components/common/BarcodeView';
import { A4StoreHeader } from '@/components/common/A4StoreHeader';
import { A4CarriedForward, A4Clamp, A4PagedDocument, a4WordsText } from '@/components/common/A4PagedDocument';
import { a4RowMm, a4RowsMm, charsPerLine, estimateLines, paginateA4, PX_MM, type A4FrameLayout } from '@/lib/a4-layout';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { printDocumentIframe, exportElementToPdf } from '@/lib/pdf-print-service';
import { formatQty } from '@/lib/qty';
import { apiFetch } from '@/lib/api';
import { normDocNameMode, type DocNameMode } from '@shared/product-names';
import { DocNameModeToggle } from '@/components/common/DocNameModeToggle';

export interface PurchaseOrderData {
  id: string;
  poNumber: string;
  createdAt: string;
  status: string;
  supplier?: {
    id?: string;
    name?: string;
    contactName?: string;
    phone?: string;
    email?: string;
    address?: string;
    creditTerms?: number;
  };
  supplierName?: string;
  /** product names printed (SHOP / SUPPLIER), stored on the PO */
  docNameMode?: string;
  totalAmount: number;
  discountType?: 'baht' | 'percent';
  discountValue?: number;
  items: Array<{
    id?: string;
    productId?: string;
    name?: string;
    sku?: string;
    quantity: number;
    receivedQuantity?: number;
    unitCost: number;
    unitName?: string | null;
    unitFactor?: number;
    multiplier?: number;
    discountType?: 'baht' | 'percent' | 'unit';
    discountValue?: number;
  }>;
}

type Num = number | string | null;

/** A PO line in any shape this document accepts (server PO, older local POs): every field optional. */
export interface PoLikeItem {
  name?: string;
  productName?: string;
  sku?: string;
  unit?: string;
  /** the line's unit (pack) and base units per unit; none / 1 = the product's base unit */
  unitName?: string | null;
  unitFactor?: Num;
  multiplier?: Num;
  quantity?: Num;
  qty?: Num;
  unitCost?: Num;
  cost?: Num;
  price?: Num;
  discountType?: string | null;
  discountValue?: Num;
  vatType?: string | null;
  vatRate?: Num;
  product?: { name?: string; sku?: string; unit?: string } | null;
  /** name / supplier code for the PO's name mode (server: docs/product-names.md) */
  docName?: string | null;
  docCode?: string | null;
}

/** A purchase order in any shape this document accepts. */
interface PoLike {
  id?: string;
  docNameMode?: string;
  notes?: string | null;
  poNumber?: string;
  poCode?: string;
  createdAt?: string;
  date?: string;
  status?: string;
  supplier?: string | {
    name?: string;
    contactName?: string;
    contact?: string;
    phone?: string;
    tel?: string;
    email?: string;
    address?: string;
    creditTerms?: Num;
  } | null;
  supplierName?: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  creditTerms?: Num;
  items?: PoLikeItem[];
  orderItems?: PoLikeItem[];
  purchaseOrderItems?: PoLikeItem[];
  vatType?: string | null;
  hasVat?: boolean;
  billDiscountType?: string | null;
  billDiscountValue?: Num;
  discountType?: string | null;
  discountValue?: Num;
}

interface PurchaseOrderPdfModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  po: PurchaseOrderData | null;
  /** the PO after "ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต" was changed here (saved on the server) */
  onPoChange?: (po: PurchaseOrderData) => void;
}

const PO_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'ฉบับร่าง',
  PENDING: 'รออนุมัติ',
  ISSUED: 'ออกใบสั่งซื้อแล้ว',
  ORDERED: 'สั่งซื้อแล้ว',
  PARTIALLY_RECEIVED: 'รับสินค้าบางส่วน',
  RECEIVED: 'รับสินค้าครบแล้ว',
  COMPLETED: 'เสร็จสมบูรณ์',
  CANCELLED: 'ยกเลิก',
};

export function poStatusLabel(status: string | null | undefined): string {
  const key = String(status || '').toUpperCase();
  return PO_STATUS_LABELS[key] || String(status || '-');
}

/*
 * Fixed A4 frame (docs/a4-fixed-layout.md): full header (shop, title, supplier + document boxes) and full footer
 * (amount in words, notes, totals, signatures) on EVERY sheet at the same place; the item table between them has a
 * fixed height. Non-final sheets show "ยอดยกไป" in place of the totals.
 */
export const PO_A4_LAYOUT: A4FrameLayout = { paddingMm: 9, headerMm: 73, footerMm: 74, tableHeadMm: 7, fontPx: 11, linePx: 15, rowPadPx: 7 };

/** Column widths (px) of the PO table; the description takes the rest of the 192 mm printable width. */
function poColumns(opts: { showSupplierCode?: boolean; showVat?: boolean }) {
  return { no: 32, sku: 88, code: opts.showSupplierCode ? 76 : 0, qty: 64, cost: 68, discount: 64, vat: opts.showVat ? 58 : 0, amount: 82 };
}

/** The text printed in the description cell after the name: pack size, VAT kind. */
function poNameExtras(item: PoLikeItem): string {
  const factor = Number(item.unitFactor ?? item.multiplier) || 1;
  const baseUnit = item.product?.unit || item.unit || 'ชิ้น';
  const pack = factor > 1 ? ` (${item.unitName || baseUnit} ละ ${formatQty(factor, { grouping: true })} ${baseUnit})` : '';
  const vat = item.vatType && item.vatType !== 'NONE' && item.vatType !== 'none' ? ' (ราคารวม VAT 7%)' : '';
  return pack + vat;
}

/** Planned text lines of each PO row (description with its notes, SKU / supplier code, discount note, quantity). */
export function poA4RowLines(items: PoLikeItem[], opts: { showSupplierCode?: boolean; showVat?: boolean } = {}): number[] {
  const c = poColumns(opts);
  const fixedPx = Object.values(c).reduce((s, w) => s + w, 0);
  const cpl = charsPerLine(192 - fixedPx * PX_MM, 11.5, 16);
  return items.map((item) => {
    const name = item.docName || item.name || item.product?.name || item.productName || '';
    const nameLines = estimateLines(name + poNameExtras(item), cpl, 3);
    const skuLines = estimateLines(item.sku || item.product?.sku || '-', charsPerLine((c.sku - 12) * PX_MM, 10, 0), 2);
    const codeLines = opts.showSupplierCode ? estimateLines(item.docCode || '-', charsPerLine((c.code - 12) * PX_MM, 10, 0), 2) : 1;
    const qtyText = `${formatQty(Number(item.quantity) || Number(item.qty) || 0, { grouping: true })} ${item.unitName || item.product?.unit || item.unit || 'ชิ้น'}`;
    const qtyLines = estimateLines(qtyText, charsPerLine(c.qty * PX_MM, 11, 12), 2);
    const discLines = item.discountType && item.discountType !== 'none' && Number(item.discountValue) > 0 ? 2 : 1;
    return Math.max(nameLines, skuLines, codeLines, qtyLines, discLines);
  });
}

export default function PurchaseOrderPdfModal({ open, onOpenChange, po: poProp, onPoChange }: PurchaseOrderPdfModalProps) {
  const [isExporting, setIsExporting] = useState(false);
  // the PO as the server returned it after loading full detail or changing name-mode in this dialog
  const [changed, setChanged] = useState<PurchaseOrderData | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  // Hooks must run before any early return (React error #310 otherwise).
  const [storeSettings] = useState(() => loadStoreSettings());
  const printRef = useRef<HTMLDivElement>(null);

  const poPropId = poProp && !Array.isArray(poProp) ? poProp.id : undefined;
  const firstPropItem = poProp && !Array.isArray(poProp) && Array.isArray(poProp.items) ? (poProp.items[0] as PoLikeItem | undefined) : undefined;
  const needsDetailFetch = Boolean(open && poPropId && (!changed || changed.id !== poPropId) && firstPropItem && firstPropItem.docName === undefined);

  useEffect(() => {
    if (!needsDetailFetch || !poPropId) return;
    let active = true;
    apiFetch<PurchaseOrderData>(`/purchase-orders/${encodeURIComponent(poPropId)}`)
      .then((detail) => {
        if (active && detail && detail.id === poPropId) {
          setChanged(detail);
        }
      })
      .catch(() => {
        // Keep rendering the passed-in PO snapshot if offline / unreachable
      });
    return () => {
      active = false;
    };
  }, [needsDetailFetch, poPropId]);

  const po = poProp && changed && changed.id === poProp.id
    ? { ...poProp, ...changed, supplier: changed.supplier || poProp.supplier }
    : poProp;

  if (!po) return null;

  // Safeguard: Unpack if po was passed as an array or object
  const poData = (Array.isArray(po) ? (po.length > 0 ? po[0] : null) : po) as PoLike | null;
  if (!poData || typeof poData !== 'object' || Object.keys(poData).length === 0) return null;

  const supplierObj = (poData.supplier && typeof poData.supplier === 'object') ? poData.supplier : {} as Exclude<PoLike['supplier'], string | null | undefined>;
  const supplierName = supplierObj.name || poData.supplierName || (typeof poData.supplier === 'string' ? poData.supplier : '') || 'ไม่ระบุผู้จำหน่าย';
  const supplierContact = supplierObj.contactName || supplierObj.contact || poData.contactName || '-';
  const supplierPhone = supplierObj.phone || supplierObj.tel || poData.phone || '-';
  const supplierEmail = supplierObj.email || poData.email || '-';
  const supplierAddress = supplierObj.address || poData.address || '-';
  const creditTerms = supplierObj.creditTerms
    ? `${supplierObj.creditTerms} วัน`
    : (poData.creditTerms ? `${poData.creditTerms} วัน` : 'เงินสด / ครบกำหนดในวันส่งสินค้า');

  const poNumber = poData.poNumber || poData.poCode || poData.id || '-';
  const createdAt = poData.createdAt || poData.date || new Date().toISOString();
  const status = poData.status || 'DRAFT';

  // Item calculations
  const rawItems = poData.items || poData.orderItems || poData.purchaseOrderItems || [];
  const items: PoLikeItem[] = Array.isArray(rawItems) ? rawItems : [];

  // Same arithmetic as the server (shared/src/po-calc.ts): per-line discount, bill discount, per-line VAT.
  // Old local-only POs had one VAT setting for the whole bill.
  const legacyVat = poData.vatType || (poData.hasVat ? 'include' : 'none');
  const calc = calculatePurchaseBill(
    items.map((item) => ({
      quantity: Number(item.quantity) || Number(item.qty) || 0,
      unitCost: Number(item.unitCost) || Number(item.cost) || Number(item.price) || 0,
      discountType: item.discountType,
      discountValue: item.discountValue,
      vatType: item.vatType ?? legacyVat,
      vatRate: item.vatRate ?? 7,
    })),
    { type: poData.billDiscountType ?? poData.discountType, value: poData.billDiscountValue ?? poData.discountValue },
  );
  const subtotalBeforeDiscount = Math.round((calc.baseAmount - calc.lineDiscountAmount) * 100) / 100;
  // each line's own discount (without its share of the bill discount), same rule as po-calc
  const lineDiscounts = calc.lines.map((l) =>
    lineOwnDiscount(l.baseAmount, l.quantity, l.discountType, l.discountValue),
  );
  const billDiscountAmount = calc.billDiscountAmount;
  const vatAmount = calc.vatAmount;
  const netAmount = calc.subtotalAmount;
  const finalTotal = calc.totalAmount;
  const usedVatTypes = new Set(calc.lines.filter((l) => l.baseAmount > 0 && l.vatType !== 'NONE').map((l) => l.vatType));
  const vatType: 'none' | 'include' | 'exclude' | 'mixed' =
    usedVatTypes.size === 0 ? 'none' : usedVatTypes.size > 1 || calc.lines.some((l) => l.baseAmount > 0 && l.vatType === 'NONE') ? 'mixed' : usedVatTypes.has('INCLUDED') ? 'include' : 'exclude';
  // purchase VAT is the supplier's tax: a shop without VAT shows VAT columns only when this PO has VAT
  const showVat = storeSettings.vatEnabled === true || vatType !== 'none';
  const vatRates = Array.from(new Set(calc.lines.filter((l) => l.vatType !== 'NONE').map((l) => l.vatRate))).join('/');

  const docNameMode: DocNameMode = normDocNameMode(poData.docNameMode);
  // supplier codes get their own small column when any line has one (supplier-name mode)
  const showSupplierCode = items.some((it) => !!it.docCode);
  const rowLines = poA4RowLines(items, { showSupplierCode, showVat });
  const pageCount = paginateA4(rowLines.map((n) => a4RowMm(PO_A4_LAYOUT, n)), a4RowsMm(PO_A4_LAYOUT)).length;
  const cols = poColumns({ showSupplierCode, showVat });

  const changeDocNameMode = async (mode: DocNameMode) => {
    if (!poData.id || mode === docNameMode || modeBusy) return;
    setModeBusy(true);
    try {
      const updated = (await apiFetch(`/purchase-orders/${poData.id}/doc-name-mode`, { method: 'PATCH', body: JSON.stringify({ mode }) })) as PurchaseOrderData;
      setChanged(updated);
      onPoChange?.(updated);
    } catch (err) {
      toast.error('เปลี่ยนชื่อสินค้าบนเอกสารไม่สำเร็จ: ' + ((err as Error | undefined)?.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้'));
    } finally {
      setModeBusy(false);
    }
  };

  const handlePrint = () => {
    if (!printRef.current) return;
    printDocumentIframe(printRef.current, `ใบสั่งซื้อ - ${poNumber}`, 'a4');
  };

  const handleDownloadPdf = async () => {
    if (!printRef.current) return;
    setIsExporting(true);
    try {
      // multi-page: long POs are split over as many A4 pages as needed
      const ok = await exportElementToPdf(printRef.current, `ใบสั่งซื้อ_${poNumber}.pdf`, 'a4');
      if (ok) toast.success('ดาวน์โหลดไฟล์ PDF เรียบร้อยแล้ว');
      else toast.error('เกิดข้อผิดพลาดในการสร้างไฟล์ PDF');
    } catch {
      toast.error('เกิดข้อผิดพลาดในการสร้างไฟล์ PDF');
    } finally {
      setIsExporting(false);
    }
  };

  const thc = 'py-0 px-1.5 border-r border-slate-700 whitespace-nowrap';
  const tableHeader = (
    <>
      <th className={`${thc} px-1 text-center`} style={{ width: cols.no }}>ลำดับ</th>
      <th className={thc} style={{ width: cols.sku }}>รหัสสินค้า</th>
      {showSupplierCode && <th className={`${thc} text-[10px]`} style={{ width: cols.code }}>รหัสผู้ขาย</th>}
      <th className={`${thc} px-2`}>รายการสินค้า (DESCRIPTION)</th>
      <th className={`${thc} text-right`} style={{ width: cols.qty }}>จำนวน</th>
      <th className={`${thc} text-right`} style={{ width: cols.cost }}>หน่วยละ</th>
      <th className={`${thc} text-right`} style={{ width: cols.discount }}>ส่วนลด</th>
      {showVat && <th className={`${thc} text-right`} style={{ width: cols.vat }}>VAT</th>}
      <th className={`${thc} border-r-0 text-right`} style={{ width: cols.amount }}>จำนวนเงิน</th>
    </>
  );
  const tdc = 'py-[3px] px-1.5 border-r border-slate-200 align-top';
  const lineAmounts = items.map((item, idx) => {
    const qty = Number(item.quantity) || Number(item.qty) || 0;
    const cost = Number(item.unitCost) || Number(item.cost) || Number(item.price) || 0;
    return Math.round((qty * cost - (lineDiscounts[idx] || 0)) * 100) / 100;
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="po-pdf-modal"
        className="w-[96vw] max-w-[1100px] sm:max-w-[1100px] max-h-[94vh] bg-slate-100 border-slate-300 text-slate-900 rounded-3xl p-0 shadow-2xl flex flex-col overflow-hidden"
      >
        <DialogTitle className="sr-only">เอกสารใบสั่งซื้อ {poNumber}</DialogTitle>

        {/* Header Action Bar (pr-16 keeps >= 8px clear space from DialogContent's top-right X button) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white pl-5 pr-16 py-3.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-5 h-5 text-sky-600 shrink-0" />
            <h3 className="font-bold text-slate-900 text-base sm:text-lg truncate">
              เอกสารใบสั่งซื้อ (PO: {poNumber})
            </h3>
            {pageCount > 1 && (
              <span className="text-xs font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md shrink-0">
                {pageCount} หน้า
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {poData.id && (
              <DocNameModeToggle value={docNameMode} onChange={(m) => void changeDocNameMode(m)} disabled={modeBusy} label="ชื่อสินค้า" />
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              className="border-slate-300 bg-white font-semibold text-slate-700 hover:bg-slate-50 shadow-xs"
            >
              <Printer className="w-4 h-4 mr-1.5 text-sky-600" /> พิมพ์เอกสาร (A4)
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={isExporting}
              onClick={handleDownloadPdf}
              data-testid="po-pdf-download-btn"
              className="bg-sky-500 hover:bg-sky-600 text-white font-semibold shadow-xs"
            >
              <Download className="w-4 h-4 mr-1.5" /> {isExporting ? 'กำลังสร้าง...' : 'ดาวน์โหลด PDF'}
            </Button>
          </div>
        </div>

        {/* Printable PO Sheet Stack Container */}
        <div className="p-4 sm:p-6 bg-slate-200/70 overflow-y-auto overflow-x-auto flex-1 flex justify-center">
          <A4PagedDocument
            ref={printRef}
            className="items-center"
            layout={PO_A4_LAYOUT}
            rowLines={rowLines}
            amounts={lineAmounts}
            pageTestId="po-a4-page"
            pageClassName="text-slate-800 shadow-lg rounded-none"
            header={(page) => (
              <div>
                        {/* Top Company Header & Document Title */}
                        <div className="flex justify-between items-start gap-4 border-b-2 border-slate-800 pb-2.5 mb-2">
                          <A4StoreHeader settings={storeSettings} showHeaderText={false} className="max-w-[58%] min-w-0" />
                          <div className="text-right flex flex-col items-end shrink-0">
                            <div className="inline-block bg-sky-600 text-white font-black px-3.5 py-1 rounded text-base uppercase tracking-wider mb-1.5">
                              ใบสั่งซื้อ / PURCHASE ORDER
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono font-bold">
                              ต้นฉบับ (ORIGINAL){page.pageCount > 1 ? ` · หน้า ${page.pageNo}/${page.pageCount}` : ''}
                            </div>
                            <div className="mt-1 max-w-[220px] overflow-hidden">
                              <BarcodeView value={poNumber} height={28} />
                            </div>
                          </div>
                        </div>

                        {/* Order Metadata Box */}
                        <div className="grid grid-cols-2 gap-3 mb-2">
                          {/* Left: Supplier Info */}
                          <div className="border border-slate-300 rounded-xl p-3 bg-slate-50/50 min-w-0">
                            <div className="text-[11px] font-black uppercase text-sky-700 border-b border-slate-200 pb-1 mb-1.5 flex items-center gap-1.5">
                              <Building2 className="w-3.5 h-3.5 text-sky-600 shrink-0" /> ข้อมูลผู้จำหน่าย (SUPPLIER)
                            </div>
                            <div className="text-xs font-bold text-slate-900 mb-1 break-words">{supplierName}</div>
                            <div className="text-[11px] text-slate-700 space-y-0.5 leading-snug break-words">
                              <p><b>ผู้ติดต่อ:</b> {supplierContact} <span className="ml-2"><b>โทร:</b> {supplierPhone}</span></p>
                              {supplierEmail !== '-' && <p><b>อีเมล:</b> {supplierEmail}</p>}
                              <p className="line-clamp-2"><b>ที่อยู่:</b> {supplierAddress}</p>
                            </div>
                          </div>

                          {/* Right: PO Document Info */}
                          <div className="border border-slate-300 rounded-xl p-3 bg-slate-50/50 min-w-0">
                            <div className="text-[11px] font-black uppercase text-sky-700 border-b border-slate-200 pb-1 mb-1.5 flex items-center gap-1.5">
                              <FileCheck className="w-3.5 h-3.5 text-sky-600 shrink-0" /> รายละเอียดเอกสาร (DOCUMENT INFO)
                            </div>
                            <div className="text-[11px] text-slate-700 space-y-1">
                              <div className="flex justify-between gap-2 border-b border-slate-200/60 pb-0.5">
                                <span className="text-slate-500 font-medium shrink-0">เลขที่ใบสั่งซื้อ:</span>
                                <span className="font-mono font-bold text-slate-900 truncate">{poNumber}</span>
                              </div>
                              <div className="flex justify-between gap-2 border-b border-slate-200/60 pb-0.5">
                                <span className="text-slate-500 font-medium shrink-0">วันที่สั่งซื้อ:</span>
                                <span className="font-bold text-slate-900">{formatDocDate(createdAt)}</span>
                              </div>
                              <div className="flex justify-between gap-2 border-b border-slate-200/60 pb-0.5">
                                <span className="text-slate-500 font-medium shrink-0">เงื่อนไขชำระเงิน:</span>
                                <span className="font-bold text-slate-900 truncate">{creditTerms}</span>
                              </div>
                              <div className="flex justify-between items-center gap-2">
                                <span className="text-slate-500 font-medium shrink-0">สถานะเอกสาร:</span>
                                <span className={`font-bold px-1.5 py-0.5 rounded border uppercase text-[10px] ${
                                  status === 'CANCELLED'
                                    ? 'text-rose-700 bg-rose-50 border-rose-200'
                                    : status === 'DRAFT'
                                    ? 'text-slate-700 bg-slate-100 border-slate-200'
                                    : status === 'ISSUED'
                                    ? 'text-sky-700 bg-sky-50 border-sky-200'
                                    : status === 'PARTIALLY_RECEIVED'
                                    ? 'text-amber-700 bg-amber-50 border-amber-200'
                                    : 'text-emerald-700 bg-emerald-50 border-emerald-200'
                                }`}>
                                  {poStatusLabel(status)}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
              </div>
            )}
            tableBoxClassName="overflow-hidden border border-slate-300 rounded-xl bg-white"
            theadClassName="bg-slate-800 text-white font-bold uppercase text-[10.5px]"
            tableClassName="font-medium"
            tableHead={tableHeader}
            rowClassName={(idx) => `border-t border-slate-200 ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/60'}`}
            renderRow={(idx, lines) => {
                                const item = items[idx];
                                // the PO's name mode (server-resolved per line); older shapes: the shop name
                                const name = item.docName || item.name || item.product?.name || item.productName || 'สินค้า';
                                const sku = item.sku || item.product?.sku || '-';
                                const qty = Number(item.quantity) || Number(item.qty) || 0;
                                const cost = Number(item.unitCost) || Number(item.cost) || Number(item.price) || 0;
                                const line = calc.lines[idx];
                                const lineDiscount = lineDiscounts[idx] || 0;
                                // amount after the line's own discount: rows add up to "รวมเป็นเงิน"
                                const lineAmount = lineAmounts[idx];
                                // the line's own unit (2 ลัง), else the product's base unit
                                const baseUnit = item.product?.unit || item.unit || 'ชิ้น';
                                const unitBadge = item.unitName || baseUnit;
                                const packFactor = Number(item.unitFactor ?? item.multiplier) || 1;
                                return (
                                  <>
                                    <td className="py-[3px] px-1 text-center text-slate-500 font-semibold border-r border-slate-200 align-top tabular-nums">
                                      {idx + 1}
                                    </td>
                                    <td className="py-[3px] px-1.5 font-mono text-[10px] leading-tight text-slate-700 font-semibold border-r border-slate-200 break-all align-top">
                                      {sku}
                                    </td>
                                    {showSupplierCode && (
                                      <td
                                        className="py-[3px] px-1.5 font-mono text-[10px] leading-tight text-slate-700 border-r border-slate-200 break-all align-top"
                                        data-testid="po-pdf-supplier-code"
                                      >
                                        {item.docCode || '-'}
                                      </td>
                                    )}
                                    <td className="py-[3px] px-2 border-r border-slate-200 font-bold text-slate-900 leading-snug break-words align-top">
                                      <A4Clamp lines={lines}>
                                      <span data-testid="po-pdf-line-name">{name}</span>
                                      {packFactor > 1 && (
                                        <span className="ml-1 text-[10px] text-slate-500 font-normal" data-testid="po-pdf-pack">
                                          ({unitBadge} ละ {formatQty(packFactor, { grouping: true })} {baseUnit})
                                        </span>
                                      )}
                                      {calc.lines[idx]?.vatType === 'INCLUDED' && (
                                        <span className="ml-1 text-[10px] text-emerald-700 font-normal">(ราคารวม VAT {calc.lines[idx].vatRate}%)</span>
                                      )}
                                      {calc.lines[idx]?.vatType === 'EXCLUDED' && (
                                        <span className="ml-1 text-[10px] text-amber-700 font-normal">(+VAT {calc.lines[idx].vatRate}%)</span>
                                      )}
                                      </A4Clamp>
                                    </td>
                                    <td
                                      className="py-[3px] px-1.5 text-right font-bold text-slate-900 border-r border-slate-200 break-words align-top tabular-nums"
                                      data-testid="po-pdf-qty"
                                    >
                                      {formatQty(qty, { grouping: true })} {unitBadge}
                                    </td>
                                    <td className="py-[3px] px-1.5 text-right text-slate-700 border-r border-slate-200 align-top tabular-nums">
                                      {formatCurrency(cost)}
                                    </td>
                                    <td className="py-[3px] px-1.5 text-right text-rose-600 border-r border-slate-200 align-top tabular-nums">
                                      {lineDiscount > 0 ? `-${formatCurrency(lineDiscount)}` : '-'}
                                      {lineDiscount > 0 && line?.discountType === 'percent' && (
                                        <span className="block text-[9.5px] text-slate-500">({line.discountValue}%)</span>
                                      )}
                                      {lineDiscount > 0 && line?.discountType === 'unit' && (
                                        <span className="block text-[9.5px] text-slate-500">({formatCurrency(line.discountValue)}/{unitBadge})</span>
                                      )}
                                    </td>
                                    {showVat && (
                                      <td className="py-[3px] px-1.5 text-right text-slate-700 border-r border-slate-200 align-top tabular-nums">
                                        {line && line.vatType !== 'NONE' ? formatCurrency(line.vatAmount) : '-'}
                                      </td>
                                    )}
                                    <td className="py-[3px] px-1.5 text-right font-bold text-slate-900 border-r-0 align-top tabular-nums">
                                      {formatCurrency(lineAmount)}
                                    </td>
                                  </>
                                );
            }}
            fillerCells={[tdc, tdc, ...(showSupplierCode ? [tdc] : []), tdc, tdc, tdc, tdc, ...(showVat ? [tdc] : []), `${tdc} border-r-0`]}
            footer={(page) => (
              <div className="pt-2 space-y-2">
                      <div className="grid grid-cols-12 gap-3 mb-2 items-stretch">
                        {/* Left: Thai Baht Text Box */}
                        <div className="col-span-6 border border-slate-300 rounded-xl p-3 bg-slate-50/60 flex flex-col justify-between">
                          <div>
                            <span className="text-[11px] font-bold text-slate-500 block mb-1">จำนวนเงินตัวอักษร (AMOUNT IN WORDS)</span>
                            <p className="text-xs font-bold text-sky-800 bg-sky-50 border border-sky-200 p-2 rounded-lg text-center break-words">
                              ({a4WordsText(page, finalTotal)})
                            </p>
                          </div>
                          <div className="mt-2 text-[10.5px] text-slate-500 italic leading-snug">
                            {poData.notes && <p className="not-italic text-slate-800 font-semibold mb-1 break-words">หมายเหตุ: {poData.notes}</p>}
                            * กรุณาส่งมอบสินค้าพร้อมใบส่งสินค้า/ใบแจ้งหนี้ และระบุเลขที่ใบสั่งซื้อบนเอกสารทุกครั้ง
                          </div>
                        </div>

                        {/* Right: Numerical Calculation (ยอดยกไป before the last sheet) */}
                        {!page.isLast ? <A4CarriedForward page={page} className="col-span-6" /> : (
                        <div className="col-span-6 border border-slate-300 rounded-xl p-2.5 bg-white text-[11px] space-y-1">
                          <div className="flex justify-between py-0.5 border-b border-slate-100">
                            <span className="text-slate-600 font-semibold">รวมเป็นเงิน (SUBTOTAL)</span>
                            <span className="font-bold text-slate-900 tabular-nums">{formatCurrency(subtotalBeforeDiscount)}</span>
                          </div>
                          {billDiscountAmount > 0 && (
                            <div className="flex justify-between py-0.5 border-b border-slate-100 text-rose-600">
                              <span className="font-semibold">หัก ส่วนลดท้ายบิล (DISCOUNT)</span>
                              <span className="font-bold tabular-nums">-{formatCurrency(billDiscountAmount)}</span>
                            </div>
                          )}
                          {vatType !== 'none' && (
                            <div className="flex justify-between py-0.5 border-b border-slate-100 text-slate-600">
                              <span className="font-medium">มูลค่าก่อนภาษี (NET BEFORE VAT)</span>
                              <span className="font-semibold text-slate-800 tabular-nums">{formatCurrency(netAmount)}</span>
                            </div>
                          )}
                          {showVat && (
                            <div className="flex justify-between py-0.5 border-b border-slate-100">
                              <span className="text-slate-600 font-semibold">
                                ภาษีมูลค่าเพิ่ม ({vatType === 'none' ? 'Non-VAT' : `VAT ${vatRates}%${vatType === 'mixed' ? ' บางรายการ' : ''}`})
                              </span>
                              <span className={`font-bold tabular-nums ${vatType === 'none' ? 'text-slate-400' : 'text-slate-900'}`}>
                                {vatType === 'none'
                                  ? 'ไม่มี VAT (0%)'
                                  : vatType === 'include'
                                  ? `${formatCurrency(vatAmount)} (รวมในยอด)`
                                  : vatType === 'exclude'
                                  ? `+${formatCurrency(vatAmount)}`
                                  : formatCurrency(vatAmount)}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between items-center py-1.5 border-t-2 border-slate-800 text-slate-900 font-black text-xs bg-slate-50 px-2 rounded">
                            <span>จำนวนเงินรวมทั้งสิ้น (GRAND TOTAL)</span>
                            <span className="text-sky-600 text-sm tabular-nums">{formatCurrency(finalTotal)}</span>
                          </div>
                        </div>
                        )}
                      </div>
                <div>
                      <div className="grid grid-cols-2 gap-8 border-t border-slate-300 pt-2.5">
                        <div className="text-center space-y-2">
                          <p className="text-[11px] font-bold text-slate-600">ผู้จัดทำเอกสาร / PREPARED BY</p>
                          <div className="border-b border-dashed border-slate-400 w-3/4 mx-auto pt-5" />
                          <div className="text-[11px] text-slate-500">
                            <p>(........................................................)</p>
                            <p className="mt-0.5">วันที่ ..... / ..... / .........</p>
                          </div>
                        </div>

                        <div className="text-center space-y-2">
                          <p className="text-[11px] font-bold text-slate-600">ผู้อนุมัติสั่งซื้อ / AUTHORIZED BY</p>
                          <div className="border-b border-dashed border-slate-400 w-3/4 mx-auto pt-5" />
                          <div className="text-[11px] text-slate-500">
                            <p>(........................................................)</p>
                            <p className="mt-0.5">วันที่ ..... / ..... / .........</p>
                          </div>
                        </div>
                      </div>
                </div>
              </div>
            )}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
