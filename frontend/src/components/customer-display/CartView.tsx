'use client';

import type { DisplaySnapshot } from '@/lib/customer-display/protocol';
import { baht, thaiInt } from '@/lib/customer-display/format';
import { AdPlayer } from './AdPlayer';
import { MemberKeypad } from './MemberKeypad';

/** Bill so far: newest line on top, list scrolls, total + member keypad stay fixed; ads beside it while selling. */
export function CartView({ snap }: { snap: DisplaySnapshot }) {
  const showAds = snap.ads.duringSale && snap.ads.items.length > 0;
  return (
    <div data-testid="display-cart" className="flex h-full w-full">
      <section className={`flex min-w-0 flex-col bg-white ${showAds ? 'w-[62%]' : 'w-full'}`}>
        <header className="flex items-baseline justify-between gap-4 border-b border-slate-200 px-6 py-3">
          <div className="min-w-0 truncate text-2xl font-bold text-slate-700">{snap.storeName}</div>
          <div className="shrink-0 text-xl text-slate-500">{thaiInt(snap.itemCount)} รายการ</div>
        </header>
        <ul data-testid="display-lines" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {snap.lines.map((l) => (
            <li key={l.key} data-testid="display-line" className="flex items-center gap-4 border-b border-slate-100 px-6 py-3">
              {l.thumbUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={l.thumbUrl} alt="" className="size-16 shrink-0 rounded-xl bg-slate-100 object-cover" />
              ) : (
                <div className="size-16 shrink-0 rounded-xl bg-slate-100" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-2xl font-semibold leading-snug break-words [overflow-wrap:anywhere] line-clamp-2">{l.name}</div>
                <div className="text-xl text-slate-500 tabular-nums">
                  {thaiInt(l.qty)} {l.unitName} × {baht(l.unitPrice)}
                  {l.discountNote && <span className="ml-2 font-semibold text-red-600">{l.discountNote}</span>}
                </div>
              </div>
              <div className="shrink-0 text-3xl font-bold tabular-nums">{baht(l.lineTotal)}</div>
            </li>
          ))}
        </ul>
        <footer className="flex flex-col gap-3 border-t-2 border-slate-300 bg-slate-50 px-6 py-4">
          {snap.discount > 0 && (
            <div data-testid="display-discount" className="flex justify-between text-2xl text-red-600 tabular-nums">
              <span>ส่วนลด</span>
              <span>-{baht(snap.discount)}</span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-3xl font-semibold">ยอดรวม</span>
            <span data-testid="display-total" className="text-6xl font-bold tabular-nums text-indigo-700">{baht(snap.total)}</span>
          </div>
          <MemberKeypad member={snap.member} />
        </footer>
      </section>
      {showAds && (
        <aside data-testid="display-ad-panel" className="min-w-0 flex-1 bg-black">
          <AdPlayer items={snap.ads.items} className="h-full w-full" />
        </aside>
      )}
    </div>
  );
}
