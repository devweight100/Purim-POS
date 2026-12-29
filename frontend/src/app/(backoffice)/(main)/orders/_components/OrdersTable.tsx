import { formatCurrency, formatListDateTime } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusChip } from '@/components/ui/status-chip';
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import {
  Ban,
  CreditCard,
  User,
  RefreshCw,
  Printer,
  FileText,
  Edit3,
  RotateCcw,
  MoreVertical,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  History,
  Image as ImageIcon,
  MessageCircle, Store,
} from "lucide-react";
import { startOrderBillShare, type ShareableOrder } from "@/lib/pos/bill-image-actions";
import { LoadErrorState } from "@/components/common/LoadErrorState";
import { ROW_NAV_CLASS, useRowNav } from "@/lib/use-row-nav";
import { isCreditOrderFullyPaid, isOrderCredit, type OrderAction, type OrderRow } from "./order-shared";
import { orderCustomerName } from "@/lib/order-customer";

interface Props {
  loading: boolean;
  loadError: string | null;
  fetchOrders: () => Promise<void>;
  paginatedOrders: OrderRow[];
  filteredCount: number;
  currentPage: number;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  pageSize: number;
  changePageSize: (size: number) => void;
  totalPages: number;
  handleRowClick: (order: OrderRow) => void;
  handleOpenCreditHistory: OrderAction;
  handleOpenA4Receipt: OrderAction;
  handleOpenBillingNoteA4?: OrderAction;
  handleOpenSlipReceipt: OrderAction;
  handleStartEditPayment: OrderAction;
  handleStartEditItems: OrderAction;
  handleStartRepeatOrder: OrderAction;
  handleStartEditNote: OrderAction;
  handleStartVoid: OrderAction;
  setReturnOrderId: (id: string | null) => void;
}

