'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { CheckCircle2, MessageCircle, RefreshCw, Store } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { qrPath } from '@/lib/promptpay-qr';
import { useDisplayLineQr } from '@/lib/customer-display/line-qr-store';
import { useTillDisplays } from '@/lib/customer-display/publisher';
import { closeLineLinkQr, useLineLinkQr, type LineLinkQrAnswer, type LineLinkQrRequest, type LinkedLine, type SignupStatus } from '@/lib/pos/line-link-qr';

const POLL_MS = 2000;

function QrSvg({ text }: { text: string }) {
  const modules = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
  }, [text]);
  const n = modules.length + 8;
  return (
    <svg role="img" aria-label="QR ผูก LINE" viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="h-full w-full bg-white">
      <rect width={n} height={n} fill="#ffffff" />
      <path d={qrPath(modules, 4)} fill="#000000" />
    </svg>
  );
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * "ผูก LINE" QR (docs/line-link-qr.md): the customer scans it with LINE and taps ยืนยัน on the phone; this window
 * sees the new account within 2 s. With `signup` it is the "สมัครสมาชิก" QR for a walk-in (name + phone on the phone). Enter = ส่งบิลต่อ / เสร็จ (or a new QR once expired), Esc = close.
 */
export function LineLinkQrDialog() {
  const req = useLineLinkQr((s) => s.req);
  const [seen, setSeen] = useState<LineLinkQrRequest | null>(null);
  const [qr, setQr] = useState<LineLinkQrAnswer | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<LinkedLine | null>(null);
  /** sign-up QR: what the customer did (member made / sent for approval) */
  const [signup, setSignup] = useState<Exclude<SignupStatus, { state: 'waiting' }> | null>(null);
  const [round, setRound] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const mainRef = useRef<HTMLButtonElement>(null);
  const onDisplay = useTillDisplays((s) => s.devices.some((d) => d.connected));

  // a new request starts clean (reset while rendering, not in an effect)
  if (req !== seen) {
    setSeen(req);
    setQr(null);
    setErr(null);
    setDone(null);
    setSignup(null);
  }

  useEffect(() => {
    if (!req) return;
    let live = true;
    const ask = req.signup
      ? apiFetch<Omit<LineLinkQrAnswer, 'linked' | 'customerName'>>('/online-shop/line-signup-qr', { method: 'POST' }).then((a) => ({ ...a, customerName: '', linked: [] }) as LineLinkQrAnswer)
      : apiFetch<LineLinkQrAnswer>(`/online-shop/customers/${encodeURIComponent(req.customerId)}/line-qr`, { method: 'POST' });
    ask.then(
      (a) => {
        if (!live) return;
        setQr(a);
        setErr(null);
        setNow(Date.now());
      },
      (e) => live && setErr(e instanceof Error ? e.message : 'เปิด QR ไม่สำเร็จ'),
    );
    return () => {
      live = false;
    };
  }, [req, round]);

  const expired = !!qr && new Date(qr.expiresAt).getTime() <= now;

  // watch for the new LINE account (and tick the countdown)
  useEffect(() => {
    if (!req || !qr || done) return;
    const before = new Set(qr.linked.map((l) => l.lineUserId));
    let live = true;
    const t = setInterval(() => {
      setNow(Date.now());
      if (req.signup) {
        if (!qr.nonce) return;
        apiFetch<SignupStatus>(`/online-shop/line-signup-qr/${encodeURIComponent(qr.nonce)}`).then(
          (st) => {
            if (!live || st.state === 'waiting') return;
            setSignup(st);
            setDone({ lineUserId: '', displayName: st.displayName, linkedAt: null });
            if (st.state === 'member' && st.customer) req.onSignedUp?.(st.customer);
          },
          () => undefined,
        );
        return;
      }
      apiFetch<LinkedLine[]>(`/online-shop/customers/${encodeURIComponent(req.customerId)}/line`).then(
        (list) => {
          const fresh = list.find((l) => !before.has(l.lineUserId));
          if (live && fresh) setDone(fresh);
        },
        () => undefined,
      );
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [req, qr, done]);

  // focus follows the main action: ส่งบิลต่อ / เสร็จ once linked, สร้าง QR ใหม่ once expired, else ปิด
  useEffect(() => {
    if (done || expired) mainRef.current?.focus();
  }, [done, expired]);

  const link = qr ? qr.url || `${window.location.origin}${qr.path}` : null;

  // the same QR on the customer display (owner 2026-12-23): the customer scans the iPad; "linked" once seen
  const mirrorUrl = qr && (!expired || done) ? qr.url || qr.path : null;
  const customerId = req?.customerId ?? null;
  const customerName = req?.customerName ?? '';
  const isSignup = !!req?.signup;
  const pending = signup?.state === 'pending';
  useEffect(() => {
    const set = useDisplayLineQr.getState().setLink;
    if (isSignup) set(mirrorUrl ? { customerId: '', customerName: '', url: mirrorUrl, linked: !!done && !pending, signup: true, pending } : null);
    else set(customerId && mirrorUrl ? { customerId, customerName, url: mirrorUrl, linked: !!done } : null);
  }, [isSignup, pending, customerId, customerName, mirrorUrl, done]);
  useEffect(() => () => useDisplayLineQr.getState().setLink(null), []);
  const finish = () => {
    const next = done ? req?.onLinked : undefined;
    closeLineLinkQr();
    next?.();
  };

  return (
    <Dialog open={!!req} onOpenChange={(o) => !o && closeLineLinkQr()}>
      <DialogContent
        data-testid="line-link-qr-dialog"
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto sm:max-w-md"
        initialFocus={() => mainRef.current ?? true}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-emerald-600" aria-hidden />
            {isSignup ? 'สมัครสมาชิกด้วย LINE' : `ผูก LINE ให้ ${req?.customerName ?? ''}`}
          </DialogTitle>
          <DialogDescription>
            {isSignup
              ? 'ให้ลูกค้าสแกน QR นี้ด้วยกล้องมือถือหรือ LINE แล้วกรอกชื่อและเบอร์โทรในมือถือ ได้สมาชิกราคาปกติ (ระดับ 1) ผูก LINE ทันที'
              : 'ให้ลูกค้าสแกน QR นี้ด้วยกล้องมือถือหรือ LINE แล้วกด "ยืนยันผูก LINE" ในมือถือ'}
          </DialogDescription>
        </DialogHeader>

        {signup?.state === 'pending' ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 p-5 text-center" role="status" data-testid="line-signup-pending">
            <p className="text-lg font-bold text-amber-900">เบอร์ {signup.phone} มีสมาชิกอยู่แล้ว</p>
            <p className="text-slate-700">
              ยังไม่ได้ผูก LINE ให้ (ใครก็พิมพ์เบอร์ได้) ส่งเป็นคำขอผูก LINE ชื่อที่กรอก <b>{signup.name}</b> ให้ผู้จัดการตรวจที่หน้าออเดอร์ออนไลน์ หรือเลือกสมาชิกในบิลแล้วกด &quot;ผูก LINE ให้สมาชิก&quot;
            </p>
          </div>
        ) : signup?.state === 'member' ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center" role="status" data-testid="line-signup-done">
            <CheckCircle2 className="h-12 w-12 text-emerald-600" aria-hidden />
            <p className="text-lg font-bold text-emerald-800">สมัครสมาชิกแล้ว</p>
            <p className="text-slate-700">
              <b data-testid="line-signup-name">{signup.customer?.name}</b> · เบอร์ {signup.customer?.phone} · LINE {signup.displayName || 'ของลูกค้า'}
            </p>
            {req?.onSignedUp && <p className="text-sm font-semibold text-emerald-800">ใส่สมาชิกนี้ในบิลแล้ว</p>}
          </div>
        ) : done ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center" role="status" data-testid="line-link-qr-done">
            <CheckCircle2 className="h-12 w-12 text-emerald-600" aria-hidden />
            <p className="text-lg font-bold text-emerald-800">ผูก LINE แล้ว</p>
            <p className="text-slate-700">
              บัญชี LINE <b>{done.displayName || 'ของลูกค้า'}</b> กับสมาชิก <b>{req?.customerName}</b>
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div
              className={`relative aspect-square w-[min(260px,calc(100dvh-20rem))] min-w-[160px] rounded-lg border border-slate-200 bg-white p-1 ${expired ? 'opacity-20' : ''}`}
              data-testid="line-link-qr"
              data-url={link ?? ''}
            >
              {link ? <QrSvg text={link} /> : <div className="flex h-full items-center justify-center text-sm text-slate-500">{err ? '' : 'กำลังสร้าง QR...'}</div>}
            </div>
            {qr && !expired && (
              <p className="text-sm text-slate-600" aria-live="polite">
                รอลูกค้าสแกน… QR ใช้ได้อีก <b data-testid="line-link-qr-countdown">{mmss(new Date(qr.expiresAt).getTime() - now)}</b> นาที · {isSignup ? '1 QR ต่อ 1 คน' : '1 QR ต่อ 1 บัญชี LINE'}
              </p>
            )}
            {expired && (
              <p className="text-sm font-semibold text-rose-700" role="alert">
                QR หมดอายุแล้ว กดสร้าง QR ใหม่
              </p>
            )}
            {qr && !qr.lineReady && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="note">
                ยังไม่ได้ตั้งค่า LINE Login (ตั้งค่า &gt; ร้านออนไลน์) QR นี้จึงเปิดได้เฉพาะเครื่องในร้าน ใช้ทดสอบเท่านั้น
              </p>
            )}
            {onDisplay && qr && !expired && (
              <p className="text-center text-sm font-semibold text-sky-700" data-testid="line-link-qr-on-display">
                QR นี้แสดงบนจอลูกค้า (ไอแพด) ด้วย ให้ลูกค้าสแกนที่จอได้เลย
              </p>
            )}
            <p className="text-center text-xs text-slate-500">ลูกค้าต้องเพิ่มเพื่อน LINE ของร้านไว้ด้วย จึงจะได้รับรูปบิล</p>
          </div>
        )}

        {err && (
          <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700" role="alert" data-testid="line-link-qr-error">
            {err}
          </p>
        )}

        <div className="flex shrink-0 flex-wrap justify-end gap-btn pt-1">
          {!done && req?.onShop && (
            <Button type="button" className="mr-auto bg-[#06C755] text-white hover:bg-[#05b14c]" onClick={() => { const go = req.onShop; closeLineLinkQr(); go?.(); }} data-testid="line-link-qr-shop">
              <Store className="h-4 w-4" aria-hidden />
              ส่งไปไลน์ร้านแทน
            </Button>
          )}
          {/* ปิด becomes ส่งบิลต่อ / เสร็จ on the SAME button: a focused button that is removed makes the dialog take the focus
              back one frame later, after the effect above, and Enter then does nothing */}
          <Button
            ref={done || !expired ? mainRef : undefined}
            type="button"
            variant={done ? 'default' : 'outline'}
            onClick={done ? finish : () => closeLineLinkQr()}
            data-testid={done ? 'line-link-qr-continue' : 'line-link-qr-close'}
          >
            {done ? (req?.onLinked && !isSignup ? req.continueLabel || 'ทำต่อ' : 'เสร็จ') : 'ปิด (Esc)'}
          </Button>
          {!done && (
            <Button ref={expired ? mainRef : undefined} type="button" variant={expired ? 'default' : 'outline'} onClick={() => setRound((r) => r + 1)} data-testid="line-link-qr-renew">
              <RefreshCw className="h-4 w-4" aria-hidden />
              สร้าง QR ใหม่
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
