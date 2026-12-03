from fastapi.testclient import TestClient
import pytest

from app import gallery_device, local_vision, main

IMAGE = "data:image/jpeg;base64,AAAA"
ENDPOINT = "/v1/gallery-local"
HEADERS = {"Origin": gallery_device.WEB_ORIGIN, "X-Dasichatda-Device": gallery_device.PROTOCOL}


def direct_client(monkeypatch, address="127.0.0.1"):
    monkeypatch.setenv("DASICHATDA_DEVICE_PROCESS", "1")
    return TestClient(gallery_device.app, base_url="http://127.0.0.1:5181", client=(address, 55412))


def test_gallery_candidate_batches_use_local_embeddings(monkeypatch):
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    monkeypatch.setattr(local_vision, "embed_text", lambda _: (1.0, 0.0))

    def embeddings(images):
        return {
            item_id: (1.0, 0.0) if item_id == "target" else (0.0, 1.0)
            for item_id in images if item_id != "unreadable"
        }

    monkeypatch.setattr(local_vision, "embed_gallery_images", embeddings)
    client = direct_client(monkeypatch)
    assert client.get("/v1/status", headers=HEADERS).json() == {
        "service": gallery_device.PROTOCOL, "rankRevision": gallery_device.RANK_REVISION,
    }
    first = client.post(ENDPOINT, headers=HEADERS, json={
        "queryPrompt": "a metal hex nut",
        "candidates": [{"id": f"other-{index}", "image": IMAGE} for index in range(16)],
    })
    last = client.post(ENDPOINT, headers=HEADERS, json={
        "queryPrompt": "a metal hex nut",
        "candidates": [{"id": item_id, "image": IMAGE} for item_id in ["target", "unreadable"]],
    })
    assert first.status_code == last.status_code == 200
    assert first.json()["rankRevision"] == last.json()["rankRevision"] == gallery_device.RANK_REVISION
    assert len(first.json()["results"]) == 16
    assert last.json()["results"] == [{
        "id": "target", "score": 100, "imageSimilarity": 100, "contextRelevance": 100,
    }]
    assert all(result["score"] == 0 for result in first.json()["results"])


def test_gallery_transport_rejects_proxy_remote_bad_origin_and_service(monkeypatch):
    client = direct_client(monkeypatch)
    assert client.get("/v1/status", headers={**HEADERS, "X-Forwarded-For": "127.0.0.1"}).status_code == 403
    assert client.get("/v1/status", headers={**HEADERS, "Origin": "https://example.invalid"}).status_code == 403
    assert client.get("/v1/status", headers={"Origin": gallery_device.WEB_ORIGIN}).status_code == 403
    assert direct_client(monkeypatch, "192.0.2.1").get("/v1/status", headers=HEADERS).status_code == 403
    assert TestClient(main.app).post("/api/ai/vision/gallery-local", json={"private": IMAGE}).status_code == 403
    monkeypatch.delenv("DASICHATDA_DEVICE_PROCESS")
    assert client.get("/v1/status", headers=HEADERS).status_code == 403


def test_gallery_intent_uses_local_vocabulary(monkeypatch):
    client = direct_client(monkeypatch)
    response = client.post("/v1/gallery-intent", headers=HEADERS, json={"query": "검은 지갑"})
    assert response.status_code == 200
    assert "wallet" in response.json()["prompt"]


@pytest.mark.parametrize(("query", "words"), [
    ("검은색 지갑", ("wallet", "black")),
    ("검은색 무선 이어폰", ("earphone", "black")),
    ("남색 우산", ("umbrella", "blue")),
    ("바다와 파도가 보이는 사진", ("ocean", "waves")),
    ("은색 지갑", ("wallet", "silver")),
])
def test_gallery_intent_preserves_distinct_color_and_scene(monkeypatch, query, words):
    response = direct_client(monkeypatch).post("/v1/gallery-intent", headers=HEADERS, json={"query": query})
    assert response.status_code == 200
    prompt = response.json()["prompt"]
    assert all(word in prompt for word in words)
    if "검은색" in query:
        assert "silver" not in prompt
    assert local_vision.requested_colors(("검은색 가방",)) == ("black",)
    assert local_vision.requested_colors(("은색 가방",)) == ("silver",)


def test_reference_ocr_is_available_only_on_the_same_device(monkeypatch):
    from app import reference_ocr

    calls = []

    def read(photo):
        calls.append(photo)
        return ["홍길 동"]

    monkeypatch.setattr(reference_ocr, "read_reference_lines", read)
    client = direct_client(monkeypatch)
    path = "/v1/lost-reference-ocr"
    assert client.post(path, headers=HEADERS, json={"photo": IMAGE}).json() == {"lines": ["홍길 동"]}
    assert client.post(path, headers={**HEADERS, "Origin": "http://127.0.0.1:5185"}, json={"photo": IMAGE}).status_code == 403
    assert client.post(path, headers={**HEADERS, "X-Forwarded-For": "127.0.0.1"}, json={"photo": IMAGE}).status_code == 403
    invalid = client.post(path, headers=HEADERS, json={"photo": "private-content"})
    assert invalid.status_code == 422 and "private-content" not in invalid.text
    assert TestClient(main.app).post(path, json={"photo": IMAGE}).status_code == 404
    assert calls == [IMAGE]
