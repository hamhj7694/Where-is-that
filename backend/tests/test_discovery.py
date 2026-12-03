import asyncio
from datetime import datetime, timezone

import pytest

from fastapi.testclient import TestClient

from app import public_knowledge_api as api, wikimedia_discovery as discover, wikimedia_knowledge as wiki
from app.main import app
from app.public_knowledge import SubjectFact


def test_search_phrase_and_owner_names_are_disallowed():
    make = api.DiscoverInput
    assert api.discoverable_name(make(query="오늘 김철수 아틀라스 가방", publicName="김철수", consent=True)) is None
    assert api.discoverable_name(make(query="Jane Doe laptop", publicName="Jane Doe", consent=True)) is None
    assert api.discoverable_name(make(query="스미코구라시 가방", publicName="가방", consent=True)) is None
    assert api.discoverable_name(make(query="스미코구라시 가방", publicName="다른이름", consent=True)) is None
    assert api.discoverable_name(make(query="파란 하치와레 카드 부산 010-0000-0000", consent=True))[0] == "하치와레"
    assert api.discoverable_name(make(query="소유자 이름이 하치와레인 카드", consent=True)) is None


def mock_item(id_, label, kind):
    return {"id": id_, "labels": {"ko": {"value": label}},
            "claims": {"P31": [{"mainsnak": {"datavalue": {"value": {"id": kind}}}}]}}


def test_entity_types_and_ambiguity():
    data = {"Q1": mock_item("Q1", "단서", "Q5"),
            "Q2": mock_item("Q2", "단서", "Q196600"),
            "Q3": mock_item("Q3", "단서", "Q95074"),
            "Q4": mock_item("Q4", "단서", "Q95074")}
    assert [item.id for item in discover._choose(data, {"단서"}, "character")] == ["Q3", "Q4"]
    assert [item.id for item in discover._choose(data, {"단서"}, "design")] == ["Q2"]
    assert not discover._choose(data, {"새 단서"}, "")


def test_homonym_of_unsupported_type_prevents_automatic_promotion():
    data = {"Q1": mock_item("Q1", "커비", "Q1569167"),
            "Q2": mock_item("Q2", "커비", "Q15632617"),
            "Q3": mock_item("Q3", "커비", "Q999")}
    choices = discover._choose(data, {"커비"}, "character")
    assert {choice.kind for choice in choices} == {"character", "unclassified"}
    assert discover._confirmed(choices, "character") is None


@pytest.mark.parametrize(("label", "animal", "color"), [("Mika", "bear", "red"), ("Toto", "rabbit", "green")])
def test_wikipedia_section_lookup_uses_only_the_public_name(monkeypatch, label, animal, color):
    async def fetch(_client, url, **params):
        assert url == "https://en.wikipedia.org/w/api.php"
        if params.get("list") == "search":
            assert params["srsearch"] == f'"{label}"'
            return {"query": {"search": [{"ns": 0, "pageid": 100}, {"ns": 0, "pageid": 200}]}}
        if params["pageids"] == 100:
            article = (f"{label} (alternate spelling)\nIts design is based on a {animal}. "
                       f"It has a {color} marking on its head.\nOther Character (alternate spelling)\n"
                       "Its design is based on a cat. It has a blue marking on its head.")
            title = f"Story Featuring {label}"
        else:
            article, title = f"A story also mentions {label} (alternate spelling).", "An Unrelated Story"
        return {"query": {"pages": [{"title": title, "extract": article}]}}

    monkeypatch.setattr(wiki, "_structured", fetch)
    result = asyncio.run(discover.discover_character_article(label, (), "character"))
    assert result is not None
    assert result.fact.visible_details == (animal, f"{color}_head_marking")
    assert result.fact.source_url.endswith(f"Story_Featuring_{label}")


def test_discovery_requires_consent_and_only_releases_selected_name(monkeypatch):
    calls = []
    api._discovery_cache.clear()
    api._lookups.clear()
    monkeypatch.setenv("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA", "1")

    async def discovery(name, **kwargs):
        calls.append((name, kwargs))
        selection = discover.Hypothesis("Q111", "스미코구라시", "character", "https://www.wikidata.org/wiki/Q111")
        return discover.Discovery(selection, (selection,))

    async def subject(id_):
        fact = SubjectFact(id_, "character", "스미코구라시", ("Sumikko Gurashi",), (), (), (),
                           "https://www.wikidata.org/wiki/Q111", datetime.now(timezone.utc), "reviewed")
        return wiki.WikimediaSubject(fact, (), None)

    monkeypatch.setattr(discover, "discover", discovery)
    monkeypatch.setattr(wiki, "lookup_subject", subject)
    payload = {"query": "노란 스미코구라시 카드 마포역 2026년 12월", "publicName": "스미코구라시", "kind": "character"}
    with TestClient(app) as client:
        assert client.post("/api/ai/public-knowledge/discover", json=payload).status_code == 422
        assert client.post("/api/ai/public-knowledge/discover", json={**payload, "consent": False}).status_code == 422
        assert client.post("/api/ai/public-knowledge/discover", json={**payload, "consent": True, "file": "x"}).status_code == 422
        for _ in range(2):
            reply = client.post("/api/ai/public-knowledge/discover", json={**payload, "consent": True}).json()
            assert reply["status"] == "ready"
    assert calls == [("스미코구라시", {"aliases": (), "kind": "character"})]
