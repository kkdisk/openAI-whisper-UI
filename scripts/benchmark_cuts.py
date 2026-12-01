"""以實際錄音的切點裁出短片段，比較切點後文參考（B）與切點核對（C）；不下載模型。

用法：
  python scripts/benchmark_cuts.py extract SOURCE --job JOB_ID --output temp\\cuts
      [--reference 既有逐字稿.md]
  python scripts/benchmark_cuts.py run temp\\cuts --model large-v3-turbo --threads 8
  python scripts/benchmark_cuts.py run temp\\cuts --model breeze-asr-25 --device cuda
  python scripts/benchmark_cuts.py report temp\\cuts

extract 依任務紀錄的切點，為每個切點裁出 clip_block_sec + tail_sec 秒的 16 kHz WAV。
片段起點選在「原區塊起點 + 原 block_sec − clip_block_sec」，以 block_sec=clip_block_sec
重跑時，切點搜尋視窗與原執行完全相同，因此會切在同一位置；片段樣本直接取自正式解碼
流程，不經重新編碼。輸出含會議錄音與逐字稿，請放在 temp/ 等不提交的目錄。
"""

import argparse
import hashlib
import json
import re
import sys
import time
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import TRANSCRIPTION_MODELS, Settings
from app.formatter import timestamp
from app.rolling import CUT_CHECK_REASONS, SAMPLE_RATE, iter_pcm
from app.schemas import JobRequest

MAX_DURATION_SEC = 12 * 3600
PROFILES = {
    # C 兩組都開：baseline 用來看 C 能否抓出舊版的塊尾生成，lookahead 看 B 的效果。
    "baseline": {"lookahead_sec": 0.0},
    "lookahead": {"lookahead_sec": 5.0},
}
CONTEXT_SEC = 20  # 報告列出切點前後的範圍


# --- 共用小工具（有單元測試） ----------------------------------------------


def clip_windows(boundaries, block_sec, clip_block_sec, tail_sec):
    """每個切點一個片段：（原區塊起點, 原切點, 片段起點, 片段終點）。"""
    starts = [0.0, *boundaries[:-1]]
    rows = []
    for block_start, cut in zip(starts, boundaries, strict=True):
        clip_start = block_start + block_sec - clip_block_sec
        rows.append((block_start, cut, clip_start, clip_start + clip_block_sec + tail_sec))
    return rows


_LINE = re.compile(r"^\[(\d{2}):(\d{2}):(\d{2})\] (.*)$")


def reference_lines(path: Path) -> list[tuple[float, str]]:
    """讀取本工具匯出的 TXT／MD 逐字稿行；時間未設定的人工新增句略過。"""
    rows = []
    for line in path.read_text("utf-8").splitlines():
        match = _LINE.match(line.strip())
        if match:
            h, m, s, text = match.groups()
            rows.append((int(h) * 3600 + int(m) * 60 + int(s), text))
    return rows


def lines_between(rows, start, end):
    return [{"start_sec": t, "text": text} for t, text in rows if start <= t < end]


