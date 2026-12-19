"""BPM 测试 —— 音频解码与节拍检测全部在 Python 侧完成，前端只渲染结果。

算法借用 `dlepaux/realtime-bpm-analyzer`（Apache-2.0）的官方 Python 移植版
（PyPI: realtime-bpm-analyzer），它与 JS 版共用同一套 conformance vectors，
同一段采样给出同一读数。本文件只负责三件事：

1. 找到可用的解码器（soundfile 优先，缺失时退回标准库 wave，只认 WAV）；
2. 把多声道混成单声道、按需截断，再交给 analyze_channel_data；
3. 把读数整理成「已经格式化好」的结构，前端不需要再做任何换算。

导出走 ``system/file_io.py`` 的公共写入（原子写），打开路径由外壳的 files.* 白名单
弹原生对话框，本文件不碰对话框、也不重复实现文件校验。
"""

from __future__ import annotations

import json
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "system"))

import file_io  # noqa: E402

from rpc import RpcError, Server  # noqa: E402

server = Server("bpm-analyzer")

ENGINES = ("tempogram", "peaks")
DEFAULT_TEMPO_MIN = 90
DEFAULT_TEMPO_MAX = 180
MIN_SECONDS = 1.0
# 单次分析区间超过这个时长就先让用户确认，避免长时间等待/大内存占用；不是硬上限
LONG_ANALYSIS_SECONDS = 600
# 最近一次分析结果：导出时直接复用，不必让页面把整包数据回传
_LAST: dict = {}

EXTENSIONS = (
    ".wav", ".wave", ".flac", ".ogg", ".oga", ".opus", ".mp3", ".aiff", ".aif", ".aifc", ".m4a",
)


# ----------------------------------------------------------------- 依赖探测


def _import_analyzer():
    """导入官方 Python 移植版；缺失时抛 RpcError，前端直接显示补齐命令。"""
    try:
        from realtime_bpm_analyzer import analyze_channel_data  # type: ignore
    except Exception as exc:  # ImportError / 依赖链缺 numpy
        raise RpcError(
            "缺少 realtime-bpm-analyzer，请执行 pip install -r python/requirements.txt",
            -32603,
            {"detail": str(exc)},
        ) from exc

    try:
        from importlib.metadata import version as _pkg_version

        library_version = _pkg_version("realtime-bpm-analyzer")
    except Exception:
        library_version = "unknown"

    return analyze_channel_data, library_version


def _import_numpy():
    try:
        import numpy as np  # type: ignore

        return np
    except Exception as exc:
        raise RpcError(
            "缺少 numpy，请执行 pip install -r python/requirements.txt",
            -32603,
            {"detail": str(exc)},
        ) from exc


def _decoder_name() -> str:
    try:
        import soundfile  # noqa: F401  # type: ignore

        return "soundfile"
    except Exception:
        return "wave"


def _probe_duration(path: pathlib.Path) -> float:
    """只读音频元数据拿总时长，不做解码；用于分析前的长区间确认。"""
    if _decoder_name() == "soundfile":
        import soundfile as sf  # type: ignore

        try:
            return float(sf.info(str(path)).duration)
        except Exception as exc:
            raise RpcError(f"无法识别这个音频文件：{exc}", -32602) from exc

    import wave

    try:
        with wave.open(str(path), "rb") as handle:
            sample_rate = handle.getframerate()
            return handle.getnframes() / sample_rate if sample_rate else 0.0
    except Exception as exc:
        raise RpcError(
            "缺少 soundfile，当前只能用标准库解码 WAV；"
            f"其它格式请执行 pip install -r python/requirements.txt（{exc}）",
            -32603,
        ) from exc


def _plan_range(duration: float, start_seconds: float, end_seconds: float | None) -> tuple[float, float]:
    """把用户给的时间范围换算成实际分析的 [start, end]（秒）；越界夹到音频时长内。

    end_seconds 为 None 表示「终点留空」：从起点一直分析到音频结尾，不设时长上限。
    """
    if duration <= 0:
        raise RpcError("音频时长无效（0 秒）", -32602)

    start = max(0.0, float(start_seconds or 0.0))
    if start >= duration - 0.05:
        raise RpcError(
            f"起点 {start:g} 秒超出音频时长（{_mmss(duration)}，约 {duration:.1f} 秒）",
            -32602,
        )

    if end_seconds is None:
        end = duration
    else:
        end = min(duration, float(end_seconds))

    if end <= start:
        raise RpcError(f"终点（{end:g} 秒）必须大于起点（{start:g} 秒）", -32602)
    if end - start < MIN_SECONDS:
        raise RpcError(f"所选区间只有 {end - start:.2f} 秒，至少需要 {MIN_SECONDS:.0f} 秒", -32602)
    return start, end


