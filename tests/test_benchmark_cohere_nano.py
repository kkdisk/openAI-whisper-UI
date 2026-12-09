"""Nano／turbo 比較腳本的字錯率須忽略簡繁、標點與空白差異。"""

import pytest

from scripts.benchmark_cohere_nano import cer, normalize


def test_normalize_ignores_script_punctuation_and_spacing():
    assert normalize("这是 API 会议。") == normalize("這是api會議")
    assert normalize("确认") == normalize("確認")


def test_cer_counts_character_edits():
    assert cer("今天開會", "今天開會") == 0
    assert cer("今天開會", "今天开会") == 0
    assert cer("今天開會", "今天開車") == pytest.approx(0.25)
    assert cer("今天開會", "今天開") == pytest.approx(0.25)


def test_cer_rejects_empty_reference():
    with pytest.raises(ValueError):
        cer("。", "今天")
