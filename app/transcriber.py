"""在工作子程序內進行離線解碼與辨識。"""

import json
from importlib.metadata import version
from pathlib import Path

import numpy as np

from app.config import Settings
from app.devices import CUDA_ERRORS, cuda_error, select_device
from app.formatter import convert_text
from app.models import model_path, offline_mode
from app.schemas import AppError, JobRequest, TranscriptSegment

# 中文引導句（繁體）同時引導模型輸出繁體；自動偵測與多語交替多用於中文為主的會議，一併保留。
CHINESE_PROMPT_LANGUAGES = {"zh", "yue", "auto", "mixed"}


def transcription_options(request: JobRequest) -> dict:
    terms = request.terms.strip()
    prompt = (
        f"這是一場中文為主、包含英文專有名詞的會議。 {terms}".strip()
        if request.language in CHINESE_PROMPT_LANGUAGES
        else terms
    )
    return {
        "language": None if request.language in {"auto", "mixed"} else request.language,
        "task": "transcribe",
        "beam_size": 5,
        # 空字串仍會被 faster-whisper 編碼成一個空白 token，沒有提示時傳 None。
        "initial_prompt": prompt or None,
        "vad_filter": True,
        "multilingual": request.language == "mixed",
        "condition_on_previous_text": request.condition_on_previous_text,
    }


def decode_media(path: Path, max_duration_sec: int, cancelled=lambda: False):
    import av
    import numpy as np

    chunks = []
    count = 0
    try:
        with av.open(str(path)) as container:
            if not container.streams.audio:
                raise AppError("no_audio", "檔案沒有可辨識的音軌。")
            stream = container.streams.audio[0]
            if stream.duration and stream.time_base:
                if float(stream.duration * stream.time_base) > max_duration_sec:
                    raise AppError("duration_limit", "音軌超過允許的時長。")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            for frame in container.decode(stream):
                if cancelled():
                    raise AppError("cancelled", "已取消。")
                for out in resampler.resample(frame):
                    array = out.to_ndarray().reshape(-1)
                    count += array.size
                    if count > max_duration_sec * 16000:
                        raise AppError("duration_limit", "音軌超過允許的時長。")
                    chunks.append(array.copy())
            for out in resampler.resample(None):
                array = out.to_ndarray().reshape(-1)
                count += array.size
                chunks.append(array.copy())
    except AppError:
        raise
    except Exception as exc:
        raise AppError("decode_failed", "無法解碼音軌，可能損毀或編碼不支援。") from exc
    if count == 0:
        raise AppError("empty_audio", "音軌沒有有效音訊。")
    if count > max_duration_sec * 16000:
        raise AppError("duration_limit", "音軌超過允許的時長。")
    return np.concatenate(chunks).astype("float32") / 32768.0


def controlled_segments(segments, cancelled):
    """取下一筆前暫停；不丟棄已由原生推論產生的片段。"""
    iterator = iter(segments)
    while not cancelled():
        checkpoint = getattr(cancelled, "checkpoint", None)
        if checkpoint is not None and not checkpoint():
            return
        try:
            segment = next(iterator)
        except StopIteration:
            return
        if cancelled():
            return
        yield segment


def transcribe(
    path: Path, request: JobRequest, settings: Settings, emit, cancelled, resume: dict | None = None
):
    """resume 為 H50a 續跑資訊：from_sec、first_segment_id、context_text、expected_duration_sec。"""
    selection = select_device(request.device, request.compute_type, request.device_index)
    emit(
        "device",
        {
            "actual_device": selection.device,
            "actual_device_index": selection.device_index if selection.device == "cuda" else None,
            "compute_type": selection.compute_type,
            "fallback_reason": selection.fallback_reason,
        },
    )
    try:
        _transcribe(path, request, settings, emit, cancelled, selection, resume)
    except Exception as exc:
        code = cuda_error(exc) if selection.device == "cuda" else None
        if code:
            raise AppError(code, CUDA_ERRORS[code]) from exc
        raise


