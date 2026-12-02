"""R1 分段串流解碼與切點選擇；不載入模型，VAD 以替身或本機資產執行。"""

import wave

import av
import numpy as np
import pytest

from app.formatter import export
from app.rolling import (
    ENERGY_FRAME,
    PROMPT_SAFETY_TOKENS,
    PROMPT_TOKEN_LIMIT,
    SAMPLE_RATE,
    EmittedSegment,
    LanguageLock,
    adjust_timestamps,
    check_span,
    compare_cut,
    context_prompt,
    find_cut,
    is_minor_end_clamp,
    iter_audio_blocks,
    iter_pcm,
)
from app.schemas import AppError, JobMeta, JobRequest, TranscriptSegment
from app.transcriber import decode_media

SR = SAMPLE_RATE


def no_speech(window):
    return []


def all_speech(window):
    return [{"start": 0, "end": len(window)}]


def write_wav(path, samples, rate=SR, channels=1):
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.astype("<i2").tobytes())
    return path


def noise_wav(tmp_path, seconds, rate=SR, channels=1, name="noise.wav"):
    rng = np.random.default_rng(7)
    samples = rng.integers(-8000, 8000, size=int(seconds * rate) * channels)
    return write_wav(tmp_path / name, samples, rate, channels)


def joined(blocks):
    return np.concatenate([b.audio for b in blocks])


# --- 與整段解碼逐樣本一致 -------------------------------------------------


@pytest.mark.parametrize(("rate", "channels"), [(16000, 1), (44100, 2)])
@pytest.mark.parametrize("speech_fn", [no_speech, all_speech])
def test_blocks_match_whole_decode(tmp_path, rate, channels, speech_fn):
    path = noise_wav(tmp_path, 25.3, rate, channels)
    whole = decode_media(path, 60)
    blocks = list(iter_audio_blocks(path, 10, 3, 60, speech_fn=speech_fn))
    assert len(blocks) == 3
    assert np.array_equal(joined(blocks), whole)
    assert blocks[0].offset_samples == 0
    for previous, current in zip(blocks, blocks[1:], strict=False):
        assert current.offset_samples == previous.offset_samples + len(previous.audio)
    # 切點落在 [block - search, block]
    for b in blocks[:-1]:
        assert 7 * SR <= len(b.audio) <= 10 * SR
    assert blocks[-1].forced_cut is False


def test_compressed_media_matches_whole_decode(tmp_path):
    path = tmp_path / "tone.m4a"
    t = np.arange(int(23.7 * 44100)) / 44100
    pcm = (np.sin(2 * np.pi * 440 * t) * 8000).astype(np.int16)
    with av.open(str(path), "w") as container:
        stream = container.add_stream("aac", rate=44100)
        stream.layout = "mono"
        for start in range(0, len(pcm), 1024):
            frame = av.AudioFrame.from_ndarray(
                pcm[None, start : start + 1024], format="s16", layout="mono"
            )
            frame.sample_rate = 44100
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)
    whole = decode_media(path, 60)
    blocks = list(iter_audio_blocks(path, 8, 2, 60, speech_fn=no_speech))
    assert np.array_equal(joined(blocks), whole)


def test_iter_pcm_matches_whole_decode(tmp_path):
    path = noise_wav(tmp_path, 5.1, 44100, 2)
    assert np.array_equal(np.concatenate(list(iter_pcm(path, 60))), decode_media(path, 60))


# --- 切點選擇 -------------------------------------------------------------


def ranges(*pairs):
    return lambda window: [{"start": int(s * SR), "end": int(e * SR)} for s, e in pairs]


WINDOW = np.full(30 * SR, 0.1, dtype=np.float32)


@pytest.mark.parametrize("gap", [0.3, 0.5, 1.0])
@pytest.mark.parametrize("where", ["start", "middle", "end"])
def test_gap_found_at_each_position(gap, where):
    if where == "start":
        speech, expected = ranges((gap, 30)), (0, gap)
    elif where == "middle":
        speech, expected = ranges((0, 15), (15 + gap, 30)), (15, 15 + gap)
    else:
        speech, expected = ranges((0, 30 - gap)), (30 - gap, 30)
    cut = find_cut(WINDOW, 0.3, speech)
    assert cut.forced is False
    assert cut.index == pytest.approx((expected[0] + expected[1]) / 2 * SR, abs=1)


