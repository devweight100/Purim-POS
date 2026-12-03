'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { shopFetch, type ShopProductImages } from '@/lib/shop/shop-api';

/**
 * Full-screen photo viewer of the shop grid (docs/online-shop-catalog-redesign.md): opened by tapping a product photo.
 * Swipe (or ← / →, or the arrow buttons) between the product's photos, pinch / double-tap / wheel / + − to zoom, drag
 * to move a zoomed photo. Closes with "ปิด", Esc, or the phone's back gesture / button (the viewer adds one history
 * entry while it is open, so "back" closes it instead of leaving the shop).
 */
export interface ZoomTarget {
  id: string;
  name: string;
  imageUrl: string;
}

interface Photo {
  key: string;
  thumbUrl: string;
  url: string;
}

const MAX_SCALE = 4;
const fullOf = (thumb: string) => `${thumb}${thumb.includes('?') ? '&' : '?'}size=full`;

export function ImageZoom({ target, onClose }: { target: ZoomTarget; onClose: () => void }) {
  const [photos, setPhotos] = useState<Photo[]>([{ key: target.imageUrl, thumbUrl: target.imageUrl, url: fullOf(target.imageUrl) }]);
  const [index, setIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [scaleCmd, setScaleCmd] = useState<{ n: number; dir: 1 | -1 | 0 }>({ n: 0, dir: 0 });
  const track = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // all photos of the product (cover first); the grid thumbnail shows at once meanwhile
  useEffect(() => {
    let live = true;
    shopFetch<ShopProductImages>(`/products/${encodeURIComponent(target.id)}/images`).then(
      (r) => {
        if (live && r.images.length) setPhotos(r.images.map((i) => ({ key: i.id, thumbUrl: i.thumbUrl, url: i.url })));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [target.id]);

  // one history entry while open: the back gesture closes the viewer; "ปิด" / Esc go back through it
  useEffect(() => {
    window.history.pushState({ ...(window.history.state || {}), shopZoom: true }, '');
    const onPop = () => {
      closing.current = true;
      onCloseRef.current();
    };
    window.addEventListener('popstate', onPop);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtn.current?.focus();
    return () => {
      window.removeEventListener('popstate', onPop);
      document.body.style.overflow = overflow;
    };
  }, []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (window.history.state?.shopZoom) window.history.back();
    else onCloseRef.current();
  }, []);

  const go = useCallback(
    (i: number) => {
      const el = track.current;
      if (!el) return;
      const next = Math.max(0, Math.min(photos.length - 1, i));
      el.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' });
      setIndex(next);
    },
    [photos.length],
  );

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowRight' && !zoomed) {
      e.preventDefault();
      go(index + 1);
    } else if (e.key === 'ArrowLeft' && !zoomed) {
      e.preventDefault();
      go(index - 1);
    } else if (e.key === '+' || e.key === '=') {
      setScaleCmd((c) => ({ n: c.n + 1, dir: 1 }));
    } else if (e.key === '-') {
      setScaleCmd((c) => ({ n: c.n + 1, dir: -1 }));
    } else if (e.key === 'Tab') {
      // keep the focus inside the viewer
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'));
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at === items.length - 1 ? 0 : at + 1;
      e.preventDefault();
      items[next].focus();
    }
  };

  const many = photos.length > 1;
  const ctl =
    'flex h-12 min-w-12 items-center justify-center rounded-full bg-white/15 px-3 text-2xl font-bold text-white active:bg-white/30 disabled:opacity-30 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`รูปสินค้า ${target.name}`}
      data-testid="shop-zoom"
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
      onKeyDown={onKey}
    >
      <div className="flex items-center gap-3 px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <p className="min-w-0 flex-1 truncate text-lg font-semibold">
          {many && <span className="mr-2 rounded-lg bg-white/15 px-2 tabular-nums" data-testid="shop-zoom-count">{index + 1} / {photos.length}</span>}
          {target.name}
        </p>
        <button ref={closeBtn} type="button" onClick={close} className={`${ctl} gap-1 px-4 text-lg`} aria-label="ปิดรูป">
          <span aria-hidden>✕</span> ปิด
        </button>
      </div>
      <div
        ref={track}
        className={`flex min-h-0 flex-1 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${zoomed ? 'overflow-hidden' : 'overflow-x-auto'}`}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
        }}
      >
        {photos.map((p, i) => (
          <div key={p.key} className="relative flex h-full w-full shrink-0 snap-center items-center justify-center overflow-hidden">
            <ZoomableImage
              src={p.url}
              fallback={p.thumbUrl}
              alt={many ? `${target.name} รูปที่ ${i + 1}` : target.name}
              active={i === index}
              onZoomChange={i === index ? setZoomed : undefined}
              command={i === index ? scaleCmd : undefined}
            />
          </div>
        ))}
      </div>
      <div className="flex items-center justify-center gap-3 px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-2">
        {many && (
          <button type="button" className={ctl} onClick={() => go(index - 1)} disabled={index === 0 || zoomed} aria-label="รูปก่อนหน้า">
            ‹
          </button>
        )}
        <button type="button" className={ctl} onClick={() => setScaleCmd((c) => ({ n: c.n + 1, dir: -1 }))} disabled={!zoomed} aria-label="ย่อรูป">
          −
        </button>
        <button type="button" className={ctl} onClick={() => setScaleCmd((c) => ({ n: c.n + 1, dir: 1 }))} aria-label="ขยายรูป">
          +
        </button>
        {many && (
          <button type="button" className={ctl} onClick={() => go(index + 1)} disabled={index === photos.length - 1 || zoomed} aria-label="รูปถัดไป">
            ›
          </button>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {many ? `รูปที่ ${index + 1} จาก ${photos.length}` : ''}
      </p>
    </div>
  );
}

