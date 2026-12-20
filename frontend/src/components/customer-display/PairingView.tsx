'use client';

import { RainbowBar } from './RainbowBar';

/** Not paired yet: the 6-digit code the cashier types on the till. */
export function PairingView({ code, error }: { code: string | null; error: string | null }) {
  const shown = code ? `${code.slice(0, 3)} ${code.slice(3)}` : '··· ···';
  return (
    <div data-testid="display-pairing" className="relative flex h-full w-full flex-col items-center justify-center gap-8 bg-gradient-to-br from-amber-50 via-white to-sky-50 px-8 text-center text-slate-900">
      <RainbowBar className="absolute inset-x-0 top-0" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/app-icon/192" alt="" className="size-20 rounded-2xl bg-white shadow-md" />
      <div className="text-[clamp(28px,3.4vw,44px)] font-bold">จับคู่จอลูกค้ากับเครื่องขาย</div>
      <div data-testid="display-pair-code" className="rounded-3xl border-4 border-sky-400 bg-white px-10 py-6 shadow-lg text-[clamp(64px,10vw,128px)] font-bold leading-none tracking-[0.12em] text-slate-900 tabular-nums">
        {shown}
      </div>
      <ol className="max-w-3xl list-decimal space-y-2 pl-8 text-left text-[clamp(20px,2.2vw,28px)] text-slate-700">
        <li>ที่เครื่องขาย (หน้าขาย) กดปุ่ม <b className="text-sky-700">จอลูกค้า</b> (รูปแท็บเล็ต)</li>
        <li>พิมพ์รหัส 6 หลักนี้ แล้วกด Enter</li>
      </ol>
      <div className="text-[clamp(16px,1.8vw,22px)] text-slate-500">รหัสเปลี่ยนใหม่ทุก 10 นาที</div>
      {error && <div className="text-[clamp(18px,2vw,24px)] font-semibold text-red-600">{error}</div>}
    </div>
  );
}
