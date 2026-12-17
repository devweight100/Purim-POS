import { describe, expect, it } from 'vitest';
import { cameraErrorMessage, cameraSupport, createRepeatGuard } from './camera-scan';

describe('cameraSupport', () => {
  it('http on the shop Wi-Fi (not a secure context) cannot open the camera', () => {
    expect(cameraSupport({ isSecureContext: false, hasGetUserMedia: true })).toBe('insecure');
  });
  it('https with getUserMedia can', () => {
    expect(cameraSupport({ isSecureContext: true, hasGetUserMedia: true })).toBe('ok');
  });
  it('no getUserMedia: unsupported', () => {
    expect(cameraSupport({ isSecureContext: true, hasGetUserMedia: false })).toBe('unsupported');
  });
});

describe('cameraErrorMessage', () => {
  it('permission refused / no camera / camera busy / other', () => {
    expect(cameraErrorMessage({ name: 'NotAllowedError' })).toContain('อนุญาต');
    expect(cameraErrorMessage({ name: 'NotFoundError' })).toContain('ไม่พบกล้อง');
    expect(cameraErrorMessage({ name: 'NotReadableError' })).toContain('แอปอื่น');
    expect(cameraErrorMessage(new Error('x'))).toContain('ไม่สำเร็จ');
  });
});

describe('createRepeatGuard (one look = one scan)', () => {
  it('a code held in front of the camera counts once', () => {
    const g = createRepeatGuard(1500);
    expect(g.accept('885001', 0)).toBe(true);
    // read again and again while it stays in view (each sighting extends the wait)
    for (let t = 100; t <= 5000; t += 100) expect(g.accept('885001', t)).toBe(false);
  });
  it('the same code after it was out of view counts again (the next piece)', () => {
    const g = createRepeatGuard(1500);
    expect(g.accept('885001', 0)).toBe(true);
    expect(g.accept('885001', 1600)).toBe(true);
  });
  it('another code counts at once; going back to the first counts too', () => {
    const g = createRepeatGuard(1500);
    expect(g.accept('885001', 0)).toBe(true);
    expect(g.accept('885002', 200)).toBe(true);
    expect(g.accept('885001', 400)).toBe(true);
  });
  it('reset forgets the last code', () => {
    const g = createRepeatGuard(1500);
    g.accept('885001', 0);
    g.reset();
    expect(g.accept('885001', 100)).toBe(true);
  });
});
