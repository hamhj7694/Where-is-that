"""Photo priority must extend a committed broad lookup without restarting it."""
from datetime import date

from app import police_api


def test_photo_priority_can_arrive_after_broad_completion(monkeypatch):
    calls = []

    def page(source, params, number):
        group = params.get("PRDT_CL_CD_01", "")
        calls.append((source, group, number))
        if source == "portal":
            return {"items": [], "pageRows": 1, "totalCount": 0}
        id_ = f"police:{group or 'broad'}:{number}"
        category = "가방 > 기타가방" if group else "지갑 > 기타 지갑"
        row = {"id": id_, "name": "가방" if group else "지갑", "category": category,
               "foundDate": date.today().isoformat(), "imageUrl": "https://www.lost112.go.kr/fixture.jpg"}
        return {"items": [row], "pageRows": 1, "totalCount": 2 if group else 1}

    monkeypatch.setattr(police_api, "_cached_period_page", page)

    def search(cursor=None, category=""):
        return police_api.search_in_period("", 1, 40, {}, cursor,
                                           original_query="", photo_category="", reference_category=category,
                                           filters={})

    initial = search()
    assert [x["id"] for x in initial["photoItems"]] == ["police:broad:1"]
    assert not initial["hasMore"]
    assert set(calls) == {("portal", "", 1), ("police", "", 1)}
    calls.clear()
    priority = search(initial["periodCursor"], "가방")
    assert set(calls) == {("portal", "PRA000", 1), ("police", "PRA000", 1)}
    assert priority["periodCursor"]["scope"] == initial["periodCursor"]["scope"]
    assert priority["periodCursor"]["pages"]["broad:police:0"] == -1
    assert priority["periodCursor"]["referenceCategory"] == "가방"
    assert priority["hasMore"]
    assert [x["id"] for x in priority["contextItems"]] == ["police:PRA000:1"]
    calls.clear()
    more = search(priority["periodCursor"], "가방")
    assert calls == [("police", "PRA000", 2)]
    assert [x["id"] for x in more["photoItems"]] == ["police:PRA000:2"]
    assert not more["hasMore"]


def test_wrong_photo_category_keeps_next_broad_page(monkeypatch):
    seen = []

    def page(source, params, number):
        group = params.get("PRDT_CL_CD_01", "")
        seen.append((source, group, number))
        count = 2 if source == "police" and not group else 0
        return {"pageRows": 1, "totalCount": count, "items": [{
            "id": f"{source}:{number}", "name": "가방" if number == 2 else "기타",
            "category": "가방 > 기타가방" if number == 2 else "기타물품 > 기타",
            "foundDate": date.today().isoformat(), "imageUrl": "https://www.lost112.go.kr/fixture.jpg",
        }] if count else []}

    monkeypatch.setattr(police_api, "_cached_period_page", page)
    args = {"original_query": "", "photo_category": "", "filters": {}}
    broad = police_api.search_in_period("", 1, 40, {}, None, **args)
    result = police_api.search_in_period("", 2, 40, {}, broad["periodCursor"], reference_category="지갑", **args)
    assert ("police", "", 2) in seen
    assert seen.count(("police", "", 1)) == 1
    assert [x["name"] for x in result["photoItems"]] == ["가방"]
    assert not result["contextItems"]
