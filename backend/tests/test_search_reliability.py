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
