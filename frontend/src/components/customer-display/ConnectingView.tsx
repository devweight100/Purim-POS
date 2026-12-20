'use client';

import { RainbowBar } from './RainbowBar';

/** Before the first state arrives, or the server cannot be reached at all. Retries by itself. */
export function ConnectingView({ offline }: { offline: boolean }) {
  return (
    <div data-testid="display-connecting" className="relative flex h-full w-full flex-col items-center justify-center gap-4 bg-gradient-to-br from-amber-50 via-white to-sky-50 px-8 text-center text-slate-900">
      <RainbowBar className="absolute inset-x-0 top-0" />
      <div className="size-14 animate-spin rounded-full border-4 border-sky-100 border-t-sky-500" />
      <div className="text-[clamp(24px,2.8vw,36px)] font-semibold">{offline ? 'ติดต่อเครื่องแม่ไม่ได้' : 'กำลังเชื่อมต่อเครื่องแม่…'}</div>
      {offline && <div className="text-[clamp(18px,2vw,24px)] text-slate-600">กำลังลองใหม่อัตโนมัติ ตรวจสอบ Wi-Fi และเครื่องแม่</div>}
    </div>
  );
}
