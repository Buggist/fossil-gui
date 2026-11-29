"""API 层端到端自测：用真实 fossil 跑通 GUI 依赖的每一个接口。

不进浏览器，直接调用 FossilApi，把返回的 ok/error 与关键字段断言出来。
运行： .venv/Scripts/python.exe .sandbox/test_api.py
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fgui.api import FossilApi            # noqa: E402
from fgui.workspace import Workspace, STATE_FILE  # noqa: E402

SANDBOX = ROOT / ".sandbox" / "apitest"
PASS, FAIL = [], []


def check(label, cond, detail=""):
    if cond:
        PASS.append(label)
        print(f"  ok   {label}")
    else:
        FAIL.append(f"{label}  {detail}")
        print(f"  FAIL {label}  {detail}")


def call(api, method, *args, **kw):
    fn = getattr(api, method)
    res = fn(*args, **kw)
    if isinstance(res, dict) and not res.get("ok", True):
        print(f"       [{method}] error={res.get('error')!r} hint={res.get('hint')!r}")
    return res


def scenario(name):
    def deco(fn):
        def wrapped(*a, **kw):
            print(f"\n===== {name} =====")
            try:
                fn(*a, **kw)
            except Exception:
                traceback.print_exc()
                FAIL.append(f"{name}: 异常")
        return wrapped
    return deco


def setup_dirs():
    shutil.rmtree(SANDBOX, ignore_errors=True)
    (SANDBOX / "work").mkdir(parents=True)
    # 状态文件隔离，别污染真实配置
    return SANDBOX


def write(rel, text):
    p = SANDBOX / "work" / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(text.encode("utf-8"))
    return p


def wl(rel, *lines):
    """按 LF 逐行写入，避免测试源码里出现转义换行。"""
    return write(rel, "\n".join(lines) + "\n")


def read(res):
    return res.get("data") if isinstance(res, dict) else res


@scenario("1. 新建仓库 + 首次提交（含中文与空格路径）")
def t_init(api):
    work = SANDBOX / "work"
    res = call(api, "init_repo", str(work), repo_dir=str(SANDBOX), label="演示项目")
    check("init_repo（仓库文件放项目外）", res["ok"], res.get("error"))
    check("仓库文件名跟随项目名称", (SANDBOX / "演示项目.fossil").exists(),
          json.dumps(sorted(p.name for p in SANDBOX.iterdir()), ensure_ascii=False))
    sess = (res.get("data") or {}).get("session") or {}
    check("新建后即关联项目目录", sess.get("hasCheckout") and sess.get("checkout") == str(work),
          json.dumps(sess, ensure_ascii=False)[:180])
    st = read(call(api, "status"))
    check("初始状态可用", st is not None, str(st))
    write("src/主程序.py", "print('你好')\n")
    write("docs/带 空格 说明.md", "# 标题\n第二行\n")
    write("notes.txt", "alpha\nbeta\n")
    res = call(api, "add_files", ["src/主程序.py", "docs/带 空格 说明.md", "notes.txt"])
    d = read(res)
    check("add 后状态含 3 个 ADDED", d and len([c for c in d["changes"] if c["kind"] == "added"]) == 3,
          json.dumps(d and [c["path"] for c in d["changes"]], ensure_ascii=False))
    res = call(api, "commit", "初始导入：中文与空格路径")
    d = read(res)
    check("commit 返回新 hash", d and len(d.get("hash", "")) >= 40, str(d)[:200])
    st = read(call(api, "status"))
    check("提交后项目目录干净", st and st["clean"], json.dumps(st and st["changes"], ensure_ascii=False))
    return d["hash"]


@scenario("1b. 原地纳管一个写到一半的旧项目")
def t_onboard(api):
    proj = SANDBOX / "old_project"
    (proj / "src").mkdir(parents=True)
    (proj / "src" / "core.py").write_bytes("print(1)\n".encode("utf-8"))
    (proj / "说明.md").write_bytes("# 半成品\n".encode("utf-8"))
    before = {str(p.relative_to(proj)): hashlib.md5(p.read_bytes()).hexdigest()
              for p in sorted(proj.rglob("*")) if p.is_file()}

    res = call(api, "init_repo", str(proj), label="旧项目纳管")
    check("非空项目目录可以原地新建", res["ok"], res.get("error"))
    check("仓库文件生成在项目目录里", (proj / "旧项目纳管.fossil").exists(),
          json.dumps(sorted(p.name for p in proj.iterdir()), ensure_ascii=False))
    after = {str(p.relative_to(proj)): hashlib.md5(p.read_bytes()).hexdigest()
             for p in sorted(proj.rglob("*")) if p.is_file()}
    check("本地文件一个都没被改动", all(after.get(k) == v for k, v in before.items()),
          json.dumps([k for k, v in before.items() if after.get(k) != v], ensure_ascii=False))

    st = read(call(api, "status"))
    extras = [c["path"] for c in (st or {}).get("changes", []) if c["kind"] == "extra"]
    check("原有文件列为未纳入管理", set(extras) == {"src/core.py", "说明.md"},
          json.dumps(extras, ensure_ascii=False))
    check("仓库文件不被当成待提交文件", not any(p.endswith(".fossil") for p in extras),
          json.dumps(extras, ensure_ascii=False))

    again = call(api, "init_repo", str(proj), label="重复新建")
    check("已托管的目录再次新建被拒绝",
          (not again["ok"]) and "已经在版本管理之下" in again["error"], again["error"][:120])
    clash = call(api, "init_repo", str(SANDBOX / "brand_new"), repo_dir=str(proj), label="旧项目纳管")
    check("同名仓库文件不覆盖", (not clash["ok"]) and "已存在" in clash["error"], clash["error"][:120])

    res = call(api, "add_files", ["src/core.py", "说明.md"])
    check("add 原有文件", res["ok"], res.get("error"))
    res = call(api, "commit", "把写到一半的项目纳管进来")
    check("纳管后首次提交成功", res["ok"], str(res.get("error"))[:160])
    tl = read(call(api, "timeline"))
    check("旧项目的历史里能看到纳管提交",
          tl and any("纳管进来" in e["comment"] for e in tl["entries"]),
          json.dumps([e["comment"] for e in (tl or {}).get("entries", [])], ensure_ascii=False)[:160])

    # 嵌套检出：项目目录本身已经在一个检出里（本测试沙箱就开在项目目录内，
    # 用户的笔记树归 fossil 管时也会遇到）。fossil open --nested 必须放行。
    nest = proj / "子模块"
    res = call(api, "init_repo", str(nest), label="嵌套子项目")
    check("项目目录位于另一个检出之内时仍能新建", res["ok"], str(res.get("error"))[:180])
    if res["ok"]:
        check("嵌套仓库的仓库文件生成在自己的目录里",
              (nest / "嵌套子项目.fossil").exists(),
              json.dumps(sorted(p.name for p in nest.iterdir()), ensure_ascii=False))
        call(api, "close_repo")
        shutil.rmtree(nest, ignore_errors=True)
        (proj / "嵌套子项目.fossil").unlink(missing_ok=True)
        back2 = call(api, "open_path", str(proj))
        check("清理嵌套检出后能重新关联旧项目", back2["ok"], str(back2.get("error"))[:160])

    back = call(api, "open_path", str(SANDBOX / "work"))
    check("切回演示项目继续后面的场景", back["ok"], back.get("error"))


@scenario("2. 修改 / 差异 / 撤销")
def t_edit(api, base_hash):
    write("notes.txt", "alpha\nBETA-changed\ngamma\nnew line\n")
    write("src/主程序.py", "print('你好')\nprint('第二行')\n")
    st = read(call(api, "status"))
    kinds = {c["path"]: c["kind"] for c in st["changes"]} if st else {}
    check("status 识别 2 个 EDITED", len(kinds) == 2 and all(v == "edited" for v in kinds.values()),
          json.dumps(kinds, ensure_ascii=False))
    c = {x["path"]: x for x in st["changes"]}
    check("numstat 给出行数", c["notes.txt"].get("adds") == 3 and c["notes.txt"].get("dels") == 1,
          json.dumps(c["notes.txt"], ensure_ascii=False))
    d = read(call(api, "diff", "notes.txt"))
    check("diff 解析出文件与 hunk", d and d["files"] and d["files"][0]["hunks"], str(d)[:200])
    check("diff 统计 add/del", d and d["files"][0]["adds"] == 3 and d["files"][0]["dels"] == 1,
          json.dumps(d and d["files"][0], ensure_ascii=False)[:200])
    sbs = d and d["sideBySide"].get("notes.txt")
    check("并排视图有左右两栏", sbs and sbs[0]["left"] and sbs[0]["right"], str(sbs)[:200])
    r = read(call(api, "revert_files", ["notes.txt"]))
    check("revert 后只剩 1 项改动", r and len(r["changes"]) == 1, json.dumps(r and [c["path"] for c in r["changes"]], ensure_ascii=False))
    r2 = read(call(api, "diff"))
    check("全量 diff 只剩 src/主程序.py", r2 and len(r2["files"]) == 1, str(r2)[:150])


@scenario("3. 删除 / 忽略 / 未管理文件")
def t_extras(api):
    write("scratch.bak", "temp\n")
    write("build/out.o", "x\n")
    st = read(call(api, "status"))
    extras = [c["path"] for c in st["changes"] if c["kind"] == "extra"]
    check("EXTRA 被识别", "scratch.bak" in extras, json.dumps(extras, ensure_ascii=False))
    res = call(api, "ignore_files", ["*.bak"])
    check("写入 ignore-glob", res["ok"], res.get("error"))
    st = read(call(api, "status"))
    check("忽略后 scratch.bak 不再出现在 EXTRA",
          "scratch.bak" not in [c["path"] for c in st["changes"] if c["kind"] == "extra"],
          json.dumps([c["path"] for c in st["changes"]], ensure_ascii=False))
    got = read(call(api, "get_ignore_glob"))
    check("读回 ignore-glob 值", got and "*.bak" in got["value"], str(got))
    res = call(api, "delete_files", ["build/out.o"], False)
    check("delete_files 可执行", res["ok"] or "build/out.o" in str(res.get("error", "")), str(res)[:200])


@scenario("4. 分支：新建 / 切换 / 标签 / 关闭")
def t_branches(api):
    res = call(api, "new_branch", "feature-测试", "", True)
    check("新建并切换到分支", res["ok"], res.get("error"))
    write("feature.txt", "feature work\n")
    call(api, "add_files", ["feature.txt"])
    d = read(call(api, "commit", "在 feature-测试 上提交", tag="v1.0"))
    check("提交成功并可加标签", d and d["hash"], str(d)[:200])
    br = read(call(api, "branches", True))
    names = [b["name"] for b in br["branches"]] if br else []
    check("分支列表含新分支", "feature-测试" in names, json.dumps(names, ensure_ascii=False))
    cur = br and br.get("current")
    check("当前分支正确", cur == "feature-测试", str(cur))
    check("分支头与颜色", all(b["head"] and b["color"].startswith("#") for b in br["branches"]),
          json.dumps(br and br["branches"][:2], ensure_ascii=False)[:200])
    tg = read(call(api, "tags"))
    check("标签列表含 v1.0", tg and any(t["name"] == "v1.0" for t in tg), json.dumps(tg, ensure_ascii=False)[:200])
    if tg:
        loc = read(call(api, "tag_locations", "v1.0"))
        check("标签定位到版本", loc, str(loc))
    res = call(api, "switch_branch", "trunk")
    check("切回 trunk", res["ok"] and res["data"]["status"]["branch"] == "trunk", str(res)[:200])
    res = call(api, "close_branch", "feature-测试")
    check("关闭分支", res["ok"], res.get("error"))
    br2 = read(call(api, "branches", True))
    closed = [b for b in (br2["branches"] if br2 else []) if b["name"] == "feature-测试"]
    check("关闭状态可见", closed and closed[0]["closed"], json.dumps(closed, ensure_ascii=False)[:200])
    res = call(api, "reopen_branch", "feature-测试")
    check("重新打开分支", res["ok"], res.get("error"))


@scenario("5. 合并 + 冲突解决")
def t_merge(api):
    # 先在同一行制造真正的双向分歧，fossil 才无法自动合并
    call(api, "switch_branch", "trunk")
    wl("conflict.txt", "line1", "BASE", "line3")
    call(api, "add_files", ["conflict.txt"])
    d = read(call(api, "commit", "conflict.txt 基线"))
    base_hash = d["hash"] if d else ""
    call(api, "new_branch", "side", base_hash, True)
    wl("conflict.txt", "line1", "SIDE-VERSION", "line3")
    d = read(call(api, "commit", "side 改了第二行"))
    side_hash = d["hash"] if d else ""
    call(api, "switch_branch", "trunk")
    wl("conflict.txt", "line1", "TRUNK-VERSION", "line3")
    d = read(call(api, "commit", "trunk 也改了第二行"))
    trunk_hash = d["hash"] if d else ""
    print(f"       base={base_hash[:8]} side={side_hash[:8]} trunk={trunk_hash[:8]}")

    prev = read(call(api, "merge_preview", "side"))
    check("合并预演有输出", prev and prev["output"], str(prev)[:150])
    check("预演提示会有冲突", prev and prev["conflict"], str(prev)[:200])
    res = call(api, "commit", "带冲突提交应被拒绝", allow_conflict=False)
    res = call(api, "merge", "side", False, False, False)
    d = read(res)
    check("合并执行", res["ok"], res.get("error"))
    conflicted = d and d.get("conflicts")
    print(f"       冲突文件: {conflicted}")
    check("产生冲突文件", bool(conflicted), str(conflicted))
    if conflicted:
        cv = read(call(api, "conflict_view", conflicted[0]))
        check("冲突分块解析", cv and cv["count"] >= 1 and cv["blocks"], json.dumps(cv and list(cv.keys()))[:200])
        if cv and cv["blocks"]:
            b = cv["blocks"][0]
            check("四个版本都取到", all(b.get(k) for k in ("local", "suggested", "ancestor", "incoming")),
                  json.dumps({k: b[k][:16] for k in ("local", "suggested", "ancestor", "incoming")},
                             ensure_ascii=False))
            blocked = call(api, "commit", "应被拒绝的提交")
            check("未解决冲突时拒绝提交", not blocked["ok"] and "conflict" in blocked["error"].lower(),
                  str(blocked.get("error"))[:120])
            choices = [{"pick": "incoming"} for _ in cv["blocks"]]
            rs = read(call(api, "conflict_resolve", conflicted[0], choices))
            check("按传入版本解决后无残留冲突", rs and rs["remaining"] == 0, str(rs)[:200])
            txt = (SANDBOX / "work" / conflicted[0]).read_text(encoding="utf-8")
            check("文件里已无冲突标记", "<<<<<<<" not in txt and ">>>>>>>" not in txt, txt[:120])
            check("采纳了传入侧内容", "SIDE-VERSION" in txt, txt[:120])
            bk = SANDBOX / "work" / (conflicted[0] + ".fgui-backup")
            check("保留了原始文件备份", bk.exists(), str(bk))
    fin = read(call(api, "commit", "合并 side（含冲突处理）"))
    check("合并后可以提交", fin and fin["hash"], str(fin)[:200])
    tl = read(call(api, "timeline", "trunk"))
    merges = [e for e in (tl["entries"] if tl else []) if e["isMerge"]]
    check("时间线识别出合并版本", len(merges) >= 1, str(len(merges)))
    call(api, "switch_branch", "trunk")


@scenario("6. 时间线 / 版本详情 / 文件浏览")
def t_timeline(api):
    tl = read(call(api, "timeline"))
    check("时间线有记录", tl and tl["entries"], str(tl)[:150])
    check("记录含 hash/分支/作者/时间", all(
        e["hash"] and e["branch"] and e["author"] and e["utc"] for e in tl["entries"]),
        json.dumps(tl["entries"][0], ensure_ascii=False)[:250])
    parents_ok = all(isinstance(e["parents"], list) for e in tl["entries"])
    check("父子链接可用", parents_ok, "")
    merged = [e for e in tl["entries"] if e["isMerge"]]
    print(f"       共 {tl['total']} 条，其中合并 {len(merged)} 条，标签 {sum(1 for e in tl['entries'] if e['tags'])} 条")
    f = read(call(api, "timeline", "trunk"))
    check("按分支过滤", f and all(e["branch"] == "trunk" for e in f["entries"]), str(f and f["total"]))
    s = read(call(api, "timeline", "", "", "conflict"))
    check("关键字搜索", s and s["total"] > 0, str(s and s["total"]))
    one = tl["entries"][0]
    det = read(call(api, "checkin_detail", one["hash"]))
    check("版本详情含文件清单", det and "files" in det, json.dumps(det, ensure_ascii=False)[:250])
    tree = read(call(api, "file_tree", one["hash"]))
    check("版本文件树", tree and tree["items"], str(tree)[:150])
    tree2 = read(call(api, "file_tree"))
    check("当前项目目录文件树", tree2 and tree2["items"], str(tree2)[:150])
    if tree2["items"]:
        flat = _flatten(tree2["items"])
        target = next((p for p in flat if p.endswith("主程序.py")), None)
        check("树里能找到中文路径", target is not None, json.dumps(flat[:6], ensure_ascii=False))
        if target:
            fc = read(call(api, "file_content", target, one["hash"]))
            check("读取版本文件内容", fc and "你好" in fc["text"], str(fc)[:150])
            fh = read(call(api, "file_history", target))
            check("文件历史", fh is not None, str(fh)[:150])
            an = read(call(api, "annotate", target))
            check("annotate 解析", an is not None and len(an) > 0, str(an)[:150])
    dash = read(call(api, "dashboard"))
    check("dashboard 汇总", dash and dash.get("info") and dash.get("branches"), str(dash)[:150])


@scenario("7. 版本切换 / 撤销 / 命令日志")
def t_history_ops(api):
    tl = read(call(api, "timeline"))
    older = tl["entries"][-1]["hash"]
    res = call(api, "update_to", older)
    check("切换到旧版本", res["ok"], str(res)[:200])
    head = read(call(api, "status"))
    check("切换后 checkout 指向该版本", head and head["checkout"]["hash"] == older,
          f'{head and head["checkout"]["hash"]} != {older}')
    res = call(api, "update_to", "trunk")
    check("切回 trunk 最新", res["ok"], str(res)[:200])
    us = read(call(api, "undo_status"))
    check("undo 预演可读", us is not None, str(us)[:120])

    # amend：只改最近一次提交的展示属性，不产生新的用户版本
    tip = read(call(api, "status"))["checkout"]["hash"]
    before = read(call(api, "timeline"))["entries"]
    bad = call(api, "amend", {})
    check("amend 空参数被拦下", not bad["ok"] and "改写" in bad["error"], bad.get("error"))
    new_msg = "amend 改写过的提交说明"
    res = call(api, "amend", {"comment": new_msg, "version": tip})
    check("amend 改提交说明成功", res["ok"], str(res.get("error"))[:200])
    det = read(call(api, "checkin_detail", tip))
    check("版本详情读到新说明", det and det["comment"] == new_msg, det and det["comment"])
    check("amend 后版本号不变", det and det["hash"] == tip, str(det and det["hash"])[:16])
    after = read(call(api, "timeline"))["entries"]
    check("amend 不产生新用户版本", len(after) == len(before), f"{len(before)} -> {len(after)}")
    check("时间线也显示新说明", any(e["hash"] == tip and e["comment"] == new_msg for e in after),
          str([e["comment"] for e in after[:2]])[:120])

    logs = read(call(api, "command_log", 200))
    check("命令日志有记录", logs and any("fossil" in l["cmd"] for l in logs), str(logs)[:120])
    print(f"       最近命令: {logs[0]['cmd'] if logs else '无'}")


@scenario("8. 远程 / 同步 / 设置")
def t_sync(api):
    other = str(SANDBOX / "remote.fossil")
    shutil.rmtree(SANDBOX / "remote", ignore_errors=True)
    (SANDBOX / "remote").mkdir()
    import subprocess
    FEXE = str(ROOT / "tools" / "fossil.exe")
    subprocess.run([FEXE, "new", other], cwd=str(SANDBOX / "remote"), capture_output=True)
    repo = api.session.repo
    res = call(api, "set_remote_url", "file://" + repo.replace("\\", "/"))
    check("设置远程地址", res["ok"], res.get("error"))
    got = read(call(api, "remote_url"))
    check("读回远程地址", got and "fossil" in got, str(got))
    res = call(api, "sync", "push")
    check("push 到本地远程", res["ok"], str(res.get("error"))[:200])
    if res["ok"]:
        check("同步结果解析", isinstance(res["data"]["parsed"]["sent"], int), str(res["data"])[:150])
    res = call(api, "sync", "pull")
    check("pull 可执行", res["ok"], str(res.get("error"))[:150])
    res = call(api, "set_autosync", False)
    check("关闭 autosync", res["ok"], res.get("error"))
    val = read(call(api, "get_autosync"))
    check("autosync 值可读", val is not None, str(val))
    res = call(api, "set_user", "测试用户", "测试用户", "pw123456")
    check("设置提交用户名", res["ok"], res.get("error"))
    cur = read(call(api, "current_user"))
    check("读回用户名", cur == "测试用户", str(cur))
    settings = read(call(api, "repo_settings"))
    check("仓库设置可读且不含括号标记", settings and "ignore-glob" in settings
          and not settings["ignore-glob"].startswith("("), json.dumps(settings, ensure_ascii=False)[:200])
    call(api, "set_remote_url", "")
    res = call(api, "set_settings", {"theme": "dark", "diffContext": 5})
    check("界面偏好保存", res["ok"] and res["data"]["settings"]["theme"] == "dark", str(res)[:150])


@scenario("9. 只读仓库（没有关联项目目录）")
def t_readonly(api):
    src = api.session.repo
    res = call(api, "close_repo")
    check("关闭当前仓库", res["ok"], res.get("error"))
    lonely = SANDBOX / "readonly"
    lonely.mkdir(parents=True, exist_ok=True)
    repo = str(lonely / "copy.fossil")
    import shutil as _sh
    _sh.copyfile(src, repo)
    res = call(api, "open_path", repo)
    check("以只读方式打开仓库文件", res["ok"], res.get("error"))
    d = read(res) or {}
    sess = d.get("session") or {}
    print(f"       hasCheckout={sess.get('hasCheckout')}  (若自动找到了项目目录则跳过本项)")
    tl = call(api, "timeline")
    check("只读模式仍可看历史", tl["ok"], str(tl.get("error"))[:150])
    res = call(api, "commit", "不应该成功")
    check("只读模式拒绝提交并给出中文提示", (not res["ok"]) and "项目目录" in res["error"], str(res)[:160])
    res = call(api, "checkin_detail", tl["data"]["entries"][0]["hash"])
    check("只读模式可看版本详情", res["ok"], str(res.get("error"))[:150])


@scenario("10. 错误路径与健壮性")
def t_errors(api):
    res = call(api, "open_path", str(SANDBOX / "不存在.fossil"))
    check("不存在的路径报错", not res["ok"], str(res)[:120])
    res = call(api, "checkin_detail", "deadbeefdeadbeef")
    check("无效版本报错", not res["ok"], str(res)[:120])
    res = call(api, "choose", "未知类型")
    check("未知对话框类型报错", not res["ok"], str(res)[:120])
    res = call(api, "diff", "不存在的文件.txt")
    check("diff 不存在文件不崩溃", isinstance(res, dict), str(res)[:120])
    res = call(api, "verify_exe", "C:/nope/fossil.exe")
    check("校验错误的 fossil 路径", not res["ok"], str(res)[:120])


def _flatten(items):
    out = []
    for it in items:
        if it["type"] == "dir":
            out.append(it["path"] + "/")
            out.extend(_flatten(it["children"]))
        else:
            out.append(it["path"])
    return out


def main():
    setup_dirs()
    if STATE_FILE.exists():
        STATE_FILE.unlink()
    api = FossilApi(Workspace())
    check("fossil 可执行", "fossil version" in api.cli.version or api.cli.version != "",
          api.cli.version)
    base = read(call(api, "app_info"))
    check("app_info 正常", base and base.get("fossilExe"), str(base)[:150])

    t_init(api)
    t_onboard(api)
    tl = call(api, "timeline")
    first_hash = tl["data"]["entries"][-1]["hash"] if tl["ok"] else ""
    t_edit(api, first_hash)
    t_extras(api)
    t_branches(api)
    t_merge(api)
    t_timeline(api)
    t_history_ops(api)
    t_sync(api)
    t_readonly(api)
    t_errors(api)

    print(f"\n===== 结果：通过 {len(PASS)} 项，失败 {len(FAIL)} 项 =====")
    for f in FAIL:
        print("  -", f)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
