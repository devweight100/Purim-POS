/*
 * Purim POS Android, customer screen WebView: the display subset of window.electronAPI. Injected at document start
 * on the shop-server origin only (display/CustomerPresentation.kt). No print / drawer / config / update methods and
 * no PurimNative: this page can only send customer events (hello, memberRequest) back to the cashier; snapshots
 * arrive as window 'message' events {type:'purim-display', snapshot} posted by the app.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.electronAPI) return;
  var port = window.PurimCustomerMsg && typeof window.PurimCustomerMsg.postMessage === 'function' ? window.PurimCustomerMsg : null;
  var legacy = window.PurimCustomer && typeof window.PurimCustomer.send === 'function' ? window.PurimCustomer : null;
  if (!port && !legacy) return;

  var api = {
    isDesktop: true,
    platform: 'android',
    customerDisplay: Object.freeze({
      available: function () {
        return true;
      },
      publish: function () {},
      send: function (event) {
        try {
          var text = JSON.stringify(event);
          if (port) port.postMessage(text);
          else legacy.send(text);
        } catch (e) {
          /* fire-and-forget: never throw into the page */
        }
      },
      onEvent: function () {
        return function () {};
      },
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: false,
    enumerable: true,
    writable: false,
    value: Object.freeze(api),
  });
})();
