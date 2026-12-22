import logging
from typing import Optional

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

    if settings.frontend_dist is not None:
        app.mount("/", StaticFiles(directory=settings.frontend_dist, html=True), name="frontend")
    return app

