'use client';

import { useEffect, useState } from 'react';
import { serverBuildLabel, serverChanged } from '@/lib/stale-build';
import { useCartStore } from '@/lib/store/cart-store';

const CHECK_MS = 60_000;

/**
 * Server updated, this page not refreshed (docs/pos-stale-build-and-online-hold.md): the POS reloads by itself when
 * nothing is in progress (empty cart, no dialog open); otherwise, and on every other page, a bar asks for a refresh.
 */
export function StaleBuildBanner() {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let alive = true;
    let baseline: string | null = null; // the server's build when this page first reached it
    const check = async () => {
      const server = await serverBuildLabel();
      if (!alive || !server) return;
      if (!baseline) {
        baseline = server;
        return;
      }
      if (!serverChanged(baseline, server)) return;
      // only the POS reloads by itself (its cart is kept in the browser); a back-office form may hold unsaved typing
      const onPos = window.location.pathname.startsWith('/pos');
      const busy = !onPos || useCartStore.getState().items.length > 0 || !!document.querySelector('[role="dialog"], [role="alertdialog"]');
      if (!busy) {
        window.location.reload();
        return;
      }
      setStale(true);
    };
    const first = setTimeout(() => void check(), 1_000);
    const timer = setInterval(() => void check(), CHECK_MS);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  if (!stale) return null;
  return (
    <aside role="status" data-testid="stale-build" className="sticky top-0 z-[61] w-full border-b border-sky-400 bg-sky-100 px-3 py-2 text-sm text-sky-950">
      <div className="flex flex-wrap items-center gap-2">
        <strong>ระบบอัปเดตเป็นรุ่นใหม่แล้ว</strong>
        <span>หน้านี้ยังเป็นรุ่นเก่า — ปิดบิลที่ทำอยู่แล้วกดรีเฟรช (บิลในตะกร้าไม่หาย)</span>
        <button type="button" className="ml-auto rounded-md bg-sky-600 px-3 py-1 font-bold text-white hover:bg-sky-700" onClick={() => window.location.reload()}>
          รีเฟรชตอนนี้
        </button>
      </div>
    </aside>
  );
}
