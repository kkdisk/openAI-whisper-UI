"""單一程序的本機 HTTP 服務。"""

import asyncio
import contextlib
import dataclasses
import hashlib
import html
import json
import math
import secrets
import socket
import time
import webbrowser
from contextlib import asynccontextmanager
from urllib.parse import parse_qs, quote

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from pydantic import ValidationError
from starlette.staticfiles import StaticFiles

from app.config import ROOT, Settings
from app.formatter import export, export_name
from app.jobs import JobManager
from app.lan import (
    LOOPBACK_CLIENTS,
    LOOPBACK_HOSTS,
    TOKEN_DAYS,
    LoginLimiter,
    check_token,
    issue_token,
    load_lan_settings,
    local_addresses,
    verify_password,
)
from app.models import list_models, offline_mode
from app.revisions import RevisionWrite, read_revisions, revised_segments, write_revision
from app.schemas import (
    TERMINAL,
    AppError,
    ContinueRequest,
    ErrorResponse,
    JobRequest,
    ProgressData,
    Status,
    TerminalData,
)

AUTH_COOKIE = "lan_auth"
# 區網模式下未登入也可取得的路徑：登入頁本身與不含資料的靜態檔。
LOGIN_PUBLIC = {"/login"}


class LocalAccess:
    """在讀取請求內容之前驗證來源與記憶體憑證；區網連線另需家用密碼登入。"""

    def __init__(self, app, session, csrf, settings):
        self.app, self.session, self.csrf = app, session, csrf
        self.password_hash = settings.password_hash
        names = list(LOOPBACK_HOSTS)
        if settings.lan:
            names += local_addresses() + list(settings.allowed_hosts)
        self.hosts = {f"{name}:{settings.port}" for name in names}

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = {k.decode().lower(): v.decode() for k, v in scope["headers"]}
        host = headers.get("host", "").lower()
        origin = headers.get("origin")
        allowed = (
            host in self.hosts
            and (origin is None or origin == f"http://{host}")
            and headers.get("sec-fetch-site") != "cross-site"
        )
        request = Request(scope)
        path = scope["path"]
        client = (scope.get("client") or ("",))[0]
        # 本機連線維持原本行為；只有設定家用密碼後，來自其他裝置的連線才需登入。
        remote_login = bool(self.password_hash) and client not in LOOPBACK_CLIENTS
        scope.setdefault("state", {})["remote_login"] = remote_login
        if (
            allowed
            and remote_login
            and path not in LOGIN_PUBLIC
            and not path.startswith("/static/")
            and not check_token(self.password_hash, request.cookies.get(AUTH_COOKIE, ""))
        ):
            if path.startswith("/api/"):
                response = JSONResponse({"code": "login_required", "message": "請重新登入。"}, 401)
            else:
                response = RedirectResponse("/login", 303)
            return await response(scope, receive, send)
        if path.startswith("/api/"):
            allowed = allowed and secrets.compare_digest(
                request.cookies.get("session", ""), self.session
            )
            if scope["method"] not in {"GET", "HEAD"}:
                allowed = allowed and secrets.compare_digest(
                    headers.get("x-csrf-token", ""), self.csrf
                )
        if not allowed:
            response = JSONResponse(
                {"code": "local_access", "message": "請由本機工具頁面操作。"}, 403
            )
            return await response(scope, receive, send)

        cache_control = b"no-cache" if path.startswith("/static/") else b"no-store"

        async def safe_send(message):
            if message["type"] == "http.response.start":
                message["headers"].extend(
                    [
                        (b"cache-control", cache_control),
                        (b"x-content-type-options", b"nosniff"),
                        (b"x-frame-options", b"DENY"),
                        (b"cross-origin-opener-policy", b"same-origin"),
                        (b"cross-origin-resource-policy", b"same-origin"),
                        (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
                        # no-referrer 會讓瀏覽器把同站表單的 Origin 送成 null，
                        # 登入／登出因此被來源檢查擋下；same-origin 對其他網站仍不送來源。
                        (b"referrer-policy", b"same-origin"),
                        (
                            b"content-security-policy",
                            b"default-src 'self'; frame-ancestors 'none'; "
                            b"object-src 'none'; base-uri 'none'; form-action 'self'; "
                            b"require-trusted-types-for 'script'",
                        ),
                    ]
                )
            await send(message)

        await self.app(scope, receive, safe_send)


def write_chunk(handle, digest, chunk):
    handle.write(chunk)
    digest.update(chunk)


def request_lang(request: Request) -> str:
    cookie_lang = request.cookies.get("ui_lang", "").lower()
    if cookie_lang.startswith("en"):
        return "en"
    if cookie_lang.startswith("zh"):
        return "zh-Hant"
    accept = request.headers.get("accept-language", "").lower()
    for part in accept.split(","):
        tag = part.split(";")[0].strip()
        if tag.startswith("en"):
            return "en"
        if tag.startswith("zh"):
            return "zh-Hant"
    return "zh-Hant"


def login_page(message: str = "", lang: str = "zh-Hant") -> str:
    en = lang == "en"
    error = f'<p class="login-error" role="alert">{html.escape(message)}</p>' if message else ""
    title = "Sign in · Meeting Transcript" if en else "登入 · 會議逐字稿"
    heading = "Meeting Transcript" if en else "會議逐字稿"
    hint = (
        "This host requires a family password for home-network access. Ask the host administrator."
        if en
        else "這台電腦的逐字稿服務需要家用密碼。密碼請向家中的管理者索取。"
    )
    pw_label = "Family password" if en else "家用密碼"
    show_label = "Show" if en else "顯示"
    show_aria = "Show password" if en else "顯示密碼"
    submit_label = "Sign in" if en else "登入"
    remember = (
        f"Stay signed in for {TOKEN_DAYS} days." if en else f"登入後 {TOKEN_DAYS} 天內不需再輸入。"
    )
    lang_label = "Interface language" if en else "介面語言"
    zh_selected = "" if en else " selected"
    en_selected = " selected" if en else ""
    return f"""<!doctype html>
<html lang="{lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title data-i18n="login.pageTitle">{title}</title>
  <meta name="color-scheme" content="light dark">
  <meta name="text-scale" content="scale">
  <script src="/static/theme.js"></script>
  <script src="/static/i18n.js"></script>
  <link rel="stylesheet" href="/static/style.css">
  <script src="/static/login.js" defer></script>
</head>
<body>
  <main class="login-main">
    <form class="panel login-panel" method="post" action="/login">
      <div class="login-head">
        <span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path
          d="M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4"/></svg></span>
        <label class="lang-control" for="uiLang"><span class="sr-only"
          data-i18n="ui.language">{lang_label}</span><select id="uiLang">
          <option value="zh-Hant"{zh_selected}>繁體中文</option>
          <option value="en"{en_selected}>English</option></select></label>
      </div>
      <h1 data-i18n="login.heading">{heading}</h1>
      <p class="hint" data-i18n="login.hint">{hint}</p>
      <label for="password" data-i18n="login.passwordLabel">{pw_label}</label>
      <div class="password-field">
        <input id="password" name="password" type="password"
          autocomplete="current-password" required autofocus>
        <button id="togglePassword" type="button" class="secondary password-toggle"
          aria-pressed="false" aria-label="{show_aria}">{show_label}</button>
      </div>
      {error}
      <button type="submit" class="start-button" data-i18n="login.submit">{submit_label}</button>
      <p class="hint" data-i18n="login.remember">{remember}</p>
    </form>
  </main>
</body>
</html>
"""


async def read_json(request, limit):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise AppError("json_limit", "設定內容過大。", 413)
        body.extend(chunk)
    try:
        return json.loads(body)
    except (ValueError, UnicodeError) as exc:
        raise AppError("invalid_json", "設定必須為有效 JSON。") from exc


def create_app(settings: Settings | None = None, manager: JobManager | None = None):
    settings = settings or Settings()
    offline_mode()
    manager = manager or JobManager(settings)
    session, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    limiter = LoginLimiter()

    @asynccontextmanager
    async def lifespan(app):
        async def expire():
            while True:
                await asyncio.to_thread(manager.expire)
                await asyncio.sleep(0.5)

        task = asyncio.create_task(expire())
        yield
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await asyncio.to_thread(manager.close)

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def shutting_down():
        server = getattr(app.state, "server", None)
        return bool(server is not None and server.should_exit)

    app.state.manager = manager
    app.add_middleware(LocalAccess, session=session, csrf=csrf, settings=settings)

    @app.exception_handler(AppError)
    async def app_error(request, exc):
        return JSONResponse(
            ErrorResponse(code=exc.code, message=exc.message).model_dump(), exc.status_code
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return JSONResponse({"code": "invalid_parameter", "message": "參數格式不正確。"}, 422)

    @app.exception_handler(Exception)
    async def unexpected_error(request, exc):
        return JSONResponse(
            {"code": "internal_error", "message": "本機操作失敗，請檢查磁碟與環境。"}, 500
        )

    @app.get("/")
    async def index():
        response = FileResponse(ROOT / "app" / "static" / "index.html")
        response.set_cookie("session", session, httponly=True, samesite="strict")
        return response

    @app.get("/login")
    async def login_form(request: Request):
        if not settings.password_hash:
            return RedirectResponse("/", 303)
        return HTMLResponse(login_page(lang=request_lang(request)))

    @app.post("/login")
    async def login(request: Request):
        if not settings.password_hash:
            return RedirectResponse("/", 303)
        lang = request_lang(request)
        client = (request.client.host if request.client else "") or "unknown"
        wait = limiter.wait_sec(client)
        if wait:
            msg = (
                f"Too many attempts. Try again in {math.ceil(wait)}s."
                if lang == "en"
                else f"嘗試次數過多，請 {math.ceil(wait)} 秒後再試。"
            )
            return HTMLResponse(login_page(msg, lang=lang), 429)
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 4096:
                msg = "Input is too long." if lang == "en" else "輸入內容過長。"
                return HTMLResponse(login_page(msg, lang=lang), 413)
        password = parse_qs(body.decode("utf-8", "replace")).get("password", [""])[0]
        if not await asyncio.to_thread(verify_password, password, settings.password_hash):
            limiter.fail(client)
            msg = "Incorrect password." if lang == "en" else "密碼不正確。"
            return HTMLResponse(login_page(msg, lang=lang), 401)
        limiter.succeed(client)
        response = RedirectResponse("/", 303)
        response.set_cookie(
            AUTH_COOKIE,
            issue_token(settings.password_hash),
            max_age=TOKEN_DAYS * 86400,
            httponly=True,
            # lax：從聊天軟體點連結開啟時仍帶登入狀態；寫入 API 另有 CSRF 權杖保護。
            samesite="lax",
        )
        return response

    @app.post("/logout")
    async def logout():
        response = RedirectResponse("/login" if settings.password_hash else "/", 303)
        response.delete_cookie(AUTH_COOKIE)
        return response

    @app.get("/api/session")
    async def bootstrap(request: Request):
        return {
            "can_logout": bool(getattr(request.state, "remote_login", False)),
            "shared": settings.lan,
            "csrf": csrf,
            "max_upload_bytes": settings.max_upload_bytes,
            "max_duration_sec": settings.effective_max_duration_sec,
            "segmentation": settings.segmentation,
        }

    @app.get("/api/models")
    async def models():
        return await asyncio.to_thread(list_models, settings)

    @app.post("/api/jobs", status_code=201)
    async def create(request: Request):
        if request.headers.get("content-type", "").split(";")[0] != "application/json":
            raise AppError("content_type", "建立任務必須使用 JSON。", 415)
        body = await read_json(request, settings.max_json_bytes)
        try:
            data = JobRequest.model_validate(body)
        except ValidationError as exc:
            raise AppError("invalid_parameter", "請檢查檔名、大小、模型及設定。", 422) from exc
        return await asyncio.to_thread(manager.create, data)

    @app.put("/api/jobs/{job_id}/media", status_code=202)
    async def media(job_id: str, request: Request):
        if request.headers.get("content-type", "").split(";")[0] != "application/octet-stream":
            raise AppError("content_type", "媒體上傳必須使用原始位元組串流。", 415)
        path = await asyncio.to_thread(manager.begin_upload, job_id)
        expected = manager.get(job_id).request.expected_bytes
        started, last = time.monotonic(), time.monotonic()
        size = 0
        digest = hashlib.sha256()
        failure = None
        handle = None
        stream = request.stream().__aiter__()
        pending = asyncio.create_task(stream.__anext__())
        try:
            handle = await asyncio.to_thread(path.open, "xb")
            while True:
                done, _ = await asyncio.wait({pending}, timeout=0.2)
                if manager.get(job_id).status != Status.UPLOADING:
                    raise AppError("cancelled", "上傳已取消。", 409)
                now = time.monotonic()
                if (
                    now - last > settings.upload_idle_sec
                    or now - started > settings.upload_total_sec
                ):
                    raise AppError("upload_timeout", "上傳逾時。", 408)
                if not done:
                    continue
                try:
                    chunk = pending.result()
                except StopAsyncIteration:
                    break
                if chunk:
                    size += len(chunk)
                    if size > expected or size > settings.max_upload_bytes:
                        raise AppError("size_limit", "實際檔案大小超過宣告或限制。", 413)
                    await asyncio.to_thread(write_chunk, handle, digest, chunk)
                    await asyncio.to_thread(manager.upload_progress, job_id, size)
                    last = now
                pending = asyncio.create_task(stream.__anext__())
            if size != expected:
                raise AppError("size_mismatch", "收到的檔案大小與宣告不符。")
            await asyncio.to_thread(manager.record_source, job_id, digest.hexdigest())
        except BaseException as exc:
            failure = exc
        finally:
            pending.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pending
            if handle is not None:
                try:
                    await asyncio.to_thread(handle.close)
                except Exception as exc:
                    # close 也可能在 flush 時失敗；仍須釋放 receiving 及活動槽位。
                    if failure is None:
                        failure = exc
            try:
                await asyncio.to_thread(manager.end_upload, job_id)
            finally:
                if failure is not None:
                    code = failure.code if isinstance(failure, AppError) else "upload_failed"
                    message = (
                        failure.message
                        if isinstance(failure, AppError)
                        else "上傳中斷或磁碟寫入失敗。"
                    )
                    await asyncio.to_thread(manager.finish, job_id, Status.FAILED, message, code)
        if failure is not None:
            if isinstance(failure, AppError):
                raise failure
            raise AppError("upload_failed", "上傳中斷或磁碟寫入失敗。") from failure
        await asyncio.to_thread(manager.start, job_id)
        return manager.get(job_id)

    @app.post("/api/jobs/{job_id}/continue", status_code=201)
    async def continue_job(job_id: str, request: Request):
        if request.headers.get("content-type", "").split(";")[0] != "application/json":
            raise AppError("content_type", "續跑必須使用 JSON。", 415)
        body = await read_json(request, settings.max_json_bytes)
        try:
            data = ContinueRequest.model_validate(body)
        except ValidationError as exc:
            raise AppError("invalid_parameter", "請檢查檔案大小、模型及設定。", 422) from exc
        return await asyncio.to_thread(manager.continue_job, job_id, data)

    @app.get("/api/jobs")
    async def jobs(offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200)):
        with manager.lock:
            rows = sorted(manager.metas.values(), key=lambda m: m.created_at, reverse=True)
            return {
                "items": [manager.get(m.job_id) for m in rows[offset : offset + limit]],
                "total": len(rows),
                "active_id": manager.active,
                "queue": manager.queue_ids(),
                "running": manager.get(manager.active) if manager.active else None,
            }

    @app.get("/api/jobs/latest")
    async def latest():
        with manager.lock:
            if manager.active:
                return manager.get(manager.active)
            return (
                manager.get(max(manager.metas.values(), key=lambda m: m.created_at).job_id)
                if manager.metas
                else None
            )

    @app.get("/api/jobs/{job_id}")
    async def job(job_id: str):
        return manager.get(job_id)

    @app.get("/api/jobs/{job_id}/segments")
    async def segments(
        job_id: str, after_id: int = Query(0, ge=0), limit: int = Query(200, ge=1, le=500)
    ):
        with manager.lock:
            manager.get(job_id)
            return manager.segments[job_id][after_id : after_id + limit]

    @app.post("/api/jobs/{job_id}/cancel")
    async def cancel(job_id: str):
        await asyncio.to_thread(manager.cancel, job_id)
        return manager.get(job_id)

    @app.post("/api/jobs/{job_id}/pause")
    async def pause(job_id: str):
        return await asyncio.to_thread(manager.set_paused, job_id, True)

    @app.post("/api/jobs/{job_id}/resume")
    async def resume(job_id: str):
        return await asyncio.to_thread(manager.set_paused, job_id, False)

    @app.get("/api/jobs/{job_id}/revisions")
    def revisions(job_id: str):
        with manager.lock:
            manager.get(job_id)
            return read_revisions(manager.directory(job_id))

    @app.put("/api/jobs/{job_id}/revisions")
    async def revise(job_id: str, request: Request):
        body = await read_json(request, settings.max_json_bytes)
        try:
            change = RevisionWrite.model_validate(body)
        except ValidationError as exc:
            raise AppError("invalid_revision", "修訂格式不正確或文字過長。", 422) from exc

        def save_revision():
            with manager.lock:
                manager.get(job_id)
                return write_revision(manager.directory(job_id), manager.segments[job_id], change)

        return await asyncio.to_thread(save_revision)

    @app.delete("/api/jobs/{job_id}", status_code=204)
    async def delete(job_id: str):
        await asyncio.to_thread(manager.delete, job_id)
        return Response(status_code=204)

    @app.get("/api/jobs/{job_id}/export")
    async def download(
        job_id: str, format: str = "txt", variant: str = "display", lang: str = "zh-Hant"
    ):
        if variant not in {"display", "raw"}:
            raise AppError("invalid_variant", "不支援的文字版本。")
        with manager.lock:
            meta = manager.get(job_id)
            rows = list(manager.segments[job_id])
            if variant != "raw":
                rows = revised_segments(rows, read_revisions(manager.directory(job_id)))
        text = await asyncio.to_thread(export, meta, rows, format, variant == "raw", lang)
        name = quote(export_name(meta, format, variant == "raw", lang))
        return Response(
            text.encode("utf-8"),
            media_type="text/plain; charset=utf-8",
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{name}",
            },
        )

    @app.get("/api/jobs/{job_id}/events")
    async def events(job_id: str, request: Request, after_id: int = Query(0, ge=0)):
        manager.get(job_id)

        async def generate():
            after = after_id
            sequence = 0

            def event(kind, data):
                nonlocal sequence
                sequence += 1
                payload = json.dumps(
                    {"job_id": job_id, "event_id": sequence, **data}, ensure_ascii=False
                )
                return f"id: {sequence}\nevent: {kind}\ndata: {payload}\n\n"

            # 服務關閉時主動結束串流，避免 uvicorn 等到逾時再強制取消並記錄錯誤。
            while not await request.is_disconnected() and not shutting_down():
                with manager.lock:
                    meta = manager.get(job_id)
                    rows = list(manager.segments[job_id][after : after + 200])
                yield event("status", meta.model_dump(mode="json"))
                for row in rows:
                    yield event("segment", row.model_dump(mode="json"))
                    after = row.segment_id
                yield event(
                    "progress",
                    ProgressData(
                        position_sec=meta.last_position_sec, duration_sec=meta.duration_sec
                    ).model_dump(),
                )
                if meta.status in TERMINAL and after >= meta.segment_count:
                    kind = (
                        "done"
                        if meta.status == Status.COMPLETED
                        else "cancelled"
                        if meta.status == Status.CANCELLED
                        else "error"
                    )
                    yield event(
                        kind,
                        TerminalData(status=meta.status, message=meta.error).model_dump(
                            mode="json"
                        ),
                    )
                    break
                await asyncio.sleep(1)

        return StreamingResponse(generate(), media_type="text/event-stream")

    app.mount("/static", StaticFiles(directory=ROOT / "app" / "static"), name="static")
    return app


