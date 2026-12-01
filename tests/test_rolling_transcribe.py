"""R2：分段辨識接入正式流程；模型以替身取代，VAD 使用本機資產。"""

import json
import wave
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.formatter import export
from app.jobs import JobManager
from app.main import create_app
from app.schemas import AppError, JobMeta, JobRequest, Status
from app.transcriber import transcribe
from tests.helpers import interrupted_block_transcribe, rolling_events_transcribe, wait_terminal

SR = 16000


def wav(path, seconds):
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SR)
        handle.writeframes(np.zeros(int(SR * seconds), dtype="<i2").tobytes())
    return path


def rolling(**overrides):
    # 基本行為測試預設關閉 B（後文參考）與 C（切點核對），兩者另有專門測試。
    values = {
        "segmentation": "rolling",
        "block_sec": 20,
        "boundary_search_sec": 5,
        "lookahead_sec": 0,
        "cut_check_sec": 0,
    }
    return Settings(**{**values, **overrides})


class Engine:
    """每 5 秒一段，並在每塊末尾多吐一段越過塊尾的片段。"""

    def __init__(self, speech=None):
        self.calls = []
        self.speech = speech or (lambda index, length: length)
        self.hf_tokenizer = SimpleNamespace(
            encode=lambda text, **kw: SimpleNamespace(ids=[ord(c) for c in text])
        )

    def transcribe(self, audio, **options):
        index = len(self.calls)
        self.calls.append(options)
        length = len(audio) / SR
        rows = [
            SimpleNamespace(start=s, end=s + 2, text=f" 第{index}塊{int(s)}秒")
            for s in np.arange(0, length - 2, 5)
        ]
        rows.append(SimpleNamespace(start=length + 1, end=length + 3, text=" 越界"))
        info = SimpleNamespace(language="zh", duration_after_vad=self.speech(index, length))
        return iter(rows), info


@pytest.fixture
def engine(tmp_path, monkeypatch):
    import faster_whisper

    (tmp_path / "ready.json").write_text('{"revision":"r"}', encoding="utf-8")
    monkeypatch.setattr("app.transcriber.model_path", lambda *args: tmp_path)
    holder = {"engine": Engine()}
    monkeypatch.setattr(faster_whisper, "WhisperModel", lambda *a, **k: holder["engine"])
    return holder


class Control:
    def __init__(self, cancel_after_calls=None, engine=None):
        self.cancel_after_calls, self.engine, self.checkpoints = cancel_after_calls, engine, 0

    def __call__(self):
        if self.cancel_after_calls is None:
            return False
        return len(self.engine.calls) >= self.cancel_after_calls

    def checkpoint(self):
        self.checkpoints += 1
        return not self()


def run(tmp_path, settings, seconds=50, resume=None, control=None, **request):
    events = []
    audio = wav(tmp_path / "a.wav", seconds)
    transcribe(
        audio,
        JobRequest(source_name="a.wav", expected_bytes=3, **request),
        settings,
        lambda *event: events.append(event),
        control or Control(),
        resume,
    )
    return events


def of(events, kind):
    return [data for k, data in events if k == kind]


