/**
 * 无头视觉回归：用本地 HTTP 桥跑起同一套界面，在 Chromium 里逐页截图 + 断言。
 * 运行：node visual.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findChromium } from './chrome.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PY = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const REPO = path.join(ROOT, 'demo', 'work');
const SHOTS = path.join(__dirname, 'shots');
const CHROME = findChromium();

fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let failed = 0;
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 300) });
  if (!cond) failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  ' + detail}`);
}

function rebuildDemo() {
  // 测试里的提交会改变演示仓库，每次回归前重建，断言才有确定含义
  const r = spawnSync(PY, ['demo/build_demo_repo.py'], { cwd: ROOT, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error('demo rebuild failed: ' + (r.stderr || r.stdout));
}

function startServer() {
  // 从干净状态启动：界面会记住上次页面与最近仓库，回归测试要可重复
  try { fs.unlinkSync(path.join(__dirname, 'state.json')); } catch (e) { }
  try { fs.unlinkSync(path.join(__dirname, 'shots', 'debug.png')); } catch (e) { }
  const args = ['-m', 'fgui.headless', '--repo', REPO,
                '--state', path.join(__dirname, 'state.json')];
  const proc = spawn(PY, args, { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });
  proc.stdout.on('data', (d) => { stderr += d.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务未就绪:\n' + stderr)), 30000);
    const onData = (buf) => {
      const text = buf.toString();
      const m = /http:\/\/127\.0\.0\.1:\d+\/index\.html\?devbridge=1/.exec(text);
      if (m) { clearTimeout(timer); proc.stdout.off('data', onData); resolve(m[0]); }
    };
    proc.stdout.on('data', onData);
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('服务退出 ' + code + '\n' + stderr)); });
  });
}

rebuildDemo();
const server = await startServer();
console.log('页面地址：', server);

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

// 记录所有 fetch 失败，桥不通时能立刻看出来
const rpcFails = [];
page.on('requestfailed', (r) => rpcFails.push(r.url() + ' ' + (r.failure()?.errorText || '')));

await page.goto(server, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => !document.getElementById('app').hidden, { timeout: 20000 })
  .catch(() => {});

/* ---------------------------------------------------------- 启动：欢迎页 */
console.log('\n===== 启动与欢迎页 =====');
await page.waitForSelector('.action-card', { timeout: 15000 });
const heroTitle = await page.textContent('.hero h2');
check('欢迎页标题渲染', /图形界面/.test(heroTitle || ''), heroTitle);
check('四个动作卡片', (await page.locator('.action-card').count()) === 4);
check('最近仓库带出演示项目', (await page.locator('.repo-item').count()) >= 1);
check('fossil 版本显示在顶栏状态栏', /fossil/.test((await page.textContent('#sb-left')) || ''));
await page.screenshot({ path: path.join(SHOTS, '01-welcome.png'), fullPage: false });

/* ------------------------------------------------------ 自动打开演示仓库 */
await page.locator('.repo-item').first().click();
await page.waitForFunction(() => window.FG && window.FG.state && window.FG.state.session, { timeout: 20000 });
await page.waitForSelector('.rows', { timeout: 20000 });
console.log('\n===== 状态页 =====');
const st = await page.evaluate(() => ({
  view: window.FG.state.view,
  changes: (window.FG.state.status?.changes || []).length,
  branch: window.FG.state.status?.branch,
  conflict: window.FG.state.status?.hasConflict,
}));
check('进入状态页', st.view === 'status', JSON.stringify(st));
check('读到本地改动', st.changes >= 3, JSON.stringify(st));
check('当前分支 trunk', st.branch === 'trunk', st.branch);
const rows = await page.locator('#view-status .rows tbody tr').count();
check('改动表格有行', rows >= 3, String(rows));
check('提交说明输入框存在', await page.locator('#view-status .textarea').count() === 1);
check('提交按钮存在', await page.locator('#btn-commit').count() === 1);
check('差异预览已渲染', (await page.locator('#diff-body .dline').count()) > 0,
      await page.locator('#diff-body').innerText().catch(() => ''));
