from datetime import date

import pytest

from app import ai_api, gallery_rank, local_vision, police_api, search_intent, search_period


@pytest.mark.parametrize(("query", "name", "notes", "category", "expected"), [
    ("황금 반지", "금색 여성반지갑", "", "지갑 > 여성용 지갑", False),
    ("반지", "습득물", "남성 반지갑입니다.", "기타물품 > 기타", False),
    ("반지", "검정 반지갑", "안쪽에 커플반지도 있습니다.", "지갑 > 기타 지갑", True),
    ("반지", "금반지를 습득", "", "기타물품 > 기타", True),
    ("반지", "습득품", "", "귀금속 > 반지", True),
    ("반지", "earring", "", "", False),
    ("카드", "갈색 카드지갑", "", "지갑 > 기타 지갑", False),
    ("카드", "교통카드를 습득", "", "카드 > 일반카드", True),
    ("지갑", "남성 반지갑", "", "", True),
    ("반지갑", "검정 반지갑", "", "", True),
])
def test_public_registry_compounds(query, name, notes, category, expected):
    row = {"name": name, "notes": notes, "category": category}
    row["searchEvidence"] = search_intent.text_evidence(query, row)
    assert police_api.has_period_text_evidence(row, police_api._public_text_query_terms(query)) is expected


def test_gold_modifier_in_search_and_visual_prompts():
    query = "황금 반지"
    assert [(c.role, c.visual) for c in search_intent.clues_for(query)] == [("color", "gold"), ("target", "ring")]
    assert search_intent.approved_public_terms(query) == ["반지"]
    assert search_intent.clues_for("황금")[0].role == "private_text"
    assert "a photo of ring with gold" in local_vision.text_prompts((query,), "")
    assert "ring" not in local_vision.target_labels("검정 반지갑")
    assert local_vision.direct_object_labels("검정 반지갑") == ("wallet",)
    score = lambda title: search_intent.public_context_score(search_intent.text_evidence(query, {"name": title}))
    assert score("골드 반지") > score("은색 반지")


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


@pytest.mark.parametrize(("attached", "spaced"), [
    ("돈모양 지갑", "돈 모양 지갑"),
    ("사과모양 필통", "사과 모양 필통"),
    ("고양이그림 가방", "고양이 그림 가방"),
    ("별토콩무늬 필통", "별토콩 무늬 필통"),
])
def test_joined_visual_modifiers_keep_their_own_clue(attached, spaced):
    assert search_intent.clues_for(attached) == search_intent.clues_for(spaced)
    assert any(c.role == "distinguishing" for c in search_intent.clues_for(attached))


def test_shape_search_samples_registry_subgroups_without_displacing_broad_pages(monkeypatch):
    calls = []

    def read(source, params, page):
        subgroup = params.get("PRDT_CL_CD_02")
        calls.append((source, subgroup, page))
        include = subgroup == "PRH300"
        rows = [{"id": source + ":photo", "imageUrl": "public.jpg"}] if include else [
            {"id": f"{source}:{subgroup}:{page}"}]
        for row in rows:
            row["foundDate"] = "2026-11-30"
        return {"items": rows, "totalCount": 2, "pageRows": 1}

    monkeypatch.setattr(police_api, "_cached_period_page", read)
    period = {"from": "2026-11-30", "to": "2026-11-30", "basis": "explicit"}
    category = {"PRDT_CL_CD_01": "PRH000"}
    from app.schemas import PeriodCursor

    first = police_api._period_candidates(period, {}, category, None, split_category=True)
    cursor = PeriodCursor.model_validate(first["periodCursor"])
    assert first["photoPriority"] == [source + ":photo" for source in police_api.SOURCES]
    assert {code for _, code, _ in calls} == {None, "PRH300"}
    assert len(calls) == 6
    calls.clear()
    police_api._period_candidates(period, {}, category, cursor.model_dump(), split_category=True)
    assert {code for _, code, _ in calls if code} == {"PRH200"}
    assert sum(page == 2 and code is None for _, code, page in calls) == 4


def test_lookup_color_alone_cannot_add_a_conflicting_object_to_text_results(monkeypatch):
    orange_bag = {"id": "bag", "name": "오렌지색 핸드백", "category": "가방 > 여성용가방",
                  "color": "오렌지(주황)", "imageUrl": "bag.jpg", "foundDate": "2026-11-30"}
    named_by_class = {"id": "beads", "name": "오렌지색 소품", "category": "구슬",
                      "color": "오렌지(주황)", "imageUrl": "beads.jpg", "foundDate": "2026-11-30"}
    rows = [orange_bag, named_by_class]
    monkeypatch.setattr(police_api, "search_all", lambda *a, **kw: {"items": [dict(row) for row in rows]})
    monkeypatch.setattr(police_api, "_period_candidates", lambda *a, **kw: {
        "bySource": {"police": [dict(row) for row in rows]}, "sources": ["police"], "errors": [],
        "photoPriority": [], "coverage": {"complete": True}, "periodCursor": {"scope": "a" * 64, "pages": {}},
        "hasMore": False,
    })
    result = police_api.search_in_period("오렌지 구슬", 1, 4, {}, None, original_query="오렌지 구슬",
                                         photo_category="", filters={"from": "2026-11-30", "to": "2026-11-30"})

    assert {item["id"] for item in result["items"]} == {"beads"}
    assert not result["contextItems"]
    assert {item["id"] for item in result["photoItems"]} == {"bag", "beads"}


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
