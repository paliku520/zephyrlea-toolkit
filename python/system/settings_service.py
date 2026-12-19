"""系统服务：设置持久化 + 运行时探测 + 文件访问。

它是注册表里 kind='service' 的常驻进程，不进侧边栏，但所有页面都能调用。

约定
----
* 配置文件固定在 ``<项目根>/data/setting.json``（文件名按用户要求是单数 setting）。
* 写入**原子化**：先写 ``setting.json.tmp`` → fsync → ``os.replace`` 覆盖，
  避免写一半断电/崩溃导致配置损坏。
* 读取时与 ``DEFAULTS`` 深合并，旧版本配置缺字段会自动补全，不会因为少一个键报错。
* 写入前做**字段白名单 + 类型校验**：未知键丢弃、非法值回退默认，
  防止前端笔误把配置文件写成任意结构。

方法
----
    settings.get      → {path, dataDir, exists, corrupt, modifiedAt, data}
    settings.set      → {patch: {...}} 或 {path: "appearance.theme", value: "light"}
    settings.reset    → 恢复默认并落盘
    runtime.info      → Python 解释器、venv 判定、数据目录、配置路径与文件状态
    file.inspect      → {path, extensions?} 校验路径是否可打开，返回已格式化的文件信息
    file.write        → {path, content, append?} 原子写入 UTF-8 文本（导出用）
    logs.stats        → 日志目录的文件数/占用统计（标出当前会话日志）
    logs.clean        → 清理历史日志文件，保留当前会话正在写入的那份

文件相关的实现全部在 ``file_io.py``（与本文件同目录的公共模块），这里只做参数
校验与注册，方便其它工具后端直接 import 复用同一段逻辑。
"""

from __future__ import annotations

import json
import os
import pathlib
import platform
import sys
from datetime import datetime

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import file_io  # noqa: E402

from __version__ import APP_NAME, __version__ as APP_VERSION  # noqa: E402
from logger import LOG_DIR_ENV, LOG_FILE_ENV  # noqa: E402
from paths import app_root  # noqa: E402
from rpc import RpcError, Server  # noqa: E402

SERVER_NAME = "system"

# 开发态 = 项目根；打包态 = 安装目录（backend.exe 旁，data/ 与 logs/ 同在这里）
PROJECT_ROOT = app_root()
DATA_DIR = PROJECT_ROOT / "data"
SETTINGS_PATH = DATA_DIR / "setting.json"

THEMES = ("dark", "light", "system")

# 后端进程空闲释放的档位（分钟）：0 = 每次调用结束立即释放
IDLE_RELEASE_CHOICES = (0, 1, 5, 15, 30)
WIDTH_MIN, WIDTH_MAX = 900, 3840
HEIGHT_MIN, HEIGHT_MAX = 600, 2160

DEFAULTS: dict = {
    "version": 1,
    "appearance": {
        "theme": "dark",
    },
    "startup": {
        "rememberWindow": True,
        "singleInstance": True,
        "restoreLastPage": False,
        "lastPage": "home",
        "window": {"width": 1180, "height": 780, "x": None, "y": None},
    },
    "runtime": {
        "idleReleaseMinutes": 5,
    },
}

server = Server(SERVER_NAME)
log = server.log


# ------------------------------------------------------------------ 工具函数


