import logging
from pathlib import Path

import uvicorn

from app.main import create_app


def build_server(settings=None):
    app = create_app(settings=settings)
    # 沒有登入驗證，所以只綁定本機，不可改成 0.0.0.0
    config = uvicorn.Config(app, host="127.0.0.1", port=8000, log_config=None)
    server = uvicorn.Server(config)
    app.state.uvicorn_server = server
    return app, server


if __name__ == "__main__":
    log_path = Path(__file__).resolve().parent / "server.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=[logging.FileHandler(log_path, encoding="utf-8")],
    )
    _, server = build_server()
    server.run()

