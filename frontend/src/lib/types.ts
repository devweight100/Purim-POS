import type { VariantPick } from '@shared/variant-picks';
// =============================================
// Shared Types for POS System
// =============================================

// --- Product & Inventory ---

export interface ProductUnit {
  id: string;
  unitName: string;
  factor: number; // conversion to base unit: 1 of this = factor × base
  price: number;
  barcode?: string;
}

export interface ProductPackagingUnit {
  id?: string;
  name: string;
  qtyPerPrev: number | string;
  barcode?: string | null;
  priceLevel1?: number | string | null;
  priceLevel2?: number | string | null;
  priceLevel3?: number | string | null;
  priceLevel4?: number | string | null;
  priceLevel5?: number | string | null;
}

/**
 * A product photo. The product list (GET /products, /products/sync) carries `url` / `thumbUrl`
 * (GET /api/product-images/:id); the photo data (`dataUrl`) only comes with a single product, a new upload in the
 * form, or rows cached offline by older versions.
 */
export interface ProductImage {
  id?: string;
  dataUrl?: string;
  /** small copy made in the browser when the photo is uploaded */
  thumbDataUrl?: string | null;
  url?: string;
  thumbUrl?: string;
  name?: string | null;
  isCover?: boolean;
  sortOrder?: number;
}

export interface ProductWholesalePrice {
  id?: string;
  minQuantity: number | string;
  unitPrice: number | string;
}

export interface ProductBundleItem {
  id?: string;
  childProductId: string;
  childProduct?: Product;
  quantity: number;
}

export interface Product {
  id: string;
  name: string;
  /** ชื่อผู้ผลิต (optional; the shop name `name` stays primary) */
  manufacturerName?: string | null;
  /** colour / pattern options (same barcode / stock), picked per line; docs/product-variant-options.md */
  variantOptions?: string[];
  /** shown in the LINE shop (default true; docs/online-shop-photos-home-visibility.md) */
  showOnline?: boolean;
  /** ยังไม่ได้นับ: sells without the stock check, no low-stock alert (docs/stock-uncounted.md) */
  stockUncounted?: boolean;
  sku: string;
  categoryId: string;
  category?: string;
  stock: number; // always in base units
  minStockAlert?: number; // จำนวนสต๊อกเตือนใกล้หมด
  hasVat: boolean;
  image: string | null;
  imageUrl?: string | null;
  units: ProductUnit[];
  defaultSellingUnitId?: string | null;
  unit?: string;
  basePrice?: number | null;
  costPrice?: number | null;
  priceLevel1?: number | null;
  priceLevel2?: number | null;
  priceLevel3?: number | null;
  priceLevel4?: number | null;
  priceLevel5?: number | null;
  supplierId?: string | null;
  barcodes?: Array<{ barcode?: string; supplierId?: string; label?: string }>;
  supplierEntries?: Array<{ supplierId?: string; supplierName?: string; lastCost?: number | string; notes?: string; supplierSku?: string | null; supplierProductName?: string | null; barcodes?: string[] }>;
  /** same as basePrice / costPrice (product-store sets both names) */
  price?: number;
  cost?: number;
  /** cost per unit of the stock on hand (GET /products/page rows: FIFO pool, else the reference cost); cost-visible users only */
  stockUnitCost?: number;
  /** supplier links as the server sent them */
  suppliers?: Array<{ id?: string; supplierId?: string; supplierSku?: string | null; supplierProductName?: string | null; barcodes?: string[]; unitCost?: number | string | null; isPreferred?: boolean; supplier?: { id?: string; name?: string } | null }>;
  /** older product shapes: supplier object or name */
  supplier?: string | { id?: string; name?: string } | null;
  supplierName?: string;
  packagingUnits?: ProductPackagingUnit[];
  images?: ProductImage[];
  wholesalePrices?: ProductWholesalePrice[];
  isBundle?: boolean;
  bundleItems?: ProductBundleItem[];
  /** false = ปิดการใช้งาน: not sold, not offered in pickers / the online shop; stays in documents and reports */
  isActive?: boolean;
}

export interface Category {
  id: string;
  name: string;
  color: string;
  icon: string;
}

// --- Cart ---

export type LineDiscountType = 'none' | 'baht' | 'percent' | 'baht_line';

export interface CartItem {
  productId: string;
  name: string;
  sku: string;
  originalPrice: number;
  customPrice: number | null; // null = ใช้ originalPrice
  quantity: number;
  unitId: string;
  unitName: string;
  conversionFactor: number;
  /**
   * baht = baht off EACH charged unit; percent = percent of the line; baht_line = legacy whole-line baht
   * (a bill held before 2026-12-02 that could not be turned into a per-unit amount). docs/pos-line-discount-per-unit.md
   */
  discountType: LineDiscountType;
  discountValue: number;
  /** set on every line written since 2026-12-02: a `baht` discount without it was stored with the OLD whole-line meaning */
  discountPerUnit?: boolean;
  hasVat: boolean;
  isWholesaleApplied?: boolean;
  pricingNote?: string;
  itemNote?: string;
  /** colour / pattern picks in the line's unit; the rest of the line is mixed (docs/product-variant-options.md) */
  variantPicks?: VariantPick[];
  isBundle?: boolean;
  bundleData?: Array<{
    productId: string;
    productName: string;
    sku: string;
    quantityPerBundle: number;
    totalQuantity: number;
    unitPrice: number;
  }>;
  /** this unit's price per level (ราคา 1-5, 0 = none), shared rule docs/pos-price-level.md; lets the cart re-price offline */
  levelPrices?: number[];
  /** level whose price the line is charged at (differs from the bill level when it fell back) */
  priceLevel?: number;
  /** agreed price (online order): never re-priced by the level rule */
  fixedPrice?: boolean;
  /** "ราคาอัปเดต ฿20.00 → ฿25.00": the catalogue price changed while the line was in the cart (shown until the next cart change) */
  priceNotice?: string;
  // Claim replacement integration
  claimQuantity?: number; // จำนวนชิ้นในรายการนี้ที่เป็นสินค้าเคลม (ไม่คิดเงิน)
  claimDefectReason?: string; // สาเหตุการเคลม
  claimSourceOrderId?: string; // บิลเดิมที่ใช้อ้างอิงสิทธิ์
}