def test_rolling_blocks_offsets_ids_and_prompts(tmp_path, engine):
    events = run(tmp_path, rolling(), language="auto", terms="GLT-123")
    calls = engine["engine"].calls
    statuses = [d["status"] for d in of(events, "status")]
    assert statuses == ["loading_model", "decoding", "transcribing"]
    blocks = of(events, "block")
    assert [b["index"] for b in blocks] == [0, 1, 2] and len(calls) == 3
    assert blocks[0]["offset_sec"] == 0
    offsets = [b["offset_sec"] for b in blocks]
    segments = of(events, "segment")
    assert [s["segment_id"] for s in segments] == list(range(1, len(segments) + 1))
    assert all(s["start_sec"] <= s["end_sec"] for s in segments)
    # 非最後一塊的越界片段成為下一塊起點的零長度片段，並送出 warning
    edges = [s for s in segments if s["raw_text"] == "越界"]
    assert [e["start_sec"] for e in edges[:2]] == pytest.approx(offsets[1:])
    assert edges[-1]["end_sec"] > 50  # 最後一塊不裁切
    adjusted = [w["code"] for w in of(events, "warning") if "timestamp_adjusted" in w["code"]]
    assert len(adjusted) == 2
    # 警告記錄原檔絕對時間（調整前）
    first_edge = next(s for s in segments if s["raw_text"] == "越界")
    assert adjusted[0] == (
        f"timestamp_adjusted@{first_edge['segment_id']}:t={offsets[1] + 1:.2f}-{offsets[1] + 3:.2f}"
    )
    assert all(b["end_clamped"] == 0 for b in blocks)
    # 第二塊的片段時間換算為原檔時間
    second = [s for s in segments if s["raw_text"].startswith("第1塊")]
    assert second[0]["start_sec"] == pytest.approx(offsets[1])
    # auto：首塊有語音即鎖定；第二塊起帶上一塊尾端的 token 提示
    assert calls[0]["language"] is None and calls[1]["language"] == "zh"
    assert blocks[0]["locked_language"] == "zh" and blocks[1]["locked_language"] is None
    assert isinstance(calls[0]["initial_prompt"], str)
    prompt = "".join(map(chr, calls[1]["initial_prompt"]))
    assert "GLT-123" in prompt and prompt.endswith("第0塊15秒")  # 越界片段不帶入提示
    info = of(events, "info")
    assert info[0]["duration_sec"] == pytest.approx(50) and info[-1]["duration_sec"] == 50


def test_language_waits_for_speech_block(tmp_path, engine):
    engine["engine"] = Engine(speech=lambda index, length: 0.0 if index == 0 else length)
    events = run(tmp_path, rolling(), language="auto")
    calls = engine["engine"].calls
    assert [c["language"] for c in calls] == [None, None, "zh"]
    assert [b["locked_language"] for b in of(events, "block")] == [None, "zh", None]


@pytest.mark.parametrize(("language", "expected"), [("zh", "zh"), ("mixed", None)])
def test_fixed_and_mixed_language(tmp_path, engine, language, expected):
    run(tmp_path, rolling(), language=language)
    calls = engine["engine"].calls
    assert {c["language"] for c in calls} == {expected}
    assert all(c["multilingual"] is (language == "mixed") for c in calls)


def test_no_previous_text_keeps_plain_prompt(tmp_path, engine):
    run(tmp_path, rolling(), condition_on_previous_text=False)
    assert all(isinstance(c["initial_prompt"], str) for c in engine["engine"].calls)


def test_rolling_resume_starts_at_saved_position(tmp_path, engine):
    resume = {
        "from_sec": 25.0,
        "first_segment_id": 7,
        "context_text": "舊稿結尾",
        "expected_duration_sec": 50.0,
    }
    events = run(tmp_path, rolling(), resume=resume)
    blocks = of(events, "block")
    assert blocks[0]["offset_sec"] == 25.0
    assert sum(b["duration_sec"] for b in blocks) == pytest.approx(25.0)
    segments = of(events, "segment")
    assert segments[0]["segment_id"] == 7 and segments[0]["start_sec"] == 25.0
    first_prompt = "".join(map(chr, engine["engine"].calls[0]["initial_prompt"]))
    assert first_prompt.endswith("舊稿結尾")


def test_rolling_resume_rejects_different_duration(tmp_path, engine):
    resume = {"from_sec": 5.0, "first_segment_id": 2, "expected_duration_sec": 40.0}
    with pytest.raises(AppError) as info:
        run(tmp_path, rolling(), resume=resume)
    assert info.value.code == "source_mismatch"


def test_cancel_between_blocks_stops_inference(tmp_path, engine):
    control = Control(cancel_after_calls=1, engine=engine["engine"])
    events = run(tmp_path, rolling(), control=control)
    assert len(engine["engine"].calls) == 1
    assert of(events, "block") == []  # 第一塊推論後即取消，不送出完成紀錄


def test_pause_checkpoint_between_blocks(tmp_path, engine):
    control = Control()
    events = run(tmp_path, rolling(), control=control)
    segments = len(of(events, "segment"))
    # controlled_segments 每取一段前檢查一次，每塊結束再檢查一次；另含兩個區塊間閘門
    assert control.checkpoints == segments + 3 + 2


