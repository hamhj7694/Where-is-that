import asyncio
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import police_api, public_knowledge_api as api, wikimedia_knowledge as wiki
from app.main import app
from app.public_knowledge import SubjectFact


@pytest.fixture(autouse=True)
def fresh_boundary(monkeypatch):
    monkeypatch.setenv("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA", "1")
    api._sessions.clear()
    api._lookups.clear()
    api._discovery_cache.clear()
    api._alias_budget.clear()
    wiki._query_budget.clear()
    monkeypatch.setattr(wiki, "_cooldown", 0.0)


def fixture_subject():
    fact = SubjectFact("Q123", "brand", "표준명칭", ("Blue River",), (), ("wordmark",), ("blue",),
                       "https://www.wikidata.org/wiki/Q123", datetime.now(timezone.utc), "reviewed")
    return wiki.WikimediaSubject(fact, (), None)


def lookup_and_apply(client, *, term="빨간 표준명칭 지갑"):
    first = client.post("/api/ai/public-knowledge/lookup", json={"entityId": "Q123", "consent": True})
    assert first.status_code == 200
    assert first.json()["status"] == "ready", first.json()
    token = first.json()["token"]
    data = {"token": token, "query": term, "filters": {"color": "빨강(빨강)"},
            "candidates": [{"id": "same", "name": "Blue River 지갑", "color": "빨강(빨강)"}]}
    second = client.post("/api/ai/public-knowledge/apply", json=data)
    return second.json(), data


def test_explicit_acceptance_and_only_id_reaches_provider(monkeypatch):
    calls = []
    async def get(id_):
        calls.append(id_)
        return fixture_subject()
    monkeypatch.setattr(wiki, "lookup_subject", get)
    with TestClient(app) as client:
        for body in ({"entityId": "Q123"}, {"entityId": "Q123", "consent": False},
                     {"entityId": "Q123", "consent": True, "photo": "private"},
                     {"entityId": "https://www.wikidata.org/wiki/Q123?secret=person", "consent": True}):
            assert client.post("/api/ai/public-knowledge/lookup", json=body).status_code == 422
        result, payload = lookup_and_apply(client)
        assert result["status"] == "done" and result["annotations"]["same"]["contextScore"] > 0
        assert result["annotations"]["same"]["contextTier"] == 3
        assert result["listing"] == "skipped"
        assert client.post("/api/ai/public-knowledge/apply", json=payload).json() == {"status": "expired"}
        client.post("/api/ai/public-knowledge/lookup", json={"entityId": "Q123", "consent": True})
    assert calls == ["Q123"]


def test_unrelated_and_failure_remain_optional(monkeypatch):
    async def get(id_):
        if id_ == "Q123":
            return fixture_subject()
        raise wiki.PublicProviderUnavailable
    monkeypatch.setattr(wiki, "lookup_subject", get)
    with TestClient(app) as client:
        result, _ = lookup_and_apply(client, term="전혀 다른 우산")
        assert result == {"status": "unrelated"}
        body = {"entityId": "Q321", "consent": True}
        assert client.post("/api/ai/public-knowledge/lookup", json=body).json() == {"status": "failed"}
        assert client.post("/api/ai/search/prepare-local", json={"query": "우산"}).json()["intent"]["version"] == 2
        monkeypatch.delenv("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA")
        assert client.post("/api/ai/public-knowledge/lookup", json=body).json() == {"status": "disabled"}


def test_alias_lane_is_bounded_and_honors_period_and_dedup(monkeypatch):
    calls = []
    async def get(_id):
        return fixture_subject()
    def search(source, name, page, width):
        calls.append((source, name, page, width))
        if source == "portal":
            raise police_api.PoliceError("test", "test")
        good = dict(id="new", name="Blue River 지갑", foundDate="2026-11-28", color="빨강(빨강)")
        return {"items": [good, {**good, "id": "same"}, {**good, "id": "excluded", "color": "파랑(파랑)"}]}
    monkeypatch.setenv("GEUGEO_PUBLIC_KNOWLEDGE_ALIAS_LIST", "true")
    monkeypatch.setattr(api.config, "POLICE_SERVICE_KEY", "controlled-provider")
    monkeypatch.setattr(wiki, "lookup_subject", get)
    monkeypatch.setattr(police_api, "search", search)
    with TestClient(app) as client:
        first = client.post("/api/ai/public-knowledge/lookup", json={"entityId": "Q123", "consent": True}).json()
        payload = {"token": first["token"], "query": "빨간 표준명칭 지갑",
                   "filters": {"from": "2026-11-01", "to": "2026-12-02", "color": "빨강(빨강)"},
                   "candidates": [{"id": "same", "name": "표준명칭 지갑"}]}
        reply = client.post("/api/ai/public-knowledge/apply", json=payload).json()
        assert reply["listing"] == "partial"
        assert [row["id"] for row in reply["items"]] == ["new"]
        assert client.post("/api/ai/public-knowledge/apply", json=payload).json() == {"status": "expired"}
    assert sorted(calls) == [("police", "Blue River", 1, 40), ("portal", "Blue River", 1, 40)]


def item(type_="Q95074"):
    def claim(value):
        return {"rank": "normal", "mainsnak": {"datavalue": {"value": value}}}
    return {"entities": {"Q123": {"id": "Q123", "labels": {"ko": {"value": "공개항목"}, "en": {"value": "Public Entity"}},
                                 "claims": {"P31": [claim({"id": type_})], "P18": [claim("Picture.png")]}}}}