def _transcribe(path, request, settings, emit, cancelled, selection, resume=None):
    offline_mode()
    emit("status", {"status": "loading_model"})
    from faster_whisper import WhisperModel
    from faster_whisper.vad import get_vad_model

    try:
        get_vad_model()
    except Exception as exc:
        raise AppError(
            "vad_unavailable", "VAD 資產或 onnxruntime 無法載入，請重新準備套件環境。"
        ) from exc

    directory = model_path(settings, request.model)
    model = WhisperModel(
        str(directory),
        **selection.model_kwargs(),
        cpu_threads=request.cpu_threads,
        local_files_only=True,
    )
    options = transcription_options(request)
    underlying = getattr(model, "model", None)
    if underlying is not None:
        emit(
            "device",
            {
                "actual_device": selection.device,
                "actual_device_index": selection.device_index
                if selection.device == "cuda"
                else None,
                "compute_type": str(underlying.compute_type),
                "fallback_reason": selection.fallback_reason,
            },
        )
    prompt = options["initial_prompt"] or ""
    if prompt:
        tokens = model.hf_tokenizer.encode(" " + prompt).ids
        if len(tokens) > settings.prompt_tokens:
            raise AppError("prompt_limit", "專有名詞提示過長，請縮短至完整提示 200 tokens 以內。")
    emit("status", {"status": "decoding"})
    if settings.segmentation == "rolling":
        _transcribe_rolling(model, directory, path, request, settings, emit, cancelled, resume)
        return
    offset_sec, first_id = 0.0, 1
    if resume is None:
        audio = decode_media(path, settings.max_duration_sec, cancelled)
        total_samples = len(audio)
    else:
        from app.rolling import context_prompt, decode_from

        offset_sec, first_id = float(resume["from_sec"]), int(resume["first_segment_id"])
        audio, total_samples = decode_from(path, settings.max_duration_sec, offset_sec, cancelled)
        expected = resume.get("expected_duration_sec")
        if expected is not None and abs(total_samples / 16000 - expected) > 1.0:
            raise AppError("source_mismatch", SOURCE_MISMATCH)
        if request.condition_on_previous_text and resume.get("context_text"):
            options["initial_prompt"] = context_prompt(
                prompt, resume["context_text"], token_encoder(model)
            )
    emit("info", run_info(directory, total_samples / 16000))
    if cancelled():
        return
    emit("status", {"status": "transcribing"})
    if len(audio) == 0:
        return  # 已保存位置即為音軌結尾，沒有剩餘音訊。
    segments, _ = model.transcribe(audio, **options)
    for i, segment in enumerate(controlled_segments(segments, cancelled), first_id):
        if cancelled():
            return
        emit(
            "segment",
            segment_payload(
                i, offset_sec + segment.start, offset_sec + segment.end, segment.text, request
            ),
        )


SOURCE_MISMATCH = "選擇的檔案與原任務的音軌長度不同，請確認是同一個原始檔。"


def token_encoder(model):
    return lambda text: model.hf_tokenizer.encode(text, add_special_tokens=False).ids


def run_info(directory, duration_sec):
    manifest = json.loads((directory / "ready.json").read_text(encoding="utf-8"))
    return {
        "duration_sec": duration_sec,
        "model_revision": manifest["revision"],
        "versions": {
            name: version(name)
            for name in (
                "faster-whisper",
                "ctranslate2",
                "av",
                "onnxruntime",
                "opencc-python-reimplemented",
            )
        },
    }


def segment_payload(segment_id, start, end, text, request, outside_audio=False):
    return TranscriptSegment(
        segment_id=segment_id,
        start_sec=start,
        end_sec=end,
        raw_text=text.strip(),
        text=convert_text(text.strip(), request.traditional),
        outside_audio=outside_audio,
    ).model_dump()


