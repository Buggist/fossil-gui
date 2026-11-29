/* 状态页：本地改动清单 + 差异预览 + 提交。图形化的 commit / revert / add / ignore。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  var selected = {};        // path -> true
  var previewMode = 'unified';
  var previewPath = null;   // null = 预览全部选中
  var lastMessage = '';

  function selectedPaths() { return Object.keys(selected).filter(function (k) { return selected[k]; }); }

  function render(host) {
    var st = FG.state.status;
    if (!st) { host.appendChild(ui.loading('读取项目目录状态…')); load(host); return; }
    if (!FG.state.session || !FG.state.session.hasCheckout) {
      host.appendChild(h('div.empty', {}, [
        h('svg', { html: '<use href="#i-files"/>' }),
        h('h3', { text: '当前仓库还没有项目目录' }),
        h('p', { text: '历史、分支、标签都可以只读浏览；要提交改动，先选择一个文件夹作为项目目录。' }),
        h('button.btn.primary', { text: '选择项目目录…', onclick: function () { checkoutHere(host); } })
      ]));
      return;
    }
    host.className = 'view no-pad';
    // 左：改动清单 + 提交框；右：差异预览。两栏同高，各自滚动。
    var split = h('div.split');
    var left = leftPane(st);
    left.appendChild(commitPane(st));
    split.appendChild(left);
    split.appendChild(rightPane());
    host.appendChild(split);
    syncSelection(st);
  }

  function load(host) {
    api.rpc('status').then(function (st) {
      FG.state.status = st;
      U.clear(host);
      render(host);
      FG.updateChrome();
    }).catch(function (e) { U.clear(host); host.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })])); });
  }

  function checkoutHere(host) {
    api.rpc('choose', 'dir').then(function (res) {
      if (res.cancelled) return;
      return api.guarded('正在关联项目目录…', function () { return api.rpc('checkout_here', res.path); })
        .then(function () { return FG.reload(); }).then(function () { ui.ok('已关联项目目录', res.path); });
    }).catch(ui.error);
  }

  /* ------------------------------------------------------------- 左：改动列表 */
  function leftPane(st) {
    var rows = st.changes || [];
    var real = rows.filter(function (c) { return c.kind !== 'extra'; });
    var extras = rows.filter(function (c) { return c.kind === 'extra'; });

    var pane = h('div.pane', { style: { maxWidth: '620px' } });
    var head = h('div.pane-head', {}, [
      h('strong', { text: '本地改动' }),
      h('span.chip', { text: real.length + ' 项' }),
      st.hasConflict ? h('span.chip.k-conflict', { text: '有冲突' }) : null,
      h('div.spacer'),
      h('button.btn.sm', { text: '全部加入管理', title: 'fossil addremove：新增文件纳入、丢失文件记为删除',
                           onclick: function () { act('add_new_and_missing', []); } }),
      h('button.btn.sm', { text: '撤销上次', title: 'fossil undo：撤销最近一次对项目目录的改动',
                           onclick: function () { undoLast(); } }),
      h('button.icon-btn', { title: '刷新', html: '<svg><use href="#i-refresh"/></svg>',
                             onclick: function () { FG.reload(); } })
    ]);
    pane.appendChild(head);

    var body = h('div.pane-body');
    if (!st.mergePending && (st.mergedFrom || []).length) {
      body.appendChild(h('div.banner.info', { style: { background: 'var(--surface-2)', color: 'var(--muted)' } }, [
        h('svg', { html: '<use href="#i-branch"/>' }),
        h('span', { text: '当前版本是一次合并的结果，来自 ' +
          st.mergedFrom.map(function (m) { return U.shortHash(m.text.split(' ')[0], 10); }).join('、') +
          '。这只是历史说明，不需要额外处理。' })
      ]));
    }
    if (st.mergePending) {
      body.appendChild(h('div.banner.info', {}, [
        h('svg', { html: '<use href="#i-branch"/>' }),
        h('span', { text: '合并进行中：' + (st.mergeContributors || []).map(function (m) { return U.shortHash(m.text, 10); }).join('、') }),
        h('button.btn.sm', { text: '放弃合并', onclick: function () { unmerge(); } })
      ]));
    }
    if (st.hasConflict) {
      var paths = rows.filter(function (c) { return c.kind === 'conflict'; }).map(function (c) { return c.path; });
      body.appendChild(h('div.banner.alert', {}, [
        h('svg', { html: '<use href="#i-warn"/>' }),
        h('span', { text: paths.length + ' 个文件存在合并冲突，需要先解决冲突才能提交。' }),
        h('button.btn.sm', { text: '逐块解决…', onclick: function () { openConflict(paths[0], paths); } })
      ]));
    }
    if (!rows.length) {
      body.appendChild(h('div.empty', {}, [
        h('svg', { html: '<use href="#i-check"/>' }),
        h('h3', { text: '项目目录很干净' }),
        h('p', { text: '当前项目目录下没有未提交的改动，也没有未纳入管理的文件。' })
      ]));
    } else {
      // 只有未纳管文件时，明确说“没有要提交的东西”，避免用户以为漏了什么
      if (!real.length && extras.length) {
        body.appendChild(h('div.banner.warn', {}, [
          h('svg', { html: '<use href="#i-warn"/>' }),
          h('span', { text: '没有待提交的改动，但有 ' + extras.length + ' 个文件还没纳入版本管理。' +
                              '需要的话点“加入”，不想看见就点“忽略”。' })
        ]));
      }
      body.appendChild(changeTable('将提交的改动', real, st));
      if (extras.length) body.appendChild(changeTable('未纳入管理的文件', extras, st));
    }

    pane.appendChild(body);
    return pane;
  }

  function changeTable(title, items, st) {
    if (!items.length) return h('div');
    var group = h('div');
    var commitable = items.filter(function (c) { return c.commitable; });
    var allOn = commitable.length > 0 && commitable.every(function (c) { return selected[c.path]; });
    group.appendChild(h('div.group-head', {}, [
      h('input', {
        type: 'checkbox', checked: allOn, onclick: function (e) {
          items.forEach(function (c) { selected[c.path] = e.target.checked; });
          FG.renderView('status');
        }
      }),
      h('span', { text: title }),
      h('span.cnt', { text: '(' + items.length + ')' })
    ]));
    var table = h('table.rows');
    var tbody = h('tbody');
    items.forEach(function (c) { tbody.appendChild(changeRow(c, st)); });
    table.appendChild(tbody);
    group.appendChild(table);
    return group;
  }

  function changeRow(c, st) {
    var box = h('input', { type: 'checkbox', checked: !!selected[c.path] });
    box.addEventListener('change', function () {
      selected[c.path] = box.checked;
      tr.classList.toggle('sel', box.checked);
      updatePreview();
      refreshCommitCount();
    });
    var parts = U.pathSplit(c.path);
    var pathCell = h('span.path', {}, [
      parts.dir ? h('span.dir', { text: parts.dir }) : null,
      document.createTextNode(parts.name)
    ]);
    var tr = h('tr' + (c.kind === 'conflict' ? '.conflict' : '') + (selected[c.path] ? '.sel' : ''), {});
    tr.appendChild(h('td', { style: { width: '30px' } }, [box]));
    tr.appendChild(h('td', { style: { width: '86px' } }, [ui.badge(c.kind, c.label)]));
    tr.appendChild(h('td.grow', {}, [pathCell]));
    tr.appendChild(h('td.num', {
      html: (c.adds != null ? '<span style="color:var(--c-added)">+' + c.adds + '</span> ' +
                              '<span style="color:var(--c-deleted)">−' + (c.dels || 0) + '</span>' : '')
    }));
    tr.appendChild(h('td', { style: { width: '158px' } }, [rowActions(c)]));
    tr.addEventListener('dblclick', function () {
      ui.copy(c.path);
    });
    tr.addEventListener('click', function (e) {
      if (/input|button/i.test(e.target.tagName)) return;
      previewPath = c.path;
      updatePreview();
    });
    return tr;
  }

  function rowActions(c) {
    var acts = h('div.row-actions');
    function add(label, title, fn) {
      acts.appendChild(h('button', { text: label, title: title, onclick: function (e) { e.stopPropagation(); fn(); } }));
    }
    if (c.kind === 'conflict') { add('解决', '逐块选择保留哪一侧', function () { openConflict(c.path); }); }
    else if (c.kind === 'extra') { add('打开', '用系统默认程序打开', function () { api.rpc('reveal', c.path, true).catch(ui.error); }); }
    else { add('差异', '查看这个文件的差异', function () { previewPath = c.path; updatePreview(); }); }
    if (c.kind === 'extra') {
      add('加入', 'fossil add：纳入版本管理', function () { act('add_files', [c.path]); });
      add('忽略', '把文件名加入仓库的 ignore-glob', function () { ignoreOne(c.path); });
    }
    if (c.kind === 'missing') add('删除', 'fossil delete：把丢失记录为删除', function () { act('delete_files', [c.path], true); });
    if (c.kind === 'added' && !c.isDir) add('打开', '用系统默认程序打开', function () { api.rpc('reveal', c.path, true).catch(ui.error); });
    if (c.kind === 'edited' || c.kind === 'missing') add('撤销', 'fossil revert：恢复成仓库里的版本', function () { act('revert_files', [c.path]); });
    if (c.kind !== 'extra') add('删除记录', 'fossil rm：从版本管理移除并删掉文件', function () { act('delete_files', [c.path], false); });
    return acts;
  }

  /* ----------------------------------------------------------- 右：差异预览 */
  function rightPane() {
    var pane = h('div.pane');
    var head = h('div.pane-head', {}, [
      h('strong', { text: '差异预览' }),
      h('div.spacer'),
      h('div.seg', {}, [
        h('button' + (previewMode === 'unified' ? '.on' : ''), { text: '统一', onclick: function () { previewMode = 'unified'; renderPreview(); } }),
        h('button' + (previewMode === 'split' ? '.on' : ''), { text: '并排', onclick: function () { previewMode = 'split'; renderPreview(); } })
      ]),
      h('button.btn.sm', { text: '复制', onclick: function () { ui.copy(latestDiff && latestDiff.raw || ''); } })
    ]);
    var body = h('div.pane-body', { id: 'diff-body' });
    pane.appendChild(head);
    pane.appendChild(body);
    setTimeout(renderPreview, 0);
    return pane;
  }

  var latestDiff = null;

  function renderPreview() {
    var body = document.getElementById('diff-body');
    if (!body) return;
    U.clear(body);
    body.appendChild(ui.loading('计算差异…'));
    var paths = previewPath ? [previewPath] : selectedPaths().filter(function (p) {
      var c = (FG.state.status.changes || []).filter(function (x) { return x.path === p; })[0];
      return c && c.commitable && c.kind !== 'extra' && c.kind !== 'missing';
    });
    if (!paths.length && !previewPath) {
      // 没有勾选时展示全仓库差异，避免空白
      paths = [];
    }
    var req;
    if (paths.length === 1) req = api.rpc('diff', paths[0]);
    else if (paths.length > 1) req = multiDiff(paths);
    else req = api.rpc('diff');
    req.then(function (data) {
      U.clear(body);
      var payload = Array.isArray(data) ? mergeDiffParts(data) : data;
      latestDiff = payload;
      body.appendChild(ui.renderDiff(payload, previewMode));
    }).catch(function (e) {
      U.clear(body);
      body.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })]));
    });
  }

  /** fossil 的 diff 一次只接受一组路径，多选时逐个取再合并 */
  function multiDiff(paths) {
    var chain = Promise.resolve([]);
    paths.slice(0, 12).forEach(function (p) {
      chain = chain.then(function (acc) {
        return api.rpc('diff', p).then(function (d) { acc.push(d); return acc; });
      });
    });
    return chain;
  }

  function mergeDiffParts(parts) {
    var out = { files: [], sideBySide: {}, raw: '', empty: !parts.length };
    parts.forEach(function (p) {
      out.files = out.files.concat(p.files || []);
      Object.keys(p.sideBySide || {}).forEach(function (k) { out.sideBySide[k] = p.sideBySide[k]; });
      out.raw += (p.raw || '') + '\n';
    });
    return out;
  }

  function updatePreview() {
    previewPath = null;
    renderPreview();
  }

  /* ----------------------------------------------------------- 下：提交区 */
  function commitPane(st) {
    var foot = h('div.pane-foot');
    var msg = h('textarea.textarea', { placeholder: '提交说明（Ctrl+Enter 提交）' });
    msg.value = lastMessage;
    var body = st.changes || [];
    var commitable = body.filter(function (c) { return c.commitable; });
    var boxes = {};

    foot.appendChild(h('div.commit-box', {}, [
      h('div.row', {}, [
        h('strong', { text: '提交', style: { fontSize: '13px' } }),
        countChip(),
        h('div.spacer'),
        h('span.muted', { text: commitable.length ? '只提交勾选的文件；未勾选的改动留在项目目录里' : '' })
      ]),
      h('div', { style: { marginTop: '7px' } }, [msg]),
      h('div.commit-opts', {}, [
        opt('amend', '改写最后一次提交'),
        branchSelect(),
        opt('close', '提交后关闭分支'),
        opt('empty', '允许空提交'),
        opt('sync', '提交前先同步'),
        tagField(),
        h('div.spacer')
      ]),
      h('div.commit-go', {}, [
        h('button.btn.primary', { id: 'btn-commit', text: '提交改动', onclick: function () { doCommit(); } }),
        h('span.muted', { text: 'Ctrl+Enter' }),
        h('div.spacer'),
        h('span.muted', { text: '提交用户：' + ((FG.state.info && FG.state.info.settings.username) || st.user || '默认') })
      ])
    ]));

    function countChip() {
      var n = selectedPaths().length;
      return h('span.chip', { id: 'commit-count', text: '已选 ' + n + ' / ' + commitable.length + ' 项' });
    }
    function opt(key, label) {
      var cb = h('input', { type: 'checkbox', id: 'opt-' + key });
      boxes[key] = cb;
      return h('label.switch', {}, [cb, h('span', { text: label })]);
    }

    // 「改写最后一次提交」与分支/标签/文件勾选是互斥的：fossil amend 只改那条
    // 已有提交展示出来的东西（说明、作者、时间、标签），不会产生新版本。
    boxes.amend.addEventListener('change', function () { applyAmendMode(); });
    setTimeout(applyAmendMode, 0);

    function applyAmendMode() {
      var on = boxes.amend.checked;
      var btn = document.getElementById('btn-commit');
      if (btn) btn.textContent = on ? '改写提交' : '提交改动';
      ['close', 'empty'].forEach(function (k) {
        if (!boxes[k]) return;
        boxes[k].disabled = on;
        if (on) boxes[k].checked = false;
        boxes[k].parentNode.style.opacity = on ? '0.45' : '';
      });
      var sel = document.getElementById('commit-branch');
      var tag = document.getElementById('commit-tag');
      if (sel) sel.disabled = on;
      if (tag) { tag.disabled = on; tag.style.opacity = on ? '0.45' : ''; }
      if (sel) sel.style.opacity = on ? '0.45' : '';
      var hint = document.querySelector('#view-status .commit-box .row .muted');
      if (hint) hint.textContent = on ? '只改最近一次提交的说明，不会产生新版本'
        : (commitable.length ? '只提交勾选的文件；未勾选的改动留在项目目录里' : '');
    }
    function branchSelect() {
      var sel = h('select.select', { id: 'commit-branch', style: { width: 'auto', padding: '4px 8px', fontSize: '12px' } });
      sel.appendChild(h('option', { value: '', text: '提交到当前分支：' + st.branch }));
      (FG.state.branches || []).forEach(function (b) {
        if (b.closed || b.name === st.branch) return;
        sel.appendChild(h('option', { value: b.name, text: '切换到分支：' + b.name }));
      });
      sel.appendChild(h('option', { value: '@new', text: '新建分支…' }));
      sel.addEventListener('change', function () {
        if (sel.value === '@new') newBranchFromCommit(sel);
      });
      return h('span', {}, [document.createTextNode('分支 '), sel]);
    }
    function tagField() {
      var inp = h('input.mini-input', { id: 'commit-tag', placeholder: '标签（可选）' });
      return h('span', {}, [document.createTextNode('标签 '), inp]);
    }
    function newBranchFromCommit(sel) {
      ui.form('新建分支', [{ key: 'name', label: '分支名', placeholder: '例如 feature/换行策略' }], { ok: '创建' })
        .then(function (v) {
          if (!v || !v.name) { sel.value = ''; return; }
          sel.innerHTML = '';
          sel.appendChild(h('option', { value: v.name, text: '提交到新分支：' + v.name, selected: true }));
        });
    }
    return foot;
  }

  function refreshCommitCount() {
    var el = document.getElementById('commit-count');
    if (!el) return;
    var commitable = (FG.state.status.changes || []).filter(function (c) { return c.commitable; }).length;
    el.textContent = '已选 ' + selectedPaths().length + ' / ' + commitable + ' 项';
  }

  function syncSelection(st) {
    if (!st || !st.changes) return;
    var seen = {};
    st.changes.forEach(function (c) { seen[c.path] = true; if (!(c.path in selected)) selected[c.path] = c.commitable; });
    Object.keys(selected).forEach(function (k) { if (!seen[k]) delete selected[k]; });
  }

  /* ------------------------------------------------------------- 动作实现 */
  function act(method, a1, a2) {
    ui.log.toggle(false);
    api.guarded('正在执行…', function () { return api.rpc(method, a1, a2); })
      .then(function (st) {
        if (st && st.changes) { FG.state.status = st; }
        return FG.reload();
      })
      .then(function () { ui.ok('完成', methodLabel(method)); })
      .catch(ui.error);
  }

  function methodLabel(m) {
    return { add_files: '已加入版本管理', add_new_and_missing: '已同步新增/丢失文件',
             delete_files: '已删除', revert_files: '已恢复为仓库版本' }[m] || '';
  }

  function ignoreOne(path) {
    var base = U.pathSplit(path).name;
    var ext = /\.[a-z0-9]+$/i.exec(base);
    var pattern = ext ? '*' + ext[0] : base;
    ui.confirm('忽略这类文件？', '把 “' + pattern + '” 加入仓库的 ignore-glob，以后不再提示未纳入管理。',
      { ok: '忽略' }).then(function (yes) {
        if (!yes) return;
        api.rpc('ignore_files', [pattern]).then(function () {
          return FG.reload();
        }).then(function () { ui.ok('已忽略', pattern); }).catch(ui.error);
      });
  }

  function undoLast() {
    api.rpc('undo_status').then(function (info) {
      if (!info.available) { ui.toast('info', '没有可撤销的操作', 'fossil 的撤销日志是空的。'); return; }
      ui.confirm('撤销最近一次操作？', 'fossil undo 会把项目目录恢复到最近一次改动之前。', { ok: '撤销' })
        .then(function (yes) {
          if (!yes) return;
          api.guarded('正在撤销…', function () { return api.rpc('undo_last'); })
            .then(function () { return FG.reload(); }).then(function () { ui.ok('已撤销'); }).catch(ui.error);
        });
    }).catch(ui.error);
  }

  function unmerge() {
    ui.confirm('放弃当前合并？', '用 fossil undo 把合并带来的文件改动全部还原。', { ok: '放弃合并', danger: true })
      .then(function (yes) {
        if (!yes) return;
        api.guarded('正在回退合并…', function () { return api.rpc('unmerge'); })
          .then(function () { return FG.reload(); }).then(function () { ui.ok('已放弃合并'); }).catch(ui.error);
      });
  }

  function doCommit() {
    var msg = document.querySelector('#view-status .textarea');
    var text = msg ? msg.value : '';
    var paths = selectedPaths();
    var st = FG.state.status;
    var commitable = (st.changes || []).filter(function (c) { return c.commitable; });

    if (optOn('opt-amend')) {
      if (!text.trim()) { ui.toast('info', '请填写新的提交说明'); return; }
      lastMessage = '';
      api.guarded('正在改写提交…', function () { return api.rpc('amend', { comment: text }); })
        .then(function (res) {
          return FG.reload().then(function () {
            ui.ok('已改写提交说明', res && res.hash ? U.shortHash(res.hash, 12) : '');
          });
        })
        .catch(ui.error);
      return;
    }

    if (!text.trim() && !paths.length) { ui.toast('info', '请填写提交说明'); return; }
    if (!paths.length && !commitable.length) { ui.toast('info', '没有勾选要提交的文件'); return; }
    var branchSel = document.getElementById('commit-branch');
    var branch = branchSel && branchSel.value ? branchSel.value : '';
    if (branch === '@new') branch = '';
    if (branchSel && branchSel.options[branchSel.selectedIndex].text.indexOf('切换到分支') === 0) branch = '';
    var payload = {
      message: text,
      paths: paths,
      branch: branch,
      close_branch: optOn('opt-close'),
      allow_empty: optOn('opt-empty'),
      sync: optOn('opt-sync'),
      tag: (document.getElementById('commit-tag') || {}).value || '',
      allow_conflict: false
    };
    lastMessage = text;
    api.guarded('正在提交…', function () { return api.rpc('commit', payload); })
      .then(function (res) {
        selected = {};
        return FG.reload().then(function () {
          ui.ok('已提交 ' + U.shortHash(res.hash, 12), res.tagNote || '');
          if (res.status && res.status.changes && res.status.changes.length) {
            var left = res.status.changes.filter(function (c) { return c.commitable; }).length;
            if (left) ui.toast('info', '还有 ' + left + ' 项未提交', '这些改动没有勾选，仍留在项目目录里。');
          }
        });
      })
      .catch(function (e) {
        var p = e.payload || {};
        if (p.action === 'crlf' && p.crlfPaths && p.crlfPaths.length) {
          ui.toast('err', '提交被 fossil 拦下', p.crlf.join ? '' : (e.message || ''), {
            hint: e.hint,
            sticky: true,
            actions: [{ label: '按 CRLF 纳入管理', primary: true, run: function () {
                api.rpc('mark_crlf', p.crlfPaths).then(function (d) {
                  ui.ok('已加入 crlf-glob', (d.added || []).join(' '));
                }).catch(ui.error);
              } }]
          });
          return;
        }
        if (/unresolved merge conflict/i.test(e.message || '')) {
          ui.confirm('存在未解决的冲突', 'fossil 不允许带冲突标记提交。是否打开冲突解决界面？', { ok: '去解决' })
            .then(function (yes) { if (yes) { var c = (st.changes || []).filter(function (x) { return x.kind === 'conflict'; }); if (c[0]) openConflict(c[0].path); } });
          return;
        }
        ui.error(e);
      });

    function optOn(id) { var el = document.getElementById(id); return el ? el.checked : false; }
  }

  /* --------------------------------------------------------- 冲突解决界面 */
  function openConflict(path, allPaths) {
    allPaths = allPaths || [path];
    var current = path;
    var wrap = h('div');
    var m = ui.modal({ title: '解决合并冲突', body: wrap, wide: true,
      actions: [
        { label: '关闭', run: function (close) { close(); } },
        { label: '重新加载', run: function () { paint(current, wrap); } },
        { label: '保存这个文件', cls: 'primary', run: function (close) { apply(current, wrap, close); } }
      ] });
    paint(current, wrap);

    function paint(p, host) {
      U.clear(host);
      host.appendChild(ui.loading('解析冲突块…'));
      api.rpc('conflict_view', p).then(function (data) {
        U.clear(host);
        var tabs = h('div.row', { style: { marginBottom: '10px' } });
        allPaths.forEach(function (pp) {
          tabs.appendChild(h('button.btn.sm' + (pp === p ? '.primary' : ''), {
            text: U.pathSplit(pp).name, title: pp, onclick: function () { current = pp; paint(pp, host); }
          }));
        });
        host.appendChild(tabs);
        host.appendChild(h('p.muted', {
          text: '文件：' + data.path + ' 共 ' + data.count + ' 处冲突。每个冲突块选择保留哪一侧，保存后即可提交。'
        }));
        if (!data.count) {
          host.appendChild(h('div.empty', {}, [h('p', { text: '这个文件里没有冲突标记，可能已经手工改好了。' })]));
          return;
        }
        data.blocks.forEach(function (b, i) {
          var choice = { pick: 'local', text: '' };
          var opts = h('div.cb-options');
          [['local', '本地（当前分支）'], ['incoming', '传入（被合并分支）'], ['suggested', 'fossil 建议'],
           ['ancestor', '共同祖先']]
            .forEach(function (spec, idx) {
              var value = b[spec[0]] || '';
              var card = h('div.cb-opt' + (idx === 0 ? '.on' : ''), {
                onclick: function () {
                  U.qsa('.cb-opt', opts).forEach(function (x) { x.classList.remove('on'); });
                  card.classList.add('on');
                  choice.pick = spec[0];
                  var cu = opts.parentNode.querySelector('.cb-custom');
                  if (cu) cu.style.display = 'none';
                }
              }, [
                h('h5', {}, [document.createTextNode(spec[1]), h('span.badge', { text: countLines(value) + ' 行' })]),
                h('pre', { text: value || '（空）' })
              ]);
              opts.appendChild(card);
            });
          var custom = h('textarea.textarea', { placeholder: '也可以直接手写这段内容', style: { minHeight: '84px' } });
          var customWrap = h('div.cb-custom', { style: { display: 'none' } }, [
            h('button.btn.sm', { text: '手工编辑这一段', onclick: function () {
                custom.value = custom.value || (b.local || '');
                customWrap.style.display = 'block';
                opts.childNodes.forEach ? null : null;
                choice.pick = 'custom';
              } })
          ]);
          var block = h('div.conflict-block', {}, [
            h('div.cb-head', {}, [h('svg', { html: '<use href="#i-warn"/>' }),
                                  h('span', { text: '冲突 ' + (i + 1) + '（第 ' + b.line + ' 行起）' })]),
            opts, customWrap
          ]);
          block.dataset.index = i;
          block.choice = choice;
          block.custom = custom;
          host.appendChild(block);
        });
        host.dataset.hasChoices = '1';
      }).catch(function (e) { U.clear(host); host.appendChild(h('p', { text: U.niceError(e) })); });
    }

    function apply(p, host, close) {
      var blocks = U.qsa('.conflict-block', host);
      var choices = blocks.map(function (b) {
        var c = b.choice;
        if (c.pick === 'custom') c.text = b.custom.value;
        return c;
      });
      api.guarded('正在写入文件…', function () { return api.rpc('conflict_resolve', p, choices); })
        .then(function (res) {
          if (res.remaining > 0) { ui.toast('info', '还有 ' + res.remaining + ' 处冲突未处理'); return; }
          return FG.refreshStatus().then(function (st) {
            var still = (st.changes || []).filter(function (c) { return c.kind === 'conflict'; });
            if (still.length) {
              current = still[0].path;
              allPaths = still.map(function (c) { return c.path; });
              paint(current, host);
              ui.toast('info', '这个文件已解决', '继续处理：' + still.map(function (c) { return c.path; }).join('、'));
              return;
            }
            close();
            ui.ok('冲突已全部解决', '现在可以提交了。');
            FG.reload();
          });
        })
        .catch(ui.error);
    }

    function countLines(s) { return s ? s.split('\n').length : 0; }
  }

  FG.views = FG.views || {};
  FG.views.status = { render: render };
  FG.openConflict = openConflict;
})(window);
