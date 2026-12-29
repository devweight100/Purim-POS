import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { CartItem, HeldBill, Product, ProductUnit, ClaimRecord, PendingClaimItem, type LineDiscountType } from '../types';
import { calculateSmartRollupAndPricing, findStoreProduct } from '../cart-pricing';
import { getCustomerById } from '../customer-service';
import { unitCandidates } from '../pos/price-level';
import { repriceCartFromCatalog, type CartPriceChange } from '../pos/cart-catalogue-refresh';
import { normalizeLevel, pickLevelPrice, type PriceLevel } from '@shared/price-level';
import { loadStoreSettings } from '../store-settings-storage';
import { addQty, mulQty, roundQty } from '../qty';
import { followTouchedLine, touchLine, type LastTouchedLine } from './cart-last-touched';
import { cartLineDiscount, cartLineTotal, cartTotals, maxLineDiscountValue, migrateLegacyLineDiscount, normVatRate, type CartLineInput } from '@shared/pricing';
import { normalizeVariantPicks, type VariantPick } from '@shared/variant-picks';

/** A cart line in the shape of the shared pricing functions. */
export function toPricingLine(item: CartItem): CartLineInput {
  return {
    unitPrice: item.customPrice ?? item.originalPrice,
    quantity: item.quantity,
    claimQuantity: item.claimQuantity || 0,
    discountType: item.discountType,
    discountValue: item.discountValue,
    hasVat: item.hasVat,
  };
}

/** Claim credit requested by the attached claim and the STORE_DISCOUNT pending claims. */
function claimCredit(s: Pick<CartStore, 'attachedClaim' | 'pendingClaims'>): number {
  let total = 0;
  if (s.attachedClaim) total += s.attachedClaim.discountAmount ?? (s.attachedClaim.quantity * s.attachedClaim.unitPrice);
  for (const c of (s.pendingClaims || []).filter((p) => p.resolutionType === 'STORE_DISCOUNT')) {
    total += c.discountAmount ?? (c.quantity * c.unitPrice);
  }
  return total;
}

/** Bill totals of the cart (VAT only when the store charges VAT, at the store rate). */
function totalsOf(s: CartStore) {
  const settings = loadStoreSettings();
  const vatOn = s.isVatEnabled && settings.vatEnabled === true;
  return cartTotals({
    lines: s.items.map(toPricingLine),
    billDiscountType: s.billDiscountType,
    billDiscountValue: s.billDiscountValue,
    pointsDiscount: s.pointsDiscountValue,
    claimDiscount: claimCredit(s),
    vatRate: vatOn ? normVatRate(settings.vatRate) : 0,
  });
}

interface CartStore {
  items: CartItem[];
  customerId: string | null;
  customerName: string | null;
  billDiscountType: 'none' | 'baht' | 'percent';
  billDiscountValue: number;
  pointsDiscountValue: number;
  pointsUsed: number;
  attachedClaim: ClaimRecord | null;
  pendingClaims: PendingClaimItem[];
  note: string;
  isVatEnabled: boolean;
  heldBills: HeldBill[];
  editingOrderId: string | null;
  /** online order (LINE shop) loaded into this cart; checkout links the bill to it */
  onlineOrderId: string | null;
  /** line the cashier touched last (highlighted + scrolled to on the POS); not persisted */
  lastTouched: LastTouchedLine | null;
  /** price level of this bill: the member's level, or the level chosen for a walk-in bill (docs/pos-price-level.md) */
  priceLevel: PriceLevel;
  /** the customer / level of this bill was chosen (member picked or walk-in level set): no start-of-bill dialog */
  levelChosen: boolean;

