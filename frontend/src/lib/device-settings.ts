/**
 * Which parts of Settings > devices apply to this device. The Android app has one built-in printer
 * and no Windows printer list, drawer kick method or GPU options.
 */
export function deviceSettingsSections(android: boolean) {
  return {
    windowsPrinterPickers: !android,
    kickTechnique: !android,
    builtInPrinter: android,
  };
}
