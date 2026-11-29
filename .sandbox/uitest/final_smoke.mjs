/** 交付前的最后一次冒烟：按现在工作区的真实状态启动窗口，看首页与状态页。 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PY = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const CDP = 'http://127.0.0.1:9333';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 用 launch_window.py 起窗口：远程调试端口要靠 pywebview 的
// webview.settings['REMOTE_DEBUGGING_PORT'] 才真正传达到浏览器进程
// （它总会自己赋值 AdditionalBrowserArguments，环境变量会被盖掉）。
const launcher = spawn(PY, [path.join(__dirname, 'launch_window.py')], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
let log = '';
launcher.stdout.on('data', d => log += d);
launcher.stderr.on('data', d => log += d);

const deadline = Date.now() + 60000;
let hit = null;
while (Date.now() < deadline && !hit) {
  try { hit = ((await (await fetch(`${CDP}/json/list`)).json()).find(t => /index\.html/.test(t.url))); } catch (e) { }
  if (!hit) await sleep(500);
}
if (!hit) { console.log('窗口没起来：\n' + log.slice(-800)); process.exit(1); }
const browser = await chromium.connectOverCDP(CDP);
const page = browser.contexts()[0].pages().find(p => /index\.html/.test(p.url()));
await page.waitForFunction(() => window.FG && window.FG.api && window.FG.api.ready(), null, { timeout: 30000 });
await page.waitForTimeout(1200);
console.log('首页最近仓库条目：', await page.locator('.repo-item').count());
console.log('首页文案：', (await page.locator('#view-welcome').innerText()).replace(/\s+/g, ' ').slice(0, 60));
await page.screenshot({ path: path.join(__dirname, 'shots-window', 'final-welcome.png') });
await page.locator('.repo-item').first().click();
await page.waitForFunction(() => !document.getElementById('view-status').hidden, null, { timeout: 20000 });
await page.waitForTimeout(1200);
console.log('状态页改动行：', await page.locator('#view-status .rows tbody tr').count());
const fit = await page.evaluate(() => {
  const btn = document.getElementById('btn-commit');
  const foot = document.querySelector('#view-status .pane-foot');
  const pane = document.querySelector('#view-status .pane');
  const b = btn.getBoundingClientRect(), f = foot.getBoundingClientRect(), p = pane.getBoundingClientRect();
  return { vh: window.innerHeight, dpr: window.devicePixelRatio,
           pane: [Math.round(p.top), Math.round(p.bottom)],
           foot: [Math.round(f.top), Math.round(f.bottom), foot.scrollHeight, foot.clientHeight, foot.scrollTop],
           btn: [Math.round(b.top), Math.round(b.bottom)] };
});
console.log('提交框几何：', JSON.stringify(fit));
const chain = await page.evaluate(() => {
  const sels = ['#app', '.topbar', '.main', '#view-status', '#view-status .split', '#view-status .pane',
    '#view-status .pane-body', '#view-status .pane-foot', '.statusbar', '.notice', '#busy'];
  return sels.map(s => {
    const el = document.querySelector(s);
    if (!el) return `${s} = —`;
    const b = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return `${s} = [${Math.round(b.top)},${Math.round(b.bottom)}] h=${Math.round(b.height)} cssH=${cs.height} pos=${cs.position} ovf=${cs.overflowY}`;
  });
});
console.log(chain.join('\n'));
console.log('顶栏：', (await page.locator('header.topbar').innerText()).replace(/\s+/g, ' ').slice(0, 80));
await page.screenshot({ path: path.join(__dirname, 'shots-window', 'final-status.png') });
console.log('控制台错误：', log.includes('[pywebview]') ? '有' : '无');
await browser.close();
spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' });
process.exit(0);
