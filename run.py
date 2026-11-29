"""Fossil GUI 启动脚本。

用法：
    .venv\\Scripts\\python.exe run.py            正常启动
    set FGUI_DEBUG=1 && .venv\\Scripts\\python.exe run.py    带开发者工具启动
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fgui.main import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