export interface PendingClaimItem {
  id: string; // temporary draft id
  orderId: string;
  orderNumber: string;
  orderDate: string;
  customerId: string | null;
  customerName: string;
  customerPhone?: string | null;
  productId: string;
  productName: string;
  sku: string;
  unitName: string;
  quantity: number;
  unitPrice: number;
  totalClaimValue: number;
  defectReason: string;
  resolutionType: 'STORE_DISCOUNT' | 'REFUND_CASH' | 'REFUND_TRANSFER';
  refundAmount?: number;
  discountAmount?: number;
}

export interface HeldBill {
  id: string;
  label: string;
  items: CartItem[];
  customerId: string | null;
  customerName: string | null;
  billDiscountType: 'none' | 'baht' | 'percent';
  billDiscountValue: number;
  pointsDiscountValue?: number;
  pointsUsed?: number;
  note?: string;
  pendingClaims?: PendingClaimItem[];
  /** online order (LINE shop) this bill pays */
  onlineOrderId?: string | null;
  /** bill price level (member level or the walk-in level chosen) */
  priceLevel?: number;
  /** the cashier chose the customer / level for this bill (start-of-bill dialog not asked again) */
  levelChosen?: boolean;
  heldAt: string;
}

// --- Customer / Member ---

export interface Customer {
  id: string;
  name: string;
  phone: string;
  type?: 'INDIVIDUAL' | 'COMPANY';
  code?: string;
  lineId?: string;
  email?: string;
  address?: string;
  taxId?: string;
  memberTier?: 'normal' | 'silver' | 'gold' | 'vip';
  priceLevel?: 1 | 2 | 3 | 4 | 5;
  /** online shop delivery fee (ค่าส่ง) for this member; null = the shop tells each time */
  deliveryFee?: number | null;
  /** map link (Google Maps share link) for deliveries; docs/member-address-map-link.md */
  mapUrl?: string | null;
  creditLimit?: number;
  creditTerms?: number;
  currentDebt?: number;
  isCreditBlocked?: boolean;
  creditNote?: string;
  points: number;
  totalPointsEarned?: number;
  totalPointsRedeemed?: number;
  pointEarnRateBaht?: number;
  pointEarnUnits?: number;
  pointRedeemRatePoints?: number;
  pointRedeemDiscountBaht?: number;
  companyName?: string;
  branchType?: 'HEAD_OFFICE' | 'BRANCH';
  branchNumber?: string;
  taxAddress?: string;
  contactPerson?: string;
  contactPhone?: string;
  birthday?: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
}

// --- Shift ---

export interface ShiftTransferAccount {
  bankAccountId: string | null;
  bankName: string;
  bankCode: string | null;
  accountNumber: string;
  accountName: string;
  salesAmount: number;
  debtAmount: number;
  total: number;
}

export interface Shift {
  id: string;
  shiftNumber?: string;
  shiftId?: string;
  userId: string;
  userName: string;
  openedAt: string;
  openingCash: number;
  closedAt: string | null;
  cashSales: number;
  qrSales: number;
  cardSales: number;
  transferSales: number;
  creditSales?: number;
  cashIn: number;
  cashOut: number;
  cashRefunds?: number;
  claimRefundCount?: number;
  debtCollectionCash?: number;
  debtCollectionQrTransfer?: number;
  debtCollectionCount?: number;
  debtCollectionTotal?: number;
  transferAccounts?: ShiftTransferAccount[];
  transferSalesTotal?: number;
  transferGrandTotal?: number;
  orderCount: number;
  voidCount: number;
  isOpen: boolean;
}

export interface CashTransaction {
  id: string;
  shiftId: string;
  type: 'in' | 'out';
  amount: number;
  reason: string;
  createdAt: string;
}

// --- Orders ---

export interface OrderItem {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  unitName: string;
  unitId?: string;
  conversionFactor?: number;
  unitPrice: number;
  originalPrice: number;
  discountType: LineDiscountType;
  discountValue: number;
  /** recorded since 2026-12-02: a baht discountValue is per unit (older records: whole line) */
  discountPerUnit?: boolean;
  discountAmount: number;
  lineTotal: number;
  hasVat: boolean;
}

export interface OrderPayment {
  method: PaymentMethodType;
  amount: number;
  referenceNo?: string;
  /** Bank account that received a QR / transfer payment (money ledger) */
  bankAccountId?: string;
  cashReceived?: number;
  changeAmount?: number;
}

/** The warranty claim a sale settled (shown on the receipt). */
export interface OrderClaimInfo {
  claimId: string;
  originalOrderNumber?: string;
  productName: string;
  quantity: number;
  unitName?: string;
  defectReason?: string;
  discountAmount: number;
}

export interface Order {
  outboxVersion?: number;
  id: string;
  orderNumber: string;
  customerId: string | null;
  customerName: string | null;
  items: OrderItem[];
  subtotal: number;
  billDiscountType: 'none' | 'baht' | 'percent';
  billDiscountValue: number;
  billDiscountAmount: number;
  pointsDiscountAmount?: number;
  pointsUsed?: number;
  claimDiscountAmount?: number;
  claimInfo?: OrderClaimInfo;
  vatAmount: number;
  vatEnabled?: boolean;
  totalAmount: number;
  payments: OrderPayment[];
  cashReceived: number;
  changeAmount: number;
  status: 'COMPLETED' | 'VOIDED' | 'REFUNDED' | 'CANCELLED';
  voidReason?: string;
  note?: string;
  userId: string;
  userName: string;
  shiftId: string;
  createdAt: string;
  isSynced?: boolean;
}

export type PaymentMethodType = 'CASH' | 'QR_PROMPTPAY' | 'CREDIT_CARD' | 'TRANSFER' | 'CREDIT_NOTE';

// --- Store Settings ---

export interface StoreSettings {
  storeName: string;
  storePhone: string;
  storeAddress: string;
  storeEmail?: string;
  logoUrl: string | null;
  qrImageUrl: string | null;
  qrLabel: string;
  taxId?: string;
  receiptFooter?: string;
  vatRate: number; // 7
}

// --- Dashboard ---

export interface DashboardData {
  todaySales: number;
  monthSales: number;
  todayOrders: number;
  totalProducts: number;
  totalCustomers: number;
  recentOrders: Order[];
  salesChart: { date: string; sales: number }[];
  topProducts: { name: string; quantity: number; revenue: number }[];
}

// --- Customer Debt & Credit Management ---

export type DebtStatus = 'UNPAID' | 'PARTIAL' | 'PAID';

export interface DebtPaymentInstallment {
  id: string;
  receiptNo?: string;
  installmentNo: number;
  paymentDate: string;
  amountPaid: number;
  paymentMethod: PaymentMethodType;
  accountLabel?: string;
  referenceNo?: string;
  note?: string;
  cashierName: string;
  /** shift the money went into (SH…), shown on the receipt; undefined = not in a shift */
  shiftNumber?: string;
  previousPaid: number;
  remainingAfter: number;
}

