/**
 * Which parts of Settings > devices apply to this device. The Android app has one built-in printer
 * and no Windows printer list, drawer kick method or GPU options.
 */
export function deviceSettingsSections(android: boolean) {
  return {
    windowsPrinterPickers: !android,
    kickTechnique: !android,
    builtInPrinter: android,
    /** the drawer test button in the automation card (Android has its own next to the built-in printer) */
    kickTestInAutomationCard: !android,
    /** description under the card title */
    description: android ? 'builtIn' : 'windows',
  };
}