def _transcribe_rolling(model, directory, path, request, settings, emit, cancelled, resume):
    """R2 分段辨識：逐塊推論，峰值記憶體由區塊長度而非總長決定。"""
    from app.rolling import (
        EmittedSegment,
        LanguageLock,
        adjust_timestamps,
        context_prompt,
        declared_duration,
        is_minor_end_clamp,
        iter_audio_blocks,
        trim_at_cut,
        with_last,
    )

    options = transcription_options(request)
    base_prompt = options["initial_prompt"] or ""
    encode = token_encoder(model)
    start_sec = float(resume["from_sec"]) if resume else 0.0
    next_id = int(resume["first_segment_id"]) if resume else 1
    expected = resume.get("expected_duration_sec") if resume else None
    declared = declared_duration(path)
    if declared is not None and declared > settings.effective_max_duration_sec:
        raise AppError("duration_limit", "音軌超過允許的時長。")
    if expected is not None and declared is not None and abs(declared - expected) > 1.0:
        raise AppError("source_mismatch", SOURCE_MISMATCH)
    emit("info", run_info(directory, declared))
    lock = LanguageLock(request.language, settings.language_lock_min_speech_sec)
    previous_text = (resume.get("context_text") or "") if resume else ""
    stats = {}
    blocks = iter_audio_blocks(
        path,
        settings.block_sec,
        settings.boundary_search_sec,
        settings.effective_max_duration_sec,
        cancelled,
        min_gap_sec=settings.min_gap_sec,
        start_sec=start_sec,
        stats=stats,
        lookahead_sec=settings.lookahead_sec,
    )
    checkpoint = getattr(cancelled, "checkpoint", None)
    started = False
    # 上一塊輸出的片段與結尾音訊，供切點核對；續跑的第一塊沒有上一塊。
    previous_block: tuple[list[EmittedSegment], np.ndarray] | None = None
    # 核對範圍以重疊判斷，上一塊最後一段可能早於切點前 check_sec 開始（片段最長約 30 秒）。
    tail_samples = int((settings.cut_check_sec + MAX_SEGMENT_SEC + CUT_CHECK_PAD_SEC) * SAMPLE_RATE)
    for index, (block, last) in enumerate(with_last(blocks)):
        if cancelled():
            return
        if not started:
            emit("status", {"status": "transcribing"})
            started = True
        elif checkpoint is not None and not checkpoint():
            return  # 區塊之間是乾淨的暫停點；checkpoint 回 False 代表取消。
        opts = {**options, "language": lock.language}
        if request.condition_on_previous_text and previous_text:
            opts["initial_prompt"] = context_prompt(
                base_prompt, previous_text, encode, settings.prev_context_tokens
            )
        block_length = len(block.audio) / SAMPLE_RATE
        next_offset = None if last else block.offset_sec + block_length
        lookahead = block.right_context.size > 0
        audio = np.concatenate([block.audio, block.right_context]) if lookahead else block.audio
        if lookahead:
            opts["word_timestamps"] = True  # 跨切點的片段需按字截斷，見 trim_at_cut
        segments, info = model.transcribe(audio, **opts)
        texts = []
        emitted: list[EmittedSegment] = []
        end_clamped = trimmed = 0
        for segment in controlled_segments(segments, cancelled):
            if cancelled():
                return
            seg_start, seg_end, text = segment.start, segment.end, segment.text
            if lookahead:
                kept = None if segment.start >= block_length else trim_at_cut(segment, block_length)
                if kept is None:
                    break  # 切點之後的內容由下一塊負責；片段依時間排序，後面也都屬於下一塊。
                trimmed += kept[2] != segment.text
                seg_start, seg_end, text = kept
            start, end, adjusted = adjust_timestamps(
                seg_start, seg_end, block.offset_sec, next_offset
            )
            if adjusted and is_minor_end_clamp(seg_start, seg_end, block_length, last):
                end_clamped += 1
            elif adjusted:
                # t= 為原檔絕對時間（調整前）；舊版紀錄為塊內相對秒數，沒有 t=。
                emit(
                    "warning",
                    {
                        "code": f"timestamp_adjusted@{next_id}:"
                        f"t={block.offset_sec + seg_start:.2f}-"
                        f"{block.offset_sec + seg_end:.2f}"
                    },
                )
            outside = bool(seg_start >= block_length)
            payload = segment_payload(next_id, start, end, text, request, outside)
            emit("segment", payload)
            if not outside:
                texts.append(text.strip())  # 塊尾生成文字不帶入下一塊提示
                emitted.append(EmittedSegment(next_id, start, end, payload["raw_text"]))
            next_id += 1
        if cancelled():
            return
        was_locked = lock.language
        lock.observe(info.language, info.duration_after_vad)
        if texts:
            previous_text = " ".join(texts)[-2000:]
        if previous_block is not None and settings.cut_check_sec > 0:
            check = check_cut(
                model,
                options,
                base_prompt,
                lock.language,
                settings,
                request,
                previous_block,
                emitted,
                block,
                cancelled,
            )
            if cancelled():
                return
            if check is not None:
                emit("cut_check", check)
        previous_block = (emitted, block.audio[-tail_samples:].copy())
        emit(
            "block",
            {
                "index": index,
                "offset_sec": block.offset_sec,
                "duration_sec": block_length,
                "forced_cut": block.forced_cut,
                "last": last,
                "locked_language": lock.language if lock.language != was_locked else None,
                "end_clamped": end_clamped,
                "cut_trimmed": trimmed,
            },
        )
    actual = stats.get("total_samples", 0) / SAMPLE_RATE
    if expected is not None and abs(actual - expected) > 1.0:
        emit("warning", {"code": f"source_duration_mismatch:{actual:.1f}/{expected:.1f}"})
    emit("info", run_info(directory, actual))


