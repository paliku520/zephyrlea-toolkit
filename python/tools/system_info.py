"""系统信息 —— 由 Python 采集，前端只负责把结果铺成列表。

刻意把所有格式化（字节换算、时间字符串）都放在这里：
前端不做任何计算，只渲染后端给的结构。
"""

from __future__ import annotations

import os
import pathlib
import platform
import shutil
import socket
import sys
import time
from datetime import datetime

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from rpc import Server  # noqa: E402

server = Server("system-info", "0.1.0")

_UNITS = ("B", "KB", "MB", "GB", "TB", "PB")


def human_bytes(value: float) -> str:
    """字节数转可读字符串，始终由后端完成后端交付。"""
    size = float(value)
    for unit in _UNITS:
        if abs(size) < 1024.0 or unit == _UNITS[-1]:
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} PB"


def memory_info() -> dict | None:
    """优先用 psutil；未安装则返回 None，前端显示为「未安装 psutil」。"""
    try:
        import psutil  # type: ignore

        vm = psutil.virtual_memory()
        return {
            "total": human_bytes(vm.total),
            "available": human_bytes(vm.available),
            "usedPercent": f"{vm.percent:.1f}%",
            "source": "psutil",
        }
    except Exception:
        return None


def disk_info() -> dict | None:
    try:
        anchor = pathlib.Path(__file__).resolve().anchor or os.path.abspath(os.sep)
        usage = shutil.disk_usage(anchor)
        percent = usage.used / usage.total * 100 if usage.total else 0
        return {
            "mount": anchor,
            "total": human_bytes(usage.total),
            "used": human_bytes(usage.used),
            "free": human_bytes(usage.free),
            "usedPercent": f"{percent:.1f}%",
        }
    except Exception:
        return None


@server.method("sys.info")
def info(params: dict) -> dict:
    now = datetime.now().astimezone()
    return {
        "os": {
            "system": platform.system(),
            "release": platform.release(),
            "version": platform.version(),
            "machine": platform.machine(),
            "hostname": socket.gethostname(),
        },
        "python": {
            "version": sys.version.split()[0],
            "executable": sys.executable,
            "pid": os.getpid(),
            "implementation": platform.python_implementation(),
            "defaultEncoding": sys.getdefaultencoding(),
            "filesystemEncoding": sys.getfilesystemencoding(),
        },
        "hardware": {
            "cpuLogical": os.cpu_count() or 0,
            "cpuModel": platform.processor() or "未知",
            "memory": memory_info(),
        },
        "disk": disk_info(),
        "time": {
            "now": now.strftime("%Y-%m-%d %H:%M:%S %z"),
            "timezone": time.tzname[0],
            "epoch": int(now.timestamp()),
        },
    }


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
