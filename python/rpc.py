"""JSON-RPC 2.0 over stdio 服务基座。

传输约定（与 Electron 主进程严格一致）：
  * 一行一条 JSON（newline-delimited JSON），UTF-8 编码，不带 BOM。
  * stdout 只输出协议消息；任何日志 / 调试信息一律写 stderr。
  * 支持 request（带 id）与 notification（无 id）、支持批量数组。

用法：
    from rpc import Server, RpcError

    server = Server("my-tool", "0.1.0")

    @server.method("my.method")
    def handler(params: dict) -> dict:
        return {"ok": True}

    if __name__ == "__main__":
        raise SystemExit(server.serve_forever())
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from typing import Any, Callable

from __version__ import __version__ as APP_VERSION
from logger import setup_logger

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603


class RpcError(Exception):
    """可安全回传给前端的业务异常（会变成 JSON-RPC error 对象）。"""

    def __init__(self, message: str, code: int = INTERNAL_ERROR, data: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.data = data


_LOGGER: Any = None


def log(*args: Any) -> None:
    """模块级日志兜底（来源标记为 py:rpc）。

    正常路径下 Server 会用自己的 logger（来源 py:<工具名>），
    这里仅为兼容工具脚本里的临时调用。
    """
    global _LOGGER
    if _LOGGER is None:
        _LOGGER = setup_logger("py:rpc")
    _LOGGER.info(" ".join(str(arg) for arg in args))


def _error(req_id: Any, code: int, message: str, data: Any = None) -> dict:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": error}


def _result(req_id: Any, result: Any) -> dict:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


class Server:
    """一个工具的后端进程 = 一个 Server 实例。"""

    def __init__(self, name: str, version: str = APP_VERSION) -> None:
        self.name = name
        self.version = version
        self._methods: dict[str, Callable[[dict[str, Any]], Any]] = {}
        self._stopping = False

        # 来源标签 py:<工具名>，与主进程的 main / bridge:<id> 一起写同一份文件
        self.log = setup_logger(f"py:{name}")

        # 内置方法，所有工具自动具备
        self._methods["initialize"] = self._initialize
        self._methods["shutdown"] = self._shutdown

    # ------------------------------------------------------------------ 注册

    def method(self, name: str) -> Callable[[Callable[[dict[str, Any]], Any]], Callable[[dict[str, Any]], Any]]:
        """装饰器：把一个函数注册为 JSON-RPC 方法。"""

        def decorator(fn: Callable[[dict[str, Any]], Any]) -> Callable[[dict[str, Any]], Any]:
            if name in self._methods:
                raise RuntimeError(f"方法重复注册: {name}")
            self._methods[name] = fn
            return fn

        return decorator

    def methods(self) -> list[str]:
        return sorted(self._methods)

    # ------------------------------------------------------------ 内置方法

    def _initialize(self, params: dict[str, Any]) -> dict[str, Any]:
        return {
            "name": self.name,
            "version": self.version,
            "protocol": "jsonrpc-2.0",
            "methods": self.methods(),
            "python": sys.version.split()[0],
            "executable": sys.executable,
            "pid": os.getpid(),
        }

    def _shutdown(self, params: dict[str, Any]) -> dict[str, Any]:
        self._stopping = True
        return {"bye": True}

    # -------------------------------------------------------------- 主循环

    def serve_forever(self) -> int:
        self.log.info(
            f"{self.name} v{self.version} 就绪 pid={os.getpid()} "
            f"python={sys.version.split()[0]} 日志={getattr(self.log, 'log_path', '?')}"
        )
        stdin = sys.stdin.buffer
        stdout = sys.stdout.buffer

        try:
            for raw in stdin:
                line = raw.decode("utf-8", "replace").strip()
                if not line:
                    continue

                response = self._dispatch(line)
                if response is not None:
                    payload = json.dumps(response, ensure_ascii=False, separators=(",", ":"))
                    stdout.write(payload.encode("utf-8") + b"\n")
                    stdout.flush()

                if self._stopping:
                    break
        except KeyboardInterrupt:
            self.log.warning("收到 Ctrl+C，准备退出")
        except Exception:
            self.log.exception("主循环异常退出")

        self.log.info(f"{self.name} 已退出")
        return 0

    # -------------------------------------------------------------- 分发

    def _dispatch(self, line: str) -> Any:
        try:
            message = json.loads(line)
        except json.JSONDecodeError as exc:
            return _error(None, PARSE_ERROR, f"JSON 解析失败: {exc.msg}")

        if isinstance(message, list):
            if not message:
                return _error(None, INVALID_REQUEST, "空的批量请求")
            responses = [r for r in (self._handle(item) for item in message) if r is not None]
            return responses or None

        return self._handle(message)

    def _handle(self, message: Any) -> dict | None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
            req_id = message.get("id") if isinstance(message, dict) else None
            return _error(req_id, INVALID_REQUEST, "非法的 JSON-RPC 2.0 请求")

        req_id = message.get("id")
        is_notification = "id" not in message
        method_name = message["method"]

        params = message.get("params")
        if params is None:
            params = {}
        if not isinstance(params, dict):
            return None if is_notification else _error(req_id, INVALID_PARAMS, "params 必须是对象")

        handler = self._methods.get(method_name)
        if handler is None:
            if is_notification:
                return None
            return _error(req_id, METHOD_NOT_FOUND, f"未知方法: {method_name}")

        try:
            result = handler(params)
        except RpcError as exc:
            self.log.warning(f"{method_name} 业务异常: {exc.message}")
            if is_notification:
                return None
            return _error(req_id, exc.code, exc.message, exc.data)
        except Exception:
            self.log.error(f"{method_name} 未捕获异常\n{traceback.format_exc()}")
            if is_notification:
                return None
            return _error(
                req_id,
                INTERNAL_ERROR,
                f"{method_name} 执行失败",
                {"traceback": traceback.format_exc(limit=6)},
            )

        if is_notification:
            return None
        return _result(req_id, result)
