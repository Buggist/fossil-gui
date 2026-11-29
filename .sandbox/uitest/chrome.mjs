/**
 * 找本机可用的 Chromium 可执行文件——不在仓库里写死任何用户目录。
 *
 * 顺序：FGUI_CHROME 环境变量 → Playwright 浏览器缓存（按当前用户与平台推导）
 *       → playwright-core 自带的 registry 路径。
 * 找不到时抛错并提示怎么装。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function cacheDirs() {
  const home = os.homedir();
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return [process.env.PLAYWRIGHT_BROWSERS_PATH];
  if (process.platform === 'win32') {
    return [path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright')];
  }
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Caches', 'ms-playwright')];
  return [path.join(home, '.cache', 'ms-playwright')];
}

function candidates() {
  const bin = process.platform === 'win32'
    ? ['chrome-win', 'chrome-win64', 'chrome.exe']
    : process.platform === 'darwin'
      ? ['chrome-mac', 'chrome-mac-asan', 'Chromium.app/Contents/MacOS/Chromium']
      : ['chrome-linux', 'chrome-linux64', 'chrome'];
  const out = [];
  for (const dir of cacheDirs()) {
    let versions = [];
    try { versions = fs.readdirSync(dir).filter((n) => /^chrom/i.test(n)); } catch (e) { continue; }
    versions.sort().reverse();               // 新版本优先
    for (const v of versions) {
      for (const b of bin) {
        out.push(path.join(dir, v, b));
        if (process.platform === 'win32') out.push(path.join(dir, v, b, 'chrome.exe'));
        else out.push(path.join(dir, v, b, 'chrome'));
      }
    }
  }
  return out;
}

export function findChromium() {
  const env = process.env.FGUI_CHROME;
  if (env && fs.existsSync(env)) return env;
  for (const c of candidates()) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  throw new Error(
    '没找到 Chromium。装一次 Playwright 浏览器（npx playwright install chromium），' +
    '或用 FGUI_CHROME 指定可执行文件路径。');
}
