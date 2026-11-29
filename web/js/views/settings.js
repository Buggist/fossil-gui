/* 设置页：提交身份、界面偏好、fossil 程序、仓库级设置。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  function render(host) {
    if (FG.state.session) {
      host.appendChild(userCard());
      host.appendChild(repoSettingsCard());
    }
    host.appendChild(prefCard());
    host.appendChild(exeCard());
    if (!FG.state.session) {
      host.insertBefore(h('div.banner.info', { style: { marginBottom: '12px', borderRadius: '6px' } }, [
        h('svg', { html: '<use href="#i-warn"/>' }),
        h('span', { text: '还没有打开仓库：提交身份与仓库设置需要先打开一个仓库才能修改。' })
      ]), host.firstChild);
    }
  }

  /* ------------------------------------------------------------- 提交身份 */
  function userCard() {
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '提交身份' }), h('div.spacer'),
      h('span.muted', { text: '每次提交都会记这个名字' })]));
    var body = h('div.card-body');
    card.appendChild(body);
    body.appendChild(ui.loading('读取用户…'));
    Promise.all([api.rpc('current_user'), api.rpc('list_users')]).then(function (res) {
      var current = res[0], users = res[1] || [];
      var builtin = ['anonymous', 'developer', 'nobody', 'reader'];
      var sel = h('select.select');
      users.filter(function (u) { return builtin.indexOf(u.name) < 0; }).forEach(function (u) {
        sel.appendChild(h('option', { value: u.name, text: u.name + (u.info ? '（' + u.info + '）' : ''),
                                     selected: u.name === current }));
      });
      var note = h('span.muted', { text: '当前：' + (current || '未设置') });
      body.innerHTML = '';
      body.appendChild(h('div.row', {}, [
        sel,
        h('button.btn.primary', { text: '切换为这个用户', onclick: function () {
          api.rpc('set_user', { name: sel.value }).then(function () {
            note.textContent = '当前：' + sel.value;
            ui.ok('提交身份已切换', sel.value);
            return api.rpc('set_settings', { username: sel.value });
          }).catch(ui.error);
        } }),
        h('button.btn', { text: '新建用户…', onclick: function () { createUser(); } }),
        h('div.spacer'), note
      ]));
      body.appendChild(h('p.hint', { text: 'fossil 的用户属于仓库内部数据，不能删除；新用户需要一个密码用于网页界面，本地提交用不到它。' }));
    }).catch(function (e) { U.clear(body); body.appendChild(h('p', { text: U.niceError(e) })); });
    return card;
  }

  function createUser() {
    ui.form('新建仓库用户', [
      { key: 'name', label: '用户名', placeholder: '例如 li si' },
      { key: 'full', label: '显示名（可选）' },
      { key: 'password', label: '密码（可选）', type: 'password', hint: '只用于这个仓库的网页界面；留空表示不设密码' }
    ], { ok: '创建并切换' }).then(function (v) {
      if (!v || !v.name) return;
      api.rpc('set_user', { name: v.name, full_name: v.full || v.name, password: v.password || '' })
        .then(function () { return FG.reload(); })
        .then(function () { ui.ok('用户已就绪', v.name); FG.renderView('settings'); })
        .catch(ui.error);
    });
  }

  /* ----------------------------------------------------------- 仓库级设置 */
  var SIMPLE_SETTINGS = [
    { key: 'ignore-glob', label: '忽略这些文件', hint: '空格分隔的通配符，例如 *.tmp *.o build/*', multiline: true },
    { key: 'crlf-glob', label: '按 CRLF 换行管理', hint: 'Windows 换行的文件匹配这些模式时才能提交（fossil 会拒绝混合换行）', multiline: true },
    { key: 'main-branch', label: '主干分支名', hint: '默认 trunk' },
    { key: 'autosync', label: '自动同步', hint: 'on / off；开启后提交、合并前会先联网同步' },
    { key: 'editor', label: '外部编辑器', hint: '留空则在界面里写提交说明' },
    { key: 'timeout-ms', label: '网络超时（毫秒）', hint: '' }
  ];

  function repoSettingsCard() {
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '仓库设置' }), h('div.spacer'),
      h('span.muted', { text: '保存在仓库内部，跟着仓库走' })]));
    var body = h('div.card-body');
    card.appendChild(body);
    body.appendChild(ui.loading('读取设置…'));
    api.rpc('repo_settings').then(function (all) {
      body.innerHTML = '';
      SIMPLE_SETTINGS.forEach(function (spec) {
        var input = spec.multiline
          ? h('textarea.textarea', { style: { minHeight: '52px' } })
          : h('input.input', {});
        input.value = all[spec.key] != null ? all[spec.key] : '';
        var save = h('button.btn.sm', { text: '保存', onclick: function () {
          api.rpc('set_repo_setting', { name: spec.key, value: input.value })
            .then(function (d) { ui.ok('已保存', spec.label + ' = ' + (d.value || '(空)')); input.value = d.value; })
            .catch(ui.error);
        } });
        body.appendChild(h('div.field', {}, [
          h('label', { text: spec.label }),
          h('div.row', {}, [input, save]),
          spec.hint ? h('div.hint', { text: spec.hint }) : null
        ]));
      });
      var others = Object.keys(all).filter(function (k) {
        return !SIMPLE_SETTINGS.some(function (s) { return s.key === k; }) && all[k];
      });
      if (others.length) {
        body.appendChild(h('div.section-title', { text: '其它已显式设置的项（' + others.length + '）' }));
        var tbl = h('table.rows');
        var tb = h('tbody');
        others.slice(0, 40).forEach(function (k) {
          tb.appendChild(h('tr', {}, [
            h('td', { style: { width: '220px' } }, [h('span.path', { text: k })]),
            h('td', {}, [h('span', { text: String(all[k]).slice(0, 120) })])
          ]));
        });
        tbl.appendChild(tb);
        body.appendChild(tbl);
      }
    }).catch(function (e) { U.clear(body); body.appendChild(h('p', { text: U.niceError(e) })); });
    return card;
  }

  /* ----------------------------------------------------------- 界面偏好 */
  function prefCard() {
    var s = (FG.state.info && FG.state.info.settings) || {};
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '界面偏好' }), h('div.spacer'),
      h('span.muted', { text: '只影响这个程序' })]));
    var body = h('div.card-body');

    var themeSeg = h('div.seg');
    [['light', '浅色'], ['dark', '深色']].forEach(function (t) {
      themeSeg.appendChild(h('button' + ((s.theme || 'light') === t[0] ? '.on' : ''), {
        text: t[1], onclick: function () {
          document.documentElement.dataset.theme = t[0];
          U.qsa('button', themeSeg).forEach(function (b) { b.classList.remove('on'); });
          themeSeg.children[t[0] === 'light' ? 0 : 1].classList.add('on');
          save({ theme: t[0] });
        }
      }));
    });

    var ctx = h('input.input', { type: 'number', min: '1', max: '20', value: s.diffContext || 3, style: { width: '90px' } });
    var page = h('input.input', { type: 'number', min: '20', max: '500', step: '20', value: s.timelinePageSize || 120, style: { width: '110px' } });
    var auto = h('input', { type: 'checkbox' }); auto.checked = s.autoRefresh !== false;
    var extras = h('input', { type: 'checkbox' }); extras.checked = s.showExtras !== false;
    ctx.addEventListener('change', function () { save({ diffContext: parseInt(ctx.value, 10) || 3 }); });
    page.addEventListener('change', function () { save({ timelinePageSize: parseInt(page.value, 10) || 120 }); });
    auto.addEventListener('change', function () { save({ autoRefresh: auto.checked }); FG.restartPolling && FG.restartPolling(); });
    extras.addEventListener('change', function () { save({ showExtras: extras.checked }); });

    body.appendChild(h('div.row', {}, [h('span', { text: '主题' }), themeSeg]));
    body.appendChild(h('div.row', { style: { marginTop: '12px' } }, [
      h('span', { text: '差异上下文行数' }), ctx,
      h('span', { text: '时间线每页版本数' }), page
    ]));
    body.appendChild(h('div.row', { style: { marginTop: '12px' } }, [
      h('label.switch', {}, [auto, h('span', { text: '每 8 秒自动检查项目目录的变化' })]),
      h('label.switch', {}, [extras, h('span', { text: '状态页显示未纳入管理的文件' })])
    ]));
    body.appendChild(h('p.hint', { style: { marginTop: '12px' }, text:
      '快捷键：Ctrl+1…8 切换页面 · Ctrl+Enter 提交 · F5 刷新 · Esc 关闭弹层与命令窗口。' }));
    card.appendChild(body);
    return card;

    function save(updates) {
      api.rpc('set_settings', updates).then(function (d) {
        if (FG.state.info) FG.state.info.settings = d.settings;
      }).catch(ui.error);
    }
  }

  /* --------------------------------------------------------- fossil 程序 */
  function exeCard() {
    var s = (FG.state.info && FG.state.info.settings) || {};
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: 'fossil 可执行文件' }), h('div.spacer'),
      h('span.muted', { text: FG.state.info ? FG.state.info.fossilVersion : '' })]));
    var input = h('input.input', { value: s.fossilPath || FG.state.info.fossilExe || '' });
    var body = h('div.card-body', {}, [
      h('div.row', {}, [
        input,
        h('button.btn', { text: '浏览…', onclick: function () {
          api.rpc('choose', 'file').then(function (r) { if (!r.cancelled) input.value = r.path; }).catch(function () { });
        } }),
        h('button.btn', { text: '校验', onclick: function () {
          api.rpc('verify_exe', { path: input.value }).then(function (d) {
            ui.ok('可用', d.version + '  ·  ' + d.exe);
          }).catch(ui.error);
        } }),
        h('button.btn.primary', { text: '保存并使用', onclick: function () {
          api.rpc('set_settings', { fossilPath: input.value }).then(function (d) {
            if (FG.state.info) { FG.state.info.fossilExe = d.fossilExe; FG.state.info.fossilVersion = d.fossilVersion; }
            ui.ok('已切换 fossil 程序', d.fossilVersion);
          }).catch(ui.error);
        } })
      ]),
      h('p.hint', { text: '默认使用随程序一起放在 tools 目录里的 fossil；留空则按 PATH 查找。' +
                          '换成系统安装的 fossil 后，所有命令都会走新版本。' })
    ]);
    card.appendChild(body);
    return card;
  }

  FG.views = FG.views || {};
  FG.views.settings = { render: render };
})(window);
