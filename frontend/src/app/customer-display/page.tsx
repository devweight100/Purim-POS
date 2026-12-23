'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DisplaySnapshot } from '@shared/customer-display';
import {
  clearDisplayToken,
  connectDisplayStream,
  loadDisplayLabel,
  loadDisplayToken,
  pairingStatus,
  saveDisplayToken,
  startPairing,
  type StreamStatus,
} from '@/lib/customer-display/display-client';
import { CartView } from '@/components/customer-display/CartView';
import { PaymentView } from '@/components/customer-display/PaymentView';
import { ThanksView } from '@/components/customer-display/ThanksView';
import { IdleView } from '@/components/customer-display/IdleView';
import { ClosedView } from '@/components/customer-display/ClosedView';
import { PairingView } from '@/components/customer-display/PairingView';
import { ConnectingView } from '@/components/customer-display/ConnectingView';
import { LineQrView } from '@/components/customer-display/LineQrView';
import { ConnectionBadge } from '@/components/customer-display/ConnectionBadge';

/**
 * Disconnected this long while paying: hide the QR (it may show an old amount). 4 s so the QR is gone within 5 s of
 * the drop, render included (Playwright 78 checks it with the iPad offline).
 */
const QR_HIDE_AFTER_MS = 4_000;
/** Disconnected this long: thin banner. */
const BANNER_AFTER_MS = 10_000;
const PAIR_POLL_MS = 2_000;
const RETRY_MS = 5_000;
/** Reload the page now and then (only with no customer) so Safari memory never grows over a 9-hour day. */
const RELOAD_AFTER_MS = 3 * 60 * 60_000;

type Phase = 'boot' | 'pairing' | 'running';

/** iPad: show the 6-digit code until a cashier pairs it. */
function usePairing(active: boolean, onPaired: (token: string, label: string) => void) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paired = useRef(onPaired);
  useEffect(() => {
    paired.current = onPaired;
  });
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: { code: string; secret: string } | null = null;
    const later = (fn: () => void, ms: number) => { timer = setTimeout(fn, ms); };
    const begin = async () => {
      try {
        const r = await startPairing();
        if (stopped) return;
        pending = { code: r.code, secret: r.secret };
        setCode(r.code);
        setError(null);
        later(poll, PAIR_POLL_MS);
      } catch {
        if (stopped) return;
        setError('ติดต่อเครื่องแม่ไม่ได้ กำลังลองใหม่…');
        later(begin, RETRY_MS);
      }
    };
    const poll = async () => {
      if (!pending) return void begin();
      try {
        const s = await pairingStatus(pending.code, pending.secret);
        if (stopped) return;
        setError(null);
        if (!s) return void begin(); // expired: new code
        if (s.status === 'paired') {
          paired.current(s.token, s.label);
          return;
        }
        later(poll, PAIR_POLL_MS);
      } catch {
        if (stopped) return;
        setError('ติดต่อเครื่องแม่ไม่ได้ กำลังลองใหม่…');
        later(poll, RETRY_MS);
      }
    };
    void begin();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [active]);
  return { code, error };
}

const noopSubscribe = () => () => {};

export default function CustomerDisplayPage() {
  // the token lives in this browser's storage: read it in the browser only (no hydration mismatch)
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  /** undefined = not changed on this page yet (use the stored one) */
  const [tokenState, setToken] = useState<string | null | undefined>(undefined);
  const [labelState, setLabel] = useState<string | null>(null);
  const [snap, setSnap] = useState<DisplaySnapshot | null>(null);
  const [closed, setClosed] = useState(false);
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const loadedAt = useRef(0);

  const token = tokenState === undefined ? (mounted ? loadDisplayToken() : null) : tokenState;
  const label = labelState ?? (mounted ? loadDisplayLabel() : '');
  const phase: Phase = !mounted ? 'boot' : token ? 'running' : 'pairing';

  useEffect(() => {
    loadedAt.current = Date.now();
  }, []);

  const { code, error } = usePairing(phase === 'pairing', (t, l) => {
    saveDisplayToken(t, l);
    setToken(t);
    setLabel(l);
    setSnap(null);
    setClosed(false);
  });

  useEffect(() => {
    if (phase !== 'running' || !token) return;
    return connectDisplayStream(token, {
      onSnapshot: (s) => { setSnap(s); setClosed(false); },
      onClosed: () => { setClosed(true); setSnap(null); },
      onRevoked: () => {
        clearDisplayToken();
        setToken(null);
        setSnap(null);
      },
      onStatus: (s) => {
        setStatus(s);
        const t = Date.now();
        setNow(t);
        setOfflineSince((prev) => (s === 'live' ? null : (prev ?? t)));
      },
      onIdentity: (who) => setLabel(who.label),
    });
  }, [phase, token]);

  // while disconnected: flip the QR-hide / banner flags exactly on time, and tick for the "offline for" texts
  useEffect(() => {
    if (offlineSince === null) return;
    const at = (ms: number) => setTimeout(() => setNow(Date.now()), Math.max(0, offlineSince + ms - Date.now()) + 20);
    const hide = at(QR_HIDE_AFTER_MS);
    const banner = at(BANNER_AFTER_MS);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearTimeout(hide); clearTimeout(banner); clearInterval(t); };
  }, [offlineSince]);

  const mode = closed ? 'closed' : (snap?.mode ?? null);
  // a LINE QR the cashier put up covers the cart / idle / thank-you screen (never payment or closed)
  const lineQr = mode !== null && mode !== 'closed' && mode !== 'payment' ? (snap?.lineQr ?? null) : null;
  const lineQrUp = lineQr !== null;

  // planned reload, never in front of a customer
  useEffect(() => {
    const t = setInterval(() => {
      if (Date.now() - loadedAt.current < RELOAD_AFTER_MS) return;
      if ((mode === 'idle' && !lineQrUp) || mode === 'closed') window.location.reload();
    }, 60_000);
    return () => clearInterval(t);
  }, [mode, lineQrUp]);

  if (phase === 'boot') return <div data-testid="display-root" data-mode="boot" className="h-full w-full bg-white" />;
  if (phase === 'pairing') {
    return (
      <main data-testid="display-root" data-mode="pairing" className="h-full w-full">
        <PairingView code={code} error={error} />
      </main>
    );
  }

  const offlineFor = offlineSince === null ? 0 : Math.max(0, now - offlineSince);
  const qrHidden = offlineSince !== null && offlineFor >= QR_HIDE_AFTER_MS;
  const showBanner = offlineSince !== null && offlineFor >= BANNER_AFTER_MS && mode !== null && mode !== 'closed';

  return (
    <main data-testid="display-root" data-mode={mode ?? 'connecting'} className="h-full w-full">
      {mode === null ? (
        <ConnectingView offline={status === 'offline' && offlineFor >= BANNER_AFTER_MS} />
      ) : mode === 'closed' ? (
        <ClosedView />
      ) : lineQr ? (
        <LineQrView qr={lineQr} />
      ) : mode === 'idle' ? (
        <IdleView storeName={snap?.storeName ?? ''} lineFriendUrl={snap?.lineFriendUrl ?? null} />
      ) : mode === 'payment' && snap ? (
        <PaymentView snap={snap} token={token} qrHidden={qrHidden} />
      ) : mode === 'thanks' && snap ? (
        <ThanksView snap={snap} />
      ) : snap ? (
        <CartView snap={snap} />
      ) : null}
      <ConnectionBadge live={status === 'live'} showBanner={showBanner} label={label} />
    </main>
  );
}
