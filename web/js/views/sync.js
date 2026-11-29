/* 同步页：远程地址、拉取 / 推送 / 同步、仓库概况与维护。 */
(function (global) {
  'use strict';
  var h = U.h, api = FG.api, ui = FG.ui;

  function render(host) {
    host.appendChild(remoteCard());
    host.appendChild(actionsCard());
    host.appendChild(overviewCard());
    host.appendChild(maintainCard());
  }

  /* ------------------------------------------------------------- 远程地址 */
  function remoteCard() {
    var url = h('input.input', { placeholder: 'https://example.org/repo/my.fossil 或 file://C:/path/repo.fossil',
                                 value: FG.state.remoteUrl || '' });
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '远程仓库地址' }),
      h('div.spacer'), h('span.muted', { text: 'fossil remote-url' })]));
    card.appendChild(h('div.card-body', {}, [
      h('div.row', {}, [url, h('button.btn.primary', { text: '保存', onclick: function () {
        api.rpc('set_remote_url', { url: url.value.trim() }).then(function (d) {
          FG.state.remoteUrl = d.url;
          ui.ok('已保存远程地址', d.url || '（已清除，改回本地模式）');
        }).catch(ui.error);
      } })]),
      h('p.hint', { text: '留空保存即取消远程地址。设置后，同步 / 拉取 / 推送都会走这个地址；' +
                          '日常提交默认不带网络操作，界面右上角的“同步”按钮才联网。' }),
      h('div.row', { style: { marginTop: '8px' } }, [
        h('span.muted', { text: '快速填入：' }),
        h('button.btn.sm', { text: '本地文件仓库', onclick: function () {
          api.rpc('choose', 'repo').then(function (r) { if (!r.cancelled) url.value = 'file://' + r.path.replace(/\\/g, '/'); })
            .catch(function () { });
        } })
      ])
    ]));
    return card;
  }

  /* ----------------------------------------------------------------- 动作 */
  function actionsCard() {
    var out = h('div', { id: 'sync-out', style: { fontFamily: 'var(--mono)', fontSize: '11.5px',
      whiteSpace: 'pre-wrap', background: 'var(--surface-2)', padding: '10px 12px',
      borderRadius: '6px', minHeight: '74px', maxHeight: '240px', overflow: 'auto',
      border: '1px solid var(--line)' } });
    out.textContent = '还没有执行过同步。';
    var auto = h('input', { type: 'checkbox' });
    api.rpc('get_autosync').then(function (v) { auto.checked = String(v).toLowerCase() === 'on'; })
      .catch(function () { });
    auto.addEventListener('change', function () {
      api.rpc('set_autosync', { enabled: auto.checked })
        .then(function () { ui.ok('自动同步已' + (auto.checked ? '开启' : '关闭')); })
        .catch(ui.error);
    });

    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '同步操作' }), h('div.spacer'),
      h('label.switch', {}, [auto, h('span', { text: '其它操作前自动同步' })])]));
    card.appendChild(h('div.card-body', {}, [
      h('div.row', {}, [
        h('button.btn.primary', { text: '同步（双向）', onclick: function () { run('sync', out); } }),
        h('button.btn', { text: '只拉取', onclick: function () { run('pull', out); } }),
        h('button.btn', { text: '只推送', onclick: function () { run('push', out); } }),
        h('div.spacer'),
        h('span.muted', { text: '同步会把远端的新版本取下来，也会把本地已提交的版本推上去。' })
      ]),
      h('div', { style: { marginTop: '10px' } }, [out])
    ]));
    return card;
  }

  function run(mode, out) {
    if (!FG.state.remoteUrl) {
      ui.toast('info', '还没有设置远程地址', '先在上方填写远程仓库地址。');
      return;
    }
    U.clear(out);
    out.textContent = '正在' + ({ sync: '同步', pull: '拉取', push: '推送' }[mode]) + '…';
    api.rpc('sync', { mode: mode }).then(function (d) {
      out.textContent = d.output || '(无输出)';
      var p = d.parsed || {};
      ui.ok(mode === 'push' ? '推送完成' : mode === 'pull' ? '拉取完成' : '同步完成',
            '送出 ' + p.sent + ' 个对象，收到 ' + p.received + ' 个（往返 ' + p.roundTrips + ' 次）');
      if (p.received) FG.reload();
    }).catch(function (e) {
      out.textContent = U.niceError(e) + (e.payload && e.payload.out ? '\n' + e.payload.out : '');
      ui.error(e);
    });
  }

  /* --------------------------------------------------------------- 仓库概况 */
  function overviewCard() {
    var info = (FG.state.session && FG.state.session.info) || {};
    var stats = FG.state.stats || {};
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '仓库概况' })]));
    var body = h('div.card-body');
    body.appendChild(h('dl.kv', {}, [
      h('dt', { text: '路径' }), h('dd', { text: info.repo || FG.state.session.repo }),
      h('dt', { text: '版本数' }), h('dd', { text: (info.checkins || 0) + ' 个' }),
      h('dt', { text: '对象数' }), h('dd', { text: (info.blobs || 0) + ' 个 blob' }),
      h('dt', { text: '分支头' }), h('dd', { text: (info.leaves || 0) + ' 个' }),
      h('dt', { text: '文件大小' }), h('dd', { text: U.bytes(info.fileSize || 0) }),
      h('dt', { text: '最后提交' }), h('dd', { text: U.fullTime(info.lastCheckinUtc || '') }),
      h('dt', { text: '提交作者' }), h('dd', { text: (info.users || []).join('、') || '—' })
    ]));
    var bars = h('div', { style: { marginTop: '14px' } });
    (stats.branches || []).slice(0, 8).forEach(function (b) {
      var max = (stats.branches[0] || {}).count || 1;
      bars.appendChild(h('div.row', { style: { marginBottom: '5px' } }, [
        h('span', { text: b.branch, style: { width: '150px', fontFamily: 'var(--mono)', fontSize: '11.5px' } }),
        h('div.bar grow', {}, [h('i', { style: { width: Math.max(4, (b.count / max) * 100) + '%', background: b.color } })]),
        h('span.muted.nowrap', { text: b.count + ' 处标记' })
      ]));
    });
    body.appendChild(bars);
    card.appendChild(body);
    return card;
  }

  /* ------------------------------------------------------------------- 维护 */
  function maintainCard() {
    var card = h('div.card');
    card.appendChild(h('div.card-head', {}, [h('h3', { text: '维护' }), h('div.spacer'),
      h('span.muted', { text: '这些操作只影响本地仓库文件' })]));
    card.appendChild(h('div.card-body', {}, [
      h('div.row', {}, [
        h('button.btn', { text: '重建本地索引缓存', onclick: function () {
          ui.confirm('重建缓存？', 'fossil rebuild 会重新计算仓库内部的派生数据，安全但可能耗时几十秒。',
                     { ok: '开始重建' }).then(function (yes) {
            if (!yes) return;
            api.guarded('正在重建…', function () { return api.rpc('rebuild'); })
              .then(function (t) { ui.ok('重建完成', String(t).slice(0, 200)); })
              .catch(ui.error);
          });
        } }),
        h('button.btn', { text: '查看仓库设置', onclick: function () { FG.go('settings'); } }),
        h('div.spacer'),
        FG.state.session.hasCheckout ? h('button.btn.danger', { text: '解除项目目录关联…', onclick: function () {
          ui.confirm('解除项目目录关联？', 'fossil close 只是让项目目录和仓库脱钩，磁盘上的文件一个都不会删。',
                     { ok: '解除' }).then(function (yes) {
            if (!yes) return;
            api.guarded('正在解除…', function () { return api.rpc('detach_checkout', { force: true }); })
              .then(function () { return FG.reload(); })
              .then(function () { ui.ok('已解除项目目录关联'); }).catch(ui.error);
          });
        } }) : null
      ])
    ]));
    return card;
  }

  FG.views = FG.views || {};
  FG.views.sync = { render: render };
})(window);
