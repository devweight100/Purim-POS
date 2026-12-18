import { DISPLAY_TOKEN_RE, DISPLAY_WATCHDOG_MS, isNewerSnapshot, parseDisplaySnapshot, type DisplaySnapshot } from '@shared/customer-display';

/** The iPad keeps only its display token (and label) in localStorage. */
const TOKEN_KEY = 'purim_customer_display_token';
const LABEL_KEY = 'purim_customer_display_label';

/** No message (the server pings every 5 s) for this long: the stream is dead even if the browser did not notice. */
export const WATCHDOG_MS = DISPLAY_WATCHDOG_MS;

export function loadDisplayToken(): string | null {
  try {
    const t = localStorage.getItem(TOKEN_KEY);
    return t && DISPLAY_TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

export function saveDisplayToken(token: string, label: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(LABEL_KEY, label);
  } catch {
    /* private mode: pairing lasts until the page reloads */
  }
}

export function clearDisplayToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(LABEL_KEY);
  } catch {
    /* ignore */
  }
}

export function loadDisplayLabel(): string {
  try {
    return localStorage.getItem(LABEL_KEY) || '';
  } catch {
    return '';
  }
}

/** Same-origin /api/customer-display/ pictures (bank QR) need the display token; others (product photos) do not. */
export function displayImageSrc(url: string, token: string | null): string {
  if (!token || !url.startsWith('/api/customer-display/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, { cache: 'no-store', ...init, signal: controller.signal });
    let body: T | null = null;
    try {
      body = (await res.json()) as T;
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export type PairStart = { code: string; secret: string; expiresAt: number };
export type PairStatus = { status: 'waiting'; expiresAt: number } | { status: 'paired'; token: string; deviceId: string; label: string; terminalName: string | null };

export async function startPairing(): Promise<PairStart> {
  const r = await getJson<PairStart>('/api/customer-display/pair/start', { method: 'POST' });
  if (r.status !== 200 || !r.body?.code) throw new Error(String(r.status));
  return r.body;
}

/** null = the code expired / is unknown (ask for a new one); throws when the server cannot be reached. */
export async function pairingStatus(code: string, secret: string): Promise<PairStatus | null> {
  const r = await getJson<PairStatus>(`/api/customer-display/pair/status?code=${encodeURIComponent(code)}&s=${encodeURIComponent(secret)}`);
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.body) throw new Error(String(r.status));
  return r.body;
}

export type DisplayIdentity = { id: string; label: string; terminalId: string; terminalName: string | null };

/** 'revoked' = the token is no longer valid (unpaired); throws when the server cannot be reached. */
export async function checkDisplayToken(token: string): Promise<DisplayIdentity | 'revoked'> {
  const r = await getJson<DisplayIdentity>(`/api/customer-display/me?t=${encodeURIComponent(token)}`);
  if (r.status === 401) return 'revoked';
  if (r.status !== 200 || !r.body) throw new Error(String(r.status));
  return r.body;
}

export type StreamStatus = 'connecting' | 'live' | 'offline';

export interface StreamHandlers {
  onSnapshot: (s: DisplaySnapshot) => void;
  onClosed: () => void;
  onRevoked: () => void;
  onStatus: (s: StreamStatus) => void;
  onIdentity?: (id: DisplayIdentity) => void;
}

/**
 * Keeps the display's live stream open for as long as the page lives: checks the token, opens the EventSource,
 * reconnects with backoff (max 10 s) on errors, a silent stream (watchdog) and when the iPad wakes up or comes back
 * online. The browser's "offline" event (Wi-Fi gone) reports 'offline' at once, so the page can hide the QR on time.
 * Snapshots older than the one shown are ignored. Returns the stop function.
 */
export function connectDisplayStream(token: string, h: StreamHandlers): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let current: DisplaySnapshot | null = null;

  const close = () => {
    es?.close();
    es = null;
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
  };

  const feed = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => reconnect(0), WATCHDOG_MS);
  };

  const reconnect = (delay?: number) => {
    close();
    if (stopped) return;
    h.onStatus('offline');
    if (retryTimer) clearTimeout(retryTimer);
    const wait = delay ?? Math.min(1000 * 2 ** attempt++, 10_000);
    retryTimer = setTimeout(() => { retryTimer = null; void open(); }, wait);
  };

  const open = async () => {
    if (stopped) return;
    close();
    try {
      const who = await checkDisplayToken(token);
      if (stopped) return;
      if (who === 'revoked') {
        h.onRevoked();
        return;
      }
      h.onIdentity?.(who);
    } catch {
      reconnect();
      return;
    }
    const base = process.env.NEXT_PUBLIC_SSE_URL || '/api';
    const source = new EventSource(`${base}/customer-display/stream?t=${encodeURIComponent(token)}`);
    es = source;
    feed();
    source.addEventListener('open', () => {
      attempt = 0;
      h.onStatus('live');
      feed();
    });
    source.addEventListener('snapshot', (m) => {
      feed();
      h.onStatus('live');
      let raw: unknown = null;
      try {
        raw = JSON.parse((m as MessageEvent).data);
      } catch {
        return;
      }
      const s = parseDisplaySnapshot(raw);
      if (!s || !isNewerSnapshot(current, s)) return;
      current = s;
      h.onSnapshot(s);
    });
    source.addEventListener('closed', () => {
      feed();
      h.onStatus('live');
      current = null;
      h.onClosed();
    });
    source.addEventListener('ping', () => feed());
    source.addEventListener('revoked', () => {
      stopped = true;
      close();
      h.onRevoked();
    });
    source.onerror = () => {
      if (es !== source) return;
      reconnect();
    };
  };

  const wakeUp = () => {
    if (stopped) return;
    if (document.visibilityState === 'visible') reconnect(0);
  };
  const online = () => reconnect(0);
  // Wi-Fi dropped: the open stream may not error for a long time; say so now (retries back off until 'online')
  const offline = () => { if (!stopped) reconnect(); };
  document.addEventListener('visibilitychange', wakeUp);
  window.addEventListener('pageshow', wakeUp);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  h.onStatus('connecting');
  void open();

  return () => {
    stopped = true;
    close();
    if (retryTimer) clearTimeout(retryTimer);
    document.removeEventListener('visibilitychange', wakeUp);
    window.removeEventListener('pageshow', wakeUp);
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
  };
}
