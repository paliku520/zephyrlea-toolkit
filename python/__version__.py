"""应用版本号的唯一来源。

规则：语义化版本 ``MAJOR.MINOR.PATCH``（可选 ``-pre`` 预发布 / ``+build`` 构建号）。

**改版本只需要改这一个文件**：Electron 主进程、Python 后端、界面显示、日志
都从这里读取，不需要再改 package.json 或任何 Python 脚本。
"""

from __future__ import annotations

APP_NAME = "ZephyrLea Toolkit"

__version__ = "0.1.0"

# 便于代码里做比较，例如 (0, 1, 0)
__version_info__: tuple[int, ...] = tuple(
    int(part) for part in __version__.split("-")[0].split("+")[0].split(".")
)
