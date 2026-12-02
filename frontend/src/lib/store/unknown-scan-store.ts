'use client';

import { create } from 'zustand';

export interface UnknownScanEntry {
  code: string;
  convertedCode?: string;
  count: number;
  lastTime: string;
}

interface UnknownScanState {
  items: UnknownScanEntry[];
  /** Monotonic counter incremented on every missed scan to trigger attention pulse */
  pulseSeq: number;
  reportScan: (rawCode: string, convertedCode?: string) => void;
  dismissAll: () => void;
  dismissOne: (code: string) => void;
}

let sharedAudioCtx: AudioContext | null = null;

/**
 * Audible two-tone warning buzzer via Web Audio API so cashiers looking at the counter
 * immediately hear when a barcode scan did not match any product.
 */
export function playUnknownBarcodeAlertSound(): void {
  if (typeof window === 'undefined') return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    const ctx = sharedAudioCtx;
    const now = ctx.currentTime;

    const playTone = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.28, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.01);
    };

    // Distinct 3-pulse error buzzer (high-low-low) that contrasts sharply with scanner success beeps
    playTone(520, 0, 0.12);
    playTone(260, 0.14, 0.14);
    playTone(220, 0.30, 0.18);
  } catch {
    // Audio hardware unavailable or blocked by browser policy; visual alert still stays up
  }
}

function nowTimeText(): string {
  try {
    return new Date().toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'Asia/Bangkok',
    });
  } catch {
    return '';
  }
}

export const useUnknownScanStore = create<UnknownScanState>((set) => ({
  items: [],
  pulseSeq: 0,
  reportScan: (rawCode, convertedCode) => {
    const code = rawCode.trim();
    if (!code) return;
    playUnknownBarcodeAlertSound();
    const cleanConverted = convertedCode?.trim();
    const convertedDiffers = cleanConverted && cleanConverted !== code ? cleanConverted : undefined;
    const lastTime = nowTimeText();
    set((state) => {
      const existing = state.items.find((i) => i.code === code);
      const rest = state.items.filter((i) => i.code !== code);
      const updated: UnknownScanEntry = existing
        ? { ...existing, count: existing.count + 1, lastTime, convertedCode: convertedDiffers ?? existing.convertedCode }
        : { code, convertedCode: convertedDiffers, count: 1, lastTime };
      return {
        items: [updated, ...rest].slice(0, 10),
        pulseSeq: state.pulseSeq + 1,
      };
    });
  },
  dismissAll: () => set({ items: [] }),
  dismissOne: (code) =>
    set((state) => ({
      items: state.items.filter((i) => i.code !== code),
    })),
}));

export function reportUnknownBarcodeScan(rawCode: string, convertedCode?: string): void {
  useUnknownScanStore.getState().reportScan(rawCode, convertedCode);
}
