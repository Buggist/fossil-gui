"""生成 GBK 编码的启动脚本（这台机器的控制台代码页是 cp936，
UTF-8 的 .bat 在中文 Windows 上要么乱码要么被 cmd 解析错）。"""
import pathlib

BAT = r'''@echo off
rem ===================================================================
rem  Fossil 版本管理 · 一键启动
rem  双击即可。首次运行会自动在工作区里建 .venv 并装依赖，不动系统 Python。
rem  带开发者工具启动：  启动.bat debug
rem ===================================================================
setlocal
chcp 936 >nul
title Fossil 版本管理
cd /d "%~dp0"

set "VENV=%~dp0.venv"
set "PY=%VENV%\Scripts\python.exe"
set "REQ=%~dp0requirements.txt"

if not exist "%PY%" (
  echo [首次运行] 正在工作区里创建虚拟环境：%VENV%
  where python >nul 2>nul
  if errorlevel 1 (
    echo 没找到 python 命令。请先装 Python 3.10 或更新的版本，
    echo 安装时勾选 Add Python to PATH，再重新双击本脚本。
    pause
    exit /b 1
  )
  python -m venv "%VENV%"
  if not exist "%PY%" (
    echo 创建虚拟环境失败，请把上面的输出截图给我。
    pause
    exit /b 1
  )
)

"%PY%" -c "import webview" 1>nul 2>nul
if errorlevel 1 (
  echo [依赖] 正在安装 pywebview，只装进工作区的 .venv ...
  "%PY%" -m pip install --disable-pip-version-check -q -r "%REQ%"
  if errorlevel 1 (
    echo 依赖安装失败。确认网络后重试，或手动执行：
    echo   "%PY%" -m pip install -r "%REQ%"
    pause
    exit /b 1
  )
)

if /i "%~1"=="debug" set "FGUI_DEBUG=1"
if defined FGUI_DEBUG echo [调试] 已开启 FGUI_DEBUG，会额外打开开发者工具

"%PY%" run.py
set "RC=%errorlevel%"
if not "%RC%"=="0" (
  echo.
  echo 程序退出，返回码 %RC% 。上面的输出就是原因，可以截图给我。
  pause
)
endlocal
'''

ROOT = pathlib.Path(__file__).resolve().parents[1]
p = ROOT / "启动.bat"
p.write_bytes(BAT.replace("\n", "\r\n").encode("gbk"))
print("written:", p, p.stat().st_size, "bytes")
