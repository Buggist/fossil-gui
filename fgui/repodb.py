"""只读访问 .fossil 仓库数据库（SQLite）。

为什么直接读库：fossil 的 CLI 只有 `diff` 支持 --json，timeline/branch/tag 的
文本输出格式随终端宽度变化，解析不可靠。而历史浏览本质上是关系查询。数据库
一律以 mode=ro 打开，任何写入都交给 fossil CLI，保持与 fossil 自身规则一致。

用到的表在 Fossil 2.x 中长期稳定：blob / delta / event / plink / mlink /
filename / tag / tagxref / user / leaf / config。实测语义：

  * tagxref.tagtype=2  → 分支类符号标签；tagname='branch' 的行其 value 即分支名，
    行的 rid 指向所属 check-in。tagtype=0 的行是"沿父链继承来的"记录，不算这个
    check-in 自己带过的标签，所以判断"谁在这个分支上开过口"必须看 tagtype=2。
  * tagname='sym-<分支>' 且 tagtype=2 的行里 mtime 最大的一行 → 该分支的头
    （与 fossil 自己的 branch info 用同一套判据；srcid=0 那种写法会漏掉
      "在别的分支尖端上开的新分支"）。
  * tagxref.tagtype IN (1,3) → 用户标签，tagname='sym-<标签>'，rid 为被打标签的版本。
  * tagname='closed' / 'hidden' 的行 rid=分支头 → 该分支已关闭 / 已隐藏。
  * event 表里 comment/user 是原始值，amend 改写后的值放在 ecomment/euser，
    所以读的时候要写 coalesce(ecomment,comment) / coalesce(euser,user)。
"""

from __future__ import annotations

import hashlib
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

# fossil 内部用途的标签名，展示用户标签时需要排除
INTERNAL_TAGS = {
    "branch", "closed", "hidden", "bgcolor", "cluster", "private", "comment",
    "user", "date", "parent", "note", "synth", "ticket", "type", "status",
    "severity", "priority", "resolution", "foundin", "fixin", "last-change",
    "subsystem", "login", "ipaddr", "mtime", "sync-time", "ticket_uuid", "hash",
    "svn", "manifest", "uuid", "nomid", "proxy",
}

_SHORT_LEN = 12


def _iso(utc_text: str | None) -> str:
    """SQLite 的 'YYYY-MM-DD HH:MM:SS'（UTC）→ 带 Z 的 ISO 串，前端再转本地时区。"""
    if not utc_text:
        return ""
    return utc_text.replace(" ", "T") + "Z"


def abbrev(hex_id: str, n: int = _SHORT_LEN) -> str:
    return (hex_id or "")[:n]


def branch_color(name: str) -> str:
    """由分支名稳定派生颜色，不依赖仓库里可能缺失的 bgcolor。trunk 固定绿色。"""
    if not name:
        return "#8A94A6"
    if name.lower() == "trunk":
        return "#2F855A"
    hue = int(hashlib.md5(name.encode("utf-8")).hexdigest()[:4], 16) % 360
    return hsl_to_hex(hue, 58, 44)