def extract_clips(source: Path, windows, output: Path, cancelled=lambda: False):
    """一次串流解碼，寫出每個片段的 16 kHz mono s16 WAV；回傳每段樣本數。"""
    ranges = [(int(round(a * SAMPLE_RATE)), int(round(b * SAMPLE_RATE))) for a, b in windows]
    parts: list[list[np.ndarray]] = [[] for _ in ranges]
    position = 0
    for array in iter_pcm(source, MAX_DURATION_SEC, cancelled):
        end = position + array.size
        for index, (a, b) in enumerate(ranges):
            if a < end and b > position:
                parts[index].append(array[max(0, a - position) : min(array.size, b - position)])
        position = end
        if position >= max(b for _, b in ranges):
            break
    counts = []
    for index, chunks in enumerate(parts):
        samples = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
        pcm = np.round(samples * 32768.0).clip(-32768, 32767).astype("<i2")
        with wave.open(str(output / f"clip_{index + 1:02d}.wav"), "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(SAMPLE_RATE)
            handle.writeframes(pcm.tobytes())
        counts.append(int(pcm.size))
    return counts


def run_label(model: str, device: str) -> str:
    """結果檔名與報告用的組別名；CPU 維持原檔名，與既有結果相容。"""
    return model if device == "cpu" else f"{model}-{device}"


def actual_device(events) -> dict:
    """取最後一次 device 事件：載入模型後回報的實際裝置與精度。"""
    payload = next((p for k, p in reversed(events) if k == "device"), {})
    return {
        "actual_device": payload.get("actual_device"),
        "actual_device_index": payload.get("actual_device_index"),
        "compute_type": payload.get("compute_type"),
    }


def device_text(result: dict) -> str:
    device = result.get("actual_device") or "未記錄"
    if result.get("actual_device_index") is not None:
        device += f":{result['actual_device_index']}"
    return f"{device}／{result['compute_type']}" if result.get("compute_type") else device


def verdict(check) -> str:
    """一致，或不一致的原因；舊結果沒有 reasons。"""
    if check["agree"]:
        return f"一致（{check['score']:.2f}）"
    reasons = "、".join(CUT_CHECK_REASONS.get(r, r) for r in check.get("reasons", []))
    return f"不一致：{reasons or '相符率低'}（{check['score']:.2f}）"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# --- extract ------------------------------------------------------------------


def command_extract(args):
    job_dir = Path("data") / "jobs" / args.job
    meta = json.loads((job_dir / "metadata.json").read_text("utf-8"))
    boundaries = meta.get("boundaries_sec") or []
    if not boundaries:
        raise SystemExit("任務沒有切點紀錄；請選擇分段辨識的任務。")
    block_sec = meta.get("block_sec") or 600
    windows = clip_windows(boundaries, block_sec, args.clip_block, args.tail)
    original = [json.loads(line) for line in (job_dir / "segments.jsonl").open(encoding="utf-8")]
    reference = reference_lines(args.reference) if args.reference else []
    args.output.mkdir(parents=True, exist_ok=False)
    print(f"解碼並裁切 {len(windows)} 段…", flush=True)
    counts = extract_clips(args.source, [(a, b) for _, _, a, b in windows], args.output)
    clips = []
    for index, ((block_start, cut, start, end), count) in enumerate(
        zip(windows, counts, strict=True), 1
    ):
        lo, hi = cut - CONTEXT_SEC, cut + CONTEXT_SEC
        clips.append(
            {
                "name": f"clip_{index:02d}",
                "original_block_start_sec": block_start,
                "original_cut_sec": cut,
                "clip_start_sec": start,
                "clip_end_sec": end,
                "samples": count,
                "original_segments": [
                    {k: s[k] for k in ("segment_id", "start_sec", "end_sec", "raw_text")}
                    for s in original
                    if lo <= s["start_sec"] < hi
                ],
                "reference": lines_between(reference, lo, hi),
            }
        )
    manifest = {
        "source_name": args.source.name,
        "source_sha256": sha256(args.source),
        "job_id": args.job,
        "original_model": meta["request"]["model"],
        "original_block_sec": block_sec,
        "clip_block_sec": args.clip_block,
        "tail_sec": args.tail,
        "reference_name": args.reference.name if args.reference else None,
        "clips": clips,
    }
    (args.output / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), "utf-8"
    )
    print(f"完成：{args.output}", flush=True)


# --- run ----------------------------------------------------------------------


def command_run(args):
    from app.transcriber import transcribe

    manifest = json.loads((args.directory / "manifest.json").read_text("utf-8"))
    results = args.directory / "results"
    results.mkdir(exist_ok=True)
    request = JobRequest(
        source_name="clip.wav",
        expected_bytes=1,
        model=args.model,
        device=args.device,
        compute_type=args.compute_type,
        device_index=args.device_index,
        cpu_threads=args.threads,
        language=args.language,
        terms=args.terms,
    )
    names = args.clips or [c["name"] for c in manifest["clips"]]
    label = run_label(args.model, args.device)
    for name in names:
        for profile in args.profiles:
            target = results / f"{name}__{label}__{profile}.json"
            if target.exists():
                print(f"略過已完成：{target.name}", flush=True)
                continue
            settings = Settings(
                segmentation="rolling",
                block_sec=manifest["clip_block_sec"],
                boundary_search_sec=args.search,
                cut_check_sec=args.cut_check,
                **PROFILES[profile],
            )
            events = []
            started = time.perf_counter()
            transcribe(
                args.directory / f"{name}.wav",
                request,
                settings,
                lambda kind, payload, events=events: events.append([kind, payload]),
                lambda: False,
            )
            elapsed = time.perf_counter() - started
            device = actual_device(events)
            checks = [p for k, p in events if k == "cut_check"]
            summary = "、".join(verdict(c) for c in checks)
            print(
                f"{name} {profile}（{device_text(device)}）："
                f"{elapsed:.0f} 秒；核對 {summary or '無'}",
                flush=True,
            )
            target.write_text(
                json.dumps(
                    {
                        "profile": profile,
                        "model": args.model,
                        "label": label,
                        **device,
                        "elapsed_sec": elapsed,
                        "settings": PROFILES[profile],
                        "events": events,
                    },
                    ensure_ascii=False,
                ),
                "utf-8",
            )


# --- report -------------------------------------------------------------------


def summarize(manifest_clip, result):
    offset = manifest_clip["clip_start_sec"]
    events = result["events"]
    segments = [p for k, p in events if k == "segment"]
    blocks = [p for k, p in events if k == "block"]
    cut = offset + blocks[1]["offset_sec"] if len(blocks) > 1 else None
    warnings = [p["code"] for k, p in events if k == "warning"]
    return {
        "cut_sec": cut,
        "segments": [
            {**s, "start_sec": s["start_sec"] + offset, "end_sec": s["end_sec"] + offset}
            for s in segments
        ],
        "adjusted": sum(w.startswith("timestamp_adjusted") for w in warnings),
        "end_clamped": sum(b.get("end_clamped", 0) for b in blocks),
        "outside": sum(s["outside_audio"] for s in segments),
        "checks": [p for k, p in events if k == "cut_check"],
        "elapsed_sec": result["elapsed_sec"],
    }


