from types import SimpleNamespace

from app import ai_graph, ai_pipeline, local_vision, main, police_api
from app.schemas import LostFoundBrowseRequest


def test_direct_ai_publishes_evidence_only_and_keeps_unseen_pool(monkeypatch):
    def candidate(i, title, has_photo=False):
        return {"id": str(i), "name": title, "category": "기타", "color": "노란색",
                "foundDate": "2026-11-20", "matchTier": 1,
                "imageUrl": f"https://www.lost112.go.kr/{i}.jpg" if has_photo else ""}

    rows = [candidate(0, "바나나 모양 키링"), candidate(1, "습득물", True),
            candidate(2, "노란 지갑", True), *[candidate(i, "노란 봉투") for i in range(3, 170)]]
    def compare(req):
        return SimpleNamespace(results=[SimpleNamespace(id=c.id, basis="photo",
            imageSimilarity={"1": 71, "2": 43}[c.id]) for c in req.candidates])
    monkeypatch.setattr(ai_pipeline, "match_visual_features", compare)
    req = LostFoundBrowseRequest(keyword="바나나", rows=40, page=5, searchMode="ai",
                                 hints={"imageFeatures": ["노란색"]})
    changes = []
    result = main._apply_visual_hints({"allItems": rows}, req, on_candidates=changes.extend)
    assert [r["id"] for r in result["allItems"]] == ["0", "1"]
    assert result["total"] == 2 and result["items"] == []
    assert "2" not in [r["id"] for r in changes]
    assert len(result["_unmatchedCandidates"]) == 168


def test_expanded_color_cannot_substitute_for_requested_object(monkeypatch):
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    monkeypatch.setattr(local_vision, "embed_text", lambda prompt: (1., 0.) if prompt == "a photo of banana" else (0., 1.))
    monkeypatch.setattr(local_vision, "crop_target", lambda data, *_: (data, False))
    monkeypatch.setattr(local_vision, "embed_image", lambda data: (0., 1.) if data == "yellow-wallet" else (1., 0.))
    scores = ai_graph._visual_embed({
        "request": SimpleNamespace(query="바나나", imageFeatures=["노란색 지갑"], references=[], localOnly=True, photoOnly=True),
        "photo_images": {"a": "banana", "b": "yellow-wallet"}, "target_hints": "바나나 노란색 지갑",
    })["computed"]
    assert scores["a"] >= main.VISUAL_STRONG_MIN > scores["b"]


def test_direct_name_lookup_includes_original_object_when_hints_drift(monkeypatch):
    calls = []
    monkeypatch.setattr(police_api, "search", lambda source, term, *_:
                        calls.append((source, term)) or {"items": [], "totalCount": 0})
    monkeypatch.setattr(police_api, "_period_candidates", lambda *_: {
        "bySource": {s: [] for s in police_api.SOURCES}, "sources": list(police_api.SOURCES),
        "errors": [], "photoPriority": [], "hasMore": False, "periodCursor": None,
        "coverage": {"complete": True, "sources": {s: {"pagesRead": 1} for s in police_api.SOURCES}}})
    police_api.browse_all("노란색 바나나", search_mode="ai", period_mode=True, hints={"apiKeywords": ["노랑"]})
    assert all((source, "바나나") in calls for source in police_api.SOURCES)


def test_object_and_explicit_color_have_separate_roles():
    rows = [{"id": key, "name": name, "color": color, "foundPlace": place}
            for key, name, color, place in [
                ("z", "우산", "검정", ""), ("a", "우산", "노란색", ""),
                ("wrong", "지갑", "노란색", "우산 상점")]]
    result = main._rank_browse_result({"allItems":rows}, {}, "노란색 우산", 1, 40, evidence_only=True)
    assert [r["id"] for r in result["items"]] == ["a", "z"]
    assert local_vision.direct_subject_labels("바나나 그림이 있는 가방") == ("handbag",)
    assert local_vision.direct_subject_labels("오렌지색 우산") == ("umbrella",)


def test_unfinished_name_lookup_remains_available_even_if_first_page_is_empty():
    result = main._apply_visual_hints({"items": [], "hasMore": True, "coverage": {"complete": False}},
        LostFoundBrowseRequest(keyword="우산", searchMode="ai"))
    assert result["total"] == 0 and result["visualMore"]