def hsl_to_hex(h: int, s: float, l: float) -> str:
    s, l = s / 100.0, l / 100.0
    c = (1 - abs(2 * l - 1)) * s
    x = c * (1 - abs((h / 60.0) % 2 - 1))
    m = l - c / 2
    r, g, b = [(c, x, 0), (x, c, 0), (0, c, x), (0, x, c), (x, 0, c), (c, 0, x)][int(h // 60) % 6]
    return "#%02X%02X%02X" % tuple(round((v + m) * 255) for v in (r, g, b))


def _as_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return -1


class RepoDb:
    """一个 .fossil 仓库文件的只读查询封装。"""

    def __init__(self, repo_path: str | Path):
        self.path = str(repo_path)
        self.hash_len = 40
        self._probe()

    # ------------------------------------------------------------------ 连接
    @contextmanager
    def _cursor(self) -> Iterator[sqlite3.Connection]:
        uri = Path(self.path).absolute().as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=8.0)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def _probe(self) -> None:
        if not Path(self.path).is_file():
            raise sqlite3.DatabaseError(f"仓库文件不存在：{self.path}")
        with self._cursor() as conn:
            ok = conn.execute(
                "select 1 from sqlite_master where name='event' limit 1").fetchone()
            if not ok:
                raise sqlite3.DatabaseError(f"{self.path} 不是 Fossil 仓库文件")
            row = conn.execute("select length(uuid) n from blob limit 1").fetchone()
            if row and row["n"]:
                self.hash_len = int(row["n"])

    # ---------------------------------------------------------------- 元信息
    def info(self) -> dict[str, Any]:
        with self._cursor() as conn:
            counts = conn.execute(
                """SELECT (SELECT count(*) FROM event WHERE type='ci') ci,
                          (SELECT count(*) FROM blob) blobs,
                          (SELECT datetime(max(mtime)) FROM event WHERE type='ci') last,
                          (SELECT count(*) FROM leaf) leaves"""
            ).fetchone()
            settings = {r["name"]: (r["value"] or "") for r in conn.execute(
                "SELECT name, value FROM config WHERE name IN "
                "('project-name','project-description','hash-policy','repository')"
            )}
            users = [r["u"] for r in conn.execute(
                "SELECT DISTINCT coalesce(euser,user) u FROM event "
                "WHERE u IS NOT NULL AND u<>'' ORDER BY u")]
        name = settings.get("project-name") or Path(self.path).stem
        return {
            "repo": self.path,
            "name": name,
            "description": settings.get("project-description") or "",
            "checkins": counts["ci"],
            "blobs": counts["blobs"],
            "leaves": counts["leaves"],
            "lastCheckinUtc": _iso(counts["last"]),
            "users": users,
            "hashLen": self.hash_len,
            "fileSize": Path(self.path).stat().st_size,
        }

    # ---------------------------------------------------------------- 时间线
    _ENTRY = """SELECT e.objid rid, b.uuid hash, e.type kind,
                       datetime(e.mtime) utc,
                       coalesce(e.euser, e.user) author, coalesce(e.ecomment,e.comment) comment,
                       br.value branch
                FROM event e
                JOIN blob b ON b.rid = e.objid
                LEFT JOIN (SELECT x.rid rid, x.value value,
                              row_number() OVER (PARTITION BY x.rid ORDER BY x.srcid=0 DESC, x.mtime DESC) rn
                           FROM tagxref x JOIN tag t ON t.tagid = x.tagid
                           WHERE t.tagname='branch' AND x.tagtype=2) br
                  ON br.rid = e.objid AND br.rn = 1"""

    def timeline(
        self,
        *,
        branch: str = "",
        author: str = "",
        search: str = "",
        since: str = "",
        until: str = "",
        limit: int = 120,
        offset: int = 0,
    ) -> dict[str, Any]:
        where, params = ["e.type='ci'"], []
        if branch:
            where.append("br.value = ?")
            params.append(branch)
        if author:
            where.append("coalesce(e.euser,e.user) = ?")
            params.append(author)
        if search:
            like = f"%{search}%"
            where.append("(coalesce(e.ecomment,e.comment) LIKE ? OR b.uuid LIKE ? OR coalesce(e.euser,e.user) LIKE ?"
                         " OR br.value LIKE ?)")
            params += [like, like, like, like]

        if since:
            where.append("datetime(e.mtime) >= ?")
            params.append(since if len(since) > 10 else f"{since} 00:00:00")
        if until:
            where.append("datetime(e.mtime) <= ?")
            params.append(f"{until} 23:59:59" if len(until) == 10 else until)
        clause = " WHERE " + " AND ".join(where)

        with self._cursor() as conn:
            total = conn.execute(
                f"SELECT count(*) c FROM event e JOIN blob b ON b.rid=e.objid "
                f"LEFT JOIN tagxref br ON br.rid=e.objid AND br.tagtype=2 "
                f"AND br.tagid=(SELECT tagid FROM tag WHERE tagname='branch'){clause}",
                params,
            ).fetchone()["c"]
            rows = conn.execute(
                f"{self._ENTRY}{clause} ORDER BY e.mtime DESC, e.objid DESC LIMIT ? OFFSET ?",
                [*params, limit, offset],
            ).fetchall()
            entries = [self._row_to_entry(r) for r in rows]
            rids = [e["rid"] for e in entries]
            parents, children = self._edges(conn, rids)
            tag_map = self._tags_for(conn, rids)
            related = set(rids) | {p for ps in parents.values() for p in ps} \
                | {c for cs in children.values() for c in cs}
            info_map = self._hash_info(conn, related)
        for e in entries:
            e["tags"] = tag_map.get(e["rid"], [])
            e["parents"] = [info_map.get(p, "") for p in parents.get(e["rid"], [])]
            e["children"] = [info_map.get(c, "") for c in children.get(e["rid"], [])]
            e["parentRids"] = parents.get(e["rid"], [])
            e["childRids"] = children.get(e["rid"], [])
        return {"entries": entries, "total": total, "offset": offset, "limit": limit,
                "hasMore": offset + len(entries) < total}

    @staticmethod
    def _row_to_entry(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "rid": row["rid"],
            "hash": row["hash"],
            "short": abbrev(row["hash"]),
            "kind": row["kind"],
            "utc": _iso(row["utc"]),
            "author": row["author"] or "",
            "comment": (row["comment"] or "").strip(),
            "branch": row["branch"] or "",
            "color": branch_color(row["branch"] or ""),
        }

    def _edges(self, conn: sqlite3.Connection, rids: list[int]
               ) -> tuple[dict[int, list[int]], dict[int, list[int]]]:
        if not rids:
            return {}, {}
        marks = ",".join("?" * len(rids))
        parents: dict[int, list[int]] = {}
        children: dict[int, list[int]] = {}
        for r in conn.execute(f"SELECT pid, cid FROM plink WHERE cid IN ({marks})", rids):
            parents.setdefault(r["cid"], []).append(r["pid"])
        for r in conn.execute(f"SELECT pid, cid FROM plink WHERE pid IN ({marks})", rids):
            children.setdefault(r["pid"], []).append(r["cid"])
        return parents, children

    def _hash_info(self, conn: sqlite3.Connection, rids: set[int]) -> dict[int, str]:
        rids = {r for r in rids if r}
        if not rids:
            return {}
        marks = ",".join("?" * len(rids))
        return {r["rid"]: r["uuid"] for r in conn.execute(
            f"SELECT rid, uuid FROM blob WHERE rid IN ({marks})", list(rids))}

    def _tags_for(self, conn: sqlite3.Connection, rids: list[int]) -> dict[int, list[str]]:
        out: dict[int, list[str]] = {}
        if not rids:
            return out
        marks = ",".join("?" * len(rids))
        for r in conn.execute(
            f"""SELECT x.rid rid, t.tagname name FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                WHERE x.rid IN ({marks}) AND x.tagtype IN (1,3) AND t.tagname LIKE 'sym-%'""",
            rids,
        ):
            name = r["name"][4:]
            if name in INTERNAL_TAGS:
                continue
            bucket = out.setdefault(r["rid"], [])
            if name not in bucket:
                bucket.append(name)
        return out

    # ---------------------------------------------------------------- 版本详情
    def resolve(self, version: str) -> dict[str, Any] | None:
        """把 长/短 hash、分支名、标签名 解析为具体 check-in。"""
        if not version:
            return None
        with self._cursor() as conn:
            row = conn.execute(
                """SELECT e.objid rid, b.uuid hash, e.type kind, datetime(e.mtime) utc,
                          coalesce(e.euser,e.user) author, coalesce(e.ecomment,e.comment) comment,
                          br.value branch
                   FROM event e JOIN blob b ON b.rid=e.objid
                   LEFT JOIN (SELECT x.rid rid, x.value value,
                                 row_number() OVER (PARTITION BY x.rid ORDER BY x.mtime DESC) rn
                              FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                              WHERE t.tagname='branch' AND x.tagtype=2) br
                     ON br.rid=e.objid AND br.rn=1
                   WHERE b.uuid=? OR b.uuid LIKE ?
                   ORDER BY length(b.uuid) DESC, e.mtime DESC LIMIT 1""",
                (version, f"{version}%"),
            ).fetchone()
            if row:
                return self._row_to_entry(row)
            # 分支名 / 标签名 → 各自的头
            row = conn.execute(
                """SELECT e.objid rid, b.uuid hash, e.type kind, datetime(e.mtime) utc,
                          coalesce(e.euser,e.user) author, coalesce(e.ecomment,e.comment) comment, ? branch
                   FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                   JOIN blob b ON b.rid=x.rid JOIN event e ON e.objid=x.rid
                   WHERE t.tagname='sym-'||? COLLATE BINARY AND x.tagtype>0
                   ORDER BY COALESCE(x.mtime,0) DESC, x.rid DESC LIMIT 1""",
                (version, version),
            ).fetchone()
        return self._row_to_entry(row) if row else None

    def checkin_detail(self, version: str) -> dict[str, Any]:
        entry = self.resolve(version)
        if not entry:
            raise KeyError(f"无法解析版本：{version}")
        rid = entry["rid"]
        with self._cursor() as conn:
            parents = [r["uuid"] for r in conn.execute(
                "SELECT b.uuid FROM plink p JOIN blob b ON b.rid=p.pid WHERE p.cid=?", (rid,))]
            children = [r["uuid"] for r in conn.execute(
                "SELECT b.uuid FROM plink p JOIN blob b ON b.rid=p.cid WHERE p.pid=?", (rid,))]
            tags = self._tags_for(conn, [rid]).get(rid, [])
            files = self._manifest(conn, rid)
            pfiles: dict[str, str] = {}
            if parents:
                prow = conn.execute("SELECT rid FROM blob WHERE uuid=?", (parents[0],)).fetchone()
                if prow:
                    pfiles = self._manifest(conn, prow["rid"])
        changes: list[dict[str, Any]] = []
        for name, h in sorted(files.items()):
            if name not in pfiles:
                kind = "added"
            elif pfiles[name] != h:
                kind = "edited"
            else:
                continue
            changes.append({"name": name, "hash": h, "change": kind})
        for name in sorted(set(pfiles) - set(files)):
            changes.append({"name": name, "hash": pfiles[name], "change": "deleted"})
        entry.update({"parents": parents, "children": children, "tags": tags,
                      "files": changes, "fileCount": len(files)})
        return entry

    @staticmethod
    def _manifest(conn: sqlite3.Connection, rid: int) -> dict[str, str]:
        out: dict[str, str] = {}
        for r in conn.execute(
            """SELECT f.name name, b.uuid uuid FROM mlink m
               JOIN filename f ON f.fnid=m.fnid LEFT JOIN blob b ON b.rid=m.fid
               WHERE m.mid=? AND f.name IS NOT NULL""",
            (rid,),
        ):
            out[r["name"]] = r["uuid"] or ""
        return out

    def file_list(self, version: str = "") -> list[dict[str, Any]]:
        with self._cursor() as conn:
            if version:
                row = conn.execute(
                    "SELECT rid FROM blob WHERE uuid=? OR uuid LIKE ? ORDER BY rid DESC LIMIT 1",
                    (version, f"{version}%")).fetchone()
            else:
                row = conn.execute(
                    "SELECT objid rid FROM event WHERE type='ci' ORDER BY mtime DESC LIMIT 1"
                ).fetchone()
            if not row:
                return []
            files = self._manifest(conn, row["rid"])
        return [{"name": n, "hash": h} for n, h in sorted(files.items())]

    def file_history(self, path: str, limit: int = 300) -> list[dict[str, Any]]:
        with self._cursor() as conn:
            rows = conn.execute(
                """SELECT DISTINCT e.objid rid, b.uuid hash, 'ci' kind, datetime(e.mtime) utc,
                          coalesce(e.euser,e.user) author, coalesce(e.ecomment,e.comment) comment,
                          (SELECT x.value FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                            WHERE t.tagname='branch' AND x.tagtype=2 AND x.rid=e.objid
                            LIMIT 1) branch
                   FROM mlink m JOIN filename f ON f.fnid=m.fnid
                   JOIN event e ON e.objid=m.mid JOIN blob b ON b.rid=m.mid
                   WHERE f.name=? AND e.type='ci' ORDER BY e.mtime DESC LIMIT ?""",
                (path, limit),
            ).fetchall()

        return [self._row_to_entry(r) for r in rows]

    # ------------------------------------------------------------ 分支与标签
    def branches(self, include_closed: bool = True) -> list[dict[str, Any]]:
        """分支列表：每个 sym-<名> 在 tagtype=2 的行里取 mtime 最新的一行作为头。"""
        with self._cursor() as conn:
            rows = conn.execute(
                """SELECT substr(t.tagname,5) name, x.rid rid, b.uuid head,
                          datetime(e.mtime) utc, coalesce(e.euser,e.user) author,
                          coalesce(e.ecomment,e.comment) comment,
                          EXISTS(SELECT 1 FROM tagxref c JOIN tag ct ON ct.tagid=c.tagid
                                 WHERE ct.tagname='closed' AND c.rid=x.rid) closed,
                          EXISTS(SELECT 1 FROM tagxref c JOIN tag ct ON ct.tagid=c.tagid
                                 WHERE ct.tagname='hidden' AND c.rid=x.rid) hidden
                   FROM tagxref x JOIN tag t ON t.tagid=x.tagid JOIN blob b ON b.rid=x.rid
                   LEFT JOIN event e ON e.objid=x.rid
                   WHERE t.tagname LIKE 'sym-%' AND x.tagtype=2
                   ORDER BY COALESCE(x.mtime,0) DESC, x.rid DESC"""
            ).fetchall()
            picked: dict[str, sqlite3.Row] = {}
            for r in rows:
                picked.setdefault(r["name"], r)
            out: list[dict[str, Any]] = []
            for name, r in picked.items():
                if r["hidden"] or (r["closed"] and not include_closed):
                    continue
                fork = conn.execute(
                    """SELECT p.pid FROM event e JOIN plink p ON p.cid=e.objid
                       WHERE e.comment LIKE 'Create new branch named "' || ? || '"%'
                       ORDER BY e.mtime DESC LIMIT 1""",
                    (name,),
                ).fetchone()
                fork_hash = ""
                if fork:
                    fr = conn.execute("SELECT uuid FROM blob WHERE rid=?", (fork["pid"],)).fetchone()
                    fork_hash = fr["uuid"] if fr else ""
                out.append({
                    "name": r["name"], "head": r["head"], "short": abbrev(r["head"]),
                    "rid": r["rid"], "utc": _iso(r["utc"]), "author": r["author"] or "",
                    "comment": (r["comment"] or "").strip(), "closed": bool(r["closed"]),
                    "hidden": bool(r["hidden"]), "forkHash": fork_hash,
                    "color": branch_color(r["name"]),
                })
            out.sort(key=lambda b: (not b["name"].lower().startswith("trunk"), b["name"]))
            return out

    def tags(self) -> list[dict[str, Any]]:
        with self._cursor() as conn:
            rows = conn.execute(
                """SELECT substr(t.tagname,5) name, x.rid rid, b.uuid hash,
                          datetime(COALESCE(x.mtime,e.mtime)) utc, x.value value,
                          coalesce(e.ecomment,e.comment) comment, coalesce(e.euser,e.user) author
                   FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                   JOIN blob b ON b.rid=x.rid
                   LEFT JOIN event e ON e.objid=x.rid
                   WHERE t.tagname LIKE 'sym-%' AND x.tagtype IN (1,3)
                   ORDER BY x.mtime DESC, x.rid DESC"""
            ).fetchall()
            seen: dict[str, dict[str, Any]] = {}
            for r in rows:
                nm = r["name"]
                if nm in INTERNAL_TAGS or nm in seen:
                    continue
                seen[nm] = {
                    "name": nm, "rid": r["rid"], "hash": r["hash"],
                    "short": abbrev(r["hash"]), "utc": _iso(r["utc"]),
                    "value": r["value"] or "", "comment": (r["comment"] or "").strip(),
                    "author": r["author"] or "",
                }
            return list(seen.values())

    def tag_locations(self, tag: str) -> list[dict[str, Any]]:
        with self._cursor() as conn:
            rows = conn.execute(
                """SELECT x.rid rid, b.uuid hash, datetime(e.mtime) utc
                   FROM tagxref x JOIN tag t ON t.tagid=x.tagid
                   JOIN blob b ON b.rid=x.rid JOIN event e ON e.objid=x.rid
                   WHERE t.tagname='sym-'||? COLLATE BINARY AND x.tagtype IN (1,3)
                   ORDER BY e.mtime DESC""",
                (tag,),
            ).fetchall()
        return [{"rid": r["rid"], "hash": r["hash"], "short": abbrev(r["hash"]),
                 "utc": _iso(r["utc"])} for r in rows]

    def stats(self) -> dict[str, Any]:
        with self._cursor() as conn:
            per_branch = [
                {"branch": r["value"], "count": r["c"], "color": branch_color(r["value"])}
                for r in conn.execute(
                    """SELECT x.value, count(DISTINCT x.rid) c FROM tagxref x
                       JOIN tag t ON t.tagid=x.tagid
                       WHERE t.tagname='branch' AND x.tagtype=2 AND x.value IS NOT NULL
                       GROUP BY x.value ORDER BY c DESC LIMIT 20""")]
            per_user = [{"user": r["u"], "count": r["c"]} for r in conn.execute(
                """SELECT coalesce(euser,user) u, count(*) c FROM event WHERE type='ci'
                   GROUP BY u ORDER BY c DESC LIMIT 12""")]
        return {"branches": per_branch, "users": per_user}
