"""校验 Fossil 主仓库与 git 发布镜像是否等价：文件清单 + 每个文件的字节摘要。

用法：
    .venv/Scripts/python.exe .sandbox/verify_mirror.py            # git HEAD  vs  fossil trunk
    .venv/Scripts/python.exe .sandbox/verify_mirror.py --staged   # git 暂存区 vs  fossil 当前检出

本项目以 Fossil 为权威历史，git 只是发布镜像；每次往 git 提交前后各跑一遍，
可以确认没有把 .venv、截图、演示仓库产物带出去，也不会出现两侧内容漂移。
"""
from __future__ import annotations

import hashlib
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FEXE = str(ROOT / "tools" / "fossil.exe")
STAGED = "--staged" in sys.argv
REF_FOSSIL = "" if STAGED else "trunk"   # 暂存模式比的是当前检出的工作副本


def run(cmd: list[str]) -> str:
    r = subprocess.run(cmd, cwd=str(ROOT), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise SystemExit(f"命令失败：{' '.join(cmd)}\n{r.stdout}\n{r.stderr}")
    return r.stdout


def fossil_files() -> dict[str, str]:
    # 注意：fossil ls 取指定版本要写 -r VERSION，`fossil ls trunk` 会返回空
    listing = run([FEXE, "ls"] + (["-r", REF_FOSSIL] if REF_FOSSIL else []))
    out = {}
    for line in listing.splitlines():
        name = line.strip().replace("\\", "/")
        if not name:
            continue
        # fossil cat 默认取当前检出版本；比对 trunk 时用 -r 指定
        cmd = [FEXE, "cat"] + (["-r", REF_FOSSIL] if REF_FOSSIL else []) + [name]
        blob = subprocess.run(cmd, cwd=str(ROOT), capture_output=True)
        if blob.returncode != 0:
            continue
        out[name] = hashlib.sha256(blob.stdout).hexdigest()
    return out


def git_files() -> dict[str, str]:
    if STAGED:
        listing = run(["git", "diff", "--cached", "--name-only", "-z"])
        spec = ":"
    else:
        listing = run(["git", "ls-tree", "-r", "--name-only", "-z", "HEAD"])
        spec = "HEAD:"
    out = {}
    for name in (x for x in listing.split("\0") if x):
        blob = subprocess.run(["git", "show", spec + name], cwd=str(ROOT), capture_output=True)
        if blob.returncode != 0:
            continue
        out[name] = hashlib.sha256(blob.stdout).hexdigest()
    return out


def main() -> int:
    f, g = fossil_files(), git_files()
    print(f"fossil {len(f)} 个文件 / git {len(g)} 个文件")
    only_f = sorted(set(f) - set(g))
    only_g = sorted(set(g) - set(f))
    diff = sorted(n for n in set(f) & set(g) if f[n] != g[n])
    for label, items in (("只在 fossil", only_f), ("只在 git", only_g), ("内容不一致", diff)):
        if items:
            print(f"  {label}（{len(items)}）：")
            for n in items[:40]:
                print("    ", n)
        else:
            print(f"  {label}：无")
    same = not (only_f or only_g or diff)
    print("\n结论：两侧完全一致" if same else "\n结论：存在差异，需要先同步")
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