def _decode(path: pathlib.Path, start_seconds: float, end_seconds: float | None):
    """解码成单声道 float32 采样（-1..1），只取 [start, end] 区间；end 留空则到音频结尾。"""
    np = _import_numpy()

    if _decoder_name() == "soundfile":
        import soundfile as sf  # type: ignore

        try:
            info = sf.info(str(path))
        except Exception as exc:
            raise RpcError(f"无法识别这个音频文件：{exc}", -32602) from exc

        sample_rate = int(info.samplerate)
        duration = float(info.duration)
        total_frames = int(round(duration * sample_rate))
        start_s, end_s = _plan_range(duration, start_seconds, end_seconds)

        start_frame = int(round(start_s * sample_rate))
        end_frame = min(total_frames, int(round(end_s * sample_rate)))
        frames_to_read = max(0, end_frame - start_frame)

        try:
            samples, sample_rate = sf.read(
                str(path),
                dtype="float32",
                always_2d=True,
                frames=frames_to_read,
                start=start_frame,
            )
        except Exception as exc:
            raise RpcError(f"解码失败：{exc}", -32602) from exc

        channels = int(samples.shape[1])
        mono = samples.mean(axis=1) if channels > 1 else samples[:, 0]
        meta = {
            "format": (info.format or path.suffix.lstrip(".").upper()),
            "subtype": info.subtype or "未知",
            "sampleRate": int(sample_rate),
            "channels": channels,
            "duration": duration,
            "rangeStart": start_frame / sample_rate,
            "rangeEnd": (start_frame + len(mono)) / sample_rate,
            "decoder": "soundfile",
        }
        return np.ascontiguousarray(mono, dtype=np.float32), int(sample_rate), meta

    # --- 标准库兜底：只支持未压缩 WAV ---
    import wave

    try:
        with wave.open(str(path), "rb") as handle:
            channels = handle.getnchannels()
            width = handle.getsampwidth()
            sample_rate = handle.getframerate()
            total_frames = handle.getnframes()
            duration = total_frames / sample_rate if sample_rate else 0.0
            start_s, end_s = _plan_range(duration, start_seconds, end_seconds)
            start_frame = int(round(start_s * sample_rate))
            end_frame = min(total_frames, int(round(end_s * sample_rate)))
            handle.setpos(min(start_frame, total_frames))
            raw = handle.readframes(max(0, end_frame - start_frame))
    except RpcError:
        raise
    except Exception as exc:
        raise RpcError(
            "缺少 soundfile，当前只能用标准库解码 WAV；"
            f"其它格式请执行 pip install -r python/requirements.txt（{exc}）",
            -32603,
        ) from exc

    if width == 1:
        data = np.frombuffer(raw, dtype=np.uint8).astype(np.float32)
        data = (data - 128.0) / 128.0
    elif width == 2:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 3:
        buf = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        packed = buf[:, 0] | (buf[:, 1] << 8) | (buf[:, 2] << 16)
        packed = np.where(packed >= 0x800000, packed - 0x1000000, packed)
        data = packed.astype(np.float32) / 8388608.0
    elif width == 4:
        data = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise RpcError(f"不支持的 WAV 位深：{width * 8} bit", -32602)

    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)

    meta = {
        "format": "WAV",
        "subtype": f"PCM {width * 8} bit",
        "sampleRate": int(sample_rate),
        "channels": channels,
        "duration": duration,
        "rangeStart": start_frame / sample_rate if sample_rate else 0.0,
        "rangeEnd": (start_frame + len(data)) / sample_rate if sample_rate else 0.0,
        "decoder": "wave",
    }
    return np.ascontiguousarray(data, dtype=np.float32), int(sample_rate), meta


# --------------------------------------------------------------- 格式化工具


def _mmss(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    return f"{total // 60}:{total % 60:02d}"


def _size_text(value: float) -> str:
    size = float(value)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} GB"


def _bpm_text(value: float) -> str:
    return str(int(value)) if abs(value - int(value)) < 0.05 else f"{value:.1f}"


_RELATION_LABEL = {"top": "主读数", "half": "半速", "double": "倍速", "other": "其它候选"}


