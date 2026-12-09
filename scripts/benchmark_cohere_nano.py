"""在 CPU 上比較 large-v3-turbo 與 Cohere Transcribe 2 Nano（GGUF／CrispASR）的速度與字錯率。

turbo 使用產品的 faster-whisper 設定（int8、beam 5、VAD、中文引導句）；
Nano 透過外部 crispasr 執行檔執行，不下載模型，也不改動產品預設。

範例：
  uv run python scripts/benchmark_cohere_nano.py meeting.m4a --output temp/nano-vs-turbo ^
    --crispasr C:/tools/crispasr/crispasr.exe ^
    --nano-model C:/models/cohere-transcribe-2-nano-q8_0.gguf ^
    --reference meeting-reference.txt
"""

import argparse
import hashlib
import json
import platform
import statistics
import subprocess
import sys
import time
import unicodedata
import wave
from importlib.metadata import version
from pathlib import Path

import numpy as np
from opencc import OpenCC

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings
from app.models import model_path, offline_mode
from app.schemas import JobRequest
from app.transcriber import decode_media, transcription_options

TURBO = "large-v3-turbo"
_TO_SIMPLIFIED = OpenCC("t2s")
_TO_TRADITIONAL = OpenCC("s2t")


def normalize(text: str) -> str:
    """統一轉簡體、去標點空白並轉小寫，讓簡繁與標點差異不計入字錯率。

    產品的 convert_text 只轉部分字（如「确」不轉），比對時改用完整的 t2s。
    """
    text = _TO_SIMPLIFIED.convert(unicodedata.normalize("NFKC", text)).lower()
    return "".join(c for c in text if unicodedata.category(c)[0] in {"L", "N"})


def cer(reference: str, hypothesis: str) -> float:
    ref, hyp = normalize(reference), normalize(hypothesis)
    if not ref:
        raise ValueError("參考稿正規化後為空")
    previous = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        current = [i]
        for j, h in enumerate(hyp, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (r != h)))
        previous = current
    return previous[-1] / len(ref)


