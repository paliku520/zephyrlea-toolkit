"""歌词 / 字幕编辑器（.lrc / .srt）—— 解析、校验、时间偏移、格式互转与序列化全部在 Python 侧完成。

前端只负责渲染条目列表、把用户输入原样送回；本文件不弹窗、不写盘：
* 保存位置由外壳的 ``files.saveAs`` 弹原生对话框，写入由 ``files.write``（系统服务）完成；
* 时间文本（如 00:12.34 / 00:00:12,340）的统一解析与格式化只在 ``_parse_time_ms`` / ``_fmt_*`` 里；
* 每次编辑都重新评估全篇，返回规范化条目、校验问题（error / warning）与统计。

格式约定（标准档）
------------------
* LRC：元数据标签 ``[ti:][ar:][al:][by:][offset:]`` 等、``[mm:ss.xx]`` 行时间戳、一行多时间戳、
  同一时间戳的多行合并为一条的多行文本（翻译行）；读取兼容 UTF-8(BOM) / UTF-16 / GB18030、CRLF；
* SRT：序号 + ``hh:mm:ss,mmm --> hh:mm:ss,mmm`` + 多行文本；读取容忍缺序号、点号毫秒与 BOM；
* 写出一律 UTF-8（无 BOM）、CRLF 换行；LRC 默认 ``.xx``（厘秒）精度，出现毫秒级数值时整篇改用 ``.xxx``。

只使用标准库，不新增 pip 依赖。
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "system"))

import file_io  # noqa: E402
from paths import app_root  # noqa: E402
from rpc import RpcError, Server  # noqa: E402

server = Server("lrc-srt-editor")

FORMATS = ("lrc", "srt")
DOC_EXTENSIONS = (".lrc", ".srt")
AUDIO_EXTENSIONS = (".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".aiff", ".aif")

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_DRAFT_BYTES = 2 * 1024 * 1024
DRAFT_RELATIVE = ("data", "drafts", "lrc-srt-editor.json")
MAX_CUES = 10000
MAX_META_ROWS = 200
DEFAULT_LAST_CUE_MS = 5000
DEFAULT_NEW_CUE_MS = 3000
DEFAULT_APPEND_GAP_MS = 2000
MAX_TIME_MS = 360_000_000  # 100 小时
SHIFT_LIMIT_MS = 24 * 60 * 60 * 1000

_TIME_RE = re.compile(r"^\s*(?:(\d+):)?(\d+):(\d{1,2})(?:[.,](\d{1,3}))?\s*$")
_META_LINE_RE = re.compile(r"^\[([A-Za-z][A-Za-z0-9_-]*):(.*)\]\s*$")
_META_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")
_OFFSET_VALUE_RE = re.compile(r"^[+-]?\d+$")
_SRT_TIMELINE_RE = re.compile(
    r"^(?P<start>\d{1,3}:\d{1,2}(?::\d{1,2})?[.,]\d{1,3})\s*-->\s*"
    r"(?P<end>\d{1,3}:\d{1,2}(?::\d{1,2})?[.,]\d{1,3})(?:\s+.*)?$"
)
_INVALID_NAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
MAX_NAME_CHARS = 200


# ------------------------------------------------------------------ 时间格式


def _parse_time_ms(raw: str) -> int | None:
    """把 ``mm:ss.xx`` / ``hh:mm:ss,mmm``（也容忍点号与缺省小数）解析为毫秒；无法识别返回 None。"""
    if not isinstance(raw, str):
        return None
    match = _TIME_RE.match(raw)
    if not match:
        return None
    hours_part, minutes_part, seconds_part, fraction_part = match.groups()
    minutes = int(minutes_part)
    seconds = int(seconds_part)
    if seconds >= 60:
        return None
    if hours_part is not None:
        if minutes >= 60:
            return None
        hours = int(hours_part)
    else:
        hours = 0
    total_ms = ((hours * 60 + minutes) * 60 + seconds) * 1000
    if fraction_part:
        total_ms += int(fraction_part.ljust(3, "0"))
    return total_ms


def _fmt_lrc(ms: int, digits: int) -> str:
    """LRC 时间戳：``mm:ss.xx``（digits=2）或 ``mm:ss.xxx``（digits=3）。"""
    value = max(0, int(ms))
    if digits == 2:
        centis = (value + 5) // 10
        minutes, rem = divmod(centis, 6000)
        seconds, fraction = divmod(rem, 100)
        return f"{minutes:02d}:{seconds:02d}.{fraction:02d}"
    minutes, rem = divmod(value, 60000)
    seconds, millis = divmod(rem, 1000)
    return f"{minutes:02d}:{seconds:02d}.{millis:03d}"


def _fmt_srt(ms: int) -> str:
    value = max(0, int(ms))
    hours, rem = divmod(value, 3600000)
    minutes, rem = divmod(rem, 60000)
    seconds, millis = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def _fmt_clock(ms: int) -> str:
    """给提示文案用的紧凑时间：``m:ss`` / ``h:mm:ss``。"""
    total = max(0, int(ms)) // 1000
    hours, rem = divmod(total, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{seconds:02d}"
    return f"{minutes}:{seconds:02d}"


def _lrc_digits(numbers: list[int]) -> int:
    """整篇都是 10ms 的整数倍时用标准两位小数，否则（毫秒级数值）统一用三位。"""
    return 2 if all(number % 10 == 0 for number in numbers) else 3


# ------------------------------------------------------------------ 参数与分组校验


def _doc_parts(doc: dict) -> tuple[str, list[dict], list[dict]]:
    if not isinstance(doc, dict):
        raise RpcError("doc 必须是对象", -32602)
    fmt = str(doc.get("format") or "").strip().lower()
    if fmt not in FORMATS:
        raise RpcError("format 只能是 lrc 或 srt", -32602)
    meta = doc.get("meta") or []
    cues = doc.get("cues") or []
    if not isinstance(meta, list) or not isinstance(cues, list):
        raise RpcError("doc.meta 与 doc.cues 必须是数组", -32602)
    if len(meta) > MAX_META_ROWS:
        raise RpcError(f"元数据标签过多（上限 {MAX_META_ROWS} 个）", -32602)
    if len(cues) > MAX_CUES:
        raise RpcError(f"条目过多（共 {len(cues)} 条，上限 {MAX_CUES} 条）", -32602)
    for row in meta:
        if not isinstance(row, dict):
            raise RpcError("doc.meta 的每一项必须是对象", -32602)
    for row in cues:
        if not isinstance(row, dict):
            raise RpcError("doc.cues 的每一项必须是对象", -32602)
    return fmt, meta, cues


def _audio_ms(params: dict) -> int | None:
    raw = params.get("audioDurationMs")
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        return None
    try:
        value = int(round(float(raw)))
    except (TypeError, ValueError):
        return None
    if value <= 0 or value > MAX_TIME_MS * 2:
        return None
    return value


def _index_of(params: dict, length: int) -> int:
    raw = params.get("index")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise RpcError("index 必须是整数", -32602)
    if float(raw) != int(raw):
        raise RpcError("index 必须是整数", -32602)
    index = int(raw)
    if index < 0 or index >= length:
        raise RpcError("条目序号超出范围", -32602)
    return index


def _scan_cues(fmt: str, cues_raw: list[dict]) -> list[dict]:
    """只做「从文本时间解析出毫秒」，不抛异常：无法识别的保留原文（startMs / endMs 为 None）。"""
    items: list[dict] = []
    for row in cues_raw:
        start_raw = "" if row.get("startText") is None else str(row.get("startText"))
        end_raw = "" if row.get("endText") is None else str(row.get("endText"))
        text = "" if row.get("text") is None else str(row.get("text"))
        items.append(
            {
                "startRaw": start_raw,
                "endRaw": end_raw,
                "startMs": _parse_time_ms(start_raw) if start_raw.strip() else None,
                "endMs": _parse_time_ms(end_raw) if (fmt == "srt" and end_raw.strip()) else None,
                "text": text,
            }
        )
    return items


def _payload_from_items(fmt: str, meta: list[dict], items: list[dict]) -> dict:
    """把内部条目（毫秒 + 原文兜底）整理成可交给 `_evaluate` 的 doc：有效时间统一格式化。"""
    numbers: list[int] = []
    for item in items:
        if item.get("startMs") is not None:
            numbers.append(int(item["startMs"]))
        if fmt == "srt" and item.get("endMs") is not None:
            numbers.append(int(item["endMs"]))
    digits = _lrc_digits(numbers)
    cues: list[dict] = []
    for item in items:
        start_ms = item.get("startMs")
        end_ms = item.get("endMs") if fmt == "srt" else None
        if start_ms is not None:
            start_text = _fmt_lrc(start_ms, digits) if fmt == "lrc" else _fmt_srt(start_ms)
        else:
            start_text = str(item.get("startRaw") or "").strip()
        if fmt == "srt":
            end_text = _fmt_srt(end_ms) if end_ms is not None else str(item.get("endRaw") or "").strip()
        else:
            end_text = ""
        cues.append(
            {
                "startText": start_text,
                "endText": end_text,
                "text": str(item.get("text") or ""),
            }
        )
    return {"format": fmt, "meta": [dict(row) for row in meta], "cues": cues}


def _doc_from_cues_ms(fmt: str, meta: list[dict], cues_ms: list[dict]) -> dict:
    items = [
        {
            "startMs": int(cue["startMs"]),
            "endMs": int(cue["endMs"]) if (fmt == "srt" and cue.get("endMs") is not None) else None,
            "startRaw": "",
            "endRaw": "",
            "text": cue.get("text") or "",
        }
        for cue in cues_ms
    ]
    return _payload_from_items(fmt, meta, items)


def _clean_text(text: str, fmt: str) -> tuple[str, bool]:
    """统一换行、去掉行尾空白与首尾空行；SRT 去掉内部空行并告知调用方（空行会截断字幕块）。"""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and lines[0] == "":
        lines.pop(0)
    while lines and lines[-1] == "":
        lines.pop()
    dropped = False
    if fmt == "srt":
        kept: list[str] = []
        for line in lines:
            if line == "":
                dropped = True
                continue
            kept.append(line)
        lines = kept
    return "\n".join(lines), dropped


def _tally_stats(doc: dict, issues: list[dict]) -> dict:
    fmt = doc["format"]
    cues = doc["cues"]
    first_text = next((cue["startText"] for cue in cues if cue.get("startMs") is not None), "")
    last_text = ""
    for cue in reversed(cues):
        if cue.get("startMs") is None:
            continue
        if fmt == "srt" and cue.get("endMs") is not None:
            last_text = cue["endText"]
        else:
            last_text = cue["startText"]
        break
    return {
        "count": len(cues),
        "firstText": first_text,
        "lastText": last_text,
        "errorCount": sum(1 for item in issues if item["level"] == "error"),
        "warningCount": sum(1 for item in issues if item["level"] == "warning"),
    }


# ------------------------------------------------------------------ 评估（规范化 + 校验）


def _evaluate(doc: dict, audio_ms: int | None = None) -> dict:
    """解析条目时间、清洗文本、格式化时间并产出全部校验问题；不抛业务异常。"""
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    scanned = _scan_cues(fmt, cues_raw)
    issues: list[dict] = []

    def add(
        level: str,
        scope: str,
        message: str,
        cue_index: int | None = None,
        meta_index: int | None = None,
    ) -> None:
        issues.append(
            {
                "level": level,
                "scope": scope,
                "message": message,
                "cueIndex": cue_index,
                "metaIndex": meta_index,
            }
        )

    # ---- 元数据（只有 LRC 写进文件，也只在校验 LRC 时检查） ----
    meta_out: list[dict] = []
    for row in meta_raw:
        key = str(row.get("key") or "").strip()
        value = str(row.get("value") or "").strip()
        if not key and not value:
            continue
        meta_out.append({"key": key, "value": value})
        if fmt != "lrc":
            continue
        index = len(meta_out) - 1
        if not key:
            add("error", "meta", f"元数据第 {index + 1} 项：标签名不能为空", meta_index=index)
        elif not _META_KEY_RE.match(key):
            add(
                "error",
                "meta",
                f"元数据标签名「{key}」不合法：需以字母开头，只含字母、数字、下划线或连字符",
                meta_index=index,
            )
        elif key.lower() == "offset" and not _OFFSET_VALUE_RE.match(value):
            add("error", "meta", "offset 标签的值必须是整数毫秒（如 +500 或 -300）", meta_index=index)

    # ---- 文本清洗 + 数值汇总（决定 LRC 用两位还是三位小数） ----
    numbers: list[int] = []
    for i, item in enumerate(scanned):
        cleaned, dropped = _clean_text(item["text"], fmt)
        item["text"] = cleaned
        if dropped:
            add("warning", "cue", f"第 {i + 1} 条：文本里的空行已忽略（空行会截断 SRT 字幕块）", cue_index=i)
        if item["startMs"] is not None:
            numbers.append(item["startMs"])
        if fmt == "srt" and item["endMs"] is not None:
            numbers.append(item["endMs"])
    digits = _lrc_digits(numbers)

    # ---- 规范化条目 ----
    out_cues: list[dict] = []
    for item in scanned:
        start_ms = item["startMs"]
        end_ms = item["endMs"] if fmt == "srt" else None
        if start_ms is not None:
            start_text = _fmt_lrc(start_ms, digits) if fmt == "lrc" else _fmt_srt(start_ms)
        else:
            start_text = item["startRaw"].strip()
        if fmt == "srt":
            end_text = _fmt_srt(end_ms) if end_ms is not None else item["endRaw"].strip()
        else:
            end_text = ""
        duration_ms: int | None = None
        duration_text = ""
        if fmt == "srt" and start_ms is not None and end_ms is not None and end_ms > start_ms:
            duration_ms = end_ms - start_ms
            duration_text = f"{duration_ms / 1000:.2f} s"
        out_cues.append(
            {
                "startMs": start_ms,
                "endMs": end_ms,
                "startText": start_text,
                "endText": end_text,
                "durationMs": duration_ms,
                "durationText": duration_text,
                "text": item["text"],
            }
        )

    # ---- 逐条校验 ----
    for i, (item, cue) in enumerate(zip(scanned, out_cues)):
        start_ms, end_ms = cue["startMs"], cue["endMs"]
        if start_ms is None:
            if not item["startRaw"].strip():
                add("error", "cue", f"第 {i + 1} 条：开始时间为空", cue_index=i)
            else:
                add("error", "cue", f"第 {i + 1} 条：开始时间无法识别「{item['startRaw'].strip()}」", cue_index=i)
        if fmt == "srt":
            if end_ms is None:
                if not item["endRaw"].strip():
                    add("error", "cue", f"第 {i + 1} 条：结束时间为空", cue_index=i)
                else:
                    add("error", "cue", f"第 {i + 1} 条：结束时间无法识别「{item['endRaw'].strip()}」", cue_index=i)
            elif start_ms is not None and end_ms <= start_ms:
                add(
                    "error",
                    "cue",
                    f"第 {i + 1} 条：结束时间必须晚于开始时间（当前 {cue['startText']} → {cue['endText']}）",
                    cue_index=i,
                )
        if not cue["text"]:
            add("warning", "cue", f"第 {i + 1} 条：文本为空", cue_index=i)

    # ---- 顺序（只取有效开始时间比较） ----
    previous_start: int | None = None
    out_of_order: list[int] = []
    for i, cue in enumerate(out_cues):
        start_ms = cue["startMs"]
        if start_ms is None:
            continue
        if previous_start is not None and start_ms < previous_start:
            out_of_order.append(i)
        previous_start = start_ms
    if out_of_order:
        add(
            "warning",
            "cue",
            f"有 {len(out_of_order)} 处开始时间早于上一条（从第 {out_of_order[0] + 1} 条起），"
            "未按升序排列，可点「按时间排序」",
            cue_index=out_of_order[0],
        )

    # ---- 重叠（SRT 有结束时间才有意义） ----
    if fmt == "srt":
        previous_cue: dict | None = None
        for i, cue in enumerate(out_cues):
            start_ms, end_ms = cue["startMs"], cue["endMs"]
            if start_ms is None or end_ms is None or end_ms <= start_ms:
                previous_cue = None
                continue
            if previous_cue is not None and previous_cue["endMs"] > cue["startMs"]:
                add(
                    "warning",
                    "cue",
                    f"第 {i + 1} 条：与上一条时间重叠（上一条结束 {previous_cue['endText']}，"
                    f"本条开始 {cue['startText']}）",
                    cue_index=i,
                )
            previous_cue = cue

    # ---- 音频时长越界（载入音频后才有） ----
    if audio_ms is not None and audio_ms > 0:
        audio_clock = _fmt_clock(audio_ms)
        for i, cue in enumerate(out_cues):
            start_ms, end_ms = cue["startMs"], cue["endMs"]
            if start_ms is not None and start_ms >= audio_ms:
                add("warning", "cue", f"第 {i + 1} 条：开始时间超出音频时长（{audio_clock}）", cue_index=i)
            elif fmt == "srt" and end_ms is not None and end_ms > audio_ms:
                add("warning", "cue", f"第 {i + 1} 条：结束时间超出音频时长（{audio_clock}）", cue_index=i)

    out_doc = {"format": fmt, "meta": meta_out, "cues": out_cues}
    stats = _tally_stats(out_doc, issues)
    return {
        "doc": out_doc,
        "issues": issues,
        "stats": stats,
        "hasErrors": stats["errorCount"] > 0,
    }


# ------------------------------------------------------------------ 文本解析（打开文件）


def _notice(line: int | None, message: str, level: str = "warning") -> dict:
    return {"level": level, "line": line, "message": message}


def _snippet(text: str, limit: int = 36) -> str:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    return clean if len(clean) <= limit else clean[: limit - 1] + "…"


def _parse_lrc_tag(inner: str) -> int | None:
    """方括号内的内容是不是时间标签；不是时返回 None（调用方按正文或忽略处理）。"""
    if not inner or not inner[0].isdigit() or ":" not in inner:
        return None
    return _parse_time_ms(inner)


def _parse_lrc_text(text: str) -> tuple[list[dict], list[tuple[int, str]], list[dict]]:
    """解析 LRC 原文 → (元数据, [(毫秒, 行文本)] 序列, 解析提示)。"""
    meta: list[dict] = []
    entries: list[tuple[int, str]] = []
    notices: list[dict] = []
    for lineno, raw in enumerate(text.replace("\r\n", "\n").replace("\r", "\n").split("\n"), 1):
        line = raw.strip()
        if not line:
            continue
        meta_match = _META_LINE_RE.match(line)
        if meta_match:
            meta.append({"key": meta_match.group(1), "value": meta_match.group(2).strip()})
            continue
        tags: list[int] = []
        rest = line
        while rest.startswith("["):
            close = rest.find("]")
            if close <= 1:
                break
            inner = rest[1:close].replace(" ", "")
            ms = _parse_lrc_tag(inner)
            if ms is None:
                break
            tags.append(ms)
            rest = rest[close + 1 :]
            if rest[:1].isspace() and rest.lstrip().startswith("["):
                rest = rest.lstrip()
        if not tags:
            notices.append(_notice(lineno, f"第 {lineno} 行无法识别，已忽略：{_snippet(line)}"))
            continue
        content = rest.strip()
        for ms in tags:
            entries.append((ms, content))
    return meta, entries, notices


def _parse_srt_text(text: str) -> tuple[list[dict], list[dict]]:
    """解析 SRT 原文 → (条目列表, 解析提示)。容错：缺序号、点号毫秒、时间轴后附带的定位参数。"""
    cues: list[dict] = []
    notices: list[dict] = []
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    total = len(lines)
    i = 0
    while i < total:
        while i < total and not lines[i].strip():
            i += 1
        if i >= total:
            break
        block_start = i
        if lines[i].strip().isdigit() and i + 1 < total and "-->" in lines[i + 1]:
            i += 1
        if i >= total or "-->" not in lines[i]:
            snippet = _snippet(lines[block_start])
            notices.append(_notice(block_start + 1, f"第 {block_start + 1} 行不是合法的字幕时间轴，所在块已忽略：{snippet}"))
            while i < total and lines[i].strip():
                i += 1
            continue
        timeline = lines[i].strip()
        match = _SRT_TIMELINE_RE.match(timeline)
        if not match:
            notices.append(_notice(i + 1, f"第 {i + 1} 行时间码无法识别，所在块已忽略：{_snippet(timeline)}"))
            i += 1
            while i < total and lines[i].strip():
                i += 1
            continue
        start_ms = _parse_time_ms(match.group("start"))
        end_ms = _parse_time_ms(match.group("end"))
        i += 1
        body: list[str] = []
        while i < total and lines[i].strip():
            body.append(lines[i].strip())
            i += 1
        if start_ms is None or end_ms is None:
            notices.append(
                _notice(block_start + 1, f"第 {block_start + 1} 行附近时间码数值超出范围，所在块已忽略：{_snippet(timeline)}")
            )
            continue
        cues.append({"startMs": start_ms, "endMs": end_ms, "text": "\n".join(body)})
    return cues, notices


def _read_text_file(path: pathlib.Path) -> tuple[str, str]:
    """按 BOM → UTF-8 → GB18030 的顺序读取文本，返回 (文本, 编码标签)。"""
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise RpcError(f"读取文件失败：{exc}", -32602) from exc
    if not raw.strip():
        return "", "UTF-8"
    if len(raw) > MAX_FILE_BYTES:
        raise RpcError(
            f"文件过大（{file_io.human_size(len(raw))}），编辑器只支持 {file_io.human_size(MAX_FILE_BYTES)} 以内的文本",
            -32602,
        )
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig", errors="replace"), "UTF-8 BOM"
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace"), "UTF-16"
    try:
        return raw.decode("utf-8"), "UTF-8"
    except UnicodeDecodeError:
        pass
    try:
        return raw.decode("gb18030"), "GB18030"
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace"), "UTF-8（含替换字符）"


def _sibling_audio(path: pathlib.Path) -> dict | None:
    """同目录下的同名音频（如 song.lrc ↔ song.mp3），按 AUDIO_EXTENSIONS 的优先顺序取第一个。"""
    try:
        siblings = list(path.parent.iterdir())
    except OSError:
        return None
    stem = path.stem.lower()
    for ext in AUDIO_EXTENSIONS:
        for item in siblings:
            try:
                if item.stem.lower() != stem or item.suffix.lower() != ext or not item.is_file():
                    continue
                size = item.stat().st_size
                return {
                    "ok": True,
                    "path": str(item),
                    "name": item.name,
                    "url": item.resolve().as_uri(),
                    "sizeText": file_io.human_size(size),
                }
            except (OSError, ValueError):
                continue
    return None


# ------------------------------------------------------------------ 序列化


def _serialize_doc(doc: dict) -> str:
    """把已通过校验的规范化 doc 写成文本（LRC 元数据在前 + 行时间戳；SRT 序号 + 时间轴 + 多行块）。"""
    fmt = doc["format"]
    cues = doc["cues"]
    if fmt == "lrc":
        lines: list[str] = []
        for row in doc["meta"]:
            if not row["key"]:
                continue
            lines.append(f"[{row['key']}:{row['value']}]")
        for cue in cues:
            body_lines = cue["text"].split("\n") if cue["text"] else [""]
            for line in body_lines:
                lines.append(f"[{cue['startText']}]{line}")
        return "\r\n".join(lines) + "\r\n" if lines else ""
    blocks: list[str] = []
    for index, cue in enumerate(cues):
        body_lines = cue["text"].split("\n") if cue["text"] else []
        blocks.append("\n".join([str(index + 1), f"{cue['startText']} --> {cue['endText']}", *body_lines]))
    if not blocks:
        return ""
    return "\n\n".join(blocks).replace("\n", "\r\n") + "\r\n"


# ------------------------------------------------------------------ RPC 方法


@server.method("subtitle.open")
def open_file(params: dict) -> dict:
    """读取并解析 .lrc / .srt 文件；同时尝试匹配同目录同名音频。"""
    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)
    path = pathlib.Path(raw_path.strip().strip('"'))
    if not path.is_file():
        raise RpcError(f"文件不存在：{path}", -32602)
    fmt = path.suffix.lower().lstrip(".")
    if fmt not in FORMATS:
        raise RpcError(f"不支持的扩展名 {path.suffix or '（无）'}，请选择 .lrc 或 .srt 文件", -32602)
    try:
        stat = path.stat()
    except OSError as exc:
        raise RpcError(f"读不到文件信息：{exc}", -32602) from exc
    size = stat.st_size
    if size > MAX_FILE_BYTES:
        raise RpcError(
            f"文件过大（{file_io.human_size(size)}），编辑器只支持 {file_io.human_size(MAX_FILE_BYTES)} 以内的文本",
            -32602,
        )

    text, encoding = _read_text_file(path)
    notices: list[dict] = []
    if encoding == "GB18030":
        notices.append(_notice(None, "文件编码为 GB18030，已按该编码读取；保存时会写为 UTF-8。", "info"))
    elif encoding not in ("UTF-8", "UTF-8 BOM", "UTF-16"):
        notices.append(_notice(None, "文件含无法按 UTF-8 解码的字节，已用替换字符代替，请检查内容。"))

    if fmt == "lrc":
        meta, entries, parse_notices = _parse_lrc_text(text)
        notices.extend(parse_notices)
        grouped: dict[int, list[str]] = {}
        order: list[int] = []
        for ms, content in entries:
            if ms not in grouped:
                grouped[ms] = []
                order.append(ms)
            grouped[ms].append(content)
        cues_ms = [{"startMs": ms, "endMs": None, "text": "\n".join(grouped[ms])} for ms in order]
    else:
        meta = []
        cues_ms, parse_notices = _parse_srt_text(text)
        notices.extend(parse_notices)

    if not cues_ms:
        notices.append(_notice(None, "文件里没有识别到任何歌词或字幕条目。"))

    doc = _doc_from_cues_ms(fmt, meta, cues_ms)
    result = _evaluate(doc, None)
    file_info = {
        "path": str(path),
        "name": path.name,
        "stem": path.stem,
        "dir": str(path.parent),
        "ext": path.suffix.lower(),
        "sizeBytes": size,
        "sizeText": file_io.human_size(size),
        "mtimeMs": int(stat.st_mtime_ns // 1_000_000),
        "format": fmt,
        "encoding": encoding,
    }
    sibling = _sibling_audio(path)
    server.log.info(
        f"打开 {path.name}：{fmt.upper()} 条目 {result['stats']['count']} 条，编码 {encoding}，"
        f"问题 {len(result['issues'])} 条，解析提示 {len(notices)} 条"
    )
    return {
        "file": file_info,
        "doc": result["doc"],
        "issues": result["issues"],
        "stats": result["stats"],
        "notices": notices,
        "audio": sibling,
    }


@server.method("subtitle.empty")
def empty_doc(params: dict) -> dict:
    """新建空白文档（尚未落盘，由页面在保存时弹另存为）。"""
    fmt = str(params.get("format") or "lrc").strip().lower()
    if fmt not in FORMATS:
        raise RpcError("format 只能是 lrc 或 srt", -32602)
    result = _evaluate({"format": fmt, "meta": [], "cues": []})
    result["suggestedName"] = file_io.safe_name("未命名", f".{fmt}", stamp=False)
    return result


@server.method("subtitle.renameFile")
def rename_file(params: dict) -> dict:
    """就地重命名已保存的歌词 / 字幕文件：同目录改名，不碰内容，扩展名须与当前文件一致。"""
    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)
    raw_name = params.get("newName")
    if not isinstance(raw_name, str) or not raw_name.strip():
        raise RpcError("新文件名不能为空", -32602)

    source = pathlib.Path(raw_path.strip().strip('"'))
    if source.suffix.lower() not in DOC_EXTENSIONS:
        raise RpcError("只能重命名 .lrc / .srt 文件", -32602)
    if not source.exists():
        raise RpcError(f"原文件已不存在，无法重命名：{source.name}", -32602)
    if not source.is_file():
        raise RpcError(f"不是普通文件，无法重命名：{source.name}", -32602)

    name = raw_name.strip()
    if len(name) > MAX_NAME_CHARS:
        raise RpcError(f"文件名过长（最多 {MAX_NAME_CHARS} 个字符）", -32602)
    if name in (".", "..") or name.endswith((".", " ")):
        raise RpcError("文件名不能以点或空格结尾", -32602)
    if _INVALID_NAME_RE.search(name):
        raise RpcError('文件名不能包含 < > : " / \\ | ? * 等字符', -32602)

    wanted_ext = source.suffix.lower()
    new_ext = pathlib.PurePosixPath(name).suffix.lower()
    if not new_ext:
        name = f"{name}{source.suffix}"
        new_ext = wanted_ext
    if new_ext not in DOC_EXTENSIONS:
        raise RpcError(f"只能使用 .lrc / .srt 扩展名（当前文件是 {source.suffix}）", -32602)
    if new_ext != wanted_ext:
        raise RpcError(f"重命名需要保持扩展名一致（当前文件是 {source.suffix}）", -32602)

    target = source.with_name(name)
    if target.name != source.name:
        same_file = os.path.normcase(os.path.abspath(str(source))) == os.path.normcase(
            os.path.abspath(str(target))
        )
        if not same_file and target.exists():
            raise RpcError(f"目标文件已存在：{name}", -32602)
        try:
            os.rename(source, target)
        except OSError as exc:
            raise RpcError(f"重命名失败：{exc.strerror or exc}", -32602) from exc
        server.log.info(f"重命名 {source.name} → {target.name}")

    try:
        stat = target.stat()
    except OSError as exc:
        raise RpcError(f"重命名后读不到文件信息：{exc}", -32602) from exc
    return {
        "ok": True,
        "unchanged": target.name == source.name,
        "path": str(target),
        "name": target.name,
        "stem": target.stem,
        "dir": str(target.parent),
        "ext": target.suffix.lower(),
        "sizeBytes": stat.st_size,
        "sizeText": file_io.human_size(stat.st_size),
        "mtimeMs": int(stat.st_mtime_ns // 1_000_000),
    }


@server.method("subtitle.sourceState")
def source_state(params: dict) -> dict:
    """只读探测磁盘文件现状（存在 / 是否文件 / 大小 / mtimeMs）：草稿恢复与保存冲突检测用。"""
    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)
    path = pathlib.Path(raw_path.strip().strip('"'))
    try:
        stat = path.stat()
    except OSError:
        return {"path": str(path), "exists": False, "isFile": False, "sizeBytes": None, "mtimeMs": None}
    if not path.is_file():
        return {"path": str(path), "exists": True, "isFile": False, "sizeBytes": None, "mtimeMs": None}
    return {
        "path": str(path),
        "exists": True,
        "isFile": True,
        "sizeBytes": stat.st_size,
        "mtimeMs": int(stat.st_mtime_ns // 1_000_000),
    }


# ------------------------------------------------------------------ 本地草稿文件


def _draft_path() -> pathlib.Path:
    """草稿文件固定放在应用数据目录 ``data/drafts/lrc-srt-editor.json``（单槽）。"""
    return app_root().joinpath(*DRAFT_RELATIVE)


def _remove_quietly(path: pathlib.Path) -> bool:
    try:
        path.unlink()
        return True
    except OSError:
        return False


@server.method("subtitle.draftRead")
def draft_read(params: dict) -> dict:
    """读取本地草稿文件；不存在返回 exists=False，内容损坏时删除并标记 corrupt。"""
    path = _draft_path()
    base = {"path": str(path), "exists": False, "corrupt": False, "draft": None, "mtimeMs": None}
    if not path.exists() and not path.is_symlink():
        return base
    if not path.is_file():
        server.log.warning(f"草稿路径不是可读文件：{path}")
        return {**base, "corrupt": True}
    try:
        stat = path.stat()
        if stat.st_size > MAX_DRAFT_BYTES * 2:
            _remove_quietly(path)
            server.log.warning(f"草稿文件过大，已清除：{path}")
            return {**base, "corrupt": True}
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise RpcError(f"读取草稿失败：{exc}", -32603) from exc
    except UnicodeDecodeError:
        _remove_quietly(path)
        server.log.warning(f"草稿文件编码损坏，已清除：{path}")
        return {**base, "corrupt": True}
    try:
        draft = json.loads(raw)
    except (TypeError, ValueError):
        _remove_quietly(path)
        server.log.warning(f"草稿文件不是合法 JSON，已清除：{path}")
        return {**base, "corrupt": True}
    if not isinstance(draft, dict):
        _remove_quietly(path)
        server.log.warning(f"草稿文件结构不是对象，已清除：{path}")
        return {**base, "corrupt": True}
    return {
        "path": str(path),
        "exists": True,
        "corrupt": False,
        "draft": draft,
        "mtimeMs": int(stat.st_mtime_ns // 1_000_000),
    }


@server.method("subtitle.draftWrite")
def draft_write(params: dict) -> dict:
    """原子写入本地草稿文件（JSON，UTF-8，无缩进）；由页面在编辑防抖后调用。"""
    draft = params.get("draft")
    if not isinstance(draft, dict):
        raise RpcError("draft 必须是对象", -32602)
    try:
        text = json.dumps(draft, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise RpcError(f"草稿无法序列化为 JSON：{exc}", -32602) from exc
    size = len(text.encode("utf-8"))
    if size > MAX_DRAFT_BYTES:
        raise RpcError(f"草稿过大（超过 {file_io.human_size(MAX_DRAFT_BYTES)}），未写入草稿文件", -32602)
    path = _draft_path()
    try:
        out = file_io.write_text(str(path), text)
    except (OSError, ValueError) as exc:
        raise RpcError(f"写入草稿失败：{exc}", -32603) from exc
    return {
        "path": out["path"],
        "bytes": out["bytes"],
        "bytesText": out["bytesText"],
        "writtenAt": out["writtenAt"],
    }


@server.method("subtitle.draftClear")
def draft_clear(params: dict) -> dict:
    """删除本地草稿文件（保存成功、丢弃更改、打开或新建其它文档时调用）。"""
    path = _draft_path()
    removed = False
    try:
        if path.exists() or path.is_symlink():
            path.unlink()
            removed = True
    except OSError as exc:
        raise RpcError(f"清除草稿失败：{exc}", -32603) from exc
    if removed:
        server.log.info(f"已清除本地草稿：{path}")
    return {"path": str(path), "removed": removed}


@server.method("subtitle.clearCues")
def clear_cues(params: dict) -> dict:
    """清空全部条目（保留 LRC 元数据标签）；校验结果里原来的条目问题随之消失。"""
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    cleared = len(cues_raw)
    payload = {"format": fmt, "meta": [dict(row) for row in meta_raw], "cues": []}
    result = _evaluate(payload, _audio_ms(params))
    result["clearedCount"] = cleared
    server.log.info(f"清空条目：清除 {cleared} 条（{fmt.upper()}），保留元数据 {len(meta_raw)} 项")
    return result


@server.method("subtitle.normalize")
def normalize(params: dict) -> dict:
    """把页面上的文本时间规范化并重新校验（输入框改动、音频时长变化后调用）。"""
    return _evaluate(params.get("doc"), _audio_ms(params))


@server.method("subtitle.shift")
def shift(params: dict) -> dict:
    """整体偏移所有条目的时间（毫秒，正数延后、负数提前）；越界会拒绝而不是夹紧。"""
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    raw_delta = params.get("deltaMs")
    if isinstance(raw_delta, bool) or not isinstance(raw_delta, (int, float)) or float(raw_delta) != int(raw_delta):
        raise RpcError("deltaMs 必须是整数（毫秒）", -32602)
    delta = int(raw_delta)
    audio_ms = _audio_ms(params)
    if delta == 0:
        result = _evaluate(doc, audio_ms)
        result["shiftedMs"] = 0
        return result
    if abs(delta) > SHIFT_LIMIT_MS:
        raise RpcError("偏移量超出范围（最多 ±24 小时）", -32602)

    scanned = _scan_cues(fmt, cues_raw)
    items: list[dict] = []
    for i, item in enumerate(scanned):
        start_ms = item["startMs"]
        if start_ms is None:
            raise RpcError(f"第 {i + 1} 条开始时间无法识别，请先修正再偏移", -32602)
        end_ms = item["endMs"] if fmt == "srt" else None
        if fmt == "srt" and end_ms is None:
            raise RpcError(f"第 {i + 1} 条结束时间无法识别，请先修正再偏移", -32602)
        new_start = start_ms + delta
        if new_start < 0:
            raise RpcError(f"偏移 {delta:+d} ms 后第 {i + 1} 条会变成负数时间，请调小偏移量", -32602)
        if new_start > MAX_TIME_MS:
            raise RpcError(f"偏移 {delta:+d} ms 后第 {i + 1} 条超出时间上限（100 小时），请调小偏移量", -32602)
        new_end: int | None = None
        if fmt == "srt":
            new_end = end_ms + delta
            if new_end < 0:
                raise RpcError(f"偏移 {delta:+d} ms 后第 {i + 1} 条结束时间会变成负数，请调小偏移量", -32602)
        items.append(
            {
                "startMs": new_start,
                "endMs": new_end,
                "startRaw": "",
                "endRaw": "",
                "text": item["text"],
            }
        )
    payload = _payload_from_items(fmt, meta_raw, items)
    result = _evaluate(payload, audio_ms)
    result["shiftedMs"] = delta
    server.log.info(f"整体偏移 {delta:+d} ms：{len(items)} 条")
    return result


@server.method("subtitle.setCueTime")
def set_cue_time(params: dict) -> dict:
    """把某一条的开始 / 结束时间设为给定毫秒（音频「取当前时间」用）。"""
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    items = _scan_cues(fmt, cues_raw)
    index = _index_of(params, len(items))
    role = str(params.get("role") or "").strip().lower()
    if role not in ("start", "end"):
        raise RpcError("role 只能是 start 或 end", -32602)
    if fmt == "lrc" and role == "end":
        raise RpcError("LRC 只有开始时间，没有结束时间", -32602)
    raw_ms = params.get("ms")
    if isinstance(raw_ms, bool) or not isinstance(raw_ms, (int, float)):
        raise RpcError("ms 必须是数字（毫秒）", -32602)
    moment = max(0, int(round(float(raw_ms))))
    if moment > MAX_TIME_MS:
        raise RpcError("时间超出上限（100 小时）", -32602)

    if role == "start":
        items[index]["startMs"] = moment
    else:
        items[index]["endMs"] = moment
    payload = _payload_from_items(fmt, meta_raw, items)
    result = _evaluate(payload, _audio_ms(params))
    cue = result["doc"]["cues"][index]
    result["index"] = index
    result["role"] = role
    result["valueText"] = cue["startText"] if role == "start" else cue["endText"]
    return result


@server.method("subtitle.addCue")
def add_cue(params: dict) -> dict:
    """新增一条：给了 startMs 用给定时间，否则接在末尾；按开始时间插入到有序位置。"""
    doc = params.get("doc")
    fmt, _, _ = _doc_parts(doc)
    audio_ms = _audio_ms(params)
    base = _evaluate(doc, audio_ms)
    if base["hasErrors"]:
        first_error = next(item["message"] for item in base["issues"] if item["level"] == "error")
        raise RpcError(f"当前存在错误，请先修正：{first_error}", -32602)
    items = [
        {
            "startMs": cue["startMs"],
            "endMs": cue["endMs"],
            "startRaw": "",
            "endRaw": "",
            "text": cue["text"],
        }
        for cue in base["doc"]["cues"]
    ]
    if len(items) >= MAX_CUES:
        raise RpcError(f"条目数量已达上限（{MAX_CUES} 条）", -32602)

    raw_start = params.get("startMs")
    if raw_start is None or raw_start == "":
        if items:
            last = items[-1]
            if fmt == "srt" and last["endMs"] is not None:
                start = last["endMs"]
            elif last["startMs"] is not None:
                start = last["startMs"] + DEFAULT_APPEND_GAP_MS
            else:
                start = 0
        else:
            start = 0
    else:
        if isinstance(raw_start, bool) or not isinstance(raw_start, (int, float)):
            raise RpcError("startMs 必须是数字（毫秒）", -32602)
        start = max(0, int(round(float(raw_start))))
    if start > MAX_TIME_MS:
        raise RpcError("开始时间超出上限（100 小时）", -32602)
    end: int | None = start + DEFAULT_NEW_CUE_MS if fmt == "srt" else None
    if fmt == "srt" and end is not None and end > MAX_TIME_MS:
        end = start

    raw_text = params.get("text")
    new_item = {
        "startMs": start,
        "endMs": end,
        "startRaw": "",
        "endRaw": "",
        "text": "" if raw_text is None else str(raw_text),
    }
    insert_at = len(items)
    for i, item in enumerate(items):
        if item["startMs"] is not None and item["startMs"] > start:
            insert_at = i
            break
    items.insert(insert_at, new_item)

    payload = _payload_from_items(fmt, base["doc"]["meta"], items)
    result = _evaluate(payload, audio_ms)
    result["addedIndex"] = insert_at
    return result


@server.method("subtitle.removeCue")
def remove_cue(params: dict) -> dict:
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    items = _scan_cues(fmt, cues_raw)
    index = _index_of(params, len(items))
    items.pop(index)
    result = _evaluate(_payload_from_items(fmt, meta_raw, items), _audio_ms(params))
    result["removedIndex"] = index
    return result


@server.method("subtitle.moveCue")
def move_cue(params: dict) -> dict:
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    items = _scan_cues(fmt, cues_raw)
    index = _index_of(params, len(items))
    raw_dir = params.get("dir")
    if isinstance(raw_dir, bool) or raw_dir not in (-1, 1):
        raise RpcError("dir 只能是 -1 或 1", -32602)
    target = index + int(raw_dir)
    if 0 <= target < len(items):
        items[index], items[target] = items[target], items[index]
        moved = target
    else:
        moved = index
    result = _evaluate(_payload_from_items(fmt, meta_raw, items), _audio_ms(params))
    result["movedIndex"] = moved
    return result


@server.method("subtitle.sortCues")
def sort_cues(params: dict) -> dict:
    """按开始时间稳定排序；无法识别时间的条目排到最后并保持原有相对顺序。"""
    doc = params.get("doc")
    fmt, meta_raw, cues_raw = _doc_parts(doc)
    items = _scan_cues(fmt, cues_raw)
    ordered = sorted(
        enumerate(items),
        key=lambda pair: (
            pair[1]["startMs"] is None,
            pair[1]["startMs"] if pair[1]["startMs"] is not None else 0,
            pair[0],
        ),
    )
    items = [item for _, item in ordered]
    result = _evaluate(_payload_from_items(fmt, meta_raw, items), _audio_ms(params))
    result["sorted"] = True
    return result


@server.method("subtitle.convert")
def convert(params: dict) -> dict:
    """LRC ↔ SRT 互转：
    * LRC → SRT：按时间排序后，结束时间 = 下一条起点；最后一条 +5 秒（有音频时长时不超过音频结尾）；
    * SRT → LRC：只保留开始时间，结束时间丢弃；同一条的多行文本写成同一时间戳的多行。
    """
    doc = params.get("doc")
    fmt, _, _ = _doc_parts(doc)
    target = str(params.get("targetFormat") or "").strip().lower()
    if target not in FORMATS:
        raise RpcError("targetFormat 只能是 lrc 或 srt", -32602)
    audio_ms = _audio_ms(params)
    source = _evaluate(doc, audio_ms)
    if source["hasErrors"]:
        first_error = next(item["message"] for item in source["issues"] if item["level"] == "error")
        raise RpcError(f"当前存在错误，请先修正再转换：{first_error}", -32602)

    if target == fmt:
        result = dict(source)
    else:
        ordered = sorted(enumerate(source["doc"]["cues"]), key=lambda pair: (pair[1]["startMs"], pair[0]))
        sorted_cues = [cue for _, cue in ordered]
        items: list[dict] = []
        if target == "srt":
            for i, cue in enumerate(sorted_cues):
                start = cue["startMs"]
                if i + 1 < len(sorted_cues):
                    next_start = sorted_cues[i + 1]["startMs"]
                    end = next_start if next_start > start else start + 1000
                else:
                    end = start + DEFAULT_LAST_CUE_MS
                    if audio_ms is not None and start < audio_ms < end:
                        end = audio_ms
                items.append(
                    {"startMs": start, "endMs": end, "startRaw": "", "endRaw": "", "text": cue["text"]}
                )
        else:
            for cue in sorted_cues:
                items.append(
                    {"startMs": cue["startMs"], "endMs": None, "startRaw": "", "endRaw": "", "text": cue["text"]}
                )
        payload = _payload_from_items(target, source["doc"]["meta"], items)
        result = _evaluate(payload, audio_ms)

    stem = str(params.get("stem") or "").strip() or "未命名"
    result["suggestedName"] = file_io.safe_name(stem, f".{target}", stamp=False)
    server.log.info(f"格式转换 {fmt.upper()} → {target.upper()}：{result['stats']['count']} 条")
    return result


@server.method("subtitle.serialize")
def serialize(params: dict) -> dict:
    """生成最终文本（不写盘）：有错误或没有条目时 canSave=False 且 text=None。"""
    doc = params.get("doc")
    fmt, _, _ = _doc_parts(doc)
    audio_ms = _audio_ms(params)
    base = _evaluate(doc, audio_ms)
    issues = list(base["issues"])
    if not base["doc"]["cues"]:
        issues.append(
            {
                "level": "error",
                "scope": "doc",
                "message": "还没有条目，请至少添加一条再保存",
                "cueIndex": None,
                "metaIndex": None,
            }
        )
    has_errors = any(item["level"] == "error" for item in issues)
    stats = _tally_stats(base["doc"], issues)
    text = None if has_errors else _serialize_doc(base["doc"])
    stem = str(params.get("stem") or "").strip() or "未命名"
    return {
        "doc": base["doc"],
        "issues": issues,
        "stats": stats,
        "hasErrors": has_errors,
        "canSave": not has_errors,
        "text": text,
        "suggestedName": file_io.safe_name(stem, f".{fmt}", stamp=False),
    }


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
