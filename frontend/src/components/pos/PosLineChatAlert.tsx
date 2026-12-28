'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { useAuthStore } from '@/lib/store/auth-store';
import { hasPermission } from '@/lib/permissions';
import { playChime } from '@/lib/online-orders';
import { chatTimeText, hasNewChat, LINE_CHAT_REMIND_MS, useLineChats, type WaitingChats } from '@/lib/pos/line-chats';

/** LINE OA Manager chat on the web (the shop replies there or in the LINE OA app, as before). */
export const LINE_OA_CHAT_URL = 'https://chat.line.biz/';

/**
 * POS: a bar while customers' LINE OA chats wait for an answer (owner 2026-12-28: "ให้ POS เตือนแชตลูกค้า";
 * docs/pos-line-chat-alert.md).
 * - Rings when a message comes in, and again every 2 minutes while the bar is up.
 * - Shows how many customers wait and the newest message (name, preview, time).
 * - "ตอบแล้ว" (Alt+L) clears it on every POS; "เปิดแชต LINE OA" opens LINE OA Manager's chat.
 * Fresh from realtime "lineChat" events plus a slow poll.
 */
export function PosLineChatAlert() {
  const user = useAuthStore((s) => s.user);
  const allowed = !!user && hasPermission(user, 'POS_SELL');
  const data = useLineChats((s) => s.data);
  const last = useRef<WaitingChats | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const visible = allowed && !!data && data.count > 0;

  useEffect(() => {
    if (!allowed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const next = await useLineChats.getState().refresh();
      if (!next) return;
      if (hasNewChat(last.current, next)) playChime();
      last.current = next;
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void check(), 300);
    };
    const onEvent = (e: Event) => {
      if ((e as CustomEvent<{ entity?: string }>).detail?.entity === 'lineChat') soon();
    };
    soon();
    const poll = setInterval(() => void check(), 60_000);
    window.addEventListener('purim:realtime', onEvent);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('purim:realtime', onEvent);
    };
  }, [allowed]);

  // reminder chime + the "N นาทีที่แล้ว" text while the bar is up
  useEffect(() => {
    if (!visible) return;
    const ring = setInterval(playChime, LINE_CHAT_REMIND_MS);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(ring);
      clearInterval(tick);
    };
  }, [visible]);

  const answered = useCallback(() => {
    last.current = { count: 0, latestAt: null, chats: [] };
    void useLineChats.getState().markSeen().then(() => { last.current = useLineChats.getState().data; });
  }, []);

  // Alt+L = ตอบแล้ว from anywhere on the sales screen (not while a dialog is open)
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
      if (e.code !== 'KeyL' && e.key.toLowerCase() !== 'l') return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      answered();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, answered]);

  if (!visible || !data) return null;
  const first = data.chats[0];
  return (
    <div
      role="alert"
      data-testid="pos-line-chat-alert"
      className="shrink-0 bg-green-700 px-4 py-2 text-white flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20">
          <MessageCircle className="h-5 w-5 motion-safe:animate-bounce" aria-hidden />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="text-base font-extrabold" data-testid="pos-line-chat-count">
            ลูกค้าทักแชต LINE รอตอบ {data.count} คน
          </p>
          {first && (
            <p className="truncate text-sm font-semibold text-white/95" data-testid="pos-line-chat-first">
              {first.name}: {first.text} · {chatTimeText(first.at, now)}
              {data.count > 1 ? ` · และอีก ${data.count - 1} คน` : ''}
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <a
          href={LINE_OA_CHAT_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="pos-line-chat-open"
          className="flex h-10 items-center rounded-lg bg-white/15 px-3 text-sm font-bold hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          เปิดแชต LINE OA
        </a>
        <button
          type="button"
          data-testid="pos-line-chat-answered"
          onClick={answered}
          className="h-10 rounded-lg bg-white px-4 text-sm font-extrabold text-green-800 shadow-sm hover:bg-green-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          ตอบแล้ว <span className="font-semibold text-green-600">(Alt+L)</span>
        </button>
      </div>
    </div>
  );
}
