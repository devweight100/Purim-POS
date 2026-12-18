'use client';

import { useBangkokClock, useDrift } from './use-drift';

/** No customer: dark screen, shop logo + name, welcome, Bangkok clock. Drifts a few pixels every few minutes. */
export function IdleView({ storeName }: { storeName: string }) {
  const drift = useDrift();
  const { time, date } = useBangkokClock();
  return (
    <div data-testid="display-idle" className="flex h-full w-full items-center justify-center bg-slate-900 px-8 text-center text-white">
      <div className="flex flex-col items-center gap-6 transition-transform duration-[2000ms]" style={drift}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/app-icon/512" alt="" className="size-[clamp(120px,16vw,200px)] rounded-[28%] bg-white" />
        {storeName && <div className="break-words text-[clamp(38px,5vw,64px)] font-bold">{storeName}</div>}
        <div className="text-[clamp(26px,3vw,40px)] text-slate-300">ยินดีต้อนรับ</div>
        <div className="mt-4 flex flex-col items-center gap-1 tabular-nums">
          <div data-testid="display-clock" className="text-[clamp(44px,5.6vw,72px)] font-semibold leading-none">{time}</div>
          <div className="text-[clamp(18px,2vw,26px)] text-slate-400">{date}</div>
        </div>
      </div>
    </div>
  );
}
