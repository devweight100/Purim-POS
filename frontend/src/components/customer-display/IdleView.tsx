'use client';

import { useBangkokClock, useDrift } from './use-drift';
import { QrCode } from './QrCode';

/**
 * No customer: dark screen, shop logo + name, welcome, Bangkok clock, and the shop's LINE OA "add friend" QR when the
 * link is set (ตั้งค่า > ข้อมูลร้าน). Drifts a few pixels every few minutes.
 */
export function IdleView({ storeName, lineFriendUrl = null }: { storeName: string; lineFriendUrl?: string | null }) {
  const drift = useDrift();
  const { time, date } = useBangkokClock();
  return (
    <div data-testid="display-idle" className="flex h-full w-full items-center justify-center bg-slate-900 px-8 text-center text-white">
      <div className="flex flex-wrap items-center justify-center gap-x-[6vw] gap-y-6 transition-transform duration-[2000ms]" style={drift}>
      <div className="flex flex-col items-center gap-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/app-icon/512" alt="" className="size-[clamp(120px,16vw,200px)] rounded-[28%] bg-white" />
        {storeName && <div className="break-words text-[clamp(38px,5vw,64px)] font-bold">{storeName}</div>}
        <div className="text-[clamp(26px,3vw,40px)] text-slate-300">ยินดีต้อนรับ</div>
        <div className="mt-4 flex flex-col items-center gap-1 tabular-nums">
          <div data-testid="display-clock" className="text-[clamp(44px,5.6vw,72px)] font-semibold leading-none">{time}</div>
          <div className="text-[clamp(18px,2vw,26px)] text-slate-400">{date}</div>
        </div>
      </div>
      {lineFriendUrl && (
        <div data-testid="display-line-friend" className="flex flex-col items-center gap-4">
          <div className="rounded-3xl bg-white p-4">
            <QrCode payload={lineFriendUrl} imageUrl={null} token={null} testId="display-line-qr" label="QR เพิ่มเพื่อน LINE" className="block size-[clamp(180px,22vw,280px)]" />
          </div>
          <div className="flex items-center gap-2 text-[clamp(22px,2.4vw,32px)] font-bold">
            <span className="rounded-lg bg-[#06c755] px-2.5 py-0.5 text-white">LINE</span>
            <span>เพิ่มเพื่อนร้านเรา</span>
          </div>
          <div className="text-[clamp(16px,1.7vw,22px)] text-slate-300">รับข่าวสาร โปรโมชัน และสั่งของทาง LINE</div>
        </div>
      )}
      </div>
    </div>
  );
}
