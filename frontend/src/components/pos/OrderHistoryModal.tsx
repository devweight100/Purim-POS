import { useState, useEffect, useMemo, useRef } from 'react';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { apiFetch } from '@/lib/api';
import { formatCurrency, formatListDateTime } from '@/lib/utils';
import { useShiftStore } from '@/lib/store/shift-store';
import { storedLineDiscount, useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import { ensureCustomer, fetchCustomers } from '@/lib/customer-service';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';

import { fetchClaimedOrderIds } from '@/lib/claim-service';
import { ReceiptPdfModal, ReceiptData } from './ReceiptPdfModal';
import { ReceiptA4PdfModal, ReceiptA4Data } from './ReceiptA4PdfModal';
import { isCreditMethod, orderToA4Data, orderToReceiptData } from '@/lib/receipt-mapper';
import { orderCustomerName } from '@/lib/order-customer';
import { LineDiscountText } from '@/components/common/LineDiscountText';
import type { ApiOrderItem } from '@/lib/types';
import { PaymentModal } from './PaymentModal';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Clock, Search, Calendar, ChevronDown, FileText, RotateCcw, Ban, AlertTriangle, TrendingUp, Package, CreditCard, Edit3, ClipboardList, Image as ImageIcon, MessageCircle, Store } from 'lucide-react';
import { printOrderPickingSlip } from '@/lib/pos/picking';
import { startOrderBillShare, type ShareableOrder } from '@/lib/pos/bill-image-actions';
import { toast } from 'sonner';
import { addQty } from '@/lib/qty';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { storedVariantPicks, variantPicksNote } from '@shared/variant-picks';

/** A bill line as the history shows it (server order item plus display name / SKU). */
interface HistoryOrderItem {
  productId?: string;
  unitId?: string;
  unitName?: string;
  name?: string;
  productName?: string;
  sku?: string;
  quantity: number;
  price?: number;
  unitPrice?: number;
  lineTotal?: number;
  customPrice?: number | null;
  discountValue: number;
  discountType?: 'baht' | 'percent' | 'baht_line';
  discountPerUnit?: boolean;
  itemNote?: string;
  note?: string;
  product?: { name?: string; sku?: string } | null;
  [field: string]: unknown;
}

interface HistoryPayment {
  method: string;
  amount: number;
  referenceNo?: string;
}

/** A bill of the sales history (the server's order plus a few display fields). */
interface HistoryOrder {
  id: string;
  orderNumber?: string;
  status?: string;
  customerId?: string | null;
  /** the member of the bill as the server sends it (GET /orders) */
  customer?: { id?: string; name?: string | null; phone?: string | null } | null;
  customerName?: string;
  createdAt: string;
  total: number;
  totalAmount: number;
  subtotal: number;
  paymentMethod?: string;
  payments: HistoryPayment[];
  items: HistoryOrderItem[];
  claims: unknown[];
  hasClaims?: boolean;
  isSynced?: boolean;
  [field: string]: unknown;
}

/** Order as /orders returns it (only what is read here). */
type ServerOrder = Partial<HistoryOrder> & { id: string; createdAt: string };

interface OrderHistoryModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenPaymentModal?: () => void;
}

