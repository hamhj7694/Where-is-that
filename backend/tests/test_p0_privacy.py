import base64
import io
import json
from contextlib import closing

import pytest
from PIL import Image
from fastapi.testclient import TestClient

from app import ai_api, ai_pipeline, config, db, main, police_api, recovery


def _image():
    data = io.BytesIO()
    Image.new("RGB", (4, 5), "blue").save(data, format="PNG")
    return "data:image/png;base64," + base64.b64encode(data.getvalue()).decode("ascii")


PRIVATE_IMAGE = _image()
PRIVATE_QUERY = "SYNTHETIC_PRIVATE_ADDRESS_XYZ"
LEGACY = {
    "records": [
        {"id": "private-f1", "gallery": {"files": [{"dataUrl": PRIVATE_IMAGE, "path": "C:/private/synthetic.png"}]}},
        {"id": "private-f2", "draft": {"query": PRIVATE_QUERY, "photos": [{"dataUrl": PRIVATE_IMAGE}]}},
    ],
    "other": {"legacyFlag": True},
    "valuables": [{"id": "keep", "name": "synthetic object", "status": "kept", "updatedAt": 20,
                   "photos": [{"id": "legacy-photo", "name": "rel.png", "dataUrl": PRIVATE_IMAGE, "path": "C:/private/legacy.png"}]}],
}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "p0.db")
    with TestClient(main.app) as value:
        yield value


def _signup(client, email="p0-a@example.invalid"):
    response = client.post("/api/auth/signup", json={
        "email": email, "password": "syntheticpass123", "nickname": "fixture",
        "recoveryQuestion": recovery.RECOVERY_QUESTIONS[0], "recoveryAnswer": "synthetic",
    })
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _seed(uid, data):
    with closing(db.connect()) as con, con:
        con.execute("INSERT INTO user_content VALUES (?, ?, ?)", (uid, data, 1))


def _stored(uid):
    with closing(db.connect()) as con:
        return con.execute("SELECT payload_json FROM user_content WHERE user_id = ?", (uid,)).fetchone()[0]


def _item(item_id="new"):
    return {"id": item_id, "name": "합성 보관함 항목", "status": "kept", "updatedAt": 50,
            "photos": [{"id": "selected", "name": "selected.png", "dataUrl": PRIVATE_IMAGE}]}


def test_legacy_data_is_hidden_and_other_objects_are_preserved(client):
    uid = _signup(client)
    _seed(uid, json.dumps(LEGACY))
    for path in ("/api/me/content", "/api/me/valuables"):
        response = client.get(path)
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert "private-f1" not in response.text and PRIVATE_QUERY not in response.text and "C:/private" not in response.text
    assert client.get("/api/me/content").json()["records"] == []
    headers = {"X-Geugeo-Account-Id": str(uid)}
    assert client.put("/api/me/content", json={"valuables": []}).status_code == 410
    assert client.put("/api/me/valuables/new", headers=headers, json=_item()).status_code == 200
    assert client.post("/api/me/valuables/new/view", headers=headers).json()["viewedAt"] > 0
    edit = {**_item(), "name": "합성 수정", "updatedAt": 52}
    assert client.put("/api/me/valuables/new", headers=headers, json=edit).status_code == 200
    assert next(item for item in client.get("/api/me/valuables").json() if item["id"] == "new")["viewedAt"] > 0
    assert client.delete("/api/me/valuables/new", headers=headers).status_code == 200
    assert json.loads(_stored(uid)) == LEGACY

    client.post("/api/auth/logout")
    second = _signup(client, "p0-b@example.invalid")
    assert second != uid
    assert client.get("/api/me/valuables", headers=headers).status_code == 409
    assert client.put("/api/me/valuables/new", headers=headers, json=_item()).status_code == 409
    assert client.get("/api/me/valuables").json() == []
    assert json.loads(_stored(uid)) == LEGACY


def test_disallowed_nested_and_large_fields_cannot_change_account(client, monkeypatch):
    uid = _signup(client)
    original = json.dumps(LEGACY)
    _seed(uid, original)
    response = client.put("/api/me/valuables/new", json={**_item(), "records": LEGACY["records"]})
    assert response.status_code == 422 and PRIVATE_IMAGE not in response.text
    nested = _item()
    nested["photos"][0]["thumbnail"] = PRIVATE_IMAGE
    response = client.put("/api/me/valuables/new", json=nested)
    assert response.status_code == 422 and PRIVATE_IMAGE not in response.text
    malformed = _item()
    malformed["photos"][0]["dataUrl"] = "data:image/png;base64,AAAA"
    assert client.put("/api/me/valuables/new", json=malformed).status_code == 422
    monkeypatch.setattr(config, "MAX_CONTENT_BYTES", 72)
    assert client.put("/api/me/valuables/new", json=_item()).status_code == 413
    assert client.put("/api/me/valuables/new", content=iter([b"{}"])).status_code == 411
    assert _stored(uid) == original


def test_malformed_legacy_storage_fails_closed(client):
    uid = _signup(client)
    original = '{"valuables":{"unexpected":0},"records":[]}'
    _seed(uid, original)
    assert client.get("/api/me/valuables").status_code == 409
    assert client.put("/api/me/valuables/new", json=_item()).status_code == 409
    assert _stored(uid) == original


def test_external_model_and_attachments_are_denied_even_with_client_confirmation(client, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("external model boundary was called")
    monkeypatch.setattr(ai_pipeline, "_completion", forbidden)
    ai = {"mode": "lost", "query": PRIVATE_QUERY, "images": [PRIVATE_IMAGE], "externalProcessingConfirmed": True}
    for path, body in (
        ("/api/ai/search/prepare", ai),
        ("/api/ai/vision/compare", ai),
        ("/api/ai/vision/match-public", {"references": [PRIVATE_IMAGE], "localOnly": True}),
        ("/api/ai/search/rank-context", {"candidateDataProcessingConfirmed": True}),
    ):
        response = client.post(path, json=body)
        assert response.status_code == 403 and PRIVATE_IMAGE not in response.text
    assert client.post("/api/ai/search/prepare-local", json={"query": "검정 지갑", "images": [PRIVATE_IMAGE]}).status_code == 422
    assert client.post("/api/ai/vision/match-public-local", json={
        "query": "지갑", "candidates": [{"id": "test"}], "references": [PRIVATE_IMAGE],
    }).status_code == 422
    assert client.post("/api/lostfound/search", json={"keyword": "지갑", "images": [PRIVATE_IMAGE]}).status_code == 422
    result = client.post("/api/ai/search/prepare-local", json={"query": "검정 지갑"})
    assert result.status_code == 200 and result.json()["imageDescriptions"] == []
    context = client.post("/api/ai/search/rank-context-local", json={
        "searchQuery": "검정 지갑", "candidates": [{"id": "a", "name": "검정 지갑"}, {"id": "b", "name": "빨강 우산"}],
    })
    assert context.status_code == 200 and context.json()["results"][0]["id"] == "a"


@pytest.mark.parametrize("product", ["지갑", "바나나"])
def test_public_name_query_drops_private_free_text(monkeypatch, product):
    calls = []
    def search(source, keyword, page, rows):
        calls.append(keyword)
        return {"items": [], "totalCount": 0}
    monkeypatch.setattr(police_api, "search", search)
    police_api.search_all(f"{PRIVATE_QUERY} {product}", hints={"apiKeywords": [PRIVATE_QUERY, product]}, minimize_lookup=True)
    assert calls and set(calls) == {product}
