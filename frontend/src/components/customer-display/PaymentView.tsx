'use client';

import { useMemo } from 'react';
import type { DisplayPayment, DisplaySnapshot } from '@/lib/customer-display/protocol';
import { qrModules, qrPath } from '@/lib/promptpay-qr';
import { baht } from '@/lib/customer-display/format';

type Transfer = Extract<DisplayPayment, { method: 'QR' | 'SPLIT' }>;

function QrCode({ payload, imageUrl }: { payload: string | null; imageUrl: string | null }) {
  const modules = useMemo(() => {
    if (!payload) return null;
    try { return qrModules(payload); } catch { return null; }
  }, [payload]);
  const box = 'aspect-square h-full max-h-[70vh] max-w-full rounded-2xl bg-white p-3';
  if (modules) {
    const quiet = 4;
    const n = modules.length + quiet * 2;
    return (
      <svg data-testid="display-qr" role="img" aria-label="QR พร้อมเพย์" viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className={box}>
        <rect width={n} height={n} fill="#ffffff" />
        <path d={qrPath(modules, quiet)} fill="#000000" />
      </svg>
    );
  }
  if (imageUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img data-testid="display-qr-image" src={imageUrl} alt="QR ชำระเงิน" className={`${box} object-contain`} />;
  }
  return <div className="text-3xl text-slate-300">กรุณาแจ้งพนักงาน</div>;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-6">
      <span className={strong ? 'text-4xl font-semibold' : 'text-3xl text-slate-300'}>{label}</span>
      <span className={`tabular-nums ${strong ? 'text-7xl font-bold' : 'text-5xl font-semibold'}`}>{value}</span>
    </div>
  );
}

function TransferView({ p }: { p: Transfer }) {
  const amount = p.method === 'QR' ? p.amount : p.qrAmount;
  return (
    <div className="flex h-full w-full flex-col gap-4 p-6">
      <h1 className="text-center text-4xl font-bold">ชำระด้วยการโอน / QR</h1>
      <div className="flex min-h-0 flex-1 items-center justify-center gap-10">
        <div className="flex h-full min-w-0 items-center justify-center"><QrCode payload={p.qrPayload} imageUrl={p.qrImageUrl} /></div>
        <div className="flex min-w-0 flex-col gap-4">
          {p.method === 'SPLIT' ? (
            <div data-testid="display-split" className="flex flex-col gap-3">
              <Row label="ยอดรวม" value={baht(p.total)} />
              <Row label="เงินสด" value={baht(p.cash)} />
              <Row label="โอน" value={baht(p.qrAmount)} strong />
            </div>
          ) : (
            <div data-testid="display-qr-amount" className="text-7xl font-bold tabular-nums">{baht(amount)}</div>
          )}
          {p.accountName && <div className="text-3xl text-slate-300 break-words">บัญชี: {p.accountName}</div>}
        </div>
      </div>
    </div>
  );
}

/** Payment in progress: QR (large, with the amount) for transfers, total / received / change for cash. */
export function PaymentView({ snap }: { snap: DisplaySnapshot }) {
  const p = snap.payment;
  return (
    <div data-testid="display-payment" className="flex h-full w-full items-center justify-center bg-slate-900 text-white">
      {p && p.method === 'CASH' ? (
        <div data-testid="display-cash" className="flex w-full max-w-4xl flex-col gap-8 px-10">
          <Row label="ยอดที่ต้องชำระ" value={baht(p.total)} strong />
          <Row label="รับเงิน" value={baht(p.received)} />
          <Row label="เงินทอน" value={baht(p.change)} strong />
        </div>
      ) : p ? (
        <TransferView p={p} />
      ) : (
        <Row label="ยอดรวม" value={baht(snap.total)} strong />
      )}
    </div>
  );
}
