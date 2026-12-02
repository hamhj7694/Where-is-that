from datetime import date

import pytest

from app import ai_api, gallery_rank, local_vision, police_api, search_intent, search_period


@pytest.mark.parametrize(("query", "roles"), [
    ("짱구 지갑", [("distinguishing", "짱구"), ("target", "지갑")]),
    ("짱구 그림 가방", [("distinguishing", "짱구"), ("target", "가방")]),
    ("하치와레 카드", [("distinguishing", "하치와레"), ("target", "카드")]),
    ("검은색 가죽 지갑", [("color", "검은색"), ("attribute", "가죽"), ("target", "지갑")]),
    ("지퍼가 고장 난 가방", [("attribute", "지퍼가"), ("state", "고장"), ("target", "가방")]),
    ("바나나", [("target", "바나나")]),
    ("바나나 그림 지갑", [("distinguishing", "바나나"), ("target", "지갑")]),
    ("파란 문어 그림", [("color", "파란"), ("distinguishing", "문어")]),
    ("별토콩 그림 필통", [("distinguishing", "별토콩"), ("target", "필통")]),
    ("바다와 파도가 보이는 사진", [("scene", "바다"), ("scene", "파도")]),
    ("서울역에서 잃어버린 스누피 파우치", [("distinguishing", "스누피"), ("context", "서울역"), ("target", "파우치")]),
    ("김지원 텀블러", [("private_text", "김지원"), ("target", "텀블러")]),
])
def test_local_intent_keeps_query_clues_by_role(query, roles):
    draft = ai_api.prepare_public_text(ai_api.PublicTextInput(query=query))
    clues = draft.intent["clues"]
    assert draft.originalQuery == query
    for role, text in roles:
        assert any(clue["role"] == role and clue["text"] == text for clue in clues), clues


def test_published_tokens_require_reviewed_public_words():
    assert search_intent.approved_public_terms("김지원 스누피 파우치 01012345678 강남대로") == ["스누피", "파우치"]
    assert "짱구" not in search_intent.approved_public_terms("내짱구네임 지갑")
    assert search_intent.intent_payload("사진과 비슷하지만 빨간색인 물건", {})["referenceRelation"] == "preserve_with_text_changes"
    assert search_intent.intent_payload("파란 문어 그림", {})["uncertainTarget"]


def test_collection_keeps_open_photo_pool_and_local_evidence_and_independent_cursors(monkeypatch):
    calls = []
    now = date.today().isoformat()
    photo = {"id": "photo", "source": "police", "name": "습득 물품", "foundDate": now, "imageUrl": "example.jpg"}
    exact = {"id": "exact", "source": "portal", "name": "짱구 지갑", "foundDate": now}
    plain = {"id": "plain", "source": "police", "name": "지갑", "foundDate": now}
    for row in (photo, exact, plain):
        row.update(subject="", category="")
    monkeypatch.setattr(police_api, "_period_candidates", lambda *a: {
        "bySource": {"police": [photo], "portal": []}, "sources": ["police", "portal"], "errors": [],
        "photoPriority": [], "coverage": {"complete": True}, "periodCursor": {"scope": "a"*64, "pages": {}}, "hasMore": False,
    })

    def lookup(source, keyword, page, rows):
        calls.append((source, keyword, page))
        if (source, keyword) == ("portal", "짱구"):
            return {"items": [plain.copy() if page == 1 else exact.copy()], "totalCount": 2}
        return {"items": [plain.copy()] if keyword == "지갑" else [], "totalCount": int(keyword == "지갑")}

    monkeypatch.setattr(police_api, "search", lookup)
    def step(page, cursor):
        return police_api.search_in_period("짱구 지갑", page, 1, {}, cursor, original_query="짱구 지갑", photo_category="", filters={})
    first = step(1, None)
    second = step(2, first["periodCursor"])
    assert len(calls) == 5 and calls[-1] == ("portal", "짱구", 2)
    assert not second["hasMore"]
    assert first["photoItems"][0]["id"] == "photo"
    assert search_intent.evidence_tier(first["items"][0]["searchEvidence"]) == 1
    assert search_intent.evidence_tier(second["items"][0]["searchEvidence"]) == 3


def test_comparing_photo_cues_keeps_local_distinct_prompts_without_confirming_print(monkeypatch):
    prompts = []
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    monkeypatch.setattr(local_vision, "crop_target", lambda image, *_: (image, None))
    monkeypatch.setattr(local_vision, "embed_image", lambda *_: (1.0, 0.0))
    monkeypatch.setattr(local_vision, "embed_text", lambda term: prompts.append(term) or ((0.3, 0.7) if "Shin-chan" in term else (1.0, 0.0)))
    evidence = {}
    reply = local_vision.score_text_image_similarity(["짱구 지갑"], {"only": "image"}, object_query="짱구 지갑", evidence_out=evidence)
    assert "only" in reply
    assert any("wallet with Crayon Shin-chan cartoon print" in p for p in prompts)
    assert any(p.startswith("a close-up of Crayon") for p in prompts)
    assert {clue["role"] for clue in evidence["only"]} == {"target", "distinguishing"}
    assert {clue["state"] for clue in evidence["only"]} == {"unknown"}


def test_gallery_context_prompt_adds_scene_and_visual_clues():
    prompts = gallery_rank.gallery_search_prompts("가죽 지갑과 파도가 보이는 사진")
    assert "wallet" in prompts["prompt"] and "leather" in prompts["contextPrompt"]
    assert "waves" in prompts["contextPrompt"]
    assert gallery_rank.gallery_search_prompts("지갑")["contextPrompt"] == ""


def test_repeated_source_page_reports_incomplete_and_keeps_cursor(monkeypatch):
    monkeypatch.setattr(police_api, "PERIOD_PAGE_ROWS", 1)
    def identical(source, params, page):
        return {"items":[{"id":source + "same", "foundDate":"2026-11-28"}], "totalCount":10}
    monkeypatch.setattr(police_api, "_cached_period_page", identical)
    period = search_period.resolve_period({}, {}, today=date(2026, 12, 1))
    first = police_api._period_candidates(period, {}, {}, None)
    again = police_api._period_candidates(period, {}, {}, first["periodCursor"])
    assert again["periodCursor"] == first["periodCursor"]
    assert again["periodRows"] == 0 and again["hasMore"] and not again["coverage"]["complete"]
    assert {error["code"] for error in again["errors"]} == {"lostfound_repeated_page"}
