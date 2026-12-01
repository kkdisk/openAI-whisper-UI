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