/** One photo: pinch (two fingers), double-tap / double-click, wheel, or the +/− buttons zoom; drag moves a zoomed photo. */
function ZoomableImage({
  src,
  fallback,
  alt,
  active,
  onZoomChange,
  command,
}: {
  src: string;
  fallback: string;
  alt: string;
  active: boolean;
  onZoomChange?: (zoomed: boolean) => void;
  command?: { n: number; dir: 1 | -1 | 0 };
}) {
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [url, setUrl] = useState(src);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number } | null>(null);
  const lastTap = useRef(0);
  const lastCmd = useRef(command?.n ?? 0);

  const apply = useCallback(
    (fn: (v: { s: number; x: number; y: number }) => { s: number; x: number; y: number }) => {
      setView((v) => {
        const n = fn(v);
        const s = Math.max(1, Math.min(MAX_SCALE, n.s));
        return s <= 1.01 ? { s: 1, x: 0, y: 0 } : { s, x: n.x, y: n.y };
      });
    },
    [],
  );

  // tell the viewer when this photo is zoomed (no swiping then)
  const zoomed = view.s > 1;
  useEffect(() => {
    onZoomChange?.(zoomed);
  }, [zoomed, onZoomChange]);

  // another photo became the active one: show this one whole again
  useEffect(() => {
    if (active) return;
    const t = setTimeout(() => setView({ s: 1, x: 0, y: 0 }), 0);
    return () => clearTimeout(t);
  }, [active]);

  // + / − buttons and keys
  useEffect(() => {
    if (!command || command.n === lastCmd.current) return;
    lastCmd.current = command.n;
    const dir = command.dir;
    const t = setTimeout(() => apply((v) => ({ ...v, s: dir > 0 ? v.s * 1.6 : v.s / 1.6 })), 0);
    return () => clearTimeout(t);
  }, [command, apply]);

  const dist = () => {
    const [a, b] = Array.from(pts.current.values());
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  return (
    // eslint-disable-next-line @next/next/no-img-element -- photos served by our public API, no optimizer through the tunnel
    <img
      src={url}
      alt={alt}
      draggable={false}
      onError={() => setUrl((u) => (u === fallback ? u : fallback))}
      className="max-h-full max-w-full select-none object-contain transition-transform duration-75"
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, touchAction: zoomed ? 'none' : 'pan-x' }}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.current.size === 2) pinch.current = { d: dist(), s: view.s };
        if (e.pointerType !== 'mouse' && pts.current.size === 1) {
          const now = Date.now();
          if (now - lastTap.current < 300) apply((v) => (v.s > 1 ? { s: 1, x: 0, y: 0 } : { ...v, s: 2.5 }));
          lastTap.current = now;
        }
      }}
      onPointerMove={(e) => {
        const prev = pts.current.get(e.pointerId);
        if (!prev) return;
        pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.current.size === 2 && pinch.current) {
          const p = pinch.current;
          apply((v) => ({ ...v, s: (p.s * dist()) / (p.d || 1) }));
        } else if (pts.current.size === 1 && view.s > 1) {
          const dx = e.clientX - prev.x;
          const dy = e.clientY - prev.y;
          apply((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
        }
      }}
      onPointerUp={(e) => {
        pts.current.delete(e.pointerId);
        if (pts.current.size < 2) pinch.current = null;
      }}
      onPointerCancel={(e) => {
        pts.current.delete(e.pointerId);
        if (pts.current.size < 2) pinch.current = null;
      }}
      onDoubleClick={() => apply((v) => (v.s > 1 ? { s: 1, x: 0, y: 0 } : { ...v, s: 2.5 }))}
      onWheel={(e) => {
        if (!active) return;
        const k = Math.exp(-e.deltaY * 0.0015);
        apply((v) => ({ ...v, s: v.s * k }));
      }}
    />
  );
}
