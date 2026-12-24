import { formatCurrency, formatListDateTime } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Ban, CreditCard, User, Printer, FileText, Edit3, RotateCcw, History, ClipboardList, Image as ImageIcon, MessageCircle, Store } from "lucide-react";
import { startOrderBillShare, type ShareableOrder } from "@/lib/pos/bill-image-actions";
import { printOrderPickingSlip } from "@/lib/pos/picking";
import { usePosLevels } from "@/lib/pos/pos-add";
import type { PriceLevel } from "@shared/price-level";
import { isCreditOrderFullyPaid, isOrderCredit, orderRowLineTotal, type OrderAction, type OrderRow } from "./order-shared";
import { LineDiscountText } from "@/components/common/LineDiscountText";
import { OrderPaymentsList } from "./OrderPaymentsList";
import { orderCustomerName } from "@/lib/order-customer";

interface Props {
  isDetailOpen: boolean;
  setIsDetailOpen: (open: boolean) => void;
  currentOrder: OrderRow | null;
  handleOpenCreditHistory: OrderAction;
  handleOpenA4Receipt: OrderAction;
  handleOpenBillingNoteA4?: OrderAction;
  handleOpenSlipReceipt: OrderAction;
  handleStartEditPayment: OrderAction;
  handleStartEditItems: OrderAction;
  handleStartVoid: OrderAction;
  setReturnOrderId: (id: string | null) => void;
}

