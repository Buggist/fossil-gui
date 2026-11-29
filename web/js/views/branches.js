/* 分支页：列表、切换、新建、关闭/重开、重命名、合并。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  var showClosed = false;

  function render(host) {
    host.appendChild(toolbar());
    var box = h('div.card', { id: 'branch-table' });
    host.appendChild(box);
    load(box);
  }

  function toolbar() {
    var bar = h('div.row', { style: { marginBottom: '12px' } });
    bar.appendChild(h('button.btn.primary', {
      text: '新建分支', onclick: function () { createBranch(); }
    }));
    bar.appendChild(h('button.btn', { text: '合并其它分支进来…', onclick: function () { mergeDialog(); } }));
    var sw = h('input', { type: 'checkbox', checked: showClosed, onchange: function () {
      showClosed = sw.checked; FG.reload();
    } });
    bar.appendChild(h('label.switch', {}, [sw, h('span', { text: '显示已关闭分支' })]));
    bar.appendChild(h('div.spacer'));
    var cur = FG.state.status && FG.state.status.branch;
    if (cur) bar.appendChild(h('span.chip', {}, [h('span.dot', { style: { background: FG.branchColor(cur) } }),
                                                 document.createTextNode('当前：' + cur)]));
    bar.appendChild(h('button.icon-btn', { title: '刷新', html: '<svg><use href="#i-refresh"/></svg>',
                                           onclick: function () { FG.reload(); } }));
    return bar;
  }

  function load(box) {
    U.clear(box).appendChild(ui.loading('读取分支…'));
    api.rpc('branches', { include_closed: showClosed }).then(function (data) {
      FG.state.branches = data.branches || [];
      U.clear(box);
      if (!FG.state.branches.length) {
        box.appendChild(h('div.empty', {}, [h('p', { text: '这个仓库还没有分支。' })]));
        return;
      }
      box.appendChild(table(data));
      FG.updateChrome();
    }).catch(function (e) { U.clear(box); box.appendChild(h('p', { text: U.niceError(e) })); });
  }

  function table(data) {
    var wrap = h('div.tbl-wrap');
    var t = h('table.rows');
    var thead = h('thead', {}, [h('tr', {}, [
      h('th', { text: '分支' }), h('th', { text: '版本头', style: { width: '130px' } }),
      h('th', { text: '最后提交', style: { width: '150px' } }), h('th', { text: '说明' }),
      h('th', { text: '操作', style: { width: '300px' } })
    ])]);
    var tb = h('tbody');
    data.branches.forEach(function (b) { tb.appendChild(row(b, data.current)); });
    t.appendChild(thead); t.appendChild(tb);
    wrap.appendChild(t);
    return wrap;
  }

  function row(b, current) {
    var isCur = b.name === current;
    var tr = h('tr', {}, [
      h('td', {}, [h('div.branch-name', {}, [
        h('span.swatch', { style: { background: b.color } }),
        h('span', { text: b.name }),
        isCur ? h('span.current-flag', { text: '当前' }) : null,
        b.closed ? h('span.closed-flag', { text: '已关闭' }) : null
      ])]),
      h('td', {}, [ui.hashChip(b.head, function () { FG.go('timeline'); setTimeout(function () { FG.selectCheckin(b.head); }, 250); })]),
      h('td', {}, [h('span.muted', { text: U.relTime(b.utc), title: U.fullTime(b.utc) })]),
      h('td', {}, [h('span', { text: b.comment || '', title: b.comment || '' })]),
      h('td', {}, [actions(b, isCur)])
    ]);
    return tr;
  }

  function actions(b, isCur) {
    var box = h('div.row-actions', { style: { opacity: 1, flexWrap: 'wrap' } });
    function add(label, fn, cls) {
      box.appendChild(h('button' + (cls ? '.' + cls : ''), { text: label, onclick: fn }));
    }
    if (!isCur) add('切换到此分支', function () { switchBranch(b); }, 'primary');
    if (!isCur && !b.closed) add('合并到当前', function () { doMerge(b); });
    add('查看历史', function () { FG.showBranchHistory(b.name); });
    add('复制头版本', function () { ui.copy(b.head); });
    if (b.closed) add('重新打开', function () { run('reopen_branch', { name: b.name }, '分支已重新打开'); });
    else if (!isCur) add('关闭', function () {
      ui.confirm('关闭分支？', '关闭后 fossil 会把这个分支标为结束，通常用于已经合并回主干的分支。', { ok: '关闭' })
        .then(function (yes) { if (yes) run('close_branch', { name: b.name }, '分支已关闭'); });
    });
    if (!isCur) add('重命名', function () { rename(b); });
    add('隐藏', function () {
      ui.confirm('隐藏分支？', '隐藏只是让分支列表更干净，历史仍保留在仓库里，随时可以取消隐藏。', { ok: '隐藏', danger: true })
        .then(function (yes) { if (yes) run('hide_branch', { name: b.name }, '分支已隐藏'); });
    });
    return box;
  }

  function run(method, payload, okText) {
    api.guarded('正在执行…', function () { return api.rpc(method, payload); })
      .then(function () { return FG.reload(); })
      .then(function () { ui.ok(okText || '完成'); })
      .catch(ui.error);
  }

  function switchBranch(b) {
    if (FG.state.status && FG.state.status.changes.length) {
      ui.toast('info', '项目目录里还有未提交的改动',
               'fossil 会拒绝带有未保存改动的切换；请先提交或撤销这些改动。',
               { actions: [{ label: '去状态页', primary: true, run: function () { FG.go('status'); } }] });
      return;
    }
    api.guarded('正在切换分支…', function () { return api.rpc('switch_branch', { name: b.name }); })
      .then(function () { return FG.reload(); })
      .then(function () { ui.ok('已切换到 ' + b.name); })
      .catch(ui.error);
  }

  function createBranch() {
    var name = h('input.input', { placeholder: '例如 feature/导出报表' });
    var base = h('select.select');
    (FG.state.branches || []).forEach(function (b) {
      base.appendChild(h('option', { value: b.head, text: b.name + ' (' + U.shortHash(b.head, 8) + ')' }));
    });
    base.appendChild(h('option', { value: 'current', text: '当前版本' }));
    if (FG.state.status) base.value = 'current';
    var sw = h('input', { type: 'checkbox' }); sw.checked = true;
    var m = ui.modal({
      title: '新建分支',
      body: h('div', {}, [
        h('div.field', {}, [h('label', { text: '分支名' }), name]),
        h('div.field', {}, [h('label', { text: '起点版本' }), base]),
        h('label.switch', {}, [sw, h('span', { text: '建好后立即切换过去' })])
      ]),
      actions: [
        { label: '取消', run: function (close) { close(); } },
        { label: '创建', cls: 'primary', run: function (close) {
            if (!name.value.trim()) { ui.toast('info', '请填写分支名'); return; }
            close();
            api.guarded('正在创建分支…', function () {
              return api.rpc('new_branch', { name: name.value.trim(),
                                             from_version: base.value === 'current' ? '' : base.value,
                                             switch: sw.checked });
            }).then(function () { return FG.reload(); })
              .then(function () { ui.ok('分支已创建', name.value.trim()); })
              .catch(ui.error);
          } }
      ]
    });
    name.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') m.root.querySelector('.modal-foot .btn.primary').click();
    });
  }

  function rename(b) {
    ui.form('重命名分支', [
      { key: 'name', label: '新名字', value: b.name },
      { key: 'note', label: '说明', type: 'section' }
    ], { ok: '重命名' }).then(function (v) {
      if (!v || !v.name || v.name === b.name) return;
      ui.confirm('重命名分支？', 'fossil 的做法是新建一个指向同一版本的分支并隐藏旧名字，历史不会丢失。',
                 { ok: '重命名' }).then(function (yes) {
        if (yes) run('rename_branch', { old: b.name, new: v.name }, '分支已重命名为 ' + v.name);
      });
    });
  }

  function mergeDialog() { doMerge(null); }

  function doMerge(b) {
    if (!FG.state.session.hasCheckout) return ui.toast('info', '需要先有项目目录');
    var load = b ? Promise.resolve({ candidates: [b] }) : api.rpc('merge_candidates');
    load.then(function (data) {
      var cands = (data.candidates || []).filter(function (c) { return !c.merged; });
      if (!cands.length) { ui.toast('info', '没有需要合并的分支', '其它开放分支都已经合并进当前分支了。'); return; }
      var sel = h('select.select');
      cands.forEach(function (c) {
        sel.appendChild(h('option', { value: c.head || c.name, text: c.name + '（' + U.shortHash(c.head || '', 8) + '，' + U.relTime(c.utc) + '）' }));
      });
      var integrate = h('input', { type: 'checkbox' });
      var force = h('input', { type: 'checkbox' });
      var previewBox = h('div', {}, [h('p.muted', { text: '点“先看看会改什么”可以预演，不会动到项目目录里的文件。' })]);
      var m = ui.modal({
        title: '把分支合并进来',
        body: h('div', {}, [
          h('div.field', {}, [h('label', { text: '来源分支' }), sel]),
          h('label.switch', {}, [integrate, h('span', { text: '集成合并（合并后关闭来源分支）' })]),
          h('div', { style: { height: '8px' } }),
          h('div.field', {}, [h('label', { text: '合并预演' }), previewBox,
            h('button.btn.sm', { text: '先看看会改什么', onclick: function () {
              U.clear(previewBox).appendChild(ui.loading('预演中…'));
              api.rpc('merge_preview', { version: sel.value }).then(function (d) {
                U.clear(previewBox);
                previewBox.appendChild(h('pre', { text: d.output || '(无输出)',
                  style: { whiteSpace: 'pre-wrap', fontFamily: 'var(--mono)', fontSize: '11.5px',
                           background: 'var(--surface-2)', padding: '8px', borderRadius: '5px' } }));
                if (d.conflict) previewBox.appendChild(h('p', { text: '⚠ 会出现冲突，合并后需要逐块选择。',
                                                                style: { color: 'var(--c-conflict)' } }));
              }).catch(function (e) { U.clear(previewBox); previewBox.appendChild(h('p', { text: U.niceError(e) })); });
            } })]),
          h('label.switch', {}, [force, h('span', { text: '即使看起来是空合并也强制执行（--force）' })])
        ]),
        actions: [
          { label: '取消', run: function (close) { close(); } },
          { label: '开始合并', cls: 'primary', run: function (close) {
              close();
              api.guarded('正在合并…', function () {
                return api.rpc('merge', { version: sel.value, integrate: integrate.checked, force: force.checked });
              }).then(function (res) {
                return FG.reload().then(function () {
                  if (res.conflicts && res.conflicts.length) {
                    ui.toast('err', res.conflicts.length + ' 个文件冲突', res.conflicts.join('、'),
                      { sticky: true, actions: [{ label: '逐块解决', primary: true,
                        run: function () { FG.go('status'); setTimeout(function () { FG.openConflict(res.conflicts[0], res.conflicts); }, 200); } }] });
                  } else {
                    ui.toast('ok', '合并完成，没有冲突', '改动已经落到项目目录，确认后在“状态”页提交。',
                      { actions: [{ label: '去状态页提交', primary: true, run: function () { FG.go('status'); } }] });
                  }
                });
              }).catch(ui.error);
            } }
        ]
      });
    }).catch(ui.error);
  }

  FG.views = FG.views || {};
  FG.views.branches = { render: render, load: load };
})(window);
