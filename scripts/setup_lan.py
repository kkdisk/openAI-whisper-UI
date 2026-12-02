"""設定家用區網存取：設定家用密碼並開放同一網路的其他裝置連線。

  .\\.venv\\Scripts\\python.exe scripts\\setup_lan.py            設定或更換家用密碼並開放區網
  .\\.venv\\Scripts\\python.exe scripts\\setup_lan.py --allow 名稱  另外允許的網址名稱（可重複）
  .\\.venv\\Scripts\\python.exe scripts\\setup_lan.py --status   顯示目前狀態
  .\\.venv\\Scripts\\python.exe scripts\\setup_lan.py --disable  關閉區網，回到只限本機

設定寫入 data/lan.json（不進 Git），只保存密碼的雜湊值。更改後須重新啟動服務。
"""

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import ROOT, Settings
from app.lan import config_path, hash_password, load_lan_settings, local_addresses

MIN_LENGTH = 8


def write_config(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def ask_password(prompt=getpass.getpass) -> str:
    while True:
        first = prompt(f"請輸入家用密碼（至少 {MIN_LENGTH} 個字元，輸入時不會顯示）：")
        if len(first) < MIN_LENGTH:
            print(f"密碼太短，請至少 {MIN_LENGTH} 個字元。")
            continue
        if prompt("請再輸入一次：") != first:
            print("兩次輸入不同，請重新輸入。")
            continue
        return first


def status(root: Path) -> str:
    settings = load_lan_settings(root)
    if not settings or settings["host"] in ("127.0.0.1", "localhost", "::1"):
        return "目前只限本機使用（未開放區網）。"
    lines = ["已開放家用區網，其他裝置需輸入家用密碼。可使用的網址："]
    port = Settings(root=root).port
    lines += [
        f"  http://{name}:{port}" for name in local_addresses() + list(settings["allowed_hosts"])
    ]
    return "\n".join(lines)


def main(argv=None, root: Path = ROOT, prompt=getpass.getpass) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--status", action="store_true", help="顯示目前狀態")
    group.add_argument("--disable", action="store_true", help="關閉區網，回到只限本機")
    parser.add_argument(
        "--allow", action="append", default=[], metavar="名稱", help="另外允許的網址名稱"
    )
    args = parser.parse_args(argv)
    path = config_path(root)
    if args.status:
        print(status(root))
        return 0
    if args.disable:
        if path.exists():
            path.unlink()
        print("已關閉區網存取，重新啟動服務後只限本機使用。")
        return 0
    previous = load_lan_settings(root) if path.exists() else {}
    allowed = list(
        dict.fromkeys(
            [
                *previous.get("allowed_hosts", ()),
                *(a.strip().lower() for a in args.allow if a.strip()),
            ]
        )
    )
    password = ask_password(prompt)
    write_config(
        path,
        {"host": "0.0.0.0", "password_hash": hash_password(password), "allowed_hosts": allowed},
    )
    print("已儲存。請重新啟動服務（關閉啟動視窗後再執行 start.bat）。")
    print(status(root))
    print("首次啟動時 Windows 防火牆會詢問，請只允許「私人網路」。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
