"""把 fossil 的 unified diff 文本解析成结构化数据。

前端需要按行着色、并排对比、折叠上下文，因此统一在 Python 侧解析一次；
JSON 形式的 `fossil diff --json` 用的是 EDFF 编码，可读性差且不易扩展，
这里改用 --unified 输出自行解析，稳定且信息足够。
"""

from __future__ import annotations

import re
from typing import Any

HUNK_RE = re.compile(r"^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
INDEX_RE = re.compile(r"^Index: (.+)$")
FROM_RE = re.compile(r"^--- (\S+)(?:\s+(.*))?$")
TO_RE = re.compile(r"^\+\+\+ (\S+)(?:\s+(.*))?$")


def parse(text: str) -> list[dict[str, Any]]:
    """返回 [{path, oldLabel, newLabel, binary, hunks:[...]}]。"""
    files: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    hunk: dict[str, Any] | None = None
    for line in (text or "").replace("\r\n", "\n").split("\n"):
        m = INDEX_RE.match(line)
        if m:
            cur = {"path": m.group(1).strip(), "oldLabel": "", "newLabel": "",
                   "binary": False, "hunks": []}
            files.append(cur)
            hunk = None
            continue
        if line.startswith("=================================================================="):
            continue
        m = FROM_RE.match(line)
        if m and cur is not None:
            cur["oldLabel"] = (m.group(2) or "").strip()
            hunk = None
            continue
        m = TO_RE.match(line)
        if m and cur is not None:
            cur["newLabel"] = (m.group(2) or "").strip()
            continue
        if "Binary files" in line or line.startswith("file difference"):
            if cur is not None:
                cur["binary"] = True
            continue
        m = HUNK_RE.match(line)
        if m:
            if cur is None:
                cur = {"path": "(未知文件)", "oldLabel": "", "newLabel": "",
                       "binary": False, "hunks": []}
                files.append(cur)
            hunk = {
                "oldStart": int(m.group(1)), "oldCount": int(m.group(2) or 1),
                "newStart": int(m.group(3)), "newCount": int(m.group(4) or 1),
                "header": line, "lines": [],
            }
            cur["hunks"].append(hunk)
            continue
        if hunk is None:
            continue
        if line.startswith("+"):
            hunk["lines"].append({"t": "add", "text": line[1:]})
        elif line.startswith("-"):
            hunk["lines"].append({"t": "del", "text": line[1:]})
        elif line.startswith("\\"):
            hunk["lines"].append({"t": "meta", "text": line[1:].strip()})
        else:
            hunk["lines"].append({"t": "ctx", "text": line[1:] if line.startswith(" ") else line})
    for f in files:
        adds = dels = 0
        for h in f["hunks"]:
            for l in h["lines"]:
                if l["t"] == "add":
                    adds += 1
                elif l["t"] == "del":
                    dels += 1
        f["adds"] = adds
        f["dels"] = dels
    return files


def side_by_side(hunks: list[dict[str, Any]], context: int = 3) -> list[dict[str, Any]]:
    """把 hunks 组织成并排视图的行序列，未变区域用分隔行压缩。"""
    rows: list[dict[str, Any]] = []
    for h in hunks:
        left: list[dict[str, Any]] = []
        right: list[dict[str, Any]] = []
        ln, rn = h["oldStart"], h["newStart"]
        pending_del: list[tuple[int, str]] = []
        for l in h["lines"]:
            t, text = l["t"], l["text"]
            if t == "ctx":
                if pending_del:
                    for ol, od in pending_del:
                        left.append({"n": ol, "t": "del", "text": od})
                        right.append({"n": None, "t": "gap", "text": ""})
                    pending_del = []
                left.append({"n": ln, "t": "ctx", "text": text})
                right.append({"n": rn, "t": "ctx", "text": text})
                ln += 1
                rn += 1
            elif t == "del":
                pending_del.append((ln, text))
                ln += 1
            elif t == "add":
                for ol, od in pending_del:
                    left.append({"n": ol, "t": "del", "text": od})
                    right.append({"n": None, "t": "gap", "text": ""})
                pending_del = []
                left.append({"n": None, "t": "gap", "text": ""})
                right.append({"n": rn, "t": "add", "text": text})
                rn += 1
            else:
                left.append({"n": None, "t": "meta", "text": text})
                right.append({"n": None, "t": "meta", "text": text})
        for ol, od in pending_del:
            left.append({"n": ol, "t": "del", "text": od})
            right.append({"n": None, "t": "gap", "text": ""})
        rows.append({
            "header": h["header"],
            "oldStart": h["oldStart"], "oldCount": h["oldCount"],
            "newStart": h["newStart"], "newCount": h["newCount"],
            "left": left, "right": right,
            "adds": sum(1 for l in h["lines"] if l["t"] == "add"),
            "dels": sum(1 for l in h["lines"] if l["t"] == "del"),
        })
    return rows


def plain_unified(files: list[dict[str, Any]]) -> str:
    """把解析结果重新拼成文本，供“原始视图”和复制到剪贴板使用。"""
    out: list[str] = []
    for f in files:
        out.append(f"Index: {f['path']}")
        out.append("=" * 66)
        for h in f["hunks"]:
            out.append(h["header"])
            for l in h["lines"]:
                out.append({"add": "+", "del": "-", "ctx": " ", "meta": "\\"}[l["t"]] + l["text"])
        out.append("")
    return "\n".join(out)
