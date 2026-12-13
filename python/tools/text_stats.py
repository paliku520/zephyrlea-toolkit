"""文本统计 —— 所有计数、词频、阅读时长都在后端算完再交给前端。

中文与拉丁文分开统计：CJK 按「字」计，拉丁按「词」计，
阅读时长用 350 字/分钟（中文）+ 200 词/分钟（英文）粗估。
"""

from __future__ import annotations

import pathlib
import re
import sys
from collections import Counter

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from rpc import RpcError, Server  # noqa: E402

server = Server("text-stats", "0.1.0")

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
LATIN_WORD_RE = re.compile(r"[A-Za-z][A-Za-z0-9'’_-]*")
WHITESPACE_RE = re.compile(r"\s")

CJK_PER_MINUTE = 350
WORD_PER_MINUTE = 200


@server.method("text.stats")
def stats(params: dict) -> dict:
    text = params.get("text", "")
    if not isinstance(text, str):
        raise RpcError("text 必须是字符串", -32602)

    lines = text.splitlines()
    cjk_count = len(CJK_RE.findall(text))
    latin_words = LATIN_WORD_RE.findall(text)
    word_count = len(latin_words)

    minutes = cjk_count / CJK_PER_MINUTE + word_count / WORD_PER_MINUTE
    if minutes <= 0:
        reading = "0 秒"
    elif minutes < 1:
        reading = f"{max(1, round(minutes * 60))} 秒"
    else:
        whole = int(minutes)
        rest = round((minutes - whole) * 60)
        reading = f"{whole} 分 {rest} 秒"

    counter = Counter(word.lower() for word in latin_words)
    top_words = [
        {"word": word, "count": count}
        for word, count in counter.most_common(8)
    ]

    return {
        "summary": [
            {"label": "字符数（含空格）", "value": str(len(text))},
            {"label": "字符数（不含空白）", "value": str(len(WHITESPACE_RE.sub("", text)))},
            {"label": "行数", "value": str(len(lines))},
            {"label": "非空行数", "value": str(sum(1 for line in lines if line.strip()))},
            {"label": "中文字数", "value": str(cjk_count)},
            {"label": "英文词数", "value": str(word_count)},
            {"label": "预计阅读时长", "value": reading},
        ],
        "topWords": top_words,
        "empty": not text.strip(),
    }


if __name__ == "__main__":
    raise SystemExit(server.serve_forever())