SAMPLE_RATE = 16000
# 核對音訊在片段範圍兩側多留的秒數，避免時間戳誤差切掉首尾的字。
CUT_CHECK_PAD_SEC = 0.3
# Whisper 單一片段不超過一個 30 秒解碼視窗。
MAX_SEGMENT_SEC = 30


def check_cut(
    model,
    options,
    base_prompt,
    language,
    settings,
    request,
    previous_block,
    emitted,
    block,
    cancelled,
):
    """C：把切點前後的完整片段範圍獨立重辨識一次，與接起來的結果比對。

    重辨識只帶引導句與術語、不帶前文，降低與接起來的稿犯同樣錯誤的機會；
    同一模型兩次一致仍不保證正確，只代表切點沒有明顯漏句或重複。
    """
    from app.rolling import check_span, compare_cut

    before, tail = previous_block
    cut = block.offset_sec
    span = check_span(before, emitted, cut, settings.cut_check_sec)
    if span is None:
        return None
    start, end, covered = span
    pad = CUT_CHECK_PAD_SEC
    tail_start = cut - len(tail) / SAMPLE_RATE
    head_audio = tail[max(0, int(round((start - pad - tail_start) * SAMPLE_RATE))) :]
    needed = max(0, int(round((end + pad - cut) * SAMPLE_RATE)))
    tail_audio = block.audio[:needed]
    if needed > tail_audio.size:
        tail_audio = np.concatenate([tail_audio, block.right_context[: needed - tail_audio.size]])
    window = np.concatenate([head_audio, tail_audio])
    if window.size == 0:
        return None
    opts = {
        **options,
        "language": language,
        "initial_prompt": base_prompt or None,
        "condition_on_previous_text": False,
    }
    segments, _ = model.transcribe(window, **opts)
    texts = []
    for segment in controlled_segments(segments, cancelled):
        if cancelled():
            return None
        texts.append(segment.text.strip())
    raw = " ".join(t for t in texts if t)
    reasons, score = compare_cut([s.raw_text for s in covered], raw)
    return {
        "cut_sec": round(cut, 3),
        "start_sec": round(start, 3),
        "end_sec": round(end, 3),
        "segment_ids": [s.segment_id for s in covered],
        "agree": not reasons,
        "reasons": reasons,
        "score": score,
        "raw_text": raw,
        "text": convert_text(raw, request.traditional),
    }
