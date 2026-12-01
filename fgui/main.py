"""程序入口：起一个本地静态服务，把 web/ 目录喂给 pywebview 窗口。

为什么用 127.0.0.1 而不是 file://：本工具目录路径里可能有空格、# 和中文，
不同 WebView 对 file URL 的处理并不一致；自己起一个只监听本机回环的静态
服务，路径问题彻底消失，也不会把内容暴露到局域网。
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import socket
import socketserver
import sys
import threading
import webbrowser
from pathlib import Path

import webview

from . import APP_NAME, APP_ROOT
from .api import FossilApi
from .workspace import Workspace

WEB_DIR = APP_ROOT / "web"
DEFAULT_SIZE = (1320, 840)
MIN_SIZE = (980, 620)


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    """只服务 web/ 目录，不写访问日志，禁止目录列表与外部访问。"""

    def log_message(self, fmt: str, *args: object) -> None:  # noqa: A003
        if os.environ.get("FGUI_DEBUG"):
            super().log_message(fmt, *args)

    def end_headers(self) -> None:  # noqa: D102
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def serve_web_dir() -> tuple[str, socketserver.TCPServer]:
    port = free_port()
    handler = functools.partial(_QuietHandler, directory=str(WEB_DIR))
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", port), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{port}/index.html", httpd


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def build_window(api: FossilApi) -> webview.Window:
    url, _httpd = serve_web_dir()
    # 注意：js_api 对象上不要挂窗口或任何 .NET 对象（见 FossilApi.attach_window，
    # 那里存的是下划线开头的私有属性）。pywebview 启动时会递归扫描 js_api 的
    # 公开属性来生成前端桩，一旦扫进 WinForms 对象图，控制台就会被
    # "can only be accessed from the UI thread" 的堆栈刷屏。
    window = webview.create_window(
        APP_NAME,
        url=url,
        js_api=api,
        width=DEFAULT_SIZE[0],
        height=DEFAULT_SIZE[1],
        min_size=MIN_SIZE,
        background_color="#F4F6F9",
        text_select=True,
        zoomable=False,
    )
    api.attach_window(window)
    return window


def main() -> int:
    debug = bool(os.environ.get("FGUI_DEBUG"))
    if os.environ.get("FGUI_CDP_PORT"):
        webview.settings["REMOTE_DEBUGGING_PORT"] = int(os.environ["FGUI_CDP_PORT"])
    api = FossilApi(Workspace())
    if not WEB_DIR.is_dir():
        sys.stderr.write(f"找不到界面目录：{WEB_DIR}\n")
        return 2
    window = build_window(api)
    if debug:
        sys.stderr.write(f"[fgui] fossil: {api.cli.exe} ({api.cli.version})\n")
        sys.stderr.write(f"[fgui] url: {window.url}\n")
    webview.start(debug=debug, gui=os.environ.get("FGUI_GUI") or None)
    return 0


def write_devinfo(path: Path) -> None:
    """把一次 API 调用结果导出为 JSON，供离线核对前端假设。"""
    api = FossilApi(Workspace())
    payload = {"app": APP_NAME, "fossil": api.cli.version, "info": api.app_info()}
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    raise SystemExit(main())
