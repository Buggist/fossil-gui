/* 文件页：目录树 + 文件内容 + 单文件历史 / 标注。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  var version = '';           // 空串 = 项目目录当前的内容
  var items = [];
  var chosen = null;          // 选中的文件路径
  var nameFilter = '';
  var openSet = {};           // 展开的目录
  var contentCache = {};

  function render(host) {
    host.className = 'view no-pad';
    var wrap = h('div.files-wrap');
    wrap.appendChild(leftCol());
    wrap.appendChild(rightCol());
    host.appendChild(wrap);
    if (!items.length) loadTree();
    else repaintTree();
  }

  function loadTree() {
    var box = document.getElementById('file-tree');
    if (box) U.clear(box).appendChild(ui.loading('读取文件清单…'));
    api.rpc('file_tree', { version: version }).then(function (data) {
      items = data.items || [];
      repaintTree();
      if (!chosen && items.length) {
        var first = flatten(items).filter(function (f) { return f.type === 'file'; })[0];
        if (first) openFile(first.path);
      }
    }).catch(function (e) {
      if (box) { U.clear(box); box.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })])); }
    });
  }

  function flatten(list) {
    var out = [];
    (list || []).forEach(function (n) {
      out.push(n);
      if (n.type === 'dir') out = out.concat(flatten(n.children));
    });
    return out;
  }

  /* ------------------------------------------------------------ 左：目录树 */
  function leftCol() {
    var col = h('div.pane', { style: { borderRight: '1px solid var(--line)', display: 'flex', flexDirection: 'column' } });
    var bar = h('div.pane-head', { style: { flexDirection: 'column', alignItems: 'stretch', gap: '7px' } });
    var versionSel = h('select.select', { onchange: function (e) { version = e.target.value; contentCache = {}; loadTree(); } });
    versionSel.appendChild(h('option', { value: '', text: '项目目录（当前版本）', selected: version === '' }));
    (FG.state.branches || []).forEach(function (b) {
      versionSel.appendChild(h('option', { value: b.head, text: '分支头：' + b.name + ' (' + U.shortHash(b.head, 8) + ')',
                                           selected: version === b.head }));
    });
    bar.appendChild(h('div.row', {}, [h('strong', { text: '文件' }), h('div.spacer'),
      version ? h('span.chip.hash', { text: U.shortHash(version, 10), title: version }) : null]));
    bar.appendChild(versionSel);
    var filter = h('input.input', { placeholder: '按文件名过滤…', value: nameFilter, style: { fontSize: '12px', padding: '5px 8px' } });
    filter.addEventListener('input', U.debounce(function () { nameFilter = filter.value; repaintTree(); }, 200));
    bar.appendChild(filter);
    col.appendChild(bar);
    col.appendChild(h('div.pane-body', { id: 'file-tree', style: { padding: '6px 0 20px' } }));
    return col;
  }

  function repaintTree() {
    var box = document.getElementById('file-tree');
    if (!box) return;
    U.clear(box);
    var tree = h('div.tree');
    appendNodes(tree, items, 0);
    box.appendChild(tree);
    if (!flatten(items).length) {
      box.appendChild(h('div.empty', {}, [h('p', { text: '这个范围里没有文件。' })]));
    }
  }

  function appendNodes(host, list, depth) {
    list.forEach(function (n) {
      var filtering = !!nameFilter;
      if (filtering && n.type === 'file' && !match(n)) return;
      if (filtering && n.type === 'dir' && !match(n) && !hasMatch(n)) return;
      var pad = 8 + depth * 13;
      if (n.type === 'dir') {
        // 搜索时全部展开，平时记住用户开过的目录
        var open = filtering ? true
                              : (openSet[n.path] !== undefined ? openSet[n.path] : depth < 1);
        var node = h('div.tree-node' + (open ? '.open' : ''), { style: { paddingLeft: pad + 'px' } }, [
          h('span.tw', { html: '<svg><use href="#i-chev"/></svg>' }),
          h('span.nm', { text: n.name }),
          n.state !== 'ok' ? h('span.st', {
            style: { background: ui.KIND_COLOR[n.state] || 'var(--muted)' },
            title: ui.KIND_LABEL[n.state] || n.state }) : null
        ]);
        node.addEventListener('click', function () {
          openSet[n.path] = !open;
          repaintTree();
        });
        host.appendChild(node);
        var kids = h('div.tree-children');
        appendNodes(kids, open ? (n.children || []) : [], depth + 1);
        host.appendChild(kids);          // CSS 靠相邻兄弟选择器控制显隐
      } else {
        var leaf = h('div.tree-node' + (chosen === n.path ? '.sel' : ''),
                     { style: { paddingLeft: (pad + 14) + 'px' } }, [
          h('span.tw', { html: '<svg style="width:12px;height:12px"><use href="#i-file"/></svg>' }),
          h('span.nm', { text: n.name }),
          n.state !== 'ok' ? h('span.st', {
            style: { background: ui.KIND_COLOR[n.state] || 'var(--muted)' },
            title: ui.KIND_LABEL[n.state] || n.state }) : null
        ]);
        leaf.addEventListener('click', function () { openFile(n.path); });
        host.appendChild(leaf);
      }
    });
  }

  function match(n) { return n.name.toLowerCase().indexOf(nameFilter.toLowerCase()) >= 0; }
  function hasMatch(dir) {
    return flatten(dir.children || []).some(function (x) { return match(x); });
  }

  /* ----------------------------------------------------------- 右：文件内容 */
  function rightCol() {
    var col = h('div.pane', { id: 'file-right', style: { display: 'flex', flexDirection: 'column' } });
    col.appendChild(h('div.empty', {}, [
      h('svg', { html: '<use href="#i-file"/>' }),
      h('h3', { text: '选择左侧的文件' }),
      h('p', { text: '可以查看项目目录里的当前内容，也可以切换到分支头版本看历史内容。' })
    ]));
    return col;
  }

  function openFile(path) {
    chosen = path;
    repaintTree();
    var col = document.getElementById('file-right');
    if (!col) return;
    U.clear(col);
    var head = h('div.pane-head', {}, [
      h('span.path.grow', { text: path }),
      h('button.btn.sm', { text: '历史', onclick: function () { showHistory(path); } }),
      h('button.btn.sm', { text: '标注', onclick: function () { showAnnotate(path); } }),
      version ? h('button.btn.sm', { text: '与此前版本比较', onclick: function () { diffPrev(path); } }) : null,
      version ? null : h('button.btn.sm', { text: '外部打开', onclick: function () { api.rpc('reveal', path, true).catch(ui.error); } }),
      h('button.icon-btn', { title: '在文件夹中显示', html: '<svg><use href="#i-ext"/></svg>',
                             onclick: function () { api.rpc('reveal', path, false).catch(ui.error); } })
    ]);
    col.appendChild(head);
    var body = h('div.pane-body', { style: { padding: '0' } });
    col.appendChild(body);
    body.appendChild(ui.loading('读取文件…'));
    var key = version + '|' + path;
    var req = contentCache[key]
      ? Promise.resolve(contentCache[key])
      : (version ? api.rpc('file_content', { path: path, version: version })
                 : api.rpc('read_local_file', { path: path }));
    req.then(function (data) {
      contentCache[key] = data;
      U.clear(body);
      if (data.binary) {
        body.appendChild(h('div.empty', {}, [h('p', { text: '这是二进制文件（' + U.bytes(data.size || 0) + '），界面里不预览内容。' })]));
        return;
      }
      body.appendChild(linesView(data.text || ''));
    }).catch(function (e) { U.clear(body); body.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })])); });
  }

  function linesView(text, hits) {
    var box = h('div.file-view');
    text.split('\n').forEach(function (l, i) {
      box.appendChild(h('div.fv-line' + (hits && hits[i + 1] ? '.hit' : ''), {}, [
        h('span.n', { text: i + 1 }),
        h('span.t', { text: l.length ? l : ' ' })
      ]));
    });
    return box;
  }

  function showHistory(path) {
    var m = ui.modal({
      title: '文件历史 · ' + path,
      body: ui.loading('读取历史…'),
      actions: [{ label: '关闭', run: function (close) { close(); } }]
    });
    api.rpc('file_history', { path: path }).then(function (list) {
      U.clear(m.body);
      if (!list.length) { m.body.appendChild(h('p.muted', { text: '这个文件还没有进入任何版本。' })); return; }
      var table = h('table.rows');
      var tb = h('tbody');
      list.forEach(function (e, i) {
        var older = list[i + 1];
        tb.appendChild(h('tr', {}, [
          h('td', { style: { width: '130px' } }, [h('span.path', { text: U.shortHash(e.hash, 12), title: e.hash })]),
          h('td', { style: { width: '112px' }, title: U.fullTime(e.utc) },
            [h('span.muted.nowrap', { text: U.relTime(e.utc) })]),
          h('td', {}, [h('div', { text: e.comment })]),
          h('td', { style: { width: '90px' } }, [h('span.muted', { text: e.author })]),
          h('td', { style: { width: '160px' } }, [h('div.row-actions', { style: { opacity: 1 } }, [
            h('button', { text: '看内容', onclick: function () { viewAt(path, e.hash); } }),
            older ? h('button', { text: '与上一版比较', onclick: function () { pairDiff(path, older.hash, e.hash); } }) : null
          ])])
        ]));
      });
      table.appendChild(tb);
      m.body.appendChild(table);
    }).catch(function (e) { U.clear(m.body); m.body.appendChild(h('p', { text: U.niceError(e) })); });
  }

  function viewAt(path, hash) {
    var m = ui.modal({ title: path + ' @ ' + U.shortHash(hash, 12), wide: true,
                       body: ui.loading('读取内容…'),
                       actions: [{ label: '关闭', run: function (close) { close(); } }] });
    api.rpc('file_content', { path: path, version: hash }).then(function (d) {
      U.clear(m.body);
      m.body.appendChild(linesView(d.text || ''));
    }).catch(function (e) { U.clear(m.body); m.body.appendChild(h('p', { text: U.niceError(e) })); });
  }

  function pairDiff(path, from, to) {
    var m = ui.modal({ title: path + ' · ' + U.shortHash(from, 8) + ' → ' + U.shortHash(to, 8),
                       wide: true, body: ui.loading('计算差异…'),
                       actions: [{ label: '关闭', run: function (close) { close(); } }] });
    api.rpc('diff_files', { path: path, from_rev: from, to_rev: to }).then(function (d) {
      U.clear(m.body);
      m.body.appendChild(ui.renderDiff(d, 'unified'));
    }).catch(function (e) { U.clear(m.body); m.body.appendChild(h('p', { text: U.niceError(e) })); });
  }

  function diffPrev(path) {
    var head = (FG.state.status && FG.state.status.checkout.hash) || '';
    if (!head) return ui.toast('info', '需要先有项目目录');
    pairDiff(path, version, head);
  }

  function showAnnotate(path) {
    var m = ui.modal({ title: '逐行标注 · ' + path, wide: true, body: ui.loading('标注中…'),
                       actions: [{ label: '关闭', run: function (close) { close(); } }] });
    api.rpc('annotate', { path: path, version: version }).then(function (rows) {
      U.clear(m.body);
      var box = h('div.file-view');
      rows.forEach(function (r) {
        var line = h('div.fv-line', { style: { gridTemplateColumns: '120px 48px 1fr' } }, [
          h('span.n', { text: r.hash ? U.shortHash(r.hash, 10) : '',
                        title: r.hash || '', style: { cursor: r.hash ? 'pointer' : 'default', color: 'var(--accent)' },
                        onclick: function () { if (r.hash) select(r.hash); } }),
          h('span.n', { text: r.line }),
          h('span.t', { text: r.text.length ? r.text : ' ' })
        ]);
        box.appendChild(line);
      });
      m.body.appendChild(box);
    }).catch(function (e) { U.clear(m.body); m.body.appendChild(h('p', { text: U.niceError(e) })); });

    function select(hash) { m.close(); FG.go('timeline'); setTimeout(function () { FG.selectCheckin(hash); }, 200); }
  }

  FG.views = FG.views || {};
  FG.views.files = { render: render, reset: function () { items = []; chosen = null; contentCache = {}; } };
})(window);
