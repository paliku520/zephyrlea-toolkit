"""公共文件访问：打开（校验 / 探测）与导出（原子写入）。

为什么放在 system 下
--------------------
文件对话框由主进程用 Electron 原生 dialog 弹出（模态到窗口、跟随系统主题），
但「这个路径能不能用」「写出去的内容该怎么做才不丢数据」属于后端职责，
所有工具都该走同一段代码，而不是各写一遍。于是这里提供纯函数，
由系统服务（settings_service.py）注册成 ``file.inspect`` / ``file.write``，
页面通过外壳白名单 ``files.*`` 间接调用，工具自己的后端也能直接 import。

约定
----
* 本模块**不弹窗、不读 stdin**，只做文件系统操作，可以被任何后端安全 import。
* 写入一律 **原子化**：同目录临时文件 → fsync → ``os.replace``，
  中途失败不会留下半截文件，也不会把已有文件写坏。
* 只处理 UTF-8 文本；二进制导出（图片、音频）不在这里，免得把编码问题混进来。
"""

from __future__ import annotations

import os
import pathlib
import re
import tempfile
from datetime import datetime

# 文件名里不允许出现的字符（Windows 最严格，按它来）
_BAD_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

_UNITS = ("B", "KB", "MB", "GB", "TB")


def human_size(value: float) -> str:
    """字节数转可读字符串（与系统信息工具同一套口径）。"""
    size = float(value)
    for unit in _UNITS:
        if abs(size) < 1024.0 or unit == _UNITS[-1]:
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} TB"


def safe_name(stem: str, ext: str = ".txt", stamp: bool = True) -> str:
    """把任意标题整理成合法文件名；stamp=True 时带上时间戳，避免覆盖同名文件。"""
    cleaned = _BAD_NAME_CHARS.sub("_", str(stem or "").strip()).strip(" ._") or "export"
    cleaned = cleaned[:80]
    suffix = ext if ext.startswith(".") else f".{ext}"
    if not stamp:
        return f"{cleaned}{suffix}"
    return f"{cleaned}_{datetime.now():%Y%m%d_%H%M%S}{suffix}"


def inspect_path(path: str, extensions: list[str] | None = None) -> dict:
    """描述一个路径是否可用；不抛异常，由调用方看 ok / reason 决定怎么提示。

    返回结构是「已格式化」的：页面直接渲染，不需要再算大小、拆扩展名。
    """
    target = pathlib.Path(str(path or "").strip().strip('"'))
    suffix = target.suffix.lower()
    try:
        # file:// URI：页面可直接塞给 <audio>/<img> 做预览，省得前端自己拼盘符
        url = target.resolve().as_uri()
    except (OSError, ValueError):
        url = None
    info = {
        "ok": False,
        "path": str(target),
        "url": url,
        "name": target.name,
        "dir": str(target.parent),
        "ext": suffix,
        "exists": target.exists(),
        "isFile": target.is_file(),
        "size": 0,
        "sizeText": "—",
        "modifiedAt": None,
        "reason": None,
    }

    if not str(path or "").strip():
        info["reason"] = "没有拿到路径"
        return info
    if not info["exists"]:
        info["reason"] = "文件不存在"
        return info
    if not info["isFile"]:
        info["reason"] = "这是一个目录，不是文件"
        return info

    try:
        stat = target.stat()
    except OSError as exc:
        info["reason"] = f"读不到文件信息：{exc}"
        return info

    info["size"] = stat.st_size
    info["sizeText"] = human_size(stat.st_size)
    info["modifiedAt"] = datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")

    if extensions:
        allowed = {item.lower() if item.startswith(".") else f".{item.lower()}" for item in extensions}
        if suffix not in allowed:
            pretty = " / ".join(sorted(item.lstrip(".").upper() for item in allowed))
            info["reason"] = f"扩展名 {suffix or '（无）'} 不在允许范围（{pretty}）"
            return info

    info["ok"] = True
    return info


def write_text(path: str, content: str, append: bool = False) -> dict:
    """把文本原子地写到 path，必要时创建父目录。返回写入结果（含格式化后的体积）。"""
    target = pathlib.Path(str(path or "").strip().strip('"'))
    if not target.name:
        raise ValueError("路径缺少文件名")
    if not isinstance(content, str):
        raise ValueError("content 必须是字符串")

    payload = content.encode("utf-8")
    target.parent.mkdir(parents=True, exist_ok=True)
    overwrote = target.exists()

    if append and overwrote:
        with open(target, "ab") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        total = target.stat().st_size
    else:
        # 同目录临时文件 → fsync → 原子替换；中途失败原文件保持不变
        handle = tempfile.NamedTemporaryFile(
            mode="wb",
            dir=str(target.parent),
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        )
        tmp_name = handle.name
        try:
            with handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        total = len(payload)

    return {
        "path": str(target),
        "name": target.name,
        "dir": str(target.parent),
        "bytes": total,
        "bytesText": human_size(total),
        "overwrote": overwrote,
        "writtenAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
