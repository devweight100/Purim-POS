'use client';

import { CheckCircle2 } from 'lucide-react';
import type { DisplayLineQr } from '@shared/customer-display';
import { RainbowBar } from './RainbowBar';
import { QrCode } from './QrCode';

/**
 * A LINE QR the cashier put on the customer screen (owner 2026-12-23), full screen over the cart / idle / thank-you
 * screen: the shop's add-friend QR, or one member's "ผูก LINE" QR (one scan: sign in with LINE, link to the member,
 * add the shop as a friend), or the "สมัครสมาชิก" QR for a walk-in (name + phone on the phone). A path link (/shop/join?t=…, test profile) opens on this server.
 */
export function LineQrView({ qr }: { qr: Exclude<DisplayLineQr, null> }) {
  const url = qr.url.startsWith('/') ? `${window.location.origin}${qr.url}` : qr.url;
  const linked = (qr.kind === 'link' && qr.state === 'linked') || (qr.kind === 'signup' && qr.state !== 'waiting');
  const title = qr.kind === 'friend' ? 'เพิ่มเพื่อนร้านเรา' : qr.kind === 'signup' ? 'สมัครสมาชิกด้วย LINE' : 'ผูกบัตรสมาชิกกับ LINE';
  return (
    <div
      data-testid="display-line-qr-view"
      data-kind={qr.kind}
      data-state={qr.kind === 'friend' ? undefined : qr.state}
      className="relative flex h-full w-full flex-col items-center justify-center gap-[3vh] overflow-hidden bg-gradient-to-br from-green-50 via-white to-sky-50 px-8 text-center text-slate-900"
    >
      <RainbowBar className="absolute inset-x-0 top-0" />
      <div className="flex items-center gap-3 text-[clamp(28px,3.6vw,48px)] font-bold">
        <span className="rounded-xl bg-[#06c755] px-3 py-0.5 text-white">LINE</span>
        <span>{title}</span>
      </div>
      {qr.kind === 'link' && <div data-testid="display-line-qr-member" className="text-[clamp(22px,2.6vw,34px)] font-semibold text-sky-700">สมาชิก {qr.maskedName}</div>}
      {linked ? (
        <div data-testid="display-line-linked" className="flex flex-col items-center gap-4 rounded-3xl border-4 border-green-500 bg-white px-[6vw] py-[5vh] shadow-lg">
          <CheckCircle2 className="size-[clamp(96px,12vw,160px)] text-green-600" aria-hidden />
          <div className="text-[clamp(32px,4vw,56px)] font-bold text-green-700">
            {qr.kind === 'signup' ? (qr.state === 'pending' ? 'ส่งข้อมูลให้ร้านแล้ว' : 'สมัครสมาชิกเรียบร้อย') : 'ผูก LINE เรียบร้อย'}
          </div>
          <div className="text-[clamp(18px,2vw,26px)] text-slate-600">
            {qr.kind === 'signup' && qr.state === 'pending' ? 'เบอร์นี้มีในระบบแล้ว พนักงานจะตรวจและผูกให้ ขอบคุณค่ะ' : 'ต่อไปร้านจะส่งบิลและข่าวสารทาง LINE ขอบคุณค่ะ'}
          </div>
        </div>
      ) : (
        <>
          <div className="rounded-3xl border-4 border-green-500 bg-white p-4 shadow-lg">
            <QrCode
              payload={url}
              imageUrl={null}
              token={null}
              testId="display-line-qr-code"
              label={qr.kind === 'friend' ? 'QR เพิ่มเพื่อน LINE' : qr.kind === 'signup' ? 'QR สมัครสมาชิกด้วย LINE' : 'QR ผูก LINE กับสมาชิก'}
              className="block size-[min(52vh,44vw)]"
            />
          </div>
          <div className="text-[clamp(18px,2.1vw,28px)] text-slate-700">
            {qr.kind === 'friend'
              ? 'สแกนด้วยกล้องมือถือหรือ LINE รับข่าวสาร โปรโมชัน และสั่งของทาง LINE'
              : qr.kind === 'signup'
              ? 'สแกนด้วยกล้องมือถือหรือ LINE แล้วกรอกชื่อและเบอร์โทร — สมัครสมาชิก ผูก LINE และเพิ่มเพื่อนร้านในครั้งเดียว'
              : 'สแกนด้วยกล้องมือถือหรือ LINE แล้วกด "ยืนยันผูก LINE" — สแกนครั้งเดียว ผูกสมาชิกและเพิ่มเพื่อนร้านพร้อมกัน'}
          </div>
        </>
      )}
    </div>
  );
}
