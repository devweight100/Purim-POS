import { DISPLAY_STALE_MS, isNewerSnapshot, type DisplaySnapshot } from '../../../shared/src/customer-display';

/** What the server pushes to a display. */
export type RelayEvent =
  | { type: 'snapshot'; snapshot: DisplaySnapshot }
  /** no publish from the till for DISPLAY_STALE_MS (POS closed / PC off) */
  | { type: 'closed' }
  /** this display was unpaired: forget the token */
  | { type: 'revoked' };

export interface RelaySubscriber {
  deviceId: string;
  push: (e: RelayEvent) => void;
  /** ends the stream (after 'revoked') */
  end: () => void;
}

const MAX_TERMINALS = 100;

/**
 * Latest snapshot per sales terminal (memory only: a restart loses it until the next publish, at most
 * DISPLAY_HEARTBEAT_MS later) and the displays listening to each terminal.
 */
export class DisplayRelay {
  private latest = new Map<string, { snapshot: DisplaySnapshot; at: number }>();
  private subs = new Map<string, Set<RelaySubscriber>>();
  /** terminals whose displays were already told 'closed' */
  private closedSent = new Set<string>();

  /** Stores and forwards a snapshot. Returns false when it is older than what is already shown (dropped). */
  publish(terminalId: string, snapshot: DisplaySnapshot, now = Date.now()): boolean {
    const cur = this.latest.get(terminalId);
    if (cur && now - cur.at < DISPLAY_STALE_MS && !isNewerSnapshot(cur.snapshot, snapshot)) return false;
    if (!cur && this.latest.size >= MAX_TERMINALS) {
      let oldestId: string | null = null;
      let oldestAt = Infinity;
      for (const [id, v] of this.latest) if (v.at < oldestAt && !this.subs.get(id)?.size) { oldestAt = v.at; oldestId = id; }
      if (oldestId) this.latest.delete(oldestId);
      else return false;
    }
    this.latest.set(terminalId, { snapshot, at: now });
    this.closedSent.delete(terminalId);
    this.emit(terminalId, { type: 'snapshot', snapshot });
    return true;
  }

  /** The event a display gets when it connects: the live snapshot, or closed. */
  current(terminalId: string, now = Date.now()): RelayEvent {
    const cur = this.latest.get(terminalId);
    return cur && now - cur.at < DISPLAY_STALE_MS ? { type: 'snapshot', snapshot: cur.snapshot } : { type: 'closed' };
  }

  subscribe(terminalId: string, sub: RelaySubscriber): () => void {
    let set = this.subs.get(terminalId);
    if (!set) this.subs.set(terminalId, (set = new Set()));
    set.add(sub);
    return () => {
      const s = this.subs.get(terminalId);
      s?.delete(sub);
      if (s && s.size === 0) this.subs.delete(terminalId);
    };
  }

  /** Sends 'closed' once to the displays of every terminal that stopped publishing. Called on a timer. */
  sweep(now = Date.now()) {
    for (const terminalId of this.subs.keys()) {
      if (this.closedSent.has(terminalId)) continue;
      const cur = this.latest.get(terminalId);
      if (cur && now - cur.at < DISPLAY_STALE_MS) continue;
      this.closedSent.add(terminalId);
      this.emit(terminalId, { type: 'closed' });
    }
  }

  /** Unpaired: tell the display and close its stream. */
  revoke(deviceId: string) {
    for (const set of this.subs.values()) {
      for (const sub of [...set]) {
        if (sub.deviceId !== deviceId) continue;
        try {
          sub.push({ type: 'revoked' });
          sub.end();
        } catch {
          /* stream already gone */
        }
      }
    }
  }

  /** Device ids with an open stream right now. */
  connectedDeviceIds(): Set<string> {
    const ids = new Set<string>();
    for (const set of this.subs.values()) for (const sub of set) ids.add(sub.deviceId);
    return ids;
  }

  private emit(terminalId: string, e: RelayEvent) {
    const set = this.subs.get(terminalId);
    if (!set) return;
    for (const sub of set) {
      try {
        sub.push(e);
      } catch {
        /* one broken stream never stops the others */
      }
    }
  }
}
