"""启动真实的 pywebview 窗口，并打开 WebView2 的远程调试端口，供 CDP 连接验证。

WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 是 WebView2 运行时自己识别的环境变量，
pywebview 无需任何配合即可生效；只监听 127.0.0.1。
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--remote-debugging-port=9333"
os.environ.pop("FGUI_DEBUG", None)          # 不弹 devtools，用 CDP 观察
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

from fgui.main import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
