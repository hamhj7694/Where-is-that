import base64
from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from app import ai_pipeline, main, public_photo_api, schemas, search_intent


@pytest.mark.parametrize(("query", "needed"), [
    ("지갑", False),
    ("11월 20일 서울역에서 잃어버린 우산", False),
    ("별 무늬가 있는 지갑", True),
    ("파란 우산", True),
    ("긁힌 휴대폰", True),
    ("투명한 손잡이", True),
])
def test_search_input_selects_visual_analysis(query, needed):
    assert search_intent.requires_public_photo(query) is needed


@pytest.mark.parametrize(("status", "failure"), [(403, "forbidden"), (404, "not_found"),
                                                   (429, "rate_limit"), (503, "upstream")])
def test_permanent_and_transient_public_image_status(monkeypatch, status, failure):
    allowed = "https://www.lost112.go.kr/qa/img.jpg"
    def error(url):
        request = httpx.Request("GET", url)
        httpx.Response(status, request=request).raise_for_status()
    monkeypatch.setattr(public_photo_api, "_download_public_bytes", error)
    assert public_photo_api.read_public_thumbnail(allowed) == (None, failure)


def test_public_image_stationary_failures_are_terminal(monkeypatch):
    data = BytesIO()
    Image.new("RGB", (35, 35)).save(data, format="JPEG")
    payloads = iter((b"corrupt", data.getvalue()))
    monkeypatch.setattr(public_photo_api, "_download_public_bytes", lambda _: next(payloads))
    allowed = "https://www.lost112.go.kr/qa/img.jpg"
    assert public_photo_api.read_public_thumbnail("") == (None, "missing")
    assert public_photo_api.read_public_thumbnail("https://example.invalid/blocked.jpg") == (None, "invalid")
    assert public_photo_api.read_public_thumbnail(allowed) == (None, "decode")
    photo, error = public_photo_api.read_public_thumbnail(allowed)
    assert photo.startswith("data:image/jpeg;base64,") and error is None


@pytest.mark.parametrize("image_format", ["JPEG", "MPO"])
def test_large_public_jpeg_decodes_first_image_with_correct_orientation(monkeypatch, image_format):
    monkeypatch.setattr(public_photo_api, "_MAX_PIXELS", 160_000)
    source = BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    extra = {"save_all": True, "append_images": [Image.new("RGB", (464, 348), "blue")]} if image_format == "MPO" else {}
    Image.new("RGB", (464, 348), "orange").save(source, format=image_format, exif=exif, **extra)
    url = "https://www.lost112.go.kr/test/rotated.jpg"
    monkeypatch.setattr(public_photo_api, "_download_public_bytes", lambda _: source.getvalue())
    photo, failure = public_photo_api.read_public_thumbnail(url, side=80)
    assert failure is None
    with Image.open(BytesIO(base64.b64decode(photo.split(",", 1)[1]))) as thumbnail:
        assert thumbnail.size == (60, 80)
        assert not thumbnail.getexif()
        red, _, blue = thumbnail.getpixel((30, 40))
        assert red > blue


@pytest.mark.parametrize(("image_format", "dimensions"), [("PNG", (464, 348)), ("JPEG", (800, 600))])
def test_oversized_public_images_keep_decode_limits(monkeypatch, image_format, dimensions):
    monkeypatch.setattr(public_photo_api, "_MAX_PIXELS", 160_000)
    source = BytesIO()
    Image.new("RGB", dimensions).save(source, format=image_format)
    assert public_photo_api.thumbnail_data(source.getvalue(), side=80, quality=86) is None