def write_wav(path: Path, audio: np.ndarray) -> None:
    pcm = np.clip(np.rint(audio * 32768), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(pcm.tobytes())


def run_turbo(audio, options, threads):
    from faster_whisper import WhisperModel

    started = time.perf_counter()
    model = WhisperModel(
        str(model_path(Settings(), TURBO)),
        device="cpu",
        compute_type="int8",
        cpu_threads=threads,
        local_files_only=True,
    )
    loaded = time.perf_counter()
    segments, _ = model.transcribe(audio, **options)
    text = "\n".join(segment.text.strip() for segment in segments)
    finished = time.perf_counter()
    return text, {"load_sec": loaded - started, "total_sec": finished - started}


def run_nano(crispasr, model, wav, output_base, threads, language, mode):
    command = [
        str(crispasr),
        "-m", str(model),
        "-f", str(wav),
        "-l", language,
        "-t", str(threads),
        "-otxt",
        "-of", str(output_base),
        "-np",
        "--transcript-mode", mode,
    ]  # fmt: skip
    started = time.perf_counter()
    completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8",
                               errors="replace")  # fmt: skip
    total = time.perf_counter() - started
    log = output_base.with_suffix(".log")
    log.write_text(
        " ".join(command) + "\n\n" + completed.stdout + "\n" + completed.stderr, encoding="utf-8"
    )
    if completed.returncode:
        raise RuntimeError(f"crispasr 結束碼 {completed.returncode}，詳見 {log}")
    text_file = output_base.with_suffix(".txt")
    if not text_file.is_file():
        raise RuntimeError(f"crispasr 沒有產生 {text_file}，詳見 {log}")
    # 包含模型載入；CrispASR 無法分開計時，turbo 另外報告 total_sec 以便同基準比較。
    return text_file.read_text("utf-8").strip(), {"total_sec": total}


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("audio", type=Path)
    parser.add_argument("--output", type=Path, required=True, help="新的結果目錄，不覆蓋既有資料")
    parser.add_argument("--crispasr", type=Path, required=True, help="crispasr.exe 路徑")
    parser.add_argument("--nano-model", type=Path, required=True, help="Nano 的 .gguf 檔")
    parser.add_argument("--reference", type=Path, help="人工校對逐字稿（UTF-8），用來計算字錯率")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--runs", type=int, default=1, help="每個模型重跑次數，取中位數")
    parser.add_argument("--start", type=float, default=0, help="只取片段：起點秒數")
    parser.add_argument("--duration", type=float, help="只取片段：長度秒數")
    parser.add_argument(
        "--engines", nargs="+", choices=("turbo", "nano"), default=["turbo", "nano"]
    )
    parser.add_argument("--terms", default="", help="turbo 的術語提示（同 UI）；Nano 不支援")
    parser.add_argument(
        "--nano-mode",
        choices=("verbatim", "clean"),
        default="verbatim",
        help="Nano 逐字（保留語助詞與重複）或 clean（去除語助詞）",
    )
    parser.add_argument(
        "--turbo-language",
        choices=("zh", "mixed", "auto"),
        default="zh",
        help="與 UI 語言選項相同；中英混合會議可用 mixed（Nano 固定 zh）",
    )
    args = parser.parse_args()
    for path, label in ((args.audio, "音訊"), (args.crispasr, "crispasr"),
                        (args.nano_model, "Nano 模型")):  # fmt: skip
        if (label != "音訊" and "nano" not in args.engines) or path.is_file():
            continue
        parser.error(f"找不到{label}：{path}")
    if args.reference and not args.reference.is_file():
        parser.error("找不到參考稿")
    if args.runs < 1 or args.threads < 1 or args.start < 0:
        parser.error("runs、threads 須為正數，start 不可為負")

    offline_mode()
    audio = decode_media(args.audio, Settings().max_duration_sec)
    end = None if args.duration is None else round((args.start + args.duration) * 16000)
    audio = audio[round(args.start * 16000) : end]
    if not len(audio):
        parser.error("選取的音訊為空")
    duration = len(audio) / 16000
    args.output.mkdir(parents=True, exist_ok=False)
    wav = args.output / "input-16k.wav"
    write_wav(wav, audio)
    reference = args.reference.read_text("utf-8") if args.reference else None

    options = transcription_options(
        JobRequest(
            source_name=args.audio.name,
            expected_bytes=1,
            language=args.turbo_language,
            terms=args.terms,
        )
    )
    manifest = {
        "audio": args.audio.name,
        "clip_start_sec": args.start,
        "duration_sec": duration,
        "pcm_sha256": hashlib.sha256(wav.read_bytes()).hexdigest(),
        "threads": args.threads,
        "runs": args.runs,
        "platform": platform.platform(),
        "processor": platform.processor(),
        "python": platform.python_version(),
        "turbo": {
            "model": TURBO,
            "device": "cpu",
            "compute_type": "int8",
            "options": options,
            "versions": {n: version(n) for n in ("faster-whisper", "ctranslate2")},
        },
        "nano": {
            "crispasr": str(args.crispasr),
            "model_file": args.nano_model.name,
            "language": "zh",
            "transcript_mode": args.nano_mode,
        },
        "notice": (
            "total_sec 含模型載入；RTFx = 音訊長度 ÷ total_sec。"
            "turbo 有 VAD 與引導句，Nano 沒有；CER 比較前兩邊都轉繁體並去除標點。"
        ),
    }
    (args.output / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    summary = {}
    for engine in args.engines:
        timings, text = [], ""
        for run in range(1, args.runs + 1):
            print(f"START {engine} run {run}/{args.runs}", flush=True)
            if engine == "turbo":
                text, timing = run_turbo(audio, options, args.threads)
            else:
                text, timing = run_nano(
                    args.crispasr, args.nano_model, wav,
                    args.output / f"nano-run{run}", args.threads, "zh", args.nano_mode,
                )  # fmt: skip
            timings.append(timing)
            print(f"{engine} run {run}: {timing['total_sec']:.1f}s", flush=True)
        (args.output / f"{engine}.txt").write_text(text + "\n", encoding="utf-8")
        (args.output / f"{engine}-zh-Hant.txt").write_text(
            _TO_TRADITIONAL.convert(text) + "\n", encoding="utf-8"
        )
        total = statistics.median(t["total_sec"] for t in timings)
        result = {
            "runs": timings,
            "median_total_sec": total,
            "rtfx": duration / total,
            "characters": len(normalize(text)),
        }
        if reference is not None:
            result["cer"] = cer(reference, text)
        summary[engine] = result

    (args.output / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\n音訊長度 {duration:.1f}s，執行緒 {args.threads}，每模型 {args.runs} 次（取中位數）")
    print(f"{'模型':<8}{'總耗時(s)':>12}{'RTFx':>8}{'字數':>8}{'CER':>9}")
    for engine, result in summary.items():
        rate = f"{result['cer']:.2%}" if "cer" in result else "-"
        print(
            f"{engine:<8}{result['median_total_sec']:>12.1f}{result['rtfx']:>8.2f}"
            f"{result['characters']:>8}{rate:>9}"
        )
    print(f"\n結果目錄：{args.output.resolve()}")


if __name__ == "__main__":
    main()