@pytest.mark.parametrize("lic, restriction, url, expected", [
    ("cc-zero", "", "https://upload.wikimedia.org/wikipedia/commons/a/ab/Picture.png", True),
    ("cc-by-sa-4.0", "", "https://upload.wikimedia.org/wikipedia/commons/a/ab/Picture.png", False),
    ("pd-self", "trademark", "https://upload.wikimedia.org/wikipedia/commons/a/ab/Picture.png", False),
    ("cc-zero", "", "https://upload.wikimedia.org@127.0.0.1/wikipedia/commons/a.png", False),
    ("cc-zero", "", "https://upload.wikimedia.org/wikipedia/commons/a.png?x=1", False),
])
def test_reference_requires_license_and_fixed_image_host(monkeypatch, lic, restriction, url, expected):
    seen = []
    async def structured(_client, endpoint, **params):
        if endpoint == wiki.WIKIDATA:
            assert params["ids"] == "Q123"
            return item()
        assert endpoint == wiki.COMMONS and params["titles"] == "File:Picture.png"
        mime = "image/png"
        return {"query": {"pages": [{"imageinfo": [{"mime": mime, "url": url, "size": 20, "extmetadata": {
            key: {"value": value} for key, value in {"License": lic, "Restrictions": restriction, "Copyrighted": "False"}.items()
        }}]}]}}
    async def fetch(_client, endpoint, params, maximum, types):
        seen.append(endpoint)
        return b"test image"
    monkeypatch.setattr(wiki, "_structured", structured)
    monkeypatch.setattr(wiki, "_fetch", fetch)
    result = asyncio.run(wiki.lookup_subject("Q123"))
    assert result.fact.kind == "character" and result.fact.aliases == ("Public Entity",)
    assert bool(result.reference) is expected and len(seen) == int(expected)


def test_people_and_non_identifiers_never_return_usable_facts(monkeypatch):
    seen = []
    async def structured(_client, endpoint, **params):
        seen.append(endpoint)
        return item("Q5")
    monkeypatch.setattr(wiki, "_structured", structured)
    assert asyncio.run(wiki.lookup_subject("Q123")) is None
    assert asyncio.run(wiki.lookup_subject("private query")) is None
    assert seen == [wiki.WIKIDATA]


def test_http_429_sets_independent_backoff():
    async def one():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:
            httpx.Response(429, headers={"Retry-After": "90"}))) as client:
            with pytest.raises(httpx.HTTPStatusError):
                await wiki._fetch(client, wiki.WIKIDATA, {}, 100, {"application/json"})
            with pytest.raises(wiki.PublicProviderUnavailable):
                await wiki._fetch(client, wiki.WIKIDATA, {}, 100, {"application/json"})
    asyncio.run(one())
    assert len(wiki._query_budget) == 1


def test_structured_synonyms_preserve_preexisting_registered_alias():
    fact = SubjectFact("Q120300", "design", "짱구는 못말려", ("크레용 신짱",), (), (), (),
                       "https://www.wikidata.org/wiki/Q120300", datetime.now(timezone.utc), "reviewed")
    bound = api.bound_fact("짱구 가방", fact)
    assert bound and "신짱" in bound.aliases
    support = api.search_intent.text_evidence("짱구 가방", {"name": "신짱 프린트 가방"}, bound)
    assert any(clue["role"] == "distinguishing" and clue["state"] == "supported" for clue in support)


def test_real_cdn_tracking_is_removed():
    original = "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/file.jpg/330px-file.jpg"
    tracked = original + "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail"
    assert wiki.image_url(tracked) == original
    assert wiki.image_url(original + "?search=private") is None


def test_automatic_lookup_uses_only_needed_public_names_and_reuses_verified_data(monkeypatch):
    from app import wikimedia_discovery as discovery

    calls = []
    name = "Patagonia"
    fact = SubjectFact("Q123", "brand", name, (), (), ("wordmark",), (),
                       "https://www.wikidata.org/wiki/Q123", datetime.now(timezone.utc), "reviewed")

    async def discover(label, *, aliases, kind):
        calls.append((label, kind))
        return discovery.Discovery(discovery.Hypothesis(fact.subject_id, name, "brand", fact.source_url))

    async def lookup(id_):
        assert id_ == fact.subject_id
        return wiki.WikimediaSubject(fact, (), None)

    monkeypatch.setattr(discovery, "discover", discover)
    monkeypatch.setattr(wiki, "lookup_subject", lookup)
    paths = "/api/ai/public-knowledge/discover-auto", "/api/ai/search/prepare-local"
    with TestClient(app) as client:
        for query in ("검정 지갑", "고릴라 인형", "하치와레 치이카와 지갑",
                      "소유자 이름이 짱구인 지갑", "지갑 연락처 010-1234-5678", "웰킨 지갑"):
            assert client.post(paths[1], json={"query": query}).json()["intent"]["publicLookupRecommended"] is False
            assert client.post(paths[0], json={"query": query}).json() == {"status": "skipped"}
        assert not calls
        assert client.post(paths[0], json={"query": "검정 지갑", "publicName": name}).status_code == 422
        assert client.post(paths[1], json={"query": "짱구 지갑"}).json()["intent"]["publicLookupRecommended"] is True

        query = f"어제 교실에서 잃어버린 브랜드: {name} 파란 가방"
        assert client.post(paths[1], json={"query": query}).json()["intent"]["publicLookupRecommended"] is True
        reply = client.post(paths[0], json={"query": query}).json()
        assert reply["status"] == "ready" and reply["canonical"] == name, reply
        assert calls == [(name, "brand")]
        assert client.post(paths[0], json={"query": "오늘 파란 Patagonia 가방"}).json()["status"] == "ready"
        assert calls == [(name, "brand")]

        monkeypatch.delenv("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA")
        assert client.post(paths[1], json={"query": query}).json()["intent"]["publicLookupRecommended"] is False
        assert client.post(paths[0], json={"query": query}).json() == {"status": "disabled"}