  // Actions
  /** false = not added (the product has no price at any level: "สินค้านี้ยังไม่ได้ตั้งราคา") */
  /** `manualPrice`: a product without any price, priced by a user allowed to override (sold at that manual price) */
  addItem: (product: Product, unit?: ProductUnit, manualPrice?: number) => boolean;
  removeItem: (productId: string, unitId?: string) => void;
  updateQuantity: (productId: string, quantity: number, unitId?: string) => void;
  setCustomPrice: (productId: string, price: number | null, unitId?: string) => void;
  /** baht = baht off EACH charged unit (docs/pos-line-discount-per-unit.md); clamped to 0..unit price / 0..100 % */
  setItemDiscount: (productId: string, type: LineDiscountType, value: number, unitId?: string) => void;
  setItemClaim: (productId: string, claimQty: number, reason?: string, unitId?: string, sourceOrderId?: string) => void;
  setItemNote: (productId: string, note: string, unitId?: string) => void;
  /** colour / pattern picks of a line (cleaned against the product's options and the line quantity) */
  setItemVariantPicks: (productId: string, unitId: string, picks: VariantPick[]) => void;
  setItemUnit: (productId: string, unit: ProductUnit) => void;
  setBillDiscount: (type: 'none' | 'baht' | 'percent', value: number) => void;
  setPointsDiscount: (discountBaht: number, pointsUsed: number) => void;
  clearPointsDiscount: () => void;
  setAttachedClaim: (claim: ClaimRecord | null) => void;
  clearAttachedClaim: () => void;
  addPendingClaim: (claim: PendingClaimItem) => void;
  removePendingClaim: (id: string) => void;
  clearPendingClaims: () => void;
  setNote: (note: string) => void;
  setVatEnabled: (enabled: boolean) => void;
  /** member of the bill; `level` = the member's price level (looked up in the customer list when not given) */
  setCustomer: (id: string | null, name: string | null, level?: number | null) => void;
  /** walk-in bill (no member) at a price level; also marks the bill's customer / level as chosen */
  setWalkInLevel: (level: number) => void;
  /** the selected member's level changed on the server: follow it (re-prices the cart) */
  setMemberLevel: (level: number) => void;
  /**
   * The catalogue changed (back-office edit, F5): re-price the lines priced by the catalogue and return what changed
   * (docs/pos-keys-refresh.md). Not for a bill being edited (its prices are the original sale's).
   */
  applyCatalogPrices: () => CartPriceChange[];
  /** the selected member was renamed on the server */
  syncCustomerName: (id: string, name: string) => void;
  setEditingOrderId: (id: string | null) => void;
  /** Replace the cart with an accepted online order (agreed prices, ค่าส่ง line, member). The current cart is held. */
  loadOnlineOrder: (o: { id: string; orderNo: string; customerId: string | null; customerName: string | null; note: string; items: CartItem[] }) => void;
  clearCart: () => void;
  holdBill: (label?: string) => void;
  recallBill: (id: string) => void;
  removeHeldBill: (id: string) => void;
  /**
   * POS "ค่าส่ง" (F7, owner 2026-12-11): set the fee line of the bill (the system service product), at `price`. An
   * existing fee line keeps its place; a new one goes at the end. price <= 0 removes it.
   */
  setDeliveryFeeLine: (product: { id: string; sku: string; name: string; unit: string }, price: number) => void;
  /**
   * เช็คของ (owner 2026-12-11): the scanned product replaces the line (productId, unitId) at the same place and
   * quantity, priced at the bill's level ("ใช้ราคาตัวใหม่"). false = the new product has no price.
   */
  substituteLine: (productId: string, unitId: string, product: Product, unit?: ProductUnit) => boolean;

  // Computed helpers
  getEffectivePrice: (item: CartItem) => number;
  getItemDiscountAmount: (item: CartItem) => number;
  getItemLineTotal: (item: CartItem) => number;
  getSubtotal: () => number;
  getBillDiscountAmount: () => number;
  getPointsDiscountAmount: () => number;
  getClaimDiscountAmount: () => number;
  getVatAmount: () => number;
  getTotal: () => number;
  getItemCount: () => number;
}

/**
 * Discount rules shared by every discount input (item popup, numpad, bill discount):
 * percent within 0-100, baht between 0 and the line/bill amount. Returns a Thai message or null when valid.
 */
export function validateDiscount(type: 'none' | 'baht' | 'percent', value: number, maxBaht: number): string | null {
  if (type === 'none') return null;
  if (!Number.isFinite(value) || value < 0) return 'ส่วนลดต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
  if (type === 'percent' && value > 100) return 'ส่วนลดเปอร์เซ็นต์ต้องอยู่ระหว่าง 0 - 100%';
  if (type === 'baht' && value > maxBaht + 1e-9) return `ส่วนลดต้องไม่เกินยอด ${maxBaht.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`;
  return null;
}

/**
 * Line discount entry check (F3 dialog, list numpad): percent within 0-100, a baht discount PER UNIT not above
 * the unit price (legacy whole-line baht: not above the line). Returns a Thai message or null when valid.
 */
