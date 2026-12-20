'use client';

import type { DisplaySnapshot } from '@shared/customer-display';
import { baht, qtyText } from './format';
import { StoreHeader } from './StoreHeader';

/**
 * Scanning: lines on the left (newest on top, it flashes), totals on the right. Portrait: totals below the list.
 * Nothing scrolls except the list.
 */
export function CartView({ snap }: { snap: DisplaySnapshot }) {
  const newest = snap.lines[0]?.key;
  return (
    <div data-testid="display-cart" className="grid h-full w-full grid-cols-1 grid-rows-[minmax(0,1fr)_auto] landscape:grid-cols-[minmax(0,1fr)_38%] landscape:grid-rows-1">
      <section className="flex min-h-0 min-w-0 flex-col bg-white">
        <StoreHeader storeName={snap.storeName} />
        {snap.lines.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[clamp(22px,2.6vw,32px)] text-slate-400">ยินดีต้อนรับ</div>
        ) : (
          <ul data-testid="display-lines" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {snap.lines.map((l) => (
              <li
                key={l.key}
                data-testid="display-line"
                className={`flex items-center gap-4 border-b border-slate-100 px-6 py-3 ${l.key === newest ? 'animate-[display-flash_1.2s_ease-out]' : ''}`}
              >
                {l.thumbUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={l.thumbUrl} alt="" className="size-14 shrink-0 rounded-xl bg-slate-100 object-cover" />
                ) : (
                  <div className="size-14 shrink-0 rounded-xl bg-slate-100" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 break-words text-[clamp(19px,2vw,24px)] font-semibold leading-snug [overflow-wrap:anywhere]">{l.name}</div>
                  <div className="text-[clamp(16px,1.6vw,20px)] text-slate-500 tabular-nums">
                    {qtyText(l.qty)} {l.unitName} × {baht(l.unitPrice)}
                    {l.discountNote && <span className="ml-2 font-semibold text-red-600">{l.discountNote}</span>}
                  </div>
                </div>
                <div className="shrink-0 text-[clamp(20px,2.2vw,28px)] font-bold tabular-nums">{baht(l.lineTotal)}</div>
              </li>
            ))}
            {snap.lineCount > snap.lines.length && (
              <li className="px-6 py-3 text-center text-lg text-slate-400">และอีก {qtyText(snap.lineCount - snap.lines.length)} รายการ</li>
            )}
          </ul>
        )}
      </section>
      <aside data-testid="display-total-panel" className="flex min-w-0 flex-col items-center justify-center gap-4 text-center border-t-2 border-slate-200 bg-slate-50 px-8 py-5 landscape:border-l-2 landscape:border-t-0 landscape:py-8">
        <div className="text-[clamp(22px,2.4vw,30px)] font-semibold text-slate-600">ยอดรวม</div>
        <div data-testid="display-total" className="break-all text-[clamp(48px,6.4vw,84px)] font-bold leading-none tabular-nums text-indigo-700">{baht(snap.total)}</div>
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-1 text-[clamp(18px,1.8vw,22px)] text-slate-600 tabular-nums">
          <span data-testid="display-count">{qtyText(snap.lineCount)} รายการ</span>
          {snap.discount > 0 && (
            <span data-testid="display-discount" className="font-semibold text-red-600">ส่วนลด {baht(snap.discount)}</span>
          )}
        </div>
        {snap.member && (
          <div data-testid="display-member" className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-5 py-4">
            <div className="text-[clamp(18px,1.8vw,22px)] text-slate-500">สมาชิก</div>
            <div className="break-words text-[clamp(22px,2.4vw,30px)] font-semibold">{snap.member.maskedName}</div>
            {snap.member.points !== null && (
              <div className="text-[clamp(17px,1.7vw,21px)] text-slate-600 tabular-nums">แต้มสะสม {qtyText(snap.member.points)}</div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
