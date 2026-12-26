from datetime import date

import pytest

from app import ai_api, local_vision, police_api, search_intent


def test_fully_redacted_notes_supply_no_name_or_item_evidence():
    assert not police_api.has_period_text_evidence({"notes": "***"}, ["우산", "홍길동"])
    assert police_api.has_period_text_evidence({"notes": "홍*동"}, ["홍길동"])


@pytest.mark.parametrize("query,targets", [
    ("가방에 넣을 수 있게 작게 접히는 남색 우산", ["우산"]),
    ("작게 접어서 가방에 넣는 남색 우산", ["우산"]),
    ("우산을 넣을 수 있는 남색 가방", ["가방"]),
    ("노트북을 담을 수 있는 배낭", ["배낭"]),
    ("검은 가방 속에 있던 빨간 지갑", ["지갑"]),
    ("가방에 들어 있던 카드지갑", ["카드지갑"]),
    ("검은 가방 안에 있던 반지갑", ["반지갑"]),
    ("동전지갑에 넣어 둔 교통카드", ["교통카드"]),
    ("카드지갑 말고 장지갑", ["장지갑"]),
    ("지갑 안에 들어 있던 교통카드", ["교통카드"]),
    ("남색 우산을 가방에 넣었다가 잃어버렸어", ["우산"]),
    ("가방과 우산", ["가방", "우산"]),
    ("우산 그림이 그려진 가방", ["가방"]),
    ("가방에 넣었어요", ["가방"]),
])
def test_public_target_roles_agree_across_channels(query, targets):
    plan = ai_api.prepare_public_text(ai_api.PublicTextInput(query=query))
    assert plan.originalQuery == query
    assert plan.intent["primaryItems"] == targets
    assert search_intent.approved_public_terms(query) == targets
    assert plan.channels["image"].query == search_intent.focused_item_query(query)


def test_storage_relation_keeps_target_terms_and_visual_attributes(monkeypatch):
    query = "가방에 넣을 수 있게 작게 접히는 남색 우산"
    day = date.today().isoformat()
    rows = [{"id": name, "name": name, "source": "police", "foundDate": day}
            for name in ["남색 접이식 우산", "남색 가방"]]
    monkeypatch.setattr(police_api, "_period_candidates", lambda *a, **kw: {
        "bySource": {"police": rows}, "sources": ["police"], "errors": [], "photoPriority": [],
        "coverage": {"complete": True}, "periodCursor": {"scope": "a"*64, "pages": {}}, "hasMore": False,
    })
    lookups = []
    def lookup(source, keyword, page, count):
        lookups.append(keyword)
        return {"items": [], "totalCount": 0}
    monkeypatch.setattr(police_api, "search", lookup)
    result = police_api.search_in_period("가방", 1, 10, {"apiKeywords": ["가방"]}, None,
                                         original_query=query, photo_category="", filters={})
    assert set(lookups) == {"우산"}
    assert [row["name"] for row in result["contextItems"]] == ["남색 접이식 우산"]
    plan = ai_api.prepare_public_text(ai_api.PublicTextInput(query=query))
    assert {"color", "attribute", "target"} <= {c["role"] for c in plan.intent["clues"]}


@pytest.mark.parametrize("query,title", [
    ("독서받침대", "독서 받침대"),
    ("수채화팔레트", "수채화 팔레트"),
    ("뜨개바늘집", "뜨개 바늘집"),
])
def test_spacing_in_one_public_field_delivers_context_without_a_name_lookup(monkeypatch, query, title):
    today = date.today().isoformat()
    rows = [
        {"id": "relevant", "source": "police", "name": "보관 물품", "notes": title, "foundDate": today},
        {"id": "unrelated", "source": "police", "name": title.split()[0], "notes": title.split()[1], "foundDate": today},
    ]
    monkeypatch.setattr(police_api, "_period_candidates", lambda *args, **kwargs: {
        "bySource": {"police": rows}, "sources": ["police"], "errors": [], "photoPriority": [],
        "coverage": {"complete": True}, "periodCursor": {"scope": "a" * 64, "pages": {}}, "hasMore": False,
    })
    def unexpected_lookup(*args):
        pytest.fail("A local spelling match must not trigger an additional public name request")
    monkeypatch.setattr(police_api, "search", unexpected_lookup)
    response = police_api.search_in_period(query, 1, 20, {}, None, original_query=query, photo_category="", filters={})
    assert [item["id"] for item in response["contextItems"]] == ["relevant"]


