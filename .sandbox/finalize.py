"""收尾：把演示仓库与界面偏好恢复到"刚交付"的样子。"""
import json
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
PY = str(ROOT / ".venv" / "Scripts" / "python.exe")

# 1. 演示仓库重建（回归测试会把它改脏）
r = subprocess.run([PY, "demo/build_demo_repo.py"], cwd=str(ROOT),
                   capture_output=True, text=True, encoding="utf-8", errors="replace")
print("demo rebuild rc=", r.returncode, (r.stdout or "")[-160:].strip())
if r.returncode:
    print((r.stderr or "")[-800:])
    sys.exit(1)

# 2. 界面偏好恢复默认（浅色、无测试遗留的最近仓库），只留演示项目
state = ROOT / ".fossilgui" / "state.json"
repo = str(ROOT / "demo" / "suanli.fossil")
work = str(ROOT / "demo" / "work")
state.write_text(json.dumps({
    "version": 1,
    "recent": [{
        "repo": repo, "checkout": work, "name": "suanli",
        "lastOpened": subprocess.run(
            [PY, "-c", "import datetime;print(datetime.datetime.now().isoformat(timespec='seconds'))"],
            capture_output=True, text=True).stdout.strip(),
    }],
    "settings": {
        "theme": "light", "fossilPath": "", "username": "", "diffContext": 5,
        "showExtras": True, "autoRefresh": True, "timelinePageSize": 120,
        "lastView": "welcome",
    },
}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("state.json 已重置")

# 3. 清掉回归与一次性探针留下的临时产物
for junk in [
    ".sandbox/apitest",                    # test_api.py 的沙箱仓库
    ".sandbox/repro_newproj", ".sandbox/repro_state.json",
    ".sandbox/uitest/newproj", ".sandbox/uitest/win-newproj",
    ".sandbox/uitest/state.audit.json", ".sandbox/uitest/state.real-window.bak.json",
    ".sandbox/uitest/state.json", ".sandbox/uitest/server.log", ".sandbox/uitest/url.txt",
    ".sandbox/bat_out.log",
]:
    p = ROOT / junk
    if p.is_dir():
        shutil.rmtree(p, ignore_errors=True)
    elif p.exists():
        p.unlink()
    print("清理", junk, "→", "已删" if not p.exists() else "仍在")
print("临时文件已清理")
