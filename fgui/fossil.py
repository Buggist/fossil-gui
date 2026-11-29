"""fossil.exe 的子进程封装。

设计要点:
  * 所有面向机器的输出统一走本模块，便于记录命令日志并在 UI 中透明展示。
  * fossil 通过管道输出的是 UTF-8 字节，但个别命令在中文 Windows 上会退回
    本地代码页，因此解码时先按 UTF-8 尝试，出现替换字符再退回本地编码。
  * 任何命令都带超时，避免 sync/update 卡在认证提示上把界面冻死。
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

APP_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXE = APP_ROOT / "tools" / ("fossil.exe" if os.name == "nt" else "fossil")

# 需要较长时间的网络类命令
LONG_TIMEOUTS = {"sync": 600, "pull": 600, "push": 600, "clone": 1800, "fetch": 600}


class FossilError(RuntimeError):
    """fossil 返回非零退出码（或无法启动）时抛出，消息为原始 stderr/stdout。"""

    def __init__(self, message: str, cmd: str = "", rc: int = -1, out: str = "", err: str = ""):
        super().__init__(message)
        self.cmd = cmd
        self.rc = rc
        self.out = out
        self.err = err


@dataclass
class Command:
    """一次 fossil 调用的完整记录，UI 的命令窗口据此渲染。"""

    cmd: str
    rc: int
    out: str
    err: str
    secs: float
    cwd: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "cmd": self.cmd,
            "rc": self.rc,
            "out": self.out,
            "err": self.err,
            "secs": round(self.secs, 2),
            "cwd": self.cwd,
            "ok": self.rc == 0,
        }


@dataclass
class CommandLog:
    """环形缓冲的命令历史，供 UI 的“命令输出”面板查看。"""

    limit: int = 200
    items: list[Command] = field(default_factory=list)

    def add(self, entry: Command) -> None:
        self.items.append(entry)
        if len(self.items) > self.limit:
            self.items = self.items[-self.limit:]

    def recent(self, n: int = 50) -> list[dict[str, Any]]:
        return [c.to_dict() for c in self.items[-n:]][::-1]

    def clear(self) -> None:
        self.items.clear()


def _decode(raw: bytes) -> str:
    if not raw:
        return ""
    text = raw.decode("utf-8", errors="replace")
    if "\ufffd" in text:
        for enc in (os.environ.get("FGUI_LOCALE_ENCODING"), "gbk", "cp936",
                    "cp1252", "mbcs" if os.name == "nt" else None):
            if not enc:
                continue
            try:
                alt = raw.decode(enc, errors="strict")
            except Exception:
                continue
            return alt
    return text.replace("\r\n", "\n").replace("\r", "\n")


def find_fossil(explicit: str | None = None) -> str:
    """定位可用的 fossil 可执行文件：内置 tools/ 优先，其次 PATH 与显式配置。"""
    candidates: list[Path | str] = []
    if explicit:
        candidates.append(Path(explicit).expanduser())
    candidates.append(DEFAULT_EXE)
    for name in ("fossil.exe", "fossil"):
        candidates.append(Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / name)
    for cand in candidates:
        p = Path(cand)
        if p.is_file():
            return str(p)
        if not p.is_absolute():
            from shutil import which
            hit = which(str(cand))
            if hit:
                return hit
    raise FossilError("未找到 fossil 可执行文件，请在设置中指定其路径。")


class FossilCli:
    """把命令行包装成可组合的调用对象，同时负责把日志回填给 UI。"""

    def __init__(self, exe: str | None = None, log: CommandLog | None = None):
        self.exe = find_fossil(exe)
        self.log = log or CommandLog()
        self._lock = threading.Lock()
        self.version: str = ""
        try:
            self.version = self.run("version", record=False).out.strip()
        except FossilError:
            self.version = "unknown"

    # ------------------------------------------------------------------ 核心
    def run(
        self,
        *args: str,
        cwd: str | Path | None = None,
        repo: str | Path | None = None,
        stdin: str | None = None,
        timeout: int | None = None,
        record: bool = True,
        nosync: bool = False,
        ok_codes: Iterable[int] = (0,),
    ) -> Command:
        """执行一条 fossil 命令。

        repo 对应 `-R`，用于在没有项目目录的情况下直接对仓库文件操作；
        nosync 会在命令名后追加 `--nosync`（仅对支持的命令使用，由调用方保证）。
        """
        argv: list[str] = [str(a) for a in args]
        if repo:
            argv[1:1] = ["-R", str(repo)]
        if nosync and argv:
            argv[1:1] = ["--nosync"]
        cmd_list = [self.exe, *argv]
        label = "fossil " + " ".join(_quote(a) for a in argv)
        workdir = str(cwd) if cwd else None
        if timeout is None:
            timeout = LONG_TIMEOUTS.get(argv[0] if argv else "", 90)


        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        # 阻止 fossil 在合并/提交时拉起外部编辑器或分页器
        env.pop("EDITOR", None)
        env["GIT_PAGER"] = "cat"
        if stdin is not None:
            # 明确告诉 fossil 没有交互输入，避免它在等待时挂住
            env["FOSSIL_NO_PROMPT"] = "1"


        started = time.time()
        with self._lock:  # fossil 的 _FOSSIL_ 库不允许多进程并发写同一个项目目录
            try:
                proc = subprocess.run(
                    cmd_list,
                    cwd=workdir,
                    input=stdin.encode("utf-8") if stdin is not None else None,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=timeout,
                    env=env,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except subprocess.TimeoutExpired:
                entry = Command(label, -1, "", f"命令超时（{timeout}s）", time.time() - started,
                                workdir or "")
                self.log.add(entry)
                raise FossilError(f"fossil 命令超时（{timeout}s）：{label}", label, -1)
            except OSError as exc:
                entry = Command(label, -1, "", str(exc), time.time() - started, workdir or "")
                self.log.add(entry)
                raise FossilError(f"无法运行 fossil：{exc}", label, -1)

        out = _decode(proc.stdout)
        err = _decode(proc.stderr)
        entry = Command(label, proc.returncode, out, err, time.time() - started, workdir or "")
        if record:
            self.log.add(entry)
        if proc.returncode not in set(ok_codes):
            raise FossilError(_error_text(err, out) or f"fossil 返回错误码 {proc.returncode}",
                              label, proc.returncode, out, err)
        return entry

    def try_run(self, *args: str, **kw: Any) -> tuple[Command | None, str | None]:
        """执行命令但不抛异常，返回 (Command, 错误消息)。"""
        try:
            return self.run(*args, **kw), None
        except FossilError as exc:
            return None, str(exc)


def _quote(text: str) -> str:
    if text == "":
        return '""'
    return f'"{text}"' if any(c in text for c in ' "&<>|^\n') else text


def _error_text(err: str, out: str) -> str:
    """fossil 常把错误信息写到 stdout 而非 stderr，这里挑出有意义的行。"""
    lines = [l for l in (err or out).splitlines() if l.strip()]
    tail = [l for l in lines if "error" in l.lower() or "abort" in l.lower()
            or "unrecognized" in l.lower() or "unknown" in l.lower()]
    return "\n".join(tail or lines[-3:])


def is_checkout(path: str | Path) -> bool:
    """目录是否已被 fossil 关联（存在 _FOSSIL_ 标记文件）。"""
    p = Path(path)
    return p.is_dir() and (p / "_FOSSIL_").exists()


def main() -> None:  # 便于 `python -m fgui.fossil` 做连通性自检
    cli = FossilCli()
    print(sys.executable)
    print("exe:", cli.exe)
    print("version:", cli.version)


if __name__ == "__main__":
    main()
