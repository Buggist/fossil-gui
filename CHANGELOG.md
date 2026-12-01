# 更新记录 / Changelog

遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与
[语义化版本](https://semver.org/lang/zh-CN/)。

## 0.1.1 - 2026-12-02

Windows 可执行版与项目首页配图。 / Windows executable and homepage screenshots.

### 新增 / Added

- **Windows 可执行文件**：PyInstaller 单文件窗口模式，内置 Python 运行库、界面资源、
  Fossil 2.28 与第三方依赖许可；用户不需要安装 Python 或执行 pip。
- **冻结版独立设置目录**：偏好与最近打开列表改存 `%APPDATA%\FossilGUI\state.json`，
  不再尝试写入只读的临时解包目录。
- **首页截图**：中英文 README 加入仓库首页、状态与差异、新建仓库、时间线四张真实窗口截图，
  本机绝对路径已模糊处理。
- **可复现打包**：`packaging/build.py` 与 `packaging/fossil_gui.spec`，构建后生成 exe 与 SHA256 摘要。

## 0.1.0 - 2026-11-29

首次公开。 / First public release.

### 新增 / Added

- **八个页面**：仓库、状态、时间线、文件、分支、标签、同步、设置；全程不需要命令行。
- **写操作**：提交（含勾选式部分提交）、撤销、忽略、删除、打标签、关闭分支、
  新建/切换/重命名/重开分支、合并（先预演再执行）、`fossil amend` 改写最近一次提交说明、
  推送与拉取、自动同步开关。
- **只读视图**：直接以只读方式解析 `.fossil`（SQLite）取时间线、分支 DAG、文件历史、
  逐行归属（annotate）与仓库概况，不与 fossil 抢写锁。
- **冲突处理**：合并冲突时把「你的版本 / 建议版本 / 共同祖先 / 对方版本」四段并排显示，
  可逐块选择，解决前不允许提交，并保留原始文件备份。
- **新建仓库支持原地纳管**：以项目目录为主语，`fossil new` + `fossil open --keep`，
  已经写到一半的旧项目可以直接纳入管理，目录里原有文件一个都不改，
  只列在状态页等待勾选；已托管的目录会被拒绝，不会悄悄接管。
- **嵌套检出**：项目目录落在另一个 fossil 检出里面时（例如整棵笔记树都归 fossil 管），
  界面按 `fossil open --keep --nested` 处理；实测在普通空目录与非空目录上
  与不带 `--nested` 完全等价，外层工作副本的文件与状态都不受影响。
- **中文错误提示**：所有 fossil 报错都映射为中文说明与下一步建议（`fgui/api.py` 的 `ERROR_HINTS`）。
- **命令记录抽屉**：可以看到界面替你执行了哪些 fossil 命令及其输出，想学命令行时是一份对照表。
- **内置 fossil 2.28**：`tools/fossil.exe` 为官方构建，摘要见 `tools/COPYRIGHT.fossil.txt`。
- **一键启动**：`启动.bat` 自建虚拟环境、自装依赖，不需要手动激活。
- **演示仓库生成器**：`demo/build_demo_repo.py` 造一个有 15 个版本、4 条分支、
  2 个标签、一次合并、若干未提交改动的真实样例仓库。
- **回归测试**：后端 101 项（真实调用 fossil）+ 无头界面 67 项 + 真实窗口 83 项 +
  三种窗口宽度布局审计 + `启动.bat` 实测。

### 已知限制 / Known limitations

- 一个仓库同时只能有一个项目目录（fossil 的设计）。
- fossil 2.28 命令行只有 `diff` 支持 `--json`，因此历史数据走只读 SQLite 而非命令行解析。
- 改写历史只支持 `amend`（改最近一次提交），没有 rebase。
- 以 Windows 为主：内置二进制是 Windows 版；macOS / Linux 需自行安装 fossil
  并在「设置 → fossil 可执行文件」里指路径。
