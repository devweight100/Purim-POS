'use client';

import { useEffect, useState } from 'react';

const OFFSETS = [[0, 0], [14, -10], [-12, 12], [10, 14], [-14, -8]] as const;

/** A small position change every few minutes for screens that stay still for hours (burn-in care, shows it is alive). */
export function useDrift(everyMs = 4 * 60_000): { transform: string } {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % OFFSETS.length), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  const [x, y] = OFFSETS[i];
  return { transform: `translate(${x}px, ${y}px)` };
}

const timeFmt = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false });
const dateFmt = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** Bangkok time and date, refreshed every 15 s ('' before mount, so server and client render the same). */
export function useBangkokClock(): { time: string; date: string } {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const first = setTimeout(() => setNow(new Date()), 0);
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  return now ? { time: timeFmt.format(now), date: dateFmt.format(now) } : { time: '', date: '' };
}