export function OrderHistoryModal({ open, onOpenChange, onOpenPaymentModal }: OrderHistoryModalProps) {
  const [orders, setOrders] = useState<HistoryOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'completed' | 'cancelled'>('completed');
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState<'today' | '7days' | 'this_month' | 'all'>('today');

  // Pagination state
  const [pageSize, setPageSize] = useState(8);
  const [currentPage, setCurrentPage] = useState(1);

  // PDF Receipt Modal state
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptData | null>(null);
  const [selectedReceiptOrder, setSelectedReceiptOrder] = useState<HistoryOrder | null>(null);
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);
  const [selectedA4Receipt, setSelectedA4Receipt] = useState<ReceiptA4Data | null>(null);
  const [isA4ReceiptOpen, setIsA4ReceiptOpen] = useState(false);

  // 1. View Items Breakdown Modal State
  const [viewItemsOrder, setViewItemsOrder] = useState<HistoryOrder | null>(null);

  // 2. Repeat Order Confirmation State (Warning before clearing cart)
  const [repeatConfirmOrder, setRepeatConfirmOrder] = useState<HistoryOrder | null>(null);

  // 3. Edit Payment Method State
  const [editPaymentOrder, setEditPaymentOrder] = useState<HistoryOrder | null>(null);
  const [newPaymentMethod, setNewPaymentMethod] = useState<string>('CASH');

  // 4. Edit Line Items & Re-checkout Confirmation State
  const [editItemsTargetOrder, setEditItemsTargetOrder] = useState<HistoryOrder | null>(null);

  // Void confirmation state
  const [voidTargetOrder, setVoidTargetOrder] = useState<HistoryOrder | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const cart = useCartStore();
  const { products } = useProductStore();
  const shiftStore = useShiftStore();

  const fetchOrders = async () => {
    setLoading(true);
    try {
      const ordersRes = await apiFetch('/orders?limit=100');
      const fetchedBackend: ServerOrder[] = ordersRes?.data || (Array.isArray(ordersRes) ? ordersRes : []);
      // bills of this list with a claim (by order id or bill number, over every claim; was the newest 500 claims)
      const claimedOrderMap = await fetchClaimedOrderIds(fetchedBackend.map((o) => o.id).filter(Boolean)).catch(() => new Set<string>());

      // Orders come from the server only (unsent offline bills wait in the outbox)
      const combinedMap = new Map<string, HistoryOrder>();

      fetchedBackend.forEach((bOrder) => {
        const key = bOrder.orderNumber || bOrder.id;
        const existing = combinedMap.get(key);
        const hasClaims =
          (Array.isArray(bOrder.claims) && bOrder.claims.length > 0) ||
          claimedOrderMap.has(key) ||
          claimedOrderMap.has(bOrder.id) ||
          (!!bOrder.orderNumber && claimedOrderMap.has(bOrder.orderNumber));

        const bItems = Array.isArray(bOrder.items)
          ? bOrder.items.map((it) => ({
              ...it,
              name: it.product?.name || it.name || 'สินค้า',
              sku: it.product?.sku || it.sku || '',
            }))
          : [];

        combinedMap.set(key, {
          ...bOrder,
          ...(existing || {}),
          hasClaims,
          // member bills come with `customer: { name }` (no customerName column): list, detail, search, repeat
          customerName: orderCustomerName(bOrder) ?? undefined,
          claims: bOrder.claims || existing?.claims || [],
          items: existing?.items && existing.items.length > 0 ? existing.items : bItems,
          total: Number(bOrder.totalAmount || bOrder.total || existing?.total || 0),
          totalAmount: Number(bOrder.totalAmount || bOrder.total || existing?.total || 0),
          subtotal: Number(bOrder.subtotal || existing?.subtotal || 0),
          payments: bOrder.payments || existing?.payments || [],
          isSynced: true,
        });
      });

      const list = Array.from(combinedMap.values()).sort((a, b) => {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

      setOrders(list);
      setLoadError(null);
    } catch (err) {
      setOrders([]);
      setLoadError(errorMessage(err, 'ดึงข้อมูลประวัติการขายไม่สำเร็จ'));
    } finally {
      setLoading(false);
    }
  };

  // Opening shows the first page with a loading state, then loads the bills from the server
  // Closing clears the search (owner 2027-01-02: the old search was still there when the window was opened again;
  // docs/pos-history-search-reset.md)
  const openChanged = useHasChanged(open);
  if (openChanged && open) {
    setCurrentPage(1);
    setLoading(true);
  }
  if (openChanged && !open && search) setSearch('');
  useEffect(() => {
    if (!open) return;
    const load = async () => {
      await fetchOrders();
    };
    void load();
  }, [open]);

  // Filter orders by date range and search query (without tab filter)
  const dateFilteredOrders = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    return orders.filter((order) => {
      // 1. Date Range Filter
      const orderTime = new Date(order.createdAt).getTime();
      if (dateRange === 'today' && orderTime < todayStart) return false;
      if (dateRange === '7days' && orderTime < todayStart - 7 * 24 * 60 * 60 * 1000) return false;
      if (dateRange === 'this_month') {
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
        if (orderTime < monthStart) return false;
      }

      // 2. Search Filter
      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const numMatch = order.orderNumber?.toLowerCase().includes(q);
        const custMatch = order.customerName?.toLowerCase().includes(q);
        const itemMatch = order.items?.some((i) => i.name?.toLowerCase().includes(q));
        if (!numMatch && !custMatch && !itemMatch) return false;
      }

      return true;
    });
  }, [orders, dateRange, search]);

  // Counts based strictly on dateFilteredOrders
  const completedCount = useMemo(() => {
    return dateFilteredOrders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'VOIDED').length;
  }, [dateFilteredOrders]);

  const cancelledCount = useMemo(() => {
    return dateFilteredOrders.filter((o) => o.status === 'CANCELLED' || o.status === 'VOIDED').length;
  }, [dateFilteredOrders]);

  // Filter orders by tab
  const filteredOrders = useMemo(() => {
    return dateFilteredOrders.filter((order) => {
      const isCancelled = order.status === 'CANCELLED' || order.status === 'VOIDED';
      if (activeTab === 'completed' && isCancelled) return false;
      if (activeTab === 'cancelled' && !isCancelled) return false;
      return true;
    });
  }, [dateFilteredOrders, activeTab]);

  // Summary stats
  const totalSalesAmount = useMemo(() => {
    return filteredOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
  }, [filteredOrders]);

  // Paginated orders
  const totalPages = Math.ceil(filteredOrders.length / pageSize) || 1;
  const paginatedOrders = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, currentPage, pageSize]);

  const isHistoryOrderCredit = (order: HistoryOrder) =>
    isCreditMethod(order.paymentMethod) || (order.payments || []).some((p) => isCreditMethod(p.method));

  // Handle viewing receipt PDF (80mm)
  const handleViewReceipt = (order: HistoryOrder) => {
    const receiptData: ReceiptData = orderToReceiptData(order, { isReprint: true });
    setSelectedReceiptOrder(order);
    setSelectedReceipt(receiptData);
    setIsReceiptOpen(true);
  };

  // Handle viewing A4 receipt (or itemized A4 billing note for credit sales)
  const handleViewReceiptA4 = async (order: HistoryOrder) => {
    const cust = await ensureCustomer(order.customerId).catch(() => null);
    const base = orderToA4Data(order, {
      isReprint: true,
      customer: cust
        ? {
            name: cust.name,
            phone: cust.phone,
            address: cust.taxAddress || cust.address,
            taxId: cust.taxId,
            companyName: cust.companyName,
            branchName: cust.branchNumber,
          }
        : undefined,
    });
    const isUnpaidCredit = (base.outstandingAmount ?? 0) > 0;
    setSelectedA4Receipt(
      isUnpaidCredit
        ? {
            ...base,
            documentKind: 'billing_note',
            isCopy: false,
            paidAmount: Math.max(0, base.totalAmount - (base.outstandingAmount || 0)),
            remainingDebt: base.outstandingAmount,
          }
        : base,
    );
    setIsA4ReceiptOpen(true);
  };

  // Populate items into cart for Repeat Order or Edit Order
  const populateOrderToCart = (order: HistoryOrder) => {
    cart.clearCart();
    if (!order.items || order.items.length === 0) return;

    let addedCount = 0;
    order.items.forEach((item) => {
      const product = products.find(p => p.id === item.productId || p.sku === item.sku);
      if (product) {
        const unit = product.units.find(u => u.id === item.unitId || u.unitName === item.unitName) || product.units[0];
        for (let i = 0; i < item.quantity; i++) {
          cart.addItem(product, unit);
        }
        if (item.customPrice) {
          cart.setCustomPrice(product.id, item.customPrice, unit.id);
        }
        if (item.discountValue > 0) {
          const d = storedLineDiscount(item);
          cart.setItemDiscount(product.id, d.discountType, d.discountValue, unit.id);
        }
        const itemNote = item.itemNote || item.note;
        if (itemNote) {
          cart.setItemNote(product.id, itemNote, unit.id);
        }
        // colour / pattern picks of the bill line (docs/product-variant-options.md)
        const picks = storedVariantPicks(item.variantPicks);
        if (picks.length) cart.setItemVariantPicks(product.id, unit.id, picks);
        addedCount++;
      }
    });

    if (order.customerId) {
      cart.setCustomer(order.customerId, order.customerName ?? null);
    }
  };

  // Handle Repeat Order click (Check if cart has items first!)
  const handleRepeatOrderClick = (order: HistoryOrder) => {
    if (cart.items.length > 0) {
      setRepeatConfirmOrder(order);
    } else {
      populateOrderToCart(order);
      onOpenChange(false);
      toast.success(`📌 ดึงรายการบิล #${order.orderNumber} ลงในตะกร้าแล้ว!`);
    }
  };

  // Confirm Repeat Order with Cart Clearing
  const handleConfirmRepeatOrder = () => {
    if (repeatConfirmOrder) {
      populateOrderToCart(repeatConfirmOrder);
      toast.success(`📌 ล้างตะกร้าเดิม และดึงรายการบิล #${repeatConfirmOrder.orderNumber} เรียบร้อยแล้ว!`);
      setRepeatConfirmOrder(null);
      onOpenChange(false);
    }
  };

  // Confirm Edit Order (Load to cart + Set editingOrderId)
  const handleConfirmEditItems = () => {
    if (editItemsTargetOrder) {
      populateOrderToCart(editItemsTargetOrder);
      cart.setEditingOrderId(editItemsTargetOrder.orderNumber || editItemsTargetOrder.id);
      toast.success(`✏️ ดึงบิล #${editItemsTargetOrder.orderNumber} มาแก้ไขแล้ว เมื่อกดชำระเงินจะทับบิลเดิมให้อัตโนมัติ`);
      setEditItemsTargetOrder(null);
      onOpenChange(false);
    }
  };

  // Confirm Edit Payment Method
  const handleConfirmEditPayment = async () => {
    if (!editPaymentOrder) return;
    const orderId = editPaymentOrder.orderNumber || editPaymentOrder.id;


    try {
      await apiFetch(`/orders/${editPaymentOrder.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ paymentMethod: newPaymentMethod })
      });

      void shiftStore.fetchCurrentShift();

      const methodNames: Record<string, string> = {
        'CASH': 'เงินสด',
        'QR_PROMPTPAY': 'คิวอาร์ (พร้อมเพย์)',
        'CREDIT_CARD': 'บัตรเครดิต',
        'TRANSFER': 'โอนเงิน'
      };

      toast.success(`✅ เปลี่ยนวิธีชำระเงินบิล #${orderId} เป็น "${methodNames[newPaymentMethod] || newPaymentMethod}" เรียบร้อยแล้ว`);
      setEditPaymentOrder(null);
      fetchOrders();
    } catch (err) {
      toast.error('แก้ไขวิธีชำระเงินไม่สำเร็จ');
    }
  };

  // Handle void order (ยกเลิกบิล & คืนเงินออกจากระบบ)
  const handleConfirmVoid = async () => {
    if (!voidTargetOrder) return;
    if (!voidReason.trim()) {
      toast.error('กรุณาระบุเหตุผลการยกเลิกบิล');
      return;
    }

    try {
      await apiFetch(`/orders/${voidTargetOrder.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason })
      });

      void shiftStore.fetchCurrentShift();
      // the server returned the stock in the void transaction
      void useProductStore.getState().fetchProducts();

      // the server already reversed points / credit debt; refresh the customer list from it
      void fetchCustomers().catch(() => undefined);

      toast.success(`✅ ยกเลิกบิล #${voidTargetOrder.orderNumber} คืนสต๊อก และปรับแต้ม/หนี้สมาชิกเรียบร้อยแล้ว`);
      setVoidTargetOrder(null);
      setVoidReason('');
      fetchOrders();
    } catch (err) {
      toast.error('เกิดข้อผิดพลาดในการยกเลิกบิล');
    }
  };

  // payment method = plain text (style pass: no chip around a plain value); split payments list their parts
  const getPaymentBadge = (methodStr?: string, payments?: HistoryPayment[]) => {
    if (payments && payments.length > 1) {
      const details = payments.map(p => {
        const name =
          p.method === 'CASH' ? 'เงินสด'
          : p.method === 'QR_PROMPTPAY' ? 'QR'
          : isCreditMethod(p.method) ? 'เงินเชื่อ'
          : 'โอน';
        return `${name} ${formatCurrency(p.amount)}`;
      }).join(' + ');
      return <span className="text-fg" title={details}>แบ่งชำระ ({payments.length} ช่องทาง)</span>;
    }
    const m = payments?.[0]?.method || methodStr || '';
    const label =
      m === 'CASH' || m === 'เงินสด' ? 'เงินสด'
      : m === 'QR_PROMPTPAY' || m?.includes('คิวอาร์') || m?.includes('พร้อมเพย์') ? 'คิวอาร์ (พร้อมเพย์)'
      : m === 'CREDIT_CARD' || m?.includes('บัตร') ? 'บัตรเครดิต'
      : isCreditMethod(m) || m?.includes('เชื่อ') ? 'เงินเชื่อ'
      : m === 'SPLIT' || m?.includes('แบ่ง') ? 'แบ่งชำระ'
      : 'โอนเงิน';
    return <span className="text-fg">{label}</span>;
  };

  // Enter = primary action (docs/pos-keyboard-scan.md): void reason -> confirm; the two confirm dialogs open with
  // the focus on their primary button (Enter presses it, Esc = cancel)
  const onVoidEnter = useEnterSubmit(handleConfirmVoid);
  const repeatOkRef = useRef<HTMLButtonElement>(null);
  const editOkRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="w-[95vw] max-w-5xl bg-white border-slate-200 text-slate-900 rounded-3xl p-6 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
          {/* Header */}
          <DialogHeader className="flex flex-row items-center justify-between border-b border-slate-200 pb-4 shrink-0">
            <DialogTitle className="text-2xl font-black text-slate-900 flex items-center gap-2.5">
              <Clock className="w-7 h-7 text-amber-500" />
              <span>ประวัติการขาย</span>
            </DialogTitle>
          </DialogHeader>

          {/* Filter Bar (POSPOS Style) */}
          <div className="py-3 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 shrink-0">
            {/* Tabs */}
            <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-2xl border border-slate-200">
              <button
                type="button"
                onClick={() => { setActiveTab('completed'); setCurrentPage(1); }}
                className={`px-4 py-1.5 text-sm font-extrabold rounded-xl transition-all ${
                  activeTab === 'completed' 
                    ? 'bg-emerald-600 text-white shadow-sm' 
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                สำเร็จ ({completedCount})
              </button>
              <button
                type="button"
                onClick={() => { setActiveTab('cancelled'); setCurrentPage(1); }}
                className={`px-4 py-1.5 text-sm font-extrabold rounded-xl transition-all ${
                  activeTab === 'cancelled' 
                    ? 'bg-rose-600 text-white shadow-sm' 
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ยกเลิก ({cancelledCount})
              </button>
            </div>

            {/* Search Box */}
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => { setSearch(e.target.value); setCurrentPage(1); }}
                placeholder="ค้นหาชื่อลูกค้า, ค้นหาเลขที่บิล..."
                className="pl-10 h-10 bg-slate-50 border-slate-300 text-sm font-semibold rounded-xl focus:border-amber-500 focus:bg-white"
              />
            </div>

            {/* Date Range Dropdown */}
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-400 hidden sm:block" />
              <select
                value={dateRange}
                onChange={(e) => { setDateRange(e.target.value as typeof dateRange); setCurrentPage(1); }}
                className="h-10 bg-slate-50 border border-slate-300 text-slate-800 text-sm font-bold rounded-xl px-3 outline-none cursor-pointer hover:bg-slate-100"
              >
                <option value="today">วันนี้</option>
                <option value="7days">7 วันล่าสุด</option>
                <option value="this_month">เดือนนี้</option>
                <option value="all">ทั้งหมด</option>
              </select>

              {/* Summary Sales Badge */}
              <div className="bg-sky-500 hover:bg-sky-600 text-white px-4 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm transition-colors cursor-default">
                <TrendingUp className="w-4 h-4" />
                <span>รวม {filteredOrders.length} บิล ({formatCurrency(totalSalesAmount)})</span>
              </div>
            </div>
          </div>

          {/* Orders Table */}
          <div className="flex-1 overflow-y-auto min-h-[300px] py-2">
            {loading ? (
              <div className="py-20 text-center text-slate-400 font-bold">กำลังโหลดข้อมูลประวัติการขาย...</div>
            ) : loadError ? (
              <LoadErrorState message={loadError} onRetry={() => void fetchOrders()} className="m-4" />
            ) : paginatedOrders.length === 0 ? (
              <div className="py-20 text-center text-slate-400 font-semibold space-y-2">
                <Clock className="w-12 h-12 mx-auto opacity-30" />
                <p>ไม่พบรายการประวัติการขายที่ตรงกับเงื่อนไข</p>
              </div>
            ) : (
              <table className="tbl w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="sticky top-0">
                    <th data-testid="pos-hist-th-customer">ลูกค้า</th>
                    <th className="text-right" data-testid="pos-hist-th-total">รวมทั้งสิ้น</th>
                    <th data-testid="pos-hist-th-datetime">วันที่ / เวลา</th>
                    <th>ชำระเงิน</th>
                    <th className="text-center">รายการ</th>
                    <th data-testid="pos-hist-th-number">เลขที่บิล</th>
                    <th className="text-center">เครื่องมือ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {paginatedOrders.map((order) => {
                    const isCancelled = order.status === 'CANCELLED' || order.status === 'VOIDED';
                    const itemCount = (order.items?.length ? addQty(...order.items.map((i) => i.quantity || 1)) : 0) || order.items?.length || 0;
                    const namedCustomer = order.customerName?.trim();

                    return (
                      <tr 
                        key={order.id || order.orderNumber} 
                        className={`hover:bg-slate-50/80 transition-colors ${isCancelled ? 'bg-rose-50/40 text-slate-400' : ''}`}
                      >
                        {/* 1. Customer (Primary leading column) */}
                        <td data-testid="pos-hist-col-customer">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={namedCustomer ? 'font-bold text-slate-900' : 'text-slate-600'}>
                              {namedCustomer || 'ลูกค้าทั่วไป (Walk-in)'}
                            </span>
                            {isCancelled && (
                              <span className="text-sub text-danger font-medium">
                                ยกเลิกแล้ว
                              </span>
                            )}
                            {order.hasClaims && (
                              <span className="text-sub text-warn font-medium">
                                ⚠️ มีรายการเคลม
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 2. Total Amount (Prominent second column) */}
                        <td className="text-right whitespace-nowrap" data-testid="pos-hist-col-total">
                          <span className={`font-black text-base tabular-nums ${isCancelled ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                            {formatCurrency(order.totalAmount || 0)}
                          </span>
                        </td>

                        {/* 3. Date & Time (Prominent third column) */}
                        <td className="whitespace-nowrap" data-testid="pos-hist-col-datetime">
                          <span className="font-semibold text-slate-800 tabular-nums">
                            {formatListDateTime(order.createdAt)}
                          </span>
                        </td>

                        {/* 4. Payment Method */}
                        <td>
                          {getPaymentBadge(order.paymentMethod, order.payments)}
                        </td>

                        {/* 5. Item Count */}
                        <td className="text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setViewItemsOrder(order)}
                            className="text-sky-700 hover:underline cursor-pointer tabular-nums"
                            title="คลิกเพื่อดูรายการสินค้า"
                          >
                            {itemCount} รายการ
                          </button>
                        </td>

                        {/* 6. De-emphasized Bill Number (trailing before tools) */}
                        <td className="whitespace-nowrap" data-testid="pos-hist-col-number">
                          <span className="doc-no text-xs text-slate-400 whitespace-nowrap">
                            #{order.orderNumber || order.id}
                          </span>
                        </td>

                        {/* Action Tools Dropdown */}
                        <td className="text-center whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              data-testid="pos-history-a4-btn"
                              onClick={() => void handleViewReceiptA4(order)}
                              title={isHistoryOrderCredit(order) ? 'พิมพ์ใบวางบิล / ใบเสร็จ A4' : 'พิมพ์ใบเสร็จรับเงิน A4'}
                              className="h-8 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs rounded-lg px-2.5 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5 text-indigo-600" />
                              <span>A4</span>
                            </button>
                            {/* bill picture with how to pay (docs/pos-bill-image.md) */}
                            {!isCancelled && (
                              <>
                                <button
                                  type="button"
                                  data-testid="pos-history-bill-copy"
                                  onClick={() => startOrderBillShare('copy', order as ShareableOrder)}
                                  title="คัดลอกรูปบิล (พร้อมวิธีชำระเงิน) ไปวางในแชทลูกค้า"
                                  aria-label="คัดลอกรูปบิล"
                                  className="h-8 w-8 bg-white hover:bg-slate-100 text-indigo-700 border border-slate-300 rounded-lg inline-flex items-center justify-center cursor-pointer"
                                >
                                  <ImageIcon className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  data-testid="pos-history-bill-line"
                                  disabled={!order.customerId && !order.customer?.id}
                                  onClick={() => startOrderBillShare('line', order as ShareableOrder)}
                                  title={order.customerId || order.customer?.id ? 'ส่งรูปบิลไปที่ LINE ของลูกค้าสมาชิกเจ้าของบิล' : 'บิลนี้ไม่ได้ระบุลูกค้าสมาชิก จึงส่ง LINE ลูกค้าไม่ได้ (กดไลน์ร้านแทน)'}
                                  aria-label="ส่งรูปบิลทาง LINE"
                                  className="h-8 w-8 bg-[#06C755] hover:bg-[#05b14c] text-white rounded-lg inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  <MessageCircle className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  data-testid="pos-history-bill-shop"
                                  onClick={() => startOrderBillShare('shop', order as ShareableOrder)}
                                  title="ส่งรูปบิลเข้ากลุ่ม LINE ของร้าน แล้วส่งต่อให้ลูกค้า"
                                  aria-label="ส่งรูปบิลไปไลน์ร้าน"
                                  className="h-8 w-8 bg-white hover:bg-emerald-50 text-emerald-700 border border-[#06C755] rounded-lg inline-flex items-center justify-center cursor-pointer"
                                >
                                  <Store className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            <DropdownMenu>
                              <DropdownMenuTrigger className="h-8 bg-sky-500 hover:bg-sky-600 text-white font-medium border-none text-sub rounded-lg px-2.5 shadow-sm inline-flex items-center outline-none cursor-pointer">
                                เครื่องมือ <ChevronDown className="w-3.5 h-3.5 ml-1" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-56 bg-white border-slate-200 font-semibold p-1 rounded-xl shadow-xl space-y-0.5">
                                {/* 1. View Items Breakdown */}
                                <DropdownMenuItem 
                                  onClick={() => setViewItemsOrder(order)}
                                  className="cursor-pointer py-2 px-3 text-fg hover:bg-slate-100 rounded-lg flex items-center gap-2"
                                >
                                  <Package className="w-4 h-4 text-ok" />
                                  <span>ดูรายการสินค้า</span>
                                </DropdownMenuItem>

                                {/* 2. View Receipt PDF (80mm) */}
                                <DropdownMenuItem 
                                  onClick={() => handleViewReceipt(order)}
                                  className="cursor-pointer py-2 px-3 text-fg hover:bg-slate-100 rounded-lg flex items-center gap-2"
                                >
                                  <FileText className="w-4 h-4 text-sky-600" />
                                  <span>ดูใบเสร็จ (สลิป 80mm)</span>
                                </DropdownMenuItem>

                                {/* 2a. View A4 Receipt / Billing Note */}
                                <DropdownMenuItem
                                  onClick={() => void handleViewReceiptA4(order)}
                                  className="cursor-pointer py-2 px-3 text-indigo-800 hover:bg-indigo-50 rounded-lg flex items-center gap-2"
                                >
                                  <FileText className="w-4 h-4 text-indigo-600" />
                                  <span>{isHistoryOrderCredit(order) ? 'พิมพ์ใบวางบิล / ใบเสร็จ (A4)' : 'พิมพ์ใบเสร็จเต็มรูปแบบ (A4)'}</span>
                                </DropdownMenuItem>

                                {/* 2b. Picking slip (no prices), reprint */}
                                <DropdownMenuItem
                                  onClick={() => void printOrderPickingSlip(order)}
                                  className="cursor-pointer py-2 px-3 text-fg hover:bg-slate-100 rounded-lg flex items-center gap-2"
                                >
                                  <ClipboardList className="w-4 h-4 text-muted-foreground" />
                                  <span>พิมพ์ใบจัดของ</span>
                                </DropdownMenuItem>


                              {/* 3. Repeat Order; a cancelled bill too (owner 2026-12-29: cancelled because the
                                  customer changed an item -> pull its lines back into the cart, docs/po-revert-copy.md) */}
                              <DropdownMenuItem
                                data-testid="pos-history-repeat"
                                onClick={() => handleRepeatOrderClick(order)}
                                className="cursor-pointer py-2 px-3 text-fg hover:bg-amber-50 hover:text-warn rounded-lg flex items-center gap-2"
                              >
                                <RotateCcw className="w-4 h-4 text-warn" />
                                <span>{isCancelled ? 'ดึงรายการกลับใส่ตะกร้า' : 'ออเดอร์ซ้ำอีกครั้ง'}</span>
                              </DropdownMenuItem>

                              {/* 4. Edit Payment Method */}
                              {!isCancelled && (
                                <DropdownMenuItem 
                                  onClick={() => setEditPaymentOrder(order)}
                                  className="cursor-pointer py-2 px-3 text-fg hover:bg-purple-50 hover:text-purple-800 rounded-lg flex items-center gap-2"
                                >
                                  <CreditCard className="w-4 h-4 text-purple-600" />
                                  <span>แก้ไขวิธีชำระเงิน</span>
                                </DropdownMenuItem>
                              )}

                              {/* 5. Edit Order & Re-checkout */}
                              {!isCancelled && (
                                <DropdownMenuItem 
                                  onClick={() => setEditItemsTargetOrder(order)}
                                  className="cursor-pointer py-2 px-3 text-fg hover:bg-indigo-50 hover:text-indigo-800 rounded-lg flex items-center gap-2"
                                >
                                  <Edit3 className="w-4 h-4 text-indigo-600" />
                                  <span>แก้ไขรายการสินค้า</span>
                                </DropdownMenuItem>
                              )}

                              {/* 6. Void Order & Refund */}
                              {!isCancelled && (
                                <DropdownMenuItem 
                                  onClick={() => { setVoidTargetOrder(order); setVoidReason(''); }}
                                  className="cursor-pointer py-2 px-3 text-danger hover:bg-rose-50 rounded-lg flex items-center gap-2 border-t border-slate-100"
                                >
                                  <Ban className="w-4 h-4 text-danger" />
                                  <span>ยกเลิกบิล (คืนเงิน)</span>
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Bottom Pagination Bar */}
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs font-semibold shrink-0">
            <div className="flex items-center gap-2 text-slate-600">
              <span>แสดง</span>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setCurrentPage(1); }}
                className="h-8 bg-slate-100 border border-slate-300 rounded-lg px-2 outline-none font-bold cursor-pointer"
              >
                <option value={8}>8</option>
                <option value={15}>15</option>
                <option value={25}>25</option>
              </select>
              <span>รายการ / หน้า (ทั้งหมด {filteredOrders.length} รายการ)</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage(1)}
                className="h-8 px-2 text-xs border-slate-300"
              >
                หน้าแรก
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                className="h-8 px-2.5 text-xs border-slate-300"
              >
                ← ก่อนหน้า
              </Button>
              <span className="px-3 text-slate-700 font-extrabold">
                {currentPage} จาก {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                className="h-8 px-2.5 text-xs border-slate-300"
              >
                ถัดไป →
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(totalPages)}
                className="h-8 px-2 text-xs border-slate-300"
              >
                สุดท้าย
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* PDF Receipt Preview Modal */}
      {selectedReceipt && (
        <ReceiptPdfModal
          open={isReceiptOpen}
          onOpenChange={setIsReceiptOpen}
          data={selectedReceipt}
          onOpenA4={
            selectedReceiptOrder
              ? () => {
                  setIsReceiptOpen(false);
                  void handleViewReceiptA4(selectedReceiptOrder);
                }
              : undefined
          }
          a4Label={selectedReceiptOrder && isHistoryOrderCredit(selectedReceiptOrder) ? 'ใบวางบิล A4' : 'ใบเสร็จ A4'}
        />
      )}

      <ReceiptA4PdfModal
        open={isA4ReceiptOpen}
        onOpenChange={setIsA4ReceiptOpen}
        data={selectedA4Receipt}
      />

      {/* 1. View Items Breakdown Modal ("ดูรายการสินค้า") */}
      <Dialog open={!!viewItemsOrder} onOpenChange={(open) => !open && setViewItemsOrder(null)}>
        <DialogContent className="w-[90vw] max-w-2xl bg-white border-slate-200 text-slate-900 rounded-3xl p-6 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-black text-slate-900 flex items-center gap-2">
              <Package className="w-6 h-6 text-sky-600" />
              <span>รายการสินค้าในบิล #{viewItemsOrder?.orderNumber || viewItemsOrder?.id}</span>
            </DialogTitle>
          </DialogHeader>

          <div className="py-3 space-y-4">
            <div className="flex flex-wrap justify-between text-xs font-semibold bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div>ลูกค้า: <span className="font-bold text-slate-900">{viewItemsOrder?.customerName || 'ลูกค้าทั่วไป'}</span></div>
              <div>วันที่: <span className="font-bold text-slate-900">{viewItemsOrder?.createdAt ? new Date(viewItemsOrder.createdAt).toLocaleString('th-TH') : ''}</span></div>
              <div>วิธีชำระ: {getPaymentBadge(viewItemsOrder?.paymentMethod, viewItemsOrder?.payments)}</div>
            </div>

            {/* Table */}
            <div className="max-h-[350px] overflow-y-auto border border-slate-200 rounded-xl">
              <table className="tbl w-full text-left text-xs sm:text-sm">
                <thead className="sticky top-0">
                  <tr>
                    <th className="">#</th>
                    <th className="">ชื่อสินค้า</th>
                    <th className="text-center">จำนวน</th>
                    <th className="text-right">ราคา/หน่วย</th>
                    <th className="text-right">รวม (฿)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {(viewItemsOrder?.items || []).map((item, idx: number) => {
                    const price = item.unitPrice || item.price || 0;
                    const rawTotal = item.total ?? item.lineTotal;
                    const total = rawTotal !== undefined && rawTotal !== null && rawTotal !== '' ? Number(rawTotal) || 0 : item.quantity * price;
                    return (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="text-subtle font-medium">{idx + 1}.</td>
                        <td className="">
                          <div className="font-medium text-fg">{item.name || item.productName}</div>
                          <LineDiscountText item={item as ApiOrderItem} />
                          {item.itemNote && (
                            <div className="text-sub text-warn italic">📝 {item.itemNote}</div>
                          )}
                          {storedVariantPicks(item.variantPicks).length > 0 && (
                            <div className="text-sub font-semibold text-sky-800" data-testid="history-variant-note">สี/ลาย: {variantPicksNote(storedVariantPicks(item.variantPicks), item.quantity)}</div>
                          )}
                        </td>
                        <td className="text-center font-medium text-fg">
                          {item.quantity} {item.unitName}
                        </td>
                        <td className="text-right font-medium text-fg">
                          {formatCurrency(price)}
                        </td>
                        <td className="text-right font-medium text-fg">
                          {formatCurrency(total)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex justify-between items-center bg-slate-900 text-white p-4 rounded-xl text-base font-extrabold">
              <span>ยอดรวมทั้งสิ้น</span>
              <span className="text-xl text-emerald-400">{formatCurrency(viewItemsOrder?.totalAmount || 0)}</span>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 2. Repeat Order Confirmation Modal (Warning before clearing cart) */}
      <Dialog open={!!repeatConfirmOrder} onOpenChange={(open) => !open && setRepeatConfirmOrder(null)}>
        <DialogContent initialFocus={repeatOkRef} className="w-[90vw] max-w-md bg-white border-slate-200 text-slate-900 rounded-2xl p-6 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-black text-amber-600 flex items-center gap-2">
              <AlertTriangle className="w-6 h-6 text-amber-500" />
              <span>ยืนยันล้างตะกร้าเพื่อดึงออเดอร์ซ้ำ</span>
            </DialogTitle>
          </DialogHeader>

          <div className="py-3 space-y-3">
            <p className="text-sm text-slate-700 leading-relaxed">
              ในตะกร้าสินค้าปัจจุบันมีรายการค้างอยู่ <strong className="text-rose-600">{cart.items.length} รายการ</strong> 
            </p>
            <p className="text-xs text-slate-600 bg-amber-50 p-3 border border-amber-200 rounded-xl">
              คุณต้องการ <strong>ล้างตะกร้าสินค้าเดิม</strong> แล้วดึงรายการสินค้าจากบิล <strong className="text-slate-900">#{repeatConfirmOrder?.orderNumber}</strong> มาแทนหรือไม่?
            </p>

            <div className="flex gap-3 pt-3">
              <Button
                variant="outline"
                className="flex-1 h-11 border-slate-300 text-slate-700 font-bold"
                onClick={() => setRepeatConfirmOrder(null)}
              >
                ยกเลิก
              </Button>
              <Button
                ref={repeatOkRef}
                className="flex-1 h-11 bg-amber-500 hover:bg-amber-600 text-white font-bold text-base shadow-md"
                onClick={handleConfirmRepeatOrder}
              >
                ล้างตะกร้า & ดึงรายการ
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 3. Edit Payment Method Modal (Standard PaymentModal without touching cart!) */}
      {editPaymentOrder && (
        <PaymentModal
          open={!!editPaymentOrder}
          onOpenChange={(open) => !open && setEditPaymentOrder(null)}
          orderToEditPayment={editPaymentOrder}
          onPaymentEditSuccess={() => {
            fetchOrders();
            setEditPaymentOrder(null);
          }}
        />
      )}

      {/* 4. Edit Order Confirmation Modal */}
      <Dialog open={!!editItemsTargetOrder} onOpenChange={(open) => !open && setEditItemsTargetOrder(null)}>
        <DialogContent initialFocus={editOkRef} className="w-[90vw] max-w-md bg-white border-slate-200 text-slate-900 rounded-2xl p-6 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-black text-indigo-700 flex items-center gap-2">
              <Edit3 className="w-6 h-6 text-indigo-600" />
              <span>ยืนยันแก้ไขรายการสินค้า</span>
            </DialogTitle>
          </DialogHeader>

          <div className="py-3 space-y-3">
            <p className="text-sm text-slate-700 leading-relaxed">
              คุณกำลังจะแก้ไขรายการในบิล <strong className="text-slate-900">#{editItemsTargetOrder?.orderNumber}</strong>
            </p>
            <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 text-xs text-indigo-900 font-medium space-y-1">
              <p>✏️ ระบบจะดึงรายการสินค้าจากบิลนี้ไปไว้ที่หน้าจอขายให้คุณปรับเพิ่ม/ลดได้ทันที</p>
              <p className="font-bold text-indigo-950">💳 เมื่อคุณกดชำระเงินใหม่ ระบบจะยกเลิกบิลเดิมและลงบันทึกชำระเงินใหม่แทนบิลเดิมให้อัตโนมัติ!</p>
            </div>

            <div className="flex gap-3 pt-3">
              <Button
                variant="outline"
                className="flex-1 h-11 border-slate-300 text-slate-700 font-bold"
                onClick={() => setEditItemsTargetOrder(null)}
              >
                ยกเลิก
              </Button>
              <Button
                ref={editOkRef}
                className="flex-1 h-11 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-base shadow-md"
                onClick={handleConfirmEditItems}
              >
                ดึงรายการมาแก้ไข
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Void Order Confirmation Modal */}
      <Dialog open={!!voidTargetOrder} onOpenChange={(open) => !open && setVoidTargetOrder(null)}>
        <DialogContent onKeyDown={onVoidEnter} className="w-[90vw] max-w-md bg-white border-slate-200 text-slate-900 rounded-2xl p-6 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-black text-rose-600 flex items-center gap-2">
              <AlertTriangle className="w-6 h-6 text-rose-600" />
              <span>ยืนยันยกเลิกบิลและคืนเงิน</span>
            </DialogTitle>
          </DialogHeader>

          <div className="py-3 space-y-3">
            <p className="text-sm text-slate-700 leading-relaxed">
              คุณกำลังจะยกเลิกบิล <strong className="text-slate-900">#{voidTargetOrder?.orderNumber}</strong> ยอดรวม <strong className="text-rose-600">{formatCurrency(voidTargetOrder?.totalAmount || 0)}</strong>
            </p>
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs text-rose-800 font-medium">
              ⚠️ การยกเลิกบิลจะทำการ <strong>หักลดยอดขายออกจากระบบกะปัจจุบัน</strong> ตามช่องทางการชำระเงินเดิมโดยอัตโนมัติ
            </div>

            <div className="space-y-1 pt-1">
              <label className="text-xs font-bold text-slate-700">เหตุผลการยกเลิกบิล:</label>
              <Input
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="เช่น ลูกค้าขอคืนสินค้า, คีย์บิลผิด..."
                className="h-11 border-slate-300 rounded-xl font-medium focus:border-rose-500"
                autoFocus
              />
            </div>

            <div className="flex gap-3 pt-3">
              <Button
                variant="outline"
                className="flex-1 h-11 border-slate-300 text-slate-700 font-bold"
                onClick={() => setVoidTargetOrder(null)}
              >
                ยกเลิก
              </Button>
              <Button
                className="flex-1 h-11 bg-rose-600 hover:bg-rose-700 text-white font-bold text-base shadow-md"
                onClick={handleConfirmVoid}
              >
                ยืนยันคืนเงิน & ยกเลิกบิล
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
