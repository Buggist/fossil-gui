"""解析 `fossil status` / `fossil changes` 的文本报状。

fossil 的这个构建不提供 --json，但其变更报告的每行形式很稳定：
`<大写状态词>  <路径>`，报告前若干行是 `键:  值` 形式的项目目录头信息。
无法识别的行不会被丢弃，而是收进 notes 里在 UI 的“命令输出”中原样展示，
以免用户看不到 fossil 想表达的警告。
"""

from __future__ import annotations

import re
from typing import Any

HEADER_RE = re.compile(r"^(repository|local-root|config-db|checkout|parent|tags|comment"
                       r"|merged-from|unmerged-from|project-name|project-code|user"
                       r"|last-sync|SYNCHRONIZED)\s*: +(.*)$")
CHANGE_RE = re.compile(r"^([A-Z][A-Z_]{2,}) +(.+)$")

#: 状态词 -> (前端分类, 中文标签)
KINDS: dict[str, tuple[str, str]] = {
    "EDITED": ("edited", "已修改"),
    "UPDATED": ("edited", "已更新"),
    "UPDATED_BY_MERGE": ("merged", "合并更新"),
    "UPDATED_BY_INTEGRATE": ("merged", "集成更新"),
    "ADDED": ("added", "新增"),
    "DELETED": ("deleted", "已删除"),
    "MISSING": ("missing", "文件丢失"),
    "RENAMED": ("renamed", "重命名"),
    "COPIED": ("edited", "已复制"),
    "CONFLICT": ("conflict", "冲突"),
    "CONFLICTED": ("conflict", "冲突"),
    "GENERATED": ("generated", "生成文件"),
    "EXTRA": ("extra", "未纳入管理"),
    "NOT_CURRENT_DIR": ("ignored", "已忽略"),
    "IGNORED": ("ignored", "已忽略"),
    "XSYNC_ERROR": ("error", "同步错误"),
    "META": ("meta", "属性变更"),
    "METADATA": ("meta", "属性变更"),
    "UNCHANGED": ("same", "未变化"),
}

#: 哪些分类默认参与提交（对应 fossil 的提交集）
COMMITABLE = {"edited", "added", "deleted", "renamed", "merged", "conflict", "meta", "missing"}
TRANSIENT = {"extra", "ignored", "generated", "same", "error"}


def parse_status(text: str) -> dict[str, Any]:
    header: dict[str, Any] = {}
    changes: list[dict[str, Any]] = []
    notes: list[str] = []
    merge_contributors: list[dict[str, str]] = []

    for raw in (text or "").replace("\r\n", "\n").split("\n"):
        line = raw.rstrip()
        if not line.strip():
            continue
        m = HEADER_RE.match(line)
        if m:
            key, value = m.group(1), m.group(2).strip()
            if key in ("checkout", "parent"):
                hm = re.match(r"^([0-9a-f]{16,})\s+(.*)$", value)
                header[key] = {"hash": hm.group(1), "utc": hm.group(2)} if hm \
                    else {"hash": value, "utc": ""}
            elif key == "tags":
                header["tags"] = [t.strip() for t in value.split(",") if t.strip()]
            elif key in ("merged-from", "unmerged-from"):
                merge_contributors.append({"kind": key, "text": value})
            else:
                header[key] = value
            continue
        m = CHANGE_RE.match(line)
        if m and m.group(1) in KINDS:
            word, path = m.group(1), m.group(2).strip()
            if word == "MERGED_WITH":
                merge_contributors.append({"kind": "merged-with", "text": path})
                continue
            kind, label = KINDS[word]
            changes.append({
                "path": _unquote(path),
                "word": word,
                "label": label,
                "kind": kind,
                "commitable": kind in COMMITABLE,
            })
            continue
        if line.startswith("MERGED_WITH "):
            merge_contributors.append({"kind": "merged-with",
                                       "text": line[len("MERGED_WITH "):].strip()})
            continue
        notes.append(line)

    branch = ""
    tags = header.get("tags") or []
    comment_info = _split_user(header.get("comment", ""))
    changes = _dedupe(changes)
    counts: dict[str, int] = {}
    for c in changes:
        counts[c["kind"]] = counts.get(c["kind"], 0) + 1
    # merged-from 只是报头在说明“当前版本本身是一次合并”，属于历史信息；
    # 只有变更列表里出现 MERGED_WITH 或冲突，才是真的有一场合并等着提交。
    pending_markers = [m for m in merge_contributors if m["kind"] == "merged-with"]
    history_merges = [m for m in merge_contributors if m["kind"] != "merged-with"]
    return {
        "repo": header.get("repository", ""),
        "localRoot": header.get("local-root", "").rstrip("/"),
        "checkout": header.get("checkout", {"hash": "", "utc": ""}),
        "parent": header.get("parent", {"hash": "", "utc": ""}),
        "branch": tags[0] if tags else "",
        "tags": tags,
        "comment": comment_info["comment"],
        "user": comment_info["user"],
        "changes": changes,
        "counts": counts,
        "notes": notes,
        "mergeContributors": pending_markers,
        "mergedFrom": history_merges,
        "hasConflict": any(c["kind"] == "conflict" for c in changes),
        "mergePending": bool(pending_markers) or any(c["kind"] == "conflict" for c in changes),
        "clean": not [c for c in changes if c["kind"] != "extra"],
    }


