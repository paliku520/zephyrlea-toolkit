"""打包后端的统一入口：``backend.exe <入口 id>``。

开发态每个后端是独立脚本（由 Electron 用 .venv 的 Python 拉起）；
打包态全部后端打进同一个 ``backend.exe``，由这里的入口表按注册表 id 分发，
仍然一个工具 = 一个独立子进程，JSON-RPC 协议与生命周期策略保持不变：

    backend.exe system          → system.settings_service
    backend.exe bpm-analyzer    → tools.bpm_analyzer

用法（命令行自检）::

    backend.exe --version
    backend.exe --help
    backend.exe system          # 交互式走 stdio JSON-RPC，一般由主进程拉起
"""

from __future__ import annotations

import importlib
import sys

# 与 src/main/registry.js 的条目 id 一一对应；新增工具时两边同步登记。
ENTRY_MODULES = {
    "system": "system.settings_service",
    "bpm-analyzer": "tools.bpm_analyzer",
    "lrc-srt-editor": "tools.subtitle_editor",
}


def _usage() -> str:
    entries = " | ".join(ENTRY_MODULES)
    return (
        "用法: backend.exe <入口 id>\n"
        f"入口: {entries}\n"
        "选项: --version 打印版本，--help 显示本帮助\n"
    )


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)

    if not args or args[0] in ("-h", "--help"):
        sys.stderr.write(_usage())
        return 0 if args else 2

    if args[0] in ("-V", "--version"):
        from __version__ import APP_NAME, __version__

        sys.stdout.write(f"{APP_NAME} backend {__version__}\n")
        return 0

    entry = args[0]
    module_name = ENTRY_MODULES.get(entry)
    if not module_name:
        sys.stderr.write(f"[backend] 未注册的入口 id: {entry}\n{_usage()}")
        return 2

    # 保持与原脚本一致的 argv 形态，方便模块内需要时自行读取参数
    sys.argv = [entry, *args[1:]]
    try:
        module = importlib.import_module(module_name)
    except Exception as exc:  # 缺依赖或模块缺失时给出可读错误，避免只有 traceback
        sys.stderr.write(f"[backend] 加载入口 {entry}（{module_name}）失败: {exc}\n")
        return 1

    server = getattr(module, "server", None)
    if server is None or not hasattr(server, "serve_forever"):
        sys.stderr.write(f"[backend] 入口 {entry} 未导出可用的 RPC server\n")
        return 1

    return int(server.serve_forever() or 0)


if __name__ == "__main__":
    raise SystemExit(main())
