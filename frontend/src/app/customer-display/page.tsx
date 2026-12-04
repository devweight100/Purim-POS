'use client';

import { useEffect, useState } from 'react';
import type { DisplaySnapshot } from '@/lib/customer-display/protocol';
import { subscribeSnapshots } from '@/lib/customer-display/display-receiver';
import { IdleView } from '@/components/customer-display/IdleView';
import { CartView } from '@/components/customer-display/CartView';
import { PaymentView } from '@/components/customer-display/PaymentView';
import { ThanksView } from '@/components/customer-display/ThanksView';

/** Renders whatever snapshot the cashier page last published (docs/android-dual-screen-pos.md). Before the first one: idle. */
export default function CustomerDisplayPage() {
  const [snap, setSnap] = useState<DisplaySnapshot | null>(null);
  useEffect(() => subscribeSnapshots(setSnap), []);

  const mode = snap?.mode ?? 'idle';
  return (
    <main data-testid="display-root" data-mode={mode} className="h-full w-full">
      {!snap || mode === 'idle' ? (
        <IdleView storeName={snap?.storeName ?? ''} ads={snap?.ads ?? null} />
      ) : mode === 'cart' ? (
        <CartView snap={snap} />
      ) : mode === 'payment' ? (
        <PaymentView snap={snap} />
      ) : (
        <ThanksView storeName={snap.storeName} />
      )}
    </main>
  );
}
