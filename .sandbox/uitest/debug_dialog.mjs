/** 单独排查 choose 原生对话框：探针先记基线，再触发 choose，看弹出的是什么窗口。 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PY = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const CDP = 'http://127.0.0.1:9333';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const launcher = spawn(PY, [path.join(__dirname, 'launch_window.py')], {
  cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
});
let log = '';
launcher.stdout.on('data', (d) => { log += d; });
launcher.stderr.on('data', (d) => { log += d; });

const deadline = Date.now() + 60000;
let hit = null;
while (Date.now() < deadline && !hit) {
  try { hit = ((await (await fetch(`${CDP}/json/list`)).json()).find((t) => /index\.html/.test(t.url))); } catch (e) { }
  if (!hit) await sleep(500);
}
const browser = await chromium.connectOverCDP(CDP);
const page = browser.contexts()[0].pages().find(p => /index\.html/.test(p.url()));
await page.waitForFunction(() => window.FG && window.FG.api && window.FG.api.ready(), null, { timeout: 30000 });

const probe = spawn(PY, [path.join(__dirname, 'probe_dialog.py'), '--app-title', 'Fossil 版本管理',
  '--wait', '14', '--close'], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
let probeText = '';
probe.stdout.on('data', (d) => { probeText += d.toString(); });
const probeDone = new Promise(r => probe.on('exit', r));
await sleep(900);
const chooseCall = page.evaluate(() => window.pywebview.api.choose('repo')
  .then((r) => r, (e) => ({ bridgeError: String((e && e.message) || e) })));
await sleep(3000);
const shot = path.join(__dirname, 'shots-window', 'desktop-during-choose.png').replace(/\\/g, '/');
spawnSync('powershell', ['-NoProfile', '-Command',
  `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen(0,0,0,0,$bmp.Size)
$bmp.Save('${shot}')`], { cwd: ROOT });
await probeDone;
console.log('探针：', probeText.slice(0, 2000));
const res = await Promise.race([chooseCall, sleep(12000).then(() => ({ timeout: true }))]);
console.log('choose 返回：', JSON.stringify(res));
console.log('--- stderr ---\n' + log.slice(-600));
await browser.close();
spawnSync('taskkill', ['/PID', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' });
process.exit(0);
