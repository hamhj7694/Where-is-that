"""Discover public subjects through labels and encyclopaedia page metadata."""

import asyncio
import hashlib
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import quote

import httpx

from .public_knowledge import SubjectFact, _COLORS, normalize_label, public_label
from . import wikimedia_knowledge as wiki


_UNRELATED_TYPES = {"Q5", "Q26211545", "Q532", "Q515", "Q6256"}


@dataclass(frozen=True)
class Hypothesis:
    id: str
    title: str
    kind: str
    source: str
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class Discovery:
    chosen: Hypothesis | None
    options: tuple[Hypothesis, ...] = ()
    related: tuple[Hypothesis, ...] = ()


async def _entities(client, ids: list[str]) -> dict:
    if not ids:
        return {}
    response = await wiki._structured(client, wiki.WIKIDATA, action="wbgetentities",
                                      ids="|".join(ids[:5]), props="labels|aliases|claims",
                                      languages="ko|en")
    return response.get("entities", {})


def _choose(entities: dict, labels: set[str], desired_kind: str) -> tuple[Hypothesis, ...]:
    found = []
    for id_, entity in entities.items():
        if not re.fullmatch(wiki.ITEM_ID, id_) or entity.get("id") != id_:
            continue
        names = wiki._aliases(entity)
        kind = wiki.subject_kind(entity)
        if (not names or not labels.intersection(map(normalize_label, names))
                or _UNRELATED_TYPES.intersection(wiki._ids(entity, "P31"))):
            continue
        found.append(Hypothesis(id_, names[0], kind or "unclassified", f"https://www.wikidata.org/wiki/{id_}", names[1:4]))
    exact_kind = tuple(row for row in found if not desired_kind or row.kind in {desired_kind, "unclassified"})
    return exact_kind or tuple(found)


def _confirmed(choices: tuple[Hypothesis, ...], kind: str) -> Hypothesis | None:
    return (choices[0] if len(choices) == 1 and choices[0].kind != "unclassified"
            and (not kind or choices[0].kind == kind) else None)


def _character_features(article: str, label: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    # A passing mention and the next character's description cannot supply a feature.
    heading = re.compile(r"(?im)^" + re.escape(label) + r"\s*\([^\n]{1,160}\)[^\S\n]*$")
    match = heading.search(article)
    if not match:
        return (), ()
    section = re.split(r"(?m)^(?:=+\s|[A-Z][A-Za-z0-9 '-]{0,45}\s+\([^\n]{1,160}\)[^\S\n]*$)",
                       article[match.end():], maxsplit=1)[0][:1600].lower()
    shape = re.search(r"\b(?:design|appearance)\b[^.\n]{0,90}\b(cat|bear|rabbit)\b", section)
    marking = re.search(r"\b([a-z]+) markings? on (?:its|his|her|their) (?:head|forehead)\b", section)
    colors = (marking[1],) if marking and marking[1] in _COLORS else ()
    details = ((shape[1],) if shape else ()) + tuple(f"{color}_head_marking" for color in colors)
    return details, colors


async def discover_character_article(name: str, aliases: tuple[str, ...], kind: str) -> wiki.WikimediaSubject | None:
    if kind != "character":
        return None
    label = next((alias for alias in (name, *aliases)
                  if public_label(alias) and re.fullmatch(r"[A-Za-z][A-Za-z0-9 -]*", alias)), "")
    if not label:
        return None
    base = "https://en.wikipedia.org"
    try:
        async with asyncio.timeout(4), wiki._slot, httpx.AsyncClient(
            headers={"User-Agent": wiki.USER_AGENT}, timeout=2, follow_redirects=False,
        ) as client:
            api = base + "/w/api.php"
            search = await wiki._structured(client, api, action="query", list="search",
                                             srsearch=f'"{label}"', srnamespace=0, srlimit=3)
            page_ids = [row["pageid"] for row in search.get("query", {}).get("search", [])
                        if row.get("ns") == 0 and type(row.get("pageid")) is int][:3]
            pages = await asyncio.gather(*(wiki._structured(client, api, action="query", prop="extracts",
                                                           explaintext=1, pageids=id_) for id_ in page_ids),
                                         return_exceptions=True)
        matches = []
        for result in pages:
            if not isinstance(result, dict):
                continue
            for page in result.get("query", {}).get("pages", []):
                details, colors = _character_features(page.get("extract", ""), label)
                if details and page.get("title"):
                    matches.append((page["title"], details, colors))
        if len(matches) != 1:
            return None
        title, details, colors = matches[0]
    except (TimeoutError, httpx.HTTPError, wiki.PublicProviderUnavailable, ValueError, TypeError, AttributeError):
        return None
    subject_id = "wiki-" + hashlib.sha256(normalize_label(name).encode()).hexdigest()[:20]
    url = base + "/wiki/" + quote(title.replace(" ", "_"), safe="")
    fact = SubjectFact(subject_id, "character", name, aliases, (), details, colors, url,
                       datetime.now(timezone.utc), "reviewed")
    return wiki.WikimediaSubject(fact, (), None)


async def discover(name: str, *, aliases: tuple[str, ...] = (), kind: str = "") -> Discovery:
    # Callers validate consent and name eligibility. This library accepts a single public label only.
    if not public_label(name):
        return Discovery(None)
    language = "ko" if re.search("[가-힣]", name) else "en"
    labels = {normalize_label(value) for value in (name, *aliases)}
    related = ()
    try:
        async with asyncio.timeout(5), wiki._slot, httpx.AsyncClient(
            headers={"User-Agent": wiki.USER_AGENT}, timeout=2, follow_redirects=False,
        ) as client:
            result = await wiki._structured(client, wiki.WIKIDATA, action="wbsearchentities",
                                            search=name, language=language, limit=5, type="item")
            ids = [row["id"] for row in result.get("search", ()) if re.fullmatch(wiki.ITEM_ID, row.get("id", ""))]
            entities = await _entities(client, ids)
            choices = _choose(entities, labels, kind)
            if choices:
                return Discovery(_confirmed(choices, kind), choices)

            # A page can mention an individual without that individual having a Wikidata item.
            # Metadata yields candidates. We never promote a page mention to an identity claim.
            base = f"https://{language}.wikipedia.org"
            response = await wiki._structured(client, base + "/w/api.php", action="query", generator="search",
                                              gsrsearch=f'"{name}"', gsrnamespace=0, gsrlimit=4,
                                              prop="pageprops", ppprop="wikibase_item")
            pages = response.get("query", {}).get("pages", ())
            valid = [(page.get("pageprops", {}).get("wikibase_item", ""), page.get("title", ""))
                     for page in pages if page.get("ns") == 0]
            missing = [id_ for id_, _ in valid if re.fullmatch(wiki.ITEM_ID, id_) and id_ not in entities]
            entities.update(await _entities(client, missing))
            choices = _choose({id_: entities[id_] for id_, _ in valid if id_ in entities}, labels, kind)
            related = tuple(Hypothesis(id_, title, wiki.subject_kind(entities.get(id_, {})) or "related",
                                       base + "/wiki/" + quote(title.replace(" ", "_"), safe=""))
                            for id_, title in valid if id_ in entities and wiki.subject_kind(entities[id_])
                            and title and len(title) <= 100)[:3]
            return Discovery(_confirmed(choices, kind), choices, related)
    except (TimeoutError, httpx.HTTPError, wiki.PublicProviderUnavailable, ValueError, TypeError, KeyError, AttributeError) as error:
        raise wiki.PublicProviderUnavailable from error