def test_longest_gap_wins():
    cut = find_cut(WINDOW, 0.3, ranges((0, 5), (5.4, 20), (21, 30)))
    assert cut.forced is False and cut.index == int(20.5 * SR)


def test_no_speech_cuts_middle():
    cut = find_cut(WINDOW, 0.3, no_speech)
    assert cut == type(cut)(index=15 * SR, forced=False)


def test_short_gap_is_forced_to_quietest_frame():
    window = WINDOW.copy()
    quiet = 12 * SR
    window[quiet : quiet + ENERGY_FRAME] = 0
    cut = find_cut(window, 0.3, ranges((0, 10), (10.2, 30)))
    assert cut.forced is True
    assert cut.index == quiet + ENERGY_FRAME // 2


def test_unsorted_and_out_of_range_speech_is_tolerated():
    def messy(window):
        return [{"start": 20 * SR, "end": 40 * SR}, {"start": -5, "end": 10 * SR}]

    cut = find_cut(WINDOW, 0.3, messy)
    assert cut.forced is False and cut.index == 15 * SR


def test_forced_cut_propagates_to_block(tmp_path):
    path = noise_wav(tmp_path, 25)
    blocks = list(iter_audio_blocks(path, 10, 3, 60, speech_fn=all_speech))
    assert [b.forced_cut for b in blocks] == [True, True, False]


@pytest.mark.parametrize("speech_fn", [no_speech, all_speech])
def test_lookahead_adds_right_context_without_changing_blocks(tmp_path, speech_fn):
    path = noise_wav(tmp_path, 35.3)
    whole = decode_media(path, 60)
    blocks = list(iter_audio_blocks(path, 10, 3, 60, speech_fn=speech_fn, lookahead_sec=2))
    # 區塊範圍仍完整覆蓋原檔、不重疊；切點仍在搜尋視窗內。
    assert np.array_equal(joined(blocks), whole)
    for b in blocks[:-1]:
        assert 7 * SR <= len(b.audio) <= 10 * SR
    # 非最後一塊附上切點後 2 秒，內容就是下一塊的開頭；最後一塊沒有。
    for previous, current in zip(blocks, blocks[1:], strict=False):
        assert len(previous.right_context) == 2 * SR
        assert np.array_equal(previous.right_context, current.audio[: 2 * SR])
    assert blocks[-1].right_context.size == 0


def test_lookahead_tail_shorter_than_lookahead_stays_in_last_block(tmp_path):
    # 剩餘不足一塊加後文時不切，最後一塊可略長於 block_sec。
    path = noise_wav(tmp_path, 11)
    blocks = list(iter_audio_blocks(path, 10, 3, 60, speech_fn=no_speech, lookahead_sec=2))
    assert len(blocks) == 1 and len(blocks[0].audio) == 11 * SR


def test_short_last_block(tmp_path):
    path = noise_wav(tmp_path, 20.25)
    blocks = list(iter_audio_blocks(path, 10, 0.5, 60, speech_fn=no_speech))
    assert sum(len(b.audio) for b in blocks) == int(20.25 * SR)
    assert 0 < len(blocks[-1].audio) < 2 * SR


def test_audio_shorter_than_block_is_single_block(tmp_path):
    path = noise_wav(tmp_path, 3)
    blocks = list(iter_audio_blocks(path, 10, 3, 60, speech_fn=no_speech))
    assert len(blocks) == 1 and len(blocks[0].audio) == 3 * SR


def test_invalid_search_window(tmp_path):
    with pytest.raises(ValueError):
        next(iter_audio_blocks(noise_wav(tmp_path, 1), 10, 10, 60))


# --- 與 decode_media 相同的錯誤 -------------------------------------------


def test_duration_limit_and_cancel(tmp_path):
    path = noise_wav(tmp_path, 3)
    with pytest.raises(AppError, match="時長") as info:
        list(iter_audio_blocks(path, 1, 0.5, 2, speech_fn=no_speech))
    assert info.value.code == "duration_limit"
    with pytest.raises(AppError, match="取消"):
        list(iter_audio_blocks(path, 1, 0.5, 60, lambda: True, speech_fn=no_speech))


