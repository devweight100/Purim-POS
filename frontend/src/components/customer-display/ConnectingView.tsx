'use client';

/** Before the first state arrives, or the server cannot be reached at all. Retries by itself. */
export function ConnectingView({ offline }: { offline: boolean }) {
  return (
    <div data-testid="display-connecting" className="flex h-full w-full flex-col items-center justify-center gap-4 bg-slate-900 px-8 text-center text-white">
      <div className="size-14 animate-spin rounded-full border-4 border-slate-600 border-t-white" />
      <div className="text-[clamp(24px,2.8vw,36px)] font-semibold">{offline ? 'ติดต่อเครื่องแม่ไม่ได้' : 'กำลังเชื่อมต่อเครื่องแม่…'}</div>
      {offline && <div className="text-[clamp(18px,2vw,24px)] text-slate-400">กำลังลองใหม่อัตโนมัติ ตรวจสอบ Wi-Fi และเครื่องแม่</div>}
    </div>
  );
}
