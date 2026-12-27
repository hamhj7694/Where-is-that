from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import base64
from datetime import datetime, timedelta
import hashlib
from urllib.parse import urlsplit, parse_qs

import httpx
import pytest
from fastapi.testclient import TestClient

from app import analytics as a, config, db, main, traffic

origin = "https://dash.example"
headers = {"origin": origin, "X-Visit-Id": "a" * 32}
base = a.PANEL


@pytest.fixture
def client(tmp_path, monkeypatch):
    for key in ("TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "VERCEL"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(config, "ALLOWED_ORIGINS", [origin])
    monkeypatch.setenv("GEUGEO_ADMIN_ORIGIN", origin)
    monkeypatch.setenv("GEUGEO_ADMIN_CLIENT_ID", "demo-client")
    monkeypatch.setenv("GEUGEO_ADMIN_CLIENT_SECRET", "unit-test-credential")
    monkeypatch.setenv("GEUGEO_ADMIN_GITHUB_ID", "71")
    monkeypatch.setenv("GEUGEO_METRICS", "1")
    with TestClient(main.app, base_url=origin, follow_redirects=False) as c:
        yield c


def login(client, monkeypatch, owner="71"):
    r = client.get(base + "/login")
    assert r.status_code == 303 and r.headers["location"].startswith("https://github.com/login/oauth/authorize?")
    params = parse_qs(urlsplit(r.headers["location"]).query)
    assert params["code_challenge_method"] == ["S256"] and "scope" not in params
    assert params["redirect_uri"] == [origin + a.CALLBACK]
    assert "unit-test-credential" not in r.headers["location"]
    def identity(code, verifier):
        assert code == "testing"
        assert base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=") == params["code_challenge"][0]
        return owner
    monkeypatch.setattr(a, "_github_identity", identity)
    return client.get(a.CALLBACK, params={"state": params["state"][0], "code": "testing"})


def test_disabled_by_default_and_anonymous_cannot_read(client, monkeypatch):
    for path in (base, base + "/data"):
        assert client.get(path).status_code == 404
    assert base not in client.get("/openapi.json").text
    assert client.get(base + "/data", headers={"host": "forged.example"}).status_code == 404
    monkeypatch.delenv("GEUGEO_METRICS")
    assert client.post("/api/traffic/visit", headers=headers).status_code == 404
    assert client.get(base + "/login").status_code == 404


def test_no_shared_user_or_tampered_oauth_state(client, monkeypatch):
    client.cookies.set(config.SESSION_COOKIE_NAME, "member")
    assert client.get(base).status_code == 404
    assert client.get(a.CALLBACK + "?code=fake&state=bad").status_code == 404
    assert login(client, monkeypatch, "72").status_code == 404
    assert not client.cookies.get(a.SESSION)
    assert client.get(base + "/data").status_code == 404


def test_short_lived_session_and_logout(client, monkeypatch):
    result = login(client, monkeypatch)
    assert result.status_code == 303
    assert "HttpOnly" in result.headers["set-cookie"] and "Secure" in result.headers["set-cookie"]
    assert "SameSite=lax" in result.headers["set-cookie"]
    assert client.get(result.request.url).status_code == 404
    page = client.get(base)
    assert page.status_code == 200 and "방문과 가입 현황" in page.text
    assert "unit-test-credential" not in page.text and "__NONCE__" not in page.text
    assert "frame-ancestors 'none'" in page.headers["content-security-policy"]
    assert "no-store" in page.headers["cache-control"]
    assert "no-store" in client.get(base + "/data").headers["cache-control"]
    assert client.get(base + "/data", headers={"Origin": "https://elsewhere.example"}).status_code == 404
    old = client.cookies.get(a.SESSION)
    assert client.post(base + "/logout").status_code == 404
    assert client.post(base + "/logout", headers={"origin": origin}).status_code == 204
    assert client.get(base, headers={"cookie": a.SESSION + "=" + old}).status_code == 404
    login(client, monkeypatch)
    with closing(db.connect()) as conn, conn:
        conn.execute("UPDATE owner_logins SET expires_at = 1")
    assert client.get(base + "/data").status_code == 404


def test_visitor_validation_and_privacy_signals(client):
    endpoint = "/api/traffic/visit"
    assert client.post(endpoint).status_code == 403
    assert client.post(endpoint, headers={**headers, "origin": "https://third.party"}).status_code == 403
    assert client.post(endpoint, headers={**headers, "X-Visit-Id": "malformed"}).status_code == 400
    for flag in ("Sec-GPC", "DNT"):
        assert client.post(endpoint, headers={**headers, flag: "1"}).status_code == 204
    assert a._summary()["unique"] == 0
    assert a._summary()["visits"] is None
    assert a._summary()["days"][-1]["visitors"] is None


def test_production_activation_is_not_a_visit_and_restarts_preserve_totals(client, monkeypatch):
    monkeypatch.setenv("VERCEL_ENV", "production")
    db.init_db()
    report = a._summary()
    today = report["days"][-1]
    assert today["visits"] == today["visitors"] == report["visits"] == report["unique"] == 0
    assert report["days"][-2]["visits"] is None and report["days"][-2]["visitors"] is None
    assert client.post("/api/traffic/visit", headers=headers).status_code == 204
    db.init_db()
    assert a._summary()["visits"] == a._summary()["unique"] == 1


def test_day_boundary_signups_unique_and_repeat_visits(client, monkeypatch):
    clock = datetime(2026, 12, 31, 23, 59, 59, tzinfo=traffic.KST)
    monkeypatch.setattr(traffic, "_now", lambda: clock)
    for _ in range(3):
        assert client.post("/api/traffic/visit", headers=headers).status_code == 204
    clock += timedelta(seconds=1)
    for marker in ["b", "b", "a"]:
        assert client.post("/api/traffic/visit", headers={**headers, "X-Visit-Id": marker * 32}).status_code == 204
    with closing(db.connect()) as conn, conn:
        for i, (provider, ts) in enumerate([("local", "14:59:59"), ("kakao", "15:00:00")]):
            conn.execute("INSERT INTO users(nickname,email,provider,created_at) VALUES(?,?,?,?)",
                         ("never-return", f"private{i}@example.com", provider, "2026-12-31T" + ts + "Z"))
        assert conn.execute("SELECT COUNT(*) FROM traffic_browsers WHERE digest = ?", ("a" * 32,)).fetchone()[0] == 0
    login(client, monkeypatch)
    response = client.get(base + "/data")
    assert "never-return" not in response.text and "example.com" not in response.text
    data = response.json()
    assert data["members"] == 2 and data["unique"] == 2 and data["visitorDays"] == 3
    assert data["firstDay"] == "2026-12-31"
    assert len(data["days"]) == 30 and data["days"][-3]["visitors"] is None
    assert data["days"][-2:] == [
        {"day": "2026-12-31", "visitors": 1, "newVisitors": 1, "visits": 1, "signups": 1},
        {"day": "2027-01-01", "visitors": 2, "newVisitors": 1, "visits": 2, "signups": 1},
    ]
    clock += timedelta(days=1)
    assert a._summary()["days"][-1]["visitors"] == 0
    assert a._summary()["days"][-1]["visits"] == 0
    assert data["visits"] == 3 and data["visitsFrom"] == data["firstDay"]


def test_parallel_refresh_is_idempotent(client):
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda _: traffic._record("b" * 32, traffic._now()), range(18)))
    summary = a._summary()
    assert summary["unique"] == summary["visitorDays"] == summary["visits"] == 1


