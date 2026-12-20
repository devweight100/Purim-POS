'use client';

import { RainbowBar } from './RainbowBar';

/** Logo + store name above the item list. */
export function StoreHeader({ storeName }: { storeName: string }) {
  return (
    <header className="flex flex-col">
      <RainbowBar />
      <div className="flex items-center gap-3 border-b border-slate-200 px-6 py-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/app-icon/192" alt="" className="size-10 shrink-0 rounded-lg" />
        <div className="min-w-0 truncate text-[clamp(20px,2.2vw,28px)] font-bold text-slate-800">{storeName}</div>
      </div>
    </header>
  );
}
