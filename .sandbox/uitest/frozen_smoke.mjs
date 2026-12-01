import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const EXE = path.resolve(process.argv[2] || path.join(ROOT, 'dist', 'FossilGUI.exe'));
const CDP_PORT = 9444;
const CDP = `http://127.0.0.1:${CDP_PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!fs.existsSync(EXE)) throw new Error(`找不到可执行文件：${EXE}`);
try {
  await fetch(`${CDP}/json/version`, { signal: AbortSignal.timeout(1000) });
  throw new Error(`调试端口 ${CDP_PORT} 已被占用`);
} catch (error) {
  if (error.message.includes('已被占用')) throw error;
}

const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgui-frozen-'));
const appData = path.join(runDir, 'appdata');
const project = path.join(runDir, '冻结版测试项目');
fs.mkdirSync(appData, { recursive: true });
fs.copyFileSync(EXE, path.join(runDir, 'FossilGUI.exe'));

let child = null;
let browser = null;
let failed = 0;
function check(name, condition, detail = '') {
  if (!condition) failed++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${name}${condition ? '' : '  → ' + String(detail).slice(0, 180)}`);
}
function launch() {
  child = spawn(path.join(runDir, 'FossilGUI.exe'), [], {
    cwd: runDir,
    env: { ...process.env, APPDATA: appData, FGUI_CDP_PORT: String(CDP_PORT) },
    stdio: 'ignore',
  });
}
function stop() {
  if (browser) {
    browser.close().catch(() => {});
    browser = null;
  }
  if (child && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    child = null;
  }
}
async function connect() {
  const deadline = Date.now() + 60000;
  let hit = null;
  while (Date.now() < deadline && !hit) {
    if (child && child.exitCode !== null) throw new Error(`冻结版提前退出，退出码 ${child.exitCode}`);
    try {
      const list = await (await fetch(`${CDP}/json/list`)).json();
      hit = list.find((item) => item.type === 'page' && /index\.html/.test(item.url));
    } catch (error) { }
    if (!hit) await sleep(500);
  }
  if (!hit) throw new Error('冻结版调试端口没有就绪');
  browser = await chromium.connectOverCDP(CDP);
  const page = browser.contexts()[0].pages().find((item) => /index\.html/.test(item.url()));
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => window.FG && window.FG.api && window.FG.api.ready(), null, { timeout: 30000 });
  return page;
}

try {
  launch();
  const page = await connect();
  const rpc = (name, ...args) => page.evaluate(
    async ([method, values]) => window.FG.api.rpc.apply(window.FG.api, [method].concat(values)),
    [name, args],
  );
  const info = await rpc('app_info');
  check('冻结版从源码目录外启动', !info.fossilExe.includes(ROOT), info.fossilExe);
  check('内置 fossil 被识别', /2\.28/.test(info.fossilVersion), info.fossilVersion);
  check('界面资源已解包并可访问', await page.locator('#view-welcome').isVisible());
  check('中文首页文案正常', (await page.locator('#view-welcome').innerText()).includes('用图形界面管理'));

  await rpc('init_repo', { project_dir: project, label: '冻结版测试项目' });
  await page.evaluate((dir) => window.FG.openRepo(dir), project);
  await page.waitForFunction(() => !document.getElementById('view-status').hidden);
  fs.writeFileSync(path.join(project, 'hello.txt'), 'hello from frozen app\n', 'utf8');
  const status = await rpc('status');
  check('新建仓库与项目目录关联成功', status.changes.some((item) => item.path === 'hello.txt' && item.kind === 'extra'), JSON.stringify(status.changes));
  await rpc('add_files', ['hello.txt']);
  const committed = await rpc('commit', { message: '冻结版冒烟测试', paths: ['hello.txt'] });
  check('冻结版可以提交真实文件', !!committed.hash, committed.hash);
  const timeline = await rpc('timeline');
  check('提交后时间线可读', timeline.entries.length >= 1 && timeline.entries.some((item) => item.comment.includes('冻结版冒烟测试')), timeline.entries.length);

  const stateFile = path.join(appData, 'FossilGUI', 'state.json');
  check('设置写入 APPDATA', fs.existsSync(stateFile), stateFile);
  check('可执行文件旁没有状态目录', !fs.existsSync(path.join(runDir, '.fossilgui', 'state.json')));
  await rpc('set_settings', { diffContext: 7 });
  await page.screenshot({ path: path.join(__dirname, 'shots-window', 'frozen-status.png') });
  stop();

  launch();
  const page2 = await connect();
  const info2 = await page2.evaluate(async () => window.FG.api.rpc('app_info'));
  check('重启后偏好仍然保留', info2.settings.diffContext === 7, info2.settings.diffContext);
  check('重启后最近仓库仍然保留', info2.recent.some((item) => item.repo.includes('冻结版测试项目')), JSON.stringify(info2.recent));
  console.log(`冻结版隔离冒烟：${failed ? '失败' : '通过'}`);
} finally {
  stop();
  await sleep(1000);
  try {
    fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.log(`临时目录清理失败（不影响测试结论）：${runDir}`);
  }
}
process.exit(failed ? 1 : 0);