const badge = (await page.textContent('#badge-changes') || '').trim();
check('侧栏改动计数显示', badge !== '', badge);
await page.screenshot({ path: path.join(SHOTS, '02-status.png') });

/* 选中第一行差异并切到并排 */
await page.locator('#view-status tbody tr').first().click();
await page.waitForTimeout(600);
await page.locator('.seg button', { hasText: '并排' }).click();
await page.waitForTimeout(800);
check('并排差异渲染出两栏', (await page.locator('.split-diff .col').count()) >= 2);
await page.screenshot({ path: path.join(SHOTS, '03-status-split.png') });
await page.locator('.seg button', { hasText: '统一' }).click();
await page.waitForTimeout(500);

/* -------------------------------------------------------------- 时间线 */
console.log('\n===== 时间线 =====');
await page.locator('.nav-item[data-view="timeline"]').click();
await page.waitForSelector('.tl-row', { timeout: 20000 });
const tl = await page.evaluate(() => ({
  rows: document.querySelectorAll('.tl-row').length,
  svgs: document.querySelectorAll('.tl-graph svg').length,
  branches: new Set([...document.querySelectorAll('.tl-hash')].map(x => x.textContent)).size,
}));
check('时间线列出版本', tl.rows >= 15, JSON.stringify(tl));
check('每行有分支图 SVG', tl.svgs >= 15, JSON.stringify(tl));
check('版本 hash 唯一', tl.branches === tl.rows, JSON.stringify(tl));
await page.waitForSelector('.tl-detail .dd-comment', { timeout: 15000 });
const detail = await page.evaluate(() => document.querySelector('.tl-detail')?.innerText || '');
check('详情面板显示说明与文件', /改动了/.test(detail), detail.slice(0, 160));
check('详情里有版本操作按钮', /切换到此版本|与此版本比较/.test(detail), detail.slice(0, 160));
// 点一个合并版本
await page.locator('.tl-row', { hasText: '合并' }).first().click();
await page.waitForTimeout(900);
const mergeDetail = await page.evaluate(() => document.querySelector('.tl-detail')?.innerText || '');
check('合并版本详情列出父版本', /父版本/.test(mergeDetail), mergeDetail.slice(0, 120));
await page.screenshot({ path: path.join(SHOTS, '04-timeline.png') });

/* 筛选分支 */
await page.selectOption('.tl-filters select', 'feature/day-pillar');
await page.waitForTimeout(1200);
const filtered = await page.evaluate(() => document.querySelectorAll('.tl-row').length);
check('按分支筛选生效', filtered > 0 && filtered < tl.rows, `${filtered} / ${tl.rows}`);
await page.screenshot({ path: path.join(SHOTS, '05-timeline-filter.png') });
await page.locator('.tl-filters select').first().selectOption('');
await page.waitForTimeout(900);

/* ---------------------------------------------------------------- 文件 */
console.log('\n===== 文件页 =====');
await page.locator('.nav-item[data-view="files"]').click();
await page.waitForSelector('.tree-node', { timeout: 20000 });
const nodes = await page.evaluate(() => [...document.querySelectorAll('.tree-node .nm')].map(n => n.textContent));
check('目录树列出目录', nodes.includes('suanli'), nodes.slice(0, 8).join(','));
// 顶层目录默认是展开的：先点一次收起，再点一次展开，验证折叠交互
const before = await page.locator('.tree-node .nm', { hasText: /^ganzhi\.py$/ }).count();
await page.locator('.tree-node', { hasText: 'suanli' }).first().click();
await page.waitForTimeout(300);
const collapsed = await page.locator('.tree-node .nm', { hasText: /^ganzhi\.py$/ }).count();
check('点击目录可以收起子项', before === 1 && collapsed === 0, `before=${before} collapsed=${collapsed}`);
await page.locator('.tree-node', { hasText: 'suanli' }).first().click();
await page.waitForTimeout(300);
await page.locator('.tree-node .nm', { hasText: /^ganzhi\.py$/ }).first().click();
await page.waitForFunction(() => document.querySelectorAll('#file-right .fv-line').length > 3, { timeout: 15000 });
const code = await page.evaluate(() => [...document.querySelectorAll('#file-right .fv-line .t')].map(x => x.textContent).join('\n'));
check('文件内容带行号渲染', /TIANGAN/.test(code), code.slice(0, 80));
await page.locator('#file-right .btn', { hasText: '历史' }).click();
await page.waitForSelector('.modal .rows', { timeout: 15000 });
check('文件历史弹窗有记录', (await page.locator('.modal tbody tr').count()) >= 2);
await page.screenshot({ path: path.join(SHOTS, '06-files-history.png') });
await page.locator('.modal-head .icon-btn').click();
await page.waitForTimeout(300);
await page.locator('#file-right .btn', { hasText: '标注' }).click();
await page.waitForSelector('.modal .fv-line', { timeout: 15000 });
check('逐行标注弹窗有内容', (await page.locator('.modal .fv-line').count()) > 5);
await page.screenshot({ path: path.join(SHOTS, '07-files-annotate.png') });
await page.locator('.modal-head .icon-btn').click();
await page.waitForTimeout(300);

