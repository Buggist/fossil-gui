# Fossil GUI · Fossil 版本管理图形界面

**把 Fossil SCM 装进一个窗口里用——提交、分支、合并、打标签、看历史 diff、解决冲突，全程不碰命令行。**

MIT Licensed | Windows 10 / 11 | 免安装 exe 或 Python 3.10+ 源码运行 | 内置 Fossil 2.28

[English README](README.en.md) · [更新记录](CHANGELOG.md)

---

## 这个工具想解决什么

Fossil 很强：单文件仓库、内置 wiki 与工单、几乎零配置。但它的界面是命令行。
本项目给 Fossil 套一层桌面窗口，目标是让**完全不想打开终端的人**也能把版本管理用下去：

* 每个报错都翻译成中文，并给出下一步该点哪里（不是把 fossil 的英文输出直接甩给你）；
* 危险动作（覆盖本地文件、关闭分支、带冲突提交）一律先预演、再二次确认；
* 左下角有一个「命令记录」抽屉，随时能看到界面替你执行了哪条 fossil 命令——
  想学命令行时它是一份对照表，不想看时它完全透明。

技术上是 **pywebview + WebView2** 的桌面窗口：Python 负责进程与数据，前端是纯
HTML/CSS/JS（无框架、无 CDN、无构建步骤）。写操作全部交给 `fossil.exe` 执行，
时间线、分支图这类只读数据则用 Python 自带的 `sqlite3` 以只读方式直接打开
`.fossil`（SQLite 文件）读取。

## 界面一览

<p align="center">
  <img src="docs/screenshots/welcome.png" width="49%" alt="Fossil GUI 仓库首页">
  <img src="docs/screenshots/status.png" width="49%" alt="状态页与并排差异预览">
</p>
<p align="center">
  <img src="docs/screenshots/new-repository.png" width="49%" alt="新建 Fossil 仓库对话框">
  <img src="docs/screenshots/timeline.png" width="49%" alt="时间线与分支图">
</p>

截图来自真实 WebView2 窗口；其中本机绝对路径已做模糊处理。

## 快速开始

### Windows 可执行版（不用安装 Python）

