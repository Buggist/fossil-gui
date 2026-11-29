"""启动真实的 pywebview 窗口，并打开 WebView2 的远程调试端口，供 CDP 连接验证。

关键点（实测）：pywebview 每次都会给 CoreWebView2EnvironmentOptions 赋值
AdditionalBrowserArguments（--disable-features=ElasticOverscroll 等），
一旦 API 侧给了这个字符串，WebView2 就不再采纳
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 环境变量——浏览器主进程的命令行里
根本看不到我们塞的端口。正确的开关是 pywebview 自己的设置项：

    webview.settings['REMOTE_DEBUGGING_PORT'] = 9333

它会把参数追加到 API 那串参数里（见 webview/platforms/edgechromium.py）。
环境变量这里仍保留，作为"哪天 pywebview 不再自己赋值"时的兜底。
端口只绑 127.0.0.1。
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

PORT = os.environ.get("FGUI_CDP_PORT") or "9333"
os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={PORT}"
os.environ.pop("FGUI_DEBUG", None)          # 不弹 devtools，用 CDP 观察
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

import webview  # noqa: E402

webview.settings["REMOTE_DEBUGGING_PORT"] = int(PORT)

from fgui.main import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
