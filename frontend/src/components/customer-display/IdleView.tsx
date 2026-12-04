'use client';

import type { DisplayAds } from '@/lib/customer-display/protocol';
import { AdPlayer } from './AdPlayer';

/** Nothing on the bill: the ad loop full screen, or the store name when there are no ads. */
export function IdleView({ storeName, ads }: { storeName: string; ads: DisplayAds | null }) {
  const items = ads?.items ?? [];
  const storeNameView = <div className="px-8 text-center text-6xl font-bold break-words">{storeName}</div>;
  return (
    <div data-testid="display-idle" className="relative flex h-full w-full items-center justify-center bg-slate-900 text-white">
      <AdPlayer items={items} className="absolute inset-0" fit="cover" fallback={storeNameView} />
    </div>
  );
}
