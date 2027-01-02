'use client';

import { VariantLineNote, VariantPickButton } from '../VariantLineParts';
import { startCartBillShare } from '@/lib/pos/bill-image-actions';
import { toast } from 'sonner';
import {
  ShoppingCart, Trash2, Minus, Plus, PauseCircle, CreditCard, Percent, Coins, Image as ImageIcon,
  ShieldAlert, ShieldCheck, Package, ClipboardList, ScanLine, Truck, MoreHorizontal,
} from 'lucide-react';
import { openCartPickingCheck } from '@/lib/pos/picking-check-store';
import { useDeliveryFeeDialog } from '@/lib/pos/delivery-fee';
import { printCartPickingSlip } from '@/lib/pos/picking';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatCurrency } from '@/lib/utils';
import { addQty, formatQty, mulQty, subQty } from '@/lib/qty';
import type { PosController } from '@/lib/pos/use-pos-controller';
import { useOnlineCounts } from '@/lib/online-orders';
import { useEffect, useRef, useState } from 'react';
import { useLastTouchedRow } from '@/lib/pos/use-last-touched-row';
import { cartLineKey } from '@/lib/store/cart-last-touched';
import { LastAddedLine } from '@/components/pos/LastAddedLine';
import { LineLevelNote, PosLevelControl } from '@/components/pos/PosLevelControl';
import { PosCountBadge } from '../PosCountBadge';
import { toPricingLine } from '@/lib/store/cart-store';
import { lineDiscountNote } from '@shared/pricing';

const toolBtn = 'h-10 gap-1.5 px-2.5 border-slate-300 bg-white text-slate-700 font-bold text-sm';

