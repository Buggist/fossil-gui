/**
 * 布局溢出审计：在几种典型窗口宽度下逐页检查有没有横向滚动条 / 被截断的容器。
 * 用 HTTP 开发桥 + 无头 Chromium（和 visual.mjs 同一套界面），只读不写。
 * 运行：node layout_audit.mjs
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
const CHROME = findChromium();
const VIEWS = ['welcome', 'status', 'timeline', 'files', 'branches', 'tags', 'sync', 'settings'];

function startServer() {
  try { fs.unlinkSync(path.join(__dirname, 'state.audit.json')); } catch (e) { }
  const args = ['-m', 'fgui.headless', '--repo', REPO, '--state', path.join(__dirname, 'state.audit.json')];
  const proc = spawn(PY, args, { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  let buf = '';
  proc.stderr.on('data', (d) => { buf += d; });
  proc.stdout.on('data', (d) => { buf += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务未就绪:\n' + buf)), 30000);
    const onData = (b) => {
      const m = /http:\/\/127\.0\.0\.1:\d+\/index\.html\?devbridge=1/.exec(b.toString());
      if (m) { clearTimeout(timer); proc.stdout.off('data', onData); resolve({ url: m[0], proc }); }
    };
    proc.stdout.on('data', onData);
    proc.on('exit', (c) => { clearTimeout(timer); reject(new Error('服务退出 ' + c + '\n' + buf)); });
  });
}

const { url, proc: serverProc } = await startServer();
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
let problems = 0;
try {
  for (const size of [[1320, 840], [1180, 760], [980, 620]]) {
    const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.FG && window.FG.api && window.FG.api.ready(), null, { timeout: 20000 });
    await page.evaluate((p) => window.FG.openRepo(p), REPO);
    await page.waitForTimeout(1500);
    console.log(`\n=== 窗口 ${size[0]}x${size[1]} ===`);
    for (const view of VIEWS) {
      await page.evaluate((v) => window.FG.go(v), view);
      await page.waitForTimeout(700);
      const report = await page.evaluate(() => {
        const out = { pageScroll: 0, boxes: [] };
        const de = document.documentElement;
        out.pageScroll = de.scrollWidth - de.clientWidth;
        const all = document.querySelectorAll('.view *');
        for (const el of all) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || el.offsetParent === null) continue;
          // overflow: hidden + ellipsis 是"故意截断"，不算溢出；只盯真正会出滚动条的
          if (el.scrollWidth - el.clientWidth > 1 && (cs.overflowX === 'auto' || cs.overflowX === 'scroll')) {
            const cls = (el.className || '').toString().split(' ').slice(0, 2).join('.');
            out.boxes.push(`${el.tagName.toLowerCase()}.${cls} 溢出 ${el.scrollWidth - el.clientWidth}px`);
          }
        }
        out.boxes = [...new Set(out.boxes)].slice(0, 6);
        return out;
      });
      const bad = report.pageScroll > 1 || report.boxes.length;
      if (bad) problems++;
      console.log(`  ${bad ? '⚠ ' : '  '} ${view.padEnd(9)} 页面横向溢出 ${report.pageScroll}px  ${report.boxes.join(' | ')}`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  try { serverProc.kill(); } catch (e) { }
}
console.log(problems ? `\n发现 ${problems} 处横向溢出` : '\n没有横向溢出');
process.exit(problems ? 1 : 0);