@pytest.mark.parametrize("query,term,label", [
    ("오징어를 잃어버렸어요", "오징어", "squid"),
    ("문어", "문어", "octopus"),
    ("고양이", "고양이", "cat"),
    ("카메라를", "카메라", "camera"),
    ("당근을 잃어버렸어요", "당근", "carrot"),
    ("나사를 잃어버렸어요", "나사", "screw"),
    ("볼트", "볼트", "bolt"),
])
def test_public_lookup_shares_object_vocabulary(query, term, label):
    terms = police_api._public_text_query_terms("비공개메모 " + query)
    assert police_api._public_lookup_keywords(terms) == [term]
    assert f"a photo of {label}" in local_vision.text_prompts((term,), term)


def test_f2_name_page_survives_finished_date_scan(monkeypatch):
    today = date.today().isoformat()
    monkeypatch.setattr(police_api, "_period_candidates", lambda *args: {
        "bySource": {}, "sources": list(police_api.SOURCES), "errors": [], "photoPriority": [],
        "coverage": {"complete": True}, "periodCursor": {"scope": "a" * 64, "pages": {}}, "hasMore": False,
    })
    requests = []
    def read(source, keyword, page, rows):
        requests.append((source, keyword, page))
        row = {"id": source + str(page), "name": "오징어 인형", "category": "인형", "subject": "",
               "source": source, "foundDate": "2010-01-01" if page == 1 else today, "imageUrl": "photo.jpg"}
        return {"items": [row], "totalCount": 2}
    monkeypatch.setattr(police_api, "search", read)
    def run(page, cursor):
        return police_api.search_in_period("오징어", page, 1, {}, cursor,
                                          original_query="오징어", photo_category="", filters={"from": today, "to": today})
    first = run(1, None)
    assert first["items"] == [] and first["hasMore"]
    second = run(2, first["periodCursor"])
    assert not second["hasMore"]
    assert {x["id"] for x in second["items"]} == {"police2", "portal2"}
    assert set(requests) == {(s, "오징어", p) for s in police_api.SOURCES for p in (1, 2)}
    run(3, second["periodCursor"])
    assert len(requests) == 4
    requests.clear()
    legacy = {"scope": first["periodCursor"]["scope"], "pages": {}}
    run(2, legacy)
    assert set(requests) == {(source, "오징어", 1) for source in police_api.SOURCES}


def test_default_period_expands_only_name_matches(monkeypatch):
    monkeypatch.setattr(police_api, "_period_candidates", lambda *args: {
        "bySource": {}, "sources": list(police_api.SOURCES), "errors": [], "photoPriority": [],
        "coverage": {"complete": True}, "periodCursor": {"scope": "c" * 64, "pages": {}}, "hasMore": False,
    })

    def read(source, keyword, page, rows):
        assert keyword == "킹콩"
        items = [
            {"id": source + "-yes", "source": source, "name": "킹콩 열쇠고리", "subject": "", "category": "",
             "foundDate": "2020-10-01", "imageUrl": "https://www.lost112.go.kr/img/yes.jpg"},
            {"id": source + "-no", "source": source, "name": "일반 열쇠고리", "subject": "", "category": "",
             "foundDate": "2020-10-01", "imageUrl": "https://www.lost112.go.kr/img/no.jpg"},
        ]
        return {"items": items, "totalCount": len(items)}

    monkeypatch.setattr(police_api, "search", read)
    result = police_api.search_in_period("킹콩", 1, 40, {}, None, original_query="킹콩", photo_category="", filters={})
    expected = {source + "-yes" for source in police_api.SOURCES}
    assert {item["id"] for item in result["items"]} == expected
    assert all(item["imageUrl"] for item in result["items"])
    assert not result["photoItems"]
    assert result["coverage"]["unrestrictedNameLookup"]
    assert police_api._public_lookup_keywords(["홍길동", "비공개메모", "킹콩"]) == ["킹콩"]


def test_failed_name_lane_is_partial_and_retries_with_same_cursor(monkeypatch):
    monkeypatch.setattr(police_api, "_period_candidates", lambda *args: {
        "bySource": {}, "sources": list(police_api.SOURCES), "errors": [], "photoPriority": [],
        "coverage": {"complete": True}, "periodCursor": {"scope": "b" * 64, "pages": {}}, "hasMore": False,
    })
    def fail(*args):
        raise police_api.PoliceError("lostfound_timeout", "시간 초과")
    monkeypatch.setattr(police_api, "search", fail)
    result = police_api.search_in_period("오징어", 1, 40, {}, None, original_query="오징어", photo_category="", filters={})
    assert {r["source"] for r in result["errors"]} == set(police_api.SOURCES)
    assert result["hasMore"]
    assert result["periodCursor"]["namePage"] == 1


