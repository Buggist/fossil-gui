/* 仓库页：新建 / 打开 / 克隆，以及最近使用的仓库列表。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  function render(host) {
    var info = FG.state.info || {};
    host.appendChild(h('div.hero', {}, [
      h('h2', { text: '用图形界面管理 Fossil 版本库' }),
      h('p', { text: '提交、分支、合并、打标签、看历史 diff 都在界面里点出来，不需要记命令行。' +
                     '程序自带内置的 fossil 可执行文件，所有操作都直接作用在你的真实仓库上。' }),
      h('div.ver', {}, [
        h('span.chip.outline', { text: 'fossil ' + String(info.fossilVersion || '').replace(/^This is fossil version /, '') }),
        h('span.chip.outline', { text: '界面 ' + (info.version || '') }),
        h('span.chip.outline', { text: '内置 fossil：' + (info.fossilExe || '未找到') })
      ])
    ]));

    var cards = h('div.action-grid');
    [
      { ic: 'plus', t: '新建仓库', d: '新建仓库并关联项目目录，写到一半的旧项目也能直接纳管', run: newRepo },
      { ic: 'files', t: '打开已有仓库', d: '选择 .fossil 文件，或已有的项目目录', run: openRepo },
      { ic: 'sync', t: '从远程克隆', d: '把 http / file / ssh 上的仓库拉到本地', run: cloneRepo },
      { ic: 'branch', t: '打开项目目录', d: '直接指向一个已经在版本管理下的文件夹', run: openCheckout }
    ].forEach(function (a) {
      cards.appendChild(h('button.action-card', { onclick: a.run }, [
        h('div.ic', { html: '<svg><use href="#i-' + a.ic + '"/></svg>' }),
        h('div.grow', {}, [h('strong', { text: a.t }), h('span', { text: a.d })])
      ]));
    });
    host.appendChild(cards);

    host.appendChild(h('div.section-title', { text: '最近打开' }));
    var list = h('div.repo-list');
    host.appendChild(list);

    var recent = (info.recent || []).slice();
    if (!recent.length) {
      list.appendChild(h('div.empty', {}, [
        h('svg', { html: '<use href="#i-repo"/>' }),
        h('h3', { text: '还没有打开过仓库' }),
        h('p', { text: '新建一个仓库开始，或者把已有的 .fossil / 项目目录带进来。' })
      ]));
    } else {
      recent.forEach(function (r) { list.appendChild(recentRow(r)); });
    }
  }

  function recentRow(r) {
    var path = r.checkoutExists && r.checkout ? r.checkout : r.repo;
    var row = h('div.repo-item' + (r.exists ? '' : '.dead'), {
      onclick: function () { if (r.exists) FG.openRepo(path); }
    }, [
      h('div.ic', { html: '<svg><use href="#i-repo"/></svg>',
        style: { width: '30px', height: '30px', display: 'grid', placeItems: 'center',
                 borderRadius: '8px', background: 'var(--accent-soft)', color: 'var(--accent)', flex: 'none' } }),
      h('div.grow', {}, [
        h('div.ri-name', { text: r.name || U.esc(path) }),
        h('div.ri-path', { text: r.repo })
      ]),
      h('div.ri-meta', {}, [
        r.exists ? h('div', { text: U.bytes(r.size) }) : h('div', { text: '文件已不存在', style: { color: 'var(--c-deleted)' } }),
        h('div', { text: r.lastOpened ? U.relTime(r.lastOpened) : '', title: r.lastOpened || '' })
      ])
    ]);
    row.appendChild(h('button.icon-btn.ri-x', {
      title: '从列表移除', html: '<svg><use href="#i-x"/></svg>',
      onclick: function (e) {
        e.stopPropagation();
        api.rpc('remove_recent', r.repo).then(function () {
          row.remove();
          ui.ok('已从列表移除（不会删除磁盘上的文件）');
        }).catch(ui.error);
      }
    }));
    return row;
  }

  /* ------------------------------------------------------- 表单与对话框 */
  function picker(key, kind, placeholder, value, onChange) {
    var input = h('input.input', {
      placeholder: placeholder || '', value: value || '',
      oninput: function () { if (onChange) onChange(input.value); }
    });
    var btn = h('button.btn', {
      text: '浏览…', onclick: function () {
        api.rpc('choose', kind).then(function (res) {
          if (res.cancelled) return;
          input.value = res.path;
          if (onChange) onChange(res.path);
        }).catch(ui.error);
      }
    });
    var wrap = h('div.row', {}, [input, btn]);
    wrap.key = key;
    wrap.input = input;
    wrap.button = btn;
    wrap.getValue = function () { return input.value; };
    wrap.setValue = function (v) { input.value = v || ''; if (onChange) onChange(input.value); };
    /* 冻结 = 只读显示派生出来的路径，浏览按钮禁用 */
    wrap.setFrozen = function (frozen, text) {
      input.readOnly = !!frozen;
      btn.disabled = !!frozen;
      wrap.style.opacity = frozen ? '.78' : '';
      if (text !== undefined) input.value = text;
    };
    wrap.setMode = function (mode, text) { btn.textContent = text; };
    return wrap;
  }

  function fieldWrap(label, node, hint) {
    return h('div.field', {}, [h('label', { text: label }), node, hint ? h('div.hint', { text: hint }) : null]);
  }

  /* 与后端 _repo_stem 保持一致：去掉 Windows 不允许的字符，为空则退回目录名 */
  function repoStem(label, dirPath) {
    var base = (label || '').trim();
    if (!base && dirPath) {
      var parts = String(dirPath).replace(/[\\/]+$/, '').split(/[\\/]/);
      base = parts[parts.length - 1] || '';
    }
    base = base.replace(/[\\/:*?"<>|]/g, '').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
    return base || 'repository';
  }

  function derivedRepoFile(dir, label) {
    if (!dir) return '';
    return String(dir).replace(/[\\/]+$/, '') + '\\' + repoStem(label, dir) + '.fossil';
  }

  function newRepo() {
    var manual = '';                       // 记住用户手动填的仓库目录，切换开关时不丢
    var nameInput = h('input.input', { placeholder: '例如：我的笔记项目', oninput: function () { refresh(); } });
    var projPick = picker('project', 'dir', '选择项目文件夹：新项目用空文件夹，写到一半的旧项目直接选它本身', '',
      function () { refresh(); });
    var inProject = h('input', { type: 'checkbox' });
    inProject.checked = true;
    var repoPick = picker('repoDir', 'dir', '存放仓库文件的目录', '', function (v) {
      if (!inProject.checked) manual = v;
    });
    var repoHint = h('div.hint', {});

    function derived() { return derivedRepoFile(projPick.getValue(), nameInput.value); }

    function refresh() {
      if (inProject.checked) {
        repoPick.setFrozen(true, derived());
        repoHint.textContent = '仓库文件会直接生成在项目目录里。fossil 会自动忽略它自己，'
          + '不会把它当成待提交的文件；代价是拷走整个目录时会连历史一起带走。';
      } else {
        repoPick.setFrozen(false, manual || projPick.getValue());
        repoHint.textContent = '只选目录，仓库文件名跟随上面的项目名称（'
          + (projPick.getValue() ? repoStem(nameInput.value, projPick.getValue()) + '.fossil' : '未选项目目录')
          + '）。档案与代码分开放，备份时拷这一个文件就是全部历史。';
      }
    }
    inProject.addEventListener('change', refresh);

    var m = ui.modal({
      title: '新建 Fossil 仓库',
      body: h('div', {}, [
        fieldWrap('项目名称（仅界面显示）', nameInput),
        fieldWrap('项目目录', projPick,
          '你实际放代码、用编辑器打开的那个文件夹；目录里已有的文件不会被改动，'
          + '创建后会列在状态页里等你勾选纳入管理。'),
        h('label.switch', {}, [inProject, h('span', { text: '仓库文件置于项目目录下' })]),
        h('div', { style: { marginTop: '10px' } }, [fieldWrap('仓库文件目录', repoPick, '')]),
        repoHint
      ]),
      actions: [
        { label: '取消', run: function (close) { close(); } },
        { label: '创建', cls: 'primary', run: function (close) {
            var proj = projPick.getValue();
            var repoDir = inProject.checked ? '' : repoPick.getValue();
            if (!proj) { ui.toast('info', '请选择项目目录'); return; }
            if (!inProject.checked && !repoDir) { ui.toast('info', '请选择仓库文件目录'); return; }
            var body = h('div', {}, [
              h('p', { text: '项目目录：' + proj }),
              h('p', { text: '仓库文件：' + (inProject.checked ? derived()
                : repoDir.replace(/[\\/]+$/, '') + '\\' + repoStem(nameInput.value, proj) + '.fossil') })
            ]);
            ui.confirm('确认新建仓库？', '', { extra: [body], ok: '创建' }).then(function (yes) {
              if (!yes) return;
              close();
              api.guarded('正在创建仓库…', function () {
                return api.rpc('init_repo', { project_dir: proj, repo_dir: repoDir, label: nameInput.value });
              }).then(function (data) {
                FG.applyBootstrap(data);
                FG.go('status');
                var extra = ((data.status || {}).changes || []).filter(function (c) { return c.kind === 'extra'; });
                ui.ok('仓库已创建', extra.length
                  ? ('目录里原有的 ' + extra.length + ' 个文件列在状态页，勾选后即可纳入管理')
                  : (data.session && data.session.name));
              }).catch(ui.error);
            });
          } }
      ]
    });
    setTimeout(refresh, 0);
    return m;
  }

  function openRepo() {
    api.rpc('choose', 'repo').then(function (res) {
      if (res.cancelled) return;
      FG.openRepo(res.path);
    }).catch(ui.error);
  }

  function openCheckout() {
    api.rpc('choose', 'checkout').then(function (res) {
      if (res.cancelled) return;
      FG.openRepo(res.path);
    }).catch(ui.error);
  }

  function cloneRepo() {
    var url = h('input.input', { placeholder: 'https://example.org/repo/my.fossil 或 file://... 或本地路径' });
    var dest = picker('dest', 'save', '保存为本地 .fossil 文件');
    var ck = picker('checkout', 'dir', '克隆后的项目目录（可留空）');
    ui.modal({
      title: '从远程克隆仓库',
      body: h('div', {}, [
        fieldWrap('远程地址', url, '支持 http(s)、ssh、file:// 以及本地 .fossil 路径'),
        fieldWrap('保存到', dest),
        fieldWrap('项目目录（可选）', ck)
      ]),
      actions: [
        { label: '取消', run: function (close) { close(); } },
        { label: '开始克隆', cls: 'primary', run: function (close) {
            if (!url.value) { ui.toast('info', '请填写远程地址'); return; }
            if (!dest.getValue()) { ui.toast('info', '请选择保存位置'); return; }
            close();
            api.guarded('正在克隆仓库…', function () {
              return api.rpc('clone_repo', url.value, dest.getValue(), ck.getValue(), '');
            }).then(function (data) {
              FG.applyBootstrap(data);
              FG.go(data.session.hasCheckout ? 'status' : 'timeline');
              ui.ok('克隆完成', data.session && data.session.name);
            }).catch(ui.error);
          } }
      ]
    });
  }

  FG.views = FG.views || {};
  FG.views.welcome = { render: render };
  FG.newRepo = newRepo;
})(window);
