'use client';

import { useState } from 'react';
import { getCustomerDisplay } from '@/lib/electron-api';
import { thaiInt } from '@/lib/customer-display/format';
import type { DisplayMember } from '@/lib/customer-display/protocol';

const MAX_DIGITS = 15;
const KEY = 'flex min-h-16 items-center justify-center rounded-2xl text-3xl font-bold active:scale-95 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400';

/** What the customer sees about their member request (null = nothing to say). */
export function memberStatusText(m: DisplayMember): string | null {
  if (!m) return null;
  if ('pending' in m) return 'รอพนักงานยืนยัน';
  if ('notFound' in m) return 'ไม่พบสมาชิก กรุณาแจ้งพนักงาน';
  if ('rejected' in m) return 'พนักงานไม่ได้ยืนยัน';
  return `ใช้สมาชิกแล้ว: ${m.maskedName} · แต้มสะสม ${thaiInt(m.points)} แต้ม`;
}

/** Cart-mode only: member status line, the "enter my number" button and the on-screen digit pad. */
export function MemberKeypad({ member }: { member: DisplayMember }) {
  const [open, setOpen] = useState(false);
  const [digits, setDigits] = useState('');
  const status = memberStatusText(member);
  const pending = !!member && 'pending' in member;

  const close = () => { setOpen(false); setDigits(''); };
  const submit = () => {
    if (!digits) return;
    getCustomerDisplay()?.send({ v: 1, type: 'memberRequest', query: digits });
    close();
  };

  return (
    <div className="flex flex-col gap-2">
      {status && (
        <div data-testid="display-member-status" className="rounded-xl bg-indigo-50 px-4 py-2 text-xl font-semibold text-indigo-900 break-words">
          {status}
        </div>
      )}
      <button
        type="button"
        disabled={pending}
        onClick={() => setOpen(true)}
        className="min-h-16 rounded-2xl bg-indigo-600 px-4 text-2xl font-bold text-white active:bg-indigo-700 disabled:bg-slate-400 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400"
      >
        กดเบอร์สะสมแต้ม
      </button>
      {open && (
        <div role="dialog" aria-label="กดเบอร์สะสมแต้ม" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4">
          <div className="flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto rounded-3xl bg-white p-4">
            <div className="text-xl font-semibold text-slate-600">เบอร์โทรหรือรหัสสมาชิก</div>
            <div data-testid="keypad-value" className="min-h-16 rounded-2xl bg-slate-100 px-4 py-3 text-center text-4xl font-bold tabular-nums tracking-widest break-all">
              {digits}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button key={d} type="button" onClick={() => setDigits((v) => (v.length < MAX_DIGITS ? v + d : v))} className={`${KEY} bg-slate-200 text-slate-900`}>{d}</button>
              ))}
              <button type="button" onClick={() => setDigits((v) => v.slice(0, -1))} className={`${KEY} bg-amber-100 text-amber-900 !text-2xl`}>ลบ</button>
              <button type="button" onClick={() => setDigits((v) => (v.length < MAX_DIGITS ? v + '0' : v))} className={`${KEY} bg-slate-200 text-slate-900`}>0</button>
              <button type="button" disabled={!digits} onClick={submit} className={`${KEY} bg-emerald-700 text-white disabled:bg-slate-300 !text-2xl`}>ตกลง</button>
            </div>
            <button type="button" onClick={close} className={`${KEY} border-2 border-slate-700 bg-white text-slate-900 !text-2xl`}>ยกเลิก</button>
          </div>
        </div>
      )}
    </div>
  );
}