def segment_lines(rows, lo, hi, key="raw_text"):
    lines = []
    for row in rows:
        if lo <= row["start_sec"] < hi:
            flag = "（無對應音訊）" if row.get("outside_audio") else ""
            lines.append(f"    [{timestamp(row['start_sec'])}] {row[key]}{flag}")
    return lines or ["    （無）"]


def command_report(args):
    manifest = json.loads((args.directory / "manifest.json").read_text("utf-8"))
    out = [
        "# 切點 B／C 實測比較",
        "",
        f"- 來源：{manifest['source_name']}（SHA-256 {manifest['source_sha256'][:12]}…）",
        f"- 原任務：{manifest['job_id']}，模型 {manifest['original_model']}，"
        f"區塊 {manifest['original_block_sec']:g} 秒",
        f"- 片段：每段 {manifest['clip_block_sec'] + manifest['tail_sec']:g} 秒，"
        f"以 block_sec={manifest['clip_block_sec']:g} 重跑以重現原切點",
        f"- 參考稿：{manifest['reference_name'] or '無'}",
        "",
    ]
    table = [
        "| 片段 | 原切點 | 重現切點 | 組別 | 時間調整 | 塊尾截齊 | 無對應音訊 | 核對 | 耗時 |",
        "|---|---|---|---|---:|---:|---:|---|---:|",
    ]
    details = []
    for clip in manifest["clips"]:
        cut = clip["original_cut_sec"]
        lo, hi = cut - CONTEXT_SEC, cut + CONTEXT_SEC
        details += [f"## {clip['name']}：切點 {timestamp(cut)}", "", "原執行："]
        details += segment_lines(clip["original_segments"], lo, hi)
        details += ["", f"參考稿（{manifest['reference_name'] or '無'}）："]
        details += segment_lines(clip["reference"], lo, hi, "text")
        for path in sorted((args.directory / "results").glob(f"{clip['name']}__*.json")):
            result = json.loads(path.read_text("utf-8"))
            s = summarize(clip, result)
            label = result.get("label", result["model"])
            device = device_text(actual_device(result["events"]))
            group = f"{result['profile']}／{label}（{device}）"
            checks = "、".join(verdict(c) for c in s["checks"]) or "—"
            reproduced = timestamp(s["cut_sec"]) if s["cut_sec"] is not None else "—"
            same = "" if s["cut_sec"] is None or abs(s["cut_sec"] - cut) < 0.01 else "（不同）"
            table.append(
                f"| {clip['name']} | {timestamp(cut)} | {reproduced}{same} | "
                f"{group} | {s['adjusted']} | {s['end_clamped']} | "
                f"{s['outside']} | {checks} | {s['elapsed_sec']:.0f} 秒 |"
            )
            details += ["", f"{group}："]
            details += segment_lines(s["segments"], lo, hi)
            for check in s["checks"]:
                details.append(
                    f"    核對 {verdict(check)}，"
                    f"範圍 {timestamp(check['start_sec'] + clip['clip_start_sec'])}～"
                    f"{timestamp(check['end_sec'] + clip['clip_start_sec'])}："
                    f"{check['raw_text'] or '（無文字）'}"
                )
        details.append("")
    text = "\n".join(out + table + [""] + details)
    (args.directory / "report.md").write_text(text, "utf-8")
    print(f"報告：{args.directory / 'report.md'}", flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    extract = sub.add_parser("extract")
    extract.add_argument("source", type=Path)
    extract.add_argument("--job", required=True)
    extract.add_argument("--output", type=Path, required=True)
    extract.add_argument("--reference", type=Path)
    extract.add_argument("--clip-block", type=float, default=120)
    extract.add_argument("--tail", type=float, default=80)
    run = sub.add_parser("run")
    run.add_argument("directory", type=Path)
    run.add_argument("--model", choices=TRANSCRIPTION_MODELS, default="large-v3-turbo")
    run.add_argument("--threads", type=int, choices=(4, 6, 8), default=8)
    # 刻意不提供 auto：指定 cuda 失敗時直接報錯，不讓 GPU 組以 CPU 結果冒充。
    run.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    run.add_argument("--compute-type", choices=("auto", "int8_float16", "float16"), default="auto")
    run.add_argument("--device-index", type=int, default=0)
    run.add_argument("--language", default="zh")
    run.add_argument("--terms", default="")
    run.add_argument("--search", type=float, default=30)
    run.add_argument("--cut-check", type=float, default=15)
    run.add_argument("--profiles", nargs="+", choices=tuple(PROFILES), default=list(PROFILES))
    run.add_argument("--clips", nargs="+")
    report = sub.add_parser("report")
    report.add_argument("directory", type=Path)
    args = parser.parse_args(argv)
    {"extract": command_extract, "run": command_run, "report": command_report}[args.command](args)


if __name__ == "__main__":
    main()
