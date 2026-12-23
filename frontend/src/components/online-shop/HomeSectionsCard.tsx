'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Save, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_HOME_SECTIONS,
  HOME_NEWEST_LABEL,
  HOME_NEWEST_PLACES,
  HOME_SECTION_LIMITS,
  normalizeHomeSections,
  type HomeNewestPlace,
  type ShopHomeSections,
} from '@shared/shop-home';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/ui/status-chip';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { apiFetch } from '@/lib/api';

/**
 * "สินค้าที่แสดงในหน้าแรก" on หน้าแรกร้านออนไลน์ (owner 2026-12-23, docs/online-shop-photos-home-visibility.md): which
 * categories get a sideways row on the LINE shop's home page (automatic = the first 3 with products, or the owner's
 * own list in order) and where สินค้าใหม่ล่าสุด goes. Saved with its own "บันทึก" or Ctrl+S while the focus is inside.
 */
export function HomeSectionsCard({
  initial,
  cats,
  onSaved,
}: {
  initial: ShopHomeSections | undefined;
  cats: { id: string; name: string }[];
  onSaved?: (s: ShopHomeSections) => void;
}) {
  const [saved, setSaved] = useState<ShopHomeSections>(() => normalizeHomeSections(initial ?? DEFAULT_HOME_SECTIONS));
  const [draft, setDraft] = useState<ShopHomeSections>(saved);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');

  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const chosen = draft.categories === 'auto' ? [] : draft.categories;
  const nameOf = (id: string) => cats.find((c) => c.id === id)?.name ?? '(หมวดหมู่ถูกปิดหรือลบแล้ว)';
  const full = chosen.length >= HOME_SECTION_LIMITS.maxCategoryRows;

  const save = useCallback(async () => {
    if (!dirty || busy) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ homeSections?: ShopHomeSections }>('/online-shop/home/sections', { method: 'PUT', body: JSON.stringify({ sections: draft }) });
      const next = normalizeHomeSections(r.homeSections ?? draft);
      setSaved(next);
      setDraft(next);
      onSaved?.(next);
      toast.success('บันทึกสินค้าที่แสดงในหน้าแรกแล้ว');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }, [dirty, busy, draft, onSaved]);

  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  const setCategories = (categories: ShopHomeSections['categories']) => setDraft((d) => ({ ...d, categories }));
  const add = (id: string) => {
    setPick('');
    if (!id || chosen.includes(id) || full) return;
    setCategories([...chosen, id]);
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= chosen.length) return;
    const next = [...chosen];
    [next[i], next[j]] = [next[j], next[i]];
    setCategories(next);
  };

  return (
    <section
      className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4"
      aria-labelledby="home-sections-title"
      data-testid="home-sections"
      onKeyDown={(e) => {
        // Ctrl+S inside this card saves this card (the page's Ctrl+S saves the popular words)
        if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-sections-title" className="section-title">สินค้าที่แสดงในหน้าแรก</h2>
        <div className="flex items-center gap-2">
          {dirty ? <StatusChip tone="warning">ยังไม่ได้บันทึก</StatusChip> : <StatusChip tone="success">บันทึกแล้ว</StatusChip>}
          <Button onClick={() => void save()} disabled={!dirty || busy} title="บันทึก (Ctrl+S)" data-testid="home-sections-save">
            <Save className="mr-1.5 h-4 w-4" /> บันทึก
          </Button>
        </div>
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-semibold text-slate-700">แถวหมวดหมู่ (เลื่อนข้าง 8 ชิ้นล่าสุด + ดูทั้งหมด)</legend>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm">
            <input type="radio" name="home-cat-mode" checked={draft.categories === 'auto'} onChange={() => setCategories('auto')} className="h-4 w-4 accent-sky-600" data-testid="home-cats-auto" />
            อัตโนมัติ (3 หมวดแรกที่มีสินค้า)
          </label>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm">
            <input type="radio" name="home-cat-mode" checked={draft.categories !== 'auto'} onChange={() => draft.categories === 'auto' && setCategories([])} className="h-4 w-4 accent-sky-600" data-testid="home-cats-custom" />
            เลือกเอง (สูงสุด {HOME_SECTION_LIMITS.maxCategoryRows} หมวด เรียงตามลำดับนี้)
          </label>
          {draft.categories !== 'auto' && (
            <div className="space-y-2 pl-1">
              <SearchableSelect
                ariaLabel="เพิ่มหมวดหมู่ในหน้าแรก"
                value={pick}
                onChange={add}
                placeholder={full ? `ครบ ${HOME_SECTION_LIMITS.maxCategoryRows} หมวดแล้ว` : '— เพิ่มหมวดหมู่ —'}
                disabled={full}
                testId="home-cats-add"
                options={cats.filter((c) => !chosen.includes(c.id)).map((c) => ({ value: c.id, label: c.name }))}
              />
              {chosen.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-300 p-3 text-center text-[13px] text-slate-500">ยังไม่ได้เลือก = ไม่แสดงแถวหมวดหมู่</p>
              ) : (
                <ol className="space-y-2" data-testid="home-cats-list">
                  {chosen.map((id, i) => (
                    <li key={id} className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 py-1 pl-3 pr-1">
                      <span className="w-5 shrink-0 text-sm text-slate-400">{i + 1}.</span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{nameOf(id)}</span>
                      <Button variant="ghost" size="icon" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`เลื่อน ${nameOf(id)} ขึ้น`}>
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => move(i, 1)} disabled={i === chosen.length - 1} aria-label={`เลื่อน ${nameOf(id)} ลง`}>
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => setCategories(chosen.filter((x) => x !== id))} aria-label={`เอา ${nameOf(id)} ออก`} className="text-red-700">
                        <X className="h-4 w-4" />
                      </Button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </fieldset>

        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-semibold text-slate-700">สินค้าใหม่ล่าสุด</legend>
          {HOME_NEWEST_PLACES.map((p: HomeNewestPlace) => (
            <label key={p} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm">
              <input type="radio" name="home-newest" checked={draft.newest === p} onChange={() => setDraft((d) => ({ ...d, newest: p }))} className="h-4 w-4 accent-sky-600" data-testid={`home-newest-${p}`} />
              {HOME_NEWEST_LABEL[p]}
            </label>
          ))}
          <p className="text-[12.5px] leading-snug text-slate-500">
            สินค้าที่ปิด &quot;แสดงในหน้าเว็บขาย LINE&quot; ในหน้าแก้ไขสินค้า จะไม่ขึ้นทุกส่วนของร้าน · แถบหมวดหมู่ (วงกลม) และแถวสั่งบ่อยแสดงเหมือนเดิม
          </p>
        </fieldset>
      </div>
    </section>
  );
}
