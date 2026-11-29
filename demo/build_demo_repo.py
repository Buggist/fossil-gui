"""生成一个内容真实、历史好看的演示仓库，用于界面回归与截图核对。

只清理自己生成的产物（work 目录与 *.fossil），不会动 demo/ 里的其它文件。
运行： .venv\\Scripts\\python.exe demo/build_demo_repo.py
"""
import re
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FOSSIL = str(ROOT / "tools" / "fossil.exe")
DEMO = Path(__file__).resolve().parent
W = DEMO / "work"
REPO = DEMO / "suanli.fossil"


def run(*args, cwd=None, stdin=None):
    proc = subprocess.run([FOSSIL, *args], cwd=str(cwd or W), capture_output=True,
                          input=(stdin.encode() if stdin else None), timeout=180)
    out = proc.stdout.decode("utf-8", "replace")
    err = proc.stderr.decode("utf-8", "replace")
    if proc.returncode != 0 and "New_Version" not in out:
        print("!! fossil", " ".join(str(a) for a in args)[:80], "→", (out + err).strip()[:200],
              file=sys.stderr)
    return out


def hash_of(commit_output):
    m = re.search(r"New_Version:\s*([0-9a-f]+)", commit_output or "")
    return m.group(1) if m else "trunk"


def write(rel, text):
    p = W / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))


def read(rel):
    return (W / rel).read_text(encoding="utf-8")


def cleanup():
    shutil.rmtree(W, ignore_errors=True)
    if REPO.exists():
        REPO.unlink()
    for extra in DEMO.glob("*.fossil-journal"):
        extra.unlink(missing_ok=True)
    W.mkdir(parents=True)