def test_duration_limit_without_container_duration(tmp_path, monkeypatch):
    path = noise_wav(tmp_path, 3)
    original = av.open

    class Stream:
        duration = None

        def __init__(self, real):
            self.real, self.time_base = real, real.time_base

    class Container:
        def __init__(self, real):
            self.real = real
            self.streams = type("S", (), {"audio": [Stream(real.streams.audio[0])]})()

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.real.close()

        def decode(self, stream):
            return self.real.decode(stream.real)

    monkeypatch.setattr(av, "open", lambda *a, **k: Container(original(*a, **k)))
    with pytest.raises(AppError) as info:
        list(iter_pcm(path, 2))
    assert info.value.code == "duration_limit"
    # 未超限時仍完整產出
    assert sum(a.size for a in iter_pcm(path, 60)) == 3 * SR


def test_bad_and_empty_media(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"invalid media")
    with pytest.raises(AppError) as info:
        list(iter_pcm(bad, 60))
    assert info.value.code == "decode_failed"
    empty = write_wav(tmp_path / "empty.wav", np.zeros(0, dtype=np.int16))
    with pytest.raises(AppError) as info:
        list(iter_pcm(empty, 60))
    assert info.value.code == decode_error_code(empty)


def decode_error_code(path):
    try:
        decode_media(path, 60)
    except AppError as exc:
        return exc.code
    raise AssertionError("decode_media 應拒絕空音訊")


# --- 真實 Silero：邊界參數與辨識預設對照 ---------------------------------


