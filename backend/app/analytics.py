"""Optional GitHub-authenticated owner panel for non-Vercel installations."""
from __future__ import annotations

import base64
import hashlib
import os
import re
import secrets
import time
from contextlib import closing
from pathlib import Path
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from . import db, security, traffic
from .owner_report import build_report

router = APIRouter(include_in_schema=False)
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


def _summary() -> dict:
    return build_report(db.connect, traffic._now())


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
    summary = _summary()
    if not _authorized(request):
        return _denied()
    return JSONResponse(summary, headers=PRIVATE)
