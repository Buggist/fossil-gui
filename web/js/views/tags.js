/* 标签页：给版本打标签、查看标签指向、取消标签。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  function render(host) {
    var st = FG.state.session && FG.state.session.hasCheckout;
    host.appendChild(h('div.row', { style: { marginBottom: '12px' } }, [
      h('button.btn.primary', { text: '给版本打标签', onclick: function () { createTag(); } }),
      h('div.spacer'),
      h('span.muted', { text: '标签是给某个版本起的别名，便于以后一句话找回它。' }),
      h('button.icon-btn', { title: '刷新', html: '<svg><use href="#i-refresh"/></svg>',
                             onclick: function () { FG.reload(); } })
    ]));
    var box = h('div.card', { id: 'tag-table' });
    host.appendChild(box);
    load(box);
  }

  function load(box) {
    U.clear(box).appendChild(ui.loading('读取标签…'));
    api.rpc('tags').then(function (list) {
      FG.state.tags = list || [];
      U.clear(box);
      if (!list.length) {
        box.appendChild(h('div.empty', {}, [
          h('svg', { html: '<use href="#i-tag"/>' }),
          h('h3', { text: '还没有标签' }),
          h('p', { text: '发布某个版本时给它打个标签（例如 v1.0.0），以后随时能一步跳回来。' })
        ]));
        return;
      }
      var t = h('table.rows');
      t.appendChild(h('thead', {}, [h('tr', {}, [
        h('th', { text: '标签' }), h('th', { text: '指向版本', style: { width: '150px' } }),
        h('th', { text: '时间', style: { width: '160px' } }), h('th', { text: '那次的说明' }),
        h('th', { text: '操作', style: { width: '220px' } })
      ])]));
      var tb = h('tbody');
      list.forEach(function (g) { tb.appendChild(row(g)); });
      t.appendChild(tb);
      box.appendChild(t);
    }).catch(function (e) { U.clear(box); box.appendChild(h('p', { text: U.niceError(e) })); });
  }

  function row(g) {
    var box = h('div.row-actions', { style: { opacity: 1 } });
    box.appendChild(h('button', { text: '查看版本', onclick: function () {
      FG.go('timeline'); setTimeout(function () { FG.selectCheckin(g.hash); }, 250);
    } }));
    box.appendChild(h('button', { text: '复制 hash', onclick: function () { ui.copy(g.hash); } }));
    box.appendChild(h('button', { text: '取消标签', onclick: function () {
      ui.confirm('取消标签？', '只删除这个别名，不会动任何版本内容。', { ok: '取消标签', danger: true })
        .then(function (yes) {
          if (!yes) return;
          api.rpc('cancel_tag', { tag: g.name, version: g.hash })
            .then(function () { return FG.reload(); }).then(function () { ui.ok('标签已取消', g.name); })
            .catch(ui.error);
        });
    } }));
    return h('tr', {}, [
      h('td', {}, [h('span.tag-pill', { text: g.name })]),
      h('td', {}, [ui.hashChip(g.hash)]),
      h('td', {}, [h('span.muted.nowrap', { text: U.relTime(g.utc), title: U.fullTime(g.utc) })]),
      h('td', {}, [h('span', { text: g.comment || '' })]),
      h('td', {}, [box])
    ]);
  }

  function createTag() {
    var name = h('input.input', { placeholder: '例如 v1.0.0（不需要方括号）' });
    var target = h('select.select');
    var head = (FG.state.status && FG.state.status.checkout.hash) || '';
    if (head) target.appendChild(h('option', { value: head, text: '当前版本 ' + U.shortHash(head, 12) }));
    (FG.state.branches || []).forEach(function (b) {
      target.appendChild(h('option', { value: b.head, text: '分支头 ' + b.name + ' · ' + U.shortHash(b.head, 10) }));
    });
    var custom = h('input.input', { placeholder: '或粘贴任意版本 hash / 分支名' });
    var m = ui.modal({
      title: '给版本打标签',
      body: h('div', {}, [
        h('div.field', {}, [h('label', { text: '标签名' }), name,
          h('div.hint', { text: 'fossil 的标签只能附加在版本上，起别名用，不会改变任何文件。' })]),
        h('div.field', {}, [h('label', { text: '打给哪个版本' }), target]),
        h('div.field', {}, [h('label', { text: '（可选）指定其它版本' }), custom,
          h('div.hint', { text: '填了就优先用这里的内容。' })])
      ]),
      actions: [
        { label: '取消', run: function (close) { close(); } },
        { label: '打标签', cls: 'primary', run: function (close) {
            if (!name.value.trim()) { ui.toast('info', '请填写标签名'); return; }
            var v = (custom.value || target.value || '').trim();
            if (!v) { ui.toast('info', '请选择要打标签的版本'); return; }
            close();
            api.rpc('add_tag', { tag: name.value.trim(), version: v })
              .then(function () { return FG.reload(); })
              .then(function () { ui.ok('标签已添加', name.value.trim()); }).catch(ui.error);
          } }
      ]
    });
    name.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') m.root.querySelector('.modal-foot .btn.primary').click();
    });
  }

  FG.views = FG.views || {};
  FG.views.tags = { render: render };
})(window);