def test_repeat_visits_and_new_browsers_keep_independent_totals(client, monkeypatch):
    current = datetime(2026, 12, 21, 9, 0, tzinfo=traffic.KST)
    monkeypatch.setattr(traffic, "_now", lambda: current)
    endpoint = "/api/traffic/visit"
    assert client.post(endpoint, headers=headers).status_code == 204
    current += timedelta(minutes=29, seconds=59)
    assert client.post(endpoint, headers=headers).status_code == 204
    assert a._summary()["visits"] == 1
    current += timedelta(seconds=1)
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda _: traffic._record("a" * 32, current), range(12)))
    assert client.post(endpoint, headers={**headers, "X-Visit-Id": "b" * 32}).status_code == 204
    day = a._summary()["days"][-1]
    assert (day["visits"], day["visitors"], day["newVisitors"]) == (3, 2, 2)
    current += timedelta(days=1)
    assert client.post(endpoint, headers=headers).status_code == 204
    login(client, monkeypatch)
    response = client.get(base + "/data")
    data = response.json()
    assert data["visits"] == 4 and data["unique"] == 2 and data["visitorDays"] == 3
    assert data["days"][-1]["visits"] == data["days"][-1]["visitors"] == 1
    assert data["days"][-1]["newVisitors"] == 0
    with closing(db.connect()) as conn:
        recent = conn.execute("SELECT digest FROM traffic_recent").fetchall()
        assert len(recent) == 1 and recent[0][0] != headers["X-Visit-Id"]
        assert recent[0][0] not in response.text


