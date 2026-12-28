import asyncio
import http.client
import logging
import shutil
import subprocess
import sys
import time
from typing import Any, Literal, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import activity, anatomy, boards, cards, daily, links, literature, media, mindmap, relations, tags
from .config import Settings
from .db import init_db, open_conn
from .errors import AppError, ErrorCode

logger = logging.getLogger("cardboard")

_PHYSIO_MARKER = "<title>PhysioApp</title>"
_PHYSIO_START_TIMEOUT_SECONDS = 12.0
_PHYSIO_POLL_INTERVAL_SECONDS = 0.3


def _probe_physio(port: int) -> Literal["ready", "down", "occupied"]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3.0)
    try:
        conn.request("GET", "/")
        resp = conn.getresponse()
        body = resp.read(65536).decode("utf-8", errors="ignore")
        if resp.status == 200 and _PHYSIO_MARKER in body:
            return "ready"
        return "occupied"
    except ConnectionRefusedError:
        return "down"
    except (http.client.HTTPException, OSError):
        return "occupied"
    finally:
        conn.close()


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.media_dir.mkdir(parents=True, exist_ok=True)
    init_db(settings.db_path)

    app = FastAPI(title="Cardboard")
    app.state.settings = settings
    # 原因：API 能讀寫本機任意檔案，DNS rebinding 可繞過同源限制（CORS 擋不住），所以只接受以本機名稱連入的請求。
    # "testserver" 是 pytest TestClient 的預設主機名，沒有它既有測試會全部回 400。
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])

    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError):
        return JSONResponse(exc.to_body(), status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError):
        err = AppError(
            ErrorCode.VALIDATION_ERROR,
            "請求格式錯誤",
            {"errors": [{"loc": list(e["loc"]), "msg": e["msg"]} for e in exc.errors()]},
        )
        return JSONResponse(err.to_body(), status_code=err.status)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        logger.error("未預期錯誤 %s %s", request.method, request.url.path, exc_info=exc)
        err = AppError(ErrorCode.INTERNAL_ERROR, "伺服器內部錯誤")
        return JSONResponse(err.to_body(), status_code=err.status)

    boot_conn = open_conn(settings.db_path)
    try:
        boot_conn.execute("BEGIN IMMEDIATE")
        try:
            activity.ensure_backfill(boot_conn)
            activity.write_daily_snapshot(boot_conn, activity.compute_stock_snapshot(boot_conn))
            boot_conn.execute("COMMIT")
        except BaseException:
            boot_conn.execute("ROLLBACK")
            raise
    finally:
        boot_conn.close()

    for module in (cards, tags, links, boards, media, relations, daily, literature, mindmap, activity, anatomy):
        app.include_router(module.router)

    @app.post("/api/system/shutdown")
    async def _system_shutdown(request: Request):
        # CONTRACT: run.py 啟動時會將 uvicorn.Server 實例掛載至 app.state.uvicorn_server。來源: backend/run.py::build_server；守護: tests/test_system_shutdown.py::test_run_build_server_mounts_uvicorn_server_and_shutdown_works
        server = getattr(request.app.state, "uvicorn_server", None)
        if server is None:
            raise AppError(ErrorCode.INTERNAL_ERROR, "目前啟動方式不支援從介面關閉服務")
        server.should_exit = True
        return {"shutting_down": True}

    physio_lock = asyncio.Lock()

    @app.post("/api/system/launch-physio")
    async def _system_launch_physio(request: Request):
        cfg: Settings = request.app.state.settings
        port = cfg.physio_port
        url = f"http://localhost:{port}"
        async with physio_lock:
            state = await asyncio.to_thread(_probe_physio, port)
            if state == "ready":
                return {"url": url, "started": False}
            if state == "occupied":
                raise AppError(ErrorCode.INVALID_STATE, f"Port {port} 已被其他程式佔用，無法啟動個案管理系統")

            script = cfg.physio_server_script
            if script is None:
                raise AppError(
                    ErrorCode.VALIDATION_ERROR,
                    "尚未設定個案管理系統路徑，請在 backend/.env 設定 CARDBOARD_PHYSIO_SERVER",
                )
            if not await asyncio.to_thread(script.is_file):
                raise AppError(ErrorCode.NOT_FOUND, f"找不到個案管理系統啟動檔：{script}")

            node_exe = await asyncio.to_thread(shutil.which, "node")
            if node_exe is None:
                raise AppError(ErrorCode.INVALID_STATE, "找不到 Node.js（node 不在 PATH 中），無法啟動個案管理系統")

            popen_kwargs: dict[str, Any] = {"cwd": str(script.parent), "close_fds": True}
            if sys.platform == "win32":
                popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
            proc = await asyncio.to_thread(subprocess.Popen, [node_exe, str(script)], **popen_kwargs)

            await asyncio.sleep(0.35)
            deadline = time.monotonic() + _PHYSIO_START_TIMEOUT_SECONDS
            while True:
                code = proc.poll()
                if code is not None:
                    raise AppError(
                        ErrorCode.INTERNAL_ERROR,
                        f"個案管理系統啟動後立即結束（exit code {code}），請檢查 Node 環境或 server.js",
                    )
                state = await asyncio.to_thread(_probe_physio, port)
                if state == "ready":
                    return {"url": url, "started": True}
                if state == "occupied":
                    raise AppError(
                        ErrorCode.INVALID_STATE,
                        f"Port {port} 回應內容與個案管理系統不符，請確認是否有其他程式佔用",
                    )
                if time.monotonic() >= deadline:
                    raise AppError(
                        ErrorCode.INTERNAL_ERROR,
                        f"個案管理系統啟動逾時（Port {port} 尚未就緒），請查看新開啟的終端機視窗",
                    )
                await asyncio.sleep(_PHYSIO_POLL_INTERVAL_SECONDS)

    if settings.frontend_dist is not None:
        app.mount("/", StaticFiles(directory=settings.frontend_dist, html=True), name="frontend")
    return app

