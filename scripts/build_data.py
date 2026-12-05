#!/usr/bin/env python3
"""Build a searchable transcript dataset from YouTube VTT captions.

The source captions are automatic English captions. overlapping rolling captions
are removed, nearby captions are grouped into readable paragraphs, and each
paragraph is translated to Simplified Chinese with Google Translate's public
batch endpoint. Progress is saved so a failed run can be resumed.
"""
from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
SOURCE_VTT = DATA / "en-orig.vtt"
OUTPUT_JSON = DATA / "subtitles.json"
OUTPUT_ZH_VTT = DATA / "zh-cn.vtt"
PROGRESS_JSON = DATA / "translation-progress.json"
PROXY = "http://127.0.0.1:7897"
VIDEO_ID = "ZZ19zhYnDKY"
TITLE = "AIE CODE: Google DeepMind, Anthropic, SpaceXSI, TypeSafe, Lovable, Ramp, etc (System One theme)"
CHANNEL = "AI Engineer"
DURATION = 32300


def parse_timestamp(value: str) -> float:
    value = value.strip()
    if "," in value:
        value = value.replace(",", ".")
    parts = value.split(":")
    if len(parts) == 3:
        h, m, s = parts
        return int(h) * 3600 + int(m) * 60 + float(s)
    if len(parts) == 2:
        m, s = parts
        return int(m) * 60 + float(s)
    return float(value)