def test_rolling_duration_limit(tmp_path, engine):
    with pytest.raises(AppError) as info:
        run(tmp_path, rolling(rolling_max_duration_sec=30))
    assert info.value.code == "duration_limit"
    assert engine["engine"].calls == []


def test_whole_mode_unchanged(tmp_path, engine, monkeypatch):
    monkeypatch.setattr(
        "app.transcriber.decode_media", lambda *a: np.zeros(SR * 50, dtype=np.float32)
    )
    events = run(tmp_path, Settings())
    assert len(engine["engine"].calls) == 1 and of(events, "block") == []


class TailEngine(Engine):
    """每塊最後兩段：一段結尾略超出塊尾（正常截齊），一段超出 3 秒（需警告）。"""

    def transcribe(self, audio, **options):
        self.calls.append(options)
        length = len(audio) / SR
        rows = [
            SimpleNamespace(start=length - 4, end=length + 0.4, text=" 略超出"),
            SimpleNamespace(start=length - 1, end=length + 3, text=" 超出較多"),
        ]
        return iter(rows), SimpleNamespace(language="zh", duration_after_vad=length)


def test_minor_end_overshoot_is_counted_not_warned(tmp_path, engine):
    engine["engine"] = TailEngine()
    events = run(tmp_path, rolling())
    blocks = of(events, "block")
    assert len(blocks) == 3
    # 非最後一塊：略超出的計數、超出較多的警告；最後一塊不截齊，兩者皆不處理。
    assert [b["end_clamped"] for b in blocks] == [1, 1, 0]
    codes = [w["code"] for w in of(events, "warning")]
    assert len(codes) == 2 and all(":t=" in code for code in codes)
    clipped = [s for s in of(events, "segment") if s["raw_text"] == "略超出"]
    assert clipped[0]["end_sec"] == pytest.approx(blocks[1]["offset_sec"])


def test_settings_validation(monkeypatch):
    with pytest.raises(ValueError):
        Settings(segmentation="chunky")
    with pytest.raises(ValueError):
        Settings(block_sec=10, boundary_search_sec=10)
    assert Settings().effective_max_duration_sec == 180 * 60
    assert rolling().effective_max_duration_sec == 12 * 3600
    monkeypatch.delenv("WHISPER_SEGMENTATION")
    assert Settings().segmentation == "rolling"  # 產品預設
    monkeypatch.setenv("WHISPER_SEGMENTATION", "whole")
    assert Settings().segmentation == "whole"


# --- 主程序記錄與匯出 ---------------------------------------------------------


def test_manager_records_rolling_metadata(tmp_path):
    settings = Settings(root=tmp_path, disk_reserve_bytes=0, segmentation="rolling")
    manager = JobManager(settings, rolling_events_transcribe, False)
    meta = manager.create(JobRequest(source_name="a.m4a", expected_bytes=3))
    manager.begin_upload(meta.job_id).write_bytes(b"abc")
    manager.end_upload(meta.job_id)
    manager.start(meta.job_id)
    done = wait_terminal(manager, meta.job_id)
    assert done.status == Status.COMPLETED
    assert done.segmentation == "rolling" and done.block_sec == 600
    assert done.boundaries_sec == [598.5, 1201.0]
    assert done.detected_language == "zh" and done.duration_sec == 1300
    assert "boundary_forced@1201.0" in done.warnings
    assert any("timestamp_adjusted" in w for w in done.warnings)
    assert done.end_clamped_count == 3  # 三塊各回報 1 段
    header = export(done, manager.segments[meta.job_id], "txt")
    assert "分段辨識：rolling，區塊約 600 秒，切點 2 個" in header
    assert "請優先回聽 00:20:01" in header  # 強制切塊
    assert [c.cut_sec for c in done.cut_checks] == [598.5] and done.cut_checks[0].agree
    assert "1 個切點已自動核對一致" in header
    assert "3 段結尾略超出切點" in header
    restored = JobManager(settings, rolling_events_transcribe, False)
    assert restored.get(meta.job_id).boundaries_sec == [598.5, 1201.0]


