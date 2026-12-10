'use client';

import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { shopFetch, type ShopMe } from '@/lib/shop/shop-api';
import { useShopSession } from '@/lib/shop/shop-store';
import { btn } from '@/components/shop/ShopShell';

interface JoinPreview {
  storeName: string;
  memberName: string;
  state: 'ready' | 'already' | 'used' | 'move';
  currentMember: string | null;
  expiresAt: string;
}

/**
 * The counter "ผูก LINE" QR (docs/line-link-qr.md): staff open a QR for one member, the customer scans it with LINE,
 * this page shows which member it is and links this LINE account on one tap. Works while the shop takes no orders.
 */
export default function ShopJoinPage() {
  return (
    <Suspense fallback={null}>
      <Join />
    </Suspense>
  );
}

function Join() {
  const token = useSearchParams().get('t') || '';
  const { joinOnly, setMe } = useShopSession();
  const [preview, setPreview] = useState<JoinPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    shopFetch<JoinPreview>(`/join?t=${encodeURIComponent(token)}`).then(
      (p) => live && setPreview(p),
      (e) => live && setErr(e instanceof Error ? e.message : 'เปิด QR ไม่สำเร็จ'),
    );
    return () => {
      live = false;
    };
  }, [token]);

  const confirm = async () => {
    setErr(null);
    setBusy(true);
    try {
      const me = await shopFetch<ShopMe>('/join', { method: 'POST', body: { t: token } });
      setMe(me);
      setDone(me.member?.name || preview?.memberName || '');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'ผูกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const linkedName = done ?? (preview?.state === 'already' ? preview.memberName : null);
  if (linkedName !== null) {
    return (
      <div className="space-y-4 py-6 text-center" data-testid="shop-join-done" role="status">
        <p className="text-5xl" aria-hidden>
          ✅
        </p>
        <p className="text-2xl font-bold">ผูก LINE กับร้านเรียบร้อย</p>
        <p className="text-xl">
          สมาชิก <b>{linkedName}</b>
        </p>
        <p className="text-lg text-slate-700">ต่อไปร้านจะส่งรูปบิลและรายละเอียดการชำระเงินมาทาง LINE นี้</p>
        {joinOnly ? (
          <p className="text-lg font-semibold text-slate-700">ปิดหน้านี้ได้เลย</p>
        ) : (
          <Link href="/shop" className={`${btn.primary} w-full`}>
            ไปเลือกซื้อสินค้า
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 py-4" data-testid="shop-join">
      <h1 className="text-2xl font-bold">ผูก LINE กับร้าน</h1>
      {!preview && !err && <p className="text-xl text-slate-700">กำลังตรวจ QR…</p>}
      {preview && (
        <>
          <div className="rounded-2xl border-2 border-emerald-600 bg-white p-4 text-center">
            <p className="text-lg text-slate-700">{preview.storeName}</p>
            <p className="mt-1 text-lg">ผูกบัญชี LINE นี้กับสมาชิก</p>
            <p className="text-2xl font-extrabold" data-testid="shop-join-member">
              {preview.memberName}
            </p>
          </div>
          {preview.state === 'move' && (
            <p className="rounded-2xl bg-amber-50 p-3 text-lg font-semibold text-amber-900" role="note">
              บัญชี LINE นี้ผูกกับสมาชิก {preview.currentMember} อยู่ ถ้ากดยืนยันจะย้ายมาผูกกับ {preview.memberName} แทน
            </p>
          )}
          {preview.state === 'used' ? (
            <p className="rounded-2xl bg-red-50 p-3 text-lg font-bold text-red-800" role="alert">
              QR นี้ใช้ผูกบัญชี LINE อื่นไปแล้ว ขอให้ร้านเปิด QR ใหม่
            </p>
          ) : (
            <>
              <p className="text-lg text-slate-700">ร้านจะส่งรูปบิลและรายละเอียดการชำระเงินมาทาง LINE นี้</p>
              <button type="button" className={`${btn.primary} w-full`} disabled={busy} onClick={() => void confirm()} data-testid="shop-join-confirm">
                ยืนยันผูก LINE
              </button>
            </>
          )}
        </>
      )}
      {err && (
        <p role="alert" className="rounded-2xl bg-red-50 p-3 text-lg font-bold text-red-800">
          {err}
        </p>
      )}
    </div>
  );
}
