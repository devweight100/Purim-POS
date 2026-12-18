"use client";

import { SearchableSelect } from '@/components/common/SearchableSelect';
import { useMemo } from "react";
import { Building2, Info, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCurrency } from "@/lib/utils";
import { NAME_LIMITS } from "@shared/product-names";
import { BARCODE_LIST_SEPARATOR, computeAverageSupplierCost, splitBarcodeList } from "@shared/product-supplier-import";
import type { ProductForm, ProductSupplierEntry, SetForm, SupplierOption, UpdateForm } from "../types";
import { FormSection } from "./FormSection";

/**
 * Unified "ผู้จำหน่าย บาร์โค้ด และต้นทุน" section (docs/product-supplier-excel.md):
 * - Replaces the old separate "บาร์โค้ดทั้งหมด" section so supplier, barcode(s), cost, and invoice name/code are entered once.
 * - Existing unassigned barcodes (e.g. a product with 3 barcodes and no suppliers yet) appear here as separate rows
 *   with blank supplier & cost, ready to be linked.
 * - One barcode per row (owner rule): a supplier with 2 barcodes is 2 rows. Typing / pasting "111, 222" splits into
 *   rows of the same supplier; cost and invoice name/code are kept the same on every row of one supplier.
 */

const SHARED_KEYS = ["lastCost", "supplierProductName", "supplierSku"] as const;
const focusBarcode = (i: number) => setTimeout(() => document.getElementById(`supplier-barcode-${i}`)?.focus(), 0);
export function SupplierCostSection({ form, setForm, updateForm, suppliers, onCreateSupplier }: {
  form: ProductForm;
  setForm: SetForm;
  updateForm: UpdateForm;
  suppliers: SupplierOption[];
  /** opens the "new supplier" dialog; omitted when the user may not create suppliers */
  onCreateSupplier?: () => void;
}) {
  const addSupplierEntry = () =>
    setForm((prev) => ({
      ...prev,
      supplierEntries: [
        ...prev.supplierEntries,
        { supplierId: "", barcode: "", lastCost: "", supplierProductName: "", supplierSku: "" },
      ],
    }));

  /** one more barcode row for the same supplier, right below row i */
  const addBarcodeRow = (i: number) => {
    setForm((prev) => {
      const base = prev.supplierEntries[i];
      if (!base) return prev;
      const supplierEntries = [...prev.supplierEntries];
      supplierEntries.splice(i + 1, 0, { ...base, barcode: "" });
      return { ...prev, supplierEntries };
    });
    focusBarcode(i + 1);
  };

  const updateSupplierEntry = (i: number, key: keyof ProductSupplierEntry, val: string) => {
    // "111, 222" (typed comma or pasted list): this row keeps 111, each other code gets its own row of the same supplier
    if (key === "barcode" && BARCODE_LIST_SEPARATOR.test(val)) {
      const codes = splitBarcodeList(val);
      const trailing = /[,;\n]\s*$/.test(val);
      setForm((prev) => {
        const base = prev.supplierEntries[i];
        if (!base) return prev;
        const taken = new Set(splitBarcodeList(prev.supplierEntries.filter((_, j) => j !== i).map((s) => s.barcode)));
        const [first = "", ...rest] = codes;
        const extra = rest.filter((c) => !taken.has(c)).map((barcode) => ({ ...base, barcode }));
        if (trailing) extra.push({ ...base, barcode: "" });
        const supplierEntries = [...prev.supplierEntries];
        supplierEntries.splice(i, 1, { ...base, barcode: first }, ...extra);
        let mainBarcode = prev.mainBarcode;
        if (i === 0 && (!mainBarcode.trim() || mainBarcode.trim() === base.barcode.trim())) mainBarcode = first;
        return { ...prev, mainBarcode, supplierEntries };
      });
      if (trailing) {
        const taken = new Set(splitBarcodeList(form.supplierEntries.filter((_, j) => j !== i).map((s) => s.barcode)));
        focusBarcode(i + 1 + codes.slice(1).filter((c) => !taken.has(c)).length);
      }
      return;
    }
    setForm((prev) => {
      const oldEntry = prev.supplierEntries[i];
      const sid = oldEntry?.supplierId;
      const supplierEntries = prev.supplierEntries.map((s, j) => {
        if (j === i) {
          if (key !== "supplierId" || !val) return { ...s, [key]: val };
          // picked a supplier that already has rows: take its cost / names where this row is blank
          const sibling = prev.supplierEntries.find((o, k) => k !== i && o.supplierId === val);
          const next = { ...s, supplierId: val };
          if (sibling) for (const k of SHARED_KEYS) if (!next[k].trim()) next[k] = sibling[k];
          return next;
        }
        // cost / invoice name / code are one value per supplier: keep every row of it in step
        if (sid && s.supplierId === sid && (SHARED_KEYS as readonly string[]).includes(key)) return { ...s, [key]: val };
        return s;
      });
      let mainBarcode = prev.mainBarcode;
      if (key === "barcode" && i === 0 && oldEntry) {
        const oldFirst = splitBarcodeList(oldEntry.barcode)[0] || "";
        if (!mainBarcode.trim() || mainBarcode.trim() === oldEntry.barcode.trim() || mainBarcode.trim() === oldFirst) {
          mainBarcode = splitBarcodeList(val)[0] || "";
        }
      }
      return { ...prev, mainBarcode, supplierEntries };
    });
  };

  const removeSupplierEntry = (i: number) =>
    setForm((prev) => {
      const removed = prev.supplierEntries[i];
      const supplierEntries = prev.supplierEntries.filter((_, j) => j !== i);
      let mainBarcode = prev.mainBarcode;
      if (removed) {
        const removedCodes = splitBarcodeList(removed.barcode);
        if (removedCodes.includes(mainBarcode.trim())) {
          mainBarcode = splitBarcodeList(supplierEntries.map((s) => s.barcode))[0] || "";
        }
      }
      return { ...prev, mainBarcode, supplierEntries };
    });

  const avgCostFromSuppliers = useMemo(() => {
    // one cost per supplier, however many barcode rows it has
    const seen = new Set<string>();
    const costs = form.supplierEntries
      .filter((s) => !s.supplierId || (!seen.has(s.supplierId) && seen.add(s.supplierId)))
      .map((s) => s.lastCost);
    const avg = computeAverageSupplierCost(costs);
    return avg !== null ? avg.toFixed(2) : null;
  }, [form.supplierEntries]);

  const linkedCount = new Set(form.supplierEntries.map((e) => e.supplierId).filter(Boolean)).size;
  const waitingBarcodeCount = form.supplierEntries.filter((e) => !e.supplierId && Boolean(e.barcode.trim())).length;
  const sectionNote = useMemo(() => {
    const parts: string[] = [];
    if (linkedCount > 0) parts.push(`${linkedCount} ผู้จำหน่าย`);
    if (waitingBarcodeCount > 0) parts.push(`${waitingBarcodeCount} บาร์โค้ดรอระบุผู้จำหน่าย`);
    return parts.length > 0 ? parts.join(" · ") : "บาร์โค้ด / ต้นทุน / ชื่อ-รหัสตามบิลผู้ขาย";
  }, [linkedCount, waitingBarcodeCount]);

  return (
    <FormSection
      id="suppliers"
      icon={<Building2 />}
      title="ผู้จำหน่าย บาร์โค้ด และต้นทุน"
      note={sectionNote}
      actions={
        <>
          {onCreateSupplier && (
            <Button type="button" variant="ghost" size="sm" className="text-primary hover:bg-primary/5" onClick={onCreateSupplier}>
              + เพิ่มผู้จำหน่าย
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={addSupplierEntry}>
            <Plus className="w-3 h-3 mr-1" /> เพิ่มแถวผู้จำหน่าย
          </Button>
        </>
      }
    >
      {/* Cost strategy note */}
      <div className="mb-4 flex gap-2 rounded-lg bg-amber-50 border border-amber-100 px-4 py-3 text-xs text-amber-800">
        <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
        <div>
          <p className="font-semibold mb-1">ผู้จำหน่าย บาร์โค้ด และต้นทุนในจุดเดียว (FIFO Pool)</p>
          <p>
            สแกนบาร์โค้ดของผู้จำหน่ายรายไหนก็ขายและตัดสต็อกรวมกันในสินค้าเดียวกันได้ทันที · หนึ่งแถวต่อหนึ่งบาร์โค้ด · ผู้จำหน่ายรายเดียวมีหลายบาร์โค้ดให้กด &quot;+ อีกบาร์โค้ด&quot; (หรือพิมพ์/วางคั่นด้วย , ระบบแยกเป็นแถวให้)
          </p>
        </div>
      </div>

      {form.supplierEntries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-5 text-center text-sm text-slate-400">
          <Building2 className="w-7 h-7 mx-auto text-slate-200 mb-1" />
          <p>
            ยังไม่มีผู้จำหน่าย — คลิก &quot;เพิ่มแถวผู้จำหน่าย&quot; เพื่อระบุผู้จำหน่าย บาร์โค้ด และต้นทุน
            {suppliers.length === 0 ? " (ยังไม่มีผู้จำหน่ายในระบบ: กด \"+ เพิ่มผู้จำหน่าย\")" : ""}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {form.supplierEntries.map((entry, i) => {
            const supplierName = suppliers.find((s) => s.id === entry.supplierId)?.name;
            const who = supplierName ? `ผู้จำหน่าย ${i + 1} (${supplierName})` : `ผู้จำหน่าย ${i + 1}`;
            const isUnassignedBarcode = !entry.supplierId && Boolean(entry.barcode.trim());
            return (
              <div
                key={i}
                data-testid="supplier-entry"
                className={`space-y-2 rounded-lg border p-3 ${
                  isUnassignedBarcode ? "border-amber-200 bg-amber-50/30" : "border-slate-200 bg-slate-50/40"
                }`}
              >
                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_124px_auto] gap-2 items-end">
                  <div className="space-y-1 min-w-0">
                    <label className="text-xs font-medium text-slate-600">
                      ผู้จำหน่าย
                      {isUnassignedBarcode && (
                        <span className="ml-1.5 font-normal text-amber-700">(รอระบุผู้จำหน่าย)</span>
                      )}
                    </label>
                    <SearchableSelect
                      ariaLabel={`ผู้จำหน่าย ${i + 1}`}
                      testId={`supplier-entry-${i + 1}`}
                      value={entry.supplierId}
                      onChange={(v) => updateSupplierEntry(i, "supplierId", v)}
                      emptyLabel="เลือกผู้จำหน่าย"
                      noMatchText="ไม่พบผู้จำหน่ายนี้"
                      options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
                    />
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <label htmlFor={`supplier-barcode-${i}`} className="text-xs font-medium text-slate-600">บาร์โค้ด (ผู้จำหน่ายนี้)</label>
                      {entry.supplierId && (
                        <button
                          type="button"
                          data-testid="supplier-add-barcode"
                          aria-label={`เพิ่มบาร์โค้ดอีกตัวของ${who}`}
                          onClick={() => addBarcodeRow(i)}
                          className="text-xs font-medium leading-none text-primary hover:underline"
                        >
                          + อีกบาร์โค้ด
                        </button>
                      )}
                    </div>
                    <Input
                      id={`supplier-barcode-${i}`}
                      aria-label={`บาร์โค้ด ผู้จำหน่าย ${i + 1}`}
                      placeholder="สแกนหรือพิมพ์ 1 บาร์โค้ด"
                      value={entry.barcode}
                      onChange={(e) => updateSupplierEntry(i, "barcode", e.target.value)}
                      data-own-enter
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                        e.preventDefault();
                        document.getElementById(`supplier-cost-${i}`)?.focus();
                      }}
                      autoComplete="off"
                      className="border-slate-300 bg-white tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`supplier-cost-${i}`} className="text-xs font-medium text-slate-600">ต้นทุน/ชิ้น</label>
                    <Input
                      id={`supplier-cost-${i}`}
                      aria-label={`ต้นทุน/ชิ้น ผู้จำหน่าย ${i + 1}`}
                      type="number"
                      min="0"
                      step="0.01"
                      value={entry.lastCost}
                      onChange={(e) => updateSupplierEntry(i, "lastCost", e.target.value)}
                      className="border-slate-300 bg-white text-right tabular-nums"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`ลบ${who}`}
                    className="h-10 w-10 shrink-0 text-red-400 hover:text-red-600 hover:bg-red-50"
                    onClick={() => removeSupplierEntry(i)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_180px_40px] gap-2 items-end">
                  <div className="space-y-1 min-w-0">
                    <label className="text-xs font-medium text-slate-500">
                      ชื่อสินค้าของผู้ขาย <span className="font-normal text-slate-400">(ตามบิลผู้ขาย ไม่บังคับ)</span>
                    </label>
                    <Input
                      aria-label={`ชื่อสินค้าของผู้ขาย ${i + 1}`}
                      maxLength={NAME_LIMITS.supplierProductName}
                      value={entry.supplierProductName}
                      onChange={(e) => updateSupplierEntry(i, "supplierProductName", e.target.value)}
                      className="border-slate-300 bg-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-500">รหัสสินค้าของผู้ขาย</label>
                    <Input
                      aria-label={`รหัสสินค้าของผู้ขาย ${i + 1}`}
                      maxLength={NAME_LIMITS.supplierSku}
                      value={entry.supplierSku}
                      onChange={(e) => updateSupplierEntry(i, "supplierSku", e.target.value)}
                      className="border-slate-300 bg-white tabular-nums"
                    />
                  </div>
                </div>
              </div>
            );
          })}

          {/* Auto-calculated average cost */}
          {avgCostFromSuppliers && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-emerald-50 border border-emerald-100 px-4 py-2.5 text-sm">
              <span className="text-emerald-700">ต้นทุนเฉลี่ยจากทุก supplier:</span>
              <span className="font-bold text-emerald-800">{formatCurrency(parseFloat(avgCostFromSuppliers))}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto text-emerald-600 hover:text-emerald-800 hover:bg-emerald-100"
                onClick={() => updateForm("basePrice", avgCostFromSuppliers)}
              >
                ใช้เป็นต้นทุน →
              </Button>
            </div>
          )}
        </div>
      )}

      <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-400">
        ต้นทุนของสินค้าอยู่ด้านบนของฟอร์ม (ช่อง &quot;ต้นทุน&quot;) · ต้นทุนจริงคำนวณจาก FIFO เมื่อมีการขาย
      </p>
    </FormSection>
  );
}