def test_cut_recorded_when_cancelled_mid_next_block(tmp_path):
    settings = Settings(root=tmp_path, disk_reserve_bytes=0, segmentation="rolling")
    manager = JobManager(settings, interrupted_block_transcribe, False)
    meta = manager.create(JobRequest(source_name="a.m4a", expected_bytes=3))
    manager.begin_upload(meta.job_id).write_bytes(b"abc")
    manager.end_upload(meta.job_id)
    manager.start(meta.job_id)
    done = wait_terminal(manager, meta.job_id)
    # 續跑首塊（起點為接縫）完成後即中斷：其結尾切點仍需記錄，接縫本身不記。
    assert done.boundaries_sec == [2888.52 + 583.5]


def test_legacy_metadata_reads_as_whole():
    meta = JobMeta.model_validate(
        {"job_id": "a" * 32, "request": {"source_name": "a.wav", "expected_bytes": 1}}
    )
    assert meta.segmentation == "whole" and meta.boundaries_sec == []
    text = export(meta, [], "txt")
    assert "分段辨識" not in text


def test_session_reports_effective_limit(tmp_path):
    settings = Settings(root=tmp_path, disk_reserve_bytes=0, segmentation="rolling")
    manager = JobManager(settings, rolling_events_transcribe, False)
    with TestClient(create_app(settings, manager), base_url="http://127.0.0.1:8000") as c:
        c.get("/")
        data = c.get("/api/session").json()
    assert data["max_duration_sec"] == 12 * 3600 and data["segmentation"] == "rolling"
    assert json.dumps(data)


@pytest.mark.real_model
def test_real_model_rolling_blocks(tmp_path):
    """真實 small：取 70 秒語音以 20 秒分塊，確認切點、時間軸與連號。"""
    import os

    from app.config import ROOT
    from app.models import model_path
    from app.rolling import decode_from

    source = os.environ.get("WHISPER_TEST_AUDIO", str(ROOT / "temp" / "mixed_zh_en_5min.wav"))
    if not os.path.isfile(source):
        pytest.skip("缺少本機語音素材，請設定 WHISPER_TEST_AUDIO")
    try:
        model_path(Settings(), "small")
    except AppError:
        pytest.skip("缺少已準備 small 模型")
    audio, _ = decode_from(source, 3600, 0)
    clip = tmp_path / "clip.wav"
    with wave.open(str(clip), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SR)
        handle.writeframes(np.rint(audio[: SR * 70] * 32768).astype("<i2").tobytes())
    events = []
    transcribe(
        clip,
        JobRequest(source_name="clip.wav", expected_bytes=clip.stat().st_size, cpu_threads=4),
        rolling(),
        lambda *event: events.append(event),
        lambda: False,
    )
    segments, blocks = of(events, "segment"), of(events, "block")
    assert len(blocks) >= 3 and segments
    assert [s["segment_id"] for s in segments] == list(range(1, len(segments) + 1))
    assert all(s["start_sec"] <= s["end_sec"] for s in segments)
    assert max(s["end_sec"] for s in segments) > 50
    (tmp_path / "events.json").write_text(json.dumps(events, ensure_ascii=False), "utf-8")


def test_segments_starting_after_block_end_are_flagged(tmp_path, engine):
    events = run(tmp_path, rolling())
    segments = of(events, "segment")
    outside = [s for s in segments if s["outside_audio"]]
    assert {s["raw_text"] for s in outside} == {"越界"} and len(outside) == 3
    assert not any(s["outside_audio"] for s in segments if s["raw_text"] != "越界")


def test_outside_audio_excluded_from_revised_but_kept_raw(tmp_path):
    from app.revisions import RevisionRow, RevisionState, revised_segments
    from app.schemas import TranscriptSegment

    rows = [
        TranscriptSegment(segment_id=1, start_sec=0, end_sec=1, raw_text="真", text="真"),
        TranscriptSegment(
            segment_id=2, start_sec=1, end_sec=1, raw_text="幻", text="幻", outside_audio=True
        ),
        TranscriptSegment(segment_id=3, start_sec=1, end_sec=2, raw_text="續", text="續"),
    ]
    texts = lambda state: [s.text for s in revised_segments(rows, state)]  # noqa: E731
    assert texts(RevisionState()) == ["真", "續"]
    restored = RevisionState(rows=[RevisionRow(key="s:2", text="改過", deleted=False)])
    assert texts(restored) == ["真", "改過", "續"]
    removed = RevisionState(rows=[RevisionRow(key="s:2", text="幻", deleted=True)])
    assert texts(removed) == ["真", "續"]
    meta = JobMeta(job_id="a" * 32, request=JobRequest(source_name="a.wav", expected_bytes=1))
    assert "幻" in export(meta, rows, "txt", raw=True)
    assert "幻" not in export(meta, revised_segments(rows, RevisionState()), "srt")


