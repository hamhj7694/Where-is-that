import json
from contextlib import closing
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import db, main


@pytest.fixture
def reports(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "reports.db")
    for key in ("VERCEL", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"):
        monkeypatch.delenv(key, raising=False)
    with TestClient(main.app) as client:
        yield client


def payload():
    return {"requestId": str(uuid4()), "description": "사진 비교가 멈췄어요.",
            "events": [{"screen": "lost-results", "action": "photo-comparison", "secondsAgo": 5, "compared": 12, "failed": 2}]}


def test_anonymous_report_persists_logs_and_retry_is_idempotent(reports):
    data = payload()
    for _ in range(2):
        response = reports.post("/api/bug-reports", json=data)
        assert response.status_code == 201 and response.json() == {"receipt": data["requestId"]}
    with closing(db.connect()) as conn:
        rows = conn.execute("SELECT * FROM bug_reports").fetchall()
        assert len(rows) == 1 and json.loads(rows[0]["events_json"]) == data["events"]
    assert reports.post("/api/bug-reports", json={**data, "description": "changed"}).status_code == 409
    assert reports.get("/api/bug-reports").status_code == 405


def test_report_without_logs_and_private_fields_rejected(reports):
    data = payload()
    assert reports.post("/api/bug-reports", json={**data, "events": []}).status_code == 201
    for invalid in ({"description": "  "}, {"query": "private"}, {"events": data["events"] * 31},
                    {"events": [{**data["events"][0], "url": "/?record=secret"}]},
                    {"events": [{**data["events"][0], "screen": "/lost-found?name=private"}]}):
        assert reports.post("/api/bug-reports", json={**data, **invalid}).status_code == 422
    assert reports.post("/api/bug-reports", json={**data, "description": "a" * 34000}).status_code == 413
    assert reports.post("/api/bug-reports", json=data, headers={"Origin": "https://example.invalid"}).status_code == 403


def test_intake_limit_preserves_acknowledgement_of_saved_reports(reports):
    with closing(db.connect()) as conn, conn:
        for _ in range(59):
            conn.execute("INSERT INTO bug_reports VALUES (?,unixepoch(), 'test','[]')", (str(uuid4()),))
    data = payload()
    assert reports.post("/api/bug-reports", json=data).status_code == 201
    assert reports.post("/api/bug-reports", json=payload()).status_code == 429
    assert reports.post("/api/bug-reports", json=data).status_code == 201