export function validateLineDiscount(item: Pick<CartItem, 'customPrice' | 'originalPrice' | 'quantity' | 'claimQuantity'>, type: LineDiscountType, value: number, unitPrice?: number): string | null {
  if (type === 'none') return null;
  if (!Number.isFinite(value) || value < 0) return 'ส่วนลดต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
  if (type === 'percent') return value > 100 ? 'ส่วนลดเปอร์เซ็นต์ต้องอยู่ระหว่าง 0 - 100%' : null;
  const price = unitPrice ?? item.customPrice ?? item.originalPrice;
  const max = maxLineDiscountValue({ unitPrice: price, quantity: item.quantity, claimQuantity: item.claimQuantity || 0 }, type) ?? 0;
  const baht = max.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (value > max + 1e-9) return type === 'baht' ? `ส่วนลดต่อหน่วยต้องไม่เกินราคาต่อหน่วย (${baht} บาท)` : `ส่วนลดต้องไม่เกินยอดรายการ (${baht} บาท)`;
  return null;
}

/**
 * Discount of a line copied from a recorded bill (repeat / edit from history): records written since 2026-12-02 carry
 * `discountPerUnit`; older ones meant a whole-line amount and are converted like held bills (same line total).
 */
export function storedLineDiscount(item: { quantity: number; discountType?: string | null; discountValue?: number | null; discountPerUnit?: boolean }): { discountType: LineDiscountType; discountValue: number } {
  const type = item.discountType || 'baht';
  if (item.discountPerUnit) {
    return { discountType: type === 'percent' || type === 'baht_line' ? type : 'baht', discountValue: Math.max(0, Number(item.discountValue) || 0) };
  }
  return migrateLegacyLineDiscount({ quantity: item.quantity, discountType: type, discountValue: item.discountValue });
}

/** Last line of defence for stored discounts: never negative, percent never above 100. */
const clampDiscountValue = (type: LineDiscountType, value: number) => {
  const v = Number.isFinite(value) ? Math.max(0, value) : 0;
  return type === 'percent' ? Math.min(100, v) : v;
};

/**
 * Old-meaning line discounts (docs/pos-line-discount-per-unit.md): a line without the `discountPerUnit` marker was
 * stored before baht line discounts became per unit. Its baht discount is turned into the per-unit amount when that
 * gives exactly the same discount, else kept as a legacy whole-line (`baht_line`) discount; the total never changes.
 */
export function normalizeLineDiscount(item: CartItem): CartItem {
  if (item.discountPerUnit === true) return item;
  const m = migrateLegacyLineDiscount(item);
  return { ...item, discountType: m.discountType, discountValue: m.discountValue, discountPerUnit: true };
}

/** localStorage key of the persisted cart (per device / browser profile). */
export const CART_STORAGE_KEY = 'purim-pos-cart';
const CART_STORAGE_VERSION = 1;

type PersistedCart = Pick<CartStore,
  'items' | 'customerId' | 'customerName' | 'billDiscountType' | 'billDiscountValue' | 'pointsDiscountValue' |
  'pointsUsed' | 'attachedClaim' | 'pendingClaims' | 'note' | 'heldBills' | 'editingOrderId' | 'onlineOrderId' |
  'priceLevel' | 'levelChosen'>;

/** A member's level from the customer list in memory (1 when unknown). */
const memberLevel = (id: string | null | undefined): PriceLevel => normalizeLevel(id ? getCustomerById(id)?.priceLevel : 1);

/** Empty-bill fields (new bill after checkout / hold / clear). */
const EMPTY_BILL = {
  items: [] as CartItem[],
  customerId: null,
  customerName: null,
  billDiscountType: 'none' as const,
  billDiscountValue: 0,
  pointsDiscountValue: 0,
  pointsUsed: 0,
  attachedClaim: null,
  pendingClaims: [] as PendingClaimItem[],
  note: '',
  editingOrderId: null,
  onlineOrderId: null,
  lastTouched: null,
  priceLevel: 1 as PriceLevel,
  levelChosen: false,
};

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const discType = (v: unknown): 'none' | 'baht' | 'percent' => (v === 'baht' || v === 'percent' ? v : 'none');
const isCartItem = (i: unknown): i is CartItem => {
  const it = i as CartItem;
  return !!it && typeof it === 'object' && typeof it.productId === 'string' && typeof it.name === 'string' &&
    Number.isFinite(Number(it.quantity)) && Number(it.quantity) > 0 && Number.isFinite(Number(it.originalPrice));
};