/** Right side of the classic touch screen: customer, cart rows, totals and the action buttons. */
export function ClassicCartPanel({ pos }: { pos: PosController }) {
  const { cart, dialogs: d, activeCustomer } = pos;
  const { selectedIndex, setSelectedIndex, cartBottomRef } = pos.selection;
  // new orders (รอรับงาน) + accepted ones to collect: both are in the held-bills sheet (docs/online-orders-accept-then-pay.md)
  const onlinePayable = useOnlineCounts((s) => (s.counts?.payable || 0) + (s.counts?.new || 0));
  const heldCount = cart.heldBills.length;
  const listRef = useRef<HTMLDivElement>(null);
  const lastTouched = useLastTouchedRow(listRef, cartBottomRef, cart.items);
  const lastKey = lastTouched ? cartLineKey(lastTouched) : null;
  const [toolsOpen, setToolsOpen] = useState(false);
  const [moreKey, setMoreKey] = useState<string | null>(null);
  // toasts move left of the cart on wide screens (globals.css `html.pos-touch-cart`, docs/pos-touch-clean.md)
  useEffect(() => {
    document.documentElement.classList.add('pos-touch-cart');
    return () => document.documentElement.classList.remove('pos-touch-cart');
  }, []);

  return (
    <div id="pos-cart" className="flex w-full shrink-0 flex-col bg-white lg:w-[420px] xl:w-[450px] 2xl:w-[500px]">
      {/* Cart header: customer + price level; the rarely used tools fold into one button (owner 2027-01-02, docs/pos-touch-clean.md) */}
      <div className="shrink-0 space-y-2 border-b border-slate-200 bg-slate-50 px-edge py-2">
        <div className="flex items-center gap-btn">
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-bold text-slate-800">{cart.customerName || 'ลูกค้าทั่วไป'}</div>
            {activeCustomer && (
              <div className="flex flex-wrap items-center gap-x-2 text-xs">
                <span className="text-amber-700 font-bold">🪙 {activeCustomer.points.toLocaleString()} แต้ม</span>
                {cart.getPointsDiscountAmount() > 0 && (
                  <span className="text-emerald-700 font-bold">ลดแต้ม -{formatCurrency(cart.getPointsDiscountAmount())}</span>
                )}
              </div>
            )}
          </div>
          {activeCustomer && (
            <Button
              size="sm"
              variant="outline"
              className="h-10 shrink-0 px-2.5 border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 font-bold text-sm"
              onClick={() => d.setShowRedeemModal(true)}
            >
              🎁 {cart.getPointsDiscountAmount() > 0 ? 'ปรับแต้ม' : 'ใช้แต้ม'}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-10 shrink-0 px-3 border-slate-300 bg-white text-slate-800 hover:bg-slate-100 font-bold text-sm"
            onClick={() => d.setShowCustomerSelect(true)}
          >
            {cart.customerName ? 'เปลี่ยน' : 'เลือกลูกค้า'}
          </Button>
          <Button
            variant="outline"
            size="icon"
            data-testid="pos-cart-more"
            aria-expanded={toolsOpen}
            aria-label="เครื่องมือบิล"
            title="เครื่องมือบิล: ใบจัดของ เช็คของ ค่าส่ง สิทธิ์เคลม รูปบิล ส่ง LINE"
            className={`h-10 w-10 shrink-0 ${toolsOpen ? 'border-primary bg-primary/10 text-primary' : 'border-slate-300 bg-white text-slate-700'}`}
            onClick={() => setToolsOpen((o) => !o)}
          >
            <MoreHorizontal className="w-5 h-5" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="ล้างตะกร้า" title="ล้างตะกร้า" className="h-10 w-10 shrink-0 text-slate-500 hover:bg-red-50 hover:text-red-600" onClick={cart.clearCart}>
            <Trash2 className="w-5 h-5" />
          </Button>
        </div>
        <PosLevelControl />
        {toolsOpen && (
          <div data-testid="pos-cart-tools" className="flex flex-wrap items-center gap-btn" onClickCapture={(e) => { if ((e.target as HTMLElement).closest('button')) setTimeout(() => setToolsOpen(false), 0); }}>
            <Button
              variant="outline"
              size="sm"
              className={toolBtn}
              disabled={cart.items.length === 0}
              onClick={() => void printCartPickingSlip()}
              title="พิมพ์ใบจัดของของตะกร้านี้ (ชื่อสินค้า หน่วย จำนวน ไม่มีราคา) (F8) · บิลส่งของ มีราคา ยังไม่ชำระ: Shift+F8"
            >
              <ClipboardList className="w-4 h-4" />
              ใบจัดของ
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-testid="pos-picking-check-btn"
              className={toolBtn}
              disabled={cart.items.length === 0}
              onClick={() => openCartPickingCheck()}
              title="เช็คของ: ยิงสินค้าเทียบกับรายการในบิล (F6)"
            >
              <ScanLine className="w-4 h-4" />
              เช็คของ
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-testid="pos-delivery-fee-btn"
              className={toolBtn}
              onClick={() => useDeliveryFeeDialog.getState().setOpen(true)}
              title="ใส่ค่าส่งในบิล — สมาชิกใช้ค่าส่งของสมาชิกเป็นค่าเริ่มต้น (F7)"
            >
              <Truck className="w-4 h-4" />
              ค่าส่ง
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={toolBtn}
              onClick={() => d.setShowCustomerStockModal(true)}
              title="เปิดดูคลังสินค้าลูกค้า & สิทธิ์เคลมคงเหลือ"
            >
              <Package className="w-4 h-4" />
              สิทธิ์เคลม
            </Button>
            {/* the bill as a picture for the customer (docs/pos-bill-image.md) */}
            <div data-testid="pos-bill-image-bar" className="flex flex-wrap items-center gap-btn">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pos-bill-image-copy"
                className={toolBtn}
                disabled={cart.items.length === 0}
                onClick={() => void startCartBillShare('copy')}
                title="คัดลอกรูปบิล (รายการสินค้า ราคา ยอดรวม) ไปวางในแชทลูกค้า"
              >
                <ImageIcon className="w-4 h-4" />
                รูปบิล
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="pos-bill-image-line"
                className="h-10 px-2.5 bg-[#06C755] hover:bg-[#05b14c] text-white font-bold text-sm"
                disabled={cart.items.length === 0 || !cart.customerId}
                onClick={() => void startCartBillShare('line')}
                title={cart.customerId ? `ส่งรูปบิลไปที่ LINE ของ ${cart.customerName || 'ลูกค้า'}` : 'ส่งรูปบิลทาง LINE: เลือกลูกค้าสมาชิกก่อน (Ctrl+M)'}
              >
                ส่ง LINE
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pos-bill-image-shop"
                className="h-10 px-2.5 border-[#06C755] bg-white text-emerald-800 hover:bg-emerald-50 font-bold text-sm"
                disabled={cart.items.length === 0}
                onClick={() => void startCartBillShare('shop')}
                title="ส่งรูปบิลเข้ากลุ่ม LINE ของร้าน แล้วส่งต่อให้ลูกค้า (ใช้ได้ทุกบิล ไม่ต้องเป็นสมาชิก)"
              >
                ไลน์ร้าน
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Cart Item List */}
      <div ref={listRef} className="flex-1 overflow-y-auto scroll-py-4 p-edge">
        {/* Pending Claims Discount Banner */}
        {cart.pendingClaims && cart.pendingClaims.length > 0 && (
          <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 mb-3 text-xs shadow-xs space-y-1.5 animate-in fade-in">
            <div className="flex items-center justify-between text-amber-900 font-bold">
              <span className="flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-600" />
                มีส่วนลดเคลมรอหักในบิลนี้ ({cart.pendingClaims.length} รายการ):
              </span>
              <span className="text-sm font-black text-amber-700">-{formatCurrency(cart.getClaimDiscountAmount())}</span>
            </div>
            <div className="text-[11px] text-amber-800">
              * สิทธิ์เคลมจะยังไม่ถูกตัดจนกว่าจะชำระเงินเสร็จสิ้น หากยกเลิกบิลสิทธิ์เคลมจะคงเดิม 100%
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {cart.pendingClaims.map((pc) => (
                <span key={pc.id} className="inline-flex items-center gap-1 bg-white px-2 py-0.5 rounded-md border border-amber-200 text-[10px] text-slate-700 font-medium">
                  <span>{pc.productName} ({formatQty(pc.quantity)} {pc.unitName})</span>
                  <button
                    type="button"
                    onClick={() => {
                      cart.removePendingClaim(pc.id);
                      toast.info(`ยกเลิกส่วนลดเคลม ${pc.productName} แล้ว`);
                    }}
                    className="text-slate-400 hover:text-red-600 font-bold ml-1 text-xs"
                    title="ยกเลิกส่วนลดรายการนี้"
                  >
                    &times;
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        {cart.items.length === 0 ? (
          <div className="flex h-full min-h-48 flex-col items-center justify-center text-slate-400 space-y-2">
            <ShoppingCart className="w-12 h-12 opacity-20" />
            <p className="font-semibold text-slate-500">ยังไม่มีสินค้า</p>
          </div>
        ) : (
          <div className="space-y-2">
            {cart.items.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const hasClaim = !!item.claimQuantity && item.claimQuantity > 0;
              const lineKey = cartLineKey(item);
              const isLast = lineKey === lastKey;
              const discountNote = lineDiscountNote(toPricingLine(item));
              const showMore = moreKey === lineKey;
              return (
                <div
                  key={lineKey}
                  id={`classic-cart-item-${idx}`}
                  data-line-key={lineKey}
                  data-last-added={isLast ? 'true' : undefined}
                  onClick={() => setSelectedIndex(idx)}
                  aria-selected={isSelected}
                  className={`flex flex-col gap-1.5 rounded-xl border px-2.5 py-2 transition-all motion-reduce:transition-none cursor-pointer ${
                    isSelected
                      ? `border-sky-500 bg-sky-50/60 ring-2 ring-sky-400${isLast ? ' pos-last-added' : ''}`
                      : isLast
                        ? 'pos-last-added border-emerald-400'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  {/* line 1: name; ⋯ shows ส่วนลด / เคลม / สี-ลาย / ลบ as icons (owner 2027-01-02) */}
                  <div className="flex min-h-9 items-center gap-btn">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[15px] font-bold leading-tight text-slate-900">
                      <span className="truncate">{item.name}</span>
                      {item.isBundle && (
                        <span className="text-xs text-purple-700 bg-purple-50 border border-purple-200 px-1 rounded font-bold shrink-0">ชุด</span>
                      )}
                    </div>
                    <VariantPickButton item={item} onBefore={() => setSelectedIndex(idx)} iconOnly />
                    {showMore && (
                      <>
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-9 w-9 shrink-0 border-amber-200 text-amber-700 hover:bg-amber-50"
                          aria-label="ส่วนลด"
                          title="ส่วนลดต่อหน่วย (F3)"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedIndex(idx);
                            d.setEditItem(item);
                          }}
                        >
                          <Percent className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          className={`h-9 w-9 shrink-0 ${hasClaim ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-indigo-200 text-indigo-600 hover:bg-indigo-50'}`}
                          aria-label={hasClaim ? `เคลมฟรี ${item.claimQuantity}` : 'เคลม'}
                          title="ระบุจำนวนสินค้าเคลมฟรีในรายการนี้"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedIndex(idx);
                            d.setClaimTargetItem(item);
                          }}
                        >
                          <ShieldCheck className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={`ลบ ${item.name}`}
                          className="h-9 w-9 shrink-0 border-red-200 text-red-600 hover:bg-red-50"
                          onClick={(e) => {
                            e.stopPropagation();
                            cart.removeItem(item.productId, item.unitId);
                          }}
                          title="ลบรายการนี้ (Del)"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      data-testid="pos-line-more"
                      aria-expanded={showMore}
                      aria-label={`ตัวเลือก ${item.name}`}
                      title="ส่วนลด · เคลม · ลบ"
                      className={`-mr-1 h-9 w-9 shrink-0 ${showMore ? 'bg-slate-200 text-slate-900' : 'text-slate-500 hover:bg-slate-100'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedIndex(idx);
                        setMoreKey(showMore ? null : lineKey);
                      }}
                    >
                      <MoreHorizontal className="w-5 h-5" />
                    </Button>
                  </div>

                  {/* notes (only when there is something to say) */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm empty:hidden">
                      {item.customPrice === null && !item.fixedPrice && <LineLevelNote lineLevel={item.priceLevel} />}
                      {item.customPrice !== null && <span className="text-sub text-amber-700" data-testid="pos-line-manual">ราคาที่แก้เอง</span>}
                      {discountNote && (
                        <span className="text-xs text-rose-700 bg-rose-50 border border-rose-200 px-1.5 rounded font-bold whitespace-nowrap" data-testid="pos-line-discount-note">
                          🏷️ {discountNote}
                        </span>
                      )}
                      {hasClaim && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 rounded">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          เคลมฟรี {formatQty(item.claimQuantity!)} {item.unitName} (คิดเงิน {formatQty(Math.max(0, subQty(item.quantity, item.claimQuantity!)))} {item.unitName})
                        </span>
                      )}
                      {item.priceNotice && (
                        <span data-testid="pos-line-price-notice" className="rounded border border-sky-200 bg-sky-50 px-2 text-sub font-medium text-sky-800">
                          {item.priceNotice}
                        </span>
                      )}
                      {item.bundleData && item.bundleData.length > 0 && (
                        <span className="text-xs text-purple-800 bg-purple-50/80 rounded px-2 border border-purple-100">
                          <span className="font-semibold">ในชุด: </span>
                          {item.bundleData.map((b, i) => (
                            <span key={i}>
                              {i > 0 && ', '}
                              {b.productName} x{formatQty(mulQty(b.quantityPerBundle, item.quantity))}
                            </span>
                          ))}
                        </span>
                      )}
                    </div>
                  <VariantLineNote item={item} />

                  {/* line 2: price (tap = แก้ราคา), quantity, line total */}
                  <div className="flex items-center gap-btn">
                    <button
                      type="button"
                      data-testid="pos-line-price"
                      aria-label={`แก้ราคา ${item.name}`}
                      title="แตะเพื่อแก้ราคา (F4)"
                      className="h-10 min-w-0 truncate rounded-md px-1 text-left text-sm font-semibold text-slate-700 underline decoration-dashed decoration-slate-300 underline-offset-4 hover:bg-slate-100"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedIndex(idx);
                        d.setPriceEditItem(item);
                      }}
                    >
                      {formatCurrency(cart.getEffectivePrice(item))}/{item.unitName}
                    </button>
                    <div className="relative ml-auto flex shrink-0 items-center gap-btn">
                      {isLast && lastTouched && lastTouched.delta !== 0 && (
                        <span key={lastTouched.seq} className="pos-qty-bump" data-testid="pos-qty-bump" aria-hidden="true">
                          {lastTouched.delta > 0 ? '+' : '−'}{formatQty(Math.abs(lastTouched.delta))}
                        </span>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-10 w-10 border border-slate-200 bg-slate-50 text-slate-700 hover:bg-white hover:text-slate-900"
                        aria-label={`ลดจำนวน ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIndex(idx);
                          cart.updateQuantity(item.productId, subQty(item.quantity, 1), item.unitId);
                        }}
                      >
                        <Minus className="w-5 h-5" />
                      </Button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIndex(idx);
                          d.setQtyEditItem(item);
                        }}
                        data-qty-cell
                        className="w-11 h-10 text-center text-base font-bold bg-white border border-slate-200 rounded-md hover:border-sky-400 hover:bg-sky-50 transition-all cursor-pointer flex items-center justify-center text-slate-900"
                        title="คลิกเพื่อแก้ไขจำนวนด้วย Numpad (F2)"
                      >
                        {formatQty(item.quantity)}
                      </button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-10 w-10 border border-slate-200 bg-slate-50 text-slate-700 hover:bg-white hover:text-slate-900"
                        aria-label={`เพิ่มจำนวน ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIndex(idx);
                          cart.updateQuantity(item.productId, addQty(item.quantity, 1), item.unitId);
                        }}
                      >
                        <Plus className="w-5 h-5" />
                      </Button>
                    </div>
                    <div className="min-w-[5.5rem] shrink-0 text-right text-base font-bold text-primary">{formatCurrency(cart.getItemLineTotal(item))}</div>
                  </div>
                </div>
              );
            })}
            <div ref={cartBottomRef} />
          </div>
        )}
      </div>

      {/* Cart Summary */}
      <div className="shrink-0 space-y-2 border-t border-slate-200 bg-white px-edge py-2.5">
        {/* Bill note */}
        <div className="relative flex items-center">
          <input
            type="text"
            aria-label="โน้ตท้ายบิล"
            placeholder="ระบุโน้ต / หมายเหตุท้ายบิล..."
            value={cart.note || ''}
            onChange={(e) => cart.setNote(e.target.value)}
            className="h-10 w-full bg-white border border-slate-200 rounded-lg px-3 pr-9 text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-sky-500"
          />
          {cart.note && (
            <button type="button" onClick={() => cart.setNote('')} className="absolute right-1 flex h-8 w-8 items-center justify-center text-slate-400 hover:text-red-500 text-base font-bold" title="ล้างโน้ต" aria-label="ล้างโน้ต">
              &times;
            </button>
          )}
        </div>

        <LastAddedLine />

        <div className="grid grid-cols-2 gap-3">
        <div className="flex items-center justify-between gap-2 text-sm text-slate-600 font-medium">
          <span>ยอดรวม ({cart.getItemCount()} ชิ้น)</span>
          <span className="font-bold text-slate-900">{formatCurrency(cart.getSubtotal())}</span>
        </div>

        <div className="flex justify-between items-center gap-2 border-l border-slate-200 pl-3 text-sm">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-1 border-b border-dashed border-slate-300 pb-0.5 text-slate-600 hover:text-primary font-medium"
            title="คลิกเพื่อเพิ่มส่วนลดท้ายบิล"
            onClick={() => d.setShowBillDiscount(true)}
          >
            <span>ส่วนลดท้ายบิล</span>
            {cart.billDiscountType !== 'none' && (
              <Badge variant="outline" className="h-5 px-1 bg-red-50 text-red-600 border-red-200">
                {cart.billDiscountValue}{cart.billDiscountType === 'percent' ? '%' : '฿'}
              </Badge>
            )}
          </button>
          <span className="text-red-600 font-bold">
            {cart.getBillDiscountAmount() > 0 ? `-${formatCurrency(cart.getBillDiscountAmount())}` : '฿0.00'}
          </span>
        </div>
        </div>

        {/* Separate Points Discount Row */}
        {cart.getPointsDiscountAmount() > 0 && (
          <div className="flex justify-between items-center text-sm">
            <button
              type="button"
              className="flex cursor-pointer items-center gap-1 text-amber-800 font-bold hover:text-amber-900"
              onClick={() => d.setShowRedeemModal(true)}
              title="คลิกเพื่อแก้ไขการใช้แต้ม"
            >
              <span>🎁 ส่วนลดจากแต้ม ({cart.pointsUsed.toLocaleString()} แต้ม)</span>
            </button>
            <span className="text-amber-700 font-black">-{formatCurrency(cart.getPointsDiscountAmount())}</span>
          </div>
        )}

        {/* Separate Claim Discount Row */}
        {cart.getClaimDiscountAmount() > 0 && (
          <div className="flex justify-between items-center text-sm bg-emerald-50 border border-emerald-200 p-2 rounded-xl text-emerald-950">
            <div className="flex items-center gap-1.5 truncate">
              <ShieldAlert className="w-4 h-4 text-emerald-700 shrink-0" />
              <div className="truncate">
                <span className="font-bold text-xs block truncate">
                  {cart.attachedClaim
                    ? `ส่วนลดเคลม: ${cart.attachedClaim.productName}`
                    : `ส่วนลดสินค้าเคลม (${cart.pendingClaims.length} รายการ)`}
                </span>
                <span className="text-[10px] text-emerald-700 block font-mono">หักส่วนลดในบิลนี้ทันที (ตัดสิทธิ์เมื่อชำระเงิน)</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="font-black font-mono text-emerald-700">-{formatCurrency(cart.getClaimDiscountAmount())}</span>
              <button
                type="button"
                onClick={() => {
                  cart.clearAttachedClaim();
                  cart.clearPendingClaims();
                  toast.info('ยกเลิกการใช้ส่วนลดเคลมในบิลนี้แล้ว');
                }}
                className="w-5 h-5 rounded-full hover:bg-emerald-200/80 flex items-center justify-center text-slate-500 hover:text-slate-900 font-black text-xs"
                title="ยกเลิกส่วนลดเคลมทั้งหมด"
              >
                &times;
              </button>
            </div>
          </div>
        )}

        {/* VAT (only when the store charges VAT: Settings > ข้อมูลร้าน) */}
        {cart.isVatEnabled && (
          <div className="flex justify-between items-center text-xs text-slate-500">
            <span>ภาษีมูลค่าเพิ่ม (รวมในราคา)</span>
            <span className="font-semibold text-slate-700">{formatCurrency(cart.getVatAmount())}</span>
          </div>
        )}

        <div className="flex items-end justify-between border-t border-slate-200 pt-2">
          <span className="text-lg font-bold text-slate-800">ยอดสุทธิ</span>
          <span className="text-2xl font-bold text-primary sm:text-3xl">{formatCurrency(cart.getTotal())}</span>
        </div>
      </div>

      {/* Actions */}
      <div data-testid="pos-action-bar" className="grid shrink-0 grid-cols-[1fr_1fr_1.6fr] gap-2 border-t border-slate-200 bg-white px-edge py-2.5">
        <Button
          type="button"
          variant="outline"
          className="h-14 px-1 border-slate-300 bg-white hover:bg-amber-50 text-slate-800 font-bold text-sm flex flex-col items-center justify-center gap-0.5 transition-colors"
          onClick={() => d.setShowCashDrawerModal(true)}
          title="เปิดลิ้นชัก หรือนำเงินเข้า-ออก (F9)"
        >
          <Coins className="w-5 h-5 text-amber-600" />
          <span>เปิดลิ้นชัก</span>
        </Button>
        <Button
          variant="outline"
          data-testid="pos-held-btn"
          className="relative h-14 px-1 border-slate-300 bg-white text-slate-800 hover:bg-slate-100 font-bold text-sm flex flex-col items-center justify-center gap-0.5"
          onClick={() => (cart.items.length ? cart.holdBill() : d.setShowHeldBills(true))}
          title={cart.items.length ? 'พักบิลนี้ไว้ก่อน (F10)' : `เปิดบิลที่พักไว้${heldCount ? ` (${heldCount} บิล)` : ''} และออเดอร์ออนไลน์ที่รอชำระ (F10)`}
        >
          <PosCountBadge count={heldCount} testId="pos-held-badge" />
          <PauseCircle className="w-5 h-5 text-slate-600" />
          <span>{cart.items.length ? 'พักบิล' : `บิลพัก${onlinePayable ? ` · ออนไลน์ ${onlinePayable}` : ''}`}</span>
        </Button>
        <Button
          className="h-14 bg-primary text-white font-bold text-lg hover:bg-primary/90 flex items-center justify-center gap-2"
          disabled={cart.items.length === 0}
          onClick={d.openPayment}
        >
          <CreditCard className="w-5 h-5" />
          <span>ชำระเงิน</span>
        </Button>
      </div>
    </div>
  );
}