/* ---------------------------------------------------------------- 分支 */
console.log('\n===== 分支页 =====');
await page.locator('.nav-item[data-view="branches"]').click();
await page.waitForSelector('#branch-table tbody tr', { timeout: 20000 });
const brows = await page.evaluate(() => [...document.querySelectorAll('#branch-table tbody tr')].map(r => r.innerText.split('\n')[0]));
check('列出 4 个分支', brows.length === 4, brows.join(','));
check('当前分支有标记', await page.locator('.current-flag').count() === 1);
check('分支色块渲染', (await page.locator('.branch-name .swatch').count()) === brows.length);
await page.screenshot({ path: path.join(SHOTS, '08-branches.png') });
await page.locator('.btn', { hasText: '合并其它分支进来…' }).first().click();
await page.waitForSelector('.modal select', { timeout: 15000 });
check('合并对话框列出候选分支', (await page.locator('.modal option').count()) >= 1);
await page.screenshot({ path: path.join(SHOTS, '09-merge-dialog.png') });
await page.locator('.modal-head .icon-btn').click();

/* ---------------------------------------------------------------- 标签 */
console.log('\n===== 标签页 =====');
await page.locator('.nav-item[data-view="tags"]').click();
await page.waitForSelector('#tag-table tbody tr', { timeout: 20000 });
const tagNames = await page.evaluate(() => [...document.querySelectorAll('#tag-table tbody tr')].map(r => r.innerText.split('\n')[0]));
check('列出 v0.1.0 与 v0.2.0', tagNames.length === 2, tagNames.join(','));
await page.screenshot({ path: path.join(SHOTS, '10-tags.png') });

/* ---------------------------------------------------------------- 同步 */
console.log('\n===== 同步页 =====');
await page.locator('.nav-item[data-view="sync"]').click();
await page.waitForTimeout(1200);
const syncText = await page.evaluate(() => document.getElementById('view-sync').innerText);
check('概况显示版本数 15', /15 个/.test(syncText), syncText.slice(0, 200));
check('远程地址输入框存在', await page.locator('#view-sync input.input').count() >= 1);
await page.screenshot({ path: path.join(SHOTS, '11-sync.png') });

/* ---------------------------------------------------------------- 设置 */
console.log('\n===== 设置页 =====');
await page.locator('.nav-item[data-view="settings"]').click();
await page.waitForSelector('#view-settings .card-body', { timeout: 20000 });
await page.waitForTimeout(1200);
const setText = await page.evaluate(() => document.getElementById('view-settings').innerText);
check('提交身份列出用户', /liyun|当前/.test(setText), setText.slice(0, 200));
check('仓库设置含 ignore-glob 字段', /忽略这些文件/.test(setText));
check('界面偏好可切主题', await page.locator('#view-settings .seg button').count() >= 2);
await page.screenshot({ path: path.join(SHOTS, '12-settings.png') });