/** Defensive restore: anything malformed (old schema, manual edits, partial writes) is dropped, never crashes the POS. */
export function sanitizePersistedCart(raw: unknown): Partial<PersistedCart> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const items = Array.isArray(r.items) ? r.items.filter(isCartItem).map(normalizeLineDiscount) : [];
  const heldBills = Array.isArray(r.heldBills)
    ? (r.heldBills as HeldBill[]).filter((b) => b && typeof b === 'object' && typeof b.id === 'string' && Array.isArray(b.items))
        .map((b) => ({ ...b, items: b.items.filter(isCartItem).map(normalizeLineDiscount) }))
        .filter((b) => b.items.length > 0)
    : [];
  return {
    items,
    customerId: typeof r.customerId === 'string' ? r.customerId : null,
    customerName: typeof r.customerName === 'string' ? r.customerName : null,
    billDiscountType: discType(r.billDiscountType),
    billDiscountValue: num(r.billDiscountValue),
    pointsDiscountValue: num(r.pointsDiscountValue),
    pointsUsed: num(r.pointsUsed),
    attachedClaim: r.attachedClaim && typeof r.attachedClaim === 'object' ? (r.attachedClaim as ClaimRecord) : null,
    pendingClaims: Array.isArray(r.pendingClaims) ? (r.pendingClaims as PendingClaimItem[]) : [],
    note: typeof r.note === 'string' ? r.note : '',
    heldBills,
    editingOrderId: typeof r.editingOrderId === 'string' ? r.editingOrderId : null,
    onlineOrderId: typeof r.onlineOrderId === 'string' ? r.onlineOrderId : null,
    priceLevel: normalizeLevel(r.priceLevel),
    levelChosen: r.levelChosen === true,
  };
}

