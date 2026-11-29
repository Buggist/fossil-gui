"""实测 启动.bat：跑起来、确认窗口出现、确认输出没有乱码，然后收工。

用法：python test_bat.py [目标工作区目录]
"""
import json
import os
import pathlib
import subprocess
import sys
import time

ROOT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[1]
HERE = pathlib.Path(__file__).resolve().parent


def windows():
    r = subprocess.run([str(ROOT / ".venv" / "Scripts" / "python.exe")
                        if (ROOT / ".venv").exists() else sys.executable,
                        str(HERE / "uitest" / "probe_dialog.py"), "--app-title", "x", "--all"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    try:
        return [w for w in json.loads(r.stdout) if "Fossil 版本管理" in (w["title"] or "")]
    except Exception:
        return []


bat = str(ROOT / "启动.bat")
env = dict(os.environ)
env.pop("FGUI_DEBUG", None)
logfile = HERE / "bat_out.log"
fh = open(logfile, "wb")
p = subprocess.Popen(["cmd", "/c", bat], cwd=str(ROOT), env=env,
                     stdout=fh, stderr=subprocess.STDOUT)
out = []
seen_window = None
deadline = time.time() + 150
while time.time() < deadline:
    if p.poll() is not None:
        break
    wins = windows()
    if wins:
        seen_window = wins[0]
        break
    time.sleep(2)
print("窗口出现:", bool(seen_window), seen_window and (seen_window["pid"], seen_window["title"]))
subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], stdout=subprocess.DEVNULL)
time.sleep(1)
try:
    p.wait(timeout=5)
except Exception:
    pass
print("bat 退出码:", p.returncode)
fh.close()
txt = logfile.read_bytes().decode("gbk", "replace")
print("--- 脚本输出（按 GBK 解码）---")
print(txt[:900] if txt.strip() else "(无输出)")
print("--- 窗口残留检查 ---", [w["pid"] for w in windows()])
