"""真實程序取消與磁碟恢復驗證。"""

import os
import time

import pytest

from app.config import Settings
from app.jobs import JobManager
from app.schemas import AppError, JobRequest, Status
from tests.helpers import blocked_transcribe, crash_transcribe, fake_transcribe, wait_terminal


def make(tmp_path, target=fake_transcribe):
    return JobManager(
        Settings(root=tmp_path, disk_reserve_bytes=0, cancel_grace_sec=0.1), target, False
    )


def request():
    return JobRequest(source_name="meeting.mp4", expected_bytes=3)


def upload(manager, job_id):
    manager.begin_upload(job_id).write_bytes(b"abc")
    manager.end_upload(job_id)
    manager.start(job_id)


def test_exclusive_expire_and_history(tmp_path):
    manager = make(tmp_path)
    a = manager.create(request())
    waiting = manager.create(request())
    assert manager.active == a.job_id and manager.waiting == [waiting.job_id]
    manager.deadlines[a.job_id] = 0
    manager.expire()
    assert manager.get(a.job_id).status == Status.FAILED
    assert manager.active is None, "尚未上傳完成的排隊任務不先占用槽位"
    manager.cancel(waiting.job_id)
    b = manager.create(request())
    assert manager.active == b.job_id
    manager.cancel(b.job_id)
    restored = make(tmp_path)
    assert len(restored.metas) == 3
    restored.delete(a.job_id)
    assert b.job_id in restored.metas


def test_queue_starts_jobs_in_order_after_each_ends(tmp_path):
    manager = make(tmp_path, blocked_transcribe)
    try:
        a, b, c = (manager.create(request()) for _ in range(3))
        upload(manager, a.job_id)
        upload(manager, c.job_id)
        upload(manager, b.job_id)
        assert manager.get(c.job_id).status == Status.QUEUED
        # 送出順序優先：b 先建立，即使較晚傳完也排在 c 前面。
        assert manager.queue_ids() == [b.job_id, c.job_id]
        assert manager.get(b.job_id).queue_position == 1
        assert manager.get(c.job_id).queue_position == 2
        manager.cancel(a.job_id)
        wait_terminal(manager, a.job_id)
        assert manager.active == b.job_id and manager.get(c.job_id).queue_position == 1
        assert manager.get(b.job_id).queue_position is None
        manager.cancel(b.job_id)
        wait_terminal(manager, b.job_id)
        assert manager.active == c.job_id and manager.queue_ids() == []
        manager.cancel(c.job_id)
        assert wait_terminal(manager, c.job_id).status == Status.CANCELLED
        assert manager.active is None
    finally:
        manager.close()


def test_queue_limit_and_cancelling_a_queued_job(tmp_path):
    manager = JobManager(
        Settings(root=tmp_path, disk_reserve_bytes=0, max_queue=1), fake_transcribe, False
    )
    a = manager.create(request())
    b = manager.create(request())
    with pytest.raises(AppError) as info:
        manager.create(request())
    assert info.value.code == "queue_full"
    upload(manager, b.job_id)
    assert manager.get(b.job_id).status == Status.QUEUED
    manager.cancel(b.job_id)
    assert manager.get(b.job_id).status == Status.CANCELLED
    assert not (manager.directory(b.job_id) / "media.upload").exists()
    assert manager.waiting == [] and manager.active == a.job_id
    manager.create(request())


def test_restart_interrupts_queued_jobs(tmp_path):
    manager = make(tmp_path)
    manager.create(request())
    queued = manager.create(request())
    upload(manager, queued.job_id)
    assert manager.get(queued.job_id).status == Status.QUEUED
    restored = make(tmp_path).get(queued.job_id)
    assert restored.status == Status.INTERRUPTED and "排隊" in restored.error
    assert restored.queue_position is None


def test_close_does_not_start_queued_jobs(tmp_path):
    manager = make(tmp_path, blocked_transcribe)
    a = manager.create(request())
    b = manager.create(request())
    upload(manager, a.job_id)
    upload(manager, b.job_id)
    manager.close()
    assert manager.get(b.job_id).status == Status.CANCELLED
    assert wait_terminal(manager, a.job_id).status == Status.CANCELLED
    assert manager.active is None and not manager.runtime


