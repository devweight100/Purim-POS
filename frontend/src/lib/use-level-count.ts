'use client';

import { useSyncExternalStore } from 'react';
import { visibleLevels, type PriceLevel } from '@shared/price-level';
import { loadStoreSettings } from '@/lib/store-settings-storage';

/**
 * The price levels the screens show (ตั้งค่า > การขายและใบเสร็จ > จำนวนระดับราคา, owner 2026-12-17): ราคา 1..count.
 * Read from the store settings mirror (ClientDbSync keeps it fresh, also on the realtime "settings" event), so it
 * works on every back-office page and on the POS offline. Prices at hidden levels are kept, only not shown.
 */
const subscribe = (l: () => void) => {
  window.addEventListener('purim:store-settings', l);
  window.addEventListener('storage', l);
  return () => {
    window.removeEventListener('purim:store-settings', l);
    window.removeEventListener('storage', l);
  };
};
const count = () => loadStoreSettings().priceLevelCount ?? 5;
const ALL: Record<number, PriceLevel[]> = { 1: visibleLevels(1), 2: visibleLevels(2), 3: visibleLevels(3), 4: visibleLevels(4), 5: visibleLevels(5) };

/** ราคา 1..count, the same array object for the same count (safe as a hook dependency). */
export function useVisibleLevels(): PriceLevel[] {
  const n = useSyncExternalStore(subscribe, count, () => 5);
  return ALL[n] ?? ALL[5];
}