@pytest.mark.parametrize(("content_type", "payload_format", "expected_failure"), [
    ("application/octet-stream", "BMP", None),
    ("application/octet-stream", "JPEG", None),
    ("application/octet-stream", "TIFF", "mime"),
    ("application/octet-stream", "HTML", "mime"),
    ("text/html", "JPEG", "mime"),
])
def test_public_photo_generic_content_type_requires_a_supported_image(monkeypatch, content_type, payload_format, expected_failure):
    source = BytesIO()
    if payload_format == "HTML":
        source.write(b"<html>unavailable</html>")
    else:
        Image.new("RGB", (40, 25)).save(source, format=payload_format)

    def response(request):
        return httpx.Response(200, headers={"content-type": content_type}, content=source.getvalue())

    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        monkeypatch.setattr(public_photo_api, "_client", client)
        photo, failure = public_photo_api.read_public_thumbnail("https://www.lost112.go.kr/test/type", side=32)
    assert failure == expected_failure
    assert bool(photo) == (expected_failure is None)


def test_direct_visual_retry_only_repeats_transient_candidates(monkeypatch):
    called = []
    def compare(request):
        ids = [candidate.id for candidate in request.candidates]
        called.append(ids)
        if len(called) == 1:
            return SimpleNamespace(results=[SimpleNamespace(id="ok", basis="photo", imageSimilarity=79)],
                                   failures={"transient":"download", "final":"decode"})
        return SimpleNamespace(results=[SimpleNamespace(id="transient", basis="photo", imageSimilarity=72)], failures={})
    monkeypatch.setattr(ai_pipeline, "match_visual_features", compare)
    rows = [{"id":key,"name":"별무늬 지갑","foundDate":"2026-11-20","imageUrl":f"https://www.lost112.go.kr/test/{key}.jpg"}
            for key in ("ok","transient","final")]
    def listing():
        return {"allItems":[dict(row) for row in rows],"items":[], "hasMore":False,"coverage":{"complete":True}}
    req = schemas.LostFoundBrowseRequest(keyword="별무늬 지갑", searchMode="ai", hints={"selectivePhotos":True})
    first = main._apply_visual_hints(listing(), req, on_candidates=lambda _: None)
    assert first["visualRetryable"] == 1 and first["visualIncomplete"] and not first["visualMore"]
    second = main._apply_visual_hints(listing(), req.model_copy(update={"retryPhotos":True}), previous=first)
    assert set(called[0]) == {"ok", "transient", "final"} and called[1:] == [["transient"]]
    assert second["visualScores"] == {"ok":79,"transient":72}
    assert second["visualRetryable"] == 0


def test_direct_plain_query_does_not_initialize_photo_model(monkeypatch):
    def unexpected(_request):
        pytest.fail("a plain record search initialized a photo model")
    monkeypatch.setattr(ai_pipeline, "match_visual_features", unexpected)
    rows = [{"id":"only","name":"지갑","imageUrl":"https://www.lost112.go.kr/test/ok.jpg"}]
    req = schemas.LostFoundBrowseRequest(keyword="지갑", searchMode="ai", hints={"selectivePhotos":True})
    result = main._apply_visual_hints({"allItems":rows,"items":[]}, req)
    assert [row["id"] for row in result["allItems"]] == ["only"] and result["visualScanned"] == 0


@pytest.mark.parametrize("available", [True, False])
def test_prepare_reports_model_availability_without_inference(monkeypatch, available):
    from app import ai_api, local_vision
    monkeypatch.setattr(local_vision, "clip_available", lambda: available)
    plan = ai_api.prepare_public_text(ai_api.PublicTextInput(query="검은색 가죽 지갑"))
    assert plan.intent["publicClipAvailable"] is available


@pytest.mark.parametrize(("status", "body"), [
    (403, "sensitive-upstream-text"),
    (200, "sensitive-upstream-text"),
    (200, "<r><resultCode>01</resultCode><resultMsg>sensitive-upstream-text</resultMsg></r>"),
])
def test_upstream_response_text_is_never_echoed(monkeypatch, caplog, status, body):
    from app import police_api

    monkeypatch.setattr(police_api._http_client, "get", lambda *a, **k: httpx.Response(status, text=body))
    with pytest.raises(police_api.PoliceError) as error:
        police_api._request("/sample", {})
    assert error.value.code == "lostfound_upstream"
    assert "sensitive-upstream-text" not in str(error.value) + caplog.text