/** Details of one order with its print / edit actions. */
export function OrderDetailDialog({
  isDetailOpen, setIsDetailOpen, currentOrder, handleOpenCreditHistory, handleOpenA4Receipt, handleOpenBillingNoteA4, handleOpenSlipReceipt,
  handleStartEditPayment, handleStartEditItems, handleStartVoid, setReturnOrderId,
}: Props) {
  const levels = usePosLevels();
  return (
    <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
      <DialogContent className="bg-white border-slate-200 text-slate-900 w-[95vw] max-w-3xl max-h-[90vh] overflow-y-auto p-5 sm:p-7 rounded-3xl shadow-2xl">
        <DialogHeader className="border-b border-slate-200 pb-3">
          <DialogTitle className="flex justify-between items-center mr-4 gap-2">
            <span className="text-xl font-semibold text-slate-900 flex flex-wrap items-baseline gap-2">
              <span>รายละเอียดออเดอร์</span>
              {currentOrder?.orderNumber && (
                <span className="doc-no text-xs font-normal text-slate-400">#{currentOrder.orderNumber}</span>
              )}
            </span>
            {currentOrder?.status === "VOIDED" || currentOrder?.status === "CANCELLED" ? (
              <Badge className="bg-rose-100 text-rose-700 border-rose-300 text-xs px-3 py-1 font-bold">
                ยกเลิกแล้ว
              </Badge>
            ) : isOrderCredit(currentOrder) ? (
              isCreditOrderFullyPaid(currentOrder) ? (
                <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-bold text-xs px-3 py-1">
                  สำเร็จ
                </Badge>
              ) : (
                <Badge className="bg-amber-100 text-amber-900 border-amber-300 font-bold text-xs px-3 py-1">
                  เงินเชื่อ
                </Badge>
              )
            ) : (
              <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-bold text-xs px-3 py-1">
                สำเร็จ
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {currentOrder && (
          <div className="space-y-4 py-2 text-xs">
            {/* Top Details Box */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-200">
              <div>
                <span className="text-slate-500 block mb-0.5">ชื่อลูกค้า</span>
                <span className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-sky-600" />
                  {orderCustomerName(currentOrder) || "ลูกค้าทั่วไป"}
                </span>
                {(currentOrder.priceLevel ?? 1) > 1 && (
                  <span className="block text-sub text-muted-foreground mt-0.5" data-testid="order-price-level">ราคา: {levels.names[currentOrder.priceLevel as PriceLevel]}</span>
                )}
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5">ยอดสุทธิ</span>
                <span className="font-black text-slate-900 text-base tabular-nums">
                  {formatCurrency(currentOrder.totalAmount || currentOrder.total || 0)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block mb-0.5">วันที่ / เวลาขาย</span>
                <span className="font-bold text-slate-900 text-sm tabular-nums">{formatListDateTime(currentOrder.createdAt)}</span>
              </div>
              {currentOrder.voidReason && (
                <div className="col-span-1 sm:col-span-3 pt-2 border-t border-slate-200">
                  <span className="text-rose-600 font-bold block mb-0.5">เหตุผลที่ยกเลิก:</span>
                  <span className="text-slate-700 bg-rose-50 p-2 rounded-xl border border-rose-200 block">
                    {currentOrder.voidReason}
                  </span>
                </div>
              )}
            </div>

            {/* Items Table */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden">
              <Table>
                <TableHeader >
                  <TableRow>
                    <TableHead >รายการสินค้า</TableHead>
                    <TableHead className="text-center">จำนวน</TableHead>
                    <TableHead className="text-right">ราคา/หน่วย</TableHead>
                    <TableHead className="text-right">รวม</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100">
                  {(currentOrder.items || []).map((item, idx: number) => (
                    <TableRow key={idx}>
                      <TableCell className="font-medium text-fg">
                        {item.name || item.productName || "สินค้า"}
                        <LineDiscountText item={item} />
                      </TableCell>
                      <TableCell className="text-center doc-no font-medium">
                        {item.quantity} {item.unitName || "ชิ้น"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(item.unitPrice || item.price || 0)}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatCurrency(orderRowLineTotal(item))}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Financial Calculation Summary */}
            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 space-y-1.5">
              <div className="flex justify-between text-slate-600">
                <span>รวมราคาสินค้า:</span>
                <span className="tabular-nums font-bold">{formatCurrency(currentOrder.subtotal || currentOrder.totalAmount || 0)}</span>
              </div>
              {(currentOrder.billDiscountAmount ?? 0) > 0 && (
                <div className="flex justify-between text-rose-600 font-semibold">
                  <span>ส่วนลดท้ายบิล:</span>
                  <span className="tabular-nums">-{formatCurrency(currentOrder.billDiscountAmount)}</span>
                </div>
              )}
              {(currentOrder.pointsDiscountAmount ?? 0) > 0 && (
                <div className="flex justify-between text-amber-800 font-bold">
                  <span>ส่วนลดแต้มสะสม:</span>
                  <span className="tabular-nums">-{formatCurrency(currentOrder.pointsDiscountAmount)}</span>
                </div>
              )}
              <div className="flex justify-between items-center pt-2 border-t border-slate-200 text-slate-900">
                <span className="font-bold text-sm">ยอดเงินรวมสุทธิ:</span>
                <span className="font-semibold text-2xl text-indigo-700 tabular-nums">
                  {formatCurrency(currentOrder.totalAmount || currentOrder.total || 0)}
                </span>
              </div>
              <OrderPaymentsList payments={currentOrder.payments} />
            </div>

            {/* Action Buttons inside Modal */}
            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200">
              <div className="flex flex-wrap gap-2">
                {isOrderCredit(currentOrder) ? (
                  <>
                    <Button
                      size="sm"
                      onClick={(e) => handleOpenCreditHistory(currentOrder, e)}
                      className="bg-amber-600 hover:bg-amber-700 text-white gap-1.5"
                    >
                      <History className="w-4 h-4" />
                      <span>ประวัติชำระ & ออกใบเสร็จ</span>
                    </Button>
                    {isCreditOrderFullyPaid(currentOrder) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => handleOpenA4Receipt(currentOrder, e)}
                        className="border-indigo-300 text-indigo-700 hover:bg-indigo-50 gap-1.5"
                      >
                        <FileText className="w-4 h-4" />
                        <span>พิมพ์ใบเสร็จ (A4)</span>
                      </Button>
                    ) : handleOpenBillingNoteA4 ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => handleOpenBillingNoteA4(currentOrder, e)}
                        className="border-amber-300 text-amber-800 hover:bg-amber-50 gap-1.5"
                      >
                        <FileText className="w-4 h-4" />
                        <span>พิมพ์ใบวางบิล (A4)</span>
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <Button
                    size="sm"
                    onClick={(e) => handleOpenA4Receipt(currentOrder, e)}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
                  >
                    <FileText className="w-4 h-4" />
                    <span>พิมพ์ใบเสร็จเต็มรูปแบบ (A4)</span>
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => handleOpenSlipReceipt(currentOrder, e)}
                  className="border-slate-300 text-slate-700 gap-1.5"
                >
                  <Printer className="w-4 h-4" />
                  <span>พิมพ์สลิป 80mm</span>
                </Button>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => {
                    e.stopPropagation();
                    void printOrderPickingSlip(currentOrder);
                  }}
                  title="ใบจัดของ: ชื่อสินค้า หน่วย จำนวน ไม่มีราคา (พิมพ์ซ้ำ)"
                  className="border-slate-300 text-slate-700 gap-1.5"
                >
                  <ClipboardList className="w-4 h-4" />
                  <span>พิมพ์ใบจัดของ</span>
                </Button>
              </div>

              <div className="flex flex-wrap gap-2">
                {currentOrder.status !== "VOIDED" && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="order-detail-bill-copy"
                      onClick={() => startOrderBillShare('copy', currentOrder as ShareableOrder)}
                      title="คัดลอกรูปบิล (พร้อมวิธีชำระเงิน) ไปวางในแชทลูกค้า"
                      className="border-indigo-300 text-indigo-700 hover:bg-indigo-50"
                    >
                      <ImageIcon className="w-3.5 h-3.5 mr-1" />
                      รูปบิล
                    </Button>
                    <Button
                      size="sm"
                      data-testid="order-detail-bill-line"
                      disabled={!currentOrder.customerId}
                      onClick={() => startOrderBillShare('line', currentOrder as ShareableOrder)}
                      title={currentOrder.customerId ? 'ส่งรูปบิลไปที่ LINE ของลูกค้าสมาชิกเจ้าของบิล' : 'บิลนี้ไม่ได้ระบุลูกค้าสมาชิก'}
                      className="bg-[#06C755] hover:bg-[#05b14c] text-white"
                    >
                      <MessageCircle className="w-3.5 h-3.5 mr-1" />
                      ส่ง LINE
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="order-detail-bill-shop"
                      onClick={() => startOrderBillShare('shop', currentOrder as ShareableOrder)}
                      title="ส่งรูปบิลเข้ากลุ่ม LINE ของร้าน แล้วส่งต่อให้ลูกค้า"
                      className="border-[#06C755] text-emerald-800 hover:bg-emerald-50"
                    >
                      <Store className="w-3.5 h-3.5 mr-1" />
                      ไลน์ร้าน
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(e) => handleStartEditPayment(currentOrder, e)}
                      className="border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                    >
                      <CreditCard className="w-3.5 h-3.5 mr-1" />
                      เปลี่ยนวิธีชำระ
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(e) => handleStartEditItems(currentOrder, e)}
                      className="border-sky-300 text-sky-800 hover:bg-sky-50"
                    >
                      <Edit3 className="w-3.5 h-3.5 mr-1" />
                      แก้ไขในหน้าขาย
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setReturnOrderId(currentOrder.id)}
                      className="border-amber-300 text-amber-700 hover:bg-amber-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5 mr-1" />
                      รับคืนสินค้า
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(e) => handleStartVoid(currentOrder, e)}
                      className="border-rose-200 text-rose-600 hover:bg-rose-50"
                    >
                      <Ban className="w-3.5 h-3.5 mr-1" />
                      ยกเลิกบิล
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
