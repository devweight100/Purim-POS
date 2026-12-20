'use client';

import type { DisplaySnapshot } from '@shared/customer-display';
import { baht } from './format';

/** 10 s after a sale (DISPLAY_THANKS_MS): thank you, the points the member earned, the change for cash. */
export function ThanksView({ snap }: { snap: DisplaySnapshot }) {
  const change = snap.payment?.method === 'CASH' && snap.payment.change > 0 ? snap.payment.change : null;
  return (
    <div data-testid="display-thanks" className="flex h-full w-full flex-col items-center justify-center gap-6 bg-emerald-700 px-8 text-center text-white">
      <div className="text-[clamp(52px,7vw,96px)] font-bold">ขอบคุณที่อุดหนุน</div>
      {snap.pointsEarned !== null && snap.member && (
        <div data-testid="display-thanks-points" className="rounded-2xl bg-white/15 px-6 py-3 text-[clamp(26px,3vw,40px)] font-semibold tabular-nums">
          {snap.member.maskedName} ได้รับ <span className="text-amber-300">+{snap.pointsEarned.toLocaleString('th-TH')}</span> แต้ม
        </div>
      )}
      {change !== null && (
        <div data-testid="display-thanks-change" className="text-[clamp(30px,3.6vw,48px)] font-semibold tabular-nums">เงินทอน {baht(change)}</div>
      )}
      {snap.storeName && <div className="break-words text-[clamp(22px,2.6vw,34px)] text-emerald-100">{snap.storeName}</div>}
    </div>
  );
}
