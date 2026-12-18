import { randomBytes, randomInt } from 'crypto';
import { PAIRING_CODE_TTL_MS } from '../../../shared/src/customer-display';

/** What the iPad receives once a cashier entered its code. */
export interface PairResult {
  token: string;
  deviceId: string;
  label: string;
  terminalName: string | null;
}

interface PendingPair {
  code: string;
  /** random secret only the iPad that asked for the code knows: the code alone cannot collect the token */
  secret: string;
  expiresAt: number;
  result: PairResult | null;
}

const MAX_PENDING = 200;
const STARTS_PER_MINUTE_PER_IP = 20;
const MAX_FAILED_APPROVALS = 10;
const FAIL_WINDOW_MS = 15 * 60_000;

/**
 * In-memory pairing codes (lost on restart = the iPad shows a new code). One backend process, like loginThrottle.
 * Codes are 6 digits, valid 10 minutes, unique among the pending ones.
 */
export class PairingStore {
  private pending = new Map<string, PendingPair>();
  private starts = new Map<string, { count: number; windowStart: number }>();
  private failures = new Map<string, { count: number; windowStart: number }>();

  /** New code for an iPad; null when this address asked too often (the caller answers 429). */
  start(ip: string, now = Date.now()): { code: string; secret: string; expiresAt: number } | null {
    this.prune(now);
    const s = this.starts.get(ip);
    if (s && now - s.windowStart < 60_000) {
      if (s.count >= STARTS_PER_MINUTE_PER_IP) return null;
      s.count += 1;
    } else {
      this.starts.set(ip, { count: 1, windowStart: now });
    }
    if (this.pending.size >= MAX_PENDING) {
      // drop the oldest (Map keeps insertion order)
      const oldest = this.pending.keys().next().value;
      if (oldest !== undefined) this.pending.delete(oldest);
    }
    let code = '';
    do {
      code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    } while (this.pending.has(code));
    const entry: PendingPair = { code, secret: randomBytes(24).toString('base64url'), expiresAt: now + PAIRING_CODE_TTL_MS, result: null };
    this.pending.set(code, entry);
    return { code, secret: entry.secret, expiresAt: entry.expiresAt };
  }

  /** Too many wrong codes from this caller recently? */
  isLocked(key: string, now = Date.now()): boolean {
    const f = this.failures.get(key);
    return !!f && now - f.windowStart < FAIL_WINDOW_MS && f.count >= MAX_FAILED_APPROVALS;
  }

  /** A waiting, unexpired code -> true (the caller then creates the device and calls complete). Counts failures. */
  canApprove(code: string, key: string, now = Date.now()): boolean {
    const entry = this.pending.get(code);
    if (entry && entry.expiresAt > now && !entry.result) {
      this.failures.delete(key);
      return true;
    }
    const f = this.failures.get(key);
    if (f && now - f.windowStart < FAIL_WINDOW_MS) f.count += 1;
    else this.failures.set(key, { count: 1, windowStart: now });
    return false;
  }

  complete(code: string, result: PairResult) {
    const entry = this.pending.get(code);
    if (entry) entry.result = result;
  }

  /**
   * The iPad asks whether its code was entered. 'paired' hands the token over ONCE and forgets the code;
   * null = unknown / expired code or wrong secret (the iPad asks for a new code).
   */
  status(code: string, secret: string, now = Date.now()): { status: 'waiting'; expiresAt: number } | ({ status: 'paired' } & PairResult) | null {
    const entry = this.pending.get(code);
    if (!entry || entry.secret !== secret) return null;
    if (entry.result) {
      this.pending.delete(code);
      return { status: 'paired', ...entry.result };
    }
    if (entry.expiresAt <= now) {
      this.pending.delete(code);
      return null;
    }
    return { status: 'waiting', expiresAt: entry.expiresAt };
  }

  private prune(now: number) {
    for (const [code, e] of this.pending) {
      // a paired code waits a little longer for the iPad to collect its token
      if (e.expiresAt + (e.result ? PAIRING_CODE_TTL_MS : 0) <= now) this.pending.delete(code);
    }
    if (this.starts.size > 5000) for (const [k, v] of this.starts) if (now - v.windowStart >= 60_000) this.starts.delete(k);
    if (this.failures.size > 5000) for (const [k, v] of this.failures) if (now - v.windowStart >= FAIL_WINDOW_MS) this.failures.delete(k);
  }
}
