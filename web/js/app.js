/* 应用主循环：状态存储、视图路由、全局快捷键与自动刷新。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  var state = {
    info: null,          // app_info：fossil 版本、偏好、最近仓库
    session: null,       // 当前仓库会话
    bootstrap: null,     // 打开仓库后的汇总数据
    status: null,        // fossil status 解析结果
    branches: [], tags: [], repoInfo: null, stats: null,
    view: 'welcome',
    error: ''
  };
  FG.state = state;

  var VIEW_META = {
    welcome: { title: '仓库', nav: 'welcome' },
    status: { title: '状态', nav: 'status' },
    timeline: { title: '时间线', nav: 'timeline' },
    files: { title: '文件', nav: 'files' },
    branches: { title: '分支', nav: 'branches' },
    tags: { title: '标签', nav: 'tags' },
    sync: { title: '同步', nav: 'sync' },
    settings: { title: '设置', nav: 'settings' }
  };

  /* ------------------------------------------------------------------ 路由 */
  function go(name, opts) {
    if (!VIEW_META[name]) name = 'welcome';
    if (requiresRepo(name) && !state.session) {
      ui.toast('info', '请先打开一个仓库', '在“仓库”页选择已有仓库，或新建 / 克隆一个。');
      name = 'welcome';
    }
    state.view = name;
    ui.log.toggle(false);
    U.qsa('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === name);
    });
    Object.keys(VIEW_META).forEach(function (k) {
      var el = document.getElementById('view-' + k);
      if (el) el.hidden = (k !== name);
    });
    document.getElementById('view-title').textContent = VIEW_META[name].title;
    renderView(name, opts);
    api.rpc('set_settings', { lastView: name }).catch(function () { });
    updateChrome();
  }
  FG.go = go;

  function requiresRepo(name) { return name !== 'welcome'; }

  function renderView(name, opts) {
    var host = document.getElementById('view-' + name);
    var view = FG.views[name];
    if (!view || !host) return;
    U.clear(host);
    try {
      view.render(host, opts || {});
    } catch (e) {
      console.error(e);
      host.appendChild(h('div.empty', {}, [
        h('h3', { text: '这个页面渲染出错了' }),
        h('p', { text: U.niceError(e) })
      ]));
    }
  }
  FG.renderView = renderView;

  /* ------------------------------------------------------------ 顶栏与侧栏 */
  function updateChrome() {
    var s = state.session;
    var chips = U.clear(document.getElementById('repo-chips'));
    var rail = document.getElementById('rail-repo');
    var bc = document.getElementById('badge-changes');
    var bb = document.getElementById('badge-branches');

    U.qsa('.nav-item').forEach(function (b) {
      b.disabled = requiresRepo(b.dataset.view) && !s;
    });

    if (!s) {
      rail.innerHTML = '';
      rail.appendChild(h('span.sub', { text: '未打开仓库' }));
      bc.classList.remove('show');
      bb.classList.remove('show');
      return;
    }
    var st = state.status;
    var openCount = st ? st.changes.filter(function (c) { return c.kind !== 'extra'; }).length : 0;
    var conflict = st && st.hasConflict;
    if (openCount) {
      bc.textContent = openCount;
      bc.classList.add('show');
      bc.classList.toggle('alert', !!conflict);
    } else { bc.classList.remove('show'); }

    var live = state.branches.filter(function (b) { return !b.closed; });
    bb.textContent = live.length;
    bb.classList.toggle('show', live.length > 1);

    var head = (st && st.checkout) || {};
    chips.appendChild(h('span.chip', {}, [h('span.dot', { style: { background: branchColor(st && st.branch) } }),
                                         st ? st.branch || '（无分支）' : '—']));
    if (head.hash) {
      chips.appendChild(h('span.chip.hash.outline', {
        text: U.shortHash(head.hash, 10), title: head.hash,
        onclick: function () { ui.copy(head.hash); }
      }));
    }
    if (openCount) {
      chips.appendChild(h('span.chip' + (conflict ? '.k-conflict' : ''), {
        text: conflict ? openCount + ' 项改动 · 有冲突' : openCount + ' 项改动'
      }));
    } else if (s.hasCheckout) {
      chips.appendChild(h('span.chip.muted', { text: '项目目录干净' }));
    }
    if (!s.hasCheckout) chips.appendChild(h('span.chip', { text: '只读（无项目目录）' }));

    rail.innerHTML = '';
    rail.appendChild(h('b', { text: s.name }));
    if (s.info && s.info.description) rail.appendChild(h('div.sub', { text: s.info.description }));
    rail.appendChild(h('div.sub', { text: s.repo, title: s.repo }));

    var sb = document.getElementById('sb-left');
    sb.innerHTML = '';
    sb.appendChild(document.createTextNode('fossil ' + (state.info ? state.info.fossilVersion.replace(/^This is fossil version /, '') : '')));
    if (s.info) {
      sb.appendChild(document.createTextNode(' · '));
      sb.appendChild(h('b', { text: s.info.checkins + ' 个版本' }));
      sb.appendChild(document.createTextNode(' · 仓库 ' + U.bytes(s.info.fileSize || 0)));
    }
    document.getElementById('sb-right').textContent = s.checkout || '';
  }
  FG.updateChrome = updateChrome;

  function branchColor(name) {
    var hit = state.branches.filter(function (b) { return b.name === name; })[0];
    return hit ? hit.color : U.colorFor(name);
  }
  FG.branchColor = branchColor;

  /* -------------------------------------------------------------- 数据刷新 */
  function applyBootstrap(data) {
    if (!data) return;
    state.bootstrap = data;
    state.session = data.session || state.session;
    state.branches = data.branches || [];
    state.tags = data.tags || [];
    state.repoInfo = data.repoInfo || null;
    state.stats = data.stats || null;
    state.status = data.status || null;
    state.remoteUrl = data.remoteUrl || '';
    if (data.errors && data.errors.status) state.status = null;
    updateChrome();
  }
  FG.applyBootstrap = applyBootstrap;

  /** 重新拉取当前仓库的整体状态（会话 + 分支 + 标签 + 报头） */
  function reload(opts) {
    if (!state.session) { renderWelcomeAfterClose(); return Promise.resolve(); }
    return api.rpc('refresh').then(function (data) {
      applyBootstrap(data);
      if (!opts || opts.rerender !== false) renderView(state.view, opts && opts.viewOpts || {});
      updateChrome();
    }).catch(function (e) {
      state.error = U.niceError(e);
      ui.error(e);
    });
  }
  FG.reload = reload;

  function refreshStatus() {
    if (!state.session || !state.session.hasCheckout) return Promise.resolve(null);
    return api.rpc('status').then(function (st) {
      state.status = st;
      updateChrome();
      return st;
    }).catch(function (e) {
      if (state.view === 'status') ui.error(e);
      return null;
    });
  }
  FG.refreshStatus = refreshStatus;

  function openRepo(path) {
    return api.guarded('正在打开仓库…', function () { return api.rpc('open_path', path); })
      .then(function (data) {
        applyBootstrap(data);
        go(data.session && data.session.hasCheckout ? 'status' : 'timeline');
        ui.ok('已打开 ' + (data.session ? data.session.name : ''));
        return data;
      }).catch(ui.error);
  }
  FG.openRepo = openRepo;

  function renderWelcomeAfterClose() {
    state.session = null; state.status = null; state.branches = []; state.tags = [];
    updateChrome();
    go('welcome');
  }

  /* ------------------------------------------------------------ 自动刷新 */
  var pollTimer = null;
  function startPolling() {
    stopPolling();
    if (!(state.info && state.info.settings && state.info.settings.autoRefresh)) return;
    pollTimer = setInterval(function () {
      if (document.hidden || state.view === 'welcome' || state.view === 'settings') return;
      if (!state.session || !state.session.hasCheckout) return;
      api.rpc('quick_check').then(function (q) {
        if (!q || !q.hasCheckout) return;
        var changed = !state.status ||
          JSON.stringify(q.counts) !== JSON.stringify(state.status.counts) ||
          q.checkout.hash !== (state.status.checkout || {}).hash;
        if (changed && state.view === 'status') {
          return refreshStatus().then(function () { renderView('status'); });
        }
        if (changed) reload();
      }).catch(function () { });
    }, 8000);
  }
  FG.restartPolling = startPolling;
  function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

  /* ---------------------------------------------------------------- 快捷键 */
  function bindKeys() {
    document.addEventListener('keydown', function (e) {
      var typing = /input|textarea|select/i.test((e.target.tagName || ''));
      if (e.key === 'F5') { e.preventDefault(); reload(); return; }
      if (e.ctrlKey && !e.altKey && !typing) {
        var idx = ['1', '2', '3', '4', '5', '6', '7', '8'].indexOf(e.key);
        if (idx >= 0) { e.preventDefault(); go(Object.keys(VIEW_META)[idx]); return; }
      }
      if (e.ctrlKey && e.key === 'Enter' && state.view === 'status') {
        e.preventDefault();
        var btn = document.getElementById('btn-commit');
        if (btn && !btn.disabled) btn.click();
        return;
      }
      // 宿主 WebView 默认允许 Ctrl+滚轮 / Ctrl+± 缩放整页；这里一律拦掉，
      // 保证窗口里任何时刻的排版都是设计好的那一套，不会越滚越歪。
      if (e.ctrlKey && !e.altKey && ['=', '+', '-', '_', '0'].indexOf(e.key) >= 0) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape') {
        var stack = document.querySelectorAll('#modal-root .modal-mask');
        if (stack.length) stack[stack.length - 1].remove();
        else ui.log.toggle(false);
      }
    });
    document.addEventListener('wheel', function (e) {
      if (e.ctrlKey) e.preventDefault();
    }, { passive: false });
  }

  /* ---------------------------------------------------------------- 启动 */
  function boot() {
    document.getElementById('btn-refresh').addEventListener('click', function () { reload(); });
    document.getElementById('btn-theme').addEventListener('click', toggleTheme);
    document.getElementById('btn-console').addEventListener('click', function () { ui.log.toggle(); });
    document.getElementById('btn-close-drawer').addEventListener('click', function () { ui.log.toggle(false); });
    document.getElementById('btn-clear-log').addEventListener('click', function () {
      FG.ui.log.clear(); api.rpc('clear_command_log').catch(function () { });
    });
    document.getElementById('btn-sync').addEventListener('click', function () {
      if (!state.session) return ui.toast('info', '请先打开仓库');
      go('sync');
    });
    U.qsa('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () { if (!b.disabled) go(b.dataset.view); });
    });
    var search = document.getElementById('global-search');
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        go('timeline', { search: search.value });
      }
    });
    bindKeys();

    api.waitReady(20000).then(function () { return api.rpc('app_info'); })
      .then(function (info) {
        state.info = info;
        applyTheme(info.settings.theme || 'light');
        if (info.session) {
          state.session = info.session;
          return api.rpc('refresh').then(function (data) { applyBootstrap(data); });
        }
      })
      .then(function () {
        var last = (state.info && state.info.settings.lastView) || 'welcome';
        go(state.session ? last : 'welcome');
        startPolling();
      })
      .catch(function (e) {
        console.error(e);
        document.getElementById('app').hidden = false;
        var host = document.getElementById('view-welcome');
        U.clear(host);
        host.appendChild(h('div.empty', {}, [
          h('h3', { text: '界面无法启动' }),
          h('p', { text: U.niceError(e) }),
          h('p.muted', { text: '请确认已安装 WebView2 运行时，且 .venv 中的 pywebview 可用。' })
        ]));
      });
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    var b = document.getElementById('btn-theme');
    if (b) b.textContent = theme === 'dark' ? '◑' : '◐';
  }
  function toggleTheme() {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    api.rpc('set_settings', { theme: next }).catch(function () { });
  }

  function showApp() { document.getElementById('app').hidden = false; }

  document.addEventListener('DOMContentLoaded', function () {
    showApp();
    boot();
  });
  if (document.readyState !== 'loading') { showApp(); boot(); }

  FG.welcomeMounted = false;
  function onWelcomeClosed() { renderWelcomeAfterClose(); }
  FG.onRepoClosed = onWelcomeClosed;
})(window);