def test_upload_cancel_keeps_slot_until_closed(tmp_path):
    manager = make(tmp_path)
    meta = manager.create(request())
    path = manager.begin_upload(meta.job_id)
    path.write_bytes(b"a")
    manager.cancel(meta.job_id)
    assert manager.active == meta.job_id
    assert path.exists()
    with pytest.raises(AppError):
        manager.upload_progress(meta.job_id, 1)
    manager.end_upload(meta.job_id)
    manager.finish(meta.job_id, Status.FAILED)
    assert manager.get(meta.job_id).status == Status.CANCELLED
    assert manager.active is None and not path.exists()


@pytest.mark.parametrize("persistent", [False, True])
def test_cancel_storage_failure_releases_pending_upload(tmp_path, monkeypatch, persistent):
    manager = make(tmp_path)
    meta = manager.create(request())
    path = manager.directory(meta.job_id) / "media.upload"
    path.write_bytes(b"abc")
    save = manager.save

    def failing_save(meta):
        if persistent or meta.status == Status.CANCELLING:
            raise PermissionError("metadata unavailable")
        save(meta)

    monkeypatch.setattr(manager, "save", failing_save)
    with pytest.raises(PermissionError):
        manager.cancel(meta.job_id)
    assert manager.get(meta.job_id).status == Status.CANCELLED
    assert manager.active is None
    assert not path.exists()
    monkeypatch.setattr(manager, "save", save)
    manager.cancel(meta.job_id)
    assert manager.create(request()).status == Status.UPLOADING


@pytest.mark.windows
@pytest.mark.skipif(os.name != "nt", reason="Windows 專用")
@pytest.mark.parametrize("operation", ["cancel", "close"])
def test_cancel_storage_failure_still_stops_worker(tmp_path, monkeypatch, operation):
    manager = make(tmp_path, blocked_transcribe)
    meta = manager.create(request())
    upload(manager, meta.job_id)
    save = manager.save
    try:
        deadline = time.monotonic() + 5
        while manager.get(meta.job_id).segment_count == 0:
            assert time.monotonic() < deadline
            time.sleep(0.02)
        process, event, _ = manager.runtime[meta.job_id]

        def failing_save(meta):
            if meta.status == Status.CANCELLING:
                raise PermissionError("metadata unavailable")
            save(meta)

        monkeypatch.setattr(manager, "save", failing_save)
        with pytest.raises(PermissionError):
            manager.close() if operation == "close" else manager.cancel(meta.job_id)
        assert event.is_set()
        result = wait_terminal(manager, meta.job_id)
        process.join(2)
        assert not process.is_alive()
        assert result.status == Status.CANCELLED and result.segment_count == 1
        assert manager.active is None
        assert not (manager.directory(meta.job_id) / "media.upload").exists()
        assert make(tmp_path).get(meta.job_id).status == Status.CANCELLED
    finally:
        monkeypatch.setattr(manager, "save", save)
        manager.close()


@pytest.mark.windows
@pytest.mark.skipif(os.name != "nt", reason="Windows 專用")
@pytest.mark.parametrize("target", [fake_transcribe, crash_transcribe, blocked_transcribe])
def test_spawn_cancel_and_restore(tmp_path, target):
    manager = make(tmp_path, target)
    meta = manager.create(request())
    upload(manager, meta.job_id)
    if target is blocked_transcribe:
        deadline = time.monotonic() + 5
        while manager.get(meta.job_id).segment_count == 0 and time.monotonic() < deadline:
            time.sleep(0.02)
        started = time.monotonic()
        manager.cancel(meta.job_id)
    result = wait_terminal(manager, meta.job_id)
    if target is blocked_transcribe:
        assert time.monotonic() - started < 5
        assert result.status == Status.CANCELLED
    elif target is fake_transcribe:
        assert result.status == Status.COMPLETED
    else:
        assert result.status == Status.FAILED
    assert not (manager.directory(meta.job_id) / "media.upload").exists()
    restored = make(tmp_path)
    assert restored.get(meta.job_id).segment_count == (0 if target is crash_transcribe else 1)


def test_restore_truncated_jsonl(tmp_path):
    manager = make(tmp_path)
    meta = manager.create(request())
    directory = manager.directory(meta.job_id)
    valid = '{"segment_id":1,"start_sec":0,"end_sec":1,"raw_text":"API","text":"API"}\n'
    (directory / "segments.jsonl").write_text(valid + '{"segment_', encoding="utf-8")
    (directory / "media.upload").write_bytes(b"source")
    restored = make(tmp_path)
    assert restored.get(meta.job_id).status == Status.INTERRUPTED
    assert restored.get(meta.job_id).segment_count == 1
    assert restored.get(meta.job_id).warnings
    assert not (directory / "media.upload").exists()
    assert (directory / "segments.jsonl").read_text("utf-8") == valid
    # 正常的寫入中斷只截掉殘行，不產生備份檔。
    assert not list(directory.glob("*.corrupt-*"))


