"""运行根目录解析：开发态指向项目根，打包态指向 backend.exe / 主程序所在目录。

打包后（PyInstaller 冻结运行）``__file__`` 会落到临时解包目录，不能再按
``python/`` 的层级反推项目根；因此统一在这里判断：

* 环境变量 ``ZEPHYR_APP_ROOT``（主进程按运行方式下发，优先级最高）；
* 冻结运行（``sys.frozen``）→ ``sys.executable`` 所在目录（安装目录）；
* 开发态 → 仓库根目录。

``data/`` 与 ``logs/`` 都挂在应用根目录下：开发态即项目根，打包后即安装目录旁。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_ROOT_ENV = "ZEPHYR_APP_ROOT"


def app_root() -> Path:
    """返回当前运行方式下的应用根目录（绝对路径）。"""
    raw = os.environ.get(APP_ROOT_ENV)
    if raw:
        return Path(raw).resolve()
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent
