/* 通用工具：DOM 构建、时间/大小格式化、防抖等。 */
(function (global) {
  'use strict';

  /** 极简 DOM 构建器：h('div.card', {onclick}, [children]) */
  function h(spec, attrs, children) {
    var tag = 'div', classes = [], id = null, m;
    var parts = String(spec).split('.');
    tag = parts[0] || 'div';
    if (parts.length > 1) classes = parts.slice(1);
    var el = document.createElement(tag);
    if (classes.length) el.className = classes.join(' ');
    if (attrs && attrs.cls) el.className += ' ' + attrs.cls;
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'cls' || k === 'html' || k === 'text') return;
        if (k === 'class') { el.className = attrs[k]; return; }
        if (k === 'style' && typeof attrs[k] === 'object') {
          Object.keys(attrs[k]).forEach(function (s) { el.style[s] = attrs[k][s]; });
          return;
        }
        if (k.slice(0, 2) === 'on' && typeof attrs[k] === 'function') {
          el.addEventListener(k.slice(2), attrs[k]);
        } else if (k === 'data') {
          Object.keys(attrs[k]).forEach(function (d) { el.dataset[d] = attrs[k][d]; });
        } else if (attrs[k] === true) {
          el.setAttribute(k, '');
        } else if (attrs[k] !== false && attrs[k] != null) {
          el.setAttribute(k, attrs[k]);
        }
      });
    }
    if (attrs && attrs.html != null) el.innerHTML = attrs.html;
    append(el, children);
    if (attrs && attrs.text != null) el.textContent = attrs.text;
    return el;

    function append(node, kids) {
      if (kids == null) return;
      if (Array.isArray(kids)) { kids.forEach(function (k) { append(node, k); }); return; }
      if (kids instanceof Node) { node.appendChild(kids); return; }
      node.appendChild(document.createTextNode(String(kids)));
    }
  }

  function frag() { return document.createDocumentFragment(); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function qs(sel, root) { return (root || document).querySelector(sel); }
  function qsa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ---------------------------------------------------------------- 时间 */
  var MONTH = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

  function parseUtc(iso) {
    if (!iso) return null;
    // 后端给的是 UTC 的 "YYYY-MM-DDTHH:MM:SSZ"，补秒数缺失时容错
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso);
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /** 简短相对时间：刚刚 / 5分钟前 / 3小时前 / 昨天 / 4月6日 */
  function relTime(iso) {
    var d = parseUtc(iso);
    if (!d) return '—';
    var diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 0) diff = 0;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 2) return '昨天';
    if (diff < 86400 * 8) return Math.floor(diff / 86400) + ' 天前';
    var today = new Date();
    if (d.getFullYear() === today.getFullYear()) return MONTH[d.getMonth()] + d.getDate() + '日';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** 完整本地时间，鼠标悬停用 */
  function fullTime(iso) {
    var d = parseUtc(iso);
    if (!d) return iso || '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) +
      '（本地 UTC' + (d.getTimezoneOffset() > 0 ? '-' : '+') +
      Math.abs(Math.round(d.getTimezoneOffset() / 60)) + '）';
  }

  function clockTime(iso) {
    var d = parseUtc(iso);
    if (!d) return '';
    var today = new Date();
    var sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() &&
      d.getDate() === today.getDate();
    var t = pad(d.getHours()) + ':' + pad(d.getMinutes());
    return sameDay ? t : (pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + t);
  }

  /* ---------------------------------------------------------------- 数值 */
  function bytes(n) {
    if (!n && n !== 0) return '—';
    var u = ['B', 'KB', 'MB', 'GB'], i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms || 240);
    };
  }

  function shortHash(h, n) { return (h || '').slice(0, n || 12); }

  /** 分支名 -> 稳定颜色，与后端 branch_color() 保持一致的观感 */
  function colorFor(name) {
    if (!name) return '#8A94A6';
    if (String(name).toLowerCase() === 'trunk') return '#2F855A';
    var hash = 0;
    for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    var hue = hash % 360;
    return 'hsl(' + hue + ', 58%, 44%)';
  }

  function niceError(err) {
    if (!err) return '未知错误';
    if (typeof err === 'string') return err;
    return err.message || String(err);
  }

  function pathSplit(p) {
    var i = String(p || '').lastIndexOf('/');
    return i < 0 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
  }

  function uniq(arr) { return arr.filter(function (v, i) { return arr.indexOf(v) === i; }); }

  global.U = {
    h: h, frag: frag, clear: clear, qs: qs, qsa: qsa, esc: esc,
    parseUtc: parseUtc, relTime: relTime, fullTime: fullTime, clockTime: clockTime,
    bytes: bytes, debounce: debounce, shortHash: shortHash, colorFor: colorFor,
    niceError: niceError, pathSplit: pathSplit, uniq: uniq, pad: pad
  };
})(window);