def segment_line(segment_id):
    return (
        f'{{"segment_id":{segment_id},"start_sec":{segment_id},"end_sec":{segment_id + 1},'
        f'"raw_text":"第{segment_id}段","text":"第{segment_id}段"}}\n'
    )


@pytest.mark.parametrize(
    "damaged",
    [
        "garbage\n",  # 中段整行損毀
        segment_line(5),  # 序號跳號
    ],
)
def test_restore_mid_file_damage_backs_up_original(tmp_path, damaged):
    manager = make(tmp_path)
    meta = manager.create(request())
    directory = manager.directory(meta.job_id)
    path = directory / "segments.jsonl"
    original = (segment_line(1) + damaged + segment_line(2) + segment_line(3)).encode("utf-8")
    path.write_bytes(original)
    restored = make(tmp_path)
    result = restored.get(meta.job_id)
    assert result.segment_count == 1
    assert path.read_bytes() == segment_line(1).encode("utf-8")
    backups = list(directory.glob("segments.corrupt-*.jsonl"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == original
    assert any(backups[0].name in w for w in result.warnings)
    # 修復後再重啟不會重複備份。
    make(tmp_path)
    assert len(list(directory.glob("segments.corrupt-*.jsonl"))) == 1


def test_restore_segment_repair_failure_keeps_original(tmp_path, monkeypatch):
    from app import storage

    manager = make(tmp_path)
    meta = manager.create(request())
    directory = manager.directory(meta.job_id)
    path = directory / "segments.jsonl"
    original = (segment_line(1) + "garbage\n" + segment_line(2)).encode("utf-8")
    path.write_bytes(original)

    def fail(*args):
        raise PermissionError("locked")

    monkeypatch.setattr(storage.os, "replace", fail)
    monkeypatch.setattr(storage.time, "sleep", lambda _: None)
    with pytest.raises(PermissionError):
        make(tmp_path)
    assert path.read_bytes() == original
    assert not (directory / "segments.jsonl.tmp").exists()


@pytest.mark.parametrize(
    "content",
    [
        b'{"schema_version": 1, "job_id": ',  # 寫到一半
        None,  # 新版欄位值：舊版程式無法驗證
    ],
)
def test_restore_corrupt_metadata_preserves_original(tmp_path, content):
    manager = make(tmp_path)
    meta = manager.create(request())
    manager.finish(meta.job_id, Status.COMPLETED)
    directory = manager.directory(meta.job_id)
    path = directory / "metadata.json"
    if content is None:
        content = path.read_bytes().replace(b'"segmentation": "whole"', b'"segmentation": "future"')
        assert b"future" in content
    path.write_bytes(content)
    restored = make(tmp_path)
    result = restored.get(meta.job_id)
    assert result.status == Status.FAILED
    backups = list(directory.glob("metadata.corrupt-*.json"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == content
    assert backups[0].name in result.error
    # 佔位資料可讀，再次重啟不會把佔位檔當成損毀而重複備份。
    make(tmp_path)
    assert len(list(directory.glob("metadata.corrupt-*.json"))) == 1


def test_restore_missing_metadata_creates_placeholder_without_backup(tmp_path):
    manager = make(tmp_path)
    meta = manager.create(request())
    directory = manager.directory(meta.job_id)
    (directory / "metadata.json").unlink()
    restored = make(tmp_path)
    assert restored.get(meta.job_id).status == Status.FAILED
    assert not list(directory.glob("*.corrupt-*"))


def test_atomic_write_failure_removes_temp(tmp_path, monkeypatch):
    from app import storage

    target = tmp_path / "data.json"
    target.write_text("old", encoding="utf-8")

    def fail(*args):
        raise OSError("disk")

    monkeypatch.setattr(storage.os, "replace", fail)
    with pytest.raises(OSError):
        storage.atomic_write_text(target, "new")
    assert target.read_text("utf-8") == "old"
    assert not (tmp_path / "data.json.tmp").exists()


@pytest.mark.parametrize("damage", ["missing", "empty", "short", "extra", "partial"])
def test_completed_restore_detects_lost_or_changed_segments(tmp_path, damage):
    from app.formatter import export
    from app.schemas import TranscriptSegment

    manager = make(tmp_path)
    meta = manager.create(request())
    row = TranscriptSegment(segment_id=1, start_sec=0, end_sec=1, raw_text="API", text="API")
    path = manager.directory(meta.job_id) / "segments.jsonl"
    lines = [row.model_dump_json(), row.model_copy(update={"segment_id": 2}).model_dump_json()]
    manager.metas[meta.job_id].segment_count = 2
    manager.finish(meta.job_id, Status.COMPLETED)
    if damage != "missing":
        content = {
            "empty": "",
            "short": lines[0] + "\n",
            "extra": "\n".join(lines + [row.model_copy(update={"segment_id": 3}).model_dump_json()])
            + "\n",
            "partial": lines[0] + '\n{"segment_id":',
        }[damage]
        path.write_text(content, encoding="utf-8")
    restored = make(tmp_path)
    result = restored.get(meta.job_id)
    assert result.status == Status.INTERRUPTED
    assert result.warnings and result.error
    assert "不完整" in export(result, restored.segments[meta.job_id], "md")


def test_completed_silence_and_unfinished_tail_restore(tmp_path):
    from app.schemas import TranscriptSegment

    manager = make(tmp_path)
    silent = manager.create(request())
    manager.finish(silent.job_id, Status.COMPLETED)
    pending = manager.create(request())
    row = TranscriptSegment(segment_id=1, start_sec=0, end_sec=1, raw_text="API", text="API")
    (manager.directory(pending.job_id) / "segments.jsonl").write_text(
        row.model_dump_json() + "\n", encoding="utf-8"
    )
    restored = make(tmp_path)
    assert restored.get(silent.job_id).status == Status.COMPLETED
    assert not restored.get(silent.job_id).warnings
    assert restored.get(pending.job_id).status == Status.INTERRUPTED
    assert restored.get(pending.job_id).segment_count == 1
    assert not restored.get(pending.job_id).warnings


def test_invalid_times_survive_persistence(tmp_path):
    from app.formatter import export
    from app.schemas import TranscriptSegment

    manager = make(tmp_path)
    meta = manager.create(request())
    row = TranscriptSegment(
        segment_id=1,
        start_sec=float("nan"),
        end_sec=float("inf"),
        raw_text="重要內容 API",
        text="重要內容 API",
    )
    path = manager.directory(meta.job_id) / "segments.jsonl"
    path.write_text(row.model_dump_json() + "\n", encoding="utf-8")
    restored = make(tmp_path)
    rows = restored.segments[meta.job_id]
    assert len(rows) == 1
    assert "重要內容 API" in export(restored.get(meta.job_id), rows, "md")


def test_metadata_replace_retries_transient_lock(tmp_path, monkeypatch):
    manager = make(tmp_path)
    real = os.replace
    calls = []

    def transient(source, destination):
        calls.append(1)
        if len(calls) == 1:
            raise PermissionError("模擬 Windows 短暫檔案鎖")
        return real(source, destination)

    monkeypatch.setattr(os, "replace", transient)
    meta = manager.create(request())
    assert manager.get(meta.job_id).status == Status.UPLOADING
    assert len(calls) == 2


@pytest.mark.windows
@pytest.mark.skipif(os.name != "nt", reason="Windows 專用")
@pytest.mark.parametrize("bind", [False, True])
@pytest.mark.parametrize("paused", [False, True])
def test_parent_kill_leaves_no_worker(tmp_path, bind, paused):
    import ctypes
    import multiprocessing as mp
    from ctypes import wintypes

    from tests.helpers import orphan_parent

    marker = tmp_path / "pid.txt"
    parent = mp.get_context("spawn").Process(target=orphan_parent, args=(str(marker), bind, paused))
    parent.start()
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = None
    try:
        deadline = time.monotonic() + 8
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert marker.exists(), "父程序未就緒"
        handle = kernel.OpenProcess(0x100001, False, int(marker.read_text("ascii")))
        assert handle
        parent.terminate()
        parent.join(2)
        assert kernel.WaitForSingleObject(handle, 5000) == 0, "工作程序在父程序死亡後殘留"
    finally:
        if parent.is_alive():
            parent.terminate()
            parent.join(2)
        if handle:
            if kernel.WaitForSingleObject(handle, 0) != 0:
                kernel.TerminateProcess(handle, 1)
            kernel.CloseHandle(handle)
