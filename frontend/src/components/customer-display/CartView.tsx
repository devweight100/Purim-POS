'use client';

import type { DisplaySnapshot } from '@shared/customer-display';
import { baht, qtyText } from './format';
import { StoreHeader } from './StoreHeader';

/**
 * Scanning (owner 2026-12-20): lines on the left (newest on top, it flashes), the product scanned last large on the
 * right, the total as a big number across the bottom. Portrait: the lines, the product under them, the total at the bottom.
 * Nothing scrolls except the list.
 */
export function CartView({ snap }: { snap: DisplaySnapshot }) {
  const newest = snap.lines[0]?.key;
  const f = snap.featured;
  return (
    <div
      data-testid="display-cart"
      className="grid h-full w-full grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,34%)_auto] [grid-template-areas:'lines'_'featured'_'total'] landscape:grid-cols-[minmax(0,1fr)_minmax(0,40%)] landscape:grid-rows-[minmax(0,1fr)_auto] landscape:[grid-template-areas:'lines_featured'_'total_total']"
    >
      <section className="flex min-h-0 min-w-0 flex-col bg-white [grid-area:lines]">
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

      <section
        data-testid="display-featured"
        className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-3 border-t-2 border-slate-200 bg-sky-50 p-5 [grid-area:featured] landscape:border-t-0 landscape:border-l-2 landscape:p-8"
      >
        {f && (
          <>
            {f.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={f.imageUrl}
                data-testid="display-featured-image"
                src={f.imageUrl}
                alt={f.name}
                className="min-h-0 w-full flex-1 animate-[display-pop_0.35s_ease-out] rounded-3xl bg-white object-contain"
              />
            ) : (
              <div data-testid="display-featured-noimage" className="flex min-h-0 w-full flex-1 items-center justify-center rounded-3xl border-4 border-dashed border-sky-200 bg-white text-[clamp(20px,2.2vw,28px)] text-slate-400">
                ไม่มีรูปสินค้า
              </div>
            )}
            <div data-testid="display-featured-name" className="line-clamp-2 w-full shrink-0 break-words text-center text-[clamp(22px,2.4vw,32px)] font-bold leading-snug [overflow-wrap:anywhere]">
              {f.name}
            </div>
          </>
        )}
      </section>

      <footer
        data-testid="display-total-panel"
        className="flex min-w-0 flex-wrap items-center justify-between gap-x-8 gap-y-2 border-t-4 border-amber-400 bg-amber-50 px-8 py-4 [grid-area:total]"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-[clamp(18px,1.8vw,24px)] text-slate-600 tabular-nums">
            <span data-testid="display-count">{qtyText(snap.lineCount)} รายการ</span>
            {snap.discount > 0 && (
              <span data-testid="display-discount" className="font-semibold text-red-600">ส่วนลด {baht(snap.discount)}</span>
            )}
          </div>
          {snap.member && (
            <div data-testid="display-member" className="flex flex-wrap items-baseline gap-x-3 text-[clamp(18px,1.8vw,24px)]">
              <span className="text-slate-500">สมาชิก</span>
              <span className="break-words font-semibold">{snap.member.maskedName}</span>
              {snap.member.points !== null && <span className="text-slate-600 tabular-nums">แต้มสะสม {qtyText(snap.member.points)}</span>}
            </div>
          )}
        </div>
        <div className="ml-auto flex min-w-0 items-baseline gap-4">
          <span className="text-[clamp(24px,2.8vw,36px)] font-semibold text-slate-600">ยอดรวม</span>
          <span data-testid="display-total" className="break-all text-[clamp(64px,9vw,128px)] font-bold leading-none tabular-nums text-sky-700">{baht(snap.total)}</span>
        </div>
      </footer>
    </div>
  );
}