def _unquote(path: str) -> str:
    if len(path) >= 2 and path[0] == '"' and path[-1] == '"':
        return path[1:-1]
    return path


def _split_user(comment: str) -> dict[str, str]:
    m = re.match(r"^(.*)\(user: ([^)]*)\)\s*$", comment or "")
    if m:
        return {"comment": m.group(1).strip(), "user": m.group(2).strip()}
    return {"comment": comment or "", "user": ""}


def _dedupe(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sort_changes(items)


ORDER = {"conflict": 0, "edited": 1, "added": 2, "deleted": 3, "renamed": 4,
         "merged": 5, "missing": 6, "meta": 7, "generated": 8, "extra": 9,
         "ignored": 10, "error": 11, "same": 12}


def sort_changes(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """去重并按“越需要用户处理越靠前”的顺序排列。"""
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for it in items:
        if it["path"] in seen:
            continue
        seen.add(it["path"])
        out.append(it)
    out.sort(key=lambda it: (ORDER.get(it["kind"], 20), it["path"].lower()))
    return out


def parse_numstat(text: str) -> dict[str, tuple[int, int]]:
    """`fossil diff --numstat` → {路径: (新增行, 删除行)}。

    实测输出：
          INSERTED    DELETED
               3          0 edit.txt
               5          0 TOTAL over 2 changed files
    """
    out: dict[str, tuple[int, int]] = {}
    for line in (text or "").splitlines():
        if "TOTAL over" in line or "INSERTED" in line:
            continue
        m = re.match(r"^\s*(\d+|-)\s+(\d+|-)\s+(\S.*?)\s*$", line)
        if not m:
            continue
        add = 0 if m.group(1) == "-" else int(m.group(1))
        dele = 0 if m.group(2) == "-" else int(m.group(2))
        out[_unquote(m.group(3).strip())] = (add, dele)
    return out


def parse_conflict(text: str) -> dict[str, Any]:
    """把带 fossil 冲突标记的文件切成若干冲突块，供逐块选择解决方案。

    fossil 的标记形式（实测 2.28）：
        <<<<<<< BEGIN MERGE CONFLICT: local copy shown first ...
        <本地内容>
        ####### SUGGESTED CONFLICT RESOLUTION follows ...
        <建议的自动合并结果>
        ||||||| COMMON ANCESTOR content follows ...
        <共同祖先>
        ======= MERGED IN content follows ...
        <合入分支的内容>
        >>>>>>> END MERGE CONFLICT ...
    """
    lines = (text or "").split("\n")
    blocks: list[dict[str, Any]] = []
    plain: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("<<<<<<<"):
            start = i
            local: list[str] = []
            suggested: list[str] = []
            ancestor: list[str] = []
            incoming: list[str] = []
            bucket = local
            i += 1
            while i < len(lines) and not lines[i].startswith(">>>>>>>"):
                cur = lines[i]
                if cur.startswith("#######"):
                    bucket = suggested
                elif cur.startswith("|||||||"):
                    bucket = ancestor
                elif cur.startswith("======="):
                    bucket = incoming
                else:
                    bucket.append(cur)
                i += 1
            end = i
            blocks.append({
                "index": len(blocks) + 1,
                "line": start + 1,
                "local": "\n".join(local),
                "suggested": "\n".join(suggested),
                "ancestor": "\n".join(ancestor),
                "incoming": "\n".join(incoming),
            })
            i += 1
            continue
        plain.append(line)
        i += 1
    return {"blocks": blocks, "plain": "\n".join(plain), "count": len(blocks)}


def rebuild_conflict(original: str, choices: list[dict[str, Any]]) -> str:
    """按每个冲突块的选择重新生成文件内容。choices 按块顺序给出 {pick: local|incoming|suggested|ancestor|custom, text}。"""
    lines = original.split("\n")
    out: list[str] = []
    i = 0
    bi = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("<<<<<<<"):
            seg_local: list[str] = []
            seg_sugg: list[str] = []
            seg_anc: list[str] = []
            seg_inc: list[str] = []
            bucket = seg_local
            i += 1
            while i < len(lines) and not lines[i].startswith(">>>>>>>"):
                cur = lines[i]
                if cur.startswith("#######"):
                    bucket = seg_sugg
                elif cur.startswith("|||||||"):
                    bucket = seg_anc
                elif cur.startswith("======="):
                    bucket = seg_inc
                else:
                    bucket.append(cur)
                i += 1
            i += 1
            choice = choices[bi] if bi < len(choices) else {"pick": "local"}
            bi += 1
            pick = choice.get("pick", "local")
            if pick == "custom":
                body = choice.get("text", "")
            else:
                body = {"local": seg_local, "suggested": seg_sugg, "ancestor": seg_anc,
                        "incoming": seg_inc}.get(pick, seg_local)
                body = "\n".join(body) if isinstance(body, list) else str(body)
            out.extend(body.split("\n") if body else [])
            continue
        out.append(line)
        i += 1
    return "\n".join(out)
