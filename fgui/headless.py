"""开发/回归用的无头服务：静态页面 + JSON-RPC 通道。

正常启动走 fgui.main（pywebview 原生窗口）。这里提供等价的 HTTP 版本，
让同一套界面可以在无头浏览器里做渲染回归与截图核对：
    .venv\\Scripts\\python.exe -m fgui.headless --repo <项目目录或.fossil>
输出前两行是可直接访问的 URL，测试脚本据此打开页面。
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from .api import FossilApi
from .main import WEB_DIR, free_port
from .workspace import Workspace

RPC_PATH = "/__rpc__"


class Handler(SimpleHTTPRequestHandler):
    api: FossilApi = None  # 由 make_server 注入

    def log_message(self, fmt: str, *args: object) -> None:
        if "--verbose" in sys.argv:
            super().log_message(fmt, *args)

    def _send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802
        if self.path.split("?")[0] != RPC_PATH:
            self._send(404, b'{"ok":false,"error":"not found"}', "application/json")
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, json.JSONDecodeError) as exc:
            self._send(400, json.dumps({"ok": False, "error": str(exc)}).encode(), "application/json")
            return
        method = str(payload.get("method") or "")
        args = payload.get("args") or []
        target = getattr(self.api, method, None)
        if target is None or method.startswith("_") or not callable(target):
            body = json.dumps({"ok": False, "error": f"没有这个接口：{method}"}).encode()
            self._send(404, body, "application/json")
            return
        try:
            result = target(*args)
        except Exception as exc:  # 让页面按接口错误处理，而不是整个服务挂掉
            result = {"ok": False, "error": f"{type(exc).__name__}: {exc}", "hint": ""}
        body = json.dumps(result, ensure_ascii=False, default=str).encode("utf-8")
        self._send(200, body, "application/json")


def make_server(api: FossilApi, directory: str) -> ThreadingHTTPServer:
    handler = partial(type("Bound", (Handler,), {"api": api}), directory=directory)
    port = free_port()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    httpd.daemon_threads = True
    return httpd


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", help="启动时直接打开的仓库文件或项目目录")
    ap.add_argument("--port", type=int, help=argparse.SUPPRESS)
    ap.add_argument("--state", help="使用独立的界面状态文件（回归时避免污染）")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()

    ws = Workspace()
    if args.state:
        from . import workspace as wsmod
        wsmod.STATE_FILE = __import__("pathlib").Path(args.state)
        ws = Workspace()
    api = FossilApi(ws)
    if args.repo:
        res = api.open_path(args.repo)
        if not res.get("ok"):
            sys.stderr.write(f"打开仓库失败：{res.get('error')}\n")
            return 2
        print(f"[headless] repo={api.session.repo} checkout={api.session.checkout}", file=sys.stderr)

    httpd = make_server(api, str(WEB_DIR))
    url = f"http://127.0.0.1:{httpd.server_address[1]}/index.html?devbridge=1"
    print(url)
    sys.stdout.flush()
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
