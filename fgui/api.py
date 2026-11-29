"""暴露给前端 JS 的接口层。

约定：
  * 所有方法都不向 JS 抛异常，统一返回 {"ok", "data", "error", "commands"}。
  * 写操作一律通过 fossil CLI，保持 fossil 自己的锁与一致性规则；
    历史 / 分支 / 标签 / 文件清单等查询走只读 SQL。
  * 提交、合并、切换版本默认带 --nosync，避免每次操作都去联网等待远端；
    界面上有独立的“同步 / 拉取 / 推送”按钮，用户主动触发。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from . import APP_ROOT, __version__
from .diffparse import parse as parse_diff
from .diffparse import side_by_side
from .fossil import Command, FossilCli, FossilError
from .repodb import RepoDb, branch_color
from .status import parse_conflict, parse_numstat, parse_status, rebuild_conflict, sort_changes
from .workspace import Workspace

CHECKOUT_NEEDED = "这个仓库还没有关联项目目录，无法执行该操作。"
NO_REPO = "还没有打开仓库。"

#: fossil 报错文本 -> 界面可操作的提示
ERROR_HINTS = [
    (re.compile(r"CR/LF line endings", re.I),
     "这些文件是 CRLF 换行，而仓库按 LF 管理，fossil 会中止提交。可以点“按 CRLF 纳入管理”，"
     "等价于把它们加入仓库的 crlf-glob 设置。"),
    (re.compile(r"not a fossil repository", re.I),
     "远程地址不是一个有效的 Fossil 仓库，请检查“同步”面板里的远程地址。"),
    (re.compile(r"please set your name|user name|set a user name", re.I),
     "还没有设置提交用户名，请到“设置”里填写。"),
    (re.compile(r"abort.*unresolved merge conflict", re.I),
     "仍有未解决的合并冲突：请先到“状态”页处理冲突，或勾选“允许提交带冲突标记”。"),
    (re.compile(r"cannot merge into a closed leaf", re.I),
     "当前分支已关闭，需要先切换到未关闭的分支再合并。"),
    (re.compile(r"database is locked", re.I),
     "仓库正被其它 fossil 进程占用，请稍候重试。"),
    (re.compile(r"unable to open database file|no such file", re.I),
     "打不开仓库文件：它可能已被移动、改名或删除，请重新选择仓库文件或项目目录。"),
    (re.compile(r"already checked out", re.I),
     "一个仓库同时只能有一个项目目录；它已经在别处打开了。"),
    (re.compile(r"already an open tree", re.I),
     "这个目录落在另一个 fossil 检出的里面。界面新建仓库时会以嵌套检出方式打开；"
     "如果不想嵌套，请把项目目录选在那个工作副本之外。"),
    (re.compile(r"nothing has changed", re.I),
     "没有可提交的改动；如果确实要生成一个空提交，请勾选“允许空提交”。"),
    (re.compile(r"cannot resolve name", re.I),
     "找不到同名的分支、标签或版本号，请核对拼写，或先在列表里点选目标。"),
    (re.compile(r"would lose|attempted update", re.I),
     "本地改动会被这次操作覆盖：请先提交，或在“状态”页撤销这些改动。"),
    (re.compile(r"not within a checkout|no checkout", re.I),
     "这个操作要在项目目录里执行，请先关联一个项目目录。"),
    (re.compile(r"already exists", re.I),
     "同名对象已经存在，请换一个名称。"),
    (re.compile(r"permission denied|being used by another process|拒绝访问|正由另一进程", re.I),
     "文件正被其它程序占用或没有写入权限，请关闭它后重试。"),
]


def _hint_for(text: str) -> str:
    for pattern, hint in ERROR_HINTS:
        if pattern.search(text or ""):
            return hint
    return ""


def _ok(data: Any = None, commands: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {"ok": True, "data": data, "error": "", "hint": "", "commands": commands or []}


def _err(message: str, commands: list[dict[str, Any]] | None = None,
         extra: dict[str, Any] | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"ok": False, "data": None, "error": message or "未知错误",
                           "hint": _hint_for(message), "commands": commands or []}
    out.update(extra or {})
    return out


def with_payload(func: Callable[..., Any]) -> Callable[..., Any]:
    """允许 JS 用一个对象发起调用：api.commit({message, paths, ...})。

    前端控件多，逐个位置传参很容易错位；这里把单个 dict 参数按形参名展开，
    同时保留位置/关键字调用方式，自测脚本仍能直接用。
    """
    import functools
    import inspect
    names = [p for p in inspect.signature(func).parameters if p != "self"]

    @functools.wraps(func)
    def wrapper(self: Any, *args: Any, **kw: Any) -> Any:
        if len(args) == 1 and isinstance(args[0], dict) and not kw:
            unknown = set(args[0]) - set(names)
            if unknown:
                raise FossilError(f"不认识的参数：{'、'.join(sorted(unknown))}")
            kw = dict(args[0])
            args = ()
        return func(self, *args, **kw)

    return wrapper


def guard(func: Callable[..., Any]) -> Callable[..., Any]:
    """把异常翻译成界面可展示的返回值，并附上本次执行过的命令记录。"""

    def wrapper(*args: Any, **kw: Any) -> dict[str, Any]:
        self: FossilApi | None = args[0] if args else None
        before = len(self.cli.log.items) if self else 0
        try:
            result = func(*args, **kw)
            if isinstance(result, dict) and "ok" in result:
                _attach_commands(self, result, before)
                return result
            return _ok(result, _new_commands(self, before))
        except FossilError as exc:
            return _err(str(exc), _new_commands(self, before),
                        {"rc": exc.rc, "out": exc.out, "err": exc.err, "cmd": exc.cmd})
        except FileNotFoundError as exc:
            return _err(f"路径不存在：{exc.filename}", _new_commands(self, before))
        except KeyError as exc:
            return _err(f"找不到对应的记录：{exc.args[0]}", _new_commands(self, before))
        except PermissionError as exc:
            return _err(f"权限不足：{exc.filename or exc}", _new_commands(self, before))
        except Exception as exc:
            import traceback
            message = str(exc).strip() or type(exc).__name__
            return _err(message, _new_commands(self, before),
                        {"traceback": traceback.format_exc()[-3000:],
                         "errorType": type(exc).__name__})


    wrapper.__name__ = func.__name__
    return wrapper


def _new_commands(api: "FossilApi | None", before: int) -> list[dict[str, Any]]:
    if not api:
        return []
    return [c.to_dict() for c in api.cli.log.items[before:] if c.cmd != "fossil"]


def _attach_commands(api: "FossilApi | None", result: dict[str, Any], before: int) -> None:
    if api is not None and not result.get("commands"):
        result["commands"] = _new_commands(api, before)


# --------------------------------------------------------------------- 文本读写
def read_text_lines(path: Path) -> tuple[str, str]:
    """读文本并返回 (去掉行尾 \\r 的内容, 该行使用的换行符)。"""
    data = path.read_bytes()
    text = data.decode("utf-8", errors="replace")
    crlf = text.count("\r\n")
    lf = text.count("\n") - crlf
    ending = "\r\n" if crlf > lf else "\n"
    return text.replace("\r\n", "\n"), ending


def write_text_lines(path: Path, text: str, ending: str) -> None:
    """按原文件的换行风格写回，避免一次冲突解决顺带改掉整篇换行。"""
    payload = text.replace("\n", ending) if ending != "\n" else text
    path.write_bytes(payload.encode("utf-8"))


class Session:
    """当前打开的仓库：仓库文件 + 可选的项目目录。"""

    def __init__(self, repo: str, checkout: str = "", label: str = ""):
        self.repo = str(repo)
        self.checkout = str(checkout) if checkout else ""
        self.label = label
        self._db: RepoDb | None = None
        self.db_error = ""
        self.opened_at = time.time()

    @property
    def db(self) -> RepoDb:
        if self._db is None:
            try:
                self._db = RepoDb(self.repo)
                self.db_error = ""
            except Exception as exc:
                self.db_error = str(exc)
                raise
        return self._db

    def refresh_db(self) -> None:
        self._db = None

    @property
    def has_checkout(self) -> bool:
        return bool(self.checkout) and Path(self.checkout).is_dir() \
            and (Path(self.checkout) / "_FOSSIL_").exists()

    def name(self) -> str:
        if self.label:
            return self.label
        try:
            return self.db.info()["name"] or Path(self.repo).stem
        except Exception:
            return Path(self.repo).stem


class FossilApi:
    """JS 侧通过 window.api.<method>() 调用的对象。"""

    def __init__(self, workspace: Workspace | None = None):
        self.ws = workspace or Workspace()
        self.cli = FossilCli(self.ws.settings.get("fossilPath") or None)
        self.session: Session | None = None
        self._window = None

    def attach_window(self, window: Any) -> None:
        self._window = window

    # ------------------------------------------------------------ 内部工具
    def _target(self) -> tuple[str | None, str | None]:
        """返回 (cwd, repo)：有项目目录时用 cwd，否则退回 -R 直接指向仓库文件。

        两者只能给一个：带着 -R 调用 fossil，即使身处项目目录，它也会按“没有项目目录”
        处理（annotate 会拒绝执行，user default 会读到另一个作用域的值）。
        """
        s = self.session
        if s and s.has_checkout:
            return s.checkout, None
        if s:
            return None, s.repo
        return str(APP_ROOT), None

    def _cli(self, *args: str, cwd: str | None = None, repo: str | None = None,
             **kw: Any) -> Command:
        """按当前会话的作用域执行 fossil：cwd 与 -R 只会用到其中一个。"""
        if cwd is None and repo is None:
            cwd, repo = self._target()
        return self.cli.run(*args, cwd=cwd, repo=repo, **kw)


    def _run(self, *args: str, cwd: str | None = None, repo: str | None = None,
             nosync: bool = False, **kw: Any) -> Command:
        if cwd is None and repo is None:
            cwd, repo = self._target()
        return self.cli.run(*args, cwd=cwd, repo=repo, nosync=nosync, **kw)

    def _require_session(self) -> Session:
        if not self.session:
            raise FossilError(NO_REPO)
        return self.session

    def _require_checkout(self) -> str:
        s = self._require_session()
        if not s.has_checkout:
            raise FossilError(CHECKOUT_NEEDED)
        return s.checkout

    # -------------------------------------------------- 应用 / 本工具目录
    @guard
    @with_payload
    def app_info(self) -> dict[str, Any]:
        return {
            "app": "Fossil GUI",
            "version": __version__,
            "fossilExe": self.cli.exe,
            "fossilVersion": self.cli.version,
            "workspaceRoot": str(APP_ROOT),
            "settings": dict(self.ws.settings),
            "recent": self.ws.recent(),
            "session": self._session_payload(),
        }

    def _session_payload(self) -> dict[str, Any] | None:
        if not self.session:
            return None
        s = self.session
        info: dict[str, Any]
        try:
            info = s.db.info()
        except Exception as exc:
            info = {"error": str(exc)}
        head: dict[str, Any] = {}
        if s.has_checkout:
            try:
                st = self._status_raw()
                head = {"hash": st["checkout"]["hash"], "branch": st["branch"],
                        "utc": st["checkout"]["utc"], "dirty": not st["clean"],
                        "conflict": st["hasConflict"], "comment": st["comment"]}
            except FossilError as exc:
                head = {"error": str(exc)}
        return {"repo": s.repo, "checkout": s.checkout, "name": s.name(),
                "hasCheckout": s.has_checkout, "info": info, "head": head}

    @guard
    def set_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        merged = self.ws.set_settings(updates or {})
        if updates and "fossilPath" in updates:
            self.cli = FossilCli(merged.get("fossilPath") or None)
        if updates and "username" in updates:
            user = (updates.get("username") or "").strip()
            if user and self.session and self.session.has_checkout:
                self._run("user", user)
        return {"settings": merged, "fossilVersion": self.cli.version,
                "fossilExe": self.cli.exe}

    @guard
    @with_payload
    def command_log(self, n: int = 80) -> list[dict[str, Any]]:
        return self.cli.log.recent(n)

    @guard
    @with_payload
    def clear_command_log(self) -> bool:
        self.cli.log.clear()
        return True

    # ------------------------------------------------------------ 原生对话框
    @guard
    @with_payload
    def choose(self, kind: str = "repo") -> dict[str, Any]:
        """弹出系统原生选择框。

        pywebview 的 create_file_dialog 只认 dialog_type / directory /
        allow_multiple / save_filename / file_types 这几个参数，没有 title；
        file_types 的每一项必须写成 "说明 (*.ext)" 这种字符串。
        """
        import webview

        if self._window is None:
            return _err("界面尚未就绪")
        fd = getattr(webview, "FileDialog", None)
        open_mode = fd.OPEN if fd else webview.OPEN_DIALOG
        folder_mode = fd.FOLDER if fd else webview.FOLDER_DIALOG
        save_mode = fd.SAVE if fd else webview.SAVE_DIALOG

        fossil_types = ("Fossil 仓库 (*.fossil)", "所有文件 (*.*)")
        specs = {
            "repo": (open_mode, {"file_types": fossil_types}),
            "file": (open_mode, {}),
            "checkout": (folder_mode, {}),
            "dir": (folder_mode, {}),
            "save": (save_mode, {"file_types": fossil_types,
                                 "save_filename": "repository.fossil"}),
        }
        if kind not in specs:
            return _err(f"未知的选择类型：{kind}")
        mode, kw = specs[kind]
        result = self._window.create_file_dialog(mode, **kw)
        if not result:
            return _ok({"cancelled": True, "path": ""})
        path = result[0] if isinstance(result, (list, tuple)) else str(result)
        return _ok({"cancelled": False, "path": str(path)})

    # ---------------------------------------------------------------- 仓库操作
    @guard
    @with_payload
    def open_path(self, path: str) -> dict[str, Any]:
        """既可以是 .fossil 仓库文件，也可以是已有的项目目录。"""
        p = Path(path)
        if not p.exists():
            raise FossilError(f"路径不存在：{p}")
        if p.is_dir():
            if (p / "_FOSSIL_").exists():
                return self._activate(self._repo_from_checkout(p), str(p))
            guess = self._find_repo_in(p)
            if guess:
                return self._activate(guess, "")
            raise FossilError(f"{p} 既不是已关联的项目目录，也没有包含 .fossil 仓库文件。")
        return self._activate(str(p), "")

    def _repo_from_checkout(self, checkout: Path) -> str:
        cmd = self.cli.run("status", cwd=str(checkout), record=False, ok_codes=(0, 1))
        for line in cmd.out.splitlines():
            m = re.match(r"^repository:\s+(.+)$", line.strip())
            if m:
                return m.group(1).strip()
        raise FossilError("无法从项目目录定位仓库文件，请改为直接选择 .fossil 文件。")

    @staticmethod
    def _find_repo_in(folder: Path) -> str:
        for cand in sorted(folder.glob("*.fossil")):
            return str(cand)
        for cand in sorted(folder.glob("*/*.fossil")):
            return str(cand)
        return ""

    def _activate(self, repo: str, checkout: str, label: str = "") -> dict[str, Any]:
        repo = str(self._abs(repo))
        RepoDb(repo)                      # 打开失败会抛异常，顺便校验文件确实是仓库
        if checkout and not (self._abs(checkout) / "_FOSSIL_").exists():
            checkout = ""
        if checkout:
            checkout = str(self._abs(checkout))
        else:
            checkout = self._guess_checkout(repo)
        self.session = Session(repo, checkout, label)
        self.ws.touch_recent(repo, checkout, self.session.name())
        return _ok(self._bootstrap())


    def _guess_checkout(self, repo: str) -> str:
        """在仓库文件同级或子目录里找一个正打开它的项目目录。"""
        rp = Path(repo)
        base = rp.parent
        if not base.is_dir():
            return ""
        folders = [base] + [c for c in base.iterdir() if c.is_dir()]
        for d in folders:
            if not (d / "_FOSSIL_").exists():
                continue
            try:
                found = self._repo_from_checkout(d)
            except (FossilError, OSError):
                continue
            try:
                if Path(found).resolve() == rp.resolve():
                    return str(d)
            except OSError:
                continue
        return ""

    @guard
    @with_payload
    def rename_repo(self, label: str) -> dict[str, Any]:
        s = self._require_session()
        s.label = (label or "").strip()
        self.ws.touch_recent(s.repo, s.checkout, s.name())
        return _ok(self._bootstrap())

    @guard
    @with_payload
    def refresh(self) -> dict[str, Any]:
        self._require_session()
        if self.session:
            self.session.refresh_db()
        return _ok(self._bootstrap())

    def _bootstrap(self) -> dict[str, Any]:
        s = self._require_session()
        payload: dict[str, Any] = {"session": self._session_payload(), "repoInfo": {},
                                   "branches": [], "tags": [], "stats": {},
                                   "remoteUrl": "", "errors": {}}
        try:
            payload["repoInfo"] = s.db.info()
        except Exception as exc:
            payload["errors"]["info"] = str(exc)
        try:
            payload["branches"] = s.db.branches()
        except Exception as exc:
            payload["errors"]["branches"] = str(exc)
        try:
            payload["tags"] = s.db.tags()
        except Exception as exc:
            payload["errors"]["tags"] = str(exc)
        try:
            payload["stats"] = s.db.stats()
        except Exception as exc:
            payload["errors"]["stats"] = str(exc)
        try:
            payload["remoteUrl"] = self._remote_url()
        except FossilError as exc:
            payload["errors"]["remote"] = str(exc)
        if s.has_checkout:
            try:
                payload["status"] = self._status_raw()
            except FossilError as exc:
                payload["errors"]["status"] = str(exc)
        return payload

    @guard
    @with_payload
    def close_repo(self) -> dict[str, Any]:
        self.session = None
        return _ok({"recent": self.ws.recent()})

    @guard
    @with_payload
    def remove_recent(self, repo: str) -> dict[str, Any]:
        self.ws.drop_recent(repo)
        if self.session and self.session.repo == str(Path(repo)):
            self.session = None
        return _ok({"recent": self.ws.recent()})

    @guard
    @with_payload
    def init_repo(self, project_dir: str, repo_dir: str = "", label: str = "") -> dict[str, Any]:
        """新建仓库并关联项目目录：fossil new + fossil open --keep。

        project_dir 是用户真正干活的那个文件夹。它可以是空文件夹（全新项目），
        也可以是已经写到一半的旧项目——`--keep` 只建立关联、不动任何本地文件
        （实测：open --keep 前后每个文件的 md5 都不变），目录里原有的文件会以
        "未纳入管理"出现在状态页，由用户自己勾选加入提交。

        repo_dir 留空 = 仓库文件就放在项目目录里（fossil 会忽略自己的仓库文件，
        status/extras 都不会把它列出来）；给了别处则仓库文件名同样取项目名。

        为什么带 --nested：fossil 默认拒绝"在一个已检出的目录树里再开检出"，
        报的是英文的 there is already an open tree。用户的笔记树本身可能就归
        fossil 管着，在里面新建子项目是很正常的动作。实测结论（回归用例见
        .sandbox/test_api.py 的"项目目录位于另一个检出之内时仍能新建"）：
        项目树之外的空目录与非空目录上，--keep --nested 与 --keep 行为完全一致
        （本地文件零改动），只有嵌套那一种情形才会被 --nested 放行；父检出的
        status 与文件都不会被影响。目录自己已经托管的情况仍然由
        _refuse_existing_checkout 挡在门外。
        """
        if not project_dir:
            raise FossilError("请选择项目目录。")
        proj = self._abs(project_dir)
        self._refuse_existing_checkout(proj)
        name = self._repo_stem(label, proj)
        base = self._abs(repo_dir) if repo_dir else proj
        if repo_dir:
            base.mkdir(parents=True, exist_ok=True)
        rp = base / f"{name}.fossil"
        if rp.exists():
            raise FossilError(f"仓库文件已存在：{rp}")
        proj.mkdir(parents=True, exist_ok=True)
        self.cli.run("new", str(rp), cwd=str(rp.parent))
        # 空目录带 --keep 与不带完全等价，所以一律带上，省掉一条分支
        self.cli.run("open", str(rp), "--keep", "--nested", cwd=str(proj))
        self._apply_default_user(proj)
        return self._activate(str(rp), str(proj), label)

    @guard
    @with_payload
    def clone_repo(self, url: str, dest_repo: str, checkout_dir: str = "",
                   label: str = "") -> dict[str, Any]:
        if not url:
            raise FossilError("请填写要克隆的仓库地址。")
        if not dest_repo:
            raise FossilError("请选择保存位置。")
        dp = self._abs(dest_repo)
        if dp.is_dir() or dp.suffix.lower() != ".fossil":
            name = re.split(r"[\\/]", url.rstrip("/"))[-1].replace(".fossil", "") or "repository"
            dp = (dp if dp.is_dir() else dp.parent) / f"{name or 'repository'}.fossil"
        dp.parent.mkdir(parents=True, exist_ok=True)
        if dp.exists():
            raise FossilError(f"文件已存在：{dp}")
        if checkout_dir:
            ck = self._abs(checkout_dir)
            self._require_empty_dir(ck)
            ck.mkdir(parents=True, exist_ok=True)
        # fossil clone 的用法是 `clone URL FILENAME`（此构建不接受 --url）
        self.cli.run("clone", url, str(dp), cwd=str(dp.parent), timeout=1800)
        if checkout_dir:
            # --nested 的理由同 init_repo：克隆目标可能落在另一个已检出的目录树里
            self.cli.run("open", str(dp), "--nested", cwd=str(ck))
            self._apply_default_user(ck)
            return self._activate(str(dp), str(ck), label or dp.stem)
        return self._activate(str(dp), "", label or dp.stem)

    @staticmethod
    def _abs(path: str) -> Path:
        return Path(path).expanduser().resolve()

    @staticmethod
    def _require_empty_dir(ck: Path) -> None:
        if ck.exists() and any(ck.iterdir()):
            raise FossilError(f"项目目录不是空目录：{ck}")

    @staticmethod
    def _refuse_existing_checkout(d: Path) -> None:
        """目录里已经有 fossil 的关联标记，就不能再往里新建仓库。"""
        for marker in ("_FOSSIL_", ".fossil"):
            if (d / marker).exists():
                raise FossilError(
                    f"这个目录已经在版本管理之下（{marker}）：{d}；"
                    "请换一个目录，或先在它自己的界面里解除项目目录关联。")

    @staticmethod
    def _repo_stem(label: str, proj: Path) -> str:
        raw = (label or "").strip() or proj.name
        raw = re.sub(r'[\\/:*?"<>|]', "", raw).strip().strip(".")
        return raw or proj.name or "repository"

    def _apply_default_user(self, checkout: Path) -> None:
        user = (self.ws.settings.get("username") or "").strip()
        if not user:
            return
        self.cli.try_run("user", "default", user, cwd=str(checkout), stdin="")

    @guard
    @with_payload
    def checkout_here(self, checkout_dir: str, version: str = "") -> dict[str, Any]:
        """把当前仓库关联到一个目录（用于只打开了 .fossil 的情况）。"""
        s = self._require_session()
        if not checkout_dir:
            raise FossilError("请选择项目目录。")
        ck = self._abs(checkout_dir)
        self._require_empty_dir(ck)
        ck.mkdir(parents=True, exist_ok=True)
        args = ["open", s.repo] + ([version] if version else [])
        self.cli.run(*args, cwd=str(ck))
        self._apply_default_user(ck)
        s.checkout = str(ck)
        s.refresh_db()
        self.ws.touch_recent(s.repo, str(ck), s.name())
        return _ok(self._bootstrap())

    @guard
    @with_payload
    def detach_checkout(self, force: bool = False) -> dict[str, Any]:
        """解除项目目录关联（fossil close），磁盘上的文件保持不动。"""
        s = self._require_session()
        cwd = self._require_checkout()
        cmd = self._run("close", *(["--force"] if force else []), cwd=cwd,
                        ok_codes=(0,) if not force else (0, 1))
        s.checkout = ""
        self.ws.touch_recent(s.repo, "", s.name())
        return _ok({"output": cmd.out.strip(), "bootstrap": self._bootstrap()})

    # ------------------------------------------------------------------ 状态
    def _full_hash(self, partial: str) -> str:
        """fossil 的报头把 64 位 SHA3 hash 截到 40 位显示，这里回到完整值，
        好让界面各处（时间线高亮、按钮禁用判断）能用同一个 key 比较。"""
        if not partial or self.session is None:
            return partial or ""
        try:
            hit = self.session.db.resolve(partial)
        except Exception:
            return partial
        return hit["hash"] if hit else partial

    def _status_raw(self, record: bool = False) -> dict[str, Any]:
        """解析项目目录的报状。record=True 时把这条命令记进“命令记录”面板，
        自动轮询走默认值，避免每 8 秒往日志里塞一条。"""
        cwd = self._require_checkout()
        cmd = self._run("status", cwd=cwd, ok_codes=(0, 1), record=record)
        st = parse_status(cmd.out)
        for key in ("checkout", "parent"):
            item = st.get(key) or {}
            if item.get("hash"):
                item["hash"] = self._full_hash(item["hash"])

        try:
            num = parse_numstat(self._run("diff", "--numstat", cwd=cwd, ok_codes=(0, 1),
                                          record=False).out)
            for c in st["changes"]:
                pair = num.get(c["path"])
                if pair:
                    c["adds"], c["dels"] = pair
        except FossilError:
            pass
        try:
            extras = self._run("extras", cwd=cwd, ok_codes=(0, 1), record=False).out
            st["extras"] = [l.strip() for l in extras.splitlines() if l.strip()]
            st["extraCount"] = len(st["extras"])
            # fossil status 默认只列提交集，未纳管的文件单独取回并并入变更列表，
            # 界面上归到“未纳入管理”分组，提供“加入版本管理 / 忽略”两个动作。
            known = {c["path"] for c in st["changes"]}
            for entry in st["extras"]:
                path = entry.rstrip("/")
                if path in known or not path:
                    continue
                known.add(path)
                st["changes"].append({"path": path, "word": "EXTRA", "label": "未纳入管理",
                                      "kind": "extra", "commitable": False,
                                      "isDir": entry.endswith("/")})
            st["changes"] = sort_changes(st["changes"])
        except FossilError:
            st["extras"], st["extraCount"] = [], 0
        try:
            st["currentBranch"] = self._run("branch", "current", cwd=cwd,
                                            record=False).out.strip()
        except FossilError:
            st["currentBranch"] = st.get("branch", "")
        st["command"] = cmd.to_dict()
        return st

    @guard
    @with_payload
    def status(self) -> dict[str, Any]:
        return _ok(self._status_raw(record=True))

    @guard
    @with_payload
    def quick_check(self) -> dict[str, Any]:
        """轻量刷新：只回状态与当前分支，供自动轮询使用。"""
        s = self._require_session()
        if not s.has_checkout:
            return _ok({"hasCheckout": False})
        st = self._status_raw()
        return _ok({"hasCheckout": True, "counts": st["counts"], "clean": st["clean"],
                    "branch": st["branch"], "hasConflict": st["hasConflict"],
                    "checkout": st["checkout"], "changeCount": len(st["changes"])})

    # ------------------------------------------------------------------ 差异
    def _diff_payload(self, cmd: Command) -> dict[str, Any]:
        files = parse_diff(cmd.out)
        return {"files": files,
                "sideBySide": {f["path"]: side_by_side(f["hunks"]) for f in files},
                "raw": cmd.out, "empty": not cmd.out.strip()}

    @guard
    @with_payload
    def diff(self, path: str = "", from_rev: str = "", to_rev: str = "",
             ignore_space: bool = False) -> dict[str, Any]:
        cwd = self._require_checkout()
        args = ["diff", "--unified", "-c", str(int(self.ws.settings.get("diffContext", 3)))]
        if ignore_space:
            args.append("--ignore-all-space")
        if from_rev:
            args += ["--from", from_rev]
        if to_rev:
            args += ["--to", to_rev]
        if path:
            args += [path]
        return _ok(self._diff_payload(self._run(*args, cwd=cwd, ok_codes=(0, 1))))

    @guard
    @with_payload
    def diff_checkin(self, version: str, parent: str = "") -> dict[str, Any]:
        """某个历史版本相对父版本的完整差异（没有项目目录也可用）。"""
        s = self._require_session()
        args = (["diff", "--unified", "--from", parent, "--to", version] if parent
                else ["diff", "--unified", "--checkin", version])
        cmd = self._cli(*args, ok_codes=(0, 1))
        return _ok(self._diff_payload(cmd))

    @guard
    @with_payload
    def diff_files(self, path: str, from_rev: str, to_rev: str) -> dict[str, Any]:
        s = self._require_session()
        cmd = self._cli("diff", "--unified", "--from", from_rev, "--to", to_rev, path,
                        ok_codes=(0, 1))
        return _ok(self._diff_payload(cmd))

    # ---------------------------------------------------------------- 冲突处理
    @guard
    @with_payload
    def conflict_view(self, path: str) -> dict[str, Any]:
        cwd = Path(self._require_checkout())
        full = cwd / path
        if not full.is_file():
            raise FossilError(f"文件不存在：{path}")
        text, ending = read_text_lines(full)
        parsed = parse_conflict(text)
        parsed.update({"path": path, "lineEnding": ending,
                       "raw": text, "size": full.stat().st_size})
        return _ok(parsed)

    @guard
    @with_payload
    def conflict_resolve(self, path: str, choices: list[dict[str, Any]],
                        mark_merged: bool = False) -> dict[str, Any]:
        """按每个冲突块的选择重写文件；冲突标记清空后 fossil 即视为已解决。"""
        cwd = Path(self._require_checkout())
        full = cwd / path
        text, ending = read_text_lines(full)
        rebuilt = rebuild_conflict(text, choices or [])
        backup = cwd / (path + ".fgui-backup")
        backup.parent.mkdir(parents=True, exist_ok=True)
        backup.write_bytes(text.replace("\n", ending).encode("utf-8")
                           if ending != "\n" else text.encode("utf-8"))
        write_text_lines(full, rebuilt, ending)
        left = parse_conflict(rebuilt)["count"]
        cmd = self._run("status", path, ok_codes=(0, 1), record=False)
        return _ok({"remaining": left, "backup": str(backup),
                    "changes": parse_status(cmd.out)["changes"]})

    # ------------------------------------------------------------ 文件级操作
    @guard
    @with_payload
    def add_files(self, paths: list[str]) -> dict[str, Any]:
        if not paths:
            raise FossilError("请先选择文件。")
        self._run("add", "--", *paths)
        return _ok(self._status_raw())

    @guard
    @with_payload
    def add_new_and_missing(self) -> dict[str, Any]:
        self._run("addremove")
        return _ok(self._status_raw())

    @guard
    @with_payload
    def delete_files(self, paths: list[str], keep_on_disk: bool = False) -> dict[str, Any]:
        if not paths:
            raise FossilError("请先选择文件。")
        self._run("delete" if keep_on_disk else "rm", "--", *paths)
        return _ok(self._status_raw())

    @guard
    @with_payload
    def revert_files(self, paths: list[str]) -> dict[str, Any]:
        if not paths:
            raise FossilError("请先选择文件。")
        self._run("revert", "--", *paths, ok_codes=(0, 1))
        return _ok(self._status_raw())

    @guard
    @with_payload
    def ignore_files(self, patterns: list[str]) -> dict[str, Any]:
        """把模式追加到仓库的 ignore-glob 设置里。"""
        current = self._read_setting("ignore-glob")
        joined = " ".join(p for p in patterns if p)
        if not joined:
            raise FossilError("没有要忽略的模式。")
        merged = " ".join(sorted(set(current.split()) | set(joined.split())))
        return _ok({"ignoreGlob": self._set_setting("ignore-glob", merged)})

    @guard
    @with_payload
    def get_ignore_glob(self) -> dict[str, Any]:
        return _ok({"value": self._read_setting("ignore-glob")})

    @guard
    @with_payload
    def set_ignore_glob(self, value: str) -> dict[str, Any]:
        return _ok({"value": self._set_setting("ignore-glob", (value or "").strip())})


    @guard
    @with_payload
    def rename_file(self, old: str, new: str) -> dict[str, Any]:
        self._run("mv", old, new)
        return _ok(self._status_raw())

    @guard
    @with_payload
    def reveal(self, path: str, open_with: bool = False) -> dict[str, Any]:
        cwd = Path(self._require_checkout())
        full = (cwd / path) if path else cwd
        if not full.exists():
            raise FossilError(f"路径不存在：{full}")
        if os.name == "nt":
            if open_with:
                os.startfile(str(full))  # type: ignore[attr-defined]
            else:
                subprocess.Popen(["explorer", "/select,", str(full)])
        else:
            subprocess.Popen(["xdg-open", str(full)])
        return _ok({"path": str(full)})

    @guard
    @with_payload
    def read_local_file(self, path: str, max_bytes: int = 512_000) -> dict[str, Any]:
        cwd = Path(self._require_checkout())
        full = (cwd / path) if path else cwd
        if not full.is_file():
            raise FossilError(f"文件不存在：{path}")
        text, ending = read_text_lines(full)
        clipped = len(text) > max_bytes
        return _ok({"path": path, "text": text[:max_bytes], "lineEnding": ending,
                    "size": full.stat().st_size, "clipped": clipped})

    # ------------------------------------------------------------------ 提交
    @guard
    @with_payload
    def commit(self, message: str, paths: list[str] | None = None, branch: str = "",
               close_branch: bool = False, tag: str = "", date_override: str = "",
               allow_empty: bool = False, integrate: bool = False,
               allow_conflict: bool = False, sync: bool = False) -> dict[str, Any]:
        self._require_checkout()
        if not message.strip() and not (paths or []):
            raise FossilError("请填写提交说明。")
        args = ["commit", "-m", message.strip() or "(no comment)", "--no-prompt"]
        if allow_conflict:
            args.append("--allow-conflict")
        if allow_empty:
            args.append("--allow-empty")
        if branch:
            args += ["--branch", branch]
        if close_branch:
            args.append("--close")
        if integrate:
            args.append("--integrate")
        if date_override:
            args += ["--date-override", date_override]
        if paths:
            args += ["--", *paths]
        cmd = self._run(*args, nosync=not sync, timeout=180,
                        ok_codes=(0, 1))
        out = (cmd.out + cmd.err).strip()
        if cmd.rc != 0:
            crlf = _crlf_offenders(out)
            if crlf:
                return _err(out, extra={"crlfPaths": crlf, "action": "crlf"})
            raise FossilError(out or "提交失败")
        new_hash = ""
        m = re.search(r"New_Version:\s*([0-9a-f]+)", out)
        if m:
            new_hash = m.group(1)
        tag_out = ""
        if tag and new_hash:
            name = _tag_name(tag)
            _, err = self.cli.try_run("tag", "add", name, new_hash,
                                      cwd=self._require_checkout(), stdin="")
            tag_out = f"标签 {name}：" + ("已添加" if not err else err)

        self.session.refresh_db() if self.session else None
        status_after = self._status_raw()
        return _ok({"hash": new_hash, "output": out, "tagNote": tag_out,
                    "status": status_after})

    @guard
    @with_payload
    def amend(self, comment: str = "", version: str = "", author: str = "", date: str = "",
              tag: str = "", cancel_tag: str = "") -> dict[str, Any]:
        """改写某次已有提交的说明 / 作者 / 时间 / 标签（fossil amend）。

        fossil 的 amend 必须带一个 check-in 号，且改的是它的"展示属性"：
        清单内容不变，所以版本号（hash）也不会变——它生成一条控制工件来覆盖标签。
        注意没有 --no-prompt 这个选项，早期版本写错过。
        """
        s = self._require_session()
        self._require_checkout()
        target = self._full_hash(version) if version else self._status_raw()["checkout"]["hash"]
        if not target:
            raise FossilError("没有可改写的提交：请先关联一个项目目录。")
        args = ["amend", target]
        if comment:
            args += ["-m", comment]
        if author:
            args += ["--author", author]
        if date:
            args += ["--date", date]
        if tag:
            args += ["--tag", _tag_name(tag)]
        if cancel_tag:
            args += ["--cancel", _tag_name(cancel_tag)]
        if len(args) == 2:
            raise FossilError("没有要改写的内容：至少给一段新的提交说明。")
        cmd = self._run(*args, stdin="")   # amend 不接受 --nosync：它本来就只动本地仓库
        out = (cmd.out + cmd.err).strip()
        if cmd.rc != 0:
            raise FossilError(out or "amend 失败")
        s.refresh_db()
        detail = s.db.checkin_detail(target)
        return _ok({"hash": detail["hash"], "comment": detail["comment"],
                    "author": detail["author"], "utc": detail["utc"], "output": out})

    @guard
    @with_payload
    def mark_crlf(self, paths: list[str]) -> dict[str, Any]:
        """把这些文件的扩展加入 crlf-glob，让 fossil 按 CRLF 管理它们。"""
        self._require_checkout()
        current = self._read_setting("crlf-glob")
        patterns = set(current.split())
        added = []
        for p in paths or []:
            ext = Path(p).suffix.lower()
            glob = f"*{ext}" if ext else Path(p).name
            if glob not in patterns:
                patterns.add(glob)
                added.append(glob)
        merged = " ".join(sorted(patterns))
        return _ok({"added": added, "crlfGlob": self._set_setting("crlf-glob", merged)})

    @guard
    @with_payload
    def undo_status(self) -> dict[str, Any]:
        cmd = self._run("undo", "-n", ok_codes=(0, 1), record=False)
        out = cmd.out.strip()
        return _ok({"available": bool(out) and "nothing to undo" not in out.lower(),
                    "preview": out})

    @guard
    @with_payload
    def undo_last(self) -> dict[str, Any]:
        cmd = self._run("undo", ok_codes=(0, 1))
        return _ok({"output": cmd.out.strip(), "status": self._status_raw()})

    # ------------------------------------------------------------------ 时间线
    @guard
    @with_payload
    def timeline(self, branch: str = "", author: str = "", search: str = "",
                 since: str = "", until: str = "", limit: int = 0, offset: int = 0
                 ) -> dict[str, Any]:
        s = self._require_session()
        page = int(limit or self.ws.settings.get("timelinePageSize", 120))
        data = s.db.timeline(branch=branch, author=author, search=search, since=since,
                             until=until, limit=page, offset=int(offset))
        try:
            heads = {b["head"] for b in s.db.branches(include_closed=True)}
        except Exception:
            heads = set()
        cur = ""
        if s.has_checkout:
            try:
                cur = self._status_raw()["checkout"]["hash"]
            except FossilError:
                cur = ""
        for e in data["entries"]:
            e["isHead"] = e["hash"] in heads
            e["isCurrent"] = bool(cur) and e["hash"] == cur
            e["isMerge"] = len(e.get("parentRids") or []) > 1
        data["current"] = cur
        try:
            data["users"] = s.db.info()["users"]
        except Exception:
            data["users"] = []
        return _ok(data)

    @guard
    @with_payload
    def checkin_detail(self, version: str) -> dict[str, Any]:
        return _ok(self._require_session().db.checkin_detail(version))

    @guard
    @with_payload
    def update_to(self, version: str, sync: bool = False) -> dict[str, Any]:
        cwd = self._require_checkout()
        cmd = self._run("update", version, nosync=not sync, timeout=600, ok_codes=(0, 1))
        out = (cmd.out + cmd.err).strip()
        if cmd.rc != 0 and "not a fossil repository" in out:
            raise FossilError(out)
        self.session.refresh_db() if self.session else None
        return _ok({"output": out, "status": self._status_raw()})

    # -------------------------------------------------------------- 分支/标签
    @guard
    @with_payload
    def branches(self, include_closed: bool = False) -> dict[str, Any]:
        s = self._require_session()
        items = s.db.branches(include_closed=bool(include_closed))
        cur = ""
        if s.has_checkout:
            try:
                cur = self._run("branch", "current", record=False).out.strip()
            except FossilError:
                cur = ""
        for b in items:
            b["current"] = b["name"] == cur
            b["color"] = b.get("color") or branch_color(b["name"])
        return _ok({"branches": items, "current": cur})

    @guard
    @with_payload
    def new_branch(self, name: str, from_version: str = "", switch: bool = True
                   ) -> dict[str, Any]:
        cwd = self._require_checkout()
        base = from_version or self._status_raw()["checkout"]["hash"]
        self._run("branch", "new", name, base)
        if switch:
            self._run("update", name, nosync=True)
        self.session.refresh_db() if self.session else None
        return _ok({"branch": name, "from": base, "status": self._status_raw()})

    @guard
    @with_payload
    def switch_branch(self, name: str, sync: bool = False) -> dict[str, Any]:
        self._require_checkout()
        cmd = self._run("update", name, nosync=not sync, ok_codes=(0, 1))
        out = (cmd.out + cmd.err).strip()
        if cmd.rc != 0:
            raise FossilError(out or f"切换到 {name} 失败")
        return _ok({"branch": name, "output": out, "status": self._status_raw()})

    @guard
    @with_payload
    def close_branch(self, name: str) -> dict[str, Any]:
        self._require_checkout()
        self._run("branch", "close", name)
        self.session.refresh_db() if self.session else None
        return _ok(self.branches(include_closed=True)["data"])

    @guard
    @with_payload
    def reopen_branch(self, name: str) -> dict[str, Any]:
        self._require_checkout()
        self._run("branch", "reopen", name)
        self.session.refresh_db() if self.session else None
        return _ok(self.branches(include_closed=True)["data"])

    @guard
    @with_payload
    def rename_branch(self, old: str, new: str) -> dict[str, Any]:
        """fossil 没有 branch rename 子命令：新建指向同一头的新分支，再隐藏旧的。"""
        self._require_checkout()
        info = self._run("branch", "info", old, record=False, ok_codes=(0, 1)).out
        head = ""
        m = re.search(r"([0-9a-f]{16,})", info)
        if m:
            head = m.group(1)
        self._run("branch", "new", new, head or old)
        self._run("branch", "hide", old)
        if self._run("branch", "current", record=False).out.strip() == old:
            self._run("update", new, nosync=True)
        self.session.refresh_db() if self.session else None
        return _ok(self.branches(include_closed=True)["data"])

    @guard
    @with_payload
    def hide_branch(self, name: str) -> dict[str, Any]:
        self._require_checkout()
        self._run("branch", "hide", name)
        self.session.refresh_db() if self.session else None
        return _ok(True)

    @guard
    @with_payload
    def unhide_branch(self, name: str) -> dict[str, Any]:
        self._require_checkout()
        self._run("branch", "unhide", name)
        self.session.refresh_db() if self.session else None
        return _ok(self.branches(include_closed=True)["data"])

    @guard
    @with_payload
    def branch_info(self, name: str) -> dict[str, Any]:
        cmd = self._run("branch", "info", name, record=False, ok_codes=(0, 1))
        return _ok(cmd.out.strip())

    @guard
    @with_payload
    def tags(self) -> dict[str, Any]:
        return _ok(self._require_session().db.tags())

    @guard
    @with_payload
    def add_tag(self, tag: str, version: str = "") -> dict[str, Any]:
        s = self._require_session()
        name = _tag_name(tag)
        target = version or (self._status_raw()["checkout"]["hash"] if s.has_checkout else "")
        if not target:
            raise FossilError("请指定要打标签的版本，或先关联一个项目目录。")
        self._cli("tag", "add", name, target, stdin="")
        s.refresh_db()
        return _ok(s.db.tags())

    @guard
    @with_payload
    def cancel_tag(self, tag: str, version: str) -> dict[str, Any]:
        s = self._require_session()
        name = _tag_name(tag)
        if not version:
            raise FossilError("请选择要取消标签的版本。")
        self._cli("tag", "cancel", name, version, stdin="")
        s.refresh_db()
        return _ok(s.db.tags())

    @guard
    @with_payload
    def tag_locations(self, tag: str) -> dict[str, Any]:
        return _ok(self._require_session().db.tag_locations(tag))

    # ------------------------------------------------------------------ 合并
    @guard
    @with_payload
    def merge_candidates(self) -> dict[str, Any]:
        s = self._require_session()
        cwd = self._require_checkout()
        merged = [l.strip() for l in self._run("branch", "list", "-m", record=False,
                                               ok_codes=(0, 1)).out.splitlines() if l.strip()]
        unmerged = [l.strip() for l in self._run("branch", "list", "-M", record=False,
                                                 ok_codes=(0, 1)).out.splitlines() if l.strip()]
        current = self._run("branch", "current", record=False).out.strip()
        out = []
        for b in s.db.branches(include_closed=True):
            if b["name"] == current or b["closed"]:
                continue
            out.append({**b, "merged": b["name"] in merged})
        return _ok({"candidates": out, "merged": merged, "unmerged": unmerged,
                    "current": current})

    @guard
    @with_payload
    def merge_preview(self, version: str) -> dict[str, Any]:
        cwd = self._require_checkout()
        cmd = self._run("merge", "--dry-run", version, ok_codes=(0, 1, 2), record=False)
        out = (cmd.out + cmd.err).strip()
        return _ok({"output": out, "conflict": "conflict" in out.lower()})

    @guard
    @with_payload
    def merge(self, version: str, integrate: bool = False, force: bool = False,
              sync: bool = False) -> dict[str, Any]:
        cwd = self._require_checkout()
        args = ["merge"] + (["--integrate"] if integrate else []) + (["--force"] if force else [])
        args.append(version)
        cmd = self._run(*args, nosync=not sync, timeout=300, ok_codes=(0, 1, 2))
        out = (cmd.out + cmd.err).strip()
        st = self._status_raw()
        conflicted = [c["path"] for c in st["changes"] if c["kind"] == "conflict"]
        return _ok({"output": out, "status": st, "conflicts": conflicted,
                    "clean": st["clean"]})

    @guard
    @with_payload
    def unmerge(self) -> dict[str, Any]:
        cmd = self._run("undo", ok_codes=(0, 1))
        return _ok({"output": cmd.out.strip(), "status": self._status_raw()})

    # ------------------------------------------------------------------ 同步
    def _remote_url(self) -> str:
        s = self._require_session()
        cmd = self._cli("remote-url", ok_codes=(0, 1), record=False)
        val = cmd.out.strip()
        return "" if val.lower() in ("", "off", "none", "no") else val

    @guard
    @with_payload
    def remote_url(self) -> dict[str, Any]:
        return _ok(self._remote_url())

    @guard
    @with_payload
    def set_remote_url(self, url: str) -> dict[str, Any]:
        s = self._require_session()
        self._cli("remote-url", (url or "").strip() or "off", stdin="")
        return _ok({"url": self._remote_url()})

    @guard
    @with_payload
    def sync(self, mode: str = "sync", force: bool = False) -> dict[str, Any]:
        s = self._require_session()
        mode = mode if mode in ("sync", "pull", "push") else "sync"
        cmd = self._cli(mode, *(["--force"] if force else []), timeout=900)
        out = (cmd.out + cmd.err).strip()
        return _ok({"output": out, "parsed": _parse_sync(out),
                    "status": self._status_raw() if s.has_checkout else None})

    @guard
    @with_payload
    def get_autosync(self) -> dict[str, Any]:
        self._require_session()
        return _ok(self._read_setting("autosync"))

    @guard
    @with_payload
    def set_autosync(self, enabled: bool) -> dict[str, Any]:
        val = "on" if enabled else "off"
        self._set_setting("autosync", val)
        return _ok(val)

    # ------------------------------------------------------------------ 文件
    @guard
    @with_payload
    def file_tree(self, version: str = "") -> dict[str, Any]:
        s = self._require_session()
        if version:
            items = [{"name": f["name"], "hash": f["hash"], "state": "ok"}
                     for f in s.db.file_list(version)]
        else:
            items = self._local_tree(s)
        return _ok({"items": _build_tree(items), "version": version})

    def _local_tree(self, s: Session) -> list[dict[str, Any]]:
        managed: dict[str, str] = {}
        cmd = self._run("ls", cwd=s.checkout, record=False, ok_codes=(0, 1))
        for line in cmd.out.splitlines():
            name = line.strip()
            if name:
                managed[name] = "ok"
        try:
            for c in self._status_raw()["changes"]:
                managed[c["path"]] = c["kind"]
        except FossilError:
            pass
        return [{"name": n, "state": managed[n]} for n in sorted(managed)]

    @guard
    @with_payload
    def file_content(self, path: str, version: str = "") -> dict[str, Any]:
        s = self._require_session()
        args = ["cat"] + (["-r", version] if version else []) + [path]
        cmd = self._cli(*args)
        binary = "\x00" in cmd.out[:4096]
        return _ok({"path": path, "version": version, "text": "" if binary else cmd.out,
                    "binary": binary, "lines": cmd.out.count("\n") + 1})

    @guard
    @with_payload
    def file_history(self, path: str) -> dict[str, Any]:
        return _ok(self._require_session().db.file_history(path))

    @guard
    @with_payload
    def annotate(self, path: str, version: str = "") -> dict[str, Any]:
        s = self._require_session()
        args = ["annotate"] + (["-r", version] if version else []) + [path]
        cmd = self._cli(*args)
        return _ok(_parse_annotate(cmd.out))

    # ------------------------------------------------------------------ 概览
    @guard
    @with_payload
    def dashboard(self) -> dict[str, Any]:
        s = self._require_session()
        data: dict[str, Any] = {"repo": s.repo, "checkout": s.checkout, "name": s.name()}
        try:
            data["info"] = s.db.info()
            data["stats"] = s.db.stats()
            data["branches"] = s.db.branches()
            data["tags"] = s.db.tags()[:12]
            data["recent"] = s.db.timeline(limit=10)["entries"]
        except Exception as exc:
            data["error"] = str(exc)
        if s.has_checkout:
            try:
                st = self._status_raw()
                data["status"] = {"counts": st["counts"], "clean": st["clean"],
                                  "branch": st["branch"], "hasConflict": st["hasConflict"],
                                  "checkout": st["checkout"], "mergePending": st["mergePending"],
                                  "extras": st.get("extras", [])[:20]}
            except FossilError as exc:
                data["statusError"] = str(exc)
        data["remoteUrl"] = self._remote_url() if s else ""
        return _ok(data)

    # ------------------------------------------------------------------ 维护
    @guard
    @with_payload
    def rebuild(self) -> dict[str, Any]:
        s = self._require_session()
        cmd = self._cli("rebuild", timeout=900)
        return _ok((cmd.out + cmd.err).strip())

    @guard
    @with_payload
    def repo_settings(self) -> dict[str, Any]:
        s = self._require_session()
        cmd = self._cli("setting", record=False)
        out: dict[str, str] = {}
        for line in cmd.out.splitlines():
            m = re.match(r"^(\S+)\s+(?:\((?:local|global)\)\s+)?(.*)$", line)
            if m:
                out[m.group(1)] = m.group(2).strip()
        return _ok(out)

    def _read_setting(self, name: str) -> str:
        cmd = self._cli("setting", "--value", name, record=False, ok_codes=(0, 1))
        return cmd.out.strip()

    def _set_setting(self, name: str, value: str) -> str:
        """写一个仓库设置并回读校验。

        fossil 会把命令行参数按当前目录做通配符展开（在项目目录里 "*.tmp" 有可能
        被换成实际文件名），因此写入后一定要回读；不一致时改在空目录下用 -R 再写一次。
        """
        self._require_session()
        self._cli("setting", name, value, stdin="")
        got = self._read_setting(name)
        if got.strip() != (value or "").strip():
            # fossil 会按当前目录对命令行参数做通配符展开，"*.tmp" 可能被替换成真实
            # 文件名。回读发现不一致时，改到一个空临时目录里用 -R 重写一次。
            tmp = Path(tempfile.mkdtemp(prefix="fgui-set-"))
            try:
                self.cli.run("setting", name, value, cwd=str(tmp), repo=self.session.repo,
                             stdin="")
                got = _setting_value(self.cli.run("setting", "--value", name, cwd=str(tmp),
                                                  repo=self.session.repo, record=False,
                                                  ok_codes=(0, 1)).out, name)
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
        return got

    @guard
    @with_payload
    def set_repo_setting(self, name: str, value: str) -> dict[str, Any]:
        if not re.match(r"^[a-z0-9-]+$", name or ""):
            raise FossilError(f"设置名不合法：{name}")
        return _ok({"name": name, "value": self._set_setting(name, value)})

    @guard
    @with_payload
    def current_user(self) -> dict[str, Any]:
        cmd = self._cli("user", "default", record=False, ok_codes=(0, 1))
        return _ok(cmd.out.strip())

    @guard
    @with_payload
    def list_users(self) -> list[dict[str, str]]:
        cmd = self._cli("user", "list", record=False, ok_codes=(0, 1))
        out = []
        for line in cmd.out.splitlines():
            if not line.strip():
                continue
            parts = line.split(None, 1)
            out.append({"name": parts[0], "info": (parts[1] if len(parts) > 1 else "").strip()})
        return _ok(out)

    @guard
    @with_payload
    def set_user(self, name: str, full_name: str = "", password: str = "") -> dict[str, Any]:
        """把 name 设为命令行提交身份；用户不存在时先创建（fossil 不允许删除用户）。"""
        s = self._require_session()
        name = (name or "").strip()
        if not name:
            raise FossilError("请填写用户名。")
        cwd = s.checkout or None
        repo = None if s.checkout else s.repo
        _, err = self.cli.try_run("user", "default", name, cwd=cwd, repo=repo, stdin="",
                                  record=False)
        if err and "no such user" in err.lower():
            feed = f"{password}\n{password}\n" if password else ""
            self.cli.run("user", "new", name, full_name or name, cwd=cwd, repo=repo, stdin=feed)
            self.cli.run("user", "default", name, cwd=cwd, repo=repo, stdin="")
        elif err:
            raise FossilError(err)
        self.ws.set_settings({"username": name})
        return _ok({"user": name, "created": bool(err)})


    @guard
    @with_payload
    def verify_exe(self, path: str) -> dict[str, Any]:
        if path and not Path(path).is_file():
            return _err(f"文件不存在：{path}")
        try:
            cli = FossilCli(path or None)
        except FossilError as exc:
            return _err(str(exc))
        return _ok({"exe": cli.exe, "version": cli.version})

    @guard
    @with_payload
    def repo_size(self) -> dict[str, Any]:
        s = self._require_session()
        p = Path(s.repo)
        return _ok({"bytes": p.stat().st_size if p.is_file() else 0, "path": s.repo})


# --------------------------------------------------------------------- 解析辅助
def _tag_name(tag: str) -> str:
    """fossil 命令行接受的是裸标签名；Wiki 里的方括号要剥掉，否则会存成 [名字]。"""
    name = (tag or "").strip().strip("[]").strip()
    if not name:
        raise FossilError("请填写标签名。")
    return name


def _crlf_offenders(text: str) -> list[str]:
    """从 fossil 的提交中止信息里提取按 CRLF 存储却被 LF 管理的文件。"""
    m = re.search(r"CR/LF line endings in\s+(.*)", text or "")
    if not m:
        return []
    return sorted({p.strip().lstrip("./") for p in m.group(1).split() if p.strip()})


def _setting_value(text: str, name: str) -> str:
    for line in (text or "").splitlines():
        if line.strip().startswith(name):
            rest = line.strip()[len(name):].strip()
            rest = re.sub(r"^\((local|global)\)\s*", "", rest)
            return rest.strip()
    return ""


def _parse_sync(text: str) -> dict[str, Any]:
    out = {"sent": 0, "received": 0, "roundTrips": 0, "remote": ""}
    m = re.search(r"Artifacts sent:\s*(\d+)\s+received:\s*(\d+)", text or "")
    if m:
        out["sent"], out["received"] = int(m.group(1)), int(m.group(2))
    rt = re.search(r"Round-trips:\s*(\d+)", text or "")
    if rt:
        out["roundTrips"] = int(rt.group(1))
    rm = re.search(r"remote:\s*(.*)$", text or "")
    if rm:
        out["remote"] = rm.group(1).strip()
    return out


def _parse_annotate(text: str) -> list[dict[str, Any]]:
    """`fossil annotate` 行形如：`967bf63382 2026-10-17     1: a`。"""
    rows: list[dict[str, Any]] = []
    for line in (text or "").splitlines():
        m = re.match(r"^([0-9a-f]{8,})\s+(\d{4}-\d{2}-\d{2})\s+(\d+):\s?(.*)$", line)
        if m:
            rows.append({"hash": m.group(1), "date": m.group(2), "line": int(m.group(3)),
                         "text": m.group(4)})
        else:
            rows.append({"hash": "", "date": "", "line": len(rows) + 1, "text": line})
    return rows


def _build_tree(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """扁平的仓库相对路径列表 -> 目录树节点（每个节点带完整 path 与聚合状态）。"""
    root: dict[str, Any] = {"dirs": {}, "files": {}, "path": ""}

    def ensure_dir(node: dict[str, Any], parts: list[str]) -> dict[str, Any]:
        for p in parts:
            node = node["dirs"].setdefault(
                p, {"dirs": {}, "files": {}, "path": (node["path"] + "/" + p).strip("/")})
        return node

    for it in items:
        full = it.get("path") or it["name"]
        parts = [p for p in full.split("/") if p]
        if len(parts) == 1:
            node = root
        else:
            node = ensure_dir(root, parts[:-1])
        node["files"][parts[-1]] = {**it, "name": parts[-1], "path": full}
    return _tree_nodes(root)


def _tree_nodes(node: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for name, child in sorted(node["dirs"].items(), key=lambda kv: kv[0].lower()):
        kids = _tree_nodes(child)
        states = {k["state"] for k in kids}
        states |= {f.get("state", "ok") for f in child["files"].values()}
        dirty = next((s for s in ("conflict", "edited", "added", "deleted", "renamed",
                                  "missing", "merged", "meta", "extra", "ignored", "error")
                      if s in states), "ok")
        out.append({"name": name, "path": child["path"], "type": "dir",
                    "state": dirty, "children": kids})
    for name, f in sorted(node["files"].items(), key=lambda kv: kv[0].lower()):
        out.append({"name": name, "path": f["path"], "type": "file",
                    "state": f.get("state", "ok"), "hash": f.get("hash", ""),
                    "children": []})
    return out