def test_legacy_segment_reads_without_flag():
    from app.schemas import TranscriptSegment

    row = TranscriptSegment.model_validate_json(
        '{"segment_id":1,"start_sec":0,"end_sec":1,"raw_text":"a","text":"a"}'
    )
    assert row.outside_audio is False


# --- B：切點後文參考；C：切點核對 -------------------------------------------


class OverlapEngine(Engine):
    """區塊呼叫每 3 秒一段直到音訊結尾（含後文區）；核對呼叫回傳 verify_text。"""

    def __init__(self, verify_text=""):
        super().__init__()
        self.lengths, self.verify_text = [], verify_text

    def transcribe(self, audio, **options):
        index = len(self.calls)
        self.calls.append(options)
        length = len(audio) / SR
        self.lengths.append(length)
        info = SimpleNamespace(language="zh", duration_after_vad=length)
        if options["condition_on_previous_text"] is False:
            rows = [SimpleNamespace(start=0.0, end=1.0, text=self.verify_text)]
            return iter(rows if self.verify_text else []), info
        rows = [
            SimpleNamespace(start=s, end=s + 2, text=f" 第{index}次{int(s)}秒")
            for s in np.arange(0, length - 2, 3)
        ]
        return iter(rows), info


def test_lookahead_and_cut_checks_in_rolling_loop(tmp_path, engine):
    engine["engine"] = model = OverlapEngine()
    events = run(tmp_path, rolling(lookahead_sec=2, cut_check_sec=6), seconds=50)
    blocks = of(events, "block")
    assert len(blocks) == 3
    block_calls = [i for i, c in enumerate(model.calls) if c["condition_on_previous_text"]]
    # B：非最後一塊多送 2 秒後文給模型；最後一塊沒有。
    lengths = [model.lengths[i] for i in block_calls]
    assert lengths[:2] == pytest.approx([b["duration_sec"] + 2 for b in blocks[:2]])
    assert lengths[2] == pytest.approx(blocks[2]["duration_sec"])
    # 後文區的片段屬於下一塊，不輸出；片段連號且都落在本塊範圍內。
    segments = of(events, "segment")
    assert [s["segment_id"] for s in segments] == list(range(1, len(segments) + 1))
    cuts = [b["offset_sec"] for b in blocks[1:]]
    assert not any(s["outside_audio"] for s in segments)
    for cut in cuts:
        assert not any(s["start_sec"] < cut < s["end_sec"] for s in segments)
    # C：每個切點核對一次，核對不帶前文、只帶引導句與術語。
    checks = of(events, "cut_check")
    assert [c["cut_sec"] for c in checks] == pytest.approx(cuts)
    verify_calls = [c for c in model.calls if not c["condition_on_previous_text"]]
    assert len(verify_calls) == 2
    assert all(isinstance(c["initial_prompt"], str) for c in verify_calls)
    assert all(c["language"] == "zh" for c in verify_calls)
    # 核對音訊＝完整片段範圍兩側各加 0.3 秒。
    verify_lengths = [model.lengths[i] for i, c in enumerate(model.calls) if c in verify_calls]
    for check, length in zip(checks, verify_lengths, strict=True):
        assert length == pytest.approx(check["end_sec"] - check["start_sec"] + 0.6, abs=1e-3)
        assert check["segment_ids"]
        covered = [s for s in segments if s["segment_id"] in check["segment_ids"]]
        assert covered[0]["start_sec"] == pytest.approx(check["start_sec"])
        # 重辨識沒有文字、接起來的稿有文字：判為不一致。
        assert check["agree"] is False and check["text"] == ""
    # 核對在下一塊的 block 事件之前送出。
    kinds = [(k, d.get("offset_sec")) for k, d in events if k in {"block", "cut_check"}]
    assert kinds.index(("cut_check", None)) < kinds.index(("block", cuts[0]))


