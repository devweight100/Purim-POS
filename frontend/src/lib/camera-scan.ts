/**
 * Phone camera barcode scanning (docs/camera-barcode-scan.md): the pure rules, kept apart from the camera component
 * (components/camera/CameraScanDialog.tsx) so they are unit tested.
 */

export type CameraSupport = 'ok' | 'insecure' | 'unsupported';

/**
 * Can this page open the camera? Browsers allow it only on https:// (or localhost): on the shop's Wi-Fi address
 * (http://192.168.x.x) the camera never opens, through the shop domain (https) it does.
 */
export function cameraSupport(env: { isSecureContext?: boolean; hasGetUserMedia: boolean }): CameraSupport {
  if (env.isSecureContext === false) return 'insecure';
  if (!env.hasGetUserMedia) return 'unsupported';
  return 'ok';
}

export function currentCameraSupport(): CameraSupport {
  if (typeof window === 'undefined') return 'unsupported';
  return cameraSupport({
    isSecureContext: window.isSecureContext,
    hasGetUserMedia: typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function',
  });
}

/** Thai text for a camera that cannot be used. */
export function cameraSupportMessage(s: CameraSupport): string {
  if (s === 'insecure') return 'เปิดกล้องไม่ได้: ต้องเข้าโปรแกรมผ่านโดเมนร้าน (https://...) เท่านั้น เบราว์เซอร์ไม่อนุญาตให้ใช้กล้องเมื่อเข้าด้วยเลข IP ใน Wi-Fi ร้าน';
  if (s === 'unsupported') return 'เบราว์เซอร์นี้ใช้กล้องไม่ได้ ลองเปิดด้วย Chrome หรือ Safari รุ่นใหม่';
  return '';
}

/** Thai text for an error of getUserMedia / the scanner. */
export function cameraErrorMessage(err: unknown): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'ไม่ได้รับอนุญาตให้ใช้กล้อง: กด "อนุญาต" เมื่อเบราว์เซอร์ถาม หรือเปิดสิทธิ์กล้องให้เว็บนี้ในการตั้งค่าเบราว์เซอร์';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'ไม่พบกล้องบนเครื่องนี้';
    case 'NotReadableError':
    case 'AbortError':
      return 'กล้องถูกใช้งานอยู่โดยแอปอื่น ปิดแอปนั้นแล้วลองใหม่';
    default:
      return 'เปิดกล้องไม่สำเร็จ ลองปิดแล้วเปิดใหม่อีกครั้ง';
  }
}

/** A code that stays in front of the camera counts once; it counts again after it was out of view this long. */
export const CAMERA_REPEAT_GAP_MS = 1500;

/**
 * Continuous scanning reads the same barcode many times a second while it is in front of the camera. One look = one
 * scan: the same code is ignored while it keeps being seen (each sighting extends the wait); after it was out of view
 * for `gapMs` (the next piece of the same product), or when another code comes, it counts again.
 */
export function createRepeatGuard(gapMs = CAMERA_REPEAT_GAP_MS) {
  let lastCode = '';
  let lastSeen = Number.NEGATIVE_INFINITY;
  return {
    /** true when this sighting is a new scan */
    accept(code: string, now: number): boolean {
      const fresh = code !== lastCode || now - lastSeen > gapMs;
      lastCode = code;
      lastSeen = now;
      return fresh;
    },
    reset() {
      lastCode = '';
      lastSeen = Number.NEGATIVE_INFINITY;
    },
  };
}

/** What the screen did with a camera scan, shown under the camera. */
export interface CameraScanFeedback {
  tone: 'ok' | 'error';
  text: string;
  /** close the camera (e.g. the screen opened a question about this scan) */
  close?: boolean;
}