def _candidates(raw) -> list[dict]:
    """候选取自库自己给出的 relation 字段，不再按倍率反推，避免与算法判断不一致。"""
    items = []
    for item in raw or []:
        relation = getattr(item, "relation", "other")
        if relation == "top":
            continue
        confidence = getattr(item, "confidence", None)
        items.append(
            {
                "bpmText": _bpm_text(float(getattr(item, "bpm", 0))),
                "relation": _RELATION_LABEL.get(str(relation), "其它候选"),
                "confidenceText": "—" if confidence is None else f"{round(float(confidence) * 100)}%",
            }
        )
    return items


# -------------------------------------------------------------------- 方法


@server.method("bpm.capabilities")
def capabilities(params: dict) -> dict:
    """告诉前端这套依赖到底装好了没有，避免用户点了分析才看到报错。"""
    info = {"decoder": _decoder_name(), "ready": False, "library": None, "numpy": None, "hint": None}

    try:
        import numpy  # type: ignore

        info["numpy"] = numpy.__version__
    except Exception:
        info["hint"] = "缺少 numpy，请执行 pip install -r python/requirements.txt"
        return info

    try:
        _, version = _import_analyzer()
        info["library"] = version
        info["ready"] = True
    except RpcError as exc:
        info["hint"] = exc.message

    if info["decoder"] == "wave":
        info["hint"] = info["hint"] or "未安装 soundfile，当前只能解码 WAV"
    return info


