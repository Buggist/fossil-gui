"""最近仓库与偏好的持久化。

状态存在本工具目录的 .fossilgui/state.json 里；冻结版改存当前用户的
%APPDATA%\\FossilGUI，避免写入只读的临时解包目录。
写入使用“临时文件 + 替换”的方式，避免程序被强杀时留下半个文件。
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from . import APP_ROOT

if getattr(sys, "frozen", False):
    STATE_DIR = Path(os.environ.get("APPDATA", str(Path.home()))) / "FossilGUI"
else:
    STATE_DIR = APP_ROOT / ".fossilgui"
STATE_FILE = STATE_DIR / "state.json"
MAX_RECENT = 12

DEFAULT_SETTINGS: dict[str, Any] = {
    "theme": "light",
    "fossilPath": "",
    "username": "",
    "diffContext": 3,
    "showExtras": True,
    "autoRefresh": True,
    "timelinePageSize": 120,
    "lastView": "welcome",
}


class Workspace:
    """跨会话的界面状态：最近仓库列表 + 用户偏好。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.data: dict[str, Any] = {"version": 1, "recent": [],
                                     "settings": dict(DEFAULT_SETTINGS)}
        self.load()

    # ------------------------------------------------------------------ 读写
    def load(self) -> None:
        try:
            raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if isinstance(raw, dict):
            self.data["recent"] = [r for r in raw.get("recent", []) if isinstance(r, dict)]
            merged = dict(DEFAULT_SETTINGS)
            merged.update(raw.get("settings") or {})
            self.data["settings"] = merged

    def save(self) -> None:
        with self._lock:
            try:
                STATE_DIR.mkdir(parents=True, exist_ok=True)
                tmp = STATE_FILE.with_suffix(".json.tmp")
                tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=2),
                               encoding="utf-8")
                tmp.replace(STATE_FILE)
            except OSError:
                pass

    # ---------------------------------------------------------------- 设置项
    @property
    def settings(self) -> dict[str, Any]:
        return self.data["settings"]

    def set_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        for k, v in (updates or {}).items():
            if k in DEFAULT_SETTINGS:
                self.data["settings"][k] = v
        self.save()
        return dict(self.data["settings"])

    # ---------------------------------------------------------------- 最近仓库
    def touch_recent(self, repo: str, checkout: str | None, name: str = "") -> None:
        repo = str(Path(repo))
        recent = self.data["recent"]
        recent[:] = [r for r in recent if str(r.get("repo")) != repo]
        recent.insert(0, {
            "repo": repo,
            "checkout": str(checkout) if checkout else "",
            "name": name or Path(repo).stem,
            "lastOpened": time.strftime("%Y-%m-%dT%H:%M:%S"),
        })
        del recent[MAX_RECENT:]
        self.save()

    def drop_recent(self, repo: str) -> None:
        repo = str(Path(repo))
        recent = self.data["recent"]
        recent[:] = [r for r in recent if str(r.get("repo")) != repo]
        self.save()

    def recent(self) -> list[dict[str, Any]]:
        out = []
        for r in self.data["recent"]:
            item = dict(r)
            p = Path(r.get("repo") or "")
            item["exists"] = p.is_file()
            ck = r.get("checkout") or ""
            item["checkoutExists"] = bool(ck) and Path(ck).is_dir()
            item["size"] = p.stat().st_size if p.is_file() else 0
            out.append(item)
        return out
