from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import gallery_device, local_reference_rank, local_vision, main, public_photo_api


IMAGE = "data:image/jpeg;base64," + "A" * 64
ORIGIN = "http://127.0.0.1:5179"
HEADERS = {"Origin": ORIGIN, "X-Dasichatda-Device": "dasichatda-device-gallery-v1"}
INPUT = {"references": [IMAGE, IMAGE], "candidates": [{"id": "public", "image": IMAGE}]}


def local_client(monkeypatch):
    monkeypatch.setenv("DASICHATDA_DEVICE_PROCESS", "1")
    return TestClient(gallery_device.app, base_url="http://127.0.0.1:5181", client=("127.0.0.1", 50000))


def test_f2_private_endpoint_rejects_non_device_requests(monkeypatch):
    client = local_client(monkeypatch)
    for headers in ({}, {**HEADERS, "Origin": "https://example.invalid"}, {**HEADERS, "Via": "proxy"}):
        assert client.post("/v1/lost-reference-local", headers=headers, json=INPUT).status_code == 403
    assert TestClient(main.app).post("/v1/lost-reference-local", json=INPUT).status_code == 404


def test_private_reference_batches_do_not_echo_inputs(monkeypatch):
    client = local_client(monkeypatch)
    rejected = client.post("/v1/lost-reference-local", headers=HEADERS, json={**INPUT, "filename": "PRIVATE-NAME"})
    assert rejected.status_code == 422
    assert "PRIVATE-NAME" not in rejected.text and IMAGE not in rejected.text
    assert client.post("/v1/lost-reference-local", headers=HEADERS,
                       json={**INPUT, "references": [IMAGE] * 7}).status_code == 422


def test_multi_reference_comparison_uses_same_model_without_gallery_cache(monkeypatch):
    client = local_client(monkeypatch)
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    monkeypatch.setattr(local_vision, "embed_gallery_images", lambda *_: pytest.fail("used the gallery cache"))
    captured = []
    def encode(images, *, grayscale=False):
        captured.append((list(images), grayscale))
        return {id_: (1.0, 0.0) if id_ == "0" else (0.0, 1.0) for id_ in images}
    monkeypatch.setattr(local_vision, "embed_transient_photos", encode)
    monkeypatch.setattr(local_vision, "embed_transient_text", lambda _: (0.0, 1.0))
    before = len(local_vision._GALLERY_VECTORS)
    response = client.post("/v1/lost-reference-local", headers=HEADERS, json={**INPUT, "query": "사진과 비슷하지만 파란색"})
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert response.json()["rankRevision"] == client.get("/v1/status", headers=HEADERS).json()["rankRevision"]
    assert response.json()["results"][0]["imageSimilarity"] == 100
    assert response.json()["results"][0]["textSimilarity"] > 0
    assert captured == [(["0", "1"], True), (["public"], True), (["public"], False)]
    assert len(local_vision._GALLERY_VECTORS) == before
    assert IMAGE not in response.text


def test_local_reference_support_keeps_raw_scores_and_only_returns_a_label(monkeypatch):
    client = local_client(monkeypatch)
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    palette = [0.3, 0.2, 0, 0, 0, 0, 0, 0.7, 0.8, 0, 0, 0]
    monkeypatch.setattr(local_reference_rank, "_photo_view", lambda photo: (photo, palette))
    monkeypatch.setattr(local_vision, "embed_transient_photos", lambda photos, **_: {
        key: (1.0, 0.0) if key == "0" else (0.60, 0.80) for key in photos
    })
    response = client.post("/v1/lost-reference-local", headers=HEADERS, json={
        "references": [IMAGE], "candidates": [{"id": "public", "image": IMAGE}]
    })
    assert response.status_code == 200
    row, = response.json()["results"]
    assert row["imageSimilarity"] == pytest.approx(27.27)
    assert row["referenceSupport"] == "pattern"
    assert IMAGE not in response.text and "palette" not in row


def test_public_thumbnails_accept_only_urls_and_bound_and_strip_original(monkeypatch):
    safe = "https://www.lost112.go.kr/test/public.jpg"
    blocked = "https://example.invalid/private.jpg"
    original = BytesIO()
    Image.new("RGB", (900, 700), "blue").save(original, format="JPEG")
    calls = []
    monkeypatch.setattr(public_photo_api, "_download_public_bytes", lambda url: calls.append(url) or original.getvalue())
    client = TestClient(main.app)
    assert client.post("/api/lostfound/photos/local-thumbnails", json={"urls": [safe], "references": [IMAGE]}).status_code == 422
    response = client.post("/api/lostfound/photos/local-thumbnails", json={"urls": [safe, safe, blocked]})
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    photos = response.json()["photos"]
    assert list(photos) == [safe] and calls == [safe]
    assert max(local_vision._decode(photos[safe]).size) == 448
