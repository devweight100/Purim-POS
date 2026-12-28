import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { realtimeBus } from '../events/events.service';
import { LineService } from './line.service';

/** Longest preview kept of a customer's message (the POS bar shows one line). */
export const LINE_CHAT_PREVIEW_MAX = 120;
/** At most this many waiting chats are listed on the POS (newest first). */
export const LINE_CHAT_LIST_MAX = 5;

const LINE_USER_ID = /^U[0-9a-f]{32}$/i;

/** One-line preview of a LINE message event's message (text cut to LINE_CHAT_PREVIEW_MAX; a label for other kinds). */
export function linePreview(message: any): string {
  const t = message?.type;
  if (t === 'text') {
    const text = String(message.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '[ข้อความ]';
    return text.length > LINE_CHAT_PREVIEW_MAX ? text.slice(0, LINE_CHAT_PREVIEW_MAX - 1) + '…' : text;
  }
  const labels: Record<string, string> = {
    sticker: '[สติกเกอร์]', image: '[รูปภาพ]', video: '[วิดีโอ]', audio: '[ข้อความเสียง]', file: '[ไฟล์]', location: '[ตำแหน่ง]',
  };
  return labels[t] ?? '[ข้อความ]';
}

/**
 * Customer chats with the shop's LINE OA, for the POS alert (owner 2026-12-28: the LINE OA app on the phone rings too
 * softly, customers' messages go unheard; docs/pos-line-chat-alert.md).
 * - The Messaging API webhook already reaches the server (staff group, LineStaffService). Message events from a person's
 *   1:1 chat (source.type "user") are recorded here: name, a short preview, time, how many wait.
 * - The server never replies (no reply token used), so chatting in LINE OA Manager / the app works as before.
 * - The POS rings and shows a bar while chats wait; "ตอบแล้ว" clears them for every POS.
 */
@Injectable()
export class LineChatService {
  private readonly log = new Logger('LineChat');

  constructor(private readonly prisma: PrismaService, private readonly line: LineService) {}

  /** Records the 1:1 message events of one webhook call (signature already checked). Returns how many were new. */
  async record(events: any[]): Promise<number> {
    let added = 0;
    for (const e of events) {
      if (e?.type !== 'message' || e?.source?.type !== 'user') continue;
      const userId = e.source.userId;
      if (typeof userId !== 'string' || !LINE_USER_ID.test(userId)) continue;
      const messageId = typeof e.message?.id === 'string' ? e.message.id.slice(0, 64) : null;
      const at = Number.isFinite(Number(e.timestamp)) ? new Date(Number(e.timestamp)) : new Date();
      const known = await this.prisma.lineChat.findUnique({ where: { lineUserId: userId } });
      // LINE re-sends an event it thinks was not received: the same message is counted once
      if (known && messageId && known.lastMessageId === messageId) continue;
      const name = known?.displayName ?? (await this.nameOf(userId));
      const text = linePreview(e.message);
      await this.prisma.lineChat.upsert({
        where: { lineUserId: userId },
        create: { lineUserId: userId, displayName: name, lastText: text, lastAt: at, lastMessageId: messageId, waiting: 1 },
        update: { displayName: name, lastText: text, lastAt: at, lastMessageId: messageId, waiting: { increment: 1 } },
      });
      added++;
    }
    if (added) realtimeBus.next({ entity: 'lineChat', at: new Date().toISOString() });
    return added;
  }

  /** Name to show: the member it is linked to, else the LINE name seen in the shop, else LINE's profile. */
  private async nameOf(userId: string): Promise<string | null> {
    const v = await this.prisma.shopVisitor.findUnique({ where: { lineUserId: userId }, select: { displayName: true, customer: { select: { name: true } } } });
    if (v?.customer?.name) return v.customer.name.slice(0, 100);
    if (v?.displayName) return v.displayName.slice(0, 100);
    return this.line.profileName(userId).catch((err) => {
      this.log.warn(`profile: ${err?.message || err}`);
      return null;
    });
  }

  /** POS: chats waiting for an answer (count of people, newest first, at most LINE_CHAT_LIST_MAX). */
  async waiting() {
    const where = { waiting: { gt: 0 } };
    const [count, rows] = await Promise.all([
      this.prisma.lineChat.count({ where }),
      this.prisma.lineChat.findMany({ where, orderBy: { lastAt: 'desc' }, take: LINE_CHAT_LIST_MAX }),
    ]);
    return {
      count,
      latestAt: rows[0]?.lastAt.toISOString() ?? null,
      chats: rows.map((r) => ({ lineUserId: r.lineUserId, name: r.displayName || 'ลูกค้า LINE', text: r.lastText, at: r.lastAt.toISOString(), waiting: r.waiting })),
    };
  }

  /** "ตอบแล้ว": one chat (`lineUserId`) or every waiting chat; only messages up to `before` (a newer one keeps waiting). */
  async seen(body: { lineUserId?: unknown; before?: unknown }, userId: string | null) {
    const id = typeof body?.lineUserId === 'string' && LINE_USER_ID.test(body.lineUserId) ? body.lineUserId : null;
    const before = typeof body?.before === 'string' && Number.isFinite(Date.parse(body.before)) ? new Date(body.before) : null;
    const r = await this.prisma.lineChat.updateMany({
      where: { waiting: { gt: 0 }, ...(before ? { lastAt: { lte: before } } : {}), ...(id ? { lineUserId: id } : {}) },
      data: { waiting: 0, seenAt: new Date(), seenById: userId },
    });
    if (r.count) realtimeBus.next({ entity: 'lineChat', at: new Date().toISOString() });
    return { cleared: r.count };
  }
}
