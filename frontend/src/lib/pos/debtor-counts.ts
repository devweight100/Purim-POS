'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { getApiBaseUrl, getAuthToken } from '@/lib/api';

export interface DebtorSummaryCounts {
  customerCount: number;
  billCount: number;
  totalOutstanding: number;
  overdueCustomerCount: number;
  overdueBillCount: number;
  overdueAmount: number;
}

interface DebtorCountsState {
  counts: DebtorSummaryCounts | null;
  refresh: () => Promise<DebtorSummaryCounts | null>;
}

/**
 * Counts behind the POS "ลูกหนี้" button badge (how many customers currently owe money).
 * Uses a quiet fetch (no global offline banner / forbidden toast) so passive badge checks
 * never disturb offline POS selling, and refreshes when the browser comes back online.
 */
export const useDebtorCounts = create<DebtorCountsState>()((set) => ({
  counts: null,
  refresh: async () => {
    if (typeof window === 'undefined') return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    const token = getAuthToken();
    if (!token) return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${getApiBaseUrl()}/debts/credit-summary`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const counts = (await res.json()) as DebtorSummaryCounts | null;
      if (counts && typeof counts.customerCount === 'number') {
        set({ counts });
        return counts;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  },
}));

export function usePosDebtorCounts(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void useDebtorCounts.getState().refresh();
      }, 250);
    };
    const onRealtime = (e: Event) => {
      const entity = (e as CustomEvent<{ entity?: string }>).detail?.entity;
      if (!entity || entity === 'order' || entity === 'debt' || entity === 'customer') {
        soon();
      }
    };
    void useDebtorCounts.getState().refresh();
    const poll = setInterval(() => {
      if (!document.hidden) void useDebtorCounts.getState().refresh();
    }, 60_000);
    window.addEventListener('purim:realtime', onRealtime);
    window.addEventListener('online', soon);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('purim:realtime', onRealtime);
      window.removeEventListener('online', soon);
    };
  }, [enabled]);
}
