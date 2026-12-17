'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, ScanLine, XCircle } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  cameraErrorMessage,
  cameraSupportMessage,
  createRepeatGuard,
  currentCameraSupport,
  type CameraScanFeedback,
} from '@/lib/camera-scan';
import { cn } from '@/lib/utils';

interface CameraScanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  /**
   * A barcode the camera read (or typed into the manual field). Returns what the screen did with it, shown under the
   * camera; `close` shuts the camera.
   */
  onCode: (code: string) => CameraScanFeedback | void;
  /** keep scanning after a code (POS, picking check); false = one code, then the camera closes (search boxes) */
  continuous?: boolean;
  /** a field to type a code by hand under the camera */
  manualEntry?: boolean;
}

let beepCtx: AudioContext | null = null;
/** short high beep like a shop scanner, plus a vibration on phones that have it */
function scanBeep() {
  try {
    navigator.vibrate?.(60);
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!beepCtx || beepCtx.state === 'closed') beepCtx = new Ctx();
    if (beepCtx.state === 'suspended') void beepCtx.resume().catch(() => {});
    const ctx = beepCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 2400;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.1);
  } catch {
    // no sound: the text under the camera still shows the result
  }
}

/**
 * Scan barcodes with the phone camera (docs/camera-barcode-scan.md). Uses the back camera and ZXing (pure JS, works
 * in Chrome on Android and Safari on iPhone). Needs https (the shop domain); on http it says so instead.
 */
export function CameraScanDialog({
  open,
  onOpenChange,
  title = 'สแกนบาร์โค้ดด้วยกล้อง',
  description,
  onCode,
  continuous = true,
  manualEntry = false,
}: CameraScanDialogProps) {
  // the focus goes to ปิดกล้อง, not the manual field: on a phone a focused field opens the keyboard over the camera
  const closeRef = useRef<HTMLButtonElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent initialFocus={closeRef} data-testid="camera-scan-dialog" className="bg-white text-slate-900 border-slate-200 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-primary">
            <Camera className="h-5 w-5" /> {title}
          </DialogTitle>
          <DialogDescription className="text-slate-600">
            {description ?? (continuous ? 'ส่องบาร์โค้ดให้อยู่ในกรอบ ได้แล้วจะมีเสียงบี๊บ สแกนชิ้นต่อไปได้เลย' : 'ส่องบาร์โค้ดให้อยู่ในกรอบ')}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <CameraScanBody onCode={onCode} continuous={continuous} manualEntry={manualEntry} onClose={() => onOpenChange(false)} closeRef={closeRef} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CameraScanBody({
  onCode,
  continuous,
  manualEntry,
  onClose,
  closeRef,
}: {
  onCode: CameraScanDialogProps['onCode'];
  continuous: boolean;
  manualEntry: boolean;
  onClose: () => void;
  closeRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [support] = useState(currentCameraSupport);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(true);
  const [feedback, setFeedback] = useState<(CameraScanFeedback & { code: string; seq: number }) | null>(null);
  const [count, setCount] = useState(0);
  const [manual, setManual] = useState('');
  // the latest props for the camera callback (it is set up once)
  const handlerRef = useRef({ onCode, continuous, onClose });
  useEffect(() => {
    handlerRef.current = { onCode, continuous, onClose };
  });
  const seqRef = useRef(0);

  const take = (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    const { onCode: handle, continuous: keepOn, onClose: close } = handlerRef.current;
    const result = handle(code) || { tone: 'ok' as const, text: `อ่านได้ ${code}` };
    seqRef.current += 1;
    setFeedback({ ...result, code, seq: seqRef.current });
    if (result.tone === 'ok') setCount((c) => c + 1);
    if (result.close || !keepOn) close();
  };
  const takeRef = useRef(take);
  useEffect(() => {
    takeRef.current = take;
  });

  useEffect(() => {
    if (support !== 'ok') return;
    let cancelled = false;
    let controls: { stop: () => void } | null = null;
    const guard = createRepeatGuard();
    (async () => {
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ]);
        if (cancelled || !videoRef.current) return;
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.ITF,
          BarcodeFormat.QR_CODE,
        ]);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });
        const c = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result) => {
            if (!result || cancelled) return;
            const text = result.getText().trim();
            if (!text || !guard.accept(text, performance.now())) return;
            scanBeep();
            takeRef.current(text);
          },
        );
        if (cancelled) c.stop();
        else controls = c;
      } catch (e) {
        if (!cancelled) setError(cameraErrorMessage(e));
      } finally {
        if (!cancelled) setStarting(false);
      }
    })();
    return () => {
      cancelled = true;
      controls?.stop();
    };
  }, [support]);

  const problem = support !== 'ok' ? cameraSupportMessage(support) : error;

  return (
    <div className="space-y-3">
      {problem ? (
        <div role="alert" data-testid="camera-scan-error" className="rounded-xl border-2 border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
          {problem}
        </div>
      ) : (
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-900">
          <video ref={videoRef} data-testid="camera-scan-video" className="h-full w-full object-cover" muted playsInline autoPlay />
          {/* aiming frame */}
          <div className="pointer-events-none absolute inset-x-[10%] top-1/2 h-[38%] -translate-y-1/2 rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]">
            <div className="absolute inset-x-2 top-1/2 h-0.5 -translate-y-1/2 bg-rose-500/80" />
          </div>
          {starting && (
            <div className="absolute inset-0 flex items-center justify-center text-sm font-semibold text-white">กำลังเปิดกล้อง...</div>
          )}
        </div>
      )}

      <div
        data-testid="camera-scan-feedback"
        aria-live="polite"
        className={cn(
          'flex min-h-12 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold',
          !feedback && 'bg-slate-50 text-slate-500',
          feedback?.tone === 'ok' && 'bg-emerald-50 text-emerald-800',
          feedback?.tone === 'error' && 'bg-rose-50 text-rose-700',
        )}
      >
        {feedback ? (
          <>
            {feedback.tone === 'ok' ? <CheckCircle2 className="h-5 w-5 shrink-0" /> : <XCircle className="h-5 w-5 shrink-0" />}
            <span key={feedback.seq} className="min-w-0 break-words animate-in fade-in-0">{feedback.text}</span>
          </>
        ) : (
          <>
            <ScanLine className="h-5 w-5 shrink-0" /> ยังไม่ได้สแกน
          </>
        )}
        {continuous && count > 0 && (
          <span data-testid="camera-scan-count" className="ml-auto shrink-0 rounded-full bg-white px-2 py-0.5 text-xs font-bold text-slate-700">
            สแกนแล้ว {count} ครั้ง
          </span>
        )}
      </div>

      {manualEntry && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            take(manual);
            setManual('');
          }}
        >
          <Input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="หรือพิมพ์รหัสบาร์โค้ด แล้วกด Enter"
            aria-label="พิมพ์รหัสบาร์โค้ด"
            data-barcode-input=""
            autoComplete="off"
            className="h-11 flex-1 bg-slate-50 border-slate-300"
          />
          <Button type="submit" variant="outline" className="h-11 px-4 font-bold">
            ตกลง
          </Button>
        </form>
      )}

      <Button ref={closeRef} type="button" onClick={onClose} className="h-12 w-full bg-slate-800 text-white font-bold hover:bg-slate-900">
        ปิดกล้อง
      </Button>
    </div>
  );
}