def main():
    import threading

    import uvicorn

    settings = Settings()
    lan = load_lan_settings(settings.root)
    if lan:
        settings = dataclasses.replace(settings, **lan)
    sock = socket.socket()
    try:
        sock.bind((settings.host, settings.port))
        sock.listen(128)
    except OSError:
        sock.close()
        raise SystemExit(f"{settings.port} 埠已被占用，請關閉衝突服務後再啟動。") from None
    app = create_app(settings)
    server = app.state.server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=settings.host,
            port=settings.port,
            log_level="warning",
            access_log=False,
            timeout_graceful_shutdown=5,
        )
    )

    def open_when_ready():
        while not server.started and not server.should_exit:
            time.sleep(0.1)
        if server.started:
            webbrowser.open(f"http://127.0.0.1:{settings.port}")

    threading.Thread(target=open_when_ready, daemon=True).start()
    try:
        print(f"本機逐字稿工具：http://127.0.0.1:{settings.port}　停止服務請按 Ctrl+C。")
        if settings.lan:
            print("已開放家用區網連線（其他裝置需輸入家用密碼），可使用：")
            for name in local_addresses() + list(settings.allowed_hosts):
                print(f"  http://{name}:{settings.port}")
            print("首次啟動時 Windows 防火牆會詢問，請只允許「私人網路」。")
        server.run(sockets=[sock])
    except KeyboardInterrupt:
        # Python 3.10 的 Uvicorn 相容層會在正常關機後重新拋出 SIGINT。
        print("本機逐字稿服務已停止。")
    finally:
        # 也涵蓋 lifespan 尚未開始就中斷的情況；close 必須可重複呼叫。
        try:
            app.state.manager.close()
        finally:
            sock.close()


if __name__ == "__main__":
    main()
