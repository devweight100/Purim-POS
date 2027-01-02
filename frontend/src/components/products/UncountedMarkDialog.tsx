"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatQty } from "@/lib/qty";
import { errorMessage } from "./product-helpers";

interface Candidate { id: string; name: string; sku: string; unit: string; stock: number }

/**
 * ยังไม่ได้นับ (owner 2027-01-02, docs/stock-uncounted.md): the products that still hold the 999 typed while nothing was
 * counted (stock at least the minimum, default 999), every one ticked; the owner reviews the list, unticks a product
 * that really has that much, then marks the rest. Nothing moves on their stock card.
 */
export function UncountedMarkDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [min, setMin] = useState("999");
  const [items, setItems] = useState<Candidate[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minNum = Number(min);

  useEffect(() => {
    if (!(minNum >= 1)) return;
    let live = true;
    const t = setTimeout(() => {
      apiFetch<{ items: Candidate[] }>(`/products/uncounted-candidates?min=${encodeURIComponent(String(minNum))}`)
        .then((r) => {
          if (!live) return;
          setItems(r.items || []);
          setTicked(new Set((r.items || []).map((i) => i.id)));
          setError(null);
        })
        .catch((e) => live && setError(errorMessage(e) || "โหลดรายการไม่สำเร็จ"));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [minNum]);

  const chosen = useMemo(() => (items || []).filter((i) => ticked.has(i.id)), [items, ticked]);
  const toggle = (id: string) => setTicked((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const submit = async () => {
    if (!chosen.length) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ marked: number }>("/products/mark-uncounted", { method: "POST", body: JSON.stringify({ ids: chosen.map((i) => i.id) }) });
      toast.success(`เปลี่ยนเป็น "ยังไม่ได้นับ" แล้ว ${r.marked.toLocaleString()} รายการ`);
      onDone();
    } catch (e) {
      toast.error(`เปลี่ยนไม่สำเร็จ: ${errorMessage(e) || "เกิดข้อผิดพลาด"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent data-testid="uncounted-mark-dialog" className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden bg-white p-0 sm:max-w-2xl">
        <div className="border-b border-slate-200 px-5 py-4">
          <DialogTitle className="text-lg font-bold text-slate-900">เปลี่ยนสินค้าที่ตั้งสต็อกไว้ก่อน เป็น &quot;ยังไม่ได้นับ&quot;</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-slate-600">
            สินค้าที่ยังไม่ได้นับขายได้ตามปกติ ไม่นับในมูลค่าสต็อกและการเตือนจำนวนต่ำ เมื่อนับครั้งแรก (ตรวจนับ / ตั้งยอด) จำนวนที่ใส่จะเป็นยอดตั้งต้น
            ไม่บันทึกเป็นกำไรหรือขาดทุน เอาเครื่องหมายออกจากสินค้าที่มีจำนวนนั้นจริง
          </DialogDescription>
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
            สต็อกตั้งแต่
            <Input aria-label="สต็อกตั้งแต่" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, ""))} className="h-9 w-28 tabular-nums" data-testid="uncounted-min" />
            ชิ้น (หน่วยฐาน)
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {error ? (
            <p className="py-6 text-center text-danger">{error}</p>
          ) : items === null ? (
            <p className="py-6 text-center text-slate-500">กำลังโหลด...</p>
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-slate-500" data-testid="uncounted-none">ไม่มีสินค้าที่สต็อกตั้งแต่ {min || "-"}</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((i) => (
                <li key={i.id} data-testid="uncounted-candidate">
                  <label className="flex cursor-pointer items-center gap-3 py-2">
                    <input type="checkbox" className="h-4 w-4" checked={ticked.has(i.id)} onChange={() => toggle(i.id)} aria-label={i.name} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-slate-900">{i.name}</span>
                      <span className="block text-xs text-slate-500">{i.sku}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-700">{formatQty(i.stock)} {i.unit}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <span className="mr-auto text-sm text-slate-600">เลือก {chosen.length.toLocaleString()} จาก {(items?.length || 0).toLocaleString()} รายการ</span>
          <Button variant="outline" onClick={onClose} disabled={busy}>ยกเลิก</Button>
          <Button onClick={() => void submit()} disabled={busy || !chosen.length} data-testid="uncounted-mark-submit">
            {busy ? "กำลังเปลี่ยน..." : `เปลี่ยนเป็นยังไม่ได้นับ ${chosen.length.toLocaleString()} รายการ`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
