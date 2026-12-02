"""集中管理本機路徑與資源限制。"""

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, get_args

from app.lan import is_loopback

ROOT = Path(__file__).resolve().parent.parent
ModelName = Literal["base", "small", "medium", "large-v3-turbo", "breeze-asr-25"]
TRANSCRIPTION_MODELS = get_args(ModelName)
SEGMENTATION_MODES = ("whole", "rolling")
MODEL_REPOS = {
    "tiny": "Systran/faster-whisper-tiny",
    "base": "Systran/faster-whisper-base",
    "small": "Systran/faster-whisper-small",
    "medium": "Systran/faster-whisper-medium",
    "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    # MediaTek Breeze-ASR-25（Whisper large-v2 微調，Apache-2.0）的社群 CTranslate2 float16 轉檔。
    # 2026-11-17 查核：此 repo 與 phate334/Breeze-ASR-25-ct2、shdennlin/breeze-asr-25-ct2
    # 三份獨立轉檔的 model.bin SHA-256 皆為 32110e9b…ed38。
    "breeze-asr-25": "SoybeanMilk/faster-whisper-Breeze-ASR-25",
}

# 參數量大、CPU 推論極慢的模型；前端選用時提示改用 GPU。
CPU_SLOW_MODELS = ("breeze-asr-25",)
# 只有 large-v3 系列的 tokenizer 含 <|yue|>；其他模型指定粵語會在推論時失敗。
YUE_MODELS = ("large-v3-turbo",)


def model_supports_language(model: str, language: str) -> bool:
    return language != "yue" or model in YUE_MODELS


def _segmentation_default() -> str:
    # 2026-11-10 起依使用者要求預設分段；設 WHISPER_SEGMENTATION=whole 可退回整段辨識。
    return os.environ.get("WHISPER_SEGMENTATION", "rolling")


@dataclass(frozen=True)
class Settings:
    root: Path = ROOT
    max_upload_bytes: int = 4 * 1024**3
    disk_reserve_bytes: int = 1024**3
    max_duration_sec: int = 180 * 60
    max_json_bytes: int = 64 * 1024
    upload_wait_sec: float = 60
    # 執行中任務之外，最多可排隊（含上傳中）的任務數。
    max_queue: int = 5
    upload_idle_sec: float = 60
    upload_total_sec: float = 3600
    cancel_grace_sec: float = 2
    prompt_tokens: int = 200
    port: int = 8000
    # 家用區網：預設只監聽本機。由 data/lan.json 載入，見 app/lan.py 與 scripts/setup_lan.py。
    host: str = "127.0.0.1"
    allowed_hosts: tuple[str, ...] = ()
    password_hash: str | None = None
    # 分段（rolling）辨識；參數待 R1 實驗定案，見 tasks/rolling-transcription.md。
    segmentation: str = field(default_factory=_segmentation_default)
    block_sec: float = 600
    boundary_search_sec: float = 30
    min_gap_sec: float = 0.3
    language_lock_min_speech_sec: float = 2.0
    prev_context_tokens: int | None = None
    # B：切點後多送給模型的秒數，只作後文參考；0 為關閉。
    lookahead_sec: float = 5.0
    # C：與切點前後這麼多秒重疊的完整片段獨立重辨識比對；0 為關閉。
    cut_check_sec: float = 15.0
    rolling_max_duration_sec: int = 12 * 3600

    def __post_init__(self):
        if self.segmentation not in SEGMENTATION_MODES:
            raise ValueError(f"segmentation 須為 {SEGMENTATION_MODES} 之一")
        if not 0 < self.boundary_search_sec < self.block_sec:
            raise ValueError("boundary_search_sec 須大於 0 且小於 block_sec")
        if not is_loopback(self.host) and not self.password_hash:
            raise ValueError("開放區網連線必須設定家用密碼")

    @property
    def lan(self) -> bool:
        return not is_loopback(self.host)

    @property
    def effective_max_duration_sec(self) -> int:
        """依辨識模式選擇時長上限：整段受記憶體限制，分段只需安全上限。"""
        if self.segmentation == "rolling":
            return self.rolling_max_duration_sec
        return self.max_duration_sec

    @property
    def models_dir(self) -> Path:
        return self.root / "models"

    @property
    def jobs_dir(self) -> Path:
        return self.root / "data" / "jobs"
