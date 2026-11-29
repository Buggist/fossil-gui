"""探测并关闭本程序弹出的 Win32 通用对话框（窗口类 #32770）。

用法：python probe_dialog.py [--app-title "Fossil 版本管理"] [--pid N] [--wait 8] [--close] [--all]

注意：venv 里的 python.exe 其实是 venvlauncher，它会再拉起真正的解释器作为子进程，
所以"我们 spawn 的 pid"和"窗口的 pid"不是同一个——先按标题找到应用窗口，
拿它的 pid 再找对话框，才靠得住。
"""
import argparse
import ctypes
import json
import sys
import time
from ctypes import wintypes

user32 = ctypes.windll.user32
WM_CLOSE = 0x0010
EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)


def top_windows(include_hidden: bool = False):
    out = []
    cls = ctypes.create_unicode_buffer(256)
    buf = ctypes.create_unicode_buffer(512)

    def cb(hwnd, _lparam):
        visible = bool(user32.IsWindowVisible(hwnd))
        if not visible and not include_hidden:
            return True
        user32.GetClassNameW(hwnd, cls, 256)
        got = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(got))
        user32.GetWindowTextW(hwnd, buf, 512)
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        out.append({"hwnd": hwnd, "pid": got.value, "class": cls.value, "title": buf.value,
                    "visible": visible,
                    "rect": [rect.left, rect.top, rect.right, rect.bottom]})
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return out


NOISE = ("tooltips_class32", "SysShadow", "msctls_", "Default IME", "IME", "OleUIWndClass")


def is_dialog(w: dict) -> bool:
    """把提示条、阴影、IME 这类杂窗口筛掉，只留下像对话框的东西。"""
    cls = w["class"] or ""
    if not w["visible"]:
        return False
    if any(p in cls for p in NOISE):
        return False
    x1, y1, x2, y2 = w["rect"]
    if (x2 - x1) < 200 or (y2 - y1) < 100:
        return False
    return (cls == "#32770" or cls.startswith("WindowsForms10.Window")
            or cls.startswith("DirectUIHWND") or "File Explorer" in cls)


def pick_pid(title: str, pid: int) -> int:
    if pid:
        return pid
    for w in top_windows():
        if title and title in (w["title"] or ""):
            return w["pid"]
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pid", type=int, default=0)
    ap.add_argument("--app-title", default="Fossil 版本管理")
    ap.add_argument("--wait", type=float, default=8.0)
    ap.add_argument("--close", action="store_true")
    ap.add_argument("--all", action="store_true", help="只打印当前所有顶层窗口（含隐藏）")
    args = ap.parse_args()

    if args.all:
        json.dump(top_windows(include_hidden=True), sys.stdout, ensure_ascii=False)
        return 0

    owner = pick_pid(args.app_title, args.pid)
    if not owner:
        json.dump({"found": False, "error": "找不到应用窗口，无法确定宿主进程"}, sys.stdout, ensure_ascii=False)
        return 1

    # 先记下此刻的窗口集合，再等"多出来的那个属于本进程的窗口"。
    # 提示条(tooltips_class32)、阴影(SysShadow) 之类会跟着冒出来，要排除。
    def snapshot():
        return top_windows(include_hidden=True)

    baseline = {w["hwnd"] for w in snapshot() if w["pid"] == owner}

    def fresh():
        return [w for w in snapshot() if w["pid"] == owner and w["hwnd"] not in baseline and is_dialog(w)]

    deadline = time.time() + args.wait
    picked = None
    while time.time() < deadline:
        cands = fresh()
        if cands:
            picked = sorted(cands, key=lambda w: (not w["visible"], -(w["rect"][2] - w["rect"][0])))[0]
            break
        time.sleep(0.25)

    if picked and args.close:
        user32.PostMessageW(wintypes.HWND(picked["hwnd"]), WM_CLOSE, 0, 0)
        time.sleep(0.6)

    still = bool(fresh())
    json.dump({"found": bool(picked), "dialog": picked, "owner_pid": owner,
               "visible_now": still, "all_fresh": [
                   {k: v for k, v in w.items() if k != "rect"} | {"size": [w["rect"][2] - w["rect"][0],
                                                                           w["rect"][3] - w["rect"][1]]}
                   for w in snapshot() if w["pid"] == owner and w["hwnd"] not in baseline
               ][:12]}, sys.stdout, ensure_ascii=False)
    return 0 if picked else 1


if __name__ == "__main__":
    sys.exit(main())
