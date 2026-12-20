'use client';

import { RainbowBar } from './RainbowBar';
import { useBangkokClock, useDrift } from './use-drift';
import { QrCode } from './QrCode';

/**
 * No customer: bright screen in the logo's colours, shop logo + name, welcome, Bangkok clock, and the shop's LINE OA "add friend" QR when the
 * link is set (ตั้งค่า > ข้อมูลร้าน). Drifts a few pixels every few minutes.
 */
export function IdleView({ storeName, lineFriendUrl = null }: { storeName: string; lineFriendUrl?: string | null }) {
  const drift = useDrift();
  const { time, date } = useBangkokClock();
  return (
    <div data-testid="display-idle" className="relative flex h-full w-full items-center justify-center bg-gradient-to-br from-amber-50 via-white to-sky-50 px-8 text-center text-slate-900">
      <RainbowBar className="absolute inset-x-0 top-0" />
      <div className="flex flex-wrap items-center justify-center gap-x-[6vw] gap-y-6 transition-transform duration-[2000ms]" style={drift}>
      <div className="flex flex-col items-center gap-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/app-icon/512" alt="" className="size-[clamp(120px,16vw,200px)] rounded-[28%] bg-white shadow-lg" />
        {storeName && <div className="break-words text-[clamp(38px,5vw,64px)] font-bold">{storeName}</div>}
        <div className="text-[clamp(26px,3vw,40px)] font-semibold text-sky-600">ยินดีต้อนรับ</div>
        <div className="mt-4 flex flex-col items-center gap-1 tabular-nums">
          <div data-testid="display-clock" className="text-[clamp(44px,5.6vw,72px)] font-semibold leading-none">{time}</div>
          <div className="text-[clamp(18px,2vw,26px)] text-slate-500">{date}</div>
        </div>
      </div>
      {lineFriendUrl && (
        <div data-testid="display-line-friend" className="flex flex-col items-center gap-4">
          <div className="rounded-3xl border-4 border-green-500 bg-white p-4 shadow-lg">
            <QrCode payload={lineFriendUrl} imageUrl={null} token={null} testId="display-line-qr" label="QR เพิ่มเพื่อน LINE" className="block size-[clamp(180px,22vw,280px)]" />
          </div>
          <div className="flex items-center gap-2 text-[clamp(22px,2.4vw,32px)] font-bold">
            <span className="rounded-lg bg-[#06c755] px-2.5 py-0.5 text-white">LINE</span>
            <span>เพิ่มเพื่อนร้านเรา</span>
          </div>
          <div className="text-[clamp(16px,1.7vw,22px)] text-slate-600">รับข่าวสาร โปรโมชัน และสั่งของทาง LINE</div>
        </div>
      )}
      </div>
    </div>
  );
}
