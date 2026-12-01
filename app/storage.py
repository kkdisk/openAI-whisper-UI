"""任務資料的原子寫入與損毀檔備份。"""

import os
import time
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path


def atomic_write_bytes(path: Path, data: bytes, attempts: int = 6) -> None:
    """寫入同目錄暫存檔並 fsync 後原子替換；任何失敗都保留原檔不變。"""
    temp = path.with_name(path.name + ".tmp")
    try:
        with temp.open("wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        # Windows 讀取者／掃描器短暫持有檔案時，原子替換可能暫時被拒絕。
        for attempt in range(attempts):
            try:
                os.replace(temp, path)
                return
            except PermissionError:
                if attempt == attempts - 1:
                    raise
                time.sleep(0.02 * (attempt + 1))
    except BaseException:
        temp.unlink(missing_ok=True)
        raise


def atomic_write_text(path: Path, text: str) -> None:
    atomic_write_bytes(path, text.encode("utf-8"))


def _backup_names(path: Path) -> Iterator[Path]:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    for n in range(1000):
        yield path.with_name(f"{path.stem}.corrupt-{stamp}{f'-{n}' if n else ''}{path.suffix}")
    raise FileExistsError(f"無法為 {path.name} 建立備份檔名")


def preserve_corrupt(path: Path) -> Path | None:
    """把無法讀取的檔案改名保留，不覆寫既有備份；檔案不存在時回傳 None。"""
    if not path.exists():
        return None
    for backup in _backup_names(path):
        if not backup.exists():
            path.rename(backup)
            return backup


def preserve_copy(path: Path, data: bytes) -> Path:
    """原檔即將被改寫前，另存一份原內容；不覆寫既有備份。"""
    for backup in _backup_names(path):
        try:
            with backup.open("xb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            return backup
        except FileExistsError:
            continue
