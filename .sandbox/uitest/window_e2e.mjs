/**
 * 真实窗口端到端验证：启动 fgui.main（真 pywebview 窗口 + 原生 js_api 桥），
 * 通过 WebView2 的远程调试端口连进这个窗口，逐项断言桥接、读写、渲染与原生对话框。
 *
 * 与 visual.mjs 的区别：visual.mjs 走的是本地 HTTP 模拟桥，这里全部走
 * window.pywebview.api 的原生通道，验证的是用户实际会跑的那条链路。
 *
 * 运行：node window_e2e.mjs   （会重建演示仓库，并临时替换 .fossilgui/state.json）
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PY = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const CHECKOUT = path.join(ROOT, 'demo', 'work');
const STATE = path.join(ROOT, '.fossilgui', 'state.json');
const STATE_BAK = path.join(__dirname, 'state.real-window.bak.json');
const SHOTS = path.join(__dirname, 'shots-window');
const CDP = 'http://127.0.0.1:9333';

fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let failed = 0;
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 400) });
  if (!cond) failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  → ' + String(detail).slice(0, 160)}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rebuildDemo() {
  const r = spawnSync(PY, ['demo/build_demo_repo.py'], { cwd: ROOT, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error('demo rebuild failed: ' + (r.stderr || r.stdout));
}
function stashState() {
  try { fs.copyFileSync(STATE, STATE_BAK); } catch (e) { }
  try { fs.unlinkSync(STATE); } catch (e) { }   // 从"首次运行"开始，顺带验证空状态
}
function restoreState() {
  try {
    if (fs.existsSync(STATE_BAK)) fs.copyFileSync(STATE_BAK, STATE);
    else if (fs.existsSync(STATE)) fs.unlinkSync(STATE);
  } catch (e) { }
}
async function cdpReady() {
  try {
    const res = await fetch(`${CDP}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch (e) { return false; }
}
async function waitForPage(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`${CDP}/json/list`)).json();
      const hit = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (hit) return hit;
    } catch (e) { /* 端口还没起来 */ }
    await sleep(500);
  }
  throw new Error('真实窗口的调试端口没有就绪');
}

if (await cdpReady()) {
  console.log('端口 9333 已被占用：先关掉上一个被测窗口再跑。');
  process.exit(3);
}
{
  // 上一次跑崩了可能留下窗口；探针按标题找进程，会被干扰，先要求环境干净
  const r = spawnSync(PY, [path.join(__dirname, 'probe_dialog.py'), '--app-title', 'x', '--all'],
    { cwd: ROOT, encoding: 'utf-8' });
  let stale = [];
  try { stale = JSON.parse(r.stdout || '[]').filter(w => (w.title || '').includes('Fossil 版本管理')); } catch (e) { }
  if (stale.length) {
    console.log('桌面上还留着上一个实例的窗口：', stale.map(w => w.pid).join(','), '请先关闭。');
    process.exit(4);
  }
}

rebuildDemo();
stashState();

const launcher = spawn(PY, [path.join(__dirname, 'launch_window.py')], {
  cwd: ROOT,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
});
let launcherLog = '';
launcher.stdout.on('data', (d) => { launcherLog += d.toString(); });
launcher.stderr.on('data', (d) => { launcherLog += d.toString(); });

const pageErrors = [];
const consoleErrors = [];
let code = 1;
let browser = null;

function killLauncher() {
  spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' });
}