/* 深色主题 */
await page.locator('#view-settings .seg button', { hasText: '深色' }).click();
await page.waitForTimeout(700);
await page.locator('.nav-item[data-view="status"]').click();
await page.waitForSelector('.rows tbody tr', { timeout: 15000 });
await page.screenshot({ path: path.join(SHOTS, '13-status-dark.png') });
check('深色主题生效', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
await page.locator('.nav-item[data-view="timeline"]').click();
await page.waitForSelector('.tl-row', { timeout: 15000 });
await page.screenshot({ path: path.join(SHOTS, '14-timeline-dark.png') });
await page.locator('#btn-theme').click();
await page.waitForTimeout(400);

/* ------------------------------------------------------------ 命令抽屉 */
console.log('\n===== 命令记录抽屉 =====');
await page.locator('#btn-console').click();
await page.waitForTimeout(600);
check('命令抽屉打开且有记录', (await page.locator('.log-item').count()) > 0);
if (await page.locator('.log-item').count()) await page.locator('.log-item').first().click();
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(SHOTS, '15-console.png') });
await page.locator('#btn-close-drawer').click();

/* ------------------------------------------------------------ 写操作链 */
console.log('\n===== 真实写操作（提交一条改动） =====');
await page.locator('.nav-item[data-view="status"]').click();
await page.waitForSelector('.rows tbody tr', { timeout: 15000 });
await page.locator('#view-status .textarea').fill('界面回归测试：更新 README 说明');
await page.locator('#btn-commit').click();
await page.waitForFunction(() => document.querySelectorAll('.toast').length > 0, { timeout: 20000 });
await page.waitForTimeout(2500);
const afterText = await page.evaluate(() => document.getElementById('view-status').innerText);
check('提交后只剩未纳管文件并给出提示', /没有待提交的改动/.test(afterText), afterText.slice(0, 160));
check('提交集已清空', afterText.indexOf('已选 0 / 0 项') >= 0,
      (afterText.split('\n').find((l) => l.indexOf('已选') >= 0) || ''));
const tl2 = await page.evaluate(() => fetch('/__rpc__', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'timeline', args: [{ limit: 3 }] })
}).then(r => r.json()).then(j => j.data.total));
check('时间线出现新版本', tl2 >= 16, String(tl2));
await page.screenshot({ path: path.join(SHOTS, '16-after-commit.png') });

/* ------------------------------------------------------------ 改写最后一次提交 */
console.log('\n===== 改写最后一次提交（amend） =====');
const tlTotalBefore = await page.evaluate(() => fetch('/__rpc__', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'timeline', args: [{ limit: 1 }] })
}).then(r => r.json()).then(j => j.data.total));
await page.locator('#opt-amend').check();
await page.waitForTimeout(300);
check('勾选后按钮变为「改写提交」',
      (await page.locator('#btn-commit').innerText()).trim() === '改写提交',
      await page.locator('#btn-commit').innerText());
check('改写模式下分支选择被禁用', await page.locator('#commit-branch').isDisabled());
check('改写模式下标签输入被禁用', await page.locator('#commit-tag').isDisabled());
await page.locator('#view-status .textarea').fill('界面回归测试：改写后的提交说明');
await page.locator('#btn-commit').click();
await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some(t => /改写/.test(t.innerText)),
  { timeout: 20000 });
await page.waitForTimeout(1800);
const topEntry = await page.evaluate(() => fetch('/__rpc__', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'timeline', args: [{ limit: 1 }] })
}).then(r => r.json()).then(j => j.data.entries[0]));
check('时间线顶端显示改写后的说明', /改写后的提交说明/.test(topEntry.comment), topEntry.comment);
const tlTotalAfter = await page.evaluate(() => fetch('/__rpc__', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'timeline', args: [{ limit: 1 }] })
}).then(r => r.json()).then(j => j.data.total));
check('改写不产生新版本', tlTotalAfter === tlTotalBefore, `${tlTotalBefore} -> ${tlTotalAfter}`);
await page.locator('#opt-amend').uncheck();
await page.waitForTimeout(400);
check('取消勾选后按钮回到「提交改动」',
      (await page.locator('#btn-commit').innerText()).trim() === '提交改动');
await page.screenshot({ path: path.join(SHOTS, '17-amend.png') });

