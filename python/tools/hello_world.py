"""Hello World —— 最小闭环示例。

演示：前端 → 主进程 → 本进程；返回值里带上 pid 与 Python 版本，
方便肉眼确认"这次问候确实来自后端进程"。
"""

from __future__ import annotations

import os
import pathlib
import sys
from datetime import datetime

# 允许从 python/ 目录导入 rpc 基座
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from rpc import RpcError, Server  # noqa: E402

server = Server("hello-world", "0.1.0")


@server.method("hello.greet")
def greet(params: dict) -> dict:
    name = params.get("name", "")
    if not isinstance(name, str):
        raise RpcError("name 必须是字符串", -32602)

    name = name.strip() or "World"
    return {
        "message": f"你好，{name}！这条消息由 Python {sys.version.split()[0]} 生成。",
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "pid": os.getpid(),
        "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }


@server.method("hello.echo")
def echo(params: dict) -> dict:
    return {"echo": params.get("text", ""), "length": len(str(params.get("text", "")))}


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
