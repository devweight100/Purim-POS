import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCustomerDisplay, isAndroidApp } from '@/lib/electron-api';
import { isDesktopApp } from '@/lib/pos-data-policy';
import { deviceSettingsSections } from '@/lib/device-settings';

function stubBridge(bridge: unknown) {
  vi.stubGlobal('window', { electronAPI: bridge });
}

afterEach(() => vi.unstubAllGlobals());

describe('isAndroidApp / getCustomerDisplay', () => {
  it('is false without a bridge (browser / SSR)', () => {
    expect(isAndroidApp()).toBe(false);
    expect(getCustomerDisplay()).toBeUndefined();
  });

  it('is false for the Windows desktop bridge', () => {
    stubBridge({ isDesktop: true });
    expect(isAndroidApp()).toBe(false);
    expect(getCustomerDisplay()).toBeUndefined();
  });

  it('is true for platform android, which still counts as desktop for the data policy', () => {
    const customerDisplay = { available: () => true, publish: vi.fn(), send: vi.fn(), onEvent: vi.fn() };
    stubBridge({ platform: 'android', isDesktop: true, printCapabilities: { labelPages: 0 }, customerDisplay });
    expect(isAndroidApp()).toBe(true);
    expect(isDesktopApp()).toBe(true);
    expect(getCustomerDisplay()).toBe(customerDisplay);
  });
});

describe('deviceSettingsSections (Settings > devices tab)', () => {
  it('keeps every Windows control on Windows and in a browser', () => {
    expect(deviceSettingsSections(false)).toEqual({ windowsPrinterPickers: true, kickTechnique: true, builtInPrinter: false, kickTestInAutomationCard: true, description: 'windows' });
  });

  it('hides the Windows-only controls and shows the built-in printer on Android', () => {
    expect(deviceSettingsSections(true)).toEqual({ windowsPrinterPickers: false, kickTechnique: false, builtInPrinter: true, kickTestInAutomationCard: false, description: 'builtIn' });
  });
});
