import { useRouter } from 'next/navigation';
import { normDocNameMode, type DocNameMode } from '@shared/product-names';
import { DocNameModeToggle } from '@/components/common/DocNameModeToggle';
import { PoLineName } from './PoLineName';
import { baseQtyOf, normVatType } from '@shared/po-calc';
import { formatCurrency, formatListDateTime } from '@/lib/utils';
import {
  Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogFooter
} from '@/components/ui/dialog';
import {
  Eye, CheckCircle, PackageOpen, Image as ImageIcon, Sparkles, Pencil, Ban, RotateCcw, Copy
} from 'lucide-react';
import { formatQty } from '@/lib/qty';
import { lineUnitName, lineVatRate, receivedValue, type PreviewTarget, type PurchaseOrder } from './po-shared';
import { poStatusBadge } from './PoStatusBadge';

type PoAction = (po: PurchaseOrder, e?: React.MouseEvent) => void;

interface Props {
  isDetailOpen: boolean;
  setIsDetailOpen: (open: boolean) => void;
  currentPo: PurchaseOrder | null;
  openImagePreview: (product: PreviewTarget, e?: React.MouseEvent) => void;
  openIssueConfirmDialog: PoAction;
  openReceiveDialog: PoAction;
  openEditDialog: PoAction;
  /** "คัดลอกเป็นใบใหม่" (docs/po-revert-copy.md) */
  openCopyDialog: PoAction;
  /** "ย้อนเป็นร่าง": issued, nothing received / paid */
  revertToDraft: PoAction;
  openStatusChangeDialog: PoAction;
  openCancelDialog: PoAction;
  openPdfModal: PoAction;
  setReturnPo: (po: PurchaseOrder | null) => void;
  /** "ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต" changed (saved on the PO) */
  onDocNameModeChange: (po: PurchaseOrder, mode: DocNameMode) => void;
  docNameModeBusy?: boolean;
}