export interface DebtRecord {
  orderId: string;
  orderNumber: string;
  orderDate: string;
  dueDate?: string;
  customerId: string;
  customerCode?: string;
  customerName: string;
  customerPhone?: string;
  customerType?: 'INDIVIDUAL' | 'COMPANY';
  companyName?: string;
  taxId?: string;
  taxAddress?: string;
  totalAmount: number;
  paidAmount: number;
  remainingDebt: number;
  progressPercent: number; // 0 - 100
  status: DebtStatus;
  installments: DebtPaymentInstallment[];
  lastPaymentDate?: string;
}

// --- Warranty & Product Claims Management ---

export type ClaimResolutionType =
  | 'REPLACE_ITEM'      // เปลี่ยนสินค้าชิ้นใหม่ทันที
  | 'REFUND_CASH'       // คืนเป็นเงินสด
  | 'REFUND_TRANSFER'   // คืนเป็นเงินโอน
  | 'STORE_DISCOUNT'    // เปลี่ยนเป็นส่วนลดบิลซื้อปัจจุบัน
  | 'SUPPLIER_RMA';     // รับเข้าส่งเคลมโรงงาน/ซัพพลายเออร์

export type ClaimStatus =
  | 'COMPLETED'          // เคลมสำเร็จ (เปลี่ยนของหรือคืนเงินแล้ว)
  | 'PENDING_CHECKOUT'   // รอชำระเงินบิลหน้าร้าน (ใช้เป็นส่วนลดบิลนี้)
  | 'PENDING_SUPPLIER'   // รอส่งเคลมซัพพลายเออร์
  | 'SENT_TO_SUPPLIER'   // ส่งเคลมซัพพลายเออร์แล้ว
  | 'SUPPLIER_REPLACED'  // ได้รับของเปลี่ยนจากซัพพลายเออร์แล้ว
  | 'SCRAPPED';          // ตัดจำหน่าย / ทิ้ง

export interface ClaimRecord {
  id: string; // CL<YYMM>-<NNNN> (older CLM-YYMMnnnnn)
  claimDate: string; // ISO date string
  orderId: string;
  orderNumber: string;
  orderDate: string;
  customerId?: string | null;
  customerName: string;
  customerPhone?: string | null;
  productId: string;
  productName: string;
  sku: string;
  unitName: string;
  quantity: number;
  unitPrice: number;
  totalClaimValue: number;
  conversionFactor?: number;
  baseQuantity?: number;
  defectReason: string;
  resolutionType: ClaimResolutionType;
  refundAmount?: number;
  refundAccountId?: string;
  refundAccountLabel?: string;
  refundAccountNumber?: string;
  discountAmount?: number;
  replacementProductId?: string;
  replacementProductName?: string;
  replacementSku?: string;
  replacementUnitName?: string;
  replacementConversionFactor?: number;
  status: ClaimStatus;
  cashierName: string;
  note?: string;
  isReplacementItem?: boolean;
  parentClaimId?: string; // If this item was a replacement from a previous claim
  claimedInOrderNumber?: string; // If used as discount in a POS checkout order
  supplierId?: string;
  supplierName?: string;
  supplierTrackingNo?: string;
  costPrice?: number;
  totalCostValue?: number;
  returnDocId?: string;
  settledInBillNumber?: string;
  completedDate?: string;
}

export type SupplierReturnItemType = 'DEFECTIVE' | 'OVERSTOCK';

export interface SupplierReturnItem {
  /** name / supplier code printed for the note's name mode (server-resolved, docs/product-names.md) */
  docName?: string | null;
  docCode?: string | null;
  claimId?: string;             // รหัสใบเคลมเดิม CLM-xxx (ถ้ามาจากเคลม)
  poId?: string;                // รหัสใบ PO (ถ้าอ้างอิง PO)
  poNumber?: string;
  poItemId?: string;
  productId: string;
  productName: string;
  sku: string;
  unitName: string;
  quantity: number;
  unitCost: number;            // ราคาทุนต่อหน่วย
  totalCost: number;           // มูลค่ารวม = quantity * unitCost
  itemType: SupplierReturnItemType; // 'DEFECTIVE' = สินค้าชำรุด/มีปัญหา, 'OVERSTOCK' = สินค้าปกติขายไม่ออก
  defectReason?: string;        // อาการเสียที่ส่งคืน (กรณีชำรุด)
  returnReason?: string;        // เหตุผลการส่งคืน (กรณีขายไม่ออก/คืนทั่วไป)
  originalOrderNumber?: string; // บิลขายเดิมที่ลูกค้าซื้อไป (ถ้ามี)
}

export interface SupplierReturnDeduction {
  billNumber: string;
  deductedAmount: number;
  deductedAt: string;
  netPaid: number;
  note?: string;
}

export interface SupplierReturnNote {
  id: string;                  // RTN-YYYYMMDD-XXXX
  noteNumber?: string;         // same as id (document number)
  returnDate: string;          // ISO date string
  supplierId: string;
  supplierName: string;
  supplierContact?: string;
  supplierPhone?: string;
  supplierAddress?: string;
  linkedPoId?: string;         // ใบ PO ที่เชื่อมโยงนำไปลดหนี้
  linkedPoNumber?: string;
  items: SupplierReturnItem[];
  totalQuantity: number;
  defectiveTotalCost?: number; // ยอดรวมสินค้าชำรุด
  overstockTotalCost?: number; // ยอดรวมสินค้าขายไม่ออก
  totalCreditAmount: number;   // ยอดเงินที่ต้องหักลดหนี้ตามราคาทุนรวม (เช่น 50 บาท)
  remainingCreditAmount: number; // ยอดคงเหลือที่ยังไม่ได้หัก (รองรับหักหลายรอบ)
  status: 'PENDING_DEDUCTION' | 'PARTIALLY_DEDUCTED' | 'DEDUCTED' | 'CANCELLED';
  deductions?: SupplierReturnDeduction[];
  notes?: string;
  createdBy: string;
  /** SHOP | SUPPLIER: product names printed on this note ("ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต") */
  docNameMode?: string;
}