def test_boundary_vad_finds_gaps_default_vad_merges(tmp_path):
    """以本機 VAD 資產比較；說話以合成機率替代無法保證，故只驗證參數傳遞的差異。"""
    pytest.importorskip("faster_whisper")
    from faster_whisper import vad

    probs_per_chunk = 512
    window_chunks = 30 * SR // probs_per_chunk
    probs = np.full(window_chunks, 0.9, dtype=np.float32)
    gap_start = window_chunks // 2
    gap_chunks = int(0.5 * SR / probs_per_chunk)
    probs[gap_start : gap_start + gap_chunks] = 0.05

    class FakeModel:
        def __call__(self, audio):
            return probs[: len(audio) // probs_per_chunk]

    original = vad.get_vad_model
    vad.get_vad_model = lambda: FakeModel()
    try:
        from app.rolling import BOUNDARY_VAD, silero_speech

        window = np.zeros(30 * SR, dtype=np.float32)
        boundary = find_cut(window, 0.3, lambda w: silero_speech(w, BOUNDARY_VAD))
        default = find_cut(window, 0.3, lambda w: silero_speech(w, {}))
    finally:
        vad.get_vad_model = original
    assert boundary.forced is False
    assert abs(boundary.index - (gap_start + gap_chunks / 2) * probs_per_chunk) < SR * 0.1
    assert default.forced is True


# --- 每塊辨識規則 ---------------------------------------------------------


@pytest.mark.parametrize(
    ("rel", "next_offset", "expected", "adjusted"),
    [
        ((1, 2), 1200, (601, 602), False),
        ((599, 603), 1200, (1199, 1200), True),  # 單端越界
        ((601, 603), 1200, (1200, 1200), True),  # 雙端越界 → 零長度，start ≤ end
        ((-0.5, 2), 1200, (600, 602), True),  # 早於本塊起點
        ((601, 603), None, (1201, 1203), False),  # 最後一塊不裁切
        ((5, 5), 1200, (605, 605), False),  # 原本零長度
    ],
)
def test_adjust_timestamps(rel, next_offset, expected, adjusted):
    start, end, changed = adjust_timestamps(*rel, offset_sec=600, next_offset_sec=next_offset)
    assert (start, end) == expected and changed is adjusted
    assert start <= end


def test_adjust_timestamps_non_finite_kept():
    start, end, changed = adjust_timestamps(1, float("nan"), 600, 1200)
    assert start == 601 and np.isnan(end) and changed is True


@pytest.mark.parametrize(
    ("start", "end", "last", "minor"),
    [
        (595.0, 600.02, False, True),  # 實錄常見：結尾超出 0.02 秒
        (598.0, 601.0, False, True),  # 門檻邊界
        (598.0, 601.01, False, False),  # 超過 1 秒
        (600.0, 603.0, False, False),  # 起點已在塊外：塊尾生成
        (-0.5, 2.0, False, False),  # 起點早於塊頭
        (595.0, 599.0, False, False),  # 未越界
        (595.0, 600.5, True, False),  # 最後一塊不截齊
        (595.0, float("nan"), False, False),
    ],
)
def test_minor_end_clamp(start, end, last, minor):
    assert is_minor_end_clamp(start, end, 600.0, last) is minor


def test_adjusted_segments_still_export_srt():
    rows = [
        adjust_timestamps(599, 603, 600, 1200),
        adjust_timestamps(601, 603, 600, 1200),
        adjust_timestamps(0, 1, 1200, None),
    ]
    segments = [
        TranscriptSegment(segment_id=i, start_sec=s, end_sec=e, raw_text="字", text="字")
        for i, (s, e, _) in enumerate(rows, 1)
    ]
    meta = JobMeta(job_id="j", request=JobRequest(source_name="a.wav", expected_bytes=1))
    assert export(meta, segments, "srt").count("-->") == 3


def fake_encode(text):
    return [ord(c) for c in text]


def test_context_prompt_keeps_terms_and_trims_tail():
    base = "引導句 術語"
    tokens = context_prompt(base, "x" * 1000, fake_encode)
    base_tokens = fake_encode(" " + base)
    assert tokens[: len(base_tokens)] == base_tokens
    assert len(tokens) == PROMPT_TOKEN_LIMIT - PROMPT_SAFETY_TOKENS
    assert tokens[-1] == ord("x")


def test_context_prompt_limits():
    assert context_prompt("ab", "", fake_encode) == fake_encode(" ab")
    assert context_prompt("ab", "末尾文字", fake_encode, max_tail_tokens=2) == [
        *fake_encode(" ab"),
        *fake_encode("文字"),
    ]
    huge = "y" * PROMPT_TOKEN_LIMIT
    assert context_prompt(huge, "末尾", fake_encode) == fake_encode(" " + huge)


@pytest.mark.parametrize("fixed", ["zh", "en", "ja", "ko", "yue", "fr", "de", "es", "vi", "th"])
def test_language_fixed(fixed):
    lock = LanguageLock(fixed)
    assert lock.language == fixed
    lock.observe("ja" if fixed != "ja" else "en", 100)
    assert lock.language == fixed


def test_language_auto_waits_for_speech():
    lock = LanguageLock("auto")
    lock.observe("en", 0.0)  # 首塊全靜音
    lock.observe("ja", 1.2)  # 短促雜音
    assert lock.language is None
    lock.observe("zh", 30)
    lock.observe("en", 300)
    assert lock.language == "zh"


def test_language_mixed_never_locks():
    lock = LanguageLock("mixed")
    lock.observe("zh", 300)
    assert lock.language is None


# --- 切點核對（C） ----------------------------------------------------------


def seg(segment_id, start, end, text="字"):
    return EmittedSegment(segment_id, start, end, text)


def test_check_span_takes_segments_overlapping_the_window():
    before = [seg(1, 60, 84), seg(2, 80, 92), seg(3, 93, 99.5)]
    after = [seg(4, 100.2, 108), seg(5, 109, 114), seg(6, 114.5, 120), seg(7, 116, 125)]
    start, end, covered = check_span(before, after, 100, 15)
    # 1 結尾早於 85、7 起點晚於 115，不納入；2、6 與範圍重疊而納入，範圍以完整片段為界。
    assert [s.segment_id for s in covered] == [2, 3, 4, 5, 6]
    assert (start, end) == (80, 120)


def test_check_span_includes_long_first_segment_of_next_block():
    # 實錄 clip_02／clip_06：下一塊第一段長達 20 多秒，切點後的漏句或重複就在這段裡。
    _, end, covered = check_span([seg(1, 90, 99)], [seg(2, 100.5, 126)], 100, 15)
    assert [s.segment_id for s in covered] == [1, 2] and end == 126


def test_check_span_one_sided_and_silent():
    start, end, covered = check_span([], [seg(4, 101, 105)], 100, 15)
    assert (start, end) == (100, 105) and [s.segment_id for s in covered] == [4]
    start, end, covered = check_span([seg(1, 95, 99)], [], 100, 15)
    assert (start, end) == (95, 100)
    assert check_span([seg(1, 10, 20)], [seg(2, 130, 140)], 100, 15) is None


def test_check_span_stops_at_non_finite_times():
    before = [seg(1, 90, 92), seg(2, float("nan"), float("nan")), seg(3, 95, 99)]
    _, _, covered = check_span(before, [], 100, 15)
    assert [s.segment_id for s in covered] == [3]


@pytest.mark.parametrize(
    ("segments", "verify", "reasons"),
    [
        # 標點、空白、大小寫不算差異
        (["我們下週 API 上線。"], "我們下週api上線", []),
        # 實錄 clip_01：長段落中的短生成句；整體相符率 0.86 會放過，逐片段判定抓得到
        (
            [
                "那這兩個我們都測完了,所以兩個其實都算是有過。",
                "那只是接下來的話,我們應該就是會安排,請茂尼那邊去做,可以給你們做測試了。",
                "謝謝大家。",
            ],
            "那這兩個我們都測完了,所以兩個其實都算是有過的,那只是接下來的話,"
            "我們應該就是會安排請茂林裡面去做,可以給你們做測試了。",
            ["generated"],
        ),
        # 實錄 clip_08：模型本身用字差異大，但沒有整段生成、漏句或重複，不列入
        (
            [
                "譬如說,通過這邊,你教的那個剛剛現在沒有去扯啊,你這個... "
                "因為我不知道是... 現在是算在..."
            ],
            "包含這邊,那個鋼,現在就沒有吹啊,因為不知道這一次是算在...",
            [],
        ),
        # 重辨識沒有文字：接起來的稿可能是生成內容
        (["我們下週 API 上線"], "", ["generated"]),
        # 漏句：核對版本中段有連續 8 字以上不在接起來的稿中（實錄 clip_07）
        (
            ["那這邊的話，東川還有沒有要備和大家要討論的。", "其實就是關係到說，我們上次的討論嘛"],
            "那這邊的話，東春還沒有要和大家要討論的。那POCO是要BED嗎？其實這就是關係到說，我們上次討論嘛",
            ["missing"],
        ),
        # 頭尾多出的字是範圍邊界外的話，不算漏句（實錄 clip_06）
        (
            ["我們下週 API 上線，請大家準備好資料"],
            "好的那我們先開始吧 我們下週 API 上線，請大家準備好資料 因為如果是我們那邊都",
            [],
        ),
        # 講者口語本身的短重複不算（實錄 clip_05）
        (
            ["那你B3，那你B3就要把料拔掉，然後其他料先送過去"],
            "那你D3就要把料拔掉然後其他料先送過去",
            [],
        ),
        # 相鄰片段相同，或片段內相鄰重複
        # 實錄 clip_07：漏掉「那 pogo 是要背」，只剩重複的「對」
        (["對。", "對。", "對。"], "或者是搖背。", ["repeated"]),
        (
            ["鎖著頭吧? 他應該都一直鎖著頭吧? 他應該都一直鎖著頭吧?"],
            "他應該都一直鎖著頭吧",
            ["repeated"],
        ),
        # 兩邊都太短，不判斷
        (["好"], "", []),
    ],
)
def test_compare_cut(segments, verify, reasons):
    assert compare_cut(segments, verify)[0] == reasons


def word(start, end, text):
    from types import SimpleNamespace

    return SimpleNamespace(start=start, end=end, word=text)


def segment(start, end, text, words=None):
    from types import SimpleNamespace

    return SimpleNamespace(start=start, end=end, text=text, words=words)


def test_trim_at_cut_drops_words_after_cut():
    from app.rolling import trim_at_cut

    words = [
        word(93, 95, "老闆"),
        word(95, 99, "一定要的"),
        word(101.5, 102.5, "所以"),
        word(102.5, 104, "你們"),
    ]
    # 中點在切點（101.79）前的字保留；結尾不超過最後保留字與切點。
    assert trim_at_cut(segment(93, 104, "老闆一定要的所以你們", words), 101.79) == (
        93,
        99,
        "老闆一定要的",
    )
    # 整段字都在切點後：交給下一塊。
    assert trim_at_cut(segment(101, 104, "所以你們", words[2:]), 101.79) is None


def test_trim_at_cut_keeps_segments_inside_or_without_words():
    from app.rolling import trim_at_cut

    inside = segment(90, 99, "完整", [word(90, 99, "完整")])
    assert trim_at_cut(inside, 101.79) == (90, 99, "完整")
    # 沒有逐字資訊時無法截斷，原樣保留。
    assert trim_at_cut(segment(93, 104, "無逐字"), 101.79) == (93, 104, "無逐字")
    # 結尾略超出但每個字的中點都在切點前：不截。
    edge = segment(95, 102, "邊界", [word(95, 101, "邊界")])
    assert trim_at_cut(edge, 101.79) == (95, 102, "邊界")