def deep_merge(base: dict, patch: dict) -> dict:
    """递归合并：dict 逐层合并，其它类型（含 list）整体替换。"""
    result = dict(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _as_bool(value, key: str):
    if isinstance(value, bool):
        return value
    raise RpcError(f"{key} 必须是布尔值", -32602)


def _as_int(value, key: str, low: int, high: int):
    if isinstance(value, bool) or not isinstance(value, int):
        raise RpcError(f"{key} 必须是整数", -32602)
    return int(_clamp(value, low, high))


def sanitize_patch(patch: dict) -> dict:
    """白名单校验：只放行已知字段，非法值直接报错而不是静默写坏文件。"""
    if not isinstance(patch, dict):
        raise RpcError("patch 必须是对象", -32602)

    clean: dict = {}

    appearance = patch.get("appearance")
    if appearance is not None:
        if not isinstance(appearance, dict):
            raise RpcError("appearance 必须是对象", -32602)
        block: dict = {}
        if "theme" in appearance:
            theme = appearance["theme"]
            if theme not in THEMES:
                raise RpcError(f"appearance.theme 只能是 {'/'.join(THEMES)}", -32602)
            block["theme"] = theme
        clean["appearance"] = block

    startup = patch.get("startup")
    if startup is not None:
        if not isinstance(startup, dict):
            raise RpcError("startup 必须是对象", -32602)
        block = {}
        for key in ("rememberWindow", "singleInstance", "restoreLastPage"):
            if key in startup:
                block[key] = _as_bool(startup[key], f"startup.{key}")
        if "lastPage" in startup:
            last_page = startup["lastPage"]
            if not isinstance(last_page, str) or not last_page.strip():
                raise RpcError("startup.lastPage 必须是非空字符串", -32602)
            block["lastPage"] = last_page.strip()[:64]
        if "window" in startup:
            window = startup["window"]
            if not isinstance(window, dict):
                raise RpcError("startup.window 必须是对象", -32602)
            geom: dict = {}
            if "width" in window:
                geom["width"] = _as_int(window["width"], "startup.window.width", WIDTH_MIN, WIDTH_MAX)
            if "height" in window:
                geom["height"] = _as_int(window["height"], "startup.window.height", HEIGHT_MIN, HEIGHT_MAX)
            for axis in ("x", "y"):
                if axis in window:
                    value = window[axis]
                    if value is not None and (isinstance(value, bool) or not isinstance(value, int)):
                        raise RpcError(f"startup.window.{axis} 必须是整数或 null", -32602)
                    geom[axis] = value
            block["window"] = geom
        clean["startup"] = block

    runtime = patch.get("runtime")
    if runtime is not None:
        if not isinstance(runtime, dict):
            raise RpcError("runtime 必须是对象", -32602)
        block = {}
        if "idleReleaseMinutes" in runtime:
            minutes = runtime["idleReleaseMinutes"]
            if isinstance(minutes, bool) or not isinstance(minutes, int):
                raise RpcError("runtime.idleReleaseMinutes 必须是整数", -32602)
            if minutes not in IDLE_RELEASE_CHOICES:
                allowed = "/".join(str(item) for item in IDLE_RELEASE_CHOICES)
                raise RpcError(f"runtime.idleReleaseMinutes 只能是 {allowed}", -32602)
            block["idleReleaseMinutes"] = minutes
        clean["runtime"] = block

    return clean


# ------------------------------------------------------------------ 读写实现


def prune(data: dict, template: dict) -> dict:
    """按模板结构裁剪：丢弃模板里没有的键（如旧版本的 debug 段）。"""
    result: dict = {}
    for key, default in template.items():
        if isinstance(default, dict):
            raw = data.get(key)
            result[key] = prune(raw if isinstance(raw, dict) else {}, default)
        else:
            result[key] = data.get(key, default)
    return result


def ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def read_settings() -> tuple[dict, bool, str | None]:
    """返回 (合并后的配置, 文件是否存在, 损坏说明)。"""
    if not SETTINGS_PATH.exists():
        return deep_merge(DEFAULTS, {}), False, None

    try:
        raw = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        log.warning(f"配置文件读取失败，暂用默认值: {exc}")
        return deep_merge(DEFAULTS, {}), True, str(exc)

    if not isinstance(raw, dict):
        log.warning("配置文件顶层不是对象，暂用默认值")
        return deep_merge(DEFAULTS, {}), True, "顶层不是 JSON 对象"

    return prune(deep_merge(DEFAULTS, raw), DEFAULTS), True, None


def write_settings(data: dict) -> str:
    """原子写：tmp → fsync → replace。返回写入时间。"""
    ensure_data_dir()
    tmp_path = SETTINGS_PATH.with_name(SETTINGS_PATH.name + ".tmp")
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"

    with open(tmp_path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())

    os.replace(tmp_path, SETTINGS_PATH)
    saved_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    log.info(f"配置已写入 {SETTINGS_PATH}（{len(payload)} 字节）")
    return saved_at


def file_meta() -> dict:
    if not SETTINGS_PATH.exists():
        return {"exists": False, "size": 0, "modifiedAt": None}
    stat = SETTINGS_PATH.stat()
    return {
        "exists": True,
        "size": stat.st_size,
        "modifiedAt": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
    }


# --------------------------------------------------------------------- 方法


@server.method("settings.get")
def settings_get(params: dict) -> dict:
    data, exists, corrupt = read_settings()
    return {
        "path": str(SETTINGS_PATH),
        "dataDir": str(DATA_DIR),
        "exists": exists,
        "corrupt": corrupt,
        "file": file_meta(),
        "data": data,
        "defaults": DEFAULTS,
    }


@server.method("settings.set")
def settings_set(params: dict) -> dict:
    patch = params.get("patch")
    if patch is None and "path" in params:
        # 便捷写法：{path: "appearance.theme", value: "light"}
        dotted = params.get("path")
        if not isinstance(dotted, str) or "." not in dotted:
            raise RpcError("path 需形如 appearance.theme", -32602)
        head, _, tail = dotted.partition(".")
        patch = {head: {tail: params.get("value")}}

    clean = sanitize_patch(patch or {})
    if not clean:
        raise RpcError("patch 为空或没有任何可识别字段", -32602)

    current, _, _ = read_settings()
    updated = prune(deep_merge(current, clean), DEFAULTS)
    saved_at = write_settings(updated)

    return {
        "data": updated,
        "savedAt": saved_at,
        "path": str(SETTINGS_PATH),
        "changed": clean,
    }


@server.method("settings.reset")
def settings_reset(params: dict) -> dict:
    saved_at = write_settings(DEFAULTS)
    return {"data": DEFAULTS, "savedAt": saved_at, "path": str(SETTINGS_PATH)}


@server.method("runtime.info")
def runtime_info(params: dict) -> dict:
    is_venv = sys.prefix != getattr(sys, "base_prefix", sys.prefix)
    return {
        "app": {
            "name": APP_NAME,
            "version": APP_VERSION,
            "pid": os.getpid(),
        },
        "python": {
            "version": ".".join(str(part) for part in sys.version_info[:3]),
            "implementation": platform.python_implementation(),
            "executable": sys.executable,
            "prefix": sys.prefix,
            "basePrefix": getattr(sys, "base_prefix", sys.prefix),
            "isVenv": is_venv,
            "venvName": pathlib.Path(sys.prefix).name if is_venv else None,
            "pid": os.getpid(),
            "encoding": sys.getfilesystemencoding(),
        },
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
        },
        "paths": {
            "projectRoot": str(PROJECT_ROOT),
            "dataDir": str(DATA_DIR),
            "settingFile": str(SETTINGS_PATH),
            "dataDirExists": DATA_DIR.exists(),
        },
        "settings": file_meta(),
    }