try {
  const target = await waitForPage();
  console.log('已连上真实窗口：', target.url, '\n');

  browser = await chromium.connectOverCDP(CDP);
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => /index\.html/.test(p.url())) || ctx.pages()[0];
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => pageErrors.push(String(e.message)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  const rpc = (name, ...args) =>
    page.evaluate(async ([n, a]) => await window.FG.api.rpc.apply(window.FG.api, [n].concat(a)), [name, args]);
  const raw = (name, ...args) =>
    page.evaluate(async ([n, a]) => await window.pywebview.api[n].apply(null, a), [name, args]);

  /* ------------------------------------------------------------ 1. 原生桥 */
  await page.waitForFunction(() => window.FG && window.FG.api && window.FG.api.ready(), null, { timeout: 30000 });
  const bridge = await page.evaluate(() => ({
    hasPywebview: !!window.pywebview,
    methods: window.pywebview && window.pywebview.api ? Object.keys(window.pywebview.api).length : 0,
    devBridge: window.__FG_BRIDGE__ || null,
    ready: window.FG.api.ready(),
    title: document.title,
    w: window.innerWidth, h: window.innerHeight,
    ua: navigator.userAgent,
  }));
  check('窗口标题为「Fossil 版本管理」', bridge.title.includes('Fossil'), bridge.title);
  check('真实窗口尺寸可用（>=1000x600）', bridge.w >= 1000 && bridge.h >= 600, `${bridge.w}x${bridge.h}`);
  check('宿主是 WebView2（Edge Chromium）', /Edg\//.test(bridge.ua) || /WebView2/i.test(bridge.ua), bridge.ua);
  check('window.pywebview 由宿主注入', bridge.hasPywebview === true);
  check('原生 js_api 暴露了全部后端方法', bridge.methods > 60, `方法数 ${bridge.methods}`);
  check('未启用 HTTP 开发桥（走的是原生通道）', bridge.devBridge === null, String(bridge.devBridge));
  check('前端桥接层判定就绪', bridge.ready === true);
  const rawInfo = await raw('app_info');
  check('直接调用 pywebview.api.app_info 返回协议包', rawInfo && rawInfo.ok === true, JSON.stringify(rawInfo).slice(0, 160));
  const info = await rpc('app_info');
  check('fossil 可执行文件被后端识别', /2\.2\d/.test(info.fossilVersion), info.fossilVersion);
  check('内置 fossil 路径在工作区内', String(info.fossilExe || '').includes('tools'), info.fossilExe);
  await page.screenshot({ path: path.join(SHOTS, 'w-00-welcome.png') });

  /* ------------------------------------------------------------ 2. 用界面动作打开仓库 */
  await page.evaluate((p) => window.FG.openRepo(p), CHECKOUT);
  await page.waitForFunction(() => !document.getElementById('view-status').hidden, null, { timeout: 25000 });
  const sess = await rpc('app_info');
  check('打开后 session 指向演示仓库检出', sess.session.hasCheckout === true && /suanli/.test(sess.session.repo), JSON.stringify(sess.session).slice(0, 180));
  check('仓库名显示为项目名', sess.session.name === 'suanli', sess.session.name);
  check('自动切到状态页', await page.evaluate(() => !document.getElementById('view-status').hidden));
  check('顶栏出现分支与改动计数', /trunk/.test(await page.locator('header.topbar').innerText()));
  const st0 = await rpc('status');
  const commitable = st0.changes.filter((c) => c.commitable);
  check('status 报出 3 项待提交改动', commitable.length === 3, commitable.map((c) => c.path).join(','));
  check('未纳入管理的文件单独标记', st0.changes.some((c) => c.kind === 'extra' && !c.commitable), st0.changes.map((c) => c.kind).join(','));
  check('当前分支为 trunk', st0.branch === 'trunk', st0.branch);
  await page.screenshot({ path: path.join(SHOTS, 'w-01-status.png') });

  /* ------------------------------------------------------------ 3. 读路径 */
  const tl = await rpc('timeline');
  check('timeline 列出 15 个版本', tl.entries.length === 15, tl.entries.length);
  const brs = await rpc('branches');
  check('branches 列出 4 个分支', brs.branches.length === 4, brs.branches.map((b) => b.name).join(','));
  const tg0 = await rpc('tags');
  check('tags 列出 2 个标签', Array.isArray(tg0) && tg0.length === 2, JSON.stringify(tg0.map((t) => t.name)));
  const tree = await rpc('file_tree');
  check('file_tree 返回目录树', Array.isArray(tree.items) && tree.items.some((i) => i.name === 'suanli'), JSON.stringify(tree.items || []).slice(0, 100));
  const dash = await rpc('dashboard');
  check('dashboard 统计版本数', dash.info.checkins >= 15, JSON.stringify(dash.info.checkins));
  const head = tl.entries[0].hash;
  const detail = await rpc('checkin_detail', head);
  check('checkin_detail 带改动文件', (detail.files || []).length > 0, detail.fileCount);
  const df = await rpc('diff', 'README.md');
  check('diff 解析出 hunk', (df.files[0] && df.files[0].hunks.length) > 0, JSON.stringify(df).slice(0, 120));
  const ann = await rpc('annotate', 'suanli/ganzhi.py');
  check('annotate 逐行归属', Array.isArray(ann) && ann.length > 5, ann.length);
  const hist = await rpc('file_history', 'README.md');
  check('file_history 有记录', Array.isArray(hist) && hist.length > 1, hist.length);
  const clog = await rpc('command_log');
  check('命令记录抽屉有 fossil 调用', Array.isArray(clog) && clog.length > 0, (clog[0] || {}).cmd);
  const remote = await rpc('remote_url');
  check('未配置远程时返回空而不报错', typeof remote === 'string', JSON.stringify(remote).slice(0, 100));

  /* ------------------------------------------------------------ 4. 写路径（真 fossil 落盘） */
  const newFile = path.join(CHECKOUT, 'suanli', 'e2e_window.py');
  fs.writeFileSync(newFile, '"""真实窗口 E2E 生成的文件。"""\nVALUE = 1\n', 'utf8');
  await rpc('refresh');
  const st1 = await rpc('status');
  check('新文件被识别为未纳入管理', st1.changes.some((c) => c.kind === 'extra' && /e2e_window\.py/.test(c.path)),
    st1.changes.map((c) => c.kind + ':' + c.path).join(' '));
  await rpc('add_files', ['suanli/e2e_window.py']);
  const st2 = await rpc('status');
  check('add 后进入提交集', st2.changes.some((c) => /e2e_window\.py/.test(c.path) && c.commitable && c.kind === 'added'),
    st2.changes.map((c) => c.kind + ':' + c.path).join(' '));
  const committed = await rpc('commit', {
    message: 'e2e: 真实窗口提交验证',
    paths: ['suanli/e2e_window.py'],
    allow_empty: false,
  });
  check('commit 经原生桥成功并返回新版本号', !!committed.hash, JSON.stringify(committed).slice(0, 140));
  const tl2 = await rpc('timeline');
  check('时间线出现新版本', tl2.entries.length === 16 && /真实窗口提交验证/.test(tl2.entries[0].comment), tl2.entries[0].comment);
  const amended = await rpc('amend', { comment: '真实窗口：改写后的提交说明', version: committed.hash });
  check('amend 经原生桥改提交说明', amended && /改写后/.test(amended.comment), JSON.stringify(amended).slice(0, 140));
  const tl2b = await rpc('timeline');
  check('改写不产生新版本且时间线同步', tl2b.entries.length === 16 && /改写后的提交说明/.test(tl2b.entries[0].comment),
    tl2b.entries[0].comment);
  const tagAdd = await rpc('add_tag', { tag: 'e2e-win', version: committed.hash });
  check('add_tag 成功', Array.isArray(tagAdd) && tagAdd.some((t) => t.name === 'e2e-win'), JSON.stringify(tagAdd).slice(0, 100));
  await rpc('cancel_tag', { tag: 'e2e-win', version: committed.hash });
  const tg1 = await rpc('tags');
  check('cancel_tag 生效', !tg1.some((t) => t.name === 'e2e-win'), tg1.map((t) => t.name).join(','));
  const nb = await rpc('new_branch', { name: 'e2e-win-branch', from_version: committed.hash, switch: false });
  check('new_branch 成功', nb && nb.ok !== false, JSON.stringify(nb).slice(0, 140));
  const brs2 = await rpc('branches');
  check('新分支出现在列表', brs2.branches.some((b) => b.name === 'e2e-win-branch'), brs2.branches.map((b) => b.name).join(','));
  await rpc('hide_branch', 'e2e-win-branch');
  const brs3 = await rpc('branches');
  check('hide_branch 后分支不再列出', !brs3.branches.some((b) => b.name === 'e2e-win-branch'), brs3.branches.map((b) => b.name).join(','));

  /* ------------------------------------------------------------ 5. 错误处理 */
  // 注意：跨 CDP 边界只会保留 Error.message，自定义字段要在页面里取出来
  const errObj = await page.evaluate(async () => {
    try { await window.FG.api.rpc('switch_branch', 'no-such-branch-xyz'); return null; }
    catch (e) { return { message: String((e && e.message) || e), hint: String((e && e.hint) || '') }; }
  });
  check('后端错误在前端转为 ApiError', errObj && errObj.message.length > 0, errObj && errObj.message);
  check('错误带中文 hint', !!(errObj && /找不到|分支|名称/.test(errObj.hint)), errObj && errObj.hint);
  const err2 = await page.evaluate(async () => {
    try { await window.FG.api.rpc('checkin_detail', 'deadbeefdeadbeef'); return null; }
    catch (e) { return String((e && e.message) || e); }
  });
  check('不存在的版本给出中文错误', !!err2 && /找不到/.test(err2), err2);
  const stillOk = await rpc('status');
  check('出错后后端状态未被破坏', Array.isArray(stillOk.changes), stillOk && stillOk.changes && stillOk.changes.length);

  /* ------------------------------------------------------------ 6. 界面渲染 */
  const uiChecks = [
    ['status', '#view-status .rows tbody tr', 3],
    ['timeline', '.tl-row', 15],
    ['files', '.tree-node', 6],
    ['branches', '#branch-table tbody tr', 3],
    ['tags', '#tag-table tbody tr', 2],
    ['sync', '#view-sync .card', 2],
    ['settings', '#view-settings .card', 3],
  ];
  for (const [name, sel, min] of uiChecks) {
    await page.evaluate((n) => window.FG.go(n), name);
    await page.waitForFunction((s) => document.querySelectorAll(s).length >= 1, sel, { timeout: 15000 });
    await page.waitForTimeout(500);
    const n = await page.locator(sel).count();
    check(`视图 ${name} 渲染出内容（${sel} = ${n}）`, n >= min, String(n));
    await page.screenshot({ path: path.join(SHOTS, `w-${name}.png`) });
  }
  await page.evaluate(() => window.FG.go('timeline'));
  await page.waitForTimeout(600);
  check('时间线分支图为 SVG 泳道', (await page.locator('.tl-graph svg').count()) >= 15);
  check('分支色块按分支着色', (await page.locator('.tl-row .branch').count()) >= 15);
  await page.locator('.tl-row').first().click();
  await page.waitForTimeout(700);
  check('点版本行展开详情面板', /改动了|文件/.test(await page.locator('.tl-detail').innerText()));
  await page.screenshot({ path: path.join(SHOTS, 'w-timeline-detail.png') });

  await page.evaluate(() => window.FG.go('status'));
  await page.waitForTimeout(600);
  const fit = await page.evaluate(() => {
    const btn = document.getElementById('btn-commit');
    const foot = document.querySelector('#view-status .pane-foot');
    if (!btn || !foot) return { missing: true };
    const b = btn.getBoundingClientRect(), f = foot.getBoundingClientRect();
    return { btnBottom: Math.round(b.bottom), btnTop: Math.round(b.top), footBottom: Math.round(f.bottom),
             footTop: Math.round(f.top), vh: window.innerHeight, scrolled: foot.scrollTop,
             footBox: [foot.scrollHeight, foot.clientHeight] };
  });
  check('提交按钮不滚动就完整可见',
    fit.btnBottom <= fit.footBottom + 1 && fit.btnTop >= fit.footTop - 1 && fit.scrolled === 0,
    JSON.stringify(fit));
  await page.locator('#view-status tbody tr').first().click();
  await page.waitForFunction(() => document.querySelectorAll('#diff-body .dline').length > 0, null, { timeout: 15000 });
  check('状态页差异预览渲染出行', (await page.locator('#diff-body .dline').count()) > 0);
  await page.locator('.seg button', { hasText: '并排' }).click();
  await page.waitForTimeout(500);
  check('并排差异两栏', (await page.locator('.split-diff .col').count()) >= 2);
  await page.screenshot({ path: path.join(SHOTS, 'w-status-split.png') });
  await page.locator('.seg button', { hasText: '统一' }).click();

  await page.evaluate(() => window.FG.go('files'));
  await page.waitForTimeout(500);
  await page.locator('.tree-node .nm', { hasText: /^e2e_window\.py$/ }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('#file-right .fv-line').length > 1, null, { timeout: 15000 });
  check('文件页可查看内容', (await page.locator('#file-right .fv-line').count()) >= 2);
  await page.screenshot({ path: path.join(SHOTS, 'w-files-content.png') });

  /* 主题：走真实设置通道 */
  await page.evaluate(() => window.FG.go('settings'));
  await page.waitForTimeout(400);
  await page.locator('#view-settings .seg button', { hasText: '深色' }).click();
  await page.waitForTimeout(700);
  const dark = await page.evaluate(() => document.documentElement.dataset.theme);
  check('设置页切换深色主题生效', dark === 'dark', dark);
  await page.evaluate(() => window.FG.go('timeline'));
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, 'w-dark.png') });
  await page.evaluate(() => window.FG.go('settings'));
  await page.waitForTimeout(400);
  await page.locator('#view-settings .seg button', { hasText: '浅色' }).click();
  await page.waitForTimeout(500);
  const persisted = spawnSync(PY, ['-c',
    "import json,pathlib;print(json.loads(pathlib.Path('.fossilgui/state.json').read_text(encoding='utf-8'))['settings']['theme'])"],
    { cwd: ROOT, encoding: 'utf-8' }).stdout.trim();
  check('主题选择写回 state.json', persisted === 'light', persisted);

  /* 页面缩放：宿主 WebView 默认可用 Ctrl+滚轮缩放，界面必须自己拦住 */
  const zoom = await page.evaluate(() => {
    const ev = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
    document.dispatchEvent(ev);
    const kd = new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true, bubbles: true });
    document.dispatchEvent(kd);
    return { wheel: ev.defaultPrevented, key: kd.defaultPrevented, dpr: window.devicePixelRatio };
  });
  check('Ctrl+滚轮 / Ctrl+± 缩放被拦下', zoom.wheel && zoom.key, JSON.stringify(zoom));

  /* 鼠标拖选文字：create_window(text_select=True) 是否真的生效 */
  await page.evaluate(() => window.FG.go('timeline'));
  await page.waitForTimeout(500);
  const box = await page.locator('.tl-comment').nth(2).boundingBox();
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const selected = await page.evaluate(() => (window.getSelection() || {}).toString?.() || '');
  check('可以用鼠标拖选正文文字', selected.trim().length > 1, JSON.stringify(selected));

  /* ------------------------------------------------------------ 7. 原生文件对话框
     探针要先记录窗口基线，再触发 choose，才能认出"新弹出来的那个窗口"。 */
  const probe = spawn(PY, [path.join(__dirname, 'probe_dialog.py'), '--app-title', 'Fossil 版本管理',
                           '--wait', '15', '--close'],
    { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let probeText = '';
  probe.stdout.on('data', (d) => { probeText += d.toString(); });
  const probeDone = new Promise((resolve) => probe.on('exit', resolve));
  await sleep(900);
  const chooseCall = page.evaluate(() => window.pywebview.api.choose('repo')
    .then((r) => r, (e) => ({ bridgeError: String((e && e.message) || e) })));
  await probeDone;
  let dlg = {};
  try { dlg = JSON.parse(probeText || '{}'); } catch (e) { }
  check('choose 弹出原生对话框窗口', dlg.found === true, probeText || '探针无输出');
  check('对话框已被关掉，且没有残留', !!(dlg.found && dlg.visible_now === false),
    JSON.stringify({ cls: dlg.dialog && dlg.dialog.class, still: dlg.visible_now }));
  const chooseRes = await Promise.race([chooseCall, sleep(12000).then(() => ({ timeout: true }))]);
  check('取消对话框后桥接正常返回', chooseRes && chooseRes.ok === true && chooseRes.data && chooseRes.data.cancelled === true,
    JSON.stringify(chooseRes).slice(0, 200));
  await sleep(800);
  const alive = await rpc('app_info').then(() => true, () => false);
  check('对话框关闭后窗口仍可响应', alive === true);

  /* ------------------------------------------------------ 8. 新建仓库（真实桥） */
  const NEWDIR = path.join(__dirname, 'win-newproj');
  fs.rmSync(NEWDIR, { recursive: true, force: true });
  fs.mkdirSync(NEWDIR, { recursive: true });
  fs.writeFileSync(path.join(NEWDIR, '既有文件.txt'), '原样保留的内容\n', 'utf-8');

  await page.evaluate(() => window.FG.go('welcome'));
  await sleep(600);
  await page.locator('.action-card').first().click();
  await page.waitForSelector('.modal-mask', { timeout: 15000 });
  await sleep(600);
  check('真实窗口里能打开新建仓库对话框',
        (await page.locator('.modal-mask').count()) === 1, String(await page.locator('.modal-mask').count()));
  const form = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.modal-body label')].map((l) => l.textContent.trim());
    const f = [...document.querySelectorAll('.modal-body .field')].pop();
    const inp = f.querySelector('input.input'), btn = f.querySelector('button.btn');
    const ib = inp.getBoundingClientRect(), bb = btn.getBoundingClientRect();
    return {
      labels,
      checked: document.querySelector('.modal-body input[type=checkbox]').checked,
      readOnly: inp.readOnly,
      btnDisabled: btn.disabled,
      winH: window.innerHeight,
      btnBottom: document.querySelector('.modal-foot .btn.primary').getBoundingClientRect().bottom,
      sameRow: bb.top >= ib.top - 2 && bb.bottom <= ib.bottom + 2,
      rowRects: [Math.round(ib.width), Math.round(bb.left), Math.round(bb.right)],
    };
  });
  check('字段顺序符合约定：项目名 → 项目目录 → 开关 → 仓库文件目录',
        form.labels.join('|') === '项目名称（仅界面显示）|项目目录|仓库文件置于项目目录下|仓库文件目录',
        JSON.stringify(form.labels));
  check('「仓库文件置于项目目录下」默认开启并冻结仓库目录栏',
        form.checked && form.readOnly && form.btnDisabled, JSON.stringify(form));
  check('对话框在真实窗口里没被底边裁掉', form.btnBottom <= form.winH + 1,
        JSON.stringify({ btnBottom: form.btnBottom, winH: form.winH }));
  check('「浏览…」按钮与路径输入框同一行，没有被挤到下一行', form.sameRow === true,
        JSON.stringify(form.rowRects));

  const projInput = page.locator('.modal-body .field').nth(1).locator('input.input');
  await projInput.fill(NEWDIR);
  await page.locator('.modal-body .field').first().locator('input.input').fill('窗口回归项目');
  await sleep(400);
  const derived = await page.locator('.modal-body .field').nth(2).locator('input.input').inputValue();
  check('冻结栏实时显示派生出来的仓库文件路径',
        derived === path.join(NEWDIR, '窗口回归项目.fossil'), derived);
  await page.screenshot({ path: path.join(SHOTS, '19-newrepo.png') });

  await page.locator('.modal-mask').last().locator('.modal-foot .btn.primary').click();
  await sleep(500);
  check('创建前有二次确认', (await page.locator('.modal-mask').count()) >= 2,
        String(await page.locator('.modal-mask').count()));
  await page.locator('.modal-mask').last().locator('.modal-foot .btn.primary').click();
  await page.waitForFunction(
    () => window.FG.state.view === 'status' && window.FG.state.session
      && /窗口回归项目/.test(window.FG.state.session.repo), { timeout: 30000 }).catch(() => { });
  await sleep(1500);
  const after = await page.evaluate(() => ({
    view: window.FG.state.view,
    session: window.FG.state.session,
    changes: (window.FG.state.status ? window.FG.state.status.changes : [])
      .map((c) => c.path + ':' + c.kind),
  }));
  check('原生桥新建仓库成功并停在状态页', after.view === 'status', JSON.stringify(after).slice(0, 200));
  check('仓库文件按项目名生成在项目目录里',
        fs.existsSync(path.join(NEWDIR, '窗口回归项目.fossil')), fs.readdirSync(NEWDIR).join(', '));
  check('fossil 关联标记已写入项目目录', fs.existsSync(path.join(NEWDIR, '_FOSSIL_')));
  check('会话指向新项目目录',
        after.session && /win-newproj$/.test(after.session.checkout || ''),
        JSON.stringify(after.session || {}).slice(0, 200));
  check('原有文件只列为未纳入管理，没有被自动 add',
        after.changes.length === 1 && /既有文件\.txt:extra/.test(after.changes[0]),
        JSON.stringify(after.changes));
  check('原有文件内容原样保留',
        fs.readFileSync(path.join(NEWDIR, '既有文件.txt'), 'utf-8') === '原样保留的内容\n');

  await page.evaluate((p) => window.FG.openRepo(p), CHECKOUT);
  await page.waitForFunction(
    () => window.FG.state.session && /suanli/.test(window.FG.state.session.repo), { timeout: 30000 })
    .catch(() => { });
  await sleep(1200);
  const backAgain = await page.evaluate(() => (window.FG.state.session || {}).repo);
  check('新建流程结束能切回演示仓库', /suanli/.test(String(backAgain)), String(backAgain));
  fs.rmSync(NEWDIR, { recursive: true, force: true });

  /* ------------------------------------------------------------ 9. 稳定性 */
  check('无未捕获页面异常', pageErrors.length === 0, pageErrors.join(' | '));
  check('无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('窗口进程全程存活', !launcher.killed && launcher.exitCode === null, 'exit=' + launcher.exitCode);
  check('宿主没有往控制台抛异常', !/\[pywebview\]|Traceback|Exception/.test(launcherLog),
    launcherLog.slice(0, 300));
  code = failed ? 1 : 0;
} catch (e) {
  console.log('\n!! 执行中断：', e && e.message);
  console.log(launcherLog.slice(-2500));
  code = 2;
} finally {
  if (browser) { try { await browser.close(); } catch (e) { } }
  killLauncher();
  restoreState();
  fs.writeFileSync(path.join(__dirname, 'window_report.json'),
    JSON.stringify({ passed: results.length - failed, failed, results, pageErrors, consoleErrors }, null, 2), 'utf-8');
}

console.log(`\n===== 真实窗口结果：通过 ${results.length - failed}，失败 ${failed} =====`);
console.log('截图目录：', SHOTS);
process.exit(code);
