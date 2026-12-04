/*
 * Purim POS Android: builds window.electronAPI (the desktop/preload.js API shape) on top of the PurimNative
 * @JavascriptInterface object (android/app/src/main/java/com/purim/pos/bridge/PosBridge.kt).
 * Injected at document start, on the configured shop-server origin only. Promises where preload.js returns Promises.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.electronAPI) return;
  var N = window.PurimNative;
  if (!N) return;

  var pending = {};
  var seq = 0;

  // PosBridge.call -> window.__purimNativeResolve(callbackId, '{"ok":true,"value":...}' | '{"ok":false,"error":"..."}')
  Object.defineProperty(window, '__purimNativeResolve', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: function (id, json) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      var res;
      try {
        res = JSON.parse(json);
      } catch (e) {
        p.reject(new Error('bridge: bad reply'));
        return;
      }
      if (res && res.ok) p.resolve(res.value === undefined ? null : res.value);
      else p.reject(new Error((res && res.error) || 'bridge error'));
    },
  });

  function call(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      var id = 'cb' + ++seq;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        N.call(method, JSON.stringify(args), id);
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }

  // Customer display: events from the other screen arrive as window.__purimDisplayEvent(json) (Task 14).
  var listeners = [];
  Object.defineProperty(window, '__purimDisplayEvent', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: function (json) {
      var event;
      try {
        event = typeof json === 'string' ? JSON.parse(json) : json;
      } catch (e) {
        return;
      }
      listeners.slice().forEach(function (cb) {
        try {
          cb(event);
        } catch (e) {
          /* one bad listener must not stop the others */
        }
      });
    },
  });

  function fireAndForget(fn, value) {
    try {
      N[fn](JSON.stringify(value));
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
      available: function () {
        try {
          return N.displayAvailable() === true;
        } catch (e) {
          return false;
        }
      },
      publish: function (snapshot) {
        fireAndForget('displayPublish', snapshot);
      },
      send: function (event) {
        fireAndForget('displaySend', event);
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
})();