def main():
    cleanup()
    run("new", str(REPO), cwd=DEMO)
    # --nested：本项目的源码目录本身可能就是一个 fossil 检出（作者用 Fossil 管它），
    # 那样 demo/work 就成了"检出里的检出"，fossil 默认会拒绝。空目录上带 --nested
    # 与不带完全等价，所以一律加上，两种环境都能跑。
    run("open", str(REPO), "--nested")
    run("user", "new", "liyun", "李云", "demo-pass-1", stdin="")
    run("user", "default", "liyun")

    files = {
        "README.md": """# 命理历法计算库

把公历年月日时换算成干支、节气与八字四柱的纯 Python 实现。

- 无第三方依赖
- 内置 1900—2100 年节气表
- 支持早子时 / 晚子时两种流派开关
""",
        "suanli/__init__.py": '"""命理历法计算库。"""\n\n__version__ = "0.1.0"\n',
        "suanli/ganzhi.py": '''"""干支计算。"""

TIANGAN = "甲乙丙丁戊己庚辛壬癸"
DIZHI = "子丑寅卯辰巳午未申酉戌亥"


def year_ganzhi(year: int) -> str:
    """按农历年柱返回干支，立春之后才算换年。"""
    idx = (year - 4) % 60
    return TIANGAN[idx % 10] + DIZHI[idx % 12]
''',
        "suanli/solar_terms.py": '''"""二十四节气近似表。"""

TERMS = ["立春", "雨水", "惊蛰", "春分", "清明", "谷雨",
         "立夏", "小满", "芒种", "夏至", "小暑", "大暑",
         "立秋", "处暑", "白露", "秋分", "寒露", "霜降",
         "立冬", "小雪", "大雪", "冬至", "小寒", "大寒"]
''',
        "suanli/bazi.py": '''"""四柱八字排盘。"""

from .ganzhi import year_ganzhi


def four_pillars(year: int, month: int, day: int, hour: int) -> dict:
    """返回年月日时四柱，目前只保证年柱准确。"""
    return {
        "year": year_ganzhi(year),
        "month": "--",
        "day": "--",
        "hour": "--",
    }
''',
        "tests/test_ganzhi.py": '''from suanli.ganzhi import year_ganzhi


def test_1984_is_jiazi():
    assert year_ganzhi(1984) == "甲子"
''',
        "pyproject.toml": '''[project]
name = "suanli"
version = "0.1.0"
requires-python = ">=3.10"
''',
    }
    for name, text in files.items():
        write(name, text)
    run("add", *files.keys())
    out = run("commit", "--nosync", "-m", "初始骨架：干支与节气模块", "--no-prompt")
    run("tag", "add", "v0.1.0", hash_of(out))

    write("suanli/ganzhi.py", files["suanli/ganzhi.py"] + '''

def month_ganzhi(year: int, month: int) -> str:
    """月柱以节气为界，五虎遁年起月。"""
    base = (year - 4) % 5
    start = (base * 2 + 2) % 10
    idx = (start + month - 1) % 10
    return TIANGAN[idx] + DIZHI[(month + 1) % 12]
''')
    write("tests/test_ganzhi.py", files["tests/test_ganzhi.py"] + '''

def test_month_ganzhi_exists():
    from suanli.ganzhi import month_ganzhi
    assert len(month_ganzhi(1984, 2)) == 2
''')
    run("commit", "--nosync", "-m", "补上月柱的五虎遁推算", "--no-prompt")

    write("suanli/solar_terms.py", files["suanli/solar_terms.py"] + '''

# 以世纪中数法估算节气日期，误差约一天，足够定月柱
_APPROX = {0: 4.6293, 1: 19.4599, 2: 6.3826, 3: 20.8880}


def term_day(year: int, index: int) -> int:
    """返回该年第 index 个节气大致落在几号。"""
    y = year % 100
    return int(y * 0.2422 + _APPROX.get(index % 4, 6.0) - (y // 4))
''')
    run("commit", "--nosync", "-m", "节气近似算法第一版", "--no-prompt")

    write("suanli/bazi.py", files["suanli/bazi.py"].replace('"--"', '"????"') + '''

def summary(pillars: dict) -> str:
    parts = [pillars["year"], pillars["month"], pillars["day"], pillars["hour"]]
    return " ".join(p.strip() for p in parts)
''')
    write("docs/算法说明.md", """# 排盘算法说明

1. 年柱以立春为界，不是正月初一。
2. 月柱以节气为界：正月立春、二月惊蛰，依此类推。
3. 日柱用连续的干支序号，需要一个基准日。
4. 时柱分早子时与晚子时，两套结果在本库里通过开关选择。
""")
    run("add", "docs/算法说明.md")
    run("commit", "--nosync", "-m", "加日柱基准与输出摘要，补算法文档", "--no-prompt")

    write("suanli/config.py", '''"""全局开关。"""

# 晚子时（23 点后）是否按次日算日柱
LATE_ZI_NEXT_DAY = True
# 年柱分界：'lichun' 或 'zhengyue'
YEAR_BOUNDARY = "lichun"
''')
    write("suanli/bazi.py", '''"""四柱八字排盘。"""

from .config import YEAR_BOUNDARY
from .ganzhi import year_ganzhi


def four_pillars(year: int, month: int, day: int, hour: int) -> dict:
    """返回年月日时四柱。"""
    return {
        "year": year_ganzhi(year),
        "month": "????",
        "day": "????",
        "hour": "????",
        "boundary": YEAR_BOUNDARY,
    }


def summary(pillars: dict) -> str:
    parts = [pillars["year"], pillars["month"], pillars["day"], pillars["hour"]]
    return " ".join(p.strip() for p in parts)
''')
    run("add", "suanli/config.py")
    out = run("commit", "--nosync", "-m", "引入流派开关配置", "--no-prompt")
    run("tag", "add", "v0.2.0", hash_of(out))

    # ------------------------------------------------ 分支：日柱精确推算
    run("branch", "new", "feature/day-pillar", "trunk")
    run("update", "--nosync", "feature/day-pillar")
    write("suanli/ganzhi.py", read("suanli/ganzhi.py") + '''

from datetime import date

_BASE = date(1984, 2, 2)  # 甲子日


def day_ganzhi(y, m, d):
    """按固定基准日推算日柱干支。"""
    delta = (date(y, m, d) - _BASE).days % 60
    return TIANGAN[delta % 10] + DIZHI[delta % 12]
''')
    write("tests/test_day.py", '''from suanli.ganzhi import day_ganzhi


def test_base_day_is_jiazi():
    assert day_ganzhi(1984, 2, 2) == "甲子"
''')
    run("add", "tests/test_day.py")
    run("commit", "--nosync", "-m", "feature: 日柱按基准日精确推算", "--no-prompt")
    write("README.md", read("README.md") + "\n## 进行中\n\n- 日柱精确推算（feature/day-pillar 分支）\n")
    run("commit", "--nosync", "-m", "feature: README 标注进行中的工作", "--no-prompt")

    # ------------------------------------------------ 另一分支：Web 界面
    run("update", "--nosync", "trunk")
    run("branch", "new", "web-ui", "trunk")
    run("update", "--nosync", "web-ui")
    write("web_app/app.py", '''"""最小排盘网页。"""

from suanli.bazi import four_pillars, summary

PAGE = """<form method=get>
<input name=y value="1984"><input name=m value="2"><input name=d value="2">
<input name=h value="10"><button>排盘</button></form>
<pre>%s</pre>"""


def render(y, m, d, h):
    return PAGE % summary(four_pillars(y, m, d, h))
''')
    write("web_app/README.md", "# 排盘小页面\n\n只依赖标准库，方便本地起个端口试算。\n")
    run("add", "web_app/app.py", "web_app/README.md")
    run("commit", "--nosync", "-m", "web: 加一个最简排盘页面", "--no-prompt")
    write("web_app/app.py", read("web_app/app.py") + '''

def serve(port=8000):
    """本地起服务，留给后续版本实现。"""
    raise NotImplementedError
''')
    run("commit", "--nosync", "-m", "web: 预留本地服务入口", "--no-prompt")

    # ------------------------------------------------ 合并回主干
    run("update", "--nosync", "trunk")
    run("merge", "--nosync", "feature/day-pillar")
    run("commit", "--nosync", "-m", "合并 feature/day-pillar：日柱推算进主干", "--no-prompt")

    run("branch", "new", "bugfix/hour-boundary", "trunk")
    run("update", "--nosync", "bugfix/hour-boundary")
    write("suanli/config.py", '''"""全局开关。"""

# 晚子时（23 点后）是否按次日算日柱
LATE_ZI_NEXT_DAY = False
# 年柱分界：'lichun' 或 'zhengyue'
YEAR_BOUNDARY = "lichun"
''')
    run("commit", "--nosync", "-m", "修正晚子时默认按当日算日柱", "--no-prompt")
    run("update", "--nosync", "trunk")

    # ------------------------------------------- 项目目录里留一点改动
    write("suanli/bazi.py", read("suanli/bazi.py").replace(
        '"month": "????"', '"month": month_ganzhi(year, month)').replace(
        "from .ganzhi import year_ganzhi", "from .ganzhi import month_ganzhi, year_ganzhi"))
    write("suanli/export.py", '''"""导出成 JSON，方便别的工具读。"""

import json


def to_json(pillars):
    return json.dumps(pillars, ensure_ascii=False, sort_keys=True)
''')
    write("scratch/调试笔记.txt", "临时放一些手算对照，不该进仓库。\n")
    run("add", "suanli/export.py")
    write("README.md", read("README.md").replace(
        "- 支持早子时 / 晚子时两种流派开关",
        "- 支持早子时 / 晚子时两种流派开关\n- 月柱已接入排盘"))

    print("演示仓库就绪")
    print("  仓库文件：", REPO)
    print("  项目目录：", W)
    print(run("status"))
    print("分支：", " ".join(run("branch", "list", "-a").split()))
    print("标签：", " ".join(run("tag", "list").split()))


if __name__ == "__main__":
    main()
