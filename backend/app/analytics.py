"""Aggregate visits separately from member accounts. All dates use Korean civil time."""
from __future__ import annotations

import base64
import hashlib
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from . import config, db, security

router = APIRouter(include_in_schema=False)
KST = timezone(timedelta(hours=9))
PANEL = "/api/owner/analytics"
CALLBACK = PANEL + "/callback"
SESSION = "dasichatda_owner"
PROOF = "dasichatda_login"
SESSION_SECONDS = 3600
PRIVATE = {
    "Cache-Control": "private, no-store, max-age=0",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow",
}


def _now() -> datetime:
    return datetime.now(KST)


def _record(token: str, today: str) -> None:
    # Exactly one increment per browser and day even for simultaneous tabs.
    # Only the first and most recent days are kept, with no account identifier.
    with closing(db.connect()) as conn, conn:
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
        _record(token, _now().date().isoformat())
    except (sqlite3.Error, RuntimeError):
        return Response(status_code=503)
    return Response(status_code=204)


def _summary() -> dict:
    now = _now()
    today = now.date()
    start = today - timedelta(days=29)
    with closing(db.connect()) as conn:
        totals = conn.execute(
            """SELECT MIN(day), COALESCE(SUM(new_visitors), 0), COALESCE(SUM(visitors), 0)
               FROM traffic_days"""
        ).fetchone()
        traffic = {r[0]: r[1:] for r in conn.execute(
            "SELECT day, visitors, new_visitors FROM traffic_days WHERE day >= ?",
            (start.isoformat(),),
        )}
        members = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        signups = {r[0]: r[1] for r in conn.execute(
            """SELECT date(created_at, '+9 hours') AS day, COUNT(*) FROM users
               WHERE created_at >= ? GROUP BY day""",
            ((datetime.combine(start, datetime.min.time(), KST)
              .astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")),),
        )}
    days = []
    for i in range(30):
        day = (start + timedelta(days=i)).isoformat()
        covered = totals[0] is not None and day >= totals[0]
        visitors, firsts = traffic.get(day, (0, 0) if covered else (None, None))
        days.append({"day": day, "visitors": visitors, "newVisitors": firsts, "signups": signups.get(day, 0)})
    return {
        "asOf": now.isoformat(timespec="seconds"), "firstDay": totals[0], "unique": totals[1],
        "visitorDays": totals[2], "members": members, "days": days,
    }

def _setting(name: str) -> str:
    return os.environ.get("GEUGEO_ADMIN_" + name, "").strip()


def _configured(request: Request) -> bool:
    origin = _setting("ORIGIN")
    return (
        os.environ.get("GEUGEO_METRICS") == "1"
        and origin == f"{request.url.scheme}://{request.url.netloc}"
        and request.headers.get("origin", origin) == origin
        and (origin.startswith("https://") or origin.startswith("http://127.0.0.1:"))
        and _setting("GITHUB_ID").isascii() and _setting("GITHUB_ID").isdigit()
        and bool(_setting("CLIENT_ID") and _setting("CLIENT_SECRET"))
    )


def _denied() -> Response:
    return Response(status_code=404, headers=PRIVATE)


def _cookie(response: Response, name: str, value: str, ttl: int) -> None:
    response.set_cookie(name, value, max_age=ttl, path=PANEL, httponly=True,
                        secure=_setting("ORIGIN").startswith("https://"), samesite="lax")


def _authorized(request: Request) -> bool:
    token = request.cookies.get(SESSION)
    if not token or not _configured(request):
        return False
    with closing(db.connect()) as conn:
        return conn.execute(
            "SELECT 1 FROM owner_logins WHERE digest = ? AND role = ? AND expires_at > ?",
            (security.hash_token(token), _setting("GITHUB_ID"), int(time.time())),
        ).fetchone() is not None


@router.get(PANEL + "/login")
def login(request: Request) -> Response:
    if not _configured(request):
        return _denied()
    if _authorized(request):
        return RedirectResponse(PANEL, status_code=303, headers=PRIVATE)
    verifier = secrets.token_urlsafe(48)
    state = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    url = "https://github.com/login/oauth/authorize?" + urlencode({
        "client_id": _setting("CLIENT_ID"), "redirect_uri": _setting("ORIGIN") + CALLBACK,
        "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        "allow_signup": "false", "scope": "",
    })
    response = RedirectResponse(url, status_code=303, headers=PRIVATE)
    _cookie(response, PROOF, state + "." + verifier, 600)
    return response


def _github_identity(code: str, verifier: str) -> str:
    # A dedicated OAuth app without repository or email permissions. Keep the token in memory only.
    with httpx.Client(timeout=8, headers={"Accept": "application/json"}) as client:
        token = client.post("https://github.com/login/oauth/access_token", data={
            "client_id": _setting("CLIENT_ID"), "client_secret": _setting("CLIENT_SECRET"),
            "code": code, "code_verifier": verifier, "redirect_uri": _setting("ORIGIN") + CALLBACK,
        }).raise_for_status().json()
        access_token = token.get("access_token") if isinstance(token, dict) else None
        if not isinstance(access_token, str) or not access_token or token.get("scope"):
            return ""
        profile = client.get("https://api.github.com/user", headers={
            "Authorization": "Bearer " + access_token,
        }).raise_for_status().json()
        return str(profile.get("id", "")) if isinstance(profile, dict) else ""


@router.get(CALLBACK)
def callback(request: Request) -> Response:
    expected, _, verifier = request.cookies.get(PROOF, "").partition(".")
    state = request.query_params.get("state", "")
    code = request.query_params.get("code", "")
    if (not _configured(request) or not code or len(code) > 256 or not re.fullmatch(r"[\w-]{64}", verifier, re.ASCII) or
            not state or not state.isascii() or not expected.isascii() or
            not secrets.compare_digest(expected, state)):
        return _denied()
    try:
        identity = _github_identity(code, verifier)
    except (httpx.HTTPError, ValueError):
        return Response("GitHub 연결을 확인하고 다시 로그인해 주세요.", status_code=502,
                        media_type="text/plain", headers=PRIVATE)
    if identity != _setting("GITHUB_ID"):
        denial = _denied()
        _cookie(denial, PROOF, "", 0)
        return denial
    now = int(time.time())
    token = security.new_session_token()
    with closing(db.connect()) as conn, conn:
        conn.execute("DELETE FROM owner_logins WHERE expires_at <= ? OR digest = ?",
                     (now, security.hash_token(request.cookies.get(SESSION, ""))))
        conn.execute("INSERT INTO owner_logins(digest, role, expires_at) VALUES (?, ?, ?)",
                     (security.hash_token(token), identity, now + SESSION_SECONDS))
    response = RedirectResponse(PANEL, status_code=303, headers=PRIVATE)
    _cookie(response, PROOF, "", 0)
    _cookie(response, SESSION, token, SESSION_SECONDS)
    return response


@router.post(PANEL + "/logout")
def logout(request: Request) -> Response:
    if not _configured(request) or request.headers.get("origin") != _setting("ORIGIN"):
        return _denied()
    with closing(db.connect()) as conn, conn:
        conn.execute("DELETE FROM owner_logins WHERE digest = ?",
                     (security.hash_token(request.cookies.get(SESSION, "")),))
    response = Response(status_code=204, headers=PRIVATE)
    _cookie(response, SESSION, "", 0)
    return response


@router.get(PANEL)
def dashboard(request: Request) -> Response:
    if not _authorized(request):
        return _denied()
    nonce = secrets.token_urlsafe(24)
    html = Path(__file__).with_name("analytics.html").read_text(encoding="utf-8")
    return HTMLResponse(html.replace("__NONCE__", nonce), headers={
        **PRIVATE,
        "Content-Security-Policy": (
            f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
            "connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        ),
    })


@router.get(PANEL + "/data")
def data(request: Request) -> Response:
    if not _authorized(request):
        return _denied()
    return JSONResponse(_summary(), headers=PRIVATE)
