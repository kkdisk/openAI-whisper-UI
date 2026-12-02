"""家用區網存取：設定檔、密碼雜湊、登入憑證與嘗試次數限制。

預設只監聽本機，與單機使用完全相同。只有 data/lan.json 存在且設定對外位址時才開放區網，
並強制設定家用密碼；本機（127.0.0.1／::1）連線仍不需登入。
"""

import hashlib
import hmac
import ipaddress
import json
import secrets
import socket
import time
from pathlib import Path

CONFIG_NAME = "lan.json"
ITERATIONS = 200_000
TOKEN_DAYS = 30
LOOPBACK_CLIENTS = {"127.0.0.1", "::1"}
LOOPBACK_HOSTS = ("127.0.0.1", "localhost")


def config_path(root: Path) -> Path:
    return root / "data" / CONFIG_NAME


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def hash_password(password: str, salt: str | None = None, iterations: int = ITERATIONS) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), iterations)
    return f"pbkdf2_sha256${iterations}${salt}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, iterations, salt, _ = stored.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        expected = hash_password(password, salt, int(iterations))
    except ValueError:
        return False
    return hmac.compare_digest(expected, stored)


def _sign(stored: str, expires: int) -> str:
    # 以密碼雜湊為金鑰：改密碼後舊的登入憑證自動失效。
    return hmac.new(stored.encode(), f"lan-auth-v1:{expires}".encode(), "sha256").hexdigest()


def issue_token(stored: str, now: float | None = None, days: int = TOKEN_DAYS) -> str:
    expires = int((now if now is not None else time.time()) + days * 86400)
    return f"{expires}.{_sign(stored, expires)}"


def check_token(stored: str, token: str, now: float | None = None) -> bool:
    try:
        expires_text, signature = token.split(".", 1)
        expires = int(expires_text)
    except ValueError:
        return False
    if expires < (now if now is not None else time.time()):
        return False
    return hmac.compare_digest(signature, _sign(stored, expires))


def load_lan_settings(root: Path) -> dict:
    """讀取 data/lan.json；不存在時回傳空 dict（維持只限本機）。設定錯誤時直接拒絕啟動。"""
    path = config_path(root)
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SystemExit(f"{path} 無法讀取：{exc}") from None
    if not isinstance(data, dict):
        raise SystemExit(f"{path} 格式錯誤，請重新執行 scripts\\setup_lan.py。")
    host = str(data.get("host") or "127.0.0.1")
    password_hash = data.get("password_hash") or None
    allowed = data.get("allowed_hosts") or []
    if not isinstance(allowed, list) or not all(isinstance(h, str) for h in allowed):
        raise SystemExit(f"{path} 的 allowed_hosts 必須是文字清單。")
    if not is_loopback(host) and not password_hash:
        raise SystemExit("開放區網連線必須設定家用密碼，請執行 scripts\\setup_lan.py。")
    return {
        "host": host,
        "allowed_hosts": tuple(h.strip().lower() for h in allowed if h.strip()),
        "password_hash": password_hash,
    }


def local_addresses() -> list[str]:
    """本機電腦名稱與 IPv4 位址，供區網的 Host 檢查與啟動提示使用。"""
    names = []
    try:
        hostname = socket.gethostname()
    except OSError:
        return names
    names.append(hostname.lower())
    try:
        infos = socket.getaddrinfo(hostname, None, socket.AF_INET)
    except OSError:
        infos = []
    for info in infos:
        address = info[4][0]
        if not address.startswith("127.") and address not in names:
            names.append(address)
    return names


class LoginLimiter:
    """同一來源連續輸錯 5 次後暫停 60 秒，降低猜密碼的速度。"""

    def __init__(self, attempts: int = 5, lock_sec: float = 60):
        self.attempts, self.lock_sec = attempts, lock_sec
        self.failures: dict[str, tuple[int, float]] = {}

    def wait_sec(self, client: str, now: float | None = None) -> float:
        now = now if now is not None else time.monotonic()
        count, until = self.failures.get(client, (0, 0.0))
        return max(0.0, until - now) if count >= self.attempts else 0.0

    def fail(self, client: str, now: float | None = None) -> None:
        now = now if now is not None else time.monotonic()
        count, until = self.failures.get(client, (0, 0.0))
        if count >= self.attempts and until <= now:
            count = 0
        count += 1
        self.failures[client] = (count, now + self.lock_sec if count >= self.attempts else 0.0)

    def succeed(self, client: str) -> None:
        self.failures.pop(client, None)
