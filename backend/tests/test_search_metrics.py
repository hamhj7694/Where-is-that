from contextlib import closing
from datetime import datetime, timezone

import httpx
import pytest
from app import config, db, main, owner_report, police_api, public_photo_api, traffic
from app import search_metrics as stats
from fastapi.testclient import TestClient

ORIGIN = "https://test.invalid"
HEADERS = {"origin": ORIGIN, "x-search-mode": "text"}
PATH = "/api/traffic/search"
NOW = datetime(2026, 12, 25, 15, tzinfo=timezone.utc)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config, "ALLOWED_ORIGINS", [ORIGIN])
    monkeypatch.setenv("GEUGEO_SEARCH_METRICS", "1")
    monkeypatch.setattr(traffic, "_now", lambda: NOW)
    with TestClient(main.app, base_url=ORIGIN) as c:
        yield c


def report():
    return owner_report.build_report(db.connect, NOW).get("search", [])


def test_private_daily_counters_and_denominators(client):
    for outcome, times in [
        ("ok", {"first": 212, "total": 1000, "combined": 212, "context": 594}),
        ("empty", {"total": 1100}),
        ("partial", {"first": 1300, "total": 21051, "image": 1300}),
        ("error", {"total": 500}),
        ("stopped", {}),
        ("unknown", {}),
    ]:
        response = client.post(
            PATH, headers=HEADERS, json={"mode": "text", "outcome": outcome, **times}
        )
        assert response.status_code == 204
    (row,) = report()
    assert row["day"] == "2026-12-26" and row["samples"] == 6 and row["completed"] == 4
    assert row["failurePct"] == 25
    assert row["first"] == {"n": 2, "p50": 300, "p95": 1300}
    assert row["total"] == {"n": 4, "p50": 1000, "p95": 22000}
    assert row["image"]["n"] == row["context"]["n"] == row["combined"]["n"] == 1
    assert client.get(PATH).status_code == 405
    assert client.get("/api/owner/analytics/data").status_code == 404
    with closing(db.connect()) as conn, conn:
        conn.execute("INSERT INTO search_daily VALUES ('2026-11-26','text','ok',-1,5)")
    client.post(PATH, headers=HEADERS, json={"mode": "photo", "outcome": "stopped"})
    with closing(db.connect()) as conn:
        assert (
            conn.execute("SELECT MIN(day) FROM search_daily").fetchone()[0]
            == "2026-12-26"
        )


def test_opt_out_and_strict_payload(client, monkeypatch):
    valid = {"mode": "ai", "outcome": "empty", "total": 107}
    for extra in (
        {"query": "private"},
        {"first": 1},
        {"total": -1},
        {"total": True},
        {"mode": "user-defined"},
        {"outcome": "unknown"},
    ):
        assert (
            client.post(PATH, headers=HEADERS, json={**valid, **extra}).status_code
            == 400
        )
    for headers in (
        {},
        {**HEADERS, "dnt": "1"},
        {**HEADERS, "sec-gpc": "1"},
        {"origin": "https://elsewhere.invalid"},
    ):
        assert client.post(PATH, headers=headers, json=valid).status_code in (403, 404)
    monkeypatch.delenv("GEUGEO_SEARCH_METRICS")
    assert client.post(PATH, headers=HEADERS, json=valid).status_code == 404
    assert not report()


def test_three_calls_one_search_timeout_and_cache(client, monkeypatch):
    monkeypatch.setattr(police_api, "configured", lambda: True)

    def fake_get(*args, **kwargs):
        raise httpx.ReadTimeout("test only")

    monkeypatch.setattr(police_api._http_client, "get", fake_get)

    def simulate(*args, **kwargs):
        def query(_):
            with pytest.raises(police_api.PoliceError):
                police_api._request("/test", {})

        with stats.PublicPool(max_workers=3) as pool:
            list(pool.map(query, range(3)))
        return dict(items=[], total=0, sources=["police"], errors=[])

    monkeypatch.setattr(police_api, "search_all", simulate)
    for _ in range(2):
        r = client.post(
            "/api/lostfound/search", headers=HEADERS, json={"keyword": "지갑"}
        )
        assert r.status_code == 200
    client.post(
        PATH, headers=HEADERS, json={"mode": "text", "outcome": "empty", "total": 480}
    )
    (row,) = report()
    assert row["samples"] == row["result_cache"] == 1
    assert row["list_calls"] == row["list_timeout"] == 3


def test_thumbnail_limits_privacy_and_storage_failure(client, monkeypatch):
    photo = "https://www.lost112.go.kr/test/metrics.jpg"
    with httpx.Client(
        transport=httpx.MockTransport(lambda request: httpx.Response(429))
    ) as mock:
        monkeypatch.setattr(public_photo_api, "_client", mock)
        for headers in (HEADERS, {**HEADERS, "sec-gpc": "1"}, {"origin": ORIGIN}):
            r = client.post(
                "/api/lostfound/photos/local-thumbnails",
                headers=headers,
                json={"urls": [photo]},
            )
            assert r.json()["failures"][photo] == "rate_limit"
        (row,) = report()
        assert row["photo_calls"] == row["photo_429"] == 1 and row["samples"] == 0

        def failed(*args):
            raise RuntimeError("unavailable")

        monkeypatch.setattr(stats, "save", failed)
        r = client.post(
            "/api/lostfound/photos/local-thumbnails",
            headers=HEADERS,
            json={"urls": [photo]},
        )
        assert r.status_code == 200 and r.json()["failures"][photo] == "rate_limit"
        assert (
            client.post(
                PATH, headers=HEADERS, json={"mode": "text", "outcome": "unknown"}
            ).status_code
            == 503
        )
