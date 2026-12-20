'use client';

import type { DisplayPayment, DisplaySnapshot } from '@shared/customer-display';
import { baht } from './format';
import { QrCode } from './QrCode';

type Transfer = Extract<NonNullable<DisplayPayment>, { method: 'QR' | 'SPLIT' }>;

const amountClass = 'break-all font-bold leading-none tabular-nums';

function Row({ label, value, strong, testId }: { label: string; value: string; strong?: boolean; testId?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1" data-testid={testId}>
      <span className={strong ? 'text-[clamp(24px,2.8vw,36px)] font-semibold' : 'text-[clamp(22px,2.4vw,30px)] text-slate-300'}>{label}</span>
      <span className={`${amountClass} ${strong ? 'text-[clamp(44px,6vw,80px)]' : 'text-[clamp(32px,4vw,52px)] font-semibold'}`}>{value}</span>
    </div>
  );
}

function TransferView({ p, token, qrHidden }: { p: Transfer; token: string | null; qrHidden: boolean }) {
  const amount = p.method === 'QR' ? p.amount : p.qrAmount;
  const hasQr = Boolean(p.qrPayload || p.qrImageUrl);
  const bankText = !hasQr && Boolean(p.accountNumber) && !qrHidden;
  return (
    <div className="grid h-full w-full grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-6 p-8 landscape:grid-cols-[minmax(0,46%)_minmax(0,1fr)] landscape:grid-rows-1 landscape:gap-10">
      <div className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-4">
        {bankText ? (
          // the account has no QR at all: show where to transfer as text (bank, number, name)
          <div data-testid="display-bank-text" className="flex w-full max-w-[min(100%,72vh)] flex-col gap-3 rounded-3xl bg-white p-8 text-slate-900">
            <div className="text-[clamp(20px,2.2vw,28px)] text-slate-500">โอนเข้าบัญชี</div>
            {p.bankName && <div data-testid="display-bank-name" className="break-words text-[clamp(26px,3vw,40px)] font-bold">{p.bankName}</div>}
            <div data-testid="display-account-number" className="break-all font-bold leading-tight tracking-wide tabular-nums text-[clamp(40px,5.2vw,72px)]">{p.accountNumber}</div>
            {p.accountName && <div className="break-words text-[clamp(22px,2.4vw,30px)]">{p.accountName}</div>}
          </div>
        ) : hasQr && !qrHidden ? (
          <>
            <QrCode payload={p.qrPayload} imageUrl={p.qrImageUrl} token={token} className="aspect-square w-full max-w-[min(100%,62vh)] rounded-3xl p-4" />
            <div className="text-[clamp(20px,2.2vw,28px)] text-slate-300">{p.qrPayload ? 'สแกนจ่ายด้วยแอปธนาคาร (พร้อมเพย์)' : 'สแกนแล้วใส่ยอดตามที่แสดง'}</div>
          </>
        ) : (
          <div data-testid="display-qr-hidden" className="flex aspect-square w-full max-w-[min(100%,56vh)] items-center justify-center rounded-3xl border-4 border-dashed border-slate-600 p-8 text-center text-[clamp(24px,2.8vw,36px)] font-semibold text-slate-200">
            กรุณาสแกน QR ที่จอพนักงาน
          </div>
        )}
      </div>
      <div data-testid="display-amount-panel" className="flex min-w-0 flex-col items-center justify-center gap-5 text-center">
        <div className="text-[clamp(26px,3vw,40px)] font-bold">ชำระด้วยการโอน / QR</div>
        {p.method === 'SPLIT' ? (
          <div data-testid="display-split" className="flex w-full flex-col gap-4 text-left">
            <Row label="ยอดรวม" value={baht(p.total)} />
            <Row label="เงินสด" value={baht(p.cash)} />
            <Row label="โอน" value={baht(p.qrAmount)} strong />
          </div>
        ) : (
          <>
            <div className="text-[clamp(22px,2.4vw,30px)] text-slate-300">ยอดที่ต้องชำระ</div>
            <div data-testid="display-qr-amount" className={`${amountClass} text-[clamp(56px,7.5vw,104px)]`}>{baht(amount)}</div>
          </>
        )}
        {p.accountName && !bankText && <div className="break-words text-[clamp(20px,2.2vw,28px)] text-slate-300">ชื่อบัญชี: {p.accountName}</div>}
      </div>
    </div>
  );
}

/**
 * Paying: the PromptPay QR (large, with the amount) for transfers; total / received / change for cash.
 * `qrHidden`: the display lost the server for a while, so a QR that may be stale is not shown.
 */
export function PaymentView({ snap, token, qrHidden }: { snap: DisplaySnapshot; token: string | null; qrHidden: boolean }) {
  const p = snap.payment;
  return (
    <div data-testid="display-payment" className="flex h-full w-full items-center justify-center bg-slate-900 text-white">
      {p && p.method === 'CASH' ? (
        <div data-testid="display-cash" className="flex w-full max-w-5xl flex-col gap-8 px-10">
          <Row label="ยอดที่ต้องชำระ" value={baht(p.total)} strong />
          <Row label="รับเงิน" value={baht(p.received)} />
          <Row label="เงินทอน" value={baht(p.change)} strong testId="display-change" />
        </div>
      ) : p ? (
        <TransferView p={p} token={token} qrHidden={qrHidden} />
      ) : (
        <div className="w-full max-w-5xl px-10">
          <Row label="ยอดที่ต้องชำระ" value={baht(snap.total)} strong />
        </div>
      )}
    </div>
  );
}