export interface ClaimEligibleItem {
  orderId: string;
  orderNumber: string;
  orderDate: string;
  customerId?: string | null;
  customerName: string;
  customerPhone?: string | null;
  productId: string;
  productName: string;
  sku: string;
  unitName: string;
  conversionFactor?: number;
  boughtQuantity: number;
  alreadyClaimedQuantity: number;
  availableClaimQuantity: number;
  baseBoughtQuantity?: number;
  alreadyClaimedBaseQuantity?: number;
  availableBaseClaimQuantity?: number;
  baseUnitPrice?: number;
  availableUnits?: Array<{ id: string; unitName: string; factor: number; price: number; barcode?: string }>;
  unitPrice: number;
  isReplacementWarranty?: boolean;
  originalClaimId?: string;
}

// =============================================
// Server (API) JSON shapes
// =============================================
// What the NestJS backend actually sends. Quantity columns are converted to JSON numbers by the
// backend (QtyResponseInterceptor); other Prisma Decimal columns (money) are serialised as
// strings ("12.50"), so raw rows type them as DecimalJson and readers wrap them in Number().
// Computed/formatted fields are plain numbers. Most raw rows list only the fields the frontend
// reads, as optional, because the same mappers also accept older/local shapes.

/** A Prisma Decimal money column as JSON ("12.50"), or a number where the server computed it. */
export type DecimalJson = number | string;

/** Paginated list envelope (`{ data, meta }`). */
export interface ApiPage<T> {
  data: T[];
  meta?: { total: number; page: number; limit: number; totalPages: number };
}

/** Endpoints read by code that accepts both a bare array and a `{ data }` envelope. */
export type ApiListResponse<T> = T[] | ApiPage<T>;

/** Query-string parameters (passed to URLSearchParams). */
export type QueryParams = Record<string, string>;

/** Rows of an ApiListResponse, or null when the body is neither shape. */
export function apiListRows<T>(res: ApiListResponse<T> | null | undefined): T[] | null {
  if (Array.isArray(res)) return res;
  if (res && Array.isArray(res.data)) return res.data;
  return null;
}

// --- Auth ---

export type UserRole = 'ADMIN' | 'MANAGER' | 'CASHIER' | 'WAREHOUSE';

export interface ApiAuthUser {
  id: string;
  username: string;
  fullName: string;
  name?: string;
  role: UserRole;
  permissions?: string[];
  isActive?: boolean;
  mustChangePassword?: boolean;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  user: ApiAuthUser;
}

