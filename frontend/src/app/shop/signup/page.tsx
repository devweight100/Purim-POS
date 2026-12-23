'use client';

import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { shopFetch, type ShopMe } from '@/lib/shop/shop-api';
import { useShopSession } from '@/lib/shop/shop-store';
import { btn } from '@/components/shop/ShopShell';

interface SignupPreview {
  storeName: string;
  state: 'ready' | 'member' | 'used';
  memberName: string | null;
  displayName: string | null;
  expiresAt: string;
}

interface SignupAnswer {
  state: 'member' | 'pending';
  name: string;
  me: ShopMe;
}

const field = 'mt-1 block h-14 w-full rounded-2xl border-2 border-slate-500 bg-white px-4 text-2xl focus:border-emerald-700 focus:outline-none';

/**
 * The counter "สมัครสมาชิก" QR (docs/line-link-qr.md, owner 2026-12-23): a walk-in with no member record scans it
 * with LINE, types name + phone, and is a member linked to this LINE account at once. A phone already on a member
 * goes to the shop for a check instead (anyone can type a number). Works while the shop takes no orders.
 */
export default function ShopSignupPage() {
  return (
    <Suspense fallback={null}>
      <Signup />
    </Suspense>
  );
}

function Signup() {
  const token = useSearchParams().get('t') || '';
  const { joinOnly, setMe } = useShopSession();
  const [preview, setPreview] = useState<SignupPreview | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SignupAnswer | null>(null);

  useEffect(() => {
    let live = true;
    shopFetch<SignupPreview>(`/signup?t=${encodeURIComponent(token)}`).then(
      (p) => {
        if (!live) return;
        setPreview(p);
        setName((n) => n || p.displayName || '');
      },
      (e) => live && setErr(e instanceof Error ? e.message : 'เปิด QR ไม่สำเร็จ'),
    );
    return () => {
      live = false;
    };
  }, [token]);

  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      const r = await shopFetch<SignupAnswer>('/signup', { method: 'POST', body: { t: token, name, phone } });
      setMe(r.me);
      setDone(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'สมัครไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const closeHint = joinOnly ? (
    <p className="text-lg font-semibold text-slate-700">ปิดหน้านี้ได้เลย</p>
  ) : (
    <Link href="/shop" className={`${btn.primary} w-full`}>
      ไปเลือกซื้อสินค้า
    </Link>
  );

  if (done?.state === 'pending') {
    return (
      <div className="space-y-4 py-6 text-center" data-testid="shop-signup-pending" role="status">
        <p className="text-2xl font-bold">ส่งข้อมูลให้ร้านแล้ว</p>
        <p className="text-lg text-slate-700">เบอร์นี้มีในระบบสมาชิกของร้านอยู่แล้ว พนักงานจะตรวจแล้วผูก LINE นี้ให้ หรือแจ้งพนักงานที่เคาน์เตอร์ได้เลย</p>
        {closeHint}
      </div>
    );
  }

  const memberName = done?.state === 'member' ? done.name : preview?.state === 'member' ? preview.memberName : null;
  if (memberName) {
    return (
      <div className="space-y-4 py-6 text-center" data-testid="shop-signup-done" role="status">
        <p className="text-5xl" aria-hidden>
          ✅
        </p>
        <p className="text-2xl font-bold">{done ? 'สมัครสมาชิกเรียบร้อย' : 'คุณเป็นสมาชิกอยู่แล้ว'}</p>
        <p className="text-xl">
          สมาชิก <b>{memberName}</b>
        </p>
        <p className="text-lg text-slate-700">ต่อไปร้านจะส่งรูปบิลและรายละเอียดการชำระเงินมาทาง LINE นี้</p>
        {closeHint}
      </div>
    );
  }

  return (
    <div className="space-y-4 py-4" data-testid="shop-signup">
      <h1 className="text-2xl font-bold">สมัครสมาชิกด้วย LINE</h1>
      {!preview && !err && <p className="text-xl text-slate-700">กำลังตรวจ QR…</p>}
      {preview?.state === 'used' && (
        <p className="rounded-2xl bg-red-50 p-3 text-lg font-bold text-red-800" role="alert">
          QR นี้ใช้สมัครไปแล้ว ขอให้ร้านเปิด QR ใหม่
        </p>
      )}
      {preview?.state === 'ready' && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <p className="text-lg text-slate-700">{preview.storeName} · กรอกชื่อและเบอร์โทร แล้วกดสมัคร ร้านจะส่งรูปบิลมาทาง LINE นี้</p>
          <label className="block text-xl font-bold">
            ชื่อ (หรือชื่อร้าน)
            <input data-testid="shop-signup-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" className={field} />
          </label>
          <label className="block text-xl font-bold">
            เบอร์โทร
            <input
              data-testid="shop-signup-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={20}
              className={field}
            />
          </label>
          <button
            type="submit"
            className={`${btn.primary} w-full`}
            disabled={busy || name.trim().length < 2 || phone.replace(/\D/g, '').length < 9}
            data-testid="shop-signup-submit"
          >
            สมัครสมาชิก
          </button>
        </form>
      )}
      {err && (
        <p role="alert" className="rounded-2xl bg-red-50 p-3 text-lg font-bold text-red-800">
          {err}
        </p>
      )}
    </div>
  );
}
