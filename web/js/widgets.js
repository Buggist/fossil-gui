/* 通用界面组件：提示条、弹窗、命令抽屉、差异渲染。 */
(function (global) {
  'use strict';
  var h = U.h, esc = U.esc;

  /* ------------------------------------------------------------------ toast */
  function toast(kind, title, body, opts) {
    opts = opts || {};
    var el = h('div.toast.' + (kind || 'info'), {}, [
      h('div.t-body', {}, [
        h('b', { text: title }),
        body ? h('div', { text: body }) : null,
        opts.hint ? h('div.t-hint', { text: opts.hint }) : null
      ])
    ]);
    if (opts.actions && opts.actions.length) {
      var row = h('div.t-act');
      opts.actions.forEach(function (a) {
        row.appendChild(h('button.btn.sm' + (a.primary ? '.primary' : ''), {
          text: a.label, onclick: function () { close(); a.run && a.run(); }
        }));
      });
      el.appendChild(row);
    }
    var box = document.getElementById('toasts');
    box.appendChild(el);
    var timer = setTimeout(close, opts.sticky ? 600000 : (kind === 'err' ? 9000 : 3800));
    function close() { clearTimeout(timer); el.remove(); }
    return close;
  }

  function okToast(title, body) { return toast('ok', title || '完成', body); }

  function errToast(err) {
    var msg = U.niceError(err);
    console.error('[fossil-gui]', msg, err && err.payload);
    return toast('err', '操作未完成', msg, { hint: err && err.hint });
  }

  /* ------------------------------------------------------------------ modal */
  var modalStack = [];

  /** UI.modal({title, body, actions, wide}) → {close, root} */
  function modal(cfg) {
    cfg = cfg || {};
    var mask = h('div.modal-mask');
    var box = h('div.modal' + (cfg.wide ? '.wide' : ''));
    var head = h('div.modal-head', {}, [
      h('h3', { text: cfg.title || '' }),
      h('div.spacer'),
      h('button.icon-btn', {
        html: '<svg><use href="#i-x"/></svg>',
        onclick: function () { close(); }
      })
    ]);
    var bodyEl = h('div.modal-body');
    if (typeof cfg.body === 'string') bodyEl.innerHTML = cfg.body;
    else if (cfg.body) bodyEl.appendChild(cfg.body);
    var foot = h('div.modal-foot');
    (cfg.actions || []).forEach(function (a) {
      foot.appendChild(h('button.btn' + (a.cls ? '.' + a.cls : ''), {
        text: a.label, onclick: function () { a.run && a.run(close); }
      }));
    });
    if ((cfg.actions || []).length) {
      var sp = h('div.spacer');
      foot.insertBefore(sp, foot.firstChild);
    } else {
      foot.style.display = 'none';
    }
    box.appendChild(head); box.appendChild(bodyEl); box.appendChild(foot);
    mask.appendChild(box);
    document.getElementById('modal-root').appendChild(mask);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    modalStack.push(close);
    var first = bodyEl.querySelector('input,textarea,select');
    if (first) setTimeout(function () { first.focus(); }, 30);
    function close() {
      modalStack = modalStack.filter(function (f) { return f !== close; });
      mask.remove();
      cfg.onClose && cfg.onClose();
    }
    return { close: close, root: box, body: bodyEl };
  }

  function confirm(title, message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var m = null;
      m = modal({
        title: title,
        body: h('div', {}, [h('p', { text: message })].concat(opts.extra || [])),
        actions: [
          { label: opts.cancel || '取消', run: function (close) { close(); resolve(false); } },
          { label: opts.ok || '确定', cls: opts.danger ? 'danger' : 'primary',
            run: function (close) { close(); resolve(true); } }
        ]
      });
      m.root.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { m.close(); resolve(false); }
      });
    });
  }

  /** 表单弹窗：fields=[{key,label,type,placeholder,value,options,hint,multiline}] */
  function form(title, fields, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var wrap = h('div');
      var inputs = {};
      fields.forEach(function (f) {
        if (f.type === 'section') { wrap.appendChild(h('div.section-title', { text: f.label })); return; }
        var input;
        if (f.multiline) {
          input = h('textarea.textarea', { placeholder: f.placeholder || '' });
          input.value = f.value || '';
        } else if (f.type === 'select') {
          input = h('select.select');
          (f.options || []).forEach(function (o) {
            var val = typeof o === 'string' ? o : o.value;
            var lab = typeof o === 'string' ? o : o.label;
            input.appendChild(h('option', { value: val, text: lab, selected: val === f.value }));
          });
        } else if (f.type === 'checkbox') {
          input = h('input', { type: 'checkbox' });
          input.checked = !!f.value;
        } else {
          input = h('input.input', { type: f.type || 'text', placeholder: f.placeholder || '' });
          input.value = f.value == null ? '' : f.value;
        }
        inputs[f.key] = input;
        wrap.appendChild(h('div.field', {}, [
          h('label', { text: f.label }),
          input,
          f.hint ? h('div.hint', { text: f.hint }) : null
        ]));
      });
      var m = modal({
        title: title, body: wrap, wide: !!opts.wide,
        actions: [
          { label: '取消', run: function (close) { close(); resolve(null); } },
          { label: opts.ok || '确定', cls: 'primary', run: function (close) {
              var out = {};
              Object.keys(inputs).forEach(function (k) {
                var el = inputs[k];
                out[k] = el.type === 'checkbox' ? el.checked : el.value;
              });
              close(); resolve(out);
            } }
        ]
      });
      Object.keys(inputs).forEach(function (k) {
        inputs[k].addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && !e.shiftKey && inputs[k].tagName !== 'TEXTAREA') {
            e.preventDefault();
            m.root.querySelector('.modal-foot .btn.primary').click();
          }
        });
      });
    });
  }

  /* ----------------------------------------------------------- 命令记录抽屉 */
  var commands = [];

  function pushCommands(list) {
    (list || []).forEach(function (c) { commands.unshift(c); });
    if (commands.length > 300) commands.length = 300;
    renderDrawer();
  }

  function renderDrawer() {
    var body = document.getElementById('drawer-body');
    if (!body || document.getElementById('drawer').hidden) return;
    U.clear(body);
    document.getElementById('drawer-count').textContent = commands.length + ' 条';
    commands.slice(0, 120).forEach(function (c) {
      var item = h('div.log-item', {}, [
        h('div.log-cmd', { onclick: function () { item.classList.toggle('open'); } }, [
          h('span.rc.' + (c.rc === 0 ? 'ok' : 'no'), { text: c.rc === 0 ? 'OK' : String(c.rc) }),
          h('span.txt', { text: c.cmd }),
          h('span.secs', { text: c.secs + 's' })
        ]),
        h('pre.log-out', { text: (c.out || '') + (c.err ? '\n[stderr]\n' + c.err : '') || '(无输出)' })
      ]);
      body.appendChild(item);
    });
  }

  function toggleDrawer(force) {
    var d = document.getElementById('drawer');
    d.hidden = force == null ? !d.hidden : !force;
    if (!d.hidden) renderDrawer();
  }

  /* ------------------------------------------------------------ 差异渲染 */
  var KIND_LABEL = {
    added: '新增', edited: '修改', deleted: '删除', renamed: '重命名', merged: '合并',
    missing: '丢失', conflict: '冲突', extra: '未管理', ignored: '忽略', meta: '属性',
    generated: '生成', same: '未变', error: '错误'
  };
  var KIND_COLOR = {
    added: 'var(--c-added)', edited: 'var(--c-edited)', deleted: 'var(--c-deleted)',
    renamed: 'var(--c-renamed)', merged: 'var(--c-merged)', missing: 'var(--c-missing)',
    conflict: 'var(--c-conflict)', extra: 'var(--c-extra)', ignored: 'var(--muted)',
    meta: 'var(--c-meta)', generated: 'var(--muted)', same: 'var(--muted)'
  };

  function statusBadge(kind, label) {
    return h('span.status-badge.k-' + kind, { text: label || KIND_LABEL[kind] || kind });
  }

  /** 统一/并排差异渲染；payload 为后端 diff 接口返回的数据 */
  function renderDiff(payload, mode) {
    var host = h('div');
    var files = (payload && payload.files) || [];
    if (!files.length) {
      host.appendChild(h('div.empty', {}, [
        h('svg', { html: '<use href="#i-eye"/>' }),
        h('h3', { text: '没有差异' }),
        h('p', { text: '这个范围里的文件内容是一致的。' })
      ]));
      return host;
    }
    files.forEach(function (f) {
      var block = h('div.diff-file');
      var head = h('div.diff-file-head', {}, [
        h('span.grow', { text: f.path }),
        h('span.stat', { html: '<span class="add">+' + (f.adds || 0) + '</span> ' +
                                '<span class="del">−' + (f.dels || 0) + '</span>' })
      ]);
      block.appendChild(head);
      if (f.binary) {
        block.appendChild(h('div.pane', { text: '（二进制文件，无法逐行比较）', style: { padding: '10px 12px' } }));
        host.appendChild(block); return;
      }
      if (mode === 'split') {
        block.appendChild(renderSplit(f, payload.sideBySide && payload.sideBySide[f.path]));
      } else {
        block.appendChild(renderUnified(f));
      }
      host.appendChild(block);
    });
    return host;
  }

  function line(cls, ln, rn, sign, text) {
    return h('div.dline.' + cls, {}, [
      h('span.ln', { text: ln == null ? '' : ln }),
      h('span.ln', { text: rn == null ? '' : rn }),
      h('span.sign', { text: sign }),
      h('span.txt', { text: text.length ? text : ' ' })
    ]);
  }

  function renderUnified(f) {
    var box = h('div');
    (f.hunks || []).forEach(function (hk) {
      box.appendChild(h('div.diff-hunk-head', { text: hk.header }));
      var lo = hk.oldStart, ln = hk.newStart;
      hk.lines.forEach(function (l) {
        if (l.t === 'del') { box.appendChild(line('del', lo++, null, '−', l.text)); }
        else if (l.t === 'add') { box.appendChild(line('add', null, ln++, '+', l.text)); }
        else if (l.t === 'meta') { box.appendChild(line('meta', null, null, '∅', l.text)); }
        else { box.appendChild(line('ctx', lo++, ln++, ' ', l.text)); }
      });
    });
    return box;
  }

  function renderSplit(f, sbs) {
    if (!sbs) return renderUnified(f);
    var wrap = h('div');
    sbs.forEach(function (hk) {
      wrap.appendChild(h('div.diff-hunk-head', { text: hk.header }));
      var grid = h('div.split-diff');
      var left = h('div.col'), right = h('div.col');
      function side(col, rows) {
        rows.forEach(function (r) {
          col.appendChild(h('div.sd-line.' + r.t, {}, [
            h('span.ln', { text: r.n == null ? '' : r.n }),
            h('span.txt', { text: r.text.length ? r.text : ' ' })
          ]));
        });
      }
      side(left, hk.left); side(right, hk.right);
      grid.appendChild(left); grid.appendChild(right);
      wrap.appendChild(grid);
    });
    return wrap;
  }

  /* ------------------------------------------------------------- 小工具 */
  function iconBtn(id, title) {
    return h('button.icon-btn', { id: id, title: title, html: '<svg><use href="#i-' + id + '"/></svg>' });
  }

  function svgIcon(name, cls) {
    return h('span' + (cls ? '.' + cls : ''), { html: '<svg><use href="#i-' + name + '"/></svg>' });
  }

  function loading(text) {
    return h('div.empty', {}, [h('div.spinner'), h('p', { text: text || '载入中…' })]);
  }

  function hashChip(hash, onClick) {
    var el = h('span.chip.hash' + (onClick ? '.outline' : ''), {
      text: U.shortHash(hash, 12), title: hash || ''
    });
    if (onClick) { el.style.cursor = 'pointer'; el.addEventListener('click', onClick); }
    return el;
  }

  function copyText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy');
      ta.remove();
      okToast('已复制到剪贴板');
    } catch (e) { errToast(e); }
  }

  global.FG = global.FG || {};
  global.FG.ui = {
    toast: toast, ok: okToast, error: errToast, modal: modal, confirm: confirm, form: form,
    log: { push: pushCommands, render: renderDrawer, toggle: toggleDrawer,
           all: function () { return commands; },
           clear: function () { commands = []; renderDrawer(); } },
    badge: statusBadge, renderDiff: renderDiff, iconBtn: iconBtn, svg: svgIcon,
    loading: loading, hashChip: hashChip, copy: copyText,
    KIND_LABEL: KIND_LABEL, KIND_COLOR: KIND_COLOR
  };
  global.toast = toast;
})(window);
