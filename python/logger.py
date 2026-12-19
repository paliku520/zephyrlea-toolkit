"""可复用的日志初始化。

设计要点
--------
1. **一次启动 = 一个日志文件**
   文件名为 ``logs/app-YYYYMMDD-HHMMSS.log``。主进程（Electron）启动时创建，
   并通过环境变量 ``ZEPHYR_LOG_FILE`` 下发给所有工具进程，因此多个 Python
   子进程写的是同一份文件（全局共享一份，行首有来源标签可区分）。
   单独运行脚本（如 ``npm run selftest``、直接 ``python xxx.py``）时，
   logger 会自己按当前时间生成文件名，历史日志不会被覆盖。

2. **来源标注**
   每条日志都带 ``source`` 字段：
     ``main``             Electron 主进程
     ``bridge:<tool-id>`` 主进程侧的工具进程管理
     ``py:<tool-id>``    Python 工具进程
     ``py:rpc``          RPC 基座自身的日志
   第一时间就能判断这条日志是哪一层、哪个工具产生的。

3. **格式统一**
   ``[时:分:秒][来源][等级] 消息``，例如::

       [11:19:10][py:bpm-analyzer][INFO] bpm-analyzer v0.1.0 就绪 pid=10308

   日期由日志文件名承担，行内只保留时分秒；多行内容（traceback）续行缩进对齐。

4. **绝不写 stdout**
   stdout 是 JSON-RPC 协议通道，日志只走 stderr 与文件，否则会污染协议流。

5. **追加而非重写**
   文件以 ``O_APPEND`` 单次写入，多个进程并发写不会互相覆盖，
   也不会把已写入的行截断（单行一次 write 调用，行内不会交错）。

用法
----
    from logger import setup_logger

    log = setup_logger("py:my-tool")
    log.info("服务已就绪 (pid=%s)", os.getpid())
    log.warning("降级：未安装 psutil")
    try:
        ...
    except Exception:
        log.exception("处理失败")   # 自动附带 traceback

环境变量
--------
    ZEPHYR_LOG_FILE    指定日志文件（主进程下发，优先级最高）
    ZEPHYR_LOG_DIR     日志目录（默认 <项目根>/logs）
    ZEPHYR_LOG_LEVEL   DEBUG / INFO / WARNING / ERROR（默认 INFO）
    NO_COLOR           设置后控制台不再上色
"""

from __future__ import annotations

import logging
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Iterable

from paths import app_root

LOG_DIR_ENV = "ZEPHYR_LOG_DIR"
LOG_FILE_ENV = "ZEPHYR_LOG_FILE"
LOG_LEVEL_ENV = "ZEPHYR_LOG_LEVEL"

# 开发态 = <项目根>/logs；打包态 = <安装目录>/logs（见 paths.py）
DEFAULT_LOG_DIR = app_root() / "logs"

_RESET = "\x1b[0m"
_LEVEL_COLORS = {
    "DEBUG": "\x1b[38;5;244m",
    "INFO": "\x1b[38;5;39m",
    "WARNING": "\x1b[38;5;214m",
    "ERROR": "\x1b[38;5;203m",
    "CRITICAL": "\x1b[1;38;5;203m",
}


# --------------------------------------------------------------------- 路径工具


def ensure_log_dir(log_dir: str | Path | None = None) -> Path:
    """确保日志目录存在（递归创建），返回该目录。"""
    directory = Path(log_dir or os.environ.get(LOG_DIR_ENV) or DEFAULT_LOG_DIR)
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def new_log_path(log_dir: str | Path | None = None, prefix: str = "app") -> Path:
    """生成带秒级时间戳的日志文件名；同一秒内多次启动自动加序号。"""
    directory = ensure_log_dir(log_dir)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    candidate = directory / f"{prefix}-{stamp}.log"
    index = 1
    while candidate.exists():
        candidate = directory / f"{prefix}-{stamp}-{index}.log"
        index += 1
    return candidate


def get_shared_log_path() -> Path:
    """当前应当写入的日志文件（环境变量优先，否则新建时间戳文件）。"""
    explicit = os.environ.get(LOG_FILE_ENV)
    return Path(explicit) if explicit else new_log_path()