/* ------------------------------------- 新建仓库对话框（含旧项目原地纳管） */
console.log('\n===== 新建仓库对话框 =====');
const NEWPROJ = path.join(__dirname, 'newproj');
fs.rmSync(NEWPROJ, { recursive: true, force: true });
fs.mkdirSync(NEWPROJ, { recursive: true });
// 放一个"写到一半"的旧文件：新建后它必须原样躺在目录里，并以待纳管的身份出现
fs.writeFileSync(path.join(NEWPROJ, '旧文件.txt'), '已有的内容\n', 'utf-8');

await page.evaluate(() => window.FG.go('welcome'));
await page.waitForSelector('.action-card', { timeout: 15000 });
await page.locator('.action-card').first().click();
await page.waitForSelector('.modal-mask', { timeout: 10000 });
await page.waitForTimeout(400);   // 初始 refresh 走的是 setTimeout(0)，等它把冻结状态落上去
const dialog = () => page.locator('.modal-mask').last();
const repoField = () => page.locator('.modal-body .field').nth(2);
const fieldInput = (i) => page.locator('.modal-body .field').nth(i).locator('input.input');

const order = await page.evaluate(() =>
  [...document.querySelectorAll('.modal-body label')].map((l) => l.textContent.trim()));
check('字段顺序：项目名 → 项目目录 → 开关 → 仓库文件目录',
      order.length === 4 && /项目名称/.test(order[0]) && order[1] === '项目目录'
      && order[2] === '仓库文件置于项目目录下' && order[3] === '仓库文件目录', JSON.stringify(order));

const openState = await page.evaluate(() => {
  const c = document.querySelector('.modal-body input[type=checkbox]');
  const f = [...document.querySelectorAll('.modal-body .field')].pop();
  return {
    checked: c.checked,
    readOnly: f.querySelector('input.input').readOnly,
    disabled: f.querySelector('button.btn').disabled,
  };
});
check('「仓库文件置于项目目录下」默认开启', openState.checked === true, JSON.stringify(openState));
check('开启时仓库文件目录被冻结', openState.readOnly && openState.disabled, JSON.stringify(openState));

await fieldInput(0).fill('回归新项目');
await fieldInput(1).fill(NEWPROJ);
await page.waitForTimeout(200);
const derived = await repoField().locator('input.input').inputValue();
check('冻结栏实时显示派生路径', derived === path.join(NEWPROJ, '回归新项目.fossil'), derived);
await page.screenshot({ path: path.join(SHOTS, '18-newrepo.png') });

await page.locator('.modal-body input[type=checkbox]').setChecked(false);
await page.waitForTimeout(200);
const offState = await page.evaluate(() => {
  const f = [...document.querySelectorAll('.modal-body .field')].pop();
  return {
    readOnly: f.querySelector('input.input').readOnly,
    disabled: f.querySelector('button.btn').disabled,
    text: f.querySelector('input.input').value,
    hint: [...document.querySelectorAll('.modal-body .hint')].map((x) => x.textContent).join(' '),
  };
});
check('取消后仓库文件目录可以编辑', !offState.readOnly && !offState.disabled, JSON.stringify(offState));
check('取消后提示仓库文件名跟随项目名', /跟随/.test(offState.hint), offState.hint.slice(0, 160));
await page.screenshot({ path: path.join(SHOTS, '19-newrepo-off.png') });

await page.locator('.modal-body input[type=checkbox]').setChecked(true);
await page.waitForTimeout(200);
await dialog().locator('.modal-foot .btn.primary').click();
await page.waitForTimeout(400);
check('创建前有二次确认', (await page.locator('.modal-mask').count()) >= 2,
      String(await page.locator('.modal-mask').count()));
await dialog().locator('.modal-foot .btn.primary').click();

await page.waitForFunction(() => window.FG.state.view === 'status', { timeout: 25000 }).catch(() => {});
await page.waitForTimeout(1500);
const created = await page.evaluate(() => ({
  view: window.FG.state.view,
  session: window.FG.state.session,
  changes: (window.FG.state.status?.changes || []).map((c) => ({ path: c.path, kind: c.kind })),
  toast: [...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' / '),
}));
check('新建后进入新项目目录的状态页', created.view === 'status', JSON.stringify(created).slice(0, 200));
check('仓库文件确实生成在项目目录里',
      fs.existsSync(path.join(NEWPROJ, '回归新项目.fossil')),
      fs.readdirSync(NEWPROJ).join(', '));
