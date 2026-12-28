import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


def _read_env_value(paths: tuple[Path, ...], key: str) -> Optional[str]:
    for path in paths:
        if not path.is_file():
            continue
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = (part.strip() for part in line.split("=", 1))
            if k == key:
                return v[1:-1] if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"') else v
    return None


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    max_image_bytes: int = 25 * 1024 * 1024
    max_video_bytes: int = 500 * 1024 * 1024
    orphan_grace_seconds: int = 24 * 3600
    frontend_dist: Optional[Path] = None
    physio_server_script: Optional[Path] = None
    physio_port: int = 3000

    @property
    def db_path(self) -> Path:
        return self.data_dir / "cardboard.db"

    @property
    def media_dir(self) -> Path:
        return self.data_dir / "media"

    @staticmethod
    def from_env() -> "Settings":
        root = Path(__file__).resolve().parents[2]
        data_dir = Path(os.environ.get("CARDBOARD_DATA", root / "data")).resolve()
        dist = root / "frontend" / "dist"
        raw_physio = os.environ.get("CARDBOARD_PHYSIO_SERVER")
        if raw_physio is None:
            raw_physio = _read_env_value((root / "backend" / ".env", root / ".env"), "CARDBOARD_PHYSIO_SERVER")
        physio_script = (
            Path(raw_physio.strip()).expanduser().resolve() if raw_physio and raw_physio.strip() else None
        )
        return Settings(
            data_dir=data_dir,
            frontend_dist=dist if dist.is_dir() else None,
            physio_server_script=physio_script,
        )

