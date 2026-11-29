"""Fossil GUI (fgui) —— 基于 pywebview 的 Fossil 版本管理图形界面。

模块划分:
    fossil     子进程封装（CLI 调用、编码、超时、命令日志）
    repodb     只读访问 .fossil 仓库数据库（时间线 / 分支 / 标签 / 文件清单）
    status     fossil status 文本解析
    diffview   unified diff 解析
    workspace  最近仓库与偏好设置的持久化
    api        暴露给前端 JS 的接口层
    main       窗口启动
"""

from pathlib import Path

__version__ = "0.1.0"
APP_NAME = "Fossil 版本管理"

#: 本工具根目录（包含 tools/、web/、.fossilgui/）
APP_ROOT = Path(__file__).resolve().parent.parent

