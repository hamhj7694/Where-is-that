from datetime import date, datetime

from fastapi.testclient import TestClient

from app import main, public_discovery
from app.search_period import KST


def row(**kwargs):
    fields = dict(source="police", atcId="T2026", fdSn="1", name="검정 우산",
                  category="우산", color="검정", status="보관 중", foundDate="2026-11-30",
                  orgName="예시보관기관", notes="임의의 연락처", imageUrl="https://example.invalid/test.jpg")
    return {**fields, **kwargs}


def test_feed_uses_only_allowlisted_recent_fields():
    rows = [row(), row(), row(atcId="old", foundDate="2026-11-01"), row(atcId="card", name="카드 가방"),
            row(atcId="done", status="반환 완료"), row(atcId="unsafe/path"), row(atcId="noPhoto", imageUrl=None)]
    items = public_discovery.build_public_items(rows, date(2026, 11, 30))
    assert len(items) == 2
    assert {item["photoStatus"] for item in items} == {"withheld", "no_photo"}
    assert all("imageUrl" not in item and "notes" not in item for item in items)
    assert all(item["title"] == "검정 우산" for item in items)


def test_default_route_does_not_fetch(monkeypatch):
    monkeypatch.setattr(public_discovery, "ENABLED", False)
    response = TestClient(main.app).get("/api/discovery/public")
    assert response.status_code == 404


def test_feed_caches_and_reuses_snapshot_on_upstream_failure(monkeypatch):
    monkeypatch.setattr(public_discovery, "ENABLED", True)
    monkeypatch.setattr(public_discovery, "_cache", None)
    monkeypatch.setattr(public_discovery, "_cached_at", 0)
    monkeypatch.setattr(public_discovery, "_retry_at", 0)
    monkeypatch.setattr(public_discovery.police_api, "configured", lambda: True)
    now = [1200.0]
    calls = []

    def fetch(*args, **kwargs):
        calls.append(kwargs)
        if len(calls) > 1:
            raise public_discovery.police_api.PoliceError("upstream", "test")
        return {"items": [row(foundDate=datetime.now(KST).date().isoformat())], "sources": ["police"], "errors": []}

    monkeypatch.setattr(public_discovery.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(public_discovery.police_api, "search_all", fetch)
    client = TestClient(main.app)
    first = client.get("/api/discovery/public").json()
    assert len(first["items"]) == 1 and not first["stale"]
    assert client.get("/api/discovery/public").json() == first
    assert len(calls) == 1 and calls[0]["rows"] == 40
    now[0] += 901
    assert client.get("/api/discovery/public").json() == {**first, "stale": True}
    assert client.get("/api/discovery/public").json()["stale"]
    assert len(calls) == 2
