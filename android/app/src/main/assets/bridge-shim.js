/*
 * Purim POS Android: builds window.electronAPI (the desktop/preload.js API shape). Injected at document start, on
 * the configured shop-server origin only (android/app/src/main/java/com/purim/pos/bridge/BridgeScript.kt).
 *
 * - Synchronous terminal id / app version: the PurimNative @JavascriptInterface object (PosBridge.kt).
 * - Everything async and the customer display: JSON messages to BridgeDispatcher.kt over PurimNativeMsg
 *   (WebViewCompat.addWebMessageListener: delivered only for the main frame on the server origin, replies come back
 *   to this document only). Fallback on WebViews without that feature: PurimNative.postMessage, replies through
 *   window.__purimNativeMessage.
 * Promises where preload.js returns Promises.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.electronAPI) return;
  var N = window.PurimNative;
  if (!N) return;
  var port = window.PurimNativeMsg && typeof window.PurimNativeMsg.postMessage === 'function' ? window.PurimNativeMsg : null;

  // call ids are unique per document: a reply meant for an earlier document can never resolve a call of this one
  var token = (function () {
    var out = '';
    try {
      var bytes = new Uint8Array(8);
      window.crypto.getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    } catch (e) {
      out = Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    return out.replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  })();
  var seq = 0;
  var pending = {};
  var listeners = [];
  var displayAvailable = false;

  function post(msg) {
    var text = JSON.stringify(msg);
    if (port) port.postMessage(text);
    else N.postMessage(text);
  }

  function onNative(data) {
    var m;
    try {
      m = typeof data === 'string' ? JSON.parse(data) : data;
    } catch (e) {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'reply') {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if (m.ok) p.resolve(m.value === undefined ? null : m.value);
      else p.reject(new Error(m.error || 'bridge error'));
    } else if (m.t === 'display') {
      displayAvailable = m.available === true;
    } else if (m.t === 'displayEvent') {
      listeners.slice().forEach(function (cb) {
        try {
          cb(m.event);
        } catch (e) {
          /* one bad listener must not stop the others */
        }
      });
    }
  }

  if (port) {
    if (typeof port.addEventListener === 'function') {
      port.addEventListener('message', function (e) {
        onNative(e.data);
      });
    } else {
      port.onmessage = function (e) {
        onNative(e.data);
      };
    }
  } else {
    Object.defineProperty(window, '__purimNativeMessage', {
      configurable: false,
      enumerable: false,
      writable: false,
      value: onNative,
    });
  }

  function call(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      var id = token + '-' + ++seq;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        post({ t: 'call', id: id, method: method, args: args });
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }

  function fireAndForget(type, data) {
    try {
      post({ t: type, data: data });
    } catch (e) {
      /* fire-and-forget: never throw into the POS */
    }
  }

  var api = {
    isDesktop: true,
    platform: 'android',
    printCapabilities: { labelPages: 0 },
    getTerminalId: function () {
      return N.getTerminalId();
    },
    setTerminalId: function (id) {
      return N.setTerminalId(String(id));
    },
    getAppVersion: function () {
      return Promise.resolve(N.getAppVersion());
    },
    getPrinters: function () {
      return call('getPrinters');
    },
    printSilent: function (options) {
      return call('printSilent', options);
    },
    kickDrawer: function (options) {
      return call('kickDrawer', options);
    },
    getConfig: function () {
      return call('getConfig');
    },
    saveConfig: function (cfg) {
      return call('saveConfig', cfg);
    },
    reloadApp: function () {
      return call('reloadApp');
    },
    checkAppUpdate: function () {
      return call('checkAppUpdate');
    },
    installAppUpdate: function () {
      return call('installAppUpdate');
    },
    customerDisplay: Object.freeze({
      /** last state the app reported (false until it answers the hello below) */
      available: function () {
        return displayAvailable;
      },
      publish: function (snapshot) {
        fireAndForget('publish', snapshot);
      },
      send: function (event) {
        fireAndForget('send', event);
      },
      onEvent: function (cb) {
        if (typeof cb !== 'function') return function () {};
        listeners.push(cb);
        return function () {
          var i = listeners.indexOf(cb);
          if (i >= 0) listeners.splice(i, 1);
        };
      },
    }),
  };

  Object.defineProperty(window, 'electronAPI', {
    configurable: false,
    enumerable: true,
    writable: false,
    value: Object.freeze(api),
  });

  try {
    post({ t: 'hello' });
  } catch (e) {
    /* no native side: display stays unavailable */
  }
})();