/** Details of one purchase order with its actions. */
export function PoDetailDialog({
  isDetailOpen, setIsDetailOpen, currentPo, openImagePreview, openIssueConfirmDialog, openReceiveDialog,
  openEditDialog, openCopyDialog, revertToDraft, openStatusChangeDialog, openCancelDialog, openPdfModal, setReturnPo, onDocNameModeChange, docNameModeBusy,
}: Props) {
  const router = useRouter();
  return (
    <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
      <DialogContent className="bg-white border-slate-200 text-slate-900 max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-4 text-xl font-bold text-slate-900">
            <span>รายละเอียดใบสั่งซื้อ {currentPo?.poNumber}</span>
            {currentPo && poStatusBadge(currentPo.status)}
          </DialogTitle>
        </DialogHeader>
        {currentPo && (
          <div className="space-y-6 py-4">
            <div className="grid grid-cols-2 gap-4 text-sm bg-slate-50 p-4 rounded-xl border border-slate-200">
              <div>
                <span className="text-slate-500 block mb-1">ผู้จำหน่าย</span>
                <span className="font-bold text-slate-900 text-base">{currentPo.supplier?.name || currentPo.supplierName}</span>
              </div>
              <div>
                <span className="text-slate-500 block mb-1">วันที่สร้าง</span>
                <span className="font-bold text-slate-900 text-base">{formatListDateTime(currentPo.createdAt)}</span>
              </div>
              <div className="col-span-2 border-t border-slate-200 pt-3">
                <DocNameModeToggle
                  label="ชื่อสินค้าบนเอกสาร (หน้าจอ / PDF / รับสินค้า)"
                  value={normDocNameMode(currentPo.docNameMode)}
                  onChange={(mode) => onDocNameModeChange(currentPo, mode)}
                  disabled={docNameModeBusy}
                />
              </div>
            </div>
            
            <div>
              <h4 className="font-bold text-slate-900 mb-3 border-b border-slate-200 pb-2">รายการสินค้าสั่งซื้อ</h4>
              <Table>
                <TableHeader >
                  <TableRow >
                    <TableHead className="w-12 text-center">ลำดับ</TableHead>
                    <TableHead >สินค้า</TableHead>
                    <TableHead className="text-right">สั่ง</TableHead>
                    <TableHead className="text-right">รับแล้ว</TableHead>
                    <TableHead className="text-right">ต้นทุน/หน่วย</TableHead>
                    <TableHead className="text-right">รวม (รวม VAT)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {currentPo.items?.map((item, idx: number) => (
                    <TableRow key={idx} className="border-slate-100 hover:bg-slate-50">
                      <TableCell className="text-center text-subtle font-medium">{idx + 1}</TableCell>
                      <TableCell className="text-fg font-medium flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => openImagePreview(item, e)}
                          className="w-7 h-7 rounded bg-slate-100 border border-slate-200 flex items-center justify-center text-subtle hover:text-sky-600 shrink-0"
                          title="ดูรูปภาพสินค้า"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                        </button>
                        <PoLineName item={item} />
                      </TableCell>
                      <TableCell className="text-right text-fg font-medium whitespace-nowrap">
                        {formatQty(item.quantity)} <span className="text-muted-foreground font-normal">{lineUnitName(item)}</span>
                        {(Number(item.unitFactor) || 1) > 1 && <span className="block text-sub text-muted-foreground font-normal">= {formatQty(baseQtyOf(item.quantity, item.unitFactor))} {item.product?.unit || 'ชิ้น'}</span>}
                      </TableCell>
                      <TableCell className="text-right text-ok font-medium whitespace-nowrap">{formatQty(Number(item.receivedQty ?? item.receivedQuantity) || 0)} <span className="text-muted-foreground font-normal">{lineUnitName(item)}</span></TableCell>
                      <TableCell className="text-right text-muted-foreground">{formatCurrency(item.unitCost)}</TableCell>
                      <TableCell className="text-right text-fg font-medium">
                        {formatCurrency(item.total !== undefined && item.total !== null ? Number(item.total) : item.quantity * item.unitCost)}
                        {normVatType(item.vatType) !== 'NONE' && (
                          <span className={`block text-[10px] font-semibold ${normVatType(item.vatType) === 'INCLUDED' ? 'text-emerald-700' : 'text-amber-700'}`}>
                            {normVatType(item.vatType) === 'INCLUDED' ? 'รวม' : '+'}VAT {lineVatRate(item.vatRate)}% ({formatCurrency(Number(item.vatAmount) || 0)})
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="text-right mt-4 pt-4 border-t border-slate-200 flex justify-end">
                <div className="w-80 bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2 text-left">
                  {Number(currentPo.discountAmount) > 0 && (
                    <div className="flex justify-between text-xs text-slate-600 font-medium">
                      <span>ส่วนลดรวม:</span>
                      <span className="tabular-nums font-bold text-rose-600">-{formatCurrency(Number(currentPo.discountAmount))}</span>
                    </div>
                  )}
                  {Number(currentPo.vatAmount) > 0 && (
                    <>
                      <div className="flex justify-between text-xs text-slate-600 font-medium">
                        <span>มูลค่าก่อนภาษี:</span>
                        <span className="tabular-nums font-bold text-slate-800">{formatCurrency(Number(currentPo.subtotalAmount))}</span>
                      </div>
                      <div className="flex justify-between text-xs text-slate-600 font-medium">
                        <span>ภาษีซื้อ (VAT):</span>
                        <span className="tabular-nums font-bold text-sky-700">{formatCurrency(Number(currentPo.vatAmount))}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-xs text-slate-600 font-medium">
                    <span>ยอดรวมบิลสั่งซื้อ:</span>
                    <span className="tabular-nums font-bold text-slate-800">{formatCurrency(currentPo.totalAmount)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-600 font-medium">
                    <span>มูลค่าสินค้าที่รับแล้ว (ตั้งเป็นหนี้):</span>
                    <span className="tabular-nums font-bold text-indigo-700">
                      {formatCurrency(
                        receivedValue(currentPo)
                      )}
                    </span>
                  </div>

                  {/* Paid / remaining come from the database (payment vouchers incl. credit-note deductions). */}
                  <div className="flex justify-between text-xs text-slate-600 font-medium">
                    <span>ชำระแล้ว (รวมหักใบลดหนี้):</span>
                    <span className="tabular-nums font-bold text-emerald-700">{formatCurrency(Number(currentPo.paidAmount || 0))}</span>
                  </div>
                  <div className="border-t border-slate-200 pt-2 flex justify-between font-semibold text-lg text-slate-900">
                    <span>ยอดค้างชำระ (ของที่รับแล้ว):</span>
                    <span className="text-rose-700 tabular-nums font-semibold">
                      {formatCurrency(
                        Math.max(
                          0,
                          Math.min(
                            Number(currentPo.remainingPayable ?? currentPo.totalAmount ?? 0),
                            receivedValue(currentPo) - Number(currentPo.paidAmount || 0),
                          ),
                        )
                      )}
                    </span>
                  </div>

                  {currentPo.status !== 'CANCELLED' && Number(currentPo.remainingPayable ?? 0) > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        setIsDetailOpen(false);
                        router.push('/payables');
                      }}
                      className="mt-2 w-full bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
                      title="ชำระเงินและหักใบลดหนี้ทำที่หน้าเจ้าหนี้การค้า เพื่อให้ยอดตรงกับฐานข้อมูล"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>ชำระเงิน / หักใบลดหนี้ ที่หน้าเจ้าหนี้การค้า</span>
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
        <DialogFooter className="flex justify-between items-center w-full sm:justify-between border-t border-slate-100 pt-4">
           <div className="flex gap-2 flex-wrap items-center">
              {currentPo?.status === 'DRAFT' && (
                <Button variant="outline" className="border-emerald-500 text-emerald-600 hover:bg-emerald-50" onClick={(e) => openIssueConfirmDialog(currentPo, e)}>
                  <CheckCircle className="w-4 h-4 mr-2" /> ออกใบสั่งซื้อ (Issue)
                </Button>
              )}
              {(currentPo?.status === 'ISSUED' || currentPo?.status === 'PARTIALLY_RECEIVED') && (
                <Button variant="outline" className="border-indigo-500 text-indigo-600 hover:bg-indigo-50" onClick={(e) => { setIsDetailOpen(false); openReceiveDialog(currentPo, e); }}>
                  <PackageOpen className="w-4 h-4 mr-2" /> รับสินค้า (GRN)
                </Button>
              )}
              {currentPo?.status === 'DRAFT' && (
                <Button variant="outline" className="border-amber-400 text-amber-700 hover:bg-amber-50" onClick={() => openEditDialog(currentPo)}>
                  <Pencil className="w-4 h-4 mr-2" /> แก้ไขใบสั่งซื้อ
                </Button>
              )}
              {/* sent to the supplier, nothing received / paid: back to a draft to edit (owner 2026-12-29) */}
              {currentPo && ['ISSUED', 'ORDERED', 'PENDING'].includes(currentPo.status) && !currentPo.items?.some((i) => Number(i.receivedQty) > 0) && !(Number(currentPo.paidAmount) > 0) && (
                <Button variant="outline" data-testid="po-revert-draft" className="border-amber-400 text-amber-700 hover:bg-amber-50" onClick={(e) => { setIsDetailOpen(false); revertToDraft(currentPo, e); }}>
                  <Pencil className="w-4 h-4 mr-2" /> ย้อนเป็นร่างเพื่อแก้ไข
                </Button>
              )}
              {currentPo && (
                <Button variant="outline" data-testid="po-copy-new" className="border-indigo-400 text-indigo-700 hover:bg-indigo-50" onClick={(e) => { setIsDetailOpen(false); openCopyDialog(currentPo, e); }}>
                  <Copy className="w-4 h-4 mr-2" /> คัดลอกเป็นใบใหม่
                </Button>
              )}
              {/* Status Change / Rollback Button in Detail Modal */}
              <Button variant="outline" className="border-indigo-400 text-indigo-700 hover:bg-indigo-50" onClick={(e) => { setIsDetailOpen(false); openStatusChangeDialog(currentPo!, e); }}>
                <RotateCcw className="w-4 h-4 mr-2" /> เปลี่ยน / ย้อนสถานะ
              </Button>
              {(currentPo?.status === 'PARTIALLY_RECEIVED' || currentPo?.status === 'COMPLETED' || currentPo?.status === 'RECEIVED') && (
                <Button variant="outline" className="border-amber-400 text-amber-700 hover:bg-amber-50" onClick={() => { setIsDetailOpen(false); setReturnPo(currentPo); }}>
                  <RotateCcw className="w-4 h-4 mr-2" /> คืนสินค้าให้บริษัท
                </Button>
              )}
              {currentPo?.status !== 'CANCELLED' && (
                <Button variant="outline" data-testid="po-cancel" className="border-rose-300 text-rose-600 hover:bg-rose-50" onClick={() => { setIsDetailOpen(false); openCancelDialog(currentPo!); }}>
                  <Ban className="w-4 h-4 mr-2" /> ยกเลิกใบสั่งซื้อ
                </Button>
              )}
           </div>
           <div className="flex gap-2">
             <Button variant="outline"  onClick={() => { if (currentPo) { setIsDetailOpen(false); openPdfModal(currentPo); } }}>
               <Eye className="w-4 h-4 mr-2" /> ดู/พิมพ์ PDF
             </Button>
             <Button variant="ghost" onClick={() => setIsDetailOpen(false)} className="text-slate-500 hover:text-slate-900 hover:bg-slate-100">ปิดหน้าต่าง</Button>
           </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
