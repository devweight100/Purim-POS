'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, PartyPopper } from 'lucide-react';
import { usePickingCheck, type CheckAlert } from '@/lib/pos/picking-check-store';
import { formatQty } from '@/lib/qty';

/** How long each notice stays (ms). The next scan replaces it sooner. */
export const NOTICE_MS = { over: 3500, done: 4500 } as const;

/**
 * The big notice of the check window in the middle of the screen (owner 2026-12-15): red "เกิน" when more than the
 * bill was scanned, green "จัดของครบแล้ว" with fireworks when every line is ครบ. It never takes the focus and lets
 * clicks through (pointer-events none), so scanning goes on; it goes away by itself, on the next scan, or with Esc.
 */
export function PickingCheckNotice() {
  const alert = usePickingCheck((s) => s.alert);
  useEffect(() => {
    if (!alert) return;
    const t = window.setTimeout(() => {
      if (usePickingCheck.getState().alert?.id === alert.id) usePickingCheck.getState().dismissAlert();
    }, NOTICE_MS[alert.kind]);
    return () => window.clearTimeout(t);
  }, [alert]);
  if (!alert || typeof document === 'undefined') return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[200] flex items-center justify-center p-4" data-testid="picking-check-notice-layer">
      {alert.kind === 'done' && <Fireworks key={alert.id} />}
      <Notice alert={alert} />
    </div>,
    document.body,
  );
}

function Notice({ alert }: { alert: CheckAlert }) {
  if (alert.kind === 'over') {
    return (
      <div
        key={alert.id}
        role="alert"
        data-testid="picking-check-over"
        className="animate-in zoom-in-90 fade-in-0 duration-150 w-full max-w-md rounded-3xl border-4 border-rose-300 bg-rose-600 px-6 py-6 text-center text-white shadow-2xl shadow-rose-900/40"
      >
        <AlertTriangle className="mx-auto h-14 w-14" />
        <div className="mt-2 text-3xl font-extrabold">เกินจำนวนในบิล!</div>
        <div className="mt-2 text-lg font-bold break-words">{alert.name}</div>
        <div className="mt-1 text-xl font-extrabold">เกินมา {formatQty(alert.extra)} {alert.unitName} — เอาออก</div>
      </div>
    );
  }
  return (
    <div
      key={alert.id}
      role="status"
      data-testid="picking-check-complete"
      className="relative animate-in zoom-in-75 fade-in-0 duration-200 w-full max-w-md rounded-3xl border-4 border-emerald-300 bg-emerald-600 px-6 py-7 text-center text-white shadow-2xl shadow-emerald-900/40"
    >
      <PartyPopper className="mx-auto h-16 w-16" />
      <div className="mt-2 text-4xl font-extrabold">จัดของครบแล้ว!</div>
      <div className="mt-2 text-lg font-bold">ครบทั้ง {alert.count} รายการตามใบจัดของ 🎉</div>
    </div>
  );
}

/** A few bursts of coloured sparks on a canvas over the whole screen (~2.5 s). Nothing when reduced motion is asked for. */
function Fireworks() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth, h = window.innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    const colors = ['#f43f5e', '#f59e0b', '#10b981', '#3b82f6', '#a855f7', '#facc15', '#ec4899'];
    type Spark = { x: number; y: number; vx: number; vy: number; life: number; color: string; size: number };
    const sparks: Spark[] = [];
    const burst = (x: number, y: number) => {
      const color = colors[Math.floor(Math.random() * colors.length)];
      for (let i = 0; i < 60; i += 1) {
        const a = (Math.PI * 2 * i) / 60 + Math.random() * 0.2;
        const speed = 2 + Math.random() * 4.5;
        sparks.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: 1, color: Math.random() < 0.25 ? '#ffffff' : color, size: 2 + Math.random() * 2.5 });
      }
    };
    const plan = [0, 250, 500, 800, 1100, 1400].map((t) => ({ t, x: w * (0.15 + Math.random() * 0.7), y: h * (0.15 + Math.random() * 0.45), done: false }));
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = now - start;
      for (const p of plan) if (!p.done && t >= p.t) { p.done = true; burst(p.x, p.y); }
      ctx.clearRect(0, 0, w, h);
      for (const s of sparks) {
        s.x += s.vx; s.y += s.vy; s.vy += 0.07; s.vx *= 0.985; s.vy *= 0.985; s.life -= 0.012;
        if (s.life <= 0) continue;
        ctx.globalAlpha = s.life;
        ctx.fillStyle = s.color;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2); ctx.fill();
      }
      if (t < 3200) frame = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, w, h);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 h-full w-full" data-testid="picking-check-fireworks" />;
}
