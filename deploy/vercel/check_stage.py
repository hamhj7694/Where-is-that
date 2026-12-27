"""Import only the staged application, without Vercel credentials or a real DB."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient


def check():
    upload = Path(__file__).resolve().parents[2] / ".vercel-stage/upload"
    private = {"analytics.py", "analytics.html", "owner_stats.py", "owner_report.py"}
    for path in upload.rglob("*"):
        if (path.name in private or path.name.startswith(".env") or path.is_symlink()
                or path.suffix in {".db", ".sqlite", ".sqlite3", ".pem", ".pyc"}):
            raise RuntimeError("Private or temporary file in the staged package")
    for name in ("TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "VERCEL_ENV"):
        os.environ.pop(name, None)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(upload))
    with TemporaryDirectory() as data:
        os.environ["GEUGEO_DATA_DIR"] = data
        from api.index import app
        from backend.app import main
        assert Path(main.__file__).resolve().is_relative_to(upload)
        with TestClient(app, follow_redirects=False) as client:
            assert client.get("/api/health").status_code == 200
            assert client.post("/api/ai/search/prepare-local", json={"query": "지갑"}).status_code == 200
            for path in ("/api/owner/analytics", "/api/owner/analytics/data", "/owner", "/owner/api/data"):
                assert client.get(path).status_code == 404
            routes = {route.path for route in app.routes if hasattr(route, "path")}
            assert not any("owner" in route for route in routes)
    print("Public stage verified without deployment.")


if __name__ == "__main__":
    check()