@server.method("bpm.analyze")
def analyze(params: dict) -> dict:
    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise RpcError("path 必须是非空字符串", -32602)

    path = pathlib.Path(raw_path.strip().strip('"'))
    if not path.is_file():
        raise RpcError(f"文件不存在：{path}", -32602)
    if path.suffix.lower() not in EXTENSIONS:
        raise RpcError(f"不支持的扩展名 {path.suffix or '（无）'}，请换 WAV / FLAC / OGG / MP3 等", -32602)

    engine = str(params.get("engine") or "tempogram").lower()
    if engine not in ENGINES:
        raise RpcError(f"engine 只能是 {' / '.join(ENGINES)}", -32602)

    try:
        tempo_min = int(params.get("tempoMin") or DEFAULT_TEMPO_MIN)
        tempo_max = int(params.get("tempoMax") or DEFAULT_TEMPO_MAX)
    except (TypeError, ValueError):
        raise RpcError("tempoMin / tempoMax 必须是整数", -32602) from None
    if not 20 <= tempo_min < tempo_max <= 400:
        raise RpcError("节拍范围需要满足 20 ≤ 最小 < 最大 ≤ 400", -32602)

    try:
        start_seconds = float(params.get("startSeconds") or 0)
    except (TypeError, ValueError):
        raise RpcError("startSeconds 必须是数字（秒）", -32602) from None
    if start_seconds < 0:
        raise RpcError("startSeconds 不能为负数", -32602)

    raw_end = params.get("endSeconds")
    if raw_end is None or raw_end == "":
        end_seconds = None
    else:
        try:
            end_seconds = float(raw_end)
        except (TypeError, ValueError):
            raise RpcError("endSeconds 必须是数字（秒），留空表示自动到结尾", -32602) from None
        if end_seconds <= 0:
            raise RpcError("endSeconds 必须大于 0；想自动到结尾请留空", -32602)

    analyze_channel_data, library_version = _import_analyzer()

    # 分析前先只读元数据估算实际区间：超长且尚未确认时直接返回，由页面弹确认框
    duration = _probe_duration(path)
    plan_start, plan_end = _plan_range(duration, start_seconds, end_seconds)
    planned_seconds = plan_end - plan_start
    if planned_seconds > LONG_ANALYSIS_SECONDS and not bool(params.get("confirmLong")):
        return {
            "needsConfirm": True,
            "confirm": {
                "analyzedSeconds": round(planned_seconds, 2),
                "analyzedText": _mmss(planned_seconds),
                "rangeText": f"{_mmss(plan_start)}–{_mmss(plan_end)}",
                "thresholdText": _mmss(LONG_ANALYSIS_SECONDS),
                "message": (
                    f"将分析 {_mmss(plan_start)}–{_mmss(plan_end)}，共 {_mmss(planned_seconds)}，"
                    f"超过 {LONG_ANALYSIS_SECONDS // 60} 分钟。"
                    "大区间需要更长的计算时间并占用更多内存，是否继续？"
                ),
            },
        }

    started = time.perf_counter()
    samples, sample_rate, meta = _decode(path, start_seconds, end_seconds)
    decode_elapsed = time.perf_counter() - started

    analyzed_seconds = len(samples) / sample_rate if sample_rate else 0.0
    if analyzed_seconds < MIN_SECONDS:
        raise RpcError(f"音频太短（{analyzed_seconds:.2f} 秒），至少需要 {MIN_SECONDS:.0f} 秒", -32602)

    range_start = float(meta["rangeStart"])
    range_end = float(meta["rangeEnd"])

    # 官方移植版的选项与 JS 版同名、改 snake_case；tempo_range 用官方默认范围时才有 confidence
    options = {"engine": engine}
    if tempo_min != DEFAULT_TEMPO_MIN or tempo_max != DEFAULT_TEMPO_MAX:
        from realtime_bpm_analyzer import TempoRange  # type: ignore

        options["tempo_range"] = TempoRange(min=tempo_min, max=tempo_max)

    compute_started = time.perf_counter()
    try:
        reading = analyze_channel_data(samples, sample_rate, **options)
    except ValueError as exc:
        raise RpcError(f"采样不合要求：{exc}", -32602) from exc
    compute_elapsed = time.perf_counter() - compute_started

    file_info = {
        "name": path.name,
        "path": str(path),
        "sizeText": _size_text(path.stat().st_size),
        "format": meta["format"],
        "subtype": meta["subtype"],
        "sampleRateText": f"{meta['sampleRate']} Hz",
        "channels": meta["channels"],
        "channelsText": "单声道" if meta["channels"] == 1 else f"{meta['channels']} 声道",
        "durationText": _mmss(meta["duration"]),
        "durationSeconds": round(meta["duration"], 2),
        "rangeStartSeconds": round(range_start, 2),
        "rangeEndSeconds": round(range_end, 2),
        "rangeText": f"{_mmss(range_start)}–{_mmss(range_end)}",
        "rangeSecondsText": f"第 {range_start:g} – {range_end:g} 秒",
        "analyzedText": _mmss(analyzed_seconds),
        "analyzedSeconds": round(analyzed_seconds, 2),
        "truncated": range_end < meta["duration"] - 0.5,
        "decoder": meta["decoder"],
    }

    summary = [
        {"label": "文件大小", "value": file_info["sizeText"]},
        {"label": "时长", "value": file_info["durationText"]},
        {"label": "采样率", "value": file_info["sampleRateText"]},
        {"label": "声道", "value": file_info["channelsText"]},
        {"label": "格式", "value": f"{file_info['format']} / {file_info['subtype']}"},
        {"label": "参与分析", "value": f"{file_info['rangeText']}（{analyzed_seconds:.1f} 秒）"},
        {"label": "解码器", "value": file_info["decoder"]},
        {"label": "耗时", "value": f"{decode_elapsed + compute_elapsed:.2f} s"},
    ]

    base = {
        "file": file_info,
        "summary": summary,
        "engine": engine,
        "library": library_version,
        "tempoRangeText": f"{tempo_min} – {tempo_max} BPM",
    }

    if reading is None:
        _LAST.clear()
        _LAST.update(
            {
                "analyzedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                "library": library_version,
                "engine": engine,
                "tempoMin": tempo_min,
                "tempoMax": tempo_max,
                "rangeStart": round(range_start, 2),
                "rangeEnd": round(range_end, 2),
                "file": file_info,
                "reading": None,
                "found": False,
            }
        )
        return {
            **base,
            "found": False,
            "notice": "这段音频里没有找到稳定的节拍。无固定鼓点的音乐、人声或静音都属于这种情况，"
            "可以换一首鼓点清楚的曲子再试。",
            "export": {"suggestedName": file_io.safe_name(path.stem, ".json"), "ext": "json"},
        }

    confidence = getattr(reading, "confidence", None)
    if confidence is None:
        confidence_text = "未校准"
        confidence_hint = f"只有默认 {DEFAULT_TEMPO_MIN}–{DEFAULT_TEMPO_MAX} BPM 范围的置信度经过校准，"
        confidence_hint += "自定义范围或 peaks 引擎下的安静输入会给出空值。"
    else:
        confidence_text = f"{round(float(confidence) * 100)}%"
        confidence_hint = "置信度是「这个读数正确」的概率，基于 90–180 BPM 的标注基准校准。"

    audio = getattr(reading, "audio", None)
    payload = {
        **base,
        "found": True,
        "reading": {
            "bpmText": _bpm_text(float(reading.bpm)),
            "copyText": _bpm_text(float(reading.bpm)),
            "bpm": round(float(reading.bpm), 2),
            "bpmExact": round(float(getattr(reading, "bpm_exact", reading.bpm)), 2),
            "confidenceText": confidence_text,
            "confidencePercent": None if confidence is None else round(float(confidence) * 100),
            "confidenceHint": confidence_hint,
            "candidates": _candidates(getattr(reading, "candidates", [])),
            "engine": getattr(reading, "engine", engine),
            "audioStartText": "—"
            if audio is None
            else f"{_mmss(range_start + float(audio.start))}（第 {range_start + float(audio.start):.1f} 秒）",
            "audioEndText": "—"
            if audio is None
            else f"{_mmss(range_start + float(audio.end))}（第 {range_start + float(audio.end):.1f} 秒）",
        },
        "export": {"suggestedName": file_io.safe_name(path.stem, ".json"), "ext": "json"},
    }

    _LAST.clear()
    _LAST.update(
        {
            "analyzedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "library": library_version,
            "engine": engine,
            "tempoMin": tempo_min,
            "tempoMax": tempo_max,
            "rangeStart": round(range_start, 2),
            "rangeEnd": round(range_end, 2),
            "file": file_info,
            "reading": reading,
            "found": True,
        }
    )
    return payload


