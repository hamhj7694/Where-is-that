"""Vercel entry point. Private photos and local developer tools stay off the server."""
import os
from threading import Lock

from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

hosts = [os.environ.get(key) for key in ("VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_BRANCH_URL")]
origins = os.environ.get("GEUGEO_ALLOWED_ORIGINS", "").split(",")
origins.extend("https://" + host for host in hosts if host)
os.environ["GEUGEO_ALLOWED_ORIGINS"] = ",".join(origin for origin in origins if origin)
os.environ["GEUGEO_COOKIE_SECURE"] = "true"
os.environ["VERCEL"] = "1"

from backend.app import db
from backend.app.main import app

_initialized = False
_init_lock = Lock()


def initialize_database():
    global _initialized
    with _init_lock:
        if not _initialized:
            db.init_db()
            _initialized = True


@app.middleware("http")
async def hosted_request(request, call_next):
    path = request.url.path
    if not path.startswith("/api/") or path.startswith(("/api/pipeline/", "/api/owner/")):
        return JSONResponse({"detail": "Not Found"}, status_code=404)
    if os.environ.get("VERCEL_ENV") == "preview" and path.startswith(("/api/ai/", "/api/lostfound/", "/api/discovery/")):
        # Vercel has checked team access. Public search itself is anonymous.
        request.scope["headers"] = [
            (name, value) for name, value in request.scope["headers"]
            if name.lower() not in (b"cookie", b"authorization")
        ]
    if path not in ("/api/health", "/api/lostfound/reference-categories", "/api/ai/search/prepare-local"):
        if not os.environ.get("TURSO_DATABASE_URL") or not os.environ.get("TURSO_AUTH_TOKEN"):
            return JSONResponse({"code": "storage_unavailable", "message": "서비스 저장소 연결을 준비하고 있어요."}, status_code=503)
        if not _initialized:
            await run_in_threadpool(initialize_database)
    return await call_next(request)