# ------------------------------------------------------------------- 格式化


def _supports_color() -> bool:
    if os.environ.get("NO_COLOR") is not None:
        return False
    if os.environ.get("TERM") == "dumb":
        return False
    try:
        return bool(sys.stderr.isatty())
    except Exception:
        return False


class _SourceFilter(logging.Filter):
    """把来源标签写进 LogRecord，供格式化器输出。"""

    def __init__(self, source: str) -> None:
        super().__init__()
        self.source = source

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003
        if not getattr(record, "source", None):
            record.source = self.source
        return True


class _LineFormatter(logging.Formatter):
    """统一格式：[时:分:秒][来源][等级] 消息；续行自动缩进对齐。"""

    def __init__(self, *, color: bool = False) -> None:
        super().__init__()
        self.color = color

    def format(self, record: logging.LogRecord) -> str:
        stamp = datetime.fromtimestamp(record.created).strftime("%H:%M:%S")
        level = record.levelname
        source = getattr(record, "source", "py")

        level_out = f"{_LEVEL_COLORS.get(level, '')}{level}{_RESET}" if self.color else level
        head = f"[{stamp}][{source}][{level_out}] "

        message = record.getMessage()
        if record.exc_info:
            message = message + "\n" + self.formatException(record.exc_info)

        lines = message.splitlines() or [""]
        out = [head + lines[0]]
        out.extend("    " + line for line in lines[1:])
        return "\n".join(out)


# --------------------------------------------------------------------- 处理器


class _AppendFileHandler(logging.Handler):
    """以 O_APPEND 一次性写入一行，避免多进程互相覆盖或截断已有内容。"""

    def __init__(self, path: str | Path) -> None:
        super().__init__()
        self.path = Path(path)

    def emit(self, record: logging.LogRecord) -> None:
        try:
            data = (self.format(record) + "\n").encode("utf-8", "replace")
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
            try:
                view = memoryview(data)
                while view:
                    written = os.write(fd, view)
                    view = view[written:]
            finally:
                os.close(fd)
        except Exception:
            self.handleError(record)


# ------------------------------------------------------------------- 初始化


def _resolve_level(level: str | int | None) -> int:
    if isinstance(level, int):
        return level
    name = (level or os.environ.get(LOG_LEVEL_ENV) or "INFO").upper()
    return getattr(logging, name, logging.INFO)


def setup_logger(
    source: str = "py",
    *,
    log_file: str | Path | None = None,
    log_dir: str | Path | None = None,
    level: str | int | None = None,
    console: bool = True,
) -> logging.Logger:
    """初始化并返回一个带「文件 + 控制台」双输出的 logger。

    可重复调用：重复初始化不会叠加 handler，只会替换为新配置。
    """
    logger = logging.getLogger(f"zephyrlea.{source}")
    logger.setLevel(_resolve_level(level))
    logger.propagate = False

    for existing in list(logger.filters):
        logger.removeFilter(existing)
    logger.addFilter(_SourceFilter(source))

    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass

    target = Path(log_file) if log_file else get_shared_log_path()
    ensure_log_dir(target.parent)

    file_handler = _AppendFileHandler(target)
    file_handler.setFormatter(_LineFormatter())
    logger.addHandler(file_handler)

    if console:
        stream_handler = logging.StreamHandler(stream=sys.stderr)
        stream_handler.setFormatter(_LineFormatter(color=_supports_color()))
        logger.addHandler(stream_handler)

    # 供调用方/诊断读取（例如把"日志写在哪儿"回报给终端）
    logger.log_path = target  # type: ignore[attr-defined]
    return logger


def log_environment(source: str = "py") -> Iterable[str]:
    """返回一组便于排查的运行时信息，调用方可按需写日志。"""
    return (
        f"python={sys.version.split()[0]}",
        f"executable={sys.executable}",
        f"pid={os.getpid()}",
        f"encoding={sys.getdefaultencoding()}/{sys.getfilesystemencoding()}",
    )
