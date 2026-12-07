from app import police_api, search_intent


def test_registered_brand_is_both_searchable_and_a_local_photo_clue():
    # Use several public labels. Compare evidence, never prescribe a record or rank.
    for ko in ("롱샴", "펜디", "버버리"):
        query = ko + " 가방"
        brand = search_intent.catalog_brand(query)
        assert brand and brand[0] == ko
        clues = search_intent.visual_clues(query)
        assert any(c.dimension == "brand" and brand[1] in c.visual for c in clues)
        item = {"name": "손가방", "category": "가방"}
        specific = search_intent.text_evidence(query, {**item, "notes": brand[1]})
        generic = search_intent.text_evidence(query, item)
        assert search_intent.public_context_score(specific) > search_intent.public_context_score(generic)
        names = search_intent.public_catalog_terms(query)
        lookups = police_api._public_lookup_keywords(["가방"], names)
        assert brand[1] in lookups and "가방" in lookups and len(lookups) <= 3


def test_protected_names_are_not_sent_to_name_search_or_photo_models():
    for query in ("홍길동 가방", "김민수 지갑", "버버리님 가방", "소유자 버버리 가방", "버버리 명의 카드"):
        assert not search_intent.public_catalog_terms(query)
        assert not any(c.dimension == "brand" for c in search_intent.visual_clues(query))
    assert "홍길동" not in police_api._public_lookup_keywords(["홍길동", "가방"])


def test_bare_name_like_brand_uses_only_public_translated_label():
    for ko in ("구찌", "지방시"):
        name = search_intent.catalog_brand(ko + " 가방")
        assert name and search_intent.public_catalog_terms(ko + " 가방") == (name[1],)
        assert ko in search_intent.public_catalog_terms("브랜드: " + ko + " 가방")


def test_unresolved_modifier_can_match_registered_notes_without_leaving_device():
    q = "루미엘 파우치"
    item = {"name": "파우치"}
    match = search_intent.text_evidence(q, {**item, "notes": "루미엘 자수"})
    partial = search_intent.text_evidence(q, item)
    assert search_intent.public_context_score(match) > search_intent.public_context_score(partial)
    assert "루미엘" not in search_intent.approved_public_terms(q)


def test_korean_brand_lookup_needs_independent_public_merchandise_title():
    def published(title, category):
        return police_api._published_merchandise_label("버버리", {"police": [{"name": title, "category": category}]})
    assert published("버버리 반지갑", "지갑 > 기타 지갑")
    assert not published("소유자 버버리", "지갑 > 기타 지갑")
    assert not published("버버리 이름표", "지갑 > 기타 지갑")
    assert not published("버버리 카드", "카드 > 신용카드")
