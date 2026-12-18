# code2video lyric chunker © 2026 4everzz — https://github.com/4everzz/code2video | PolyForm Noncommercial 1.0.0; noncommercial use only; see LICENSE and NOTICE.md.
"""把 LRC / 带时间的歌词行合成分句片段，默认每段至少 5 秒。

规则：不拆歌词行。从段落起点逐句累计；跨过 min_seconds 边界的句子整句带入当前段。
末尾不足 min_seconds 的尾巴并回前一段；整首歌本身不足 min_seconds 时保留为一段并标记。
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

TIME_TAG = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")


def parse_lrc(text: str) -> list[dict]:
    """解析 LRC，保留原文句序；同一行多个时间标签会展开成多条。"""
    rows: list[tuple[float, int, str]] = []
    order = 0
    for raw in text.lstrip("\ufeff").splitlines():
        times = TIME_TAG.findall(raw)
        if not times:
            continue
        lyric = TIME_TAG.sub("", raw).strip()
        if not lyric:
            continue
        for minutes, seconds in times:
            start = round(int(minutes) * 60 + float(seconds), 3)
            rows.append((start, order, lyric))
            order += 1
    rows.sort(key=lambda item: (item[0], item[1]))
    return [{"start": start, "text": lyric} for start, _, lyric in rows]


def _normalize_lines(lines: list[dict], song_end: float | None) -> list[dict]:
    clean = [raw for raw in lines if str(raw.get("text", "")).strip()]
    prepared: list[dict] = []
    for i, raw in enumerate(clean):
        start = float(raw["start"])
        explicit_end = raw.get("end")
        next_start = float(clean[i + 1]["start"]) if i + 1 < len(clean) else None
        if explicit_end is not None and float(explicit_end) > start:
            end = float(explicit_end)
        elif next_start is not None and next_start > start:
            end = next_start
        elif song_end is not None and float(song_end) > start:
            end = float(song_end)
        else:
            end = start
        prepared.append({"start": start, "end": end, "text": str(raw["text"]).strip()})
    return prepared


def _make_chunk(lines: list[dict], min_seconds: float) -> dict:
    start = float(lines[0]["start"])
    end = float(lines[-1]["end"])
    duration = round(end - start, 3)
    return {
        "start": round(start, 3),
        "end": round(end, 3),
        "duration": duration,
        "meetsMin": duration + 1e-9 >= min_seconds,
        "text": " / ".join(line["text"] for line in lines),
        "lines": [
            {"start": round(float(line["start"]), 3), "end": round(float(line["end"]), 3), "text": line["text"]}
            for line in lines
        ],
    }


def group_lyric_lines(lines: list[dict], min_seconds: float = 5.0, song_end: float | None = None) -> list[dict]:
    """贪心整句合并：每段 >= min_seconds，不切分任何一行。

    lines: [{"start": 秒, "end": 可选秒, "text": 原句}, ...]，按开始时间排序。
    LRC 没有行尾时间时，用下一行开始时间；最后一行用 song_end（MP3 总时长）。
    """
    if min_seconds <= 0:
        raise ValueError("min_seconds 必须大于 0")
    prepared = _normalize_lines(lines, song_end)
    if not prepared:
        return []
    groups: list[list[dict]] = []
    i = 0
    n = len(prepared)
    while i < n:
        chunk_start = float(prepared[i]["start"])
        j = i
        while j < n and float(prepared[j]["end"]) - chunk_start < min_seconds:
            j += 1
        if j == n:
            if groups:
                groups[-1].extend(prepared[i:n])
            else:
                groups.append(prepared[i:n])
            break
        groups.append(prepared[i:j + 1])
        i = j + 1
    return [_make_chunk(group, min_seconds) for group in groups]


def main() -> None:
    parser = argparse.ArgumentParser(description="把 LRC 歌词按整句合成每段至少 N 秒的分句片段")
    parser.add_argument("lrc", type=Path, help="LRC 文件路径")
    parser.add_argument("--min-seconds", type=float, default=5.0, help="每段最短秒数，默认 5")
    parser.add_argument("--song-end", type=float, help="歌曲总时长（秒）；建议从 MP3 实测后传入")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()
    lines = parse_lrc(args.lrc.read_text(encoding="utf-8-sig"))
    chunks = group_lyric_lines(lines, args.min_seconds, args.song_end)
    if args.json:
        print(json.dumps(chunks, ensure_ascii=False, indent=2))
        return
    for i, chunk in enumerate(chunks, 1):
        flag = "" if chunk["meetsMin"] else "  [不足阈值，请补 song-end 或人工检查]"
        print(f"{i:02d}  {chunk['start']:7.3f}–{chunk['end']:7.3f}  {chunk['duration']:6.3f}s  {chunk['text']}{flag}")


if __name__ == "__main__":
    main()
