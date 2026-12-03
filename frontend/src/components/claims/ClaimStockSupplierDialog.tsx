'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { Truck } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { errorMessage } from '@/components/common/LoadErrorState';
import { changeClaimStockSupplier } from '@/lib/claim-stock-service';

export interface ClaimStockSupplierTarget {
  productId: string;
  productName: string;
  sku: string;
  supplierId: string;
  supplierName: string;
}

/**
 * เปลี่ยนผู้จำหน่าย of one product row of the claim-stock page: every claim / adjustment of that product + supplier
 * not yet on a return note moves to the chosen supplier (PATCH /claims/claim-stock/supplier).
 * Focus starts in the searchable select; Enter (list closed) confirms, Esc closes.
 */
export function ClaimStockSupplierDialog({
  open,
  onOpenChange,
  target,
  suppliers,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ClaimStockSupplierTarget | null;
  suppliers: Array<{ id: string; name: string; isActive?: boolean }>;
  onSaved: () => void;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [saving, setSaving] = useState(false);
  const [openSeen, setOpenSeen] = useState(false);
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) setSupplierId('');
  }
  const options = useMemo(
    () => suppliers.filter((s) => s.isActive !== false && s.id !== target?.supplierId).map((s) => ({ value: s.id, label: s.name })),
    [suppliers, target?.supplierId],
  );
  const canSave = !!target && !!supplierId && !saving;

  const save = async () => {
    if (!canSave || !target) return;
    setSaving(true);
    try {
      const r = await changeClaimStockSupplier({ productId: target.productId, sku: target.sku, fromSupplierId: target.supplierId, supplierId });
      toast.success(`ย้าย ${r.moved} รายการไปที่ ${r.supplierName} แล้ว`);
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err, 'เปลี่ยนผู้จำหน่ายไม่สำเร็จ'));
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing || e.repeat) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'BUTTON' || el.tagName === 'A') return;
    e.preventDefault();
    void save();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[95vw] sm:w-[480px] max-w-[480px] flex flex-col gap-0 p-0 overflow-visible"
        initialFocus={() => document.getElementById('claim-supplier-select') ?? true}
        data-testid="claim-stock-supplier-dialog"
      >
        <DialogHeader className="border-b border-slate-200 px-6 py-4 pr-14 bg-indigo-50/70 rounded-t-2xl">
          <DialogTitle className="flex items-center gap-2 text-section font-semibold text-fg">
            <Truck className="w-5 h-5 text-indigo-600 shrink-0" />
            เปลี่ยนผู้จำหน่ายของของเสีย
          </DialogTitle>
        </DialogHeader>
        <div className="px-6 py-5 space-y-3" onKeyDown={onKeyDown}>
          {target && (
            <div className="text-sm space-y-1">
              <p className="font-medium text-fg">
                <span className="doc-no text-muted-foreground mr-2">{target.sku || '-'}</span>
                {target.productName}
              </p>
              <p className="text-sub text-muted-foreground">ผู้จำหน่ายปัจจุบัน: {target.supplierName}</p>
            </div>
          )}
          <div className="space-y-1.5">
            <label htmlFor="claim-supplier-select" className="text-xs font-bold text-slate-700 block">ผู้จำหน่ายใหม่ *</label>
            <SearchableSelect
              id="claim-supplier-select"
              value={supplierId}
              options={options}
              onChange={setSupplierId}
              placeholder="พิมพ์ชื่อผู้จำหน่ายเพื่อค้นหา"
              testId="claim-supplier-select"
            />
          </div>
          <p className="text-sub text-muted-foreground">
            ใบเคลมและรายการปรับสต๊อกของสินค้านี้ที่ยังไม่ได้ส่งคืน จะย้ายไปอยู่กับผู้จำหน่ายที่เลือก
          </p>
        </div>
        <div className="border-t border-slate-200 px-6 py-4 bg-slate-50 rounded-b-2xl flex flex-wrap items-center justify-between gap-2">
          <span className="text-sub text-muted-foreground">Enter = ยืนยัน · Esc = ปิด</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>ยกเลิก</Button>
            <Button onClick={() => void save()} disabled={!canSave} data-testid="claim-supplier-save">
              {saving ? 'กำลังบันทึก...' : 'ยืนยันเปลี่ยนผู้จำหน่าย'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