def _export_document() -> dict:
    """把最近一次分析整理成可存档的 JSON 结构（数值与结论都保留原样）。"""
    if not _LAST:
        raise RpcError("还没有分析结果，先选一个音频文件", -32603)

    reading = _LAST.get("reading")
    document = {
        "tool": {
            "id": "bpm-analyzer",
            "library": f"realtime-bpm-analyzer {_LAST.get('library')} (Apache-2.0, Python port)",
            "credit": "https://github.com/dlepaux/realtime-bpm-analyzer",
        },
        "exportedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "analyzedAt": _LAST.get("analyzedAt"),
        "source": {
            "name": _LAST["file"]["name"],
            "path": _LAST["file"]["path"],
            "sizeBytes": None,
            "format": _LAST["file"]["format"],
            "sampleRate": _LAST["file"]["sampleRateText"],
            "channels": _LAST["file"]["channels"],
            "durationSeconds": _LAST["file"]["durationSeconds"],
            "analyzedRange": {
                "startSeconds": _LAST.get("rangeStart"),
                "endSeconds": _LAST.get("rangeEnd"),
            },
            "analyzedSeconds": _LAST["file"]["analyzedSeconds"],
            "decoder": _LAST["file"]["decoder"],
        },
        "analysis": {
            "engine": _LAST.get("engine"),
            "tempoRange": {"min": _LAST.get("tempoMin"), "max": _LAST.get("tempoMax")},
            "range": {
                "startSeconds": _LAST.get("rangeStart"),
                "endSeconds": _LAST.get("rangeEnd"),
            },
            "found": bool(_LAST.get("found")),
        },
    }

    try:
        document["source"]["sizeBytes"] = pathlib.Path(_LAST["file"]["path"]).stat().st_size
    except OSError:
        document["source"]["sizeBytes"] = None

    if reading is None:
        document["analysis"]["bpm"] = None
        document["analysis"]["note"] = "未检测到稳定节拍"
        return document

    audio = getattr(reading, "audio", None)
    document["analysis"].update(
        {
            "bpm": round(float(reading.bpm), 2),
            "bpmExact": round(float(getattr(reading, "bpm_exact", reading.bpm)), 2),
            "confidence": None if getattr(reading, "confidence", None) is None else round(float(reading.confidence), 4),
            "candidates": [
                {"bpm": float(getattr(item, "bpm", 0)), "relation": str(getattr(item, "relation", "other"))}
                for item in (getattr(reading, "candidates", ()) or ())
            ],
            "audio": None if audio is None else {"start": round(float(audio.start), 2), "end": round(float(audio.end), 2)},
        }
    )
    return document


@server.method("bpm.export")
def export(params: dict) -> dict:
    """导出最近一次读数：不给 path 只返回内容（预览 / 剪贴板），给了 path 就原子写入。"""
    document = _export_document()
    content = json.dumps(document, ensure_ascii=False, indent=2) + "\n"
    suggested = file_io.safe_name(pathlib.Path(_LAST["file"]["name"]).stem, ".json")

    raw_path = params.get("path")
    if not isinstance(raw_path, str) or not raw_path.strip():
        return {
            "saved": False,
            "suggestedName": suggested,
            "content": content,
            "bytesText": file_io.human_size(len(content.encode("utf-8"))),
        }

    try:
        saved = file_io.write_text(raw_path, content)
    except (OSError, ValueError) as exc:
        raise RpcError(f"导出失败：{exc}", -32603) from exc

    return {"saved": True, "suggestedName": suggested, "result": saved}


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