1. 打开 [Releases 页面](https://github.com/Buggist/fossil-gui/releases)，下载 `FossilGUI.exe`；
2. 双击运行。程序已内置 Python 运行库、界面资源与 Fossil 2.28，不需要安装依赖。

exe 未做商业代码签名，Windows SmartScreen 首次可能提示“未知发布者”。确认文件来自本仓库后，
可选择“仍要运行”。程序需要系统已安装 Microsoft Edge WebView2 Runtime（Win11 自带，Win10 一般随 Edge 安装）。

### 从源码运行

1. 克隆或下载本仓库到任意目录（路径里有中文、空格、`#` 都没问题）；
2. **双击 `启动.bat`**；
3. 第一次运行它会自动建 `.venv`、装唯一的直接依赖 `pywebview`（连带它的传递依赖），然后弹出窗口。

```bat
git clone https://github.com/Buggist/fossil-gui.git
cd fossil-gui
启动.bat
```

需要开发者工具（DevTools）时：`启动.bat debug`。
出错时窗口会停住等你看完信息，不会一闪而过。

不想用脚本，手动三步也等价：

```bat
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe run.py
```

> `启动.bat` 是 **GBK 编码 + CRLF**（中文 Windows 的控制台代码页是 cp936，UTF-8 的 .bat 会乱码）。
> 要改它请用 `.sandbox/write_bat.py` 重新生成，不要用默认存成 UTF-8 的编辑器直接保存。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10 / 11（64 位）。macOS / Linux 见下方说明 |
| Python | 可执行版不需要；从源码运行需要 3.10 及以上（代码用了新式类型标注） |
| WebView2 运行时 | Win11 自带；Win10 一般随 Edge 已装，缺失时见「常见问题」 |
| 第三方包 | 直接依赖只有 `pywebview` 一个（Windows 上 pip 会顺带装它的传递依赖 pythonnet 等），见 `requirements.txt` |
| Fossil | 已内置 `tools/fossil.exe`（2.28 官方构建），无需另外安装 |

macOS / Linux 也能跑：界面与后端是跨平台的，但内置的二进制是 Windows 版。
请先自行安装 fossil，然后在「设置 → fossil 可执行文件」里指到它（留空时程序会找
`tools/` 和 `PATH`）。Windows 换行、GBK 编码这些坑只在 Windows 上验证过。

## 界面导览

左侧固定导航栏，八个页面各管一摊；顶栏常驻显示当前分支、版本号和改动数量，
右侧是全局搜索、刷新、同步和主题开关；底部状态栏显示 fossil 版本、仓库大小与项目目录。

| 页面 | 用途 |
| --- | --- |
| 仓库 | 新建仓库、打开已有仓库/项目目录、从远程克隆、最近打开列表 |
| 状态 | 本地改动清单（勾选式提交）、并排/统一差异预览、撤销、忽略、冲突解决 |
| 时间线 | 全部版本 + 分支 DAG 图，按分支/作者/关键词/日期筛选，右侧看单版本详情并就地操作 |
| 文件 | 目录树浏览项目目录或任意版本，查看文件内容、历史、逐行归属（annotate） |
| 分支 | 分支列表（含颜色标识与分叉点）、新建/切换/关闭/重开/重命名/隐藏、合并 |
| 标签 | 标签列表与打标签、取消标签、查看某个标签出现在哪些版本 |
| 同步 | 远程地址、推送/拉取、自动同步开关、仓库概况与维护操作 |
| 设置 | 提交身份、仓库设置（忽略规则、CRLF、主干名等）、界面偏好、fossil 路径 |

快捷键：`Ctrl+1…8` 切换页面，`F5` 刷新，`Ctrl+Enter` 在状态页提交，`Esc` 关闭弹窗或抽屉。
项目目录里有改动时，界面每 8 秒自动检查一次，不需要手动刷新。

## 常见任务怎么做

**新建仓库**：「仓库」页 → 「新建仓库」。先选项目目录，再决定仓库文件放哪：
默认勾上「仓库文件置于项目目录下」，仓库文件名自动跟随项目名，那一栏会实时显示即将生成的
完整路径并冻结起来；取消勾选后可以另选一个目录，仓库文件名仍然跟随项目名。
确定后界面执行 `fossil new` + `fossil open --keep`，项目目录里已有的文件一个都不会被改动。

**纳管一个写到一半的旧项目**：同上，把项目目录指向那个已有的文件夹即可（fossil 的 `--keep`
会保留本地文件）。新建完成后界面不会替你自动 add，而是把这些原有文件列在状态页的
「未纳入管理」里，勾上它们再提交，就正式进入版本管理了。
如果选中的目录已经在版本管理之下（目录里有 `_FOSSIL_` 标记），界面会直接拒绝并提示换一个目录。
项目目录恰好落在另一个 fossil 检出里面时（比如你的笔记树本身就归 fossil 管）也能建——
界面按嵌套检出（`--nested`）处理，实测不会改动外层工作副本的任何文件。
若项目目录恰好落在另一个 fossil 检出里面（比如你的笔记树本身就归 fossil 管），
界面会以嵌套检出（`--nested`）方式打开它，不会因此改动外层工作副本的任何文件。

**提交改动**：状态页 → 勾选要提交的文件 → 写提交说明 → 点「提交改动」。
可选：提交时打标签、提交后关闭分支、提交前先同步。只勾中的文件会进入本次提交，
其余改动留在项目目录里。

**改最近一次提交的说明**：状态页勾上「改写最后一次提交」，提交框会变成改写模式
（分支、标签等选项自动禁用），写好新说明点「改写提交」即可。它调用 `fossil amend`，
只改那条提交展示出来的文字，不会产生新版本。

**撤销**：单条改动点「撤销」；整批反悔点列表上方的「撤销上次」，它调用 `fossil undo`，
把项目目录恢复到最近一次改动之前。进行中的合并想放弃，横幅上有「放弃合并」。

**忽略文件**：未纳管的文件点「忽略」，等价于把它加进仓库的 `ignore-glob`。

**解决冲突**：合并或更新产生冲突时，状态页会出现红色横幅。点开冲突文件，
界面把「你的版本 / 建议版本 / 共同祖先 / 对方版本」四段并排显示，
每个冲突块可单独选择采用哪一边，改完保存即视为已解决。

**分支**：分支页「新建分支」→ 起个名字即可（默认从当前版本分叉）。
切换分支就是 `fossil update <分支>`，在分支列表里点「切换到此分支」即可；
项目目录还有未提交改动时，界面会先提醒你去状态页处理。合并走「合并其它分支进来…」，
先预览受影响文件再执行。

**回到某个旧版本**：时间线里选中版本 → 右侧「切换到此版本」，项目目录里的文件会变成那个版本
（脱离分支的 detached 状态，适合翻历史）；要基于它继续干活就用「从此建分支」。

**同步**：同步页填远程地址（`http://`、`https://`、`file://`、`ssh://` 都支持），
点「同步」推送并拉取。之后打开「自动同步」，提交与合并前会自动先联网。

## 演示仓库

想先看看效果，再造一个演示仓库（15 个版本、4 条分支、2 个标签、一次合并，
外加几处未提交改动与一个未纳管的文件）：

```bat
.venv\Scripts\python.exe demo\build_demo_repo.py
```

然后在「仓库」页打开生成出来的 `demo\work`（项目目录）或 `demo\suanli.fossil`。
这个脚本可以随时重跑，会把演示仓库恢复到初始状态——所以 `demo\work\` 与
`demo\suanli.fossil` 属于生成物，没有入库（见 `.gitignore`）。

## 工作原理与已知限制

* **写操作**一律通过 `tools/fossil.exe` 执行；除「同步」页外都带 `--nosync`，
  避免联网导致行为不确定。同步只在用户点「同步」或勾选「提交前先同步」时发生。
* **只读数据**（时间线、分支图、文件历史、统计）用 Python 自带的 `sqlite3`
  以 `mode=ro` 打开仓库文件读取，不会写入任何东西，也不会和 fossil 抢锁。
  之所以这么做：fossil 2.28 的命令行只有 `diff` 支持 `--json`，没有稳定的机器可读输出。
* **一个仓库只有一个项目目录**，这是 fossil 的设计，不是本程序的限制。
  如果仓库已在别处关联过项目目录，打开时会自动定位到那个目录。
* **CRLF**：fossil 默认按 LF 管理，Windows 换行的文件会被拒绝提交。
  遇到这种情况界面会弹窗询问，点「按 CRLF 纳入管理」即可（写入仓库的 `crlf-glob`）。
* 隐藏分支（`branch hide`）不出现在分支列表里；被 `closed` 标记的分支会显示为已关闭。
* 改写历史只做了 fossil 本身支持的 amend（改最近一次提交的说明），没有 rebase 之类的功能；
  「撤销上次」用的是 fossil 的 undo 机制，只在本地有效。
* 界面偏好与最近打开列表：源码运行存在项目目录的 `.fossilgui/state.json`；Windows 可执行版存在
  `%APPDATA%\FossilGUI\state.json`。两者都**含本机绝对路径**，因此不入库；删掉即可彻底重置界面状态。

## 常见问题

**运行后窗口是白的或立刻退出**
多半是 WebView2 运行时缺失。安装 Microsoft 官方的「Evergreen Runtime」（x64）后重试；
也可先用 `启动.bat debug` 看控制台输出。

**提示找不到 fossil**
留空时程序按 `tools/fossil.exe` → `PATH` 的顺序找。其它系统请在
「设置 → fossil 可执行文件」里指向你本机装好的 fossil。

**提交时提示换行符问题**
见上文 CRLF 说明，点弹窗里的「按 CRLF 纳入管理」即可。

**界面显示的版本数和 fossil 命令行不一致**
点一次刷新（`F5`）。只读连接读取的是仓库当前快照，外部程序改动仓库后需要刷新才会重读。

**想彻底重置界面状态**
源码运行：退出程序后删除 `.fossilgui\state.json`。Windows 可执行版：退出程序后删除
`%APPDATA%\FossilGUI\state.json`。里面只有最近打开列表和界面偏好，不含仓库数据。

## 开发与自测

改动代码后可以重跑这几套回归。前三套是主力：

```bat
.venv\Scripts\python.exe .sandbox\test_api.py
cd .sandbox\uitest
npm install
node visual.mjs && node window_e2e.mjs && node layout_audit.mjs
```

| 套件 | 覆盖 | 依赖 |
| --- | --- | --- |
| `test_api.py` | 后端 104 项断言，真实调用 fossil：建库、原地纳管旧项目、嵌套检出、提交、合并冲突、amend、只读模式、错误路径 | 无 |
| `visual.mjs` | 界面 67 项断言，经本地 HTTP 模拟桥在无头 Chromium 里跑 | Node.js 18+、Chromium |
| `window_e2e.mjs` | 真实窗口 83 项断言：**启动真实 pywebview 窗口**，经 WebView2 调试端口连进去，验证原生 `js_api` 桥、真实写操作、原生文件对话框、新建仓库对话框、缩放拦截、文字选择、提交框是否被裁切 | Node.js 18+、pywebview |
| `layout_audit.mjs` | 三种窗口宽度下的横向溢出审计 | Node.js 18+、Chromium |
| `final_smoke.mjs` | 按交付状态启动真实窗口，量关键容器几何 | 同上 |
| `test_bat.py` | 实测 `启动.bat` 的首次运行分支（建环境 + 装依赖 + 起窗口，中文不乱码） | 无 |
| `frozen_smoke.mjs` | 在源码目录外启动 `dist/FossilGUI.exe`，验证建库、纳管、提交、APPDATA 设置与重启持久化 | Node.js 18+、Chromium、已构建 exe |

无头浏览器类脚本需要一份 Chromium：程序会自动找 Playwright 的浏览器缓存目录
（按当前用户与平台推导，仓库里不写死任何本机路径），也可以直接用环境变量指定：

```bat
set FGUI_CHROME=C:\path\to\chrome.exe
```

两个辅助脚本：

* `.sandbox/normalize_eol.py`：把入库文本统一成 LF——fossil 2.28 提交时会拒绝 CRLF 文本，
  而 Windows 编辑器很容易存成 CRLF。`tools/` 下的二进制与 `启动.bat` 按规则跳过，不会被改写。
* `.sandbox/verify_mirror.py`：逐文件比对 Fossil 主仓库与 git 镜像的文件清单和字节摘要。

### 构建 Windows 可执行版

```bat
.venv\Scripts\python.exe -m pip install -r requirements-build.txt
.venv\Scripts\python.exe packaging\build.py
node .sandbox\uitest\frozen_smoke.mjs
```

产物是 `dist\FossilGUI.exe` 与 `dist\FossilGUI.exe.sha256`。打包配置在
`packaging\fossil_gui.spec`，采用 PyInstaller 单文件窗口模式；界面、fossil、项目许可和
第三方依赖许可都嵌在 exe 内。正式发布前应在源码目录之外启动产物，验证新建仓库、提交与设置持久化。

真实窗口套件用的是 pywebview 的设置项 `webview.settings['REMOTE_DEBUGGING_PORT']`：
单靠 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 环境变量在这里不生效，因为 pywebview 总会给
`AdditionalBrowserArguments` 赋值并把它盖掉（见 `.sandbox/uitest/launch_window.py` 的注释）。

注意回归测试会**重建 `demo/` 演示仓库**并往里提交东西，`window_e2e.mjs` 还会临时替换
`.fossilgui/state.json`。跑完想恢复干净状态：`.venv\Scripts\python.exe .sandbox\finalize.py`。
截图与报告（`.sandbox/uitest/shots*/`、`*report.json`）是本地产物，不入库。

## 目录结构

```
启动.bat                      一键启动（自动建 venv、装依赖、起窗口；GBK + CRLF）
run.py                        启动入口
LICENSE                       MIT 许可（本项目自研部分）
CHANGELOG.md                  更新记录
fgui/                         Python 后端
  main.py                     起窗口与本地静态服务
  api.py                      暴露给界面的 75 个方法（统一 {ok,data,error,hint,commands} 协议）
  fossil.py                   fossil 命令行封装（超时、编码、命令日志）
  repodb.py                   只读 SQLite：时间线、分支、标签、文件历史、统计
  status.py                   status / numstat / 冲突标记解析
  diffparse.py                统一 diff 解析与并排配对
  workspace.py                界面偏好与最近打开（.fossilgui/state.json）
  headless.py                 开发/回归用的 HTTP 桥
web/                          前端：index.html + css/app.css + js/（无框架、无 CDN）
tools/fossil.exe              内置 Fossil 2.28（官方构建，来源与摘要见 tools/COPYRIGHT.fossil.txt）
tools/COPYRIGHT.fossil.txt    内置二进制的来源核验与上游 BSD-2-Clause 原文
demo/build_demo_repo.py       演示仓库生成器
docs/screenshots/             README 使用的真实窗口截图（路径已模糊）
packaging/                    PyInstaller 配置、图标、构建脚本与第三方许可
requirements-build.txt        打包工具依赖
.sandbox/                     回归测试、布局审计与收尾脚本
.fossil-settings/             Fossil 主仓库的忽略规则
```

## 版本与仓库说明

版本遵循[语义化版本](https://semver.org/lang/zh-CN/)，当前 0.1.1。

本项目的**版本历史以 Fossil 为主仓库**维护（`*.fossil` 单文件，随源码放在一起，
不入库）；GitHub 上的 git 仓库是发布镜像。所以你在 git 侧看到的可能是打包好的
一次发布提交，完整历史请用 Fossil 查看。

## 第三方组件

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| [Fossil SCM](https://fossil-scm.org/) 2.28 | 实际的版本管理引擎，随仓库内置于 `tools/` | BSD-2-Clause，© 2007 D. Richard Hipp |
| [pywebview](https://pywebview.flowrl.com/) 6.2.1 | 桌面窗口与 JS↔Python 桥（[仓库](https://github.com/r0x0r/pywebview)） | BSD-3-Clause，© 2014-2017 Roman Sirokov |
| pythonnet 等 | pywebview 在 Windows 上的传递依赖，由 pip 自动安装 | MIT 等宽松许可 |
| Microsoft Edge WebView2 Runtime | 渲染引擎 | 系统组件，由微软分发 |

`pywebview` 与 `pythonnet` 等运行依赖**不随源码仓库分发**，由 `pip install -r requirements.txt`
在用户自己的 `.venv` 里取得；Windows 可执行文件则按各自许可把它们打包在内，许可原文位于
`packaging/licenses/`，并嵌入 exe。上面列出只是为了说明来源与许可兼容性——
BSD-2 / BSD-3 / MIT 都能与本协议（MIT）共存，内置的 `fossil.exe` 则按其上游要求
在 `tools/COPYRIGHT.fossil.txt` 中保留了完整版权声明与许可原文。

内置二进制的来源核验（官方下载地址、压缩包与 exe 的 SHA256、比对日期）和上游许可原文
都在 [tools/COPYRIGHT.fossil.txt](tools/COPYRIGHT.fossil.txt) 里，未经任何修改。

## 许可

MIT，© 2026 [Zihe Liu](https://github.com/Buggist)。详见 [LICENSE](LICENSE)。
唯一例外是 `tools/fossil.exe`，它遵循上游的 BSD-2-Clause（见上节）。

本程序按"现状"提供，不含任何明示或暗示的保证。它会把你的真实仓库交给 fossil 操作，
重要数据请先自行备份。

## 作者

Zihe Liu · GitHub [@Buggist](https://github.com/Buggist) · poropie@foxmail.com
