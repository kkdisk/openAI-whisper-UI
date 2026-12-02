"""家用區網模式：預設維持只限本機；開放時其他裝置需家用密碼，本機連線不受影響。"""

import importlib.util
import json

import pytest
from fastapi.testclient import TestClient

from app.config import ROOT, Settings
from app.jobs import JobManager
from app.lan import (
    LoginLimiter,
    check_token,
    hash_password,
    issue_token,
    load_lan_settings,
    verify_password,
)
from app.main import create_app
from tests.helpers import fake_transcribe

PASSWORD = "family-secret"
HASH = hash_password(PASSWORD, iterations=1000)


def test_password_hash_and_tokens():
    assert verify_password(PASSWORD, HASH)
    assert not verify_password("wrong", HASH)
    assert not verify_password(PASSWORD, "garbage")
    token = issue_token(HASH, now=1000, days=1)
    assert check_token(HASH, token, now=1000 + 3600)
    assert not check_token(HASH, token, now=1000 + 86401), "憑證過期"
    other = hash_password(PASSWORD, iterations=1000)
    assert not check_token(other, token, now=1000), "改密碼（新雜湊）後舊憑證失效"
    assert not check_token(HASH, "123.forged", now=0)
    assert not check_token(HASH, "", now=0)


def test_login_limiter_locks_then_recovers():
    limiter = LoginLimiter(attempts=3, lock_sec=60)
    for _ in range(3):
        assert limiter.wait_sec("a", now=0) == 0
        limiter.fail("a", now=0)
    assert limiter.wait_sec("a", now=10) == 50
    assert limiter.wait_sec("b", now=10) == 0, "其他裝置不受影響"
    assert limiter.wait_sec("a", now=61) == 0
    limiter.fail("a", now=61)
    assert limiter.wait_sec("a", now=61) == 0, "鎖定結束後重新計算"


def test_settings_require_password_to_open_lan(tmp_path):
    assert not Settings(root=tmp_path).lan
    with pytest.raises(ValueError):
        Settings(root=tmp_path, host="0.0.0.0")
    assert Settings(root=tmp_path, host="0.0.0.0", password_hash=HASH).lan


def test_lan_config_file(tmp_path):
    assert load_lan_settings(tmp_path) == {}
    path = tmp_path / "data" / "lan.json"
    path.parent.mkdir()
    path.write_text(json.dumps({"host": "0.0.0.0"}), encoding="utf-8")
    with pytest.raises(SystemExit):
        load_lan_settings(tmp_path)
    path.write_text("{broken", encoding="utf-8")
    with pytest.raises(SystemExit):
        load_lan_settings(tmp_path)
    path.write_text(
        json.dumps({"host": "0.0.0.0", "password_hash": HASH, "allowed_hosts": [" Family-PC "]}),
        encoding="utf-8",
    )
    assert load_lan_settings(tmp_path) == {
        "host": "0.0.0.0",
        "allowed_hosts": ("family-pc",),
        "password_hash": HASH,
    }


def lan_client(tmp_path, client=("192.168.1.20", 50000)):
    settings = Settings(
        root=tmp_path,
        disk_reserve_bytes=0,
        host="0.0.0.0",
        password_hash=HASH,
        allowed_hosts=("family-pc",),
    )
    manager = JobManager(settings, fake_transcribe, False)
    app = create_app(settings, manager)
    return TestClient(app, base_url="http://family-pc:8000", client=client, follow_redirects=False)


def login(c, password=PASSWORD):
    return c.post(
        "/login", data={"password": password}, headers={"Origin": "http://family-pc:8000"}
    )


def test_other_devices_must_log_in(tmp_path):
    with lan_client(tmp_path) as c:
        page = c.get("/")
        assert page.status_code == 303 and page.headers["location"] == "/login"
        assert "session" not in page.cookies, "未登入不可取得工作階段"
        assert c.get("/api/jobs").status_code == 401
        assert c.get("/static/style.css").status_code == 200
        assert c.get("/static/i18n.js").status_code == 200
        assert c.get("/static/login.js").status_code == 200
        form = c.get("/login")
        assert form.status_code == 200 and 'name="password"' in form.text
        assert 'for="password"' in form.text
        assert 'id="togglePassword"' in form.text
        assert 'id="uiLang"' in form.text
        assert "/static/i18n.js" in form.text
        assert "/static/login.js" in form.text

        en_form = c.get("/login", headers={"Accept-Language": "en-US,en;q=0.9"})
        assert en_form.status_code == 200 and "This host requires a family password" in en_form.text
        c.cookies.set("ui_lang", "en")
        en_wrong = login(c, "nope")
        assert en_wrong.status_code == 401 and "Incorrect password." in en_wrong.text
        c.cookies.delete("ui_lang")

        wrong = login(c, "nope")
        assert wrong.status_code == 401 and "密碼不正確" in wrong.text
        assert "lan_auth" not in c.cookies

        ok = login(c)
        assert ok.status_code == 303 and ok.headers["location"] == "/"
        assert c.get("/").status_code == 200
        config = c.get("/api/session").json()
        assert config["can_logout"] is True
        c.headers["X-CSRF-Token"] = config["csrf"]
        created = c.post("/api/jobs", json={"source_name": "meeting.mp4", "expected_bytes": 3})
        assert created.status_code == 201, "登入後可正常操作（仍需 CSRF）"

        out = c.post("/logout", headers={"Origin": "http://family-pc:8000"})
        assert out.status_code == 303 and out.headers["location"] == "/login"
        assert c.get("/api/jobs").status_code == 401


