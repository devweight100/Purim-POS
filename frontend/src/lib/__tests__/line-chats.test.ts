import { describe, expect, it } from 'vitest';
import { chatTimeText, hasNewChat, type WaitingChats } from '@/lib/pos/line-chats';

const w = (latestAt: string | null, count = latestAt ? 1 : 0): WaitingChats => ({ count, latestAt, chats: [] });

describe('POS LINE chat alert (docs/pos-line-chat-alert.md)', () => {
  it('rings for a newer message, not for the first load or the same state', () => {
    expect(hasNewChat(null, w('2026-12-28T01:00:00.000Z'))).toBe(false);
    expect(hasNewChat(w(null), w('2026-12-28T01:00:00.000Z'))).toBe(true);
    expect(hasNewChat(w('2026-12-28T01:00:00.000Z'), w('2026-12-28T01:00:00.000Z'))).toBe(false);
    expect(hasNewChat(w('2026-12-28T01:00:00.000Z'), w('2026-12-28T01:00:05.000Z'))).toBe(true);
    expect(hasNewChat(w('2026-12-28T01:00:00.000Z'), w(null))).toBe(false);
  });
  it('time text: just now, minutes, then the clock (Bangkok)', () => {
    const now = Date.parse('2026-12-28T03:00:00.000Z');
    expect(chatTimeText('2026-12-28T02:59:30.000Z', now)).toBe('เมื่อสักครู่');
    expect(chatTimeText('2026-12-28T02:55:00.000Z', now)).toBe('5 นาทีที่แล้ว');
    expect(chatTimeText('2026-12-28T01:05:00.000Z', now)).toBe('08:05');
  });
});
