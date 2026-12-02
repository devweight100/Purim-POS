import { useState } from 'react';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { useCartStore, validateLineDiscount } from '@/lib/store/cart-store';
import { CartItem, type LineDiscountType } from '@/lib/types';
import { cartLineTotal, lineDiscountNote } from '@shared/pricing';
import { formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Percent, DollarSign, Tag, RefreshCcw } from 'lucide-react';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { padField } from '@/lib/keyboard/pad-field';

interface ItemEditPopupProps {
  item: CartItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ItemEditPopup({ item, open, onOpenChange }: ItemEditPopupProps) {
  const cart = useCartStore();
  
  const [customPrice, setCustomPrice] = useState<string>('');
  const [discountType, setDiscountType] = useState<LineDiscountType>('none');
  const [discountValue, setDiscountValue] = useState<string>('');
  const [itemNote, setItemNote] = useState<string>('');

  // Opening (or another row) shows the row's price / discount / note; closing clears the form
  const itemChanged = useHasChanged(item);
  const openChanged = useHasChanged(open);
  if (itemChanged || openChanged) {
    if (item && open) {
      setCustomPrice(item.customPrice !== null ? item.customPrice.toString() : item.originalPrice.toString());
      setDiscountType(item.discountType);
      setDiscountValue(item.discountValue > 0 ? item.discountValue.toString() : '');
      setItemNote(item.itemNote || '');
    } else {
      setCustomPrice('');
      setDiscountType('none');
      setDiscountValue('');
      setItemNote('');
    }
  }

  // Validation: price >= 0; percent discount within 0-100; baht discount PER UNIT not above the unit price
  const parsedPrice = parseFloat(customPrice);
  const effectivePrice = item ? (!isNaN(parsedPrice) ? parsedPrice : item.originalPrice) : 0;
  const parsedDiscount = parseFloat(discountValue);
  let validationError: string | null = null;
  if (customPrice.trim() !== '' && (isNaN(parsedPrice) || parsedPrice < 0)) {
    validationError = 'ราคาขายต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
  } else if (item && discountType !== 'none' && discountValue.trim() !== '') {
    validationError = validateLineDiscount(item, discountType, isNaN(parsedDiscount) ? -1 : parsedDiscount, effectivePrice);
  }
  // live result of what is typed: "ลด ฿5.00 × 3 = ฿15.00" and the line total
  const previewLine = item
    ? {
        unitPrice: effectivePrice,
        quantity: item.quantity,
        claimQuantity: item.claimQuantity || 0,
        discountType: !validationError && parsedDiscount > 0 ? discountType : 'none',
        discountValue: !validationError && parsedDiscount > 0 ? parsedDiscount : 0,
      }
    : null;
  const previewNote = previewLine ? lineDiscountNote(previewLine) : '';

  const handleConfirm = () => {
    if (!item) return;
    if (validationError) return;

    // Save Price
    const newPrice = parseFloat(customPrice);
    if (!isNaN(newPrice) && newPrice >= 0 && newPrice !== item.originalPrice) {
      cart.setCustomPrice(item.productId, newPrice, item.unitId);
    } else {
      cart.setCustomPrice(item.productId, null, item.unitId); // reset to original
    }

    // Save Discount
    const newDiscVal = parseFloat(discountValue);
    if (!isNaN(newDiscVal) && newDiscVal > 0 && discountType !== 'none') {
      cart.setItemDiscount(item.productId, discountType, newDiscVal, item.unitId);
    } else {
      cart.setItemDiscount(item.productId, 'none', 0, item.unitId);
    }

    // Save Item Note
    cart.setItemNote(item.productId, itemNote.trim(), item.unitId);

    onOpenChange(false);
  };

  const handleResetPrice = () => {
    if (item) setCustomPrice(item.originalPrice.toString());
  };

  const handleResetDiscount = () => {
    setDiscountType('none');
    setDiscountValue('');
  };

  // Enter = primary action (lib/keyboard/enter-submit.ts, docs/pos-keyboard-scan.md)
  const onEnter = useEnterSubmit(handleConfirm, { disabled: !!validationError });

  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onKeyDown={onEnter} className="sm:max-w-[400px] bg-white border-slate-200 text-slate-900">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold text-primary flex items-center">
            <Tag className="w-5 h-5 mr-2" />
            แก้ไขรายการ: {item.name}
          </DialogTitle>
        </DialogHeader>

        <div className="py-4 space-y-6">
          
          {/* Price Edit */}
          <div className="space-y-3">
            <div className="flex justify-between items-end">
              <label className="text-sm font-medium text-slate-500">ราคาขายต่อหน่วย ({item.unitName})</label>
              <Button variant="ghost" size="sm" className="h-6 text-xs text-slate-500 hover:text-primary px-2" onClick={handleResetPrice}>
                <RefreshCcw className="w-3 h-3 mr-1" /> คืนค่าเดิม
              </Button>
            </div>
            <div className="relative">
              <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <Input 
                type="number"
                value={customPrice}
                onChange={(e) => setCustomPrice(e.target.value)}
                aria-label="ราคาขายต่อหน่วย"
                {...(discountType === 'none' ? padField : {})}
                className="pl-9 bg-slate-50 border-slate-300 h-12 text-lg text-slate-900"
                placeholder={item.originalPrice.toString()}
              />
            </div>
            <p className="text-xs text-slate-500">
              ราคาปกติ: {formatCurrency(item.originalPrice)}
            </p>
          </div>

          <div className="h-px bg-slate-50 w-full" />

          {/* Discount Edit */}
          <div className="space-y-3">
            <div className="flex justify-between items-end">
              <label className="text-sm font-medium text-slate-500">ส่วนลด/หน่วย (บาท หรือ %)</label>
              <Button variant="ghost" size="sm" className="h-6 text-xs text-slate-500 hover:text-red-600 px-2" onClick={handleResetDiscount}>
                <RefreshCcw className="w-3 h-3 mr-1" /> ล้างส่วนลด
              </Button>
            </div>
            
            <div className="flex gap-2">
              <Button
                variant={discountType === 'none' ? 'default' : 'outline'}
                onClick={() => setDiscountType('none')}
                className={`flex-1 h-12 ${discountType === 'none' ? 'bg-primary text-white' : 'border-slate-300 text-slate-500'}`}
              >
                ไม่มี
              </Button>
              <Button
                variant={discountType === 'baht' ? 'default' : 'outline'}
                onClick={() => {
                  // a legacy whole-line discount is entered again per unit
                  if (discountType === 'baht_line') setDiscountValue('');
                  setDiscountType('baht');
                }}
                className={`flex-1 h-12 ${discountType === 'baht' ? 'bg-primary text-white' : 'border-slate-300 text-slate-500 hover:text-primary hover:border-primary/50'}`}
              >
                ฿ บาท/หน่วย
              </Button>
              <Button
                variant={discountType === 'percent' ? 'default' : 'outline'}
                onClick={() => {
                  if (discountType === 'baht_line') setDiscountValue('');
                  setDiscountType('percent');
                }}
                className={`flex-1 h-12 ${discountType === 'percent' ? 'bg-primary text-white' : 'border-slate-300 text-slate-500 hover:text-primary hover:border-primary/50'}`}
              >
                <Percent className="w-4 h-4 mr-1" /> เปอร์เซ็นต์
              </Button>
            </div>

            {discountType !== 'none' && (
              <Input 
                type="number"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                className="bg-slate-50 border-slate-300 h-12 text-lg text-slate-900"
                placeholder={discountType === 'percent' ? 'ระบุเปอร์เซ็นต์ (%)' : discountType === 'baht_line' ? 'ส่วนลดทั้งรายการ (บาท)' : `ลดต่อ 1 ${item.unitName} (บาท)`}
                autoFocus
                {...padField}
                aria-label={discountType === 'percent' ? 'ส่วนลดรายการ (%)' : discountType === 'baht_line' ? 'ส่วนลดทั้งรายการ (บาท)' : 'ส่วนลดต่อหน่วย (บาท)'}
                min={0}
                max={discountType === 'percent' ? 100 : discountType === 'baht' ? effectivePrice : undefined}
                aria-invalid={!!validationError}
              />
            )}
            {discountType === 'baht_line' && (
              <p className="text-xs text-amber-700" data-testid="item-discount-legacy">
                บิลที่พักไว้ก่อนเปลี่ยนระบบ: ส่วนลดนี้เป็นยอดลดทั้งรายการ (กด ฿ บาท/หน่วย เพื่อใส่ใหม่เป็นส่วนลดต่อหน่วย)
              </p>
            )}
            {validationError ? (
              <p role="alert" className="text-xs font-bold text-red-600">{validationError}</p>
            ) : previewLine && previewNote ? (
              <p className="text-sm font-bold text-rose-700" data-testid="item-discount-preview">
                {previewNote} <span className="font-semibold text-slate-600">· คงเหลือ {formatCurrency(cartLineTotal(previewLine))}</span>
              </p>
            ) : null}
          </div>

          <div className="h-px bg-slate-50 w-full" />

          {/* Item Note Edit */}
          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-500">โน้ตประจำรายการสินค้า (เช่น เผ็ดน้อย, แยกน้ำแข็ง, สเปคสินค้า)</label>
            <Input 
              type="text"
              value={itemNote}
              onChange={(e) => setItemNote(e.target.value)}
              className="bg-slate-50 border-slate-300 h-11 text-sm text-slate-900"
              placeholder="ระบุโน้ตประจำรายการ..."
            />
          </div>

        </div>

        <div className="flex gap-3 pt-2">
          <Button variant="outline" className="flex-1 h-12 border-slate-300 text-slate-700" onClick={() => onOpenChange(false)}>
            ยกเลิก
          </Button>
          <Button className="flex-1 h-12 bg-primary hover:bg-primary/90 text-white" onClick={handleConfirm} disabled={!!validationError}>
            บันทึก
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