def test_no_invented_history_for_visit_counts(client, monkeypatch):
    current = datetime(2026, 12, 21, 10, tzinfo=traffic.KST)
    monkeypatch.setattr(traffic, "_now", lambda: current)
    with closing(db.connect()) as conn, conn:
        conn.execute("INSERT INTO traffic_days VALUES ('2026-12-20', 12, 9)")
    db.init_db()
    traffic._record("c" * 32, current)
    data = a._summary()
    assert data["visitsFrom"] == "2026-12-21" and data["visits"] == 1
    assert data["unique"] == 10 and data["days"][-2]["visits"] is None
    assert data["days"][-2]["visitors"] == 12
    current += timedelta(days=32)
    data = a._summary()
    assert all(d["visits"] == d["visitors"] == 0 for d in data["days"])
    assert data["visits"] == 1 and data["unique"] == 10


def test_failed_write_rolls_back_session_and_daily_counts(client):
    with closing(db.connect()) as conn, conn:
        conn.execute("""CREATE TRIGGER test_reject BEFORE INSERT ON traffic_days
                        BEGIN SELECT RAISE(ABORT, 'simulated failure'); END""")
    assert client.post("/api/traffic/visit", headers=headers).status_code == 503
    assert a._summary()["visits"] is None
    with closing(db.connect()) as conn, conn:
        for table in ("traffic_visit_days", "traffic_recent", "traffic_browsers"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
        conn.execute("DROP TRIGGER test_reject")
    assert client.post("/api/traffic/visit", headers=headers).status_code == 204
    assert a._summary()["visits"] == 1


def test_github_request_contract_and_session_owner_change(client, monkeypatch):
    calls = []
    http_client = httpx.Client

    def github(request):
        calls.append(request.url.host)
        if request.url.host == "github.com":
            form = parse_qs(request.content.decode())
            assert form["redirect_uri"] == [origin + a.CALLBACK]
            assert form["code_verifier"] and form["code"] == ["test"]
            assert not request.url.query
            return httpx.Response(200, json={"access_token": "ephemeral-test-only", "scope": ""})
        assert str(request.url) == "https://api.github.com/user"
        assert request.headers["Authorization"] == "Bearer ephemeral-test-only"
        return httpx.Response(200, json={"id": 71, "login": "example-only"})

    monkeypatch.setattr(a.httpx, "Client", lambda **kw: http_client(transport=httpx.MockTransport(github), **kw))
    params = parse_qs(urlsplit(client.get(base + "/login").headers["location"]).query)
    response = client.get(a.CALLBACK, params={"state": params["state"][0], "code": "test"})
    assert calls == ["github.com", "api.github.com"]
    assert response.status_code == 303 and response.headers["location"] == base
    assert "ephemeral-test-only" not in response.headers["set-cookie"]
    assert client.get(base + "/data").status_code == 200
    monkeypatch.setenv("GEUGEO_ADMIN_GITHUB_ID", "77")
    assert client.get(base + "/data").status_code == 404


def test_refresh_requires_a_still_valid_owner_session(client, monkeypatch):
    assert login(client, monkeypatch).status_code == 303

    def expired_during_refresh():
        with closing(db.connect()) as conn, conn:
            conn.execute("UPDATE owner_logins SET expires_at = 1")
        return {"members": 99}

    monkeypatch.setattr(a, "_summary", expired_during_refresh)
    denied = client.get(base + "/data")
    assert denied.status_code == 404 and "members" not in denied.text
    assert "no-store" in denied.headers["cache-control"]
