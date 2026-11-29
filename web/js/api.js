/* pywebview 桥接层：把 Python 侧的 {ok,data,error,hint,commands} 协议
   转成 Promise，并统一管理忙碌态与错误提示。 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------ 开发验证桥
     ?devbridge=1 时用本地 HTTP 通道模拟 pywebview 的 js_api，
     这样同一套界面可以在无头浏览器里做渲染与交互回归（见 fgui/headless.py）。
     正常运行时不加载任何这段逻辑的副作用。 */
  if (/[?&]devbridge=1/.test(global.location.search)) {
    var pendingId = 0;
    var calls = {};
    function httpCall(name, args) {
      var body = JSON.stringify({ method: name, args: args });
      return fetch('/__rpc__', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        });
    }
    global.pywebview = global.pywebview || {};
    global.pywebview.api = new Proxy({}, {
      get: function (_t, name) {
        if (name === 'then') return undefined;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          return httpCall(name, args);
        };
      }
    });
    global.__FG_BRIDGE__ = 'http';
    setTimeout(function () { global.dispatchEvent(new Event('pywebviewready')); }, 0);
  }

  var pending = 0, busyToken = null;


  function ApiError(message, payload) {
    var e = new Error(message || '未知错误');
    e.name = 'ApiError';
    e.hint = (payload && payload.hint) || '';
    e.payload = payload || null;
    return e;
  }

  function ready() {
    if (global.__FG_BRIDGE__) return true;
    return !!(global.pywebview && global.pywebview.api && Object.keys(global.pywebview.api).length);
  }

  function waitReady(timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (ready()) return resolve();
      var deadline = Date.now() + (timeoutMs || 15000);
      var tick = setInterval(function () {
        if (ready()) { clearInterval(tick); resolve(); return; }
        if (Date.now() > deadline) { clearInterval(tick); reject(new Error('与本地程序的连接超时')); }
      }, 60);
      global.addEventListener('pywebviewready', function () {
        clearInterval(tick);
        resolve();
      }, { once: true });
    });
  }

  /** 调用后端方法，成功返回 data，失败抛出 ApiError（带中文 hint） */
  function rpc(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (!ready()) {
      return Promise.reject(new Error('后端接口尚未就绪，请稍候再试'));
    }
    var fn = global.pywebview.api[name];
    if (typeof fn !== 'function') {
      return Promise.reject(new Error('没有这个接口：' + name));
    }
    return Promise.resolve(fn.apply(global.pywebview.api, args)).then(function (res) {
      if (res && Array.isArray(res.commands) && res.commands.length) {
        if (global.FG && global.FG.ui && global.FG.ui.log) global.FG.ui.log.push(res.commands);
      }
      if (res && res.ok) return res.data;
      throw ApiError(res && res.error, res);
    }, function (err) {
      // pywebview 在 Python 端崩溃时会把异常文本直接抛给 JS
      throw ApiError(String((err && err.message) || err), null);
    });
  }

  /** 带忙碌遮罩的调用：UI.busy 文案 + 出错时统一提示 */
  function guarded(label, promiseFactory) {
    beginBusy(label);
    return promiseFactory().finally(function () { endBusy(); });
  }

  function beginBusy(text, sub) {
    pending++;
    var el = global.document.getElementById('busy');
    if (el) {
      el.hidden = false;
      if (text) global.document.getElementById('busy-text').textContent = text;
      var s = global.document.getElementById('busy-sub');
      if (s) s.textContent = sub || '';
    }
  }

  function endBusy() {
    pending = Math.max(0, pending - 1);
    if (!pending) {
      var el = global.document.getElementById('busy');
      if (el) el.hidden = true;
    }
  }

  global.FG = global.FG || {};
  global.FG.api = {
    ready: ready, waitReady: waitReady, rpc: rpc, guarded: guarded,
    beginBusy: beginBusy, endBusy: endBusy,
    /** 动态转发：api.status() / api.commit(...) */
    wrap: function (name) {
      return function () {
        var args = Array.prototype.slice.call(arguments);
        return rpc.apply(null, [name].concat(args));
      };
    }
  };
})(window);