# ---------------------------------------------------------------- 文件访问


@server.method("file.inspect")
def file_inspect(params: dict) -> dict:
    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)

    extensions = params.get("extensions")
    if extensions is not None and not isinstance(extensions, list):
        raise RpcError("extensions 必须是数组（如 ['mp3', '.wav']）", -32602)

    info = file_io.inspect_path(raw_path, [str(item) for item in extensions] if extensions else None)
    level = "info" if info["ok"] else "warning"
    getattr(log, level)(f"文件校验 {info['path']} → {'可用' if info['ok'] else info['reason']}")
    return info


@server.method("file.write")
def file_write(params: dict) -> dict:
    raw_path = params.get("path")
    content = params.get("content")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)
    if not isinstance(content, str):
        raise RpcError("content 必须是字符串", -32602)

    try:
        result = file_io.write_text(raw_path, content, bool(params.get("append")))
    except (OSError, ValueError) as exc:
        raise RpcError(f"写入失败：{exc}", -32603) from exc

    log.info(f"文件已写入 {result['path']}（{result['bytesText']}）")
    return result


# ---------------------------------------------------------------- 日志清理


def _log_dir() -> pathlib.Path:
    """日志目录：与 python/logger.py 同口径（ZEPHYR_LOG_DIR 优先，默认 <项目根>/logs）。"""
    raw = os.environ.get(LOG_DIR_ENV)
    return pathlib.Path(raw) if raw else PROJECT_ROOT / "logs"


def _current_log_file() -> pathlib.Path | None:
    """本次启动正在写入的日志文件（主进程经 ZEPHYR_LOG_FILE 下发），清理时必须保留。"""
    raw = os.environ.get(LOG_FILE_ENV)
    return pathlib.Path(raw) if raw else None


@server.method("logs.stats")
def logs_stats(params: dict) -> dict:
    return file_io.log_stats(_log_dir(), _current_log_file())


@server.method("logs.clean")
def logs_clean(params: dict) -> dict:
    result = file_io.clean_logs(_log_dir(), _current_log_file())
    kept_note = f"，保留当前日志 {result['kept']}" if result.get("kept") else ""
    log.info(f"日志清理完成：删除 {result['removed']} 个历史文件，释放 {result['freedText']}{kept_note}")
    if result["failed"]:
        names = "、".join(item["name"] for item in result["failed"][:5])
        log.warning(f"有 {len(result['failed'])} 个日志文件未能删除：{names}")
    return result


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
