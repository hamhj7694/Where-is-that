from datetime import date

import pytest
from fastapi.testclient import TestClient

from app import ai_api, db, gallery_rank, main, police_api, search_intent


@pytest.mark.parametrize(("query", "expected"), [
    ("노을과 파도가 보이는 사진", ("sunset", "waves")),
    ("가방과 우산이 같이 있는 사진", ("bag", "umbrella")),
    ("가죽에 긁힌 자국이 있는 사진", ("leather", "scratched")),
    ("파란색 워셔와 녹슨 볼트 사진", ("blue", "washer", "bolt")),
])
def test_gallery_keeps_visual_clues_together(query, expected):
    result = gallery_rank.gallery_search_prompts(query)
    prompt = result["contextPrompt"] or result["prompt"]
    assert all(term in prompt for term in expected), result


@pytest.mark.parametrize(("query", "expected"), [
    ("카시오 F-91W 전자 손목시계", "a photo of wristwatch"),
    ("벚꽃 그림이 있는 장우산", "a photo of umbrella"),
    ("파란색 손목시계", "a photo of wristwatch with blue"),
])
def test_gallery_primary_prompt_uses_the_structured_target(query, expected):
    assert gallery_rank.gallery_search_prompts(query)["prompt"] == expected


@pytest.mark.parametrize(("query", "exact", "other"), [
    ("가죽 지갑", {"name": "지갑", "notes": "가죽 재질"}, {"name": "가죽", "category": "지갑"}),
    ("지하철역에서 발견한 지갑", {"name": "지갑", "foundPlace": "지하철역"}, {"name": "지갑", "storagePlace": "지하철역"}),
    ("파란 가방", {"name": "가방", "color": "블루(파랑)"}, {"name": "가방", "color": "옐로우(노랑)"}),
])
def test_public_context_ranks_actual_metadata(query, exact, other):
    result = ai_api.rank_public_context(ai_api.PublicContextInput(
        originalQuery=query, candidates=[
            ai_api.PublicContextCandidate(id="other", **other),
            ai_api.PublicContextCandidate(id="exact", **exact),
        ],
    ))
    assert [row.id for row in result["results"]] == ["exact", "other"]
    assert result["results"][0].score > result["results"][1].score


def test_direct_ai_prefers_record_clues_to_visual_only_in_same_tier():
    rows = [
        {"id": "photo", "name": "검수 물품", "category": "지갑", "subject": "가죽", "visualScore": 93, "matchTier": 1},
        {"id": "record", "name": "지갑", "notes": "가죽 재질", "matchTier": 1},
    ]
    result = main._rank_browse_result({"allItems": rows}, {}, "가죽 지갑", 1, 20, evidence_only=True)
    assert [row["id"] for row in result["items"]] == ["record", "photo"]


def test_public_place_evidence_is_not_storage_place():
    evidence = search_intent.text_evidence("서울역에서 잃어버린 지갑", {
        "name": "지갑", "foundPlace": "시청역", "storagePlace": "서울역 유실물 센터",
    })
    assert any(clue["role"] == "context" and clue["state"] == "unknown" for clue in evidence)


def test_period_response_scores_each_photo_without_mutating_source_rows(monkeypatch):
    item = {"id": "police:F1:1", "atcId": "F1", "fdSn": "1", "source": "police", "name": "파란 가방", "category": "가방",
            "foundDate": date.today().isoformat(), "imageUrl": "https://www.lost112.go.kr/fixture.jpg"}
    monkeypatch.setattr(police_api, "_period_candidates", lambda *_: {
        "bySource": {"police": [item], "portal": []}, "sources": ["police"], "errors": [],
        "photoPriority": [], "coverage": {"complete": True}, "periodCursor": {"scope": "a"*64, "pages": {}},
        "hasMore": False, "periodRows": 1,
    })
    monkeypatch.setattr(police_api, "search", lambda *_: {"items": [], "totalCount": 0})
    monkeypatch.setattr(police_api, "configured", lambda: True)
    monkeypatch.setattr(db, "cache_get", lambda *_: None)
    monkeypatch.setattr(db, "cache_set", lambda *_: None)
    client = TestClient(main.app)
    def compare(query):
        response = client.post("/api/lostfound/search", json={"keyword": query, "originalQuery": query, "periodSearch": True})
        assert response.status_code == 200
        return response.json()["photoItems"][0]["searchContextScore"]
    assert compare("파란 가방") == 100
    assert compare("빨간 지갑") == 0
    assert "searchContextScore" not in item
