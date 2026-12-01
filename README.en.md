# Fossil GUI · a desktop client for Fossil SCM

**Fossil SCM inside a window. Commits, branches, merges, tags, historical diffs and conflict
resolution — all by clicking. You never have to touch the command line.**

MIT Licensed | Windows 10 / 11 | Standalone exe or Python 3.10+ source run | Fossil 2.28 bundled

[中文说明](README.md) · [Changelog](CHANGELOG.md)

---

## What this is for

Fossil is excellent — a single-file repository, built-in wiki and ticket system, almost zero
configuration. But its interface is a terminal. This project puts a desktop window on top of it
so that people who never want to open a console can still use version control properly:

* every error is translated into Chinese with a suggestion of what to click next, instead of
  dumping fossil's English output at you;
* destructive actions (overwriting local files, closing a branch, committing with conflicts)
  are previewed first and then double-confirmed;
* a **command log** drawer in the lower-left corner shows exactly which fossil commands the UI
  ran on your behalf — a cheat sheet if you ever want to learn the CLI, invisible if you don't.

Under the hood it is a **pywebview + WebView2** desktop window: Python handles processes and
data, the frontend is plain HTML/CSS/JS (no framework, no CDN, no build step). All write
operations go through `fossil.exe`. Read-only data — timeline, branch graph, file history — is
obtained by opening the `.fossil` file (which is SQLite) with Python's own `sqlite3` in
read-only mode.

## Screenshots

<p align="center">
  <img src="docs/screenshots/welcome.png" width="49%" alt="Fossil GUI repository home">
  <img src="docs/screenshots/status.png" width="49%" alt="Status view with side-by-side diff">
</p>
<p align="center">
  <img src="docs/screenshots/new-repository.png" width="49%" alt="New Fossil repository dialog">
  <img src="docs/screenshots/timeline.png" width="49%" alt="Timeline and branch graph">
</p>

Captured from a real WebView2 window. Absolute local paths have been blurred.

## Quick start

### Windows executable (no Python installation)