def test_date_cursor_reads_20003_rows_and_preserves_last_photo(monkeypatch):
    sizes = {"police": 10001, "portal": 10002}
    today = date.today().isoformat()
    received = []

    def page(source, params, number):
        received.append((source, number))
        start = (number - 1) * police_api.PERIOD_PAGE_ROWS
        rows = [{"id": f"{source}-{i}", "name": "물품", "source": source, "foundDate": today,
                 "imageUrl": f"https://www.lost112.go.kr/img/{source}-{i}.jpg"}
                for i in range(start, min(start + police_api.PERIOD_PAGE_ROWS, sizes[source]))]
        return {"items": rows, "totalCount": sizes[source]}

    monkeypatch.setattr(police_api, "_cached_period_page", page)
    monkeypatch.setattr(police_api, "search", lambda *args: {"items": [], "totalCount": 0})
    cursor = None
    photos = set()
    count = 0
    for n in range(1, 103):
        reply = police_api.search_in_period("당근", min(n, 100), 40, {}, cursor, original_query="당근", photo_category="", filters={})
        count += reply["periodRows"]
        photos.update(i["id"] for i in reply["photoItems"])
        cursor = reply["periodCursor"]
        if not reply["hasMore"]:
            break
    assert n == 101 and reply["coverage"]["complete"]
    assert len(received) == len(set(received)) == 202
    assert len(photos) == count == 20003
    assert {"police-10000", "portal-10001"} <= photos


def test_direct_compares_entire_photo_backlog_after_collection_finishes(monkeypatch):
    from app import ai_pipeline, main
    from app.ai_schemas import AiVisualMatchResponse
    from app.schemas import LostFoundBrowseRequest

    calls = []
    def compare(request):
        calls.extend(c.id for c in request.candidates)
        assert request.photoOnly and request.localOnly
        return AiVisualMatchResponse(source="multimodal", usedFeatures=[], results=[
            {"id": c.id, "basis": "photo", "imageSimilarity": 95 if c.id == "item-146" else 1}
            for c in request.candidates])
    monkeypatch.setattr(ai_pipeline, "match_visual_features", compare)
    payload = LostFoundBrowseRequest(keyword="당근", searchMode="ai", periodSearch=True)
    items = [{"id": f"item-{i}", "name": "물품", "source": "police", "foundDate": date.today().isoformat(),
              "imageUrl": f"https://www.lost112.go.kr/img/{i}.jpg"} for i in range(147)]
    prior = None
    totals = []
    while len(totals) < 4:
        result = {"coverage": {"complete": True}, "hasMore": False, "allItems": [row.copy() for row in items]}
        prior = main._apply_visual_hints(result, payload, previous=prior)
        totals.append(prior["visualComparedTotal"])
        assert prior["visualUnattempted"] == 147 - len(set(calls))
        if not prior["visualMore"]:
            break
    assert totals == [60, 120, 147]
    assert prior["visualAvailable"] == len(set(calls)) == len(calls) == 147
    assert prior["visualScores"]["item-146"] == 95


@pytest.mark.parametrize("query,target", [
    ("가방이 아니라 남색 우산", "우산"),
    ("검은 가방 말고 파란 우산", "우산"),
    ("우산 말고 빨간 지갑", "지갑"),
    ("지갑은 아니고 검정 가방", "가방"),
    ("우산을 넣어 둔 가방", "가방"),
    ("가방에 넣어 놓은 검은 지갑", "지갑"),
    ("노트북이 들어가는 배낭", "배낭"),
    ("어제 서울역에서 가방이 아닌 우산을 잃어버렸어요", "우산"),
])
def test_local_corrections_keep_only_the_actual_item(query, target):
    filters = {"region": "서울", "fromDate": "2026-12-01", "category": "기타"}
    plan = ai_api.prepare_public_text(ai_api.PublicTextInput(query=query, filters=filters))
    assert plan.originalQuery == query
    assert plan.intent["explicitFilters"] == filters
    assert plan.intent["primaryItems"] == [target]
    assert search_intent.approved_public_terms(query) == [target]
    assert plan.channels["image"].query == plan.channels["context"].query == plan.intent["itemQuery"]
    if "어제" in query:
        assert {"time", "context"} <= {clue["role"] for clue in plan.intent["clues"]}
    if "검은 가방" in query:
        assert "검은" not in plan.intent["itemQuery"]


@pytest.mark.parametrize("query", [
    "가방 말고 선물 받은 거", "가방 말고도 지갑", "지갑이 아닌 것 같아요. 우산도 잃어버렸어요",
    "가방과 우산", "검은색이 아니라 남색 우산", "가방에 넣어 놓은 것 같아요",
    "파랑인지 검정인지 모르는 지갑", "지갑이 아닌 것 같은 우산", "우산 말고 가방에 넣은 것",
])
def test_uncertain_or_incomplete_correction_is_not_a_filter(query):
    assert search_intent.focused_item_query(query) == query
