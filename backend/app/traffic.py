"""Anonymous visit collection for the public service. No reporting routes."""
from __future__ import annotations

import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request, Response

from . import config, db, security

router = APIRouter(include_in_schema=False)
KST = timezone(timedelta(hours=9))
VISIT_SECONDS = 30 * 60


def _now() -> datetime:
    return datetime.now(KST)


def _record(token: str, at: datetime) -> None:
    today = at.astimezone(KST).date().isoformat()
    timestamp = int(at.timestamp())
    # The browser measures inactivity. This independent guard collapses concurrent
    # tabs, retries and old clients. A new KST day always gets a new guard.
    with closing(db.connect()) as conn, conn:
        conn.execute("DELETE FROM traffic_recent WHERE expires_at <= ?", (timestamp,))
        accepted = conn.execute(
            """INSERT INTO traffic_recent(digest, expires_at) VALUES (?, ?)
               ON CONFLICT(digest) DO NOTHING RETURNING expires_at""",
            (security.hash_token(today + ":" + token), timestamp + VISIT_SECONDS),
        ).fetchone()
        if accepted is None:
            return
        conn.execute(
            """INSERT INTO traffic_visit_days(day, visits) VALUES (?, 1)
               ON CONFLICT(day) DO UPDATE SET visits = visits + 1""",
            (today,),
        )
        row = conn.execute(
            """INSERT INTO traffic_browsers (digest, first_day, last_day) VALUES (?, ?, ?)
               ON CONFLICT(digest) DO UPDATE SET last_day = excluded.last_day
               WHERE traffic_browsers.last_day < excluded.last_day RETURNING first_day""",
            (security.hash_token(token), today, today),
        ).fetchone()
        if row is not None:
            conn.execute(
                """INSERT INTO traffic_days(day, visitors, new_visitors) VALUES (?, 1, ?)
                   ON CONFLICT(day) DO UPDATE SET visitors = visitors + 1,
                   new_visitors = new_visitors + excluded.new_visitors""",
                (today, int(row[0] == today)),
            )


@router.post("/api/traffic/visit")
def visit(request: Request) -> Response:
    if os.environ.get("GEUGEO_METRICS") != "1":
        return Response(status_code=404)
    if request.headers.get("origin") not in config.ALLOWED_ORIGINS:
        return Response(status_code=403)
    if request.headers.get("sec-gpc") == "1" or request.headers.get("dnt") == "1":
        return Response(status_code=204)
    token = request.headers.get("x-visit-id", "")
    if not re.fullmatch(r"[a-f0-9]{32}", token):
        return Response(status_code=400)
    try:
        _record(token, _now())
    except (sqlite3.Error, RuntimeError):
        return Response(status_code=503)
    return Response(status_code=204)
