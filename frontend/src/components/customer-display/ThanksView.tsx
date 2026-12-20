'use client';

import type { DisplaySnapshot } from '@shared/customer-display';
import { baht } from './format';
import { RainbowBar } from './RainbowBar';

/** 10 s after a sale (DISPLAY_THANKS_MS): thank you, the points the member earned, the change for cash. */
export function ThanksView({ snap }: { snap: DisplaySnapshot }) {
  const change = snap.payment?.method === 'CASH' && snap.payment.change > 0 ? snap.payment.change : null;
  return (
    <div data-testid="display-thanks" className="relative flex h-full w-full flex-col items-center justify-center gap-6 bg-gradient-to-br from-green-50 via-white to-amber-50 px-8 text-center text-slate-900">
      <RainbowBar className="absolute inset-x-0 top-0" />
      <div className="text-[clamp(52px,7vw,96px)] font-bold text-green-600">ขอบคุณที่อุดหนุน</div>
      {snap.pointsEarned !== null && snap.member && (
        <div data-testid="display-thanks-points" className="rounded-2xl bg-amber-100 px-6 py-3 text-[clamp(26px,3vw,40px)] font-semibold tabular-nums text-slate-900">
          {snap.member.maskedName} ได้รับ <span className="text-amber-600">+{snap.pointsEarned.toLocaleString('th-TH')}</span> แต้ม
        </div>
      )}
      {change !== null && (
        <div data-testid="display-thanks-change" className="rounded-3xl border-4 border-sky-400 bg-white px-10 py-5 text-[clamp(36px,5vw,72px)] font-bold tabular-nums shadow-lg">
          เงินทอน <span className="text-sky-700">{baht(change)}</span>
        </div>
      )}
      {snap.storeName && <div className="break-words text-[clamp(22px,2.6vw,34px)] text-slate-500">{snap.storeName}</div>}
    </div>
  );
}