/** GET /auth/users row */
export interface ApiUserRow {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  permissions: string[] | null;
  isActive: boolean;
  lastLoginAt: string | null;
  /** Gmail linked for Google login from outside the shop (docs/google-login.md) */
  googleEmail?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface UpdateUserRequest {
  fullName?: string;
  role?: UserRole;
  permissions?: string[];
  password?: string;
  pinCode?: string;
  isActive?: boolean;
  /** '' / null = unlink */
  googleEmail?: string | null;
}

/** GET /auth/remote-identity: the visitor's Cloudflare Access e-mail and the shop user linked to it */
export interface RemoteIdentity {
  remote: boolean;
  email: string | null;
  user: { username: string; fullName: string } | null;
}

// --- Shifts ---

export interface ApiCashMovement {
  id: string;
  shiftId?: string;
  type: string; // 'IN' | 'OUT'
  amount: DecimalJson;
  reason?: string | null;
  category?: string;
  createdAt: string;
}

/** Shift row (GET /shifts/:id/summary -> shift) */
export interface ApiShiftRecord {
  id: string;
  shiftNumber?: string | null;
  userId?: string;
  terminalId?: string | null;
  status?: string; // 'OPEN' | 'CLOSED'
  openedAt: string;
  closedAt: string | null;
  startingCash?: DecimalJson;
  actualCash?: DecimalJson | null;
  note?: string | null;
  user?: { id?: string; fullName?: string } | null;
  cashMovements?: ApiCashMovement[];
  orders?: unknown[];
  // older servers sent the totals on the shift row itself
  cashSales?: DecimalJson;
  promptpaySales?: DecimalJson;
  creditCardSales?: DecimalJson;
  debtSales?: DecimalJson;
  cashIn?: DecimalJson;
  cashOut?: DecimalJson;
}

/** Totals the server computes for a shift (backend shiftFigures). */
export interface ApiShiftFigures {
  startingCash?: number;
  cashSales?: number;
  qrSales?: number;
  transferSales?: number;
  promptpaySales?: number;
  creditCardSales?: number;
  cardSales?: number;
  debtSales?: number;
  creditSales?: number;
  creditNoteSales?: number;
  otherSales?: number;
  totalSales?: number;
  returnsTotal?: number;
  returnCount?: number;
  netSales?: number;
  discountTotal?: number;
  cashIn?: number;
  otherCashIn?: number;
  cashOut?: number;
  debtCollectionCash?: number;
  debtCollectionCount?: number;
  debtCollectionQrTransfer?: number;
  debtCollectionTotal?: number;
  transferAccounts?: ShiftTransferAccount[];
  transferSalesTotal?: number;
  transferGrandTotal?: number;
  cashRefunds?: number;
  returnRefundAmount?: number;
  returnRefundCount?: number;
  voidRefundAmount?: number;
  voidRefundCount?: number;
  claimRefundAmount?: number;
  claimRefundCount?: number;
  expectedCash?: number;
  orderCount?: number;
  voidCount?: number;
  cashMovements?: ShiftCashMovementItem[];
}

export interface ShiftCashMovementItem {
  id: string;
  type: 'IN' | 'OUT' | string;
  category: string;
  amount: number;
  reason: string;
  createdAt: string;
}

/** GET /shifts/current, POST /shifts/open, GET /shifts/:id/summary */
export interface ApiShiftSummary extends ApiShiftFigures {
  shift: ApiShiftRecord;
  shiftCode?: string | null;
  terminalId?: string | null;
  status?: string;
}

/**
 * One shift as read by mapServerShiftToSummary: a /shifts/history row, or a summary flattened
 * onto its shift row. Every field is optional; legacy names are accepted.
 */
export interface ApiShiftLike extends ApiShiftFigures {
  id: string;
  shiftId?: string;
  shiftNumber?: string | null;
  shiftCode?: string | null;
  code?: string;
  userId?: string;
  userName?: string;
  user?: { id?: string; fullName?: string } | null;
  terminalId?: string | null;
  note?: string | null;
  status?: string;
  shiftStatus?: string;
  isOpen?: boolean;
  openedAt: string;
  closedAt?: string | null;
  openingCash?: DecimalJson;
  actualCash?: DecimalJson | null;
  ordersCount?: number;
  cashInAmount?: number;
  cashOutAmount?: number;
  cashRefundAmount?: number;
  billDiscountsTotal?: number;
  pointsDiscountsTotal?: number;
  bankAccountBreakdown?: Array<{ accountLabel: string; amount: number }>;
  /** callers flattening an ApiShiftSummary blank out its nested shift */
  shift?: undefined;
}

export interface CashMovementRequest {
  type: 'in' | 'out';
  amount: number;
  reason: string;
  clientMovementId: string;
  purpose?: string;
  expenseCategoryId?: string;
  bankAccountId?: string;
  approvalId?: string;
  category?: string;
}

// --- Products ---

export interface ApiProductBarcode {
  id?: string;
  barcode?: string;
  label?: string | null;
  supplierId?: string;
}

/** products.packagingUnits row (name / qtyPerPrev / barcode / priceLevel1-5); older shapes used unitName / factor / price. */
export interface ApiProductPackagingUnit extends ProductPackagingUnit {
  unitName?: string;
  factor?: number;
  price?: DecimalJson;
}

export interface ApiProductSupplierLink {
  id?: string;
  supplierId?: string;
  supplierName?: string;
  supplierSku?: string | null;
  /** ชื่อสินค้าของผู้ขาย */
  supplierProductName?: string | null;
  unitCost?: DecimalJson | null;
  lastCost?: DecimalJson;
  isPreferred?: boolean;
  notes?: string;
  supplier?: { id?: string; name?: string } | null;
}

/** Product as the server sends it (GET /products, /products/:id, /products/barcode/:code). */
export interface ApiProduct {
  id: string;
  /** GET /products/page rows: cost per unit of the stock on hand (FIFO pool, else costPrice); VIEW_COST only */
  unitCost?: DecimalJson | null;
  name?: string;
  /** ชื่อผู้ผลิต (optional) */
  manufacturerName?: string | null;
  /** colour / pattern options (docs/product-variant-options.md) */
  variantOptions?: string[];
  /** shown in the LINE shop (default true; docs/online-shop-photos-home-visibility.md) */
  showOnline?: boolean;
  /** ยังไม่ได้นับ (docs/stock-uncounted.md) */
  stockUncounted?: boolean;
  sku: string;
  categoryId?: string | null;
  category?: string;
  description?: string | null;
  unit?: string | null;
  price?: DecimalJson;
  basePrice?: DecimalJson;
  costPrice?: DecimalJson;
  cost?: DecimalJson;
  priceLevel1?: DecimalJson | null;
  priceLevel2?: DecimalJson | null;
  priceLevel3?: DecimalJson | null;
  priceLevel4?: DecimalJson | null;
  priceLevel5?: DecimalJson | null;
  imageUrl?: string | null;
  image?: string | null;
  hasVat?: boolean;
  isBundle?: boolean;
  isActive?: boolean;
  minStockAlert?: number | null;
  stock?: number;
  computedStock?: number;
  stockBatches?: Array<{ quantityRemaining?: number }>;
  barcode?: string;
  barcodes?: Array<ApiProductBarcode | string>;
  units?: Array<{ id?: string; unitName?: string; name?: string; factor?: number; price?: DecimalJson; barcode?: string }>;
  packagingUnits?: ApiProductPackagingUnit[];
  images?: ProductImage[];
  wholesalePrices?: ProductWholesalePrice[];
  suppliers?: ApiProductSupplierLink[];
  supplierEntries?: ApiProductSupplierLink[];
  supplierId?: string | null;
  bundleItems?: ProductBundleItem[];
}

/** Body of POST/PATCH /products and of each /products/bulk-upsert row. */
export interface ProductWriteRequest {
  id?: string;
  name?: string;
  manufacturerName?: string | null;
  sku?: string;
  categoryId?: string | null;
  unit?: string | null;
  basePrice?: number | string | null;
  costPrice?: number | string | null;
  priceLevel1?: number | string | null;
  priceLevel2?: number | string | null;
  priceLevel3?: number | string | null;
  priceLevel4?: number | string | null;
  priceLevel5?: number | string | null;
  imageUrl?: string | null;
  isBundle?: boolean;
  isActive?: boolean;
  minStockAlert?: number | string | null;
  supplierId?: string | null;
  barcodes?: Array<{ barcode?: string; supplierId?: string; label?: string } | string>;
  packagingUnits?: Array<{ name?: string; qtyPerPrev?: number | string; barcode?: string | null; priceLevel1?: number | string | null; priceLevel2?: number | string | null; priceLevel3?: number | string | null; priceLevel4?: number | string | null; priceLevel5?: number | string | null }>;
  // new photo = dataUrl (+ thumbDataUrl); an existing photo of this product = its id only (data kept on the server).
  // Photos not in the list are deleted.
  images?: Array<{ id?: string; dataUrl?: string; thumbDataUrl?: string; name?: string; isCover?: boolean }>;
  wholesalePrices?: Array<{ minQuantity?: number | string | null; unitPrice?: number | string | null }>;
  bundleItems?: Array<{ childProductId?: string; quantity?: number | string }>;
  supplierEntries?: Array<{ supplierId?: string; supplierSku?: string; supplierProductName?: string; unitCost?: number | string | null; lastCost?: number | string; isPreferred?: boolean; notes?: string }>;
  /** product form stock (base unit): create = opening stock, update = new count (docs/product-form-bank-logos.md) */
  stockQuantity?: number;
  /** update with stockQuantity: the stock the user saw (409 STOCK_CHANGED when it changed meanwhile) */
  expectedStock?: number;
}

export interface BulkUpsertResponse {
  success: boolean;
  created: number;
  updated: number;
  skipped: number;
  /** rows matched by barcode that carried another SKU (kept as is); a row matched by its system id renames (skuRenamed) */
  skuRenamed?: number;
  skuKept?: number;
  total: number;
}

export interface ApiCategory {
  id?: string;
  name?: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface CategoryWriteRequest {
  name?: string;
  color?: string;
  icon?: string;
  sortOrder?: number;
  isActive?: boolean;
}

// --- Orders ---

export interface ApiOrderItem {
  id?: string;
  productId?: string;
  product?: { id?: string; name?: string; sku?: string; unit?: string | null } | null;
  name?: string;
  productName?: string;
  sku?: string;
  code?: string;
  unitName?: string;
  unitId?: string;
  conversionFactor?: number;
  quantity?: number;
  unitPrice?: DecimalJson;
  price?: DecimalJson;
  discountAmount?: DecimalJson | null;
  /** stored per-unit line discount (order_items.line_discount_type / _value, bills from 2026-12-03) */
  lineDiscountType?: string | null;
  lineDiscountValue?: DecimalJson | null;
  /** local POS copies: the cart line's discount (per unit when discountPerUnit) */
  discountType?: string | null;
  discountValue?: DecimalJson | null;
  discountPerUnit?: boolean;
  total?: DecimalJson | null;
  lineTotal?: DecimalJson | null;
  itemNote?: string | null;
  note?: string | null;
  bundleData?: unknown;
  /** order_items.variant_picks: colour / pattern picks (docs/product-variant-options.md) */
  variantPicks?: unknown;
}

export interface ApiOrderPayment {
  method?: string;
  amount?: DecimalJson;
  referenceNo?: string | null;
  bankAccountId?: string | null;
  cashReceived?: DecimalJson | null;
  changeAmount?: DecimalJson | null;
}

export interface ApiOrderCustomer {
  id?: string;
  name?: string | null;
  /** the customer's points balance after the sale (checkout response) */
  points?: DecimalJson | null;
  phone?: string | null;
  address?: string | null;
  taxId?: string | null;
  companyName?: string | null;
  branchName?: string | null;
}

/**
 * An order as the receipt / claim mappers read it: a server order (GET /orders) or a local POS
 * Order. Every field is optional and read defensively.
 */
export interface ApiOrderLike {
  id?: string;
  /** price level of the bill (orders.price_level; null on bills before levels were stored) */
  priceLevel?: number | null;
  orderNumber?: string;
  status?: string;
  createdAt?: string;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  customerTaxId?: string | null;
  customer?: string | ApiOrderCustomer | null;
  user?: { fullName?: string; username?: string } | null;
  userName?: string;
  items?: ApiOrderItem[];
  payments?: ApiOrderPayment[];
  paymentMethod?: string | null;
  subtotal?: DecimalJson;
  discountAmount?: DecimalJson | null;
  billDiscountAmount?: number;
  pointsDiscountAmount?: number;
  claimDiscountAmount?: number;
  vatAmount?: DecimalJson | null;
  totalAmount?: DecimalJson;
  total?: DecimalJson;
  cashReceived?: DecimalJson | null;
  changeAmount?: DecimalJson | null;
  pointsUsed?: number | null;
  pointsEarned?: number | null;
  customerPointsEarned?: number | null;
  customerPointsBalance?: number | null;
  debt?: { remainingAmount?: DecimalJson } | null;
  note?: string | null;
  remarks?: string | null;
}

/** Body of POST /orders/checkout (also kept in the offline outbox). */
export interface CheckoutRequest {
  clientOrderId: string;
  approvalId?: string;
  terminalId?: string;
  orderNumber?: string;
  customerId?: string | null;
  /** price level of the bill (1-5): member's level or the walk-in level chosen (docs/pos-price-level.md) */
  priceLevel?: number;
  /** online order (LINE shop) paid by this bill */
  onlineOrderId?: string;
  shiftId?: string;
  createdAt?: string;
  discountAmount?: number;
  claimDiscountAmount?: number;
  claimRefs?: { claimId?: string; pending?: Array<{ orderId: string; productId: string; quantity: number }> };
  pointsUsed?: number;
  pointsDiscountAmount?: number;
  vatAmount?: number;
  vatEnabled?: boolean;
  totalAmount: number;
  note?: string;
  items: Array<{
    productId: string;
    quantity: number;
    unitPrice: number;
    productName?: string;
    unitId?: string;
    unitName?: string;
    conversionFactor?: number;
    /** TOTAL baht off the line (the only discount figure the server charges) */
    discountAmount?: number;
    /** the per-unit discount as typed, stored for reprints when it gives back discountAmount (absent in old outbox rows) */
    discountType?: string;
    discountValue?: number;
    isClaimReplacement?: boolean;
    claimQuantity?: number;
    /** colour / pattern picks in the line's unit; the rest is mixed (docs/product-variant-options.md) */
    variantPicks?: VariantPick[];
  }>;
  payments: Array<{
    method: string;
    amount: number;
    referenceNo?: string;
    bankAccountId?: string;
    cashReceived?: number;
    changeAmount?: number;
  }>;
}

/** POST /orders/checkout result (the saved order), or the offline-outbox placeholder. */
export interface CheckoutResult extends ApiOrderLike {
  id: string;
  orderNumber: string;
  isOfflineSaved?: boolean;
}

// --- Debts ---

export interface ApiDebtPayment {
  id: string;
  receiptNo?: string;
  paymentDate: string;
  amount: DecimalJson;
  paymentMethod: PaymentMethodType;
  referenceNo?: string;
  cashierName: string;
  note?: string;
  cancelledAt?: string | null;
  /** cashier shift the money went into (null = not in a shift) */
  shiftId?: string | null;
  shift?: { id: string; shiftNumber: string } | null;
  /** bank account a QR / transfer went into (docs/transfer-receipts-report.md); null = cash / not known */
  bankAccount?: { id: string; bankName: string; bankCode?: string | null; accountName: string; accountNumber: string } | null;
}

/** GET /debts row */
export interface ApiDebt {
  id?: string;
  orderId: string;
  customerId: string;
  totalDebt: DecimalJson;
  paidAmount: DecimalJson;
  remainingAmount: DecimalJson;
  dueDate?: string;
  createdAt: string;
  status?: string;
  order?: { id?: string; orderNumber?: string; createdAt?: string } | null;
  customer?: {
    id?: string;
    name?: string;
    phone?: string;
    address?: string | null;
    code?: string;
    profile?: { code?: string; type?: 'INDIVIDUAL' | 'COMPANY'; companyName?: string; taxId?: string; taxAddress?: string } | null;
  } | null;
  payments?: ApiDebtPayment[];
}

export interface DebtPayRequest {
  amount: number;
  paymentMethod?: string;
  referenceNo?: string;
  cashierName?: string;
  note?: string;
  shiftId?: string;
  /** required: 'NONE' (no cashier shift), 'POS' (the POS's current shift in shiftId) or a picked shift id */
  shiftChoice: string;
  bankAccountId?: string;
  clientPaymentId?: string;
}

export interface DebtPayResponse {
  success: boolean;
  payment?: ApiDebtPayment;
  debt?: ApiDebt;
}

// --- Suppliers, purchase orders, payables ---

export interface ApiSupplier {
  id: string;
  name: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  taxId?: string | null;
  creditTerms?: number | null;
  isActive?: boolean;
}

export interface SupplierWriteRequest {
  name?: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  taxId?: string | null;
  creditTerms?: number | null;
  isActive?: boolean;
}

export interface ApiPurchaseOrderItem {
  id?: string;
  productId: string;
  product?: { id?: string; name?: string; sku?: string; unit?: string | null } | null;
  productName?: string;
  name?: string;
  sku?: string;
  /** the line's pack unit (quantity / unitCost / receivedQty in it), factor = base units per pack; none = base unit */
  unitName?: string | null;
  unitFactor?: number;
  quantity?: number;
  receivedQty?: number;
  receivedQuantity?: number;
  unitCost?: DecimalJson;
  unitPrice?: DecimalJson;
  costPrice?: DecimalJson;
  total?: DecimalJson | null;
  discountType?: string;
  discountValue?: DecimalJson;
  vatRate?: DecimalJson;
  netAmount?: DecimalJson;
  vatAmount?: DecimalJson;
}

/** A credit note amount already taken off a PO (legacy local bookkeeping). */
export interface ApiPoDeductedReturn {
  returnNoteId: string;
  returnNumber: string;
  amount: number;
  deductedAt: string;
  note?: string;
}

/** GET /purchase-orders row (with supplier and items) */
export interface ApiPurchaseOrder {
  id: string;
  poNumber: string;
  supplierId?: string;
  supplier?: ApiSupplier | null;
  supplierName?: string;
  status: string;
  paymentStatus?: string;
  totalAmount?: DecimalJson;
  paidAmount?: DecimalJson;
  remainingPayable?: DecimalJson | null;
  supplierInvoiceNo?: string | null;
  supplierInvoiceDate?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  billDate?: string;
  issueDate?: string;
  issuedAt?: string;
  createdAt?: string;
  items?: ApiPurchaseOrderItem[];
  deductedReturns?: ApiPoDeductedReturn[];
  /** legacy local payment entries */
  payments?: PayablePaymentEntry[];
}

/** One payment of a supplier bill (cash/transfer, credit notes and discount of one voucher). */
export interface PayablePaymentEntry {
  id: string;
  voucherId?: string;
  voucherNumber?: string;
  paymentDate: string;
  paymentMethod: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'OTHER';
  totalBillAmount: number;
  deductedCreditAmount: number;
  discountAmount?: number;
  netCashOrTransferPaid: number;
  deductedNotes: Array<{
    returnNoteId: string;
    amount: number;
  }>;
  bankAccountId?: string;
  bankAccountLabel?: string;
  referenceNo?: string;
  note?: string;
  cashierName: string;
}

export interface PurchaseOrderWriteRequest {
  supplierId?: string;
  supplierInvoiceNo?: string;
  billDate?: string;
  dueDate?: string | null;
  notes?: string | null;
  status?: string;
  billDiscountType?: string;
  billDiscountValue?: number;
  items?: Array<{ productId: string; quantity: number; unitCost: number; discountType?: string; discountValue?: number; vatRate?: number }>;
}

export interface PurchaseReceiveRequest {
  clientReceiptId?: string;
  adjustAndComplete?: boolean;
  /** required when a line receives more than the PO still expects (docs/po-over-receive.md) */
  overReceive?: 'ADJUST_PO' | 'KEEP_PO';
  supplierInvoiceNo?: string;
  /** 'YYYY-MM-DD' printed on the supplier's bill */
  supplierInvoiceDate?: string;
  items: Array<{ purchaseOrderItemId: string; receivedQty: number; unitCost: number }>;
}

/** GET /payables/vouchers row */
export interface ApiPaymentVoucher {
  id?: string;
  voucherNumber?: string;
  status?: string;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  supplierId?: string;
  supplierName?: string;
  supplierContact?: string;
  supplierPhone?: string;
  supplierAddress?: string;
  supplier?: ApiSupplier | null;
  paymentDate?: string;
  createdAt?: string;
  totalBillsAmount?: DecimalJson;
  deductedCreditAmount?: DecimalJson;
  debitDeducted?: DecimalJson;
  discountAmount?: DecimalJson;
  netPaidAmount?: DecimalJson;
  paymentMethod?: string;
  bankAccountId?: string | null;
  bankAccountLabel?: string | null;
  referenceNo?: string | null;
  note?: string | null;
  cashierName?: string;
  bills?: Array<{ poId: string; poNumber: string; supplierInvoiceNo?: string; billDate: string; totalBillAmount: number; remainingBeforePay: number; amountPaid: number }>;
  items?: Array<{
    purchaseOrderId?: string;
    poId?: string;
    poNumber?: string;
    supplierInvoiceNo?: string;
    totalBillAmount?: DecimalJson;
    remainingBeforePay?: DecimalJson;
    amountPaid?: DecimalJson;
    purchaseOrder?: { id?: string; poNumber?: string; supplierInvoiceNo?: string | null; billDate?: string; createdAt?: string; totalAmount?: DecimalJson } | null;
  }>;
  deductedNotes?: Array<{ returnNoteId: string; amount: number }>;
  debitNotes?: Array<{ returnNoteId?: string; returnNote?: { id?: string } | null; amountDeducted?: DecimalJson; amount?: DecimalJson }>;
}

/** Body of POST /payables/settle-multiple */
export interface SettleMultipleRequest {
  clientVoucherId: string;
  supplierId: string;
  moneyAccountId?: string;
  billsToSettle: Array<{ poId: string; amountToPay: number }>;
  matchedDebitNotes?: Array<{ returnNoteId: string; amountToDeduct: number }>;
  discountAmount?: number;
  paymentMethod: string;
  bankAccountLabel?: string;
  referenceNo?: string;
  note?: string;
  cashierName?: string;
  paymentDate?: string;
}

export interface SettleMultipleResponse {
  success?: boolean;
  voucher?: ApiPaymentVoucher;
}

// --- Supplier returns ---

/** GET /supplier-returns row (server note + metadata kept by the frontend) */
export interface ApiSupplierReturnNote {
  docNameMode?: string;
  id: string;
  returnNumber?: string;
  noteNumber?: string;
  returnDate?: string;
  createdAt?: string;
  supplierId?: string;
  supplierName?: string;
  supplierPhone?: string;
  supplierContact?: string;
  supplierAddress?: string;
  supplier?: ApiSupplier | null;
  linkedPoId?: string;
  linkedPoNumber?: string;
  items?: SupplierReturnItem[];
  totalQuantity?: number;
  defectiveTotalCost?: DecimalJson;
  overstockTotalCost?: DecimalJson;
  totalCreditAmount?: DecimalJson;
  totalAmount?: DecimalJson;
  remainingCreditAmount?: DecimalJson;
  status?: string;
  frontendStatus?: string;
  notes?: string | null;
  note?: string | null;
  reason?: string | null;
  deductions?: SupplierReturnDeduction[];
  createdBy?: string;
}

/** Body of POST /supplier-returns */
export interface SupplierReturnWriteRequest extends Omit<Partial<SupplierReturnNote>, 'status'> {
  returnNumber?: string;
  noteNumber?: string;
  status?: string;
  totalAmount?: number;
  reason?: string;
  deductStock?: boolean;
}

// --- Claims ---

/** GET /claims row: the server claim plus the metadata the frontend stored with it. */
export interface ApiClaim {
  id: string;
  claimNumber?: string;
  orderId?: string | null;
  order?: { id?: string; orderNumber?: string; createdAt?: string } | null;
  orderNumber?: string;
  orderDate?: string;
  claimDate?: string;
  receivedDate?: string;
  createdAt?: string;
  customerId?: string | null;
  customer?: { id?: string; name?: string; phone?: string | null } | null;
  customerName?: string;
  customerPhone?: string | null;
  productId: string;
  product?: { id?: string; name?: string; sku?: string; unit?: string | null; costPrice?: DecimalJson } | null;
  productName?: string;
  sku?: string;
  unitName?: string;
  quantity?: number;
  conversionFactor?: number;
  baseQuantity?: number;
  unitPrice?: number; // claim metadata (JSON number)
  totalClaimValue?: number;
  refundAmount?: number;
  refundAccountId?: string;
  refundAccountLabel?: string;
  refundAccountNumber?: string;
  discountAmount?: number;
  replacementProductId?: string;
  replacementProductName?: string;
  replacementSku?: string;
  replacementUnitName?: string;
  replacementConversionFactor?: number;
  defectReason?: string;
  problemDescription?: string;
  resolutionType?: ClaimResolutionType;
  claimType?: string;
  frontendStatus?: string;
  claimStatus?: string;
  status?: string;
  cashierName?: string;
  note?: string;
  resolutionNote?: string;
  isReplacementItem?: boolean;
  parentClaimId?: string;
  claimedInOrderNumber?: string;
  supplierId?: string;
  supplierName?: string;
  supplierTrackingNo?: string;
  costPrice?: number;
  totalCostValue?: number;
  returnDocId?: string;
  settledInBillNumber?: string;
  completedDate?: string;
}

/** GET /claims/inventory/list row */
export interface ApiClaimInventoryItem {
  id: string;
  productId?: string;
  product?: { id?: string; name?: string; sku?: string; unit?: string | null; costPrice?: DecimalJson } | null;
  productName?: string;
  sku?: string;
  unitName?: string;
  quantity?: number;
  unitCost?: DecimalJson;
  condition?: string;
  location?: string;
  note?: string | null;
  claimId?: string;
  customerId?: string | null;
  customerName?: string;
  customerPhone?: string | null;
  supplierId?: string;
  supplierName?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}

// --- Customers, bank accounts, settings ---

/** GET /customers row: Customer fields, older rows keep some of them in `profile`. */
export interface ApiCustomer extends Partial<Omit<Customer, 'priceLevel'>> {
  priceLevel?: number | string;
  profile?: Partial<Customer> | null;
}

export interface ApiBankAccount {
  id?: string;
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  branch?: string | null;
  qrImageUrl?: string | null;
  qrCodeUrl?: string | null;
  /** PromptPay ID for a generated QR (MOBILE / NATIONAL_ID / EWALLET, digits only). */
  promptpayType?: string | null;
  promptpayId?: string | null;
  /** bank of the account (shared/src/thai-banks.ts), null = older account */
  bankCode?: string | null;
  /** owner's own logo (data URL, PNG / JPEG / WebP) */
  logoUrl?: string | null;
  color?: string | null;
  isDefault?: boolean;
  /** false = "เลิกใช้" (kept for old bills; not offered for payments; docs/bank-account-delete.md) */
  isActive?: boolean;
}

export interface BankAccountWriteRequest {
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  branch?: string | null;
  qrCodeUrl?: string | null;
  promptpayType?: string | null;
  promptpayId?: string | null;
  bankCode?: string | null;
  logoUrl?: string | null;
  color?: string;
  isDefault?: boolean;
}

/** GET /settings (camelCase store settings; older servers may send other keys too). */
export interface ApiStoreSettings {
  storeName?: string;
  branchName?: string;
  taxId?: string;
  storePhone?: string;
  storeEmail?: string;
  storeAddress?: string;
  receiptHeader?: string;
  receiptFooter?: string;
  logoUrl?: string | null;
  qrImageUrl?: string | null;
  qrLabel?: string;
  lineFriendUrl?: string | null;
  vatRate?: number | string;
  vatEnabled?: boolean;
  lowStockThreshold?: number | string;
  cashMovementApprovalLimit?: number | string;
  dashboardDueDays?: number;
  allowDecimalQty?: boolean;
  loyaltyConfig?: LoyaltyConfigJson | null;
  /** what slips / A4 documents show (shared/src/receipt-options.ts); null = defaults */
  receiptOptions?: { slip?: Record<string, boolean>; a4?: Record<string, boolean> } | null;
  /** SHOP | SUPPLIER: default product names on new supplier documents */
  supplierDocNameMode?: string;
  posAskCustomerAtStart?: boolean;
  walkInLevelNeedsDiscount?: boolean;
  posPickMemberAfterSale?: boolean;
  /** seconds the POS success / change screen stays (0 = until Enter / Esc / next scan) */
  posChangeScreenSeconds?: number;
  /** shop names of the price levels (online shop config), read-only */
  levelNames?: Record<string, string>;
  /** levels some active product has a price at (1 always) */
  usedLevels?: number[];
  priceLevelCount?: number;
}

/** store_settings.loyalty_config (see customer-service LoyaltySystemConfig) */
export interface LoyaltyConfigJson {
  defaultPointEarnRateBaht?: number;
  defaultPointEarnUnits?: number;
  defaultPointRedeemRatePoints?: number;
  defaultPointRedeemDiscountBaht?: number;
  isLoyaltyEnabled?: boolean;
}

// --- Documents ---

export type DocumentType = 'ORDER' | 'CLAIM' | 'SHIFT' | 'DEBT' | 'PURCHASE_ORDER' | 'SUPPLIER_RETURN' | 'PAYMENT_VOUCHER';

/** GET /documents/search row; rawData is the server record of that document type. */
export interface ApiDocumentSearchResult {
  type: DocumentType;
  typeName: string;
  id: string;
  docNumber: string;
  date: string | Date;
  status: string;
  amount?: number;
  customerName?: string;
  description: string;
  rawData: unknown;
}
