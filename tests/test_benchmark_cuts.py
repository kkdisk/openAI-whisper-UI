"""切點片段比較腳本中不需模型的部分。"""

import wave

import numpy as np

from app.rolling import SAMPLE_RATE, iter_audio_blocks
from app.transcriber import decode_media
from scripts import benchmark_cuts as bench


def noise_wav(path, seconds, rate=44100):
    rng = np.random.default_rng(3)
    samples = rng.integers(-8000, 8000, size=int(seconds * rate)).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())
    return path


def test_clip_windows_reuse_original_search_window():
    rows = bench.clip_windows([578.88, 1157.52], 600, 120, 80)
    assert rows[0] == (0.0, 578.88, 480.0, 680.0)
    assert rows[1] == (578.88, 1157.52, 1058.88, 1258.88)
    # 片段內切點搜尋視窗 [block−search, block] 對應原區塊的同一段。
    block_start, cut, start, _ = rows[1]
    assert start + 120 - 30 == block_start + 600 - 30


def test_reference_lines(tmp_path):
    path = tmp_path / "a.md"
    path.write_text("標頭\n[00:01:02] 第一句\n[時間未設定] 略過\n[01:00:00] 最後\n", "utf-8")
    rows = bench.reference_lines(path)
    assert rows == [(62, "第一句"), (3600, "最後")]
    assert bench.lines_between(rows, 60, 70) == [{"start_sec": 62, "text": "第一句"}]


def test_extracted_clips_match_pipeline_samples(tmp_path):
    source = noise_wav(tmp_path / "src.wav", 30)
    whole = decode_media(source, 60)
    counts = bench.extract_clips(source, [(2.5, 7.5), (20, 31)], tmp_path)
    assert counts == [5 * SAMPLE_RATE, 10 * SAMPLE_RATE]  # 第二段超出結尾時截短
    clip = decode_media(tmp_path / "clip_01.wav", 60)
    # 片段解碼後與原檔同一範圍逐樣本一致，切點選擇因此可重現。
    assert np.array_equal(clip, whole[int(2.5 * SAMPLE_RATE) : int(7.5 * SAMPLE_RATE)])


def test_clip_reproduces_original_cut(tmp_path):
    def speech(window):
        # 每段視窗只在固定位置留 1 秒間隙，最長間隙就是切點。
        return [{"start": 0, "end": SAMPLE_RATE}, {"start": 2 * SAMPLE_RATE, "end": len(window)}]

    source = noise_wav(tmp_path / "src.wav", 40)
    original = list(iter_audio_blocks(source, 20, 5, 60, speech_fn=speech))
    cut = original[0].offset_sec + len(original[0].audio) / SAMPLE_RATE
    [(_, _, start, end)] = bench.clip_windows([cut], 20, 10, 8)
    bench.extract_clips(source, [(start, end)], tmp_path)
    clip = list(iter_audio_blocks(tmp_path / "clip_01.wav", 10, 5, 60, speech_fn=speech))
    assert start + len(clip[0].audio) / SAMPLE_RATE == cut


def test_device_helpers():
    assert bench.run_label("large-v3-turbo", "cpu") == "large-v3-turbo"  # 與既有結果檔名相容
    assert bench.run_label("breeze-asr-25", "cuda") == "breeze-asr-25-cuda"
    events = [
        ["device", {"actual_device": "cuda", "actual_device_index": 0, "compute_type": "auto"}],
        ["status", {"status": "loading_model"}],
        [
            "device",
            {"actual_device": "cuda", "actual_device_index": 0, "compute_type": "int8_float16"},
        ],
    ]
    device = bench.actual_device(events)
    assert device == {
        "actual_device": "cuda",
        "actual_device_index": 0,
        "compute_type": "int8_float16",
    }
    assert bench.device_text(device) == "cuda:0／int8_float16"
    assert bench.device_text(bench.actual_device([])) == "未記錄"


def test_run_on_cuda_records_device_and_keeps_cpu_results(tmp_path, monkeypatch):
    import json

    from app import transcriber

    directory = tmp_path / "cuts"
    directory.mkdir()
    manifest = {
        "source_name": "a.m4a",
        "source_sha256": "0" * 64,
        "job_id": "j",
        "original_model": "large-v3-turbo",
        "original_block_sec": 600,
        "clip_block_sec": 120,
        "tail_sec": 80,
        "reference_name": None,
        "clips": [
            {
                "name": "clip_01",
                "original_block_start_sec": 0,
                "original_cut_sec": 100.0,
                "clip_start_sec": 0.0,
                "clip_end_sec": 200.0,
                "samples": 1,
                "original_segments": [],
                "reference": [],
            }
        ],
    }
    (directory / "manifest.json").write_text(json.dumps(manifest), "utf-8")
    (directory / "results").mkdir()
    cpu_result = directory / "results" / "clip_01__breeze-asr-25__lookahead.json"
    cpu_result.write_text(
        json.dumps(
            {"profile": "lookahead", "model": "breeze-asr-25", "elapsed_sec": 1, "events": []}
        ),
        "utf-8",
    )
    seen = []

    def fake(path, request, settings, emit, cancelled):
        seen.append((request, settings))
        emit(
            "device",
            {
                "actual_device": "cuda",
                "actual_device_index": 1,
                "compute_type": "float16",
                "fallback_reason": None,
            },
        )
        emit("block", {"index": 0, "offset_sec": 0.0, "duration_sec": 100.0, "last": False})
        emit("block", {"index": 1, "offset_sec": 100.0, "duration_sec": 100.0, "last": True})

    monkeypatch.setattr(transcriber, "transcribe", fake)
    bench.main(
        [
            "run",
            str(directory),
            "--model",
            "breeze-asr-25",
            "--device",
            "cuda",
            "--compute-type",
            "float16",
            "--device-index",
            "1",
            "--profiles",
            "lookahead",
        ]
    )
    request, settings = seen[0]
    assert (request.device, request.compute_type, request.device_index) == ("cuda", "float16", 1)
    assert settings.lookahead_sec == 5.0
    result = json.loads(
        (directory / "results" / "clip_01__breeze-asr-25-cuda__lookahead.json").read_text("utf-8")
    )
    assert result["label"] == "breeze-asr-25-cuda" and result["compute_type"] == "float16"
    assert json.loads(cpu_result.read_text("utf-8"))["elapsed_sec"] == 1  # CPU 結果不被覆蓋
    bench.main(["report", str(directory)])
    report = (directory / "report.md").read_text("utf-8")
    assert "lookahead／breeze-asr-25-cuda（cuda:1／float16）" in report
    assert "lookahead／breeze-asr-25（未記錄）" in report  # 舊結果沒有裝置事件也能列出
