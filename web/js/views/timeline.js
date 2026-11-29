/* 时间线页：分支图 + 版本列表 + 版本详情。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  var PAGE = 120;
  var filters = { branch: '', author: '', search: '', since: '', until: '' };
  var entries = [];
  var byRid = {};
  var total = 0, offset = 0, loading = false;
  var activeHash = null;
  var laneOf = {};
  var currentHash = '';

  function render(host) {
    host.className = 'view no-pad';
    if (document.getElementById('global-search').value && !filters.search) {
      filters.search = document.getElementById('global-search').value;
    }
    ensureSkeleton(host);
    if (!entries.length) load();
    else repaint();
  }

  /** 左：筛选 + 列表；右：版本详情。两栏同高各自滚动。 */
  function ensureSkeleton(host) {
    if (document.getElementById('tl-list')) return;
    U.clear(host);
    var wrap = h('div.tl-wrap');
    wrap.appendChild(mainCol());
    wrap.appendChild(detailCol());
    host.appendChild(wrap);
  }

  /* ------------------------------------------------------------- 主列表列 */
  function mainCol() {
    var col = h('div.tl-main');
    col.appendChild(filterBar());
    var list = h('div.tl-list', { id: 'tl-list' });
    col.appendChild(list);
    return col;
  }

  function filterBar() {
    var bar = h('div.tl-filters');
    var branchSel = h('select.select', { onchange: function (e) { filters.branch = e.target.value; reload(true); } });
    branchSel.appendChild(h('option', { value: '', text: '全部分支' }));
    branchSel.appendChild(h('option', { value: '@current', text: '当前分支' + (FG.state.status ? '：' + FG.state.status.branch : '') }));
    (FG.state.branches || []).forEach(function (b) {
      branchSel.appendChild(h('option', { value: b.name, text: (b.closed ? '（已关闭）' : '') + b.name,
                                          selected: filters.branch === b.name }));
    });
    if (filters.branch === '@current') branchSel.value = '@current';
    bar.appendChild(h('span.muted', { text: '分支' }));
    bar.appendChild(branchSel);

    var authorSel = h('select.select', { onchange: function (e) { filters.author = e.target.value; reload(true); } });
    authorSel.appendChild(h('option', { value: '', text: '全部作者' }));
    ((FG.state.repoInfo && FG.state.repoInfo.users) || []).forEach(function (u) {
      authorSel.appendChild(h('option', { value: u, text: u, selected: filters.author === u }));
    });
    bar.appendChild(h('span.muted', { text: '作者' }));
    bar.appendChild(authorSel);

    var search = h('input.input', { placeholder: '搜索说明 / hash', value: filters.search });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { filters.search = search.value; reload(true); }
    });
    bar.appendChild(h('span.muted', { text: '搜索' }));
    bar.appendChild(search);

    var since = h('input.input', { type: 'date', value: filters.since, onchange: function () { filters.since = since.value; reload(true); } });
    var until = h('input.input', { type: 'date', value: filters.until, onchange: function () { filters.until = until.value; reload(true); } });
    bar.appendChild(h('span.muted', { text: '从' }));
    bar.appendChild(since);
    bar.appendChild(h('span.muted', { text: '到' }));
    bar.appendChild(until);

    if (filters.branch || filters.author || filters.search || filters.since || filters.until) {
      bar.appendChild(h('button.btn.sm', { text: '清除筛选', onclick: function () {
        filters = { branch: '', author: '', search: '', since: '', until: '' };
        document.getElementById('global-search').value = '';
        reload(true);
      } }));
    }
    bar.appendChild(h('div.spacer'));
    bar.appendChild(h('span.muted', { text: total ? total + ' 个版本' : '' }));
    bar.appendChild(h('button.icon-btn', { title: '重新载入', html: '<svg><use href="#i-refresh"/></svg>',
                                            onclick: function () { reload(true); } }));
    return bar;
  }

  function load() { return reload(true); }

  /** 追加下一页：只有“载入更多”走这里 */
  function appendMore() { offset = entries.length; return reload(false); }

  function reload(reset) {
    if (loading) return Promise.resolve();
    loading = true;
    var list = document.getElementById('tl-list');
    if (list && reset) U.clear(list).appendChild(ui.loading('读取时间线…'));
    var branch = filters.branch === '@current' ? ((FG.state.status || {}).branch || '') : filters.branch;
    var host = document.getElementById('view-timeline');
    host.className = 'view no-pad';
    if (!list) {                       // 骨架还没建好（例如从别的页面直接筛选）
      ensureSkeleton(host);
      list = document.getElementById('tl-list');
      U.clear(list).appendChild(ui.loading('读取时间线…'));
    }
    var params = { branch: branch, author: filters.author, search: filters.search,
                   since: filters.since, until: filters.until, limit: PAGE,
                   offset: reset ? 0 : offset };
    return api.rpc('timeline', params).then(function (data) {
      loading = false;
      total = data.total; offset = data.offset; currentHash = data.current || currentHash;
      entries = (reset ? [] : entries).concat(data.entries);
      byRid = {};
      entries.forEach(function (e) { byRid[e.rid] = e; });
      assignLanes();
      repaint();
      if (!activeHash && entries.length) select(entries[0].hash);
    }).catch(function (e) {
      loading = false;
      if (list) { U.clear(list); list.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })])); }
    });
  }

  /* ------------------------------------------------------ 分支泳道分配 */
  function assignLanes() {
    laneOf = {};
    var next = 0;
    entries.forEach(function (e) {
      var key = e.branch || '(无分支)';
      if (!(key in laneOf)) laneOf[key] = next++;
    });
    // trunk 永远画在最左，视觉上就是主干
    if ('trunk' in laneOf) {
      var t = laneOf.trunk;
      Object.keys(laneOf).forEach(function (k) {
        if (laneOf[k] < t) laneOf[k] = laneOf[k] + 1;
      });
      laneOf.trunk = 0;
    }
    var max = Math.max(1, Object.keys(laneOf).length);
    entries.forEach(function (e) { e.lane = laneOf[e.branch || '(无分支)']; });
    var w = Math.min(260, 26 + max * 15);
    document.documentElement.style.setProperty('--graph-w', w + 'px');
  }

  function laneX(i) { return 14 + i * 15; }

  /** 用 SVG 画一格分支图：本版本所在泳道、竖线、指向父版本的分叉 */
  function graphCell(e) {
    var W = 26 + Object.keys(laneOf).length * 15;
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', Math.max(60, Math.min(W, 250)));
    svg.setAttribute('height', '30');
    svg.setAttribute('viewBox', '0 0 ' + Math.max(60, Math.min(W, 250)) + ' 30');
    function el(name, attrs) {
      var n = document.createElementNS(svgNS, name);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      svg.appendChild(n);
      return n;
    }
    var x = laneX(e.lane);
    var color = e.color || U.colorFor(e.branch);
    var parentLanes = (e.parentRids || []).map(function (rid) {
      var p = byRid[rid];
      return p ? p.lane : e.lane;
    });
    var hasUp = entries.some(function (o) { return o !== e && (o.parentRids || []).indexOf(e.rid) >= 0; });
    var hasDown = parentLanes.length > 0;
    if (hasUp || hasDown) {
      el('line', { x1: x, y1: hasUp ? 0 : 15, x2: x, y2: hasDown ? 30 : 15,
                   stroke: color, 'stroke-width': 2 });
    }
    parentLanes.forEach(function (pl) {
      var px = laneX(pl);
      if (pl === e.lane) return;
      el('path', { d: 'M' + x + ' 15 C ' + x + ' 26, ' + px + ' 20, ' + px + ' 30',
                   stroke: color, 'stroke-width': 2, fill: 'none' });
    });
    (e.childRids || []).forEach(function (cid) {
      var c = byRid[cid];
      if (!c || c.lane === e.lane) return;
      var cx = laneX(c.lane);
      el('path', { d: 'M' + cx + ' 0 C ' + cx + ' 9, ' + x + ' 6, ' + x + ' 15',
                   stroke: c.color || U.colorFor(c.branch), 'stroke-width': 2, fill: 'none' });
    });
    if (e.isMerge) {
      el('rect', { x: x - 5, y: 10, width: 10, height: 10, transform: 'rotate(45 ' + x + ' 15)',
                   fill: '#fff', stroke: color, 'stroke-width': 2.2 });
    } else {
      el('circle', { cx: x, cy: 15, r: e.isCurrent ? 6 : 4.6,
                     fill: e.isCurrent ? color : (e.isHead ? '#fff' : color),
                     stroke: color, 'stroke-width': 2 });
    }
    if (e.tags && e.tags.length) {
      el('circle', { cx: x + 10, cy: 8, r: 2.6, fill: '#8B5CF6' });
    }
    return svg;
  }

  /* ---------------------------------------------------------------- 重绘 */
  function repaint() {
    var list = document.getElementById('tl-list');
    if (!list) return;
    U.clear(list);
    // 顶部筛选条计数刷新
    var bar = list.parentNode.querySelector('.tl-filters');
    if (bar) { bar.parentNode.replaceChild(filterBar(), bar); }
    if (!entries.length) {
      list.appendChild(h('div.empty', {}, [
        h('svg', { html: '<use href="#i-timeline"/>' }),
        h('h3', { text: '这里还没有提交记录' }),
        h('p', { text: '换个筛选条件，或者到“状态”页做第一次提交。' })
      ]));
      return;
    }
    var lastDay = '';
    entries.forEach(function (e) {
      var day = (e.utc || '').slice(0, 10);
      if (day !== lastDay) {
        lastDay = day;
        list.appendChild(dayHeader(day));
      }
      list.appendChild(row(e));
    });
    if (entries.length < total) {
      list.appendChild(h('div.tl-more', {}, [
        h('button.btn', { text: '载入更多（还有 ' + (total - entries.length) + ' 个）',
                          onclick: function () { appendMore(); } })
      ]));
    } else {
      list.appendChild(h('div.tl-more', { className: 'tl-more muted', html: '<span class="muted">共 ' + total + ' 个版本，已经全部载入</span>' }));
    }
  }

  function dayHeader(day) {
    var today = new Date();
    var label = day;
    var d = U.parseUtc(day + 'T00:00:00Z');
    if (d) {
      if (d.toDateString() === today.toDateString()) label = '今天';
      else {
        var y = new Date(today.getTime() - 86400000);
        if (d.toDateString() === y.toDateString()) label = '昨天';
        else label = (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · ' + day;
      }
    }
    return h('div.group-head', {}, [h('span', { text: label })]);
  }

  function row(e) {
    var tr = h('div.tl-row' + (e.hash === activeHash ? '.active' : '') + (e.isCurrent ? '.current' : ''), {});
    var graph = h('div.tl-graph');
    graph.appendChild(graphCell(e));
    tr.appendChild(graph);
    tr.appendChild(h('div.tl-time', { text: U.clockTime(e.utc), title: U.fullTime(e.utc) }));
    tr.appendChild(h('div.tl-hash', {}, [
      h('span.h', { text: U.shortHash(e.hash, 12), title: e.hash })
    ]));
    var bchip = h('span.chip.branch', { text: e.branch || '—',
                                        style: { background: e.color || U.colorFor(e.branch) } });
    tr.appendChild(bchip);
    tr.appendChild(h('div.tl-author', { text: e.author, title: e.author }));
    var comment = h('div.tl-comment', {}, [
      e.isMerge ? h('span.merge-pill', { text: '合并' }) : null,
      h('span.msg', { text: e.comment || '(空说明)', title: e.comment }),
      e.isCurrent ? h('span.head-flag', { text: '当前' }) : null,
      e.isHead ? h('span.head-flag', { text: '分支头', style: { background: '#EEF2F7', color: 'var(--text-2)' } }) : null
    ]);
    (e.tags || []).slice(0, 3).forEach(function (t) {
      comment.appendChild(h('span.tag-pill', { text: t, title: '标签 ' + t }));
    });
    tr.appendChild(comment);
    tr.addEventListener('click', function () { select(e.hash); });
    return tr;
  }

  /* --------------------------------------------------------------- 详情列 */
  function detailCol() {
    var el = h('div.tl-detail', { id: 'tl-detail' });
    el.appendChild(h('div.empty', {}, [h('p.muted', { text: '点左侧的任意版本看详情' })]));
    return el;
  }

  function select(hash) {
    activeHash = hash;
    U.qsa('.tl-row').forEach(function (r) { r.classList.remove('active'); });
    var idx = entries.map(function (e) { return e.hash; }).indexOf(hash);
    if (idx >= 0) {
      var rows = U.qsa('.tl-row');
      if (rows[idx]) rows[idx].classList.add('active');
    }
    var host = document.getElementById('tl-detail');
    if (!host) return;
    U.clear(host);
    host.appendChild(ui.loading('读取版本详情…'));
    api.rpc('checkin_detail', hash).then(function (d) {
      U.clear(host);
      host.appendChild(detailBody(d));
    }).catch(function (e) {
      U.clear(host);
      host.appendChild(h('div.empty', {}, [h('p', { text: U.niceError(e) })]));
    });
  }
  FG.selectCheckin = select;

  function detailBody(d) {
    var wrap = h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%' } });
    var color = d.color || FG.branchColor(d.branch);
    wrap.appendChild(h('div.dd-head', {}, [
      h('div.row', {}, [
        h('span.chip.branch', { text: d.branch || '—', style: { background: color } }),
        ui.hashChip(d.hash, function () { ui.copy(d.hash); }),
        d.isHead ? h('span.chip', { text: '分支头' }) : null
      ]),
      h('div.row', { style: { marginTop: '7px' } }, [
        h('span.muted', { text: U.fullTime(d.utc) }),
        h('span.muted', { text: '·' }),
        h('span', { text: d.author })
      ])
    ]));
    var body = h('div.dd-body');
    body.appendChild(h('div', { style: { padding: '11px 13px' } }, [
      h('div.dd-comment', { text: d.comment || '(无说明)' })
    ]));
    if (d.tags && d.tags.length) {
      var tagRow = h('div.row', { style: { padding: '0 13px 10px' } });
      d.tags.forEach(function (t) { tagRow.appendChild(h('span.tag-pill', { text: t })); });
      body.appendChild(tagRow);
    }
    if (d.parents && d.parents.length) {
      body.appendChild(linkList('父版本', d.parents));
    }
    if (d.children && d.children.length) {
      body.appendChild(linkList('子版本', d.children));
    }
    body.appendChild(h('div.section-title', { text: '这个版本改动了 ' + (d.files || []).length + ' 个文件',
                                              style: { padding: '0 13px' } }));
    var files = h('div');
    (d.files || []).forEach(function (f) {
      var item = h('div.file-change', { onclick: function () { showFileDiff(d, f); } }, [
        h('span.kind', { style: { background: ui.KIND_COLOR[f.change] || 'var(--muted)' } }),
        h('span.grow', { text: f.name }),
        h('span.muted', { text: ui.KIND_LABEL[f.change] || f.change })
      ]);
      files.appendChild(item);
    });
    if (!(d.files || []).length) {
      files.appendChild(h('p.muted', { text: '这个版本没有文件变化（可能是分支创建或纯合并点）。',
                                       style: { padding: '8px 13px' } }));
    }
    body.appendChild(files);
    wrap.appendChild(body);
    wrap.appendChild(actions(d));
    return wrap;
  }

  function linkList(label, hashes) {
    var box = h('div', { style: { padding: '0 13px 8px' } }, [
      h('div.section-title', { text: label })
    ]);
    hashes.forEach(function (hh) {
      var rel = entries.filter(function (e) { return e.hash === hh; })[0] || {};
      box.appendChild(h('div.file-change', { onclick: function () { select(hh); }, title: hh }, [
        h('span.kind', { style: { background: rel.color || 'var(--accent)' } }),
        h('span.hashcol', { text: U.shortHash(hh, 12) }),
        h('span.grow.ellip', { text: rel.comment || '', title: rel.comment || '' })
      ]));
    });
    return box;
  }

  function showFileDiff(d, f) {
    var parent = (d.parents || [])[0] || '';
    var m = ui.modal({
      title: f.name,
      wide: true,
      body: h('div', {}, [ui.loading('计算差异…')]),
      actions: [{ label: '关闭', run: function (close) { close(); } }]
    });
    var target = m.body;
    U.clear(target);
    target.appendChild(ui.loading('计算差异…'));
    api.rpc('diff_files', { path: f.name, from_rev: parent || d.hash, to_rev: d.hash }).then(function (data) {
      U.clear(target);
      target.appendChild(ui.renderDiff(data, 'unified'));
    }).catch(function (e) {
      U.clear(target);
      target.appendChild(h('p', { text: U.niceError(e) }));
    });
  }

  function actions(d) {
    var bar = h('div.dd-actions');
    function btn(label, cls, fn, title) {
      bar.appendChild(h('button.btn.sm' + (cls ? '.' + cls : ''), { text: label, onclick: fn, title: title || '' }));
    }
    btn('与此版本比较', '', function () { compareWith(d); }, '和项目目录里的当前内容做差异比较');
    if (!d.isCurrent) {
      btn('切换到此版本', 'primary', function () {
        ui.confirm('切换到这个版本？', 'fossil update 会改写项目目录里的文件内容。未提交的改动会先被拒绝。',
                   { ok: '切换' }).then(function (yes) {
          if (!yes) return;
          api.guarded('正在切换版本…', function () { return api.rpc('update_to', { version: d.hash, sync: false }); })
            .then(function () { return FG.reload(); })
            .then(function () { ui.ok('已切换到 ' + U.shortHash(d.hash, 12)); }).catch(ui.error);
        });
      });
      btn('从此建分支', '', function () {
        ui.form('从该版本新建分支', [
          { key: 'name', label: '分支名', placeholder: '例如 hotfix/换行问题' },
          { key: 'switch', label: '建好后切换到新分支', type: 'checkbox', value: true }
        ], { ok: '创建' }).then(function (v) {
          if (!v || !v.name) return;
          api.guarded('正在创建分支…', function () {
            return api.rpc('new_branch', { name: v.name, from_version: d.hash, switch: !!v.switch });
          }).then(function () { return FG.reload(); }).then(function () { ui.ok('分支已创建', v.name); })
            .catch(ui.error);
        });
      });
      btn('打标签', '', function () {
        ui.form('给该版本打标签', [{ key: 'tag', label: '标签名', placeholder: '例如 v1.2.0' }], { ok: '打标签' })
          .then(function (v) {
            if (!v || !v.tag) return;
            api.rpc('add_tag', { tag: v.tag, version: d.hash }).then(function () {
              return FG.reload();
            }).then(function () { ui.ok('标签已添加', v.tag); }).catch(ui.error);
          });
      });
      btn('合并到此分支', 'warn', function () {
        api.guarded('正在合并…', function () { return api.rpc('merge', { version: d.hash }); })
          .then(function (res) {
            return FG.reload().then(function () {
              if (res.conflicts && res.conflicts.length) {
                ui.toast('err', res.conflicts.length + ' 个文件冲突',
                         '到“状态”页逐块选择保留哪一侧。', { sticky: true,
                           actions: [{ label: '去解决冲突', primary: true, run: function () { FG.go('status'); } }] });
              } else {
                ui.ok('合并完成', '改动已落到项目目录，确认无误后提交。');
              }
            });
          })
          .catch(ui.error);
      }, 'fossil merge：把这个版本合进当前分支');
    }
    btn('复制 hash', '', function () { ui.copy(d.hash); });
    return bar;
  }

  function compareWith(d) {
    var m = ui.modal({ title: '与项目目录当前内容比较', wide: true, body: ui.loading('计算中…'),
      actions: [{ label: '关闭', run: function (close) { close(); } }] });
    api.rpc('diff', { from_rev: d.hash, to_rev: 'current' }).then(function (data) {
      U.clear(m.body);
      m.body.appendChild(ui.renderDiff(data, 'unified'));
    }).catch(function (e) { U.clear(m.body); m.body.appendChild(h('p', { text: U.niceError(e) })); });
  }

  /** 从分支页跳过来：直接按该分支筛选时间线 */
  FG.showBranchHistory = function (name) {
    filters.branch = name || '';
    entries = []; activeHash = null; offset = 0;
    FG.go('timeline');
  };

  FG.views = FG.views || {};
  FG.views.timeline = {
    render: function (host) { render(host); },
    reset: function () { entries = []; activeHash = null; offset = 0; }
  };
})(window);