1. Open the [Releases page](https://github.com/Buggist/fossil-gui/releases) and download
   `FossilGUI.exe`;
2. double-click it. The Python runtime, UI assets and Fossil 2.28 are already bundled.

The executable is not commercially code-signed, so Windows SmartScreen may report an unknown
publisher on first launch. If you downloaded it from this repository, choose **Run anyway**.
Microsoft Edge WebView2 Runtime must be present (included with Windows 11, normally installed
with Edge on Windows 10).

### Run from source

1. Clone or download this repository anywhere (paths with spaces, `#` or non-ASCII characters
   are fine);
2. **double-click `启动.bat`**;
3. on the first run it creates `.venv`, installs the single direct dependency (`pywebview`) plus
   its transitive ones, then opens the window.

```bat
git clone https://github.com/Buggist/fossil-gui.git
cd fossil-gui
启动.bat
```

With DevTools: `启动.bat debug`. If something goes wrong the window stays open so you can read
the message instead of watching it vanish.

The manual equivalent:

```bat
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe run.py
```

> `启动.bat` is saved as **GBK with CRLF**, because Chinese Windows consoles use code page
> cp936 and a UTF-8 .bat turns into mojibake. To edit it, regenerate it with
> `.sandbox/write_bat.py` rather than saving from an editor that defaults to UTF-8.

## Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10 / 11 (64-bit). See below for macOS / Linux |
| Python | not needed for the executable; 3.10 or newer for source runs (modern type annotations) |
| WebView2 Runtime | preinstalled on Win11; usually present on Win10 with Edge |
| Python packages | one direct dependency, `pywebview` (pip pulls its transitive deps such as pythonnet on Windows) — see `requirements.txt` |
| Fossil | bundled as `tools/fossil.exe` (official 2.28 build), nothing to install |

macOS and Linux work too: the backend and UI are portable, but the bundled binary is the
Windows build. Install fossil yourself and point **Settings → fossil executable** at it
(when left empty the app looks in `tools/` and then on `PATH`). Caveat: only the Windows
code paths (CRLF, GBK console) have actually been tested.

## The eight views

A fixed navigation rail on the left; the top bar always shows the current branch, version and
change count; global search, refresh, sync and theme live on the right; the status bar at the
bottom shows the fossil version, repository size and project directory.

| View | Purpose |
| --- | --- |
| Repository | create a repository, open an existing `.fossil` or project directory, clone from a remote, recent list |
| Status | local changes (checkbox-driven commit), unified/side-by-side diff preview, revert, ignore, conflict resolution |
| Timeline | all check-ins with a branch DAG, filtered by branch/author/keyword/date, with an inline detail panel |
| Files | directory tree of the project directory or any version, file content, history, per-line attribution (annotate) |
| Branches | branch list with colours and fork points; create/switch/close/reopen/rename/hide, merge |
| Tags | tag list, add/cancel tags, see which check-ins carry a tag |
| Sync | remote URL, push/pull, autosync toggle, repository stats and maintenance |
| Settings | commit identity, repository settings (ignore rules, CRLF, trunk name), UI preferences, fossil path |

Shortcuts: `Ctrl+1…8` switch views, `F5` refresh, `Ctrl+Enter` commit on the status page,
`Esc` close a dialog or drawer. When the project directory has changes the UI re-checks every
8 seconds on its own.

## Common tasks

**Create a repository** — Repository view → *New repository*. Pick the project directory first,
then decide where the repository file goes. By default *Put the repository file inside the
project directory* is ticked: the repository file name follows the project name, the field shows
the full derived path live and stays frozen. Untick it to choose another directory — the file
name still follows the project name. The UI then runs `fossil new` + `fossil open --keep`;
nothing already in the project directory is modified.

**Adopt a half-finished project** — same dialog, just point the project directory at the
existing folder (`--keep` preserves local files). The UI deliberately does **not** run
`fossil add` for you: the pre-existing files are listed on the status page as untracked, and you
tick the ones you want before committing. If the folder is already under version control (it
contains a `_FOSSIL_` marker), the action is refused with an explanation. When the chosen
project directory merely sits *inside* another fossil check-out — say your whole notes tree is
fossil-managed — the UI opens it as a nested check-out (`--nested`), which was measured to leave
the outer working copy completely untouched.

**Commit** — Status view → tick files → write a message → *Commit*. You can also add a tag,
close the branch afterwards, or sync first. Only the ticked files are included.

**Reword the last commit** — tick *Rewrite the last commit* on the status page; branch/tag
options disable themselves and the button becomes *Rewrite*. This calls `fossil amend` and
changes only the displayed text, without creating a new check-in.

**Undo** — per change use *Revert*; for a batch use *Undo last*, which calls `fossil undo`.
An in-progress merge can be abandoned from the banner.

**Ignore a file** — *Ignore* on an untracked file, equivalent to adding it to `ignore-glob`.

**Resolve conflicts** — a red banner appears on the status page. Opening the file shows four
panes (yours / suggested / common ancestor / incoming); each hunk can be resolved individually,
and committing stays blocked until none are left. The original file is kept as a backup.

**Branches** — *New branch* on the branches view (forks from the current version by default).
Switching is `fossil update <branch>`; if the project directory has uncommitted changes the UI
sends you to the status page first. Merging offers a preview of affected files before executing.

**Go back to an old version** — select it in the timeline → *Switch to this version*. The project
directory moves to that check-in in a detached state (good for reading history); to keep working
from it use *Create a branch from here*.

**Sync** — set a remote URL on the sync view (`http://`, `https://`, `file://`, `ssh://` all work)
and press sync. Turning on *autosync* makes commits and merges fetch first.

## Demo repository

Want to see it working before using your own repository? Build a demo one (15 check-ins,
4 branches, 2 tags, one merge, plus a few uncommitted changes and an untracked file):

```bat
.venv\Scripts\python.exe demo\build_demo_repo.py
```

Then open the generated `demo\work` (project directory) or `demo\suanli.fossil` from the
Repository view. The script is re-runnable and always restores the demo to its initial state —
which is why `demo/work/` and `demo/suanli.fossil` are generated artefacts and not committed
(see `.gitignore`).

## How it works, and known limits

* **Writes** always go through `tools/fossil.exe`; everything except the sync view passes
  `--nosync` so behaviour stays deterministic offline. Network traffic happens only when you
  press sync or tick *sync before committing*.
* **Read-only data** is taken over `sqlite3` with `mode=ro`, which never writes and never
  contends with fossil. Reason: fossil 2.28's CLI only supports `--json` for `diff`; there is no
  stable machine-readable output otherwise.
* **One repository, one project directory** — that is fossil's design, not a limitation of this UI.
  If the repository is associated elsewhere, opening it locates that directory automatically.
* **CRLF** — fossil manages LF by default and refuses CRLF files. The UI detects this, asks, and
  writes the pattern into the repository's `crlf-glob` when you agree.
* Hidden branches (`branch hide`) are not listed; branches tagged `closed` show as closed.
* History rewriting is limited to what fossil itself supports (`amend`); there is no rebase.
  *Undo last* uses fossil's undo mechanism, which is local only.
* UI preferences and the recent list live in `.fossilgui/state.json` for source runs, and in
  `%APPDATA%\FossilGUI\state.json` for the Windows executable. Both contain absolute local paths
  and are therefore not committed. Delete the file to reset the interface.

## Troubleshooting

**Blank window, or it exits immediately** — the WebView2 runtime is probably missing. Install
Microsoft's Evergreen Runtime (x64), or run `启动.bat debug` to read the console output.

**"fossil not found"** — with the setting left empty the app tries `tools/fossil.exe` then `PATH`.
On non-Windows systems point it at your own fossil installation.

**Commit refused because of line endings** — see the CRLF note above; choose *Adopt as CRLF*.

**The UI shows a different number of versions than the CLI** — press `F5`. Read-only connections
see the snapshot at open time.

## Development and regression tests

```bat
.venv\Scripts\python.exe .sandbox\test_api.py
cd .sandbox\uitest
npm install
node visual.mjs && node window_e2e.mjs && node layout_audit.mjs
```

| Suite | Coverage | Needs |
| --- | --- | --- |
| `test_api.py` | 104 backend assertions against a real fossil: init, onboarding an existing project, nested checkout, commit, merge conflicts, amend, read-only mode, error paths | — |
| `visual.mjs` | 67 UI assertions through a local HTTP mock bridge in headless Chromium | Node 18+, Chromium |
| `window_e2e.mjs` | 83 assertions against a **real pywebview window**, attached through the WebView2 debug port: native `js_api` bridge, real writes, native file dialog, the new-repository dialog, zoom interception, text selection, commit-box clipping | Node 18+, pywebview |
| `layout_audit.mjs` | horizontal overflow audit at three window widths | Node 18+, Chromium |
| `final_smoke.mjs` | one real-window smoke run measuring container geometry | as above |
| `test_bat.py` | exercises `启动.bat` including the "no .venv yet" first-run branch | — |
| `frozen_smoke.mjs` | launches `dist/FossilGUI.exe` outside the source tree; verifies init, onboarding, commit, APPDATA settings and restart persistence | Node 18+, Chromium, built exe |

Headless suites need a Chromium build. They derive the Playwright browser cache directory from
the current user and platform (no machine-specific path is hardcoded in the repository), or you
can point at one explicitly:

```bat
set FGUI_CHROME=C:\path\to\chrome.exe
```

Two helper scripts live alongside the suites:

* `.sandbox/normalize_eol.py` — converts tracked text files to LF. fossil 2.28 refuses to commit
  CRLF text, while Windows editors keep producing it. Binaries under `tools/` and `启动.bat`
  are skipped by rule and never rewritten.
* `.sandbox/verify_mirror.py` — compares the Fossil master repository with the git mirror,
  file list plus per-file byte digests.

### Build the Windows executable

```bat
.venv\Scripts\python.exe -m pip install -r requirements-build.txt
.venv\Scripts\python.exe packaging\build.py
node .sandbox\uitest/frozen_smoke.mjs
```

This produces `dist\FossilGUI.exe` and `dist\FossilGUI.exe.sha256`. The PyInstaller one-file,
windowed configuration is `packaging\fossil_gui.spec`; UI assets, fossil, the project license and
third-party dependency licenses are embedded. Before publishing, run the executable outside the
source tree and verify repository creation, committing and settings persistence.

The real-window suite relies on pywebview's `webview.settings['REMOTE_DEBUGGING_PORT']`; the
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` environment variable alone does not work here, because
pywebview always assigns `AdditionalBrowserArguments` itself and that takes precedence (see the
comment in `.sandbox/uitest/launch_window.py`).

Note that the suites **rebuild the demo repository** and commit into it, and `window_e2e.mjs`
temporarily replaces `.fossilgui/state.json`. To restore a clean state afterwards run
`.venv\Scripts\python.exe .sandbox\finalize.py`. Screenshots and reports
(`.sandbox/uitest/shots*/`, `*report.json`) are local artefacts and are not committed.

## Repository layout

```
启动.bat                      one-click launcher (creates venv, installs deps, opens window; GBK + CRLF)
run.py                        entry point
LICENSE                       MIT, for the code in this repository
CHANGELOG.md                  release notes
fgui/                         Python backend
  main.py                     window + local static server
  api.py                      75 methods exposed to the UI ({ok,data,error,hint,commands} protocol)
  fossil.py                   fossil CLI wrapper (timeouts, encoding, command log)
  repodb.py                   read-only SQLite: timeline, branches, tags, file history, stats
  status.py                   status / numstat / conflict-marker parsing
  diffparse.py                unified diff parsing and side-by-side pairing
  workspace.py                preferences and recent repositories (.fossilgui/state.json)
  headless.py                 HTTP bridge used by the regression suites
web/                          frontend: index.html + css/app.css + js/ (no framework, no CDN)
tools/fossil.exe              bundled Fossil 2.28 (official build)
tools/COPYRIGHT.fossil.txt    provenance, hashes and the upstream BSD-2-Clause text
demo/build_demo_repo.py       demo repository generator
docs/screenshots/             README screenshots from the real window (paths blurred)
packaging/                    PyInstaller config, icon, build script and dependency licenses
requirements-build.txt        packaging dependencies
.sandbox/                     regression suites, layout audit, cleanup script
.fossil-settings/             ignore rules for the Fossil master repository
```

## Versioning and repository policy

Versions follow semver; the current release is 0.1.1.

**The authoritative history of this project is kept in Fossil** (a single `*.fossil` file stored
alongside the source, not committed). The git repository on GitHub is a release mirror, so the
git history may be a squashed snapshot of a release; use Fossil for the complete history.

## Third-party components

| Component | Role | License |
| --- | --- | --- |
| [Fossil SCM](https://fossil-scm.org/) 2.28 | the actual version control engine, bundled in `tools/` | BSD-2-Clause, © 2007 D. Richard Hipp |
| [pywebview](https://pywebview.flowrl.com/) 6.2.1 | desktop window and JS↔Python bridge ([repo](https://github.com/r0x0r/pywebview)) | BSD-3-Clause, © 2014-2017 Roman Sirokov |
| pythonnet etc. | pywebview's transitive dependencies on Windows, installed by pip | MIT and other permissive licenses |
| Microsoft Edge WebView2 Runtime | rendering engine | system component, distributed by Microsoft |

The runtime dependencies are not redistributed inside the source repository; users get them
through `pip install -r requirements.txt` into their own `.venv`. The Windows executable bundles
them under their respective licenses, with the license texts in `packaging/licenses/` and embedded
in the exe. The list above shows that the licenses are compatible with MIT, and records that the
bundled `fossil.exe` keeps its full upstream copyright notice in `tools/COPYRIGHT.fossil.txt`, as
BSD-2-Clause requires.

Provenance for the bundled binary — official download URL, SHA256 of the archive and of the exe,
and the date they were compared — plus the verbatim upstream license are in
[tools/COPYRIGHT.fossil.txt](tools/COPYRIGHT.fossil.txt). The binary is unmodified.

## License

MIT, © 2026 [Zihe Liu](https://github.com/Buggist). See [LICENSE](LICENSE).
The single exception is `tools/fossil.exe`, which is covered by upstream's BSD-2-Clause.

This software is provided "as is", without warranty of any kind. It drives fossil against your
real repositories — back up anything important first.

## Author

Zihe Liu · GitHub [@Buggist](https://github.com/Buggist) · poropie@foxmail.com
