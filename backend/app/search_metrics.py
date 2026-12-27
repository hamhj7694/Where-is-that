"""Optional daily counters. No identity, client-supplied labels, read route or per-search rows."""

import os
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from contextvars import ContextVar
from datetime import timedelta
from threading import Lock
from typing import Annotated, Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from starlette.background import BackgroundTasks
from starlette.concurrency import run_in_threadpool

from . import config, db, traffic

router = APIRouter(include_in_schema=False)
MODES = ("text", "photo", "mixed", "basic", "ai")
PATHS = {
    "/api/lostfound/search",
    "/api/lostfound/browse",
    "/api/lostfound/browse/jobs",
    "/api/lostfound/photos/local-thumbnails",
    "/api/ai/vision/match-public-local",
}
Millis = Annotated[int, Field(strict=True, ge=0, le=3_600_000)]


class Sample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["text", "photo", "mixed", "basic", "ai"]
    outcome: Literal["ok", "empty", "partial", "error", "stopped", "unknown"]
    first: Millis | None = None
    total: Millis | None = None
    combined: Millis | None = None
    context: Millis | None = None
    image: Millis | None = None

    @model_validator(mode="after")
    def validate_times(self):
        observed = [
            n
            for n in (self.first, self.combined, self.context, self.image)
            if n is not None
        ]
        if self.outcome == "empty" and observed:
            raise ValueError("Unexpected card")
        if (self.total is None) != (self.outcome in {"stopped", "unknown"}):
            raise ValueError("Unexpected completion time")
        if self.total is not None and any(n > self.total for n in observed):
            raise ValueError("Invalid timing")
        return self


def permitted(request: Request):
    return (
        os.environ.get("GEUGEO_SEARCH_METRICS") == "1"
        and request.headers.get("origin") in config.ALLOWED_ORIGINS
        and request.headers.get("dnt") != "1"
        and request.headers.get("sec-gpc") != "1"
    )


def save(mode, counters):
    today = traffic._now().astimezone(traffic.KST).date()
    if not counters:
        return
    with closing(db.connect()) as conn, conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS search_daily (
            day TEXT NOT NULL, mode TEXT NOT NULL, metric TEXT NOT NULL,
            bucket INTEGER NOT NULL, n INTEGER NOT NULL,
            PRIMARY KEY(day, mode, metric, bucket))""")
        conn.execute(
            "DELETE FROM search_daily WHERE day < ?",
            ((today - timedelta(days=29)).isoformat(),),
        )
        values = ",".join(["(?,?,?,?,?)"] * len(counters))
        params = tuple(
            value
            for (metric, bucket), n in counters.items()
            for value in (today.isoformat(), mode, metric, bucket, n)
        )
        conn.execute(
            "INSERT INTO search_daily(day,mode,metric,bucket,n) VALUES "
            + values
            + " ON CONFLICT(day,mode,metric,bucket) DO UPDATE SET n=n+excluded.n",
            params,
        )


@router.post("/api/traffic/search")
async def submit(request: Request):
    if not permitted(request):
        return Response(status_code=404)
    size = request.headers.get("content-length", "")
    if not size.isascii() or not size.isdigit() or len(size) > 3 or int(size) > 512:
        return Response(status_code=413)
    try:
        sample = Sample.model_validate_json(await request.body())
    except ValidationError:
        return Response(status_code=400)
    counts = {(sample.outcome, -1): 1}
    for key in ("first", "total", "combined", "context", "image"):
        ms = getattr(sample, key)
        if ms is not None:
            # Store upper bounds only, with wider bins in the long tail.
            step = 100 if ms <= 10_000 else 1000 if ms <= 120_000 else 10_000
            counts[key, ((ms + step - 1) // step) * step] = 1
    try:
        await run_in_threadpool(save, sample.mode, counts)
    except Exception:
        return Response(status_code=503)
    return Response(status_code=204)


class Batch:
    def __init__(self, mode):
        self.mode = mode
        self.lock = Lock()
        self.counts = Counter()

    def flush(self):
        try:
            with self.lock:
                snapshot = self.counts.copy()
            save(self.mode, snapshot)
        except Exception:
            # Best effort only. No retries, payload logging or changes to the search.
            pass


_current: ContextVar[Batch | None] = ContextVar("public_request_counts", default=None)


def count(metric):
    batch = _current.get()
    if batch is not None:
        with batch.lock:
            batch.counts[metric, -1] += 1


class PublicPool(ThreadPoolExecutor):
    """Only pass the counters to the nested fetch workers, never the HTTP context."""

    def submit(self, fn, /, *args, **kwargs):
        batch = _current.get()
        if batch is None:
            return super().submit(fn, *args, **kwargs)

        def work():
            token = _current.set(batch)
            try:
                return fn(*args, **kwargs)
            finally:
                _current.reset(token)

        return super().submit(work)


async def measure(request, call_next):
    mode = request.headers.get("x-search-mode")
    if (
        mode not in MODES
        or request.method != "POST"
        or request.url.path not in PATHS
        or not permitted(request)
    ):
        return await call_next(request)
    batch = Batch(mode)
    token = _current.set(batch)
    try:
        response = await call_next(request)
    finally:
        _current.reset(token)
    tasks = BackgroundTasks()
    if response.background:
        tasks.add_task(response.background)
    tasks.add_task(batch.flush)
    response.background = tasks
    return response