def test_cut_check_skips_resume_seam(tmp_path, engine):
    engine["engine"] = OverlapEngine()
    resume = {"from_sec": 10.0, "first_segment_id": 7, "context_text": ""}
    events = run(tmp_path, rolling(lookahead_sec=2, cut_check_sec=6), seconds=50, resume=resume)
    blocks = of(events, "block")
    # 續跑接縫不是切點，只核對本次產生的切點。
    assert len(of(events, "cut_check")) == len(blocks) - 1


def test_check_cut_agrees_and_converts_text():
    from app.rolling import AudioBlock, EmittedSegment
    from app.transcriber import check_cut, transcription_options

    received = []

    class Model:
        def transcribe(self, audio, **options):
            received.append((len(audio), options))
            rows = [SimpleNamespace(start=0, end=1, text=" 会议 讨论，API 上线。")]
            return iter(rows), None

    request = JobRequest(source_name="a.wav", expected_bytes=1, terms="API")
    options = transcription_options(request)
    before = [EmittedSegment(1, 90.0, 95.0, "会议讨论"), EmittedSegment(2, 96.0, 99.0, "API")]
    after = [EmittedSegment(3, 100.5, 103.0, "上线")]
    block = AudioBlock(100 * SR, np.zeros(20 * SR, dtype=np.float32), False)
    tail = np.zeros(int(15.3 * SR), dtype=np.float32)
    check = check_cut(
        Model(),
        options,
        options["initial_prompt"],
        "zh",
        Settings(cut_check_sec=15),
        request,
        ([*before], tail),
        after,
        block,
        lambda: False,
    )
    assert check["agree"] is True and check["score"] == 1.0
    assert check["segment_ids"] == [1, 2, 3]
    assert (check["start_sec"], check["end_sec"]) == (90.0, 103.0)
    assert check["text"] == "會議 討論，API 上線。"
    length, opts = received[0]
    assert length == int(round(13.6 * SR)) or abs(length - 13.6 * SR) <= 2
    assert opts["condition_on_previous_text"] is False
    assert opts["initial_prompt"] == options["initial_prompt"]


class SpanEngine(Engine):
    """每塊最後一段跨過切點：前半在塊內、後半在後文區；並記錄是否要求逐字時間戳。"""

    def transcribe(self, audio, **options):
        self.calls.append(options)
        length = len(audio) / SR
        core = length - 2 if options.get("word_timestamps") else length
        words = [
            SimpleNamespace(start=core - 3, end=core - 1, word="切點前"),
            SimpleNamespace(start=core + 0.5, end=core + 1.5, word="切點後"),
        ]
        rows = [
            SimpleNamespace(start=0.0, end=2.0, text="開頭", words=None),
            SimpleNamespace(start=core - 3, end=core + 1.5, text="切點前切點後", words=words),
        ]
        info = SimpleNamespace(language="zh", duration_after_vad=length)
        return iter(rows), info


def test_lookahead_trims_segment_spanning_cut_by_words(tmp_path, engine):
    engine["engine"] = model = SpanEngine()
    events = run(tmp_path, rolling(lookahead_sec=2), seconds=50)
    blocks = of(events, "block")
    # 只有帶後文的區塊要求逐字時間戳。
    assert [c.get("word_timestamps", False) for c in model.calls] == [True, True, False]
    spanning = [s for s in of(events, "segment") if s["raw_text"].startswith("切點前")]
    assert [s["raw_text"] for s in spanning[:2]] == ["切點前", "切點前"]
    for s, block in zip(spanning[:2], blocks[1:], strict=True):
        # 結尾為最後保留字的結尾，不超過下一塊起點，也不算時間調整。
        assert s["end_sec"] <= block["offset_sec"]
    assert [b["cut_trimmed"] for b in blocks] == [1, 1, 0]
    assert spanning[2]["raw_text"] == "切點前切點後"  # 最後一塊不截
    assert not [w for w in of(events, "warning") if "timestamp_adjusted" in w["code"]]