check('项目目录完成关联',
      created.session && created.session.hasCheckout
      && created.session.checkout.replace(/[\\/]+$/, '') === NEWPROJ,
      JSON.stringify(created.session));
check('原有文件没有自动加进提交，只列为未纳入管理',
      created.changes.length === 1 && created.changes[0].path === '旧文件.txt'
      && created.changes[0].kind === 'extra', JSON.stringify(created.changes));
check('仓库文件自己不在待处理清单里',
      !created.changes.some((c) => /\.fossil$|_FOSSIL_/.test(c.path)), JSON.stringify(created.changes));
check('成功提示里说明去哪里纳管原有文件', /未纳入|勾选|状态页/.test(created.toast), created.toast.slice(0, 200));
check('本地文件内容原样保留',
      fs.readFileSync(path.join(NEWPROJ, '旧文件.txt'), 'utf-8') === '已有的内容\n',
      fs.readFileSync(path.join(NEWPROJ, '旧文件.txt'), 'utf-8'));
await page.screenshot({ path: path.join(SHOTS, '20-newrepo-done.png') });

/* 已经在版本管理之下的目录：必须拒绝，并把原因说清楚 */
await page.evaluate(() => window.FG.go('welcome'));
await page.waitForSelector('.action-card', { timeout: 15000 });
await page.locator('.action-card').first().click();
await page.waitForSelector('.modal-mask', { timeout: 10000 });
await fieldInput(0).fill('重复新建');
await fieldInput(1).fill(NEWPROJ);
await page.waitForTimeout(200);
await dialog().locator('.modal-foot .btn.primary').click();
await page.waitForTimeout(400);
await dialog().locator('.modal-foot .btn.primary').click();
await page.waitForFunction(
  () => [...document.querySelectorAll('.toast')].some((t) => /版本管理之下/.test(t.innerText)),
  { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(600);
const rejected = await page.evaluate(() =>
  [...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' / '));
check('已托管的目录再次新建被拒绝', /已经在版本管理之下/.test(rejected), rejected.slice(0, 240));
check('拒绝时没有生成第二个仓库文件',
      fs.readdirSync(NEWPROJ).filter((n) => n.endsWith('.fossil')).length === 1,
      fs.readdirSync(NEWPROJ).join(', '));

fs.rmSync(NEWPROJ, { recursive: true, force: true });

/* 把会话交还给演示仓库，后面的用例仍然针对 demo 跑 */
await page.evaluate((p) => window.FG.openRepo(p), path.join(ROOT, 'demo', 'work'));
await page.waitForFunction(
  () => window.FG.state.session && /suanli\.fossil$/.test(window.FG.state.session.repo),
  { timeout: 25000 });
await page.waitForTimeout(800);
check('新建流程结束后可回到演示仓库',
      (await page.evaluate(() => window.FG.state.session.repo)).endsWith('suanli.fossil'));

/* -------------------------------------------------------------- 错误路径 */
console.log('\n===== 错误提示 =====');
const bad = await page.evaluate(() => fetch('/__rpc__', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ method: 'checkin_detail', args: ['不存在的版本'] })
}).then(r => r.json()));
check('后端错误带中文提示', !bad.ok && /找不到|无法解析/.test(bad.error), bad.error);
check('错误带 hint 字段', 'hint' in bad, JSON.stringify(bad).slice(0, 120));

/* ---------------------------------------------------------------- 收尾 */
check('无未捕获页面异常', pageErrors.length === 0, pageErrors.join(' | '));
check('无请求失败', rpcFails.length === 0, rpcFails.join(' | '));
console.log('\n控制台错误：', consoleErrors.length ? consoleErrors.slice(0, 12) : '无');

fs.writeFileSync(path.join(__dirname, 'report.json'),
  JSON.stringify({ url: server, passed: results.filter(r => r.ok).length, failed, results,
                   pageErrors, consoleErrors: consoleErrors.slice(0, 20), rpcFails }, null, 2),
  'utf-8');
console.log(`\n===== 结果：通过 ${results.filter(r => r.ok).length}，失败 ${failed} =====`);

await browser.close();
process.exit(failed ? 1 : 0);