// The cart and held (parked) bills are persisted on this device so a reload, crash or app restart does not
// lose them. Checkout calls clearCart(), which also clears the persisted cart (held bills stay).
export const useCartStore = create<CartStore>()(persist((set, get) => ({
  items: [],
  customerId: null,
  customerName: null,
  billDiscountType: 'none' as const,
  billDiscountValue: 0,
  pointsDiscountValue: 0,
  pointsUsed: 0,
  attachedClaim: null,
  pendingClaims: [],
  note: '',
  // VAT on sales is a store-wide setting (Settings > ข้อมูลร้าน), not a per-terminal toggle
  isVatEnabled: loadStoreSettings().vatEnabled === true,
  heldBills: [],
  editingOrderId: null,
  onlineOrderId: null,
  lastTouched: null,
  priceLevel: 1 as PriceLevel,
  levelChosen: false,

  loadOnlineOrder: (o) => {
    const state = get();
    if (state.items.length > 0) get().holdBill();
    set({
      // agreed prices: the level rule never re-prices them
      items: o.items.map((i) => ({ ...i, fixedPrice: true })),
      priceLevel: memberLevel(o.customerId),
      levelChosen: true,
      customerId: o.customerId,
      customerName: o.customerName,
      billDiscountType: 'none' as const,
      billDiscountValue: 0,
      pointsDiscountValue: 0,
      pointsUsed: 0,
      attachedClaim: null,
      pendingClaims: [],
      note: o.note,
      editingOrderId: null,
      onlineOrderId: o.id,
      lastTouched: null,
    });
  },

  setEditingOrderId: (id: string | null) => {
    set({ editingOrderId: id });
  },

  addItem: (product: Product, unit?: ProductUnit, manualPrice?: number) => {
    const selectedUnit = unit || product.units[0];
    if (!selectedUnit) return false;
    // price of this unit at the bill's level (shared rule); no price at any level -> not sold (unless priced by hand)
    const levelPrices = unitCandidates(product, selectedUnit);
    const manual = manualPrice !== undefined && Number.isFinite(manualPrice) && manualPrice >= 0 ? Math.round(manualPrice * 100) / 100 : null;
    const pick = pickLevelPrice(levelPrices, get().priceLevel) ?? (manual !== null ? { price: 0, level: undefined } : null);
    if (!pick) return false;

    set((state) => {
      const existing = state.items.find(
        (i) => i.productId === product.id && i.unitId === selectedUnit.id
      );
      let rawUpdated: CartItem[];
      if (existing) {
        rawUpdated = state.items.map((i) => {
          if (i.productId === product.id && i.unitId === selectedUnit.id) {
            const newQty = addQty(i.quantity, 1);
            const updatedBundle = i.bundleData
              ? i.bundleData.map((b) => ({
                  ...b,
                  totalQuantity: mulQty(b.quantityPerBundle, newQty),
                }))
              : undefined;
            return { ...i, quantity: newQty, bundleData: updatedBundle };
          }
          return i;
        });
      } else {
        let bundleSnapshot: CartItem['bundleData'] = undefined;
        if (product.isBundle && product.bundleItems && product.bundleItems.length > 0) {
          bundleSnapshot = product.bundleItems.map((bi) => ({
            productId: bi.childProductId,
            productName: bi.childProduct?.name || 'สินค้าในชุด',
            sku: bi.childProduct?.sku || '',
            quantityPerBundle: Number(bi.quantity),
            totalQuantity: Number(bi.quantity),
            unitPrice: Number(bi.childProduct?.basePrice || bi.childProduct?.priceLevel1 || 0),
          }));
        }

        const newItem: CartItem = {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          originalPrice: pick.price,
          customPrice: manual,
          quantity: 1,
          levelPrices,
          priceLevel: pick.level,
          unitId: selectedUnit.id,
          unitName: selectedUnit.unitName,
          conversionFactor: selectedUnit.factor,
          discountType: 'none',
          discountValue: 0,
          discountPerUnit: true,
          hasVat: product.hasVat,
          isBundle: product.isBundle,
          bundleData: bundleSnapshot,
        };
        rawUpdated = [...state.items, newItem];
      }
      const items = calculateSmartRollupAndPricing(rawUpdated, state.priceLevel);
      const touchUnitId = existing ? existing.unitId : selectedUnit.id;
      return { items, lastTouched: touchLine(state.items, items, product.id, touchUnitId, selectedUnit.factor || 1) };
    });
    return true;
  },

  removeItem: (productId: string, unitId?: string) => {
    set((state) => {
      const rawUpdated = state.items.filter((i) =>
        unitId
          ? !(i.productId === productId && i.unitId === unitId)
          : i.productId !== productId
      );
      const items = calculateSmartRollupAndPricing(rawUpdated, state.priceLevel);
      const lt = state.lastTouched;
      const removedTouched = !!lt && lt.productId === productId && (!unitId || lt.unitId === unitId);
      return { items, lastTouched: removedTouched ? null : followTouchedLine(lt, state.items, items) };
    });
  },

  updateQuantity: (productId: string, rawQuantity: number, unitId?: string) => {
    const quantity = roundQty(rawQuantity);
    if (!(quantity > 0)) {
      get().removeItem(productId, unitId);
      return;
    }
    set((state) => {
      const rawUpdated = state.items.map((i) => {
        const match = unitId
          ? i.productId === productId && i.unitId === unitId
          : i.productId === productId;
        if (match) {
          const updatedBundle = i.bundleData
            ? i.bundleData.map((b) => ({
                ...b,
                totalQuantity: mulQty(b.quantityPerBundle, quantity),
              }))
            : undefined;
          return { ...i, quantity, bundleData: updatedBundle };
        }
        return i;
      });
      const items = calculateSmartRollupAndPricing(rawUpdated, state.priceLevel);
      const target = state.items.find((i) => (unitId ? i.productId === productId && i.unitId === unitId : i.productId === productId));
      if (!target) return { items, lastTouched: followTouchedLine(state.lastTouched, state.items, items) };
      return { items, lastTouched: touchLine(state.items, items, productId, target.unitId, target.conversionFactor || 1) };
    });
  },

  setCustomPrice: (productId: string, price: number | null, unitId?: string) => {
    set((state) => ({
      items: state.items.map((i) => {
        const match = unitId
          ? i.productId === productId && i.unitId === unitId
          : i.productId === productId;
        return match ? { ...i, customPrice: price } : i;
      }),
    }));
  },

  setItemDiscount: (productId: string, type: LineDiscountType, value: number, unitId?: string) => {
    set((state) => ({
      items: state.items.map((i) => {
        const match = unitId
          ? i.productId === productId && i.unitId === unitId
          : i.productId === productId;
        if (!match) return i;
        let v = clampDiscountValue(type, value);
        // a per-unit baht discount is never above the unit price (the entry dialogs refuse it first)
        const max = maxLineDiscountValue({ unitPrice: i.customPrice ?? i.originalPrice, quantity: i.quantity, claimQuantity: i.claimQuantity || 0 }, type);
        if (type === 'baht' && max !== null) v = Math.min(v, max);
        return { ...i, discountType: type, discountValue: type === 'none' ? 0 : v, discountPerUnit: true };
      }),
    }));
  },

  setItemClaim: (productId: string, claimQty: number, reason?: string, unitId?: string, sourceOrderId?: string) => {
    set((state) => ({
      items: state.items.map((i) => {
        const match = unitId ? i.productId === productId && i.unitId === unitId : i.productId === productId;
        if (!match) return i;
        const validClaimQty = Math.max(0, Math.min(roundQty(claimQty), i.quantity));
        return {
          ...i,
          claimQuantity: validClaimQty,
          claimDefectReason: validClaimQty > 0 ? (reason || i.claimDefectReason || 'สินค้ามีปัญหา') : undefined,
          claimSourceOrderId: validClaimQty > 0 ? (sourceOrderId || i.claimSourceOrderId) : undefined,
        };
      }),
    }));
  },

  setItemNote: (productId: string, note: string, unitId?: string) => {
    set((state) => ({
      items: state.items.map((i) => {
        const match = unitId ? i.productId === productId && i.unitId === unitId : i.productId === productId;
        return match ? { ...i, itemNote: note } : i;
      }),
    }));
  },

  setItemVariantPicks: (productId: string, unitId: string, picks: VariantPick[]) => {
    const options = findStoreProduct(productId)?.variantOptions ?? picks.map((p) => p.name);
    set((state) => ({
      items: state.items.map((i) => {
        if (i.productId !== productId || i.unitId !== unitId) return i;
        const clean = normalizeVariantPicks(picks, options, i.quantity);
        return { ...i, variantPicks: clean.length ? clean : undefined };
      }),
    }));
  },

  setItemUnit: (productId: string, unit: ProductUnit) => {
    const product = findStoreProduct(productId);
    const levelPrices = product ? unitCandidates(product, unit) : undefined;
    set((state) => {
      const pick = levelPrices ? pickLevelPrice(levelPrices, state.priceLevel) : null;
      const rawUpdated = state.items.map((i) =>
        i.productId === productId
          ? {
              ...i,
              unitId: unit.id,
              unitName: unit.unitName,
              conversionFactor: unit.factor,
              originalPrice: pick ? pick.price : unit.price,
              levelPrices,
              priceLevel: pick?.level,
              customPrice: null,
              discountType: 'none' as const,
              discountValue: 0,
            }
          : i
      );
      const items = calculateSmartRollupAndPricing(rawUpdated, state.priceLevel);
      const touched = touchLine(state.items, items, productId, unit.id, unit.factor || 1);
      return { items, lastTouched: touched ? { ...touched, delta: 0 } : followTouchedLine(state.lastTouched, state.items, items) };
    });
  },

  setBillDiscount: (type: 'none' | 'baht' | 'percent', value: number) => {
    set({ billDiscountType: type, billDiscountValue: clampDiscountValue(type, value) });
  },

  setPointsDiscount: (discountBaht: number, pointsUsed: number) => {
    set({ pointsDiscountValue: discountBaht, pointsUsed });
  },

  clearPointsDiscount: () => {
    set({ pointsDiscountValue: 0, pointsUsed: 0 });
  },

  setAttachedClaim: (claim: ClaimRecord | null) => {
    set({ attachedClaim: claim });
  },

  clearAttachedClaim: () => {
    set({ attachedClaim: null });
  },

  addPendingClaim: (claim: PendingClaimItem) => {
    set((state) => ({
      pendingClaims: [...state.pendingClaims.filter((c) => c.id !== claim.id), claim],
    }));
  },

  removePendingClaim: (id: string) => {
    set((state) => ({
      pendingClaims: state.pendingClaims.filter((c) => c.id !== id),
    }));
  },

  clearPendingClaims: () => {
    set({ pendingClaims: [] });
  },

  setNote: (note: string) => {
    set({ note });
  },

  setVatEnabled: (enabled: boolean) => {
    set({ isVatEnabled: enabled });
  },

  setCustomer: (id: string | null, name: string | null, level?: number | null) => {
    // member: the member's level; clearing the member: back to retail (ราคา 1). Every line is re-priced.
    const priceLevel = id ? normalizeLevel(level ?? memberLevel(id)) : (1 as PriceLevel);
    set((state) => {
      const items = calculateSmartRollupAndPricing(state.items, priceLevel);
      const base = { items, priceLevel, levelChosen: true, lastTouched: followTouchedLine(state.lastTouched, state.items, items) };
      return id
        ? { ...base, customerId: id, customerName: name }
        : { ...base, customerId: null, customerName: null, pointsDiscountValue: 0, pointsUsed: 0 };
    });
  },

  setWalkInLevel: (level: number) => {
    const priceLevel = normalizeLevel(level);
    set((state) => {
      const items = calculateSmartRollupAndPricing(state.items, priceLevel);
      return {
        items, priceLevel, levelChosen: true, customerId: null, customerName: null, pointsDiscountValue: 0, pointsUsed: 0,
        lastTouched: followTouchedLine(state.lastTouched, state.items, items),
      };
    });
  },

  setMemberLevel: (level: number) => {
    const priceLevel = normalizeLevel(level);
    if (!get().customerId || get().priceLevel === priceLevel) return;
    set((state) => {
      const items = calculateSmartRollupAndPricing(state.items, priceLevel);
      return { items, priceLevel, lastTouched: followTouchedLine(state.lastTouched, state.items, items) };
    });
  },

  applyCatalogPrices: () => {
    const state = get();
    if (state.editingOrderId || !state.items.length) return [];
    const res = repriceCartFromCatalog(state.items, state.priceLevel, findStoreProduct);
    if (!res) return [];
    set({ items: res.items, lastTouched: followTouchedLine(state.lastTouched, state.items, res.items) });
    return res.changes;
  },

  syncCustomerName: (id: string, name: string) => {
    if (get().customerId === id && name && get().customerName !== name) set({ customerName: name });
  },

  clearCart: () => {
    set({ ...EMPTY_BILL });
  },

  holdBill: (label?: string) => {
    const state = get();
    if (state.items.length === 0) return;

    const bill: HeldBill = {
      id: Date.now().toString(),
      label: label || `บิลพัก #${state.heldBills.length + 1}`,
      items: [...state.items],
      customerId: state.customerId,
      customerName: state.customerName,
      billDiscountType: state.billDiscountType,
      billDiscountValue: state.billDiscountValue,
      pointsDiscountValue: state.pointsDiscountValue,
      pointsUsed: state.pointsUsed,
      pendingClaims: [...state.pendingClaims],
      note: state.note,
      onlineOrderId: state.onlineOrderId,
      priceLevel: state.priceLevel,
      levelChosen: state.levelChosen,
      heldAt: new Date().toISOString(),
    };

    // an online order / บิลสั่งของ: the edits go back to that order (it is listed under บิลพัก → ออเดอร์ออนไลน์),
    // not into a second, local held bill (owner 2026-12-29, docs/pos-hold-online-order.md). The cart clears at
    // once; a refused save (claimed by someone else, offline, …) keeps the bill here as before, so nothing is lost.
    if (state.onlineOrderId) {
      const orderId = state.onlineOrderId;
      set({ ...EMPTY_BILL });
      void import('../pos/online-order-hold')
        .then(async (m) => m.saveHeldOnlineOrder(orderId, bill.items, (await import('./product-store')).useProductStore.getState().products))
        .catch(() => false)
        .then((saved) => {
          if (!saved) set((s) => ({ heldBills: [...s.heldBills, bill] }));
        });
      return;
    }

    set((s) => ({ ...EMPTY_BILL, heldBills: [...s.heldBills, bill] }));
  },

  recallBill: (id: string) => {
    const state = get();
    const bill = state.heldBills.find((b) => b.id === id);
    if (!bill) return;

    // Auto-hold current bill if has items
    if (state.items.length > 0) {
      get().holdBill();
    }

    set((s) => ({
      items: [...bill.items],
      customerId: bill.customerId,
      customerName: bill.customerName,
      billDiscountType: bill.billDiscountType,
      billDiscountValue: bill.billDiscountValue,
      pointsDiscountValue: bill.pointsDiscountValue || 0,
      pointsUsed: bill.pointsUsed || 0,
      pendingClaims: bill.pendingClaims || [],
      note: bill.note || '',
      onlineOrderId: bill.onlineOrderId || null,
      // bills held before levels existed: the member's level (customer list), else retail
      priceLevel: bill.priceLevel ? normalizeLevel(bill.priceLevel) : memberLevel(bill.customerId),
      levelChosen: bill.levelChosen ?? !!bill.customerId,
      lastTouched: null,
      heldBills: s.heldBills.filter((b) => b.id !== id),
    }));
  },

  setDeliveryFeeLine: (product, price) => {
    const fee = Math.round((Number(price) || 0) * 100) / 100;
    set((state) => {
      const has = state.items.some((i) => i.productId === product.id);
      let items: CartItem[];
      if (fee <= 0) items = state.items.filter((i) => i.productId !== product.id);
      else if (has) items = state.items.map((i) => (i.productId === product.id ? { ...i, originalPrice: fee, customPrice: null, fixedPrice: true, quantity: 1, discountType: 'none', discountValue: 0 } : i));
      else {
        items = [...state.items, {
          productId: product.id, name: product.name, sku: product.sku, originalPrice: fee, customPrice: null, fixedPrice: true, quantity: 1,
          unitId: `u-${product.id}-base`, unitName: product.unit || 'ครั้ง', conversionFactor: 1, discountType: 'none', discountValue: 0,
          discountPerUnit: true, hasVat: true, pricingNote: 'ค่าส่ง',
        }];
      }
      const next = calculateSmartRollupAndPricing(items, state.priceLevel);
      return { items: next, lastTouched: fee > 0 ? touchLine(state.items, next, product.id, `u-${product.id}-base`, 1) : followTouchedLine(state.lastTouched, state.items, next) };
    });
  },

  removeHeldBill: (id: string) => {
    set((s) => ({
      heldBills: s.heldBills.filter((b) => b.id !== id),
    }));
  },

  substituteLine: (productId, unitId, product, unit) => {
    const selectedUnit = unit || product.units[0];
    if (!selectedUnit) return false;
    const levelPrices = unitCandidates(product, selectedUnit);
    const pick = pickLevelPrice(levelPrices, get().priceLevel);
    if (!pick) return false;
    const old = get().items.find((i) => i.productId === productId && i.unitId === unitId);
    if (!old) return false;
    set((state) => {
      const same = state.items.find((i) => i.productId === product.id && i.unitId === selectedUnit.id && i !== old);
      let raw: CartItem[];
      if (same) {
        // the replacement is already on the bill: its line takes the old line's quantity
        raw = state.items
          .filter((i) => i !== old)
          .map((i) => (i === same ? { ...i, quantity: addQty(i.quantity, old.quantity) } : i));
      } else {
        const line: CartItem = {
          productId: product.id, name: product.name, sku: product.sku, originalPrice: pick.price, customPrice: null,
          quantity: old.quantity, levelPrices, priceLevel: pick.level, unitId: selectedUnit.id, unitName: selectedUnit.unitName,
          conversionFactor: selectedUnit.factor, discountType: 'none', discountValue: 0, discountPerUnit: true, hasVat: product.hasVat,
        };
        raw = state.items.map((i) => (i === old ? line : i));
      }
      const items = calculateSmartRollupAndPricing(raw, state.priceLevel);
      return { items, lastTouched: touchLine(state.items, items, product.id, selectedUnit.id, selectedUnit.factor || 1) };
    });
    return true;
  },

  // --- Computed helpers ---

  getEffectivePrice: (item: CartItem) => {
    return item.customPrice ?? item.originalPrice;
  },

  // Prices, discounts, VAT and the total come from shared/src/pricing.ts, the same functions the
  // server's checkout uses, so the preview is exactly what the server stores and charges.
  getItemDiscountAmount: (item: CartItem) => cartLineDiscount(toPricingLine(item)),

  getItemLineTotal: (item: CartItem) => cartLineTotal(toPricingLine(item)),

  getSubtotal: () => totalsOf(get()).subtotal,

  getBillDiscountAmount: () => totalsOf(get()).billDiscountAmount,

  getPointsDiscountAmount: () => totalsOf(get()).pointsDiscountAmount,

  getClaimDiscountAmount: () => totalsOf(get()).claimDiscountAmount,

  getVatAmount: () => totalsOf(get()).vatAmount,

  getTotal: () => totalsOf(get()).totalAmount,

  getItemCount: () => {
    return addQty(...get().items.map((i) => i.quantity));
  },
}), {
  name: CART_STORAGE_KEY,
  version: CART_STORAGE_VERSION,
  // On the server (SSR / prerender) localStorage does not exist; createJSONStorage then yields no storage
  // and the store simply starts empty. Pages using the cart render only after AuthGuard has mounted.
  storage: createJSONStorage(() => localStorage),
  partialize: (s): PersistedCart => ({
    items: s.items,
    customerId: s.customerId,
    customerName: s.customerName,
    billDiscountType: s.billDiscountType,
    billDiscountValue: s.billDiscountValue,
    pointsDiscountValue: s.pointsDiscountValue,
    pointsUsed: s.pointsUsed,
    attachedClaim: s.attachedClaim,
    pendingClaims: s.pendingClaims,
    note: s.note,
    heldBills: s.heldBills,
    editingOrderId: s.editingOrderId,
    onlineOrderId: s.onlineOrderId,
    priceLevel: s.priceLevel,
    levelChosen: s.levelChosen,
  }),
  // Unknown/older versions: keep whatever still validates instead of throwing away parked bills
  migrate: (persisted) => sanitizePersistedCart(persisted) as unknown as CartStore,
  merge: (persisted, current) => ({ ...current, ...sanitizePersistedCart(persisted) }),
}));

// Follow the store's VAT setting whenever settings are (re)loaded from the server
if (typeof window !== 'undefined') {
  window.addEventListener('purim:store-settings', (e) => {
    const enabled = (e as CustomEvent<{ vatEnabled?: boolean }>).detail?.vatEnabled === true;
    if (useCartStore.getState().isVatEnabled !== enabled) useCartStore.setState({ isVatEnabled: enabled });
  });
  // Another tab/window on this device changed the cart or held bills: pick up its version
  window.addEventListener('storage', (e) => {
    if (e.key === CART_STORAGE_KEY) void useCartStore.persist.rehydrate();
  });
}
