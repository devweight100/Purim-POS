'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, ImageIcon, ScanLine, Replace } from 'lucide-react';
import { CameraScanDialog } from '@/components/camera/CameraScanDialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { allChecked, pickingCheckCameraScan, usePickingCheck } from '@/lib/pos/picking-check-store';
import { countInUnit, isDone, isOver, type CheckLine } from '@/lib/pos/picking-check';
import { formatQty } from '@/lib/qty';
import { PickingCheckNotice } from './PickingCheckNotice';
import { useProductStore } from '@/lib/store/product-store';
import { usePosDataDemand } from '@/lib/pos-data-policy';
import { cn } from '@/lib/utils';

/**
 * เช็คของตามใบจัดของ (owner 2026-12-11, docs/quotations-and-picking-check.md). Scan the goods into the box: each scan
 * counts on its line; a product that is not on the bill opens "ไม่ตรงกับใบจัดของ" with two choices (replace a line /
 * look at a line's photo), Esc just closes it. Lines without a barcode are ticked (click, or ↑↓ + Space): the count
 * becomes the line's quantity. The count of a line can be typed (its box, or F2 on the selected line) and − / + change
 * it by one (owner 2026-12-22).
 */
export function PickingCheckDialog({ onClosed, onAllChecked }: { onClosed?: () => void; onAllChecked?: () => void }) {
  const session = usePickingCheck((s) => s.session);
  const lastKey = usePickingCheck((s) => s.lastKey);
  const mismatch = usePickingCheck((s) => s.mismatch);
  const photo = usePickingCheck((s) => s.photo);
  const busy = usePickingCheck((s) => s.busy);
  const [code, setCode] = useState('');
  const [camera, setCamera] = useState(false);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lines = session?.lines ?? [];
  const doneCount = lines.filter(isDone).length;
  const complete = allChecked(session);
  // scans are matched against the catalogue in memory: the back office loads it while the check is open
  usePosDataDemand({ products: true }, !!session);
  const catalogueEmpty = useProductStore((s) => s.products.length === 0);
  useEffect(() => {
    if (session && catalogueEmpty) void useProductStore.getState().fetchProducts();
  }, [session, catalogueEmpty]);

  // the row a scan counted on becomes the selected row (and scrolls into view)
  const [prevLast, setPrevLast] = useState(lastKey);
  if (prevLast !== lastKey) {
    setPrevLast(lastKey);
    const i = lines.findIndex((l) => l.key === lastKey);
    if (i >= 0) setSelected(i);
  }
  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected, session]);

  const close = () => {
    usePickingCheck.getState().close();
    setCode('');
    onClosed?.();
  };

  const refocus = () => window.setTimeout(() => inputRef.current?.focus(), 30);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // the alert / photo window handles the keys while it is open
    if (usePickingCheck.getState().mismatch || usePickingCheck.getState().photo) return;
    // Esc with a notice on screen closes only the notice (a second Esc closes the window)
    if (e.key === 'Escape' && usePickingCheck.getState().alert) {
      e.preventDefault();
      e.stopPropagation();
      usePickingCheck.getState().dismissAlert();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = code.trim();
      if (!v) return;
      usePickingCheck.getState().scan(v);
      setCode('');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected((s) => Math.min(lines.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === ' ' && code === '') {
      e.preventDefault();
      const l = lines[selected];
      if (l) usePickingCheck.getState().toggleTick(l.key);
    } else if (e.key === 'F2') {
      // type the count of the selected line (big pieces that cannot be scanned, or one scan too many)
      e.preventDefault();
      const box = listRef.current?.querySelector<HTMLInputElement>(`[data-row="${selected}"] [data-testid="picking-check-count"]`);
      box?.focus();
      box?.select();
    } else if ((e.key === '-' || e.key === '+') && code === '') {
      e.preventDefault();
      const l = lines[selected];
      if (l) usePickingCheck.getState().stepCount(l.key, e.key === '+' ? 1 : -1);
    }
  };

  return (
    <>
      <Dialog open={!!session} onOpenChange={(o) => (o ? undefined : close())}>
        <DialogContent
          initialFocus={inputRef}
          finalFocus={false}
          data-testid="picking-check-dialog"
          className="sm:max-w-[760px] max-h-[94vh] flex flex-col bg-white border-slate-200 text-slate-900"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-xl font-bold text-primary">
              <ScanLine className="h-5 w-5" /> {session?.title ?? 'เช็คของ'}
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-600">
              ยิงบาร์โค้ดสินค้าทีละชิ้น — ระบบนับให้ตามใบจัดของ · สินค้าที่ยิงไม่ได้ ติ๊กช่องหน้ารายการ (↑↓ เลือก, Space ติ๊ก = ครบ)
              · แก้จำนวนเอง: พิมพ์ในช่องจำนวน หรือ F2 แล้ว Enter · − / + ลดหรือเพิ่มทีละ 1
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-3">
            <Input
              ref={inputRef}
              id="picking-check-scan"
              data-testid="picking-check-scan"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="ยิงบาร์โค้ด / พิมพ์รหัสสินค้า แล้วกด Enter"
              autoComplete="off"
              className="h-12 min-w-0 flex-1 bg-slate-50 border-slate-300 text-lg"
            />
            <Button
              type="button"
              variant="outline"
              tabIndex={-1}
              onClick={() => setCamera(true)}
              aria-label="สแกนด้วยกล้อง"
              title="สแกนด้วยกล้อง (มือถือ)"
              data-testid="picking-check-camera"
              className="hidden pointer-coarse:inline-flex h-12 w-12 shrink-0 border-slate-300"
            >
              <Camera className="h-5 w-5 text-slate-600" />
            </Button>
            <div
              data-testid="picking-check-progress"
              className={cn('rounded-lg px-3 py-2 text-base font-extrabold', complete ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800')}
            >
              ครบ {doneCount}/{lines.length} รายการ
            </div>
          </div>

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-200" data-testid="picking-check-lines">
            {lines.map((l, i) => (
              <CheckRow
                key={l.key}
                line={l}
                index={i}
                selected={i === selected}
                last={l.key === lastKey}
                onSelect={() => {
                  setSelected(i);
                  refocus();
                }}
                onTick={() => {
                  usePickingCheck.getState().toggleTick(l.key);
                  setSelected(i);
                  refocus();
                }}
                onPhoto={() => usePickingCheck.getState().showPhoto(l.key)}
                onCount={(qty) => {
                  usePickingCheck.getState().setCount(l.key, qty);
                  setSelected(i);
                }}
                onCountDone={refocus}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-sm font-semibold text-slate-600">
              {complete ? 'ของครบตามใบจัดของแล้ว' : `ยังขาดอีก ${lines.length - doneCount} รายการ`}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button variant="outline" className="h-11 border-slate-300 text-slate-700" onClick={close}>ปิด (Esc)</Button>
              {complete && onAllChecked && (
                <Button data-testid="picking-check-finish" className="h-11 bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => { onAllChecked(); close(); }}>
                  <CheckCircle2 className="mr-1 h-4 w-4" /> จัดของเสร็จ
                </Button>
              )}
            </div>
          </div>

          {/* nested: Esc closes only the alert / the photo */}
          <MismatchDialog open={!!mismatch} busy={busy} lines={lines} afterClose={refocus} />

          <Dialog open={!!photo} onOpenChange={(o) => (o ? undefined : (usePickingCheck.getState().closePhoto(), refocus()))}>
            <DialogContent data-testid="picking-check-photo" className="sm:max-w-[640px] max-h-[94vh] flex flex-col bg-white border-slate-200 text-slate-900">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-lg font-bold text-slate-900">
                  <ImageIcon className="h-5 w-5" /> รูปสินค้า: {photo?.name}
                </DialogTitle>
                <DialogDescription className="text-sm text-slate-600">กด Esc เพื่อกลับไปเช็คของต่อ</DialogDescription>
              </DialogHeader>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {photo && photo.urls.length === 0 && <p className="py-10 text-center text-slate-500">สินค้านี้ยังไม่มีรูป</p>}
                <div className="grid gap-3">
                  {photo?.urls.map((u) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={u} src={u} alt={photo.name} className="mx-auto max-h-[60vh] w-auto rounded-lg border border-slate-200 object-contain" />
                  ))}
                </div>
              </div>
            </DialogContent>
          </Dialog>
          <CameraScanDialog
            open={camera && !!session}
            onOpenChange={(o) => {
              setCamera(o);
              if (!o) refocus();
            }}
            title="เช็คของด้วยกล้อง"
            onCode={pickingCheckCameraScan}
          />
        </DialogContent>
      </Dialog>
      <PickingCheckNotice />
    </>
  );
}

function CheckRow({ line, index, selected, last, onSelect, onTick, onPhoto, onCount, onCountDone }: {
  line: CheckLine; index: number; selected: boolean; last: boolean; onSelect: () => void; onTick: () => void; onPhoto: () => void;
  onCount: (qty: number) => void; onCountDone: () => void;
}) {
  const done = isDone(line);
  const over = isOver(line);
  return (
    <div
      data-row={index}
      data-testid="picking-check-line"
      data-done={done ? 'true' : 'false'}
      onClick={onSelect}
      className={cn(
        'flex items-center gap-3 border-b border-slate-100 px-3 py-2 last:border-b-0',
        done ? 'bg-emerald-50' : 'bg-white',
        selected && 'ring-2 ring-inset ring-primary',
        last && !selected && 'ring-2 ring-inset ring-emerald-400',
      )}
    >
      <input
        type="checkbox"
        aria-label={`ติ๊กเช็ค ${line.name}`}
        title={done && !line.ticked ? 'สแกนครบแล้ว (ติ๊กให้อัตโนมัติ)' : undefined}
        data-testid="picking-check-tick"
        checked={done}
        onChange={onTick}
        onClick={(e) => e.stopPropagation()}
        className="h-6 w-6 shrink-0 accent-emerald-600"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate font-bold text-slate-900">{index + 1}. {line.name}</div>
        <div className="truncate text-xs text-slate-500">{line.sku}</div>
      </div>
      <div className={cn('shrink-0 text-right text-sm font-extrabold tabular-nums', over ? 'text-rose-600' : done ? 'text-emerald-700' : 'text-slate-700')}>
        <div className="flex items-center justify-end gap-1">
          <CountBox line={line} onCount={onCount} onDone={onCountDone} tone={over ? 'over' : done ? 'done' : 'open'} />
          <span>/{formatQty(line.quantity)} {line.unitName}</span>
        </div>
        <div className="text-[11px] font-semibold" data-testid="picking-check-state">
          {over ? 'เกิน' : done ? (line.ticked ? 'ครบ (ติ๊ก)' : 'ครบ') : 'ยังไม่ครบ'}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-9 shrink-0 border-slate-300 text-slate-700"
        onClick={(e) => { e.stopPropagation(); onPhoto(); }}
      >
        <ImageIcon className="h-4 w-4" /> <span className="hidden sm:inline">ดูรูป</span>
      </Button>
    </div>
  );
}

/**
 * The count of a line, typed by hand (owner 2026-12-22). Enter / leaving the box keeps it, Esc puts the old count back;
 * both go back to the scan box. ↑ / ↓ change it by one.
 */
function CountBox({ line, onCount, onDone, tone }: { line: CheckLine; onCount: (qty: number) => void; onDone: () => void; tone: 'over' | 'done' | 'open' }) {
  const shown = formatQty(countInUnit(line), { grouping: false });
  const [draft, setDraft] = useState<string | null>(null);
  // the draft as typed, read by the blur that follows Enter / Esc before React re-renders
  const draftRef = useRef<string | null>(null);
  const edit = (v: string | null) => {
    draftRef.current = v;
    setDraft(v);
  };
  const commit = () => {
    const typed = draftRef.current;
    edit(null);
    if (typed === null) return;
    const v = Number(typed.replace(/,/g, '').trim());
    if (typed.trim() !== '' && Number.isFinite(v) && v >= 0 && v !== countInUnit(line)) onCount(v);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      data-testid="picking-check-count"
      aria-label={`จำนวนที่เช็คแล้ว ${line.name}`}
      value={draft ?? shown}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => { edit(shown); e.currentTarget.select(); }}
      onChange={(e) => edit(e.target.value.replace(/[^\d.,]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          onDone();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          edit(null);
          onDone();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const cur = Number((draft ?? shown).replace(/,/g, '')) || 0;
          edit(String(Math.max(0, cur + (e.key === 'ArrowUp' ? 1 : -1))));
        }
      }}
      className={cn(
        'h-9 w-16 rounded-md border px-1.5 text-right text-base font-extrabold tabular-nums outline-none focus:ring-2 focus:ring-primary',
        tone === 'over' ? 'border-rose-300 bg-rose-50 text-rose-700' : tone === 'done' ? 'border-emerald-300 bg-white text-emerald-700' : 'border-slate-300 bg-white text-slate-800',
      )}
    />
  );
}

/**
 * "ไม่ตรงกับใบจัดของ": 1 = use the scanned product instead of a line (choose which), 2 = show the photo of a line
 * (choose which); Esc closes. Keys: 1 / 2 pick the option, ↑↓ + Enter (or the line's number) pick the line.
 */
function MismatchDialog({ open, busy, lines, afterClose }: { open: boolean; busy: boolean; lines: CheckLine[]; afterClose: () => void }) {
  const mismatch = usePickingCheck((s) => s.mismatch);
  const [mode, setMode] = useState<'choose' | 'substitute' | 'photo'>('choose');
  const [sel, setSel] = useState(0);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setMode('choose');
      setSel(Math.max(0, lines.findIndex((l) => !isDone(l))));
    }
  }

  // a new step of the alert: focus its first choice / the chosen line
  useEffect(() => {
    if (open) window.setTimeout(() => firstRef.current?.focus(), 20);
  }, [open, mode]);

  const close = () => {
    usePickingCheck.getState().dismissMismatch();
    afterClose();
  };

  const pick = async (i: number) => {
    const l = lines[i];
    if (!l || busy) return;
    if (mode === 'substitute') {
      await usePickingCheck.getState().substituteWith(l.key);
      afterClose();
    } else if (mode === 'photo') {
      usePickingCheck.getState().dismissMismatch();
      usePickingCheck.getState().showPhoto(l.key);
    }
  };

  // keys work wherever the focus is while the alert is open (it can open a moment before its focus lands). Keys
  // faster than a person types are a scanner: never taken as a choice (a scan during the alert must not pick a line);
  // a choice waits a moment for that reason.
  const lastAt = useRef(0);
  const pending = useRef<number | null>(null);
  const clearPending = () => {
    if (pending.current !== null) window.clearTimeout(pending.current);
    pending.current = null;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.key === 'Escape') return;
    const fast = e.timeStamp - lastAt.current < 50;
    lastAt.current = e.timeStamp;
    if (fast) {
      clearPending();
      return;
    }
    const later = (fn: () => void) => {
      e.preventDefault();
      clearPending();
      pending.current = window.setTimeout(() => {
        pending.current = null;
        fn();
      }, 60);
    };
    if (mode === 'choose') {
      if (e.key === '1') later(() => setMode('substitute'));
      else if (e.key === '2') later(() => setMode('photo'));
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(lines.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { const i = sel; later(() => void pick(i)); }
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= lines.length) { const i = Number(e.key) - 1; later(() => void pick(i)); }
    else if (e.key === 'Backspace') { e.preventDefault(); setMode('choose'); }
  };
  // the latest handler (layout effect: in place before any key can reach the page after a render)
  const keyRef = useRef(onKey);
  useLayoutEffect(() => {
    keyRef.current = onKey;
  });
  // capture phase, on all the time: a key right after the alert opened (before its focus / effects) still counts
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (usePickingCheck.getState().mismatch) keyRef.current(e);
    };
    window.addEventListener('keydown', on, true);
    return () => {
      window.removeEventListener('keydown', on, true);
      clearPending();
    };
  }, []);

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : close())}>
      <DialogContent
        initialFocus={firstRef}
        finalFocus={false}
        data-testid="picking-check-mismatch"
        className="sm:max-w-[560px] max-h-[94vh] flex flex-col bg-white border-rose-300 text-slate-900"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-rose-700">
            <AlertTriangle className="h-5 w-5" /> ไม่ตรงกับใบจัดของ
          </DialogTitle>
          <DialogDescription className="text-base text-slate-700">
            <span className="font-bold">{mismatch?.product.name}</span>
            {mismatch?.unit.unitName ? ` (${mismatch.unit.unitName})` : ''} ไม่มีในบิลนี้
          </DialogDescription>
        </DialogHeader>

        {mode === 'choose' ? (
          <div className="grid gap-3 py-1">
            <Button ref={firstRef} data-testid="picking-check-opt-substitute" className="h-14 justify-start bg-primary text-base text-white hover:bg-primary/90" onClick={() => setMode('substitute')}>
              <Replace className="mr-2 h-5 w-5" /> 1. ใช้สินค้านี้แทนสินค้าในบิล (ใช้ราคาตัวใหม่)
            </Button>
            <Button data-testid="picking-check-opt-photo" variant="outline" className="h-14 justify-start border-slate-300 text-base text-slate-800" onClick={() => setMode('photo')}>
              <ImageIcon className="mr-2 h-5 w-5" /> 2. ดูรูปสินค้าในบิล
            </Button>
            <Button variant="ghost" className="h-11 text-slate-600" onClick={close}>ปิด (Esc)</Button>
          </div>
        ) : (
          <>
            <p className="text-sm font-semibold text-slate-700">
              {mode === 'substitute' ? `เลือกรายการที่จะเปลี่ยนเป็น ${mismatch?.product.name ?? ''}` : 'เลือกรายการที่จะดูรูป'} (↑↓ Enter หรือกดเลข · Backspace ย้อนกลับ)
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-200">
              {lines.map((l, i) => (
                <button
                  key={l.key}
                  ref={i === sel ? firstRef : undefined}
                  type="button"
                  data-testid="picking-check-choose-line"
                  disabled={busy}
                  onClick={() => void pick(i)}
                  onFocus={() => setSel(i)}
                  className={cn(
                    'flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2.5 text-left last:border-b-0',
                    i === sel ? 'bg-primary/10 ring-2 ring-inset ring-primary' : 'bg-white hover:bg-slate-50',
                  )}
                >
                  <span className="w-6 shrink-0 text-center font-extrabold text-slate-500">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-bold">{l.name}</span>
                  <span className="shrink-0 text-sm text-slate-600">{formatQty(l.quantity)} {l.unitName}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <Button variant="outline" className="h-11 flex-1 border-slate-300" onClick={() => setMode('choose')}>ย้อนกลับ</Button>
              <Button variant="ghost" className="h-11 flex-1 text-slate-600" onClick={close}>ปิด (Esc)</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