def test_lan_still_checks_host_and_origin(tmp_path):
    with lan_client(tmp_path) as c:
        login(c)
        assert c.get("/api/jobs", headers={"Host": "evil.test:8000"}).status_code == 403
        assert c.get("/api/jobs", headers={"Origin": "https://evil.test"}).status_code == 403
        # 其他網站代送的登入表單一律拒絕。
        assert (
            c.post(
                "/login", data={"password": PASSWORD}, headers={"Origin": "https://evil.test"}
            ).status_code
            == 403
        )


def test_referrer_policy_keeps_same_site_origin(tmp_path):
    # 曾用 no-referrer：瀏覽器因此把登入表單的 Origin 送成 null，正確密碼也被擋成 403。
    with lan_client(tmp_path) as c:
        assert c.get("/login").headers["referrer-policy"] == "same-origin"
        assert (
            c.post("/login", data={"password": PASSWORD}, headers={"Origin": "null"}).status_code
            == 403
        ), "仍拒絕來源不明的表單"


def test_forged_or_stale_cookie_is_rejected(tmp_path):
    with lan_client(tmp_path) as c:
        other_hash = hash_password(PASSWORD, iterations=1000)
        c.cookies.set("lan_auth", issue_token(other_hash))
        assert c.get("/api/jobs").status_code == 401
        c.cookies.set("lan_auth", issue_token(HASH, now=0, days=1))
        assert c.get("/api/jobs").status_code == 401, "過期憑證"


def test_repeated_wrong_passwords_are_throttled(tmp_path):
    with lan_client(tmp_path) as c:
        for _ in range(5):
            assert login(c, "nope").status_code == 401
        locked = login(c)
        assert locked.status_code == 429 and "秒後再試" in locked.text
        assert "lan_auth" not in c.cookies, "鎖定期間正確密碼也不放行"


def test_this_computer_needs_no_password(tmp_path):
    with lan_client(tmp_path, client=("127.0.0.1", 50000)) as c:
        c.headers["Host"] = "127.0.0.1:8000"
        assert c.get("/").status_code == 200
        config = c.get("/api/session").json()
        assert config["can_logout"] is False


def test_local_only_mode_has_no_login(tmp_path):
    settings = Settings(root=tmp_path, disk_reserve_bytes=0)
    manager = JobManager(settings, fake_transcribe, False)
    with TestClient(
        create_app(settings, manager), base_url="http://127.0.0.1:8000", follow_redirects=False
    ) as c:
        assert c.get("/").status_code == 200
        assert c.get("/api/session").json()["can_logout"] is False
        assert c.get("/login").headers["location"] == "/"
        # 只限本機時，其他網址名稱一律拒絕（與 v0.9 以前相同）。
        assert c.get("/", headers={"Host": "family-pc:8000"}).status_code == 403


def load_setup_script():
    spec = importlib.util.spec_from_file_location("setup_lan", ROOT / "scripts" / "setup_lan.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_setup_script_writes_hash_only_and_can_disable(tmp_path, capsys):
    setup = load_setup_script()
    answers = iter(["short", "long-enough-1", "different-1", "long-enough-1", "long-enough-1"])
    assert (
        setup.main(["--allow", "Home-PC.ts.net"], root=tmp_path, prompt=lambda _: next(answers))
        == 0
    )
    path = tmp_path / "data" / "lan.json"
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["host"] == "0.0.0.0"
    assert saved["allowed_hosts"] == ["home-pc.ts.net"]
    assert "long-enough-1" not in path.read_text(encoding="utf-8"), "不保存明碼"
    assert verify_password("long-enough-1", saved["password_hash"])
    output = capsys.readouterr().out
    assert "密碼太短" in output and "兩次輸入不同" in output

    # 換密碼時保留既有允許名稱。
    answers = iter(["another-pass", "another-pass"])
    setup.main([], root=tmp_path, prompt=lambda _: next(answers))
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["allowed_hosts"] == ["home-pc.ts.net"]
    assert verify_password("another-pass", saved["password_hash"])

    setup.main(["--status"], root=tmp_path)
    assert "home-pc.ts.net" in capsys.readouterr().out
    setup.main(["--disable"], root=tmp_path)
    assert not path.exists()
    setup.main(["--status"], root=tmp_path)
    assert "只限本機" in capsys.readouterr().out
