from datetime import date

from app import police_api, search_period
from app.schemas import PeriodCursor


QUERY = "한 달 전에 잃어버린 고릴라 인형"
CURRENT = date(2026, 12, 4)
LOSS = "2026-11-04"


def row(key, name, found):
    return {
        "id": f"police:{key}", "source": "police", "name": name, "subject": name,
        "category": "기타물품 > 기타", "color": "", "foundDate": found, "notes": "",
        "imageUrl": f"https://www.lost112.go.kr/test/{key}.jpg",
    }


def test_recent_day_search_reads_later_records_before_exact_day_is_done(monkeypatch):
    exact = [row(f"exact-{i}", "일반 인형", LOSS) for i in range(1, 18)]
    related = row("related", "고릴라 인형", "2026-11-18")
    too_early = row("older", "고릴라 인형", "2026-11-03")
    resolve = search_period.resolve_period
    monkeypatch.setattr(search_period, "resolve_period", lambda filters, hints, **kwargs:
                        resolve(filters, hints, today=CURRENT, **kwargs))
    monkeypatch.setattr(police_api, "PERIOD_PAGE_ROWS", 1)
    monkeypatch.setattr(police_api, "search", lambda *_: {"items": [too_early], "totalCount": 1})
    calls = []

    def public_page(source, params, page):
        start, end = (params[key] for key in ("START_YMD", "END_YMD"))
        calls.append((source, start, end, page))
        if source != "police":
            return {"items": [], "totalCount": 0}
        rows = exact if end == "20261104" else [related, *exact]
        return {"items": rows[page - 1:page], "totalCount": len(rows)}

    monkeypatch.setattr(police_api, "_cached_period_page", public_page)

    def scan(cursor=None):
        return police_api.search_in_period(
            "인형", 1, 40, {"apiKeywords": ["인형"]}, cursor,
            original_query=QUERY, photo_category="", filters={},
        )

    first = scan()
    assert related["id"] in {item["id"] for item in first["photoItems"]}
    assert related["id"] in {item["id"] for item in first["contextItems"]}
    assert too_early["id"] not in {item["id"] for item in first["items"]}
    assert not first["coverage"]["complete"] and first["hasMore"]
    assert first["coverage"]["priorityTo"] == LOSS
    assert first["coverage"]["to"] == str(CURRENT)
    assert first["coverage"]["phase"] == "loss-to-present"
    cursor = PeriodCursor.model_validate(first["periodCursor"]).model_dump()
    scan(cursor)
    assert ("police", "20261104", "20261104", 2) in calls
    assert ("police", "20261104", "20261204", 2) in calls
    assert len(set(calls)) == len(calls)


def test_photo_queue_starts_with_supported_object_and_detail_but_keeps_photo_only_rows():
    matched = row("related", "고릴라 인형", "2026-11-18")
    matched["searchEvidence"] = [
        {"id": "target:toy", "role": "target", "state": "supported", "basis": "title"},
        {"id": "detail:animal", "role": "distinguishing", "state": "supported", "basis": "description"},
    ]
    generic = [row(f"generic-{n}", "일반 인형", LOSS) for n in range(3)]
    photo_only = row("unknown-photo", "습득물", "2026-11-19")
    rows = [*generic, photo_only, matched]
    ordered = police_api.order_period_photos(rows, [item["id"] for item in generic], {}, "인형")
    assert ordered[0] == matched
    assert ordered[3] == photo_only
    assert {item["id"] for item in ordered} == {item["id"] for item in rows}
