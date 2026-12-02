from datetime import date
from xml.etree import ElementTree as ET

from app import police_api, schemas


def period():
    today = date.today().isoformat()
    return {"basis": "explicit", "from": today, "to": today}


def rows(source, first, count):
    return [{"id": f"{source}:{index}:1", "source": source, "name": "같은 제목",
             "foundDate": period()["from"], "imageUrl": None} for index in range(first, first + count)]


def test_portal_response_width_is_preserved_by_normalization(monkeypatch):
    seen = []
    def payload(path, args):
        seen.append(args)
        return ET.fromstring("<response><body><numOfRows>20</numOfRows><pageNo>2</pageNo>"
                             "<totalCount>23</totalCount></body></response>")
    monkeypatch.setattr(police_api, "_request", payload)
    result = police_api.search_filtered("portal", {"FD_COL_CD": "CL1002"}, 2, 100)
    assert seen == [{"CLR_CD": "CL1002", "pageNo": 2, "numOfRows": 100}]
    assert (result["pageRows"], result["pageNumber"], result["totalCount"]) == (20, 2, 23)


def test_period_cursor_follows_verified_width_and_keeps_separate_record_ids(monkeypatch):
    calls = []
    def payload(source, _params, number):
        calls.append((source, number))
        if source == "portal":
            return {"items": rows(source, 0, 1), "pageRows": 20, "pageNumber": number, "totalCount": 1}
        return {"items": rows(source, 20 * (number - 1), 20 if number == 1 else 3),
                "pageRows": 20, "pageNumber": number, "totalCount": 23}
    monkeypatch.setattr(police_api, "_cached_period_page", payload)
    first = police_api._period_candidates(period(), None, {}, None)
    assert len(first["bySource"]["police"]) == 20
    assert first["hasMore"] and not first["errors"]
    cursor = schemas.PeriodCursor.model_validate(first["periodCursor"]).model_dump()
    follow = police_api._period_candidates(period(), None, {}, cursor)
    assert follow["coverage"]["complete"] and not follow["hasMore"]
    assert [entry["id"] for entry in follow["bySource"]["police"]] == [f"police:{n}:1" for n in (20, 21, 22)]
    assert sorted(calls) == [("police", 1), ("police", 2), ("portal", 1)]


def test_inconsistent_response_paging_cannot_claim_date_coverage(monkeypatch):
    def payload(source, _params, number):
        if source == "portal":
            return {"items": [], "pageRows": 20, "pageNumber": number, "totalCount": 0}
        if number == 1:
            return {"items": rows(source, 0, 20), "pageRows": 20, "pageNumber": 1, "totalCount": 40}
        return {"items": rows(source, 0, 20), "pageRows": 20, "pageNumber": 1, "totalCount": 40}
    monkeypatch.setattr(police_api, "_cached_period_page", payload)
    first = police_api._period_candidates(period(), None, {}, None)
    later = police_api._period_candidates(period(), None, {}, first["periodCursor"])
    assert later["errors"][0]["code"] == "lostfound_page_shape_changed"
    assert later["periodCursor"]["pages"]["broad:police:0"] == 2
    assert later["coverage"]["sources"]["portal"]["complete"]
    assert not later["coverage"]["complete"] and later["bySource"]["police"] == []


def test_direct_filter_does_not_request_exhausted_source_pages(monkeypatch):
    calls = []
    def payload(source, _params, number, page_size):
        calls.append((source, number))
        total = 91 if source == "police" else 1
        start = (number - 1) * page_size
        return {"items": rows(source, start, max(0, min(total - start, page_size))),
                "pageRows": page_size, "pageNumber": number, "totalCount": total}
    monkeypatch.setattr(police_api, "search_filtered", payload)
    result, errors, _, scanned, limited = police_api._browse_filtered([{"START_YMD":"20261201"}], 40, 4, 100)
    assert not errors and not limited and scanned == 4
    assert len(result["police"]) == 91 and len(result["portal"]) == 1
    assert sorted(calls) == [("police", 1), ("police", 2), ("police", 3), ("portal", 1)]
