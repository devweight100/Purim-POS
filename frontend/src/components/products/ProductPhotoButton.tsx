'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImageIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { productPhotos, type PhotoSource } from '@/lib/pos/picking-check';
import { useShownPhoto } from '@/lib/customer-display/shown-photo-store';

/**
 * "This product has photos" mark (owner 2026-12-17: "สัญลักษณ์หน้ารายการสินค้าว่ารายการไหนมีรูปแล้ว ... ทำเป็นไอคอนให้คลิก"):
 * a small photo icon in the products table, the POS search results and the POS bill rows. Nothing is drawn for a
 * product without photos. A click (or Enter / Space on the focused icon) opens the photos one at a time, ‹ › or
 * ← → between them, Esc closes. The click never reaches the row under it (no edit form, no item added to the bill).
 */
export function ProductPhotoButton({ product, name, finalFocus, className = '' }: {
  product: PhotoSource | null | undefined;
  name: string;
  /** where the focus goes when the viewer closes; default: the field that had it before (POS search / scan box) */
  finalFocus?: () => HTMLElement | boolean | null;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  // the click does not move the focus (mousedown is cancelled), so this is the cashier's search / scan box
  const before = useRef<HTMLElement | null>(null);
  const urls = productPhotos(product);
  const back = finalFocus ?? (() => (before.current?.isConnected ? before.current : true));
  if (urls.length === 0) return null;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <button
        type="button"
        data-testid="product-photo-button"
        aria-label={`ดูรูป ${name} (${urls.length} รูป)`}
        title={`มีรูป ${urls.length} รูป · คลิกเพื่อดู`}
        // keep the focus where it is (the POS search box keeps its results open); the click itself opens the viewer
        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onClick={(e) => { e.stopPropagation(); before.current = document.activeElement as HTMLElement | null; setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${className}`}
      >
        <ImageIcon className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <span onClick={stop} onKeyDown={stop} onMouseDown={stop} className="contents">
          <ProductPhotoDialog name={name} urls={urls} onClose={() => setOpen(false)} finalFocus={back} />
        </span>
      )}
    </>
  );
}

function ProductPhotoDialog({ name, urls, onClose, finalFocus }: {
  name: string;
  urls: string[];
  onClose: () => void;
  finalFocus?: () => HTMLElement | boolean | null;
}) {
  const [index, setIndex] = useState(0);
  const last = urls.length - 1;
  const go = (d: number) => setIndex((i) => Math.min(last, Math.max(0, i + d)));
  // the customer display (when this till has one) shows the same photo while the viewer is open
  const url = urls[index];
  useEffect(() => { useShownPhoto.getState().show({ name, url }); }, [name, url]);
  useEffect(() => () => useShownPhoto.getState().clear(), []);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        data-testid="product-photo-viewer"
        finalFocus={finalFocus}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
          if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(1); }
        }}
        className="sm:max-w-[720px] max-h-[94vh] flex flex-col bg-white border-slate-200 text-slate-900"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8 text-lg font-bold text-slate-900">
            <ImageIcon className="h-5 w-5 shrink-0 text-emerald-600" /> <span className="truncate">รูปสินค้า: {name}</span>
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-600">
            {urls.length > 1 ? `รูปที่ ${index + 1} / ${urls.length} · ← / → เลื่อนรูป · Esc ปิด` : 'Esc ปิด'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 items-center gap-2">
          {urls.length > 1 && (
            <button type="button" aria-label="รูปก่อนหน้า" data-testid="product-photo-prev" disabled={index === 0} onClick={() => go(-1)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-30">
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex min-w-0 flex-1 justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={urls[index]} alt={`${name} รูปที่ ${index + 1}`} data-testid="product-photo-image"
              className="max-h-[62vh] w-auto max-w-full rounded-lg border border-slate-200 object-contain" />
          </div>
          {urls.length > 1 && (
            <button type="button" aria-label="รูปถัดไป" data-testid="product-photo-next" disabled={index === last} onClick={() => go(1)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-30">
              <ChevronRight className="h-5 w-5" />
            </button>
          )}
        </div>
        {urls.length > 1 && (
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {urls.map((u, i) => (
              <button key={u} type="button" aria-label={`รูปที่ ${i + 1}`} aria-pressed={i === index} onClick={() => setIndex(i)}
                className={`h-12 w-12 overflow-hidden rounded-md border-2 ${i === index ? 'border-emerald-500' : 'border-slate-200 opacity-70 hover:opacity-100'}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