def format_timestamp(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def clean_text(lines: list[str]) -> str:
    text = " ".join(lines)
    text = html.unescape(text)
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace(">>", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text


def parse_vtt(path: Path) -> list[dict]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    blocks = re.split(r"\n\s*\n", raw)
    cues: list[dict] = []
    for block in blocks:
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        timing_index = next((i for i, line in enumerate(lines) if "-->" in line), None)
        if timing_index is None:
            continue
        timing = lines[timing_index]
        match = re.match(r"(\S+)\s+-->\s+(\S+)", timing)
        if not match:
            continue
        start = parse_timestamp(match.group(1))
        end = parse_timestamp(match.group(2))
        raw_text = " ".join(lines[timing_index + 1 :])
        # Auto-generated YouTube VTT alternates between a rolling line with
        # inline word timestamps and a clean duplicate containing the full line.
        # The clean duplicate is the readable caption.
        if re.search(r"<\d{2}:\d{2}:\d{2}\.\d{3}>", raw_text):
            continue
        text = clean_text([raw_text])
        if not text or re.fullmatch(r"\d+", text) or end <= start:
            continue
        cues.append({"start": start, "end": end, "en": text})

    # YouTube's auto captions roll the previous line into the next one. Remove
    # exact duplicates and the repeated suffix/prefix overlap between cues.
    deduped: list[dict] = []
    for cue in cues:
        if deduped:
            prev = deduped[-1]
            same = cue["en"].casefold() == prev["en"].casefold()
            overlap = cue["start"] < prev["end"] + 0.75
            if same and overlap:
                prev["end"] = max(prev["end"], cue["end"])
                continue
            prev_words = prev["en"].casefold().split()
            cue_words = cue["en"].casefold().split()
            max_overlap = min(len(prev_words), len(cue_words))
            repeated = 0
            for size in range(max_overlap, 1, -1):
                if prev_words[-size:] == cue_words[:size]:
                    repeated = size
                    break
            if repeated:
                original_words = cue["en"].split()
                cue = {**cue, "en": " ".join(original_words[repeated:])}
                if not cue["en"]:
                    prev["end"] = max(prev["end"], cue["end"])
                    continue
        deduped.append(cue)
    return deduped


def group_cues(cues: list[dict], max_chars: int = 520, max_seconds: float = 42.0) -> list[dict]:
    segments: list[dict] = []
    current: dict | None = None
    for cue in cues:
        if current is None:
            current = {"start": cue["start"], "end": cue["end"], "en": cue["en"]}
            continue
        gap = cue["start"] - current["end"]
        proposed = f"{current['en']} {cue['en']}"
        too_long = len(proposed) > max_chars
        too_wide = cue["end"] - current["start"] > max_seconds
        long_pause = gap > 3.0 and len(current["en"]) > 120
        if too_long or too_wide or long_pause:
            segments.append(current)
            current = {"start": cue["start"], "end": cue["end"], "en": cue["en"]}
        else:
            current["end"] = cue["end"]
            current["en"] = proposed
    if current is not None:
        segments.append(current)
    return segments


def translate_batch(texts: list[str], proxy: str = PROXY) -> list[str]:
    params = [
        ("client", "gtx"),
        ("sl", "en"),
        ("tl", "zh-CN"),
        ("dt", "t"),
    ]
    query = urllib.parse.urlencode(params + [("q", text) for text in texts])
    url = f"https://translate.googleapis.com/translate_a/t?{query}"
    command = [
        "curl",
        "-fsSL",
        "--max-time",
        "90",
        "--retry",
        "5",
        "--retry-delay",
        "3",
        "--proxy",
        proxy,
        url,
    ]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "translation request failed")
    payload = json.loads(result.stdout)
    if not isinstance(payload, list) or len(payload) != len(texts):
        raise RuntimeError(f"translation response mismatch: expected {len(texts)}, got {len(payload) if isinstance(payload, list) else type(payload).__name__}")
    return [str(item) for item in payload]


def load_progress() -> dict:
    if PROGRESS_JSON.exists():
        return json.loads(PROGRESS_JSON.read_text(encoding="utf-8"))
    return {"translations": []}


def save_progress(progress: dict) -> None:
    PROGRESS_JSON.write_text(json.dumps(progress, ensure_ascii=False, indent=2), encoding="utf-8")


def translate_segments(segments: list[dict], batch_size: int, proxy: str) -> list[dict]:
    progress = load_progress()
    translations: list[str] = progress.get("translations", [])
    if len(translations) > len(segments):
        translations = translations[: len(segments)]
    for start in range(len(translations), len(segments), batch_size):
        batch = segments[start : start + batch_size]
        print(f"Translating {start + 1}-{start + len(batch)} / {len(segments)}", flush=True)
        translated = translate_batch([segment["en"] for segment in batch], proxy=proxy)
        translations.extend(translated)
        progress["translations"] = translations
        save_progress(progress)
        time.sleep(0.8)
    output = []
    for segment, zh in zip(segments, translations):
        output.append({**segment, "zh": zh})
    return output


def write_vtt(segments: list[dict], path: Path) -> None:
    lines = ["WEBVTT", "", "Language: zh-CN", "Kind: captions", ""]
    for index, segment in enumerate(segments, start=1):
        lines.append(f"{format_timestamp(segment['start'])} --> {format_timestamp(segment['end'])} align:start position:0%")
        lines.append(segment["zh"])
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--batch-size", type=int, default=12)
    parser.add_argument("--proxy", default=PROXY)
    parser.add_argument("--no-translate", action="store_true", help="parse and group only")
    args = parser.parse_args()

    cues = parse_vtt(SOURCE_VTT)
    segments = group_cues(cues)
    print(f"Parsed {len(cues)} cues into {len(segments)} segments", flush=True)
    if args.no_translate:
        print(json.dumps(segments[:3], ensure_ascii=False, indent=2))
        return

    translated = translate_segments(segments, batch_size=args.batch_size, proxy=args.proxy)
    dataset = {
        "videoId": VIDEO_ID,
        "title": TITLE,
        "channel": CHANNEL,
        "duration": DURATION,
        "source": f"https://www.youtube.com/watch?v={VIDEO_ID}",
        "translation": "Google Translate machine translation from YouTube automatic English captions",
        "segments": translated,
    }
    OUTPUT_JSON.write_text(json.dumps(dataset, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    write_vtt(translated, OUTPUT_ZH_VTT)
    print(f"Wrote {OUTPUT_JSON} ({OUTPUT_JSON.stat().st_size:,} bytes)", flush=True)
    print(f"Wrote {OUTPUT_ZH_VTT} ({OUTPUT_ZH_VTT.stat().st_size:,} bytes)", flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
