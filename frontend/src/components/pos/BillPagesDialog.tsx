'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Images } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { closeBillPages, copyBillPage, saveBillPages, useBillPages } from '@/lib/pos/bill-image-actions';

/**
 * The pictures of a copied bill (docs/pos-bill-image.md). The clipboard holds one picture, so picture 1 is already
 * copied when this opens; Enter copies the next one, and closes the window after the last. A click copies any picture.
 */
export function BillPagesDialog() {
  const pages = useBillPages((s) => s.pages);
  const next = useBillPages((s) => s.next);
  const [busy, setBusy] = useState(false);
  const mainRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const finished = !!pages && next >= pages.length;

  useEffect(() => {
    listRef.current?.querySelector(`[data-page="${next}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [next]);

  const copy = async (i: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await copyBillPage(i);
    } finally {
      setBusy(false);
      mainRef.current?.focus();
    }
  };

  return (
    <Dialog open={!!pages} onOpenChange={(o) => !o && closeBillPages()}>
      <DialogContent
        data-testid="bill-pages-dialog"
        initialFocus={mainRef}
        className="flex flex-col gap-3 w-[calc(100vw-2rem)] sm:max-w-[640px] max-h-[calc(100dvh-2rem)] overflow-hidden bg-white"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Images className="h-5 w-5 text-indigo-600" aria-hidden /> รูปบิล {pages?.length ?? 0} รูป
          </DialogTitle>
          <DialogDescription>คัดลอกได้ทีละรูป: วางรูปในแชท (Ctrl+V) แล้วกลับมากด Enter เพื่อคัดลอกรูปถัดไป</DialogDescription>
        </DialogHeader>
        <div ref={listRef} data-scroll-x className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-1">
          {pages?.map((p, i) => (
            <button
              key={p.url}
              type="button"
              data-page={i}
              data-testid="bill-page"
              data-done={p.done}
              onClick={() => void copy(i)}
              title={`คัดลอกรูปที่ ${i + 1}`}
              className={`flex w-[180px] shrink-0 cursor-pointer flex-col gap-2 rounded-xl border-2 p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary ${i === next ? 'border-indigo-600 bg-indigo-50 ring-2 ring-indigo-600' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a blob made on this page */}
              <img src={p.url} alt="" className="h-[min(230px,34dvh)] w-full rounded-lg border border-slate-200 bg-white object-contain object-top" />
              <span className="block text-sm font-bold text-slate-900">รูปที่ {i + 1} · {p.label}</span>
              <span className={`flex items-center gap-1 text-xs font-semibold ${p.done ? 'text-emerald-700' : 'text-slate-500'}`}>
                {p.done ? <><Check className="h-3.5 w-3.5" aria-hidden /> คัดลอกแล้ว</> : 'ยังไม่ได้คัดลอก'}
              </span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
          <Button type="button" variant="outline" className="mr-auto" onClick={saveBillPages} data-testid="bill-pages-save">
            <Download className="h-4 w-4" aria-hidden /> บันทึกทุกรูปเป็นไฟล์
          </Button>
          {!finished && <Button type="button" variant="outline" onClick={closeBillPages}>ปิด (Esc)</Button>}
          <Button
            ref={mainRef}
            type="button"
            data-testid="bill-pages-next"
            // not disabled while busy: a disabled button loses the focus
            onClick={() => (finished ? closeBillPages() : void copy(next))}
            className="bg-indigo-600 text-white hover:bg-indigo-700"
          >
            {finished ? <><Check className="h-4 w-4" aria-hidden /> เสร็จ (Enter)</> : <><Copy className="h-4 w-4" aria-hidden /> คัดลอกรูปที่ {next + 1} (Enter)</>}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
