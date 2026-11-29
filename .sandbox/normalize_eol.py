"""把仓库里的文本文件统一成 LF 换行，二进制与 启动.bat 一律不碰。

为什么需要：fossil 2.28 在提交时会拒绝 CR/LF 换行的文本文件（除非配 crlf-glob），
而 Windows 上的编辑器很容易把 .py 存成 CRLF；GitHub 一侧的 .gitattributes 也按
"text=auto + 二进制例外"处理，统一成 LF 之后 Fossil 主仓库与 git 镜像的字节才一致。

用法：
    .venv/Scripts/python.exe .sandbox/normalize_eol.py          # 只报告
    .venv/Scripts/python.exe .sandbox/normalize_eol.py --fix     # 就地改写
"""
from __future__ import annotations

import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FEXE = str(ROOT / "tools" / "fossil.exe")

# 绝不改写的文件：内置二进制、必须保持 GBK+CRLF 的启动脚本
SKIP_SUFFIX = {".exe", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".pdf", ".zip", ".fossil"}
SKIP_NAMES = {"启动.bat"}


def tracked_files() -> list[pathlib.Path]:
    out = subprocess.run([FEXE, "ls"], cwd=str(ROOT), capture_output=True,
                         text=True, encoding="utf-8", errors="replace").stdout
    return [ROOT / line.strip() for line in out.splitlines() if line.strip()]


def needs_fix(p: pathlib.Path) -> tuple[bool, bool]:
    """返回 (是否含 CRLF, 是否带 BOM)。"""
    raw = p.read_bytes()
    return (b"\r\n" in raw, raw[:3] == b"\xef\xbb\xbf")


def main() -> int:
    fix = "--fix" in sys.argv
    changed, skipped = [], []
    for p in tracked_files():
        if not p.is_file():
            continue
        if p.suffix.lower() in SKIP_SUFFIX or p.name in SKIP_NAMES:
            skipped.append(p)
            continue
        crlf, bom = needs_fix(p)
        if not crlf:
            continue
        changed.append(p)
        if fix:
            raw = p.read_bytes()
            p.write_bytes(raw.replace(b"\r\n", b"\n"))
    print(("已改写 " if fix else "待改写 ") + f"{len(changed)} 个文件为 LF")
    for p in changed:
        print("  ", p.relative_to(ROOT))
    print(f"按二进制/特殊约定跳过 {len(skipped)} 个：" + ", ".join(str(s.name) for s in skipped))
    return 0


if __name__ == "__main__":
    sys.exit(main())
