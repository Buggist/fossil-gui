from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"


def main() -> int:
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--clean",
            str(ROOT / "packaging" / "fossil_gui.spec"),
        ],
        cwd=ROOT,
        check=True,
    )
    exe = DIST / "FossilGUI.exe"
    digest = hashlib.sha256(exe.read_bytes()).hexdigest()
    digest_file = DIST / "FossilGUI.exe.sha256"
    digest_file.write_text(f"{digest}  {exe.name}\n", encoding="ascii")
    print(f"Built: {exe}")
    print(f"SHA256: {digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
