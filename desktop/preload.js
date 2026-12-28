const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  // what this app version can print; the web app only sends format 'label' when labelPages >= 1
  // (older apps would treat an unknown format as a receipt)
  // a4Pdf: 1 = electronAPI.a4Pdf makes A4 PDFs with real text (a4-pdf.js)
  printCapabilities: { labelPages: 1, a4Pdf: 1 },
  // durable sales-terminal id of this machine (null until the page stores one)
  getTerminalId: () => ipcRenderer.sendSync('terminal-id-get'),
  setTerminalId: (id) => ipcRenderer.sendSync('terminal-id-set', id),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  // POS "คัดลอกรูปบิล": PNG data URL -> system clipboard; resolves false if it is not a PNG
  copyImage: (dataUrl) => ipcRenderer.invoke('copy-image', dataUrl),
  checkAppUpdate: () => ipcRenderer.invoke('app-update-check'),
  installAppUpdate: () => ipcRenderer.invoke('app-update-install'),

  // Hardware Printer & Cash Drawer APIs
  getPrinters: () => ipcRenderer.invoke('get-printers'),
  printSilent: (options) => ipcRenderer.invoke('print-silent', options),
  // A4 print HTML -> { success, pdf: Uint8Array } (a PDF with real text, not a picture)
  a4Pdf: (options) => ipcRenderer.invoke('a4-pdf', options),
  kickDrawer: (options) => ipcRenderer.invoke('kick-drawer', options),
  // the page does not have the keyboard: the app gives it back when that is its to repair (focus-keeper.js)
  ensurePageFocus: () => ipcRenderer.invoke('ensure-page-focus'),

  // Server & App Configuration
  getServerUrl: () => ipcRenderer.invoke('get-server-url'),
  saveServerUrl: (url) => ipcRenderer.invoke('save-server-url', url),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  testServerUrl: (url) => ipcRenderer.invoke('test-server-url', url),
  openServerConfig: () => ipcRenderer.invoke('open-server-config'),
  loadPosScreen: (url) => ipcRenderer.invoke('load-pos-screen', url),
  scanNetwork: () => ipcRenderer.invoke('scan-network'),
  getLocalIps: () => ipcRenderer.invoke('get-local-ips'),
  onConnectionFailed: (cb) => {
    ipcRenderer.on('connection-failed', (event, data) => cb(data));
  },

  // Window Controls
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  reloadApp: () => ipcRenderer.invoke('reload-app'),
  setGpuDisabled: (disabled) => ipcRenderer.invoke('set-gpu-disabled', disabled),
  getStartInfo: () => ipcRenderer.invoke('get-start-info'),
  restartApp: (disableGpu) => ipcRenderer.invoke('restart-app', disableGpu),
  quitApp: () => ipcRenderer.invoke('quit-app'),
});
