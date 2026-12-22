import uvicorn
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from run import build_server


def _make_app(tmp_path):
    data_dir = tmp_path / "data"
    settings = Settings(
        data_dir=data_dir,
        frontend_dist=None,
    )
    for p in (settings.data_dir, settings.media_dir, settings.db_path):
        assert tmp_path in p.parents, f"寫入路徑落在 tmp_path 之外：{p}"
    return create_app(settings)


def test_shutdown_without_server_returns_error_json(tmp_path):
    app = _make_app(tmp_path)
    assert getattr(app.state, "uvicorn_server", None) is None
    r = TestClient(app).post("/api/system/shutdown")
    assert r.status_code == 500, r.text
    body = r.json()
    assert "detail" not in body, r.text
    err = body["error"]
    assert err["code"] == "INTERNAL_ERROR", r.text
    assert isinstance(err["message"], str) and err["message"], r.text
    assert isinstance(err["details"], dict), r.text


def test_shutdown_sets_should_exit_on_real_uvicorn_server(tmp_path):
    app = _make_app(tmp_path)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8000, log_config=None))
    assert server.should_exit is False
    app.state.uvicorn_server = server
    r = TestClient(app).post("/api/system/shutdown")
    assert r.status_code == 200, r.text
    assert r.json() == {"shutting_down": True}, r.text
    assert server.should_exit is True, "回應成功但 uvicorn.Server.should_exit 未被設為 True"


def test_run_build_server_mounts_uvicorn_server_and_shutdown_works(tmp_path):
    data_dir = tmp_path / "data"
    settings = Settings(data_dir=data_dir, frontend_dist=None)
    for p in (settings.data_dir, settings.media_dir, settings.db_path):
        assert tmp_path in p.parents, f"寫入路徑落在 tmp_path 之外：{p}"

    app, server = build_server(settings=settings)
    assert getattr(app.state, "uvicorn_server", None) is server, "run.build_server 未將 server 掛載至 app.state.uvicorn_server"
    assert server.config.host == "127.0.0.1", f"啟動綁定位址遭改動：{server.config.host}"
    assert server.should_exit is False

    r = TestClient(app).post("/api/system/shutdown")
    assert r.status_code == 200, r.text
    assert r.json() == {"shutting_down": True}, r.text
    assert server.should_exit is True, "經由 run.build_server 組裝的實例在 shutdown 後 should_exit 未設為 True"