/** Orders table with print / action buttons and pagination. */
export function OrdersTable({
  loading, loadError, fetchOrders, paginatedOrders, filteredCount, currentPage, setCurrentPage, pageSize, changePageSize,
  totalPages, handleRowClick, handleOpenCreditHistory, handleOpenA4Receipt, handleOpenBillingNoteA4, handleOpenSlipReceipt, handleStartEditPayment,
  handleStartEditItems, handleStartRepeatOrder, handleStartEditNote, handleStartVoid, setReturnOrderId,
}: Props) {
  const nav = useRowNav(paginatedOrders.length, (i) => handleRowClick(paginatedOrders[i]));
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader >
            <TableRow className="hover:bg-transparent">
              <TableHead data-mid="hide" className="hidden xl:table-cell text-center w-12">#</TableHead>
              <TableHead data-testid="orders-th-customer">ลูกค้า / ผู้ซื้อ</TableHead>
              <TableHead className="text-right" data-testid="orders-th-total">ยอดสุทธิ</TableHead>
              <TableHead data-testid="orders-th-datetime">วันที่ / เวลา</TableHead>
              <TableHead>ชำระโดย</TableHead>
              <TableHead data-narrow="hide" className="text-right">รายการ</TableHead>
              <TableHead className="text-center">สถานะ</TableHead>
              <TableHead data-testid="orders-th-number">เลขที่บิล</TableHead>
              <TableHead className="text-center">
                พิมพ์ / จัดการ
              </TableHead>
            </TableRow>
          </TableHeader>

          <TableBody className="divide-y divide-slate-100" {...nav.bodyProps}>
            {loading ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center text-subtle">
                  <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
                  กำลังโหลดข้อมูลออเดอร์...
                </TableCell>
              </TableRow>
            ) : loadError ? (
              <TableRow>
                <TableCell colSpan={9}>
                  <LoadErrorState message={loadError} onRetry={() => void fetchOrders()} />
                </TableCell>
              </TableRow>
            ) : paginatedOrders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center text-subtle">
                  <div className="flex flex-col items-center gap-2">
                    <FileText className="w-8 h-8 text-subtle" />
                    <span className="font-medium text-muted-foreground">ไม่พบข้อมูลออเดอร์ตามเงื่อนไข</span>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              paginatedOrders.map((order, idx) => {
                const isVoid = order.status === "VOIDED" || order.status === "CANCELLED";
                const isCredit = isOrderCredit(order);
                const isCreditFullySettled = isCreditOrderFullyPaid(order);
                const itemsCount = order.items?.length || order.itemCount || 0;
                const total = order.totalAmount || order.total || 0;
                const resolvedCustomer = orderCustomerName(order);

                return (
                  <TableRow
                    key={order.id || order.orderNumber}
                    className={`hover:bg-slate-50/70 transition-colors ${ROW_NAV_CLASS}`}
                    {...nav.rowProps(idx)}
                  >
                    {/* 1. Index (ลำดับ) */}
                    <TableCell data-mid="hide" className="hidden xl:table-cell text-center doc-no whitespace-nowrap font-medium text-muted-foreground">
                      {(currentPage - 1) * pageSize + idx + 1}
                    </TableCell>

                    {/* 2. Customer Name (Primary leading column) */}
                    <TableCell data-testid="orders-col-customer">
                      <div className="flex items-center gap-1.5 min-w-32 xl:min-w-40">
                        <User className={`w-3.5 h-3.5 shrink-0 ${resolvedCustomer ? "text-indigo-500" : "text-subtle"}`} />
                        <span className={`line-clamp-2 break-words ${resolvedCustomer ? "font-semibold text-slate-900" : "text-slate-600"}`}>
                          {resolvedCustomer || "ลูกค้าทั่วไป"}
                        </span>
                      </div>
                    </TableCell>

                    {/* 3. Total Amount (Prominent second column) */}
                    <TableCell className="text-right whitespace-nowrap" data-testid="orders-col-total">
                      <span className={isVoid ? "line-through text-slate-400 tabular-nums" : "font-bold text-slate-900 tabular-nums"}>
                        {formatCurrency(total)}
                      </span>
                    </TableCell>

                    {/* 4. Date & Time (Prominent third column) */}
                    <TableCell data-narrow="wrap" className="whitespace-nowrap" data-testid="orders-col-datetime">
                      <span className="font-medium text-slate-800 tabular-nums">
                        {formatListDateTime(order.createdAt)}
                      </span>
                    </TableCell>

                    {/* 5. Payment Channel */}
                    <TableCell>
                      <span className="whitespace-nowrap text-fg">
                        {order.payments && order.payments.length > 0
                          ? Array.from(new Set(order.payments.map((p) => paymentLabel(p.method)))).join(' + ')
                          : order.paymentMethod || 'เงินสด'}
                      </span>
                    </TableCell>

                    {/* 6. Items Count */}
                    <TableCell data-narrow="hide" className="text-right text-fg tabular-nums whitespace-nowrap">
                      {itemsCount} รายการ
                    </TableCell>

                    {/* 7. Status Badge */}
                    <TableCell className="text-center">
                      <div className="inline-flex flex-wrap items-center justify-center gap-1">
                        {isVoid ? (
                          // short label: "ยกเลิกแล้ว" made the table 11 px too wide at 1366x768 (docs/po-revert-copy.md)
                          <StatusChip tone="danger" className="line-through">
                            ยกเลิก
                          </StatusChip>
                        ) : isCredit ? (
                          isCreditFullySettled ? (
                            <StatusChip tone="success">
                              สำเร็จ
                            </StatusChip>
                          ) : (
                            <StatusChip tone="warning">
                              เงินเชื่อ
                            </StatusChip>
                          )
                        ) : order.isSynced === false ? (
                          <StatusChip tone="warning">
                            ออฟไลน์
                          </StatusChip>
                        ) : (
                          <StatusChip tone="success">
                            สำเร็จ
                          </StatusChip>
                        )}
                        {order.hasClaims && (
                          <StatusChip tone="warning">เคลมแล้ว</StatusChip>
                        )}
                      </div>
                    </TableCell>

                    {/* 8. De-emphasized Bill Number (trailing before actions) */}
                    <TableCell className="whitespace-nowrap" data-testid="orders-col-number">
                      <span className="doc-no text-xs text-slate-400 whitespace-nowrap">{order.orderNumber}</span>
                    </TableCell>

                    {/* 9. Action & Print Buttons */}
                    <TableCell className="text-center w-px whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="flex flex-nowrap items-center justify-center gap-btn">
                        {/* If Credit Bill -> Always show the Payment History button */}
                        {isCredit ? (
                          <Button
                            size="sm"
                            onClick={(e) => handleOpenCreditHistory(order, e)}
                            variant="outline"
                            title="ดูประวัติการชำระเงินเชื่อ และพิมพ์ใบเสร็จตามจริง"
                                aria-label="ประวัติชำระ"
                          >
                            <History className="w-3.5 h-3.5" />
                            <span data-act-label>ประวัติชำระ</span>
                          </Button>
                        ) : (
                          /* Standard A4 Print Button */
                          <Button
                            size="sm"
                            onClick={(e) => handleOpenA4Receipt(order, e)}
                            variant="outline"
                            title="พิมพ์ใบเสร็จรับเงิน / ใบกำกับภาษีเต็มรูปแบบ (A4)"
                                aria-label="พิมพ์ A4"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span data-act-label>พิมพ์ A4</span>
                          </Button>
                        )}

                        {/* 80mm Slip Print Button */}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => handleOpenSlipReceipt(order, e)}
                          className="text-fg border-slate-300 hover:bg-slate-100"
                          title="พิมพ์สลิป 80mm"
                                aria-label="80mm"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span data-act-label>80mm</span>
                        </Button>

                        {/* More Options Dropdown */}
                        <DropdownMenu>
                          <DropdownMenuTrigger className="inline-flex items-center justify-center size-8 text-muted-foreground border border-border rounded-lg bg-background hover:bg-muted transition-colors cursor-pointer">
                            <MoreVertical className="w-4 h-4" />
                          </DropdownMenuTrigger>

                          <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-2xl bg-white shadow-xl border border-slate-200 text-sub">
                            {isCredit ? (
                              <>
                                <DropdownMenuItem
                                  onClick={(e) => handleOpenCreditHistory(order, e)}
                                  className="font-medium text-warn py-2 rounded-xl cursor-pointer bg-amber-50/50 hover:bg-amber-100"
                                >
                                  <History className="w-4 h-4 mr-2 text-warn" />
                                  ประวัติชำระ & ออกใบเสร็จตามจริง
                                </DropdownMenuItem>
                                {!isCreditFullySettled && !isVoid && handleOpenBillingNoteA4 && (
                                  <DropdownMenuItem
                                    onClick={(e) => handleOpenBillingNoteA4(order, e)}
                                    className="font-medium text-amber-800 py-2 rounded-xl cursor-pointer"
                                  >
                                    <FileText className="w-4 h-4 mr-2 text-amber-700" />
                                    พิมพ์ใบวางบิล / ใบแจ้งหนี้ (A4)
                                  </DropdownMenuItem>
                                )}
                                {isCreditFullySettled && !isVoid && (
                                  <DropdownMenuItem
                                    onClick={(e) => handleOpenA4Receipt(order, e)}
                                    className="font-medium text-indigo-700 py-2 rounded-xl cursor-pointer"
                                  >
                                    <FileText className="w-4 h-4 mr-2" />
                                    พิมพ์ใบเสร็จเต็มรูปแบบ (A4)
                                  </DropdownMenuItem>
                                )}
                              </>
                            ) : (
                              <DropdownMenuItem
                                onClick={(e) => handleOpenA4Receipt(order, e)}
                                className="font-medium text-indigo-700 py-2 rounded-xl cursor-pointer"
                              >
                                <FileText className="w-4 h-4 mr-2" />
                                พิมพ์ใบเสร็จเต็มรูปแบบ (A4)
                              </DropdownMenuItem>
                            )}

                            <DropdownMenuItem
                              onClick={(e) => handleOpenSlipReceipt(order, e)}
                              className="font-medium text-fg py-2 rounded-xl cursor-pointer"
                            >
                              <Printer className="w-4 h-4 mr-2" />
                              พิมพ์สลิปใบเสร็จ 80mm
                            </DropdownMenuItem>

                            {!isVoid && (
                              <>
                                <DropdownMenuItem
                                  data-testid="orders-bill-copy"
                                  onClick={() => startOrderBillShare('copy', order as ShareableOrder)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer"
                                >
                                  <ImageIcon className="w-4 h-4 mr-2 text-indigo-600" />
                                  คัดลอกรูปบิล
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  data-testid="orders-bill-line"
                                  disabled={!order.customerId}
                                  onClick={() => startOrderBillShare('line', order as ShareableOrder)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer"
                                >
                                  <MessageCircle className="w-4 h-4 mr-2 text-[#06C755]" />
                                  ส่งรูปบิลทาง LINE
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  data-testid="orders-bill-shop"
                                  onClick={() => startOrderBillShare('shop', order as ShareableOrder)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer"
                                >
                                  <Store className="w-4 h-4 mr-2 text-[#06C755]" />
                                  ส่งรูปบิลไปไลน์ร้าน
                                </DropdownMenuItem>
                              </>
                            )}

                            <DropdownMenuSeparator className="my-1" />

                            {/* a cancelled bill: pull its lines back into the POS cart (owner 2026-12-29, docs/po-revert-copy.md) */}
                            {isVoid && (
                              <DropdownMenuItem
                                data-testid="orders-repeat-cancelled"
                                onClick={(e) => handleStartRepeatOrder(order, e)}
                                className="font-medium text-fg py-2 rounded-xl cursor-pointer hover:bg-slate-50"
                              >
                                <RotateCcw className="w-4 h-4 mr-2 text-indigo-600" />
                                ดึงรายการกลับใส่ตะกร้า
                              </DropdownMenuItem>
                            )}

                            {!isVoid && (
                              <>
                                <DropdownMenuItem
                                  onClick={(e) => handleStartEditPayment(order, e)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer hover:bg-slate-50"
                                >
                                  <CreditCard className="w-4 h-4 mr-2 text-ok" />
                                  เปลี่ยนวิธีชำระเงิน
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={(e) => handleStartEditItems(order, e)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer hover:bg-slate-50"
                                >
                                  <Edit3 className="w-4 h-4 mr-2 text-sky-600" />
                                  ดึงไปแก้ไขในหน้าขาย (POS)
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={(e) => handleStartRepeatOrder(order, e)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer hover:bg-slate-50"
                                >
                                  <RotateCcw className="w-4 h-4 mr-2 text-indigo-600" />
                                  สั่งซ้ำ (ลงตะกร้า)
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={(e) => handleStartEditNote(order, e)}
                                  className="font-medium text-fg py-2 rounded-xl cursor-pointer hover:bg-slate-50"
                                >
                                  <FileText className="w-4 h-4 mr-2 text-warn" />
                                  แก้ไขหมายเหตุ / โน้ต
                                </DropdownMenuItem>

                                <DropdownMenuSeparator className="my-1" />

                                <DropdownMenuItem
                                  onClick={(e) => { e?.stopPropagation?.(); setReturnOrderId(order.id); }}
                                  className="font-medium text-warn py-2 rounded-xl cursor-pointer hover:bg-amber-50"
                                >
                                  <RotateCcw className="w-4 h-4 mr-2" />
                                  รับคืนสินค้าบางรายการ
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={(e) => handleStartVoid(order, e)}
                                  className="font-medium text-danger py-2 rounded-xl cursor-pointer hover:bg-rose-50"
                                >
                                  <Ban className="w-4 h-4 mr-2" />
                                  ยกเลิกบิลนี้ (Void)
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* ─── PAGINATION ─── */}
      <div className="p-3.5 sm:px-6 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
        <div className="text-slate-500 font-medium">
          แสดงรายการที่{" "}
          <span className="font-bold text-slate-800">
            {filteredCount === 0 ? 0 : (currentPage - 1) * pageSize + 1}
          </span>{" "}
          -{" "}
          <span className="font-bold text-slate-800">
            {Math.min(currentPage * pageSize, filteredCount)}
          </span>{" "}
          จากทั้งหมด <span className="font-bold text-slate-800">{filteredCount.toLocaleString()}</span> บิล
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-slate-600">
            <span>แสดงหน้าละ:</span>
            <select
              value={pageSize}
              onChange={(e) => changePageSize(Number(e.target.value))}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 font-bold text-slate-800 outline-none focus:border-indigo-500 shadow-2xs"
            >
              <option value={15}>15 บิล</option>
              <option value={30}>30 บิล</option>
              <option value={50}>50 บิล</option>
              <option value={100}>100 บิล</option>
            </select>
          </div>

          <div className="flex items-center gap-btn">
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(1)}
              className="h-8 w-8 p-0 text-slate-600"
              title="หน้าแรก"
            >
              <ChevronsLeft className="w-4 h-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="h-8 w-8 p-0 text-slate-600"
              title="หน้าก่อนหน้า"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>

            <div className="px-3 font-bold text-slate-800">
              หน้า {currentPage} / {totalPages}
            </div>

            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="h-8 w-8 p-0 text-slate-600"
              title="หน้าถัดไป"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage(totalPages)}
              className="h-8 w-8 p-0 text-slate-600"
              title="หน้าสุดท้าย"
            >
              <ChevronsRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Payment method as plain text (เงินสด / QR / บัตร / เงินเชื่อ / โอนเงิน). */
function paymentLabel(method?: string): string {
  if (method === 'CASH') return 'เงินสด';
  if (method === 'QR_PROMPTPAY') return 'QR';
  if (method === 'TRANSFER') return 'โอนเงิน';
  if (method === 'CREDIT_CARD') return 'บัตร';
  if (method === 'CREDIT_DEBT' || method === 'DEBT' || method === 'CREDIT_NOTE' || method === 'CREDIT') return 'เงินเชื่อ';
  return method || 'เงินสด';
}
