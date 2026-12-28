'use client';

import { create } from 'zustand';
import { apiFetch } from '@/lib/api';

/** Customers' LINE OA chats waiting for an answer (GET /online-shop/line-chats/waiting; docs/pos-line-chat-alert.md). */
export interface WaitingChats {
  count: number;
  latestAt: string | null;
  chats: { lineUserId: string; name: string; text: string; at: string; waiting: number }[];
}

/** How often the POS chimes again while customers' chats wait (and nobody pressed "ตอบแล้ว"). */
export const LINE_CHAT_REMIND_MS = 2 * 60_000;

interface State {
  data: WaitingChats | null;
  refresh: () => Promise<WaitingChats | null>;
  /** "ตอบแล้ว": everything up to what is on screen (a message that came in meanwhile keeps waiting) */
  markSeen: () => Promise<void>;
}

export const useLineChats = create<State>()((set, get) => ({
  data: null,
  refresh: async () => {
    try {
      const data = await apiFetch<WaitingChats>('/online-shop/line-chats/waiting');
      set({ data });
      return data;
    } catch {
      return null;
    }
  },
  markSeen: async () => {
    const before = get().data?.latestAt;
    set({ data: { count: 0, latestAt: null, chats: [] } });
    try {
      await apiFetch('/online-shop/line-chats/seen', { method: 'POST', body: JSON.stringify(before ? { before } : {}) });
    } finally {
      await get().refresh();
    }
  },
}));

/** "เมื่อสักครู่" / "5 นาทีที่แล้ว" / "14:05" (older than an hour, Bangkok time). */
export function chatTimeText(at: string, now = Date.now()): string {
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms) || ms < 60_000) return 'เมื่อสักครู่';
  if (ms < 60 * 60_000) return `${Math.floor(ms / 60_000)} นาทีที่แล้ว`;
  return new Date(at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Bangkok' });
}

/** True when `next` has a message newer than `prev` (a new chat or a new message in one): ring. */
export function hasNewChat(prev: WaitingChats | null, next: WaitingChats | null): boolean {
  if (!next?.latestAt) return false;
  if (!prev) return false; // the first load only shows the bar; the reminder rings later
  return !prev.latestAt || Date.parse(next.latestAt) > Date.parse(prev.latestAt);
}
