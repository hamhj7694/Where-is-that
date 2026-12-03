"""Optional Wikidata enrichment for an existing public lost-item search."""

import asyncio
import os
import re
import secrets
import threading
import time
from collections import OrderedDict, deque
from dataclasses import asdict, dataclass, replace
from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from . import (config, local_vision, name_terms, police_api, public_photo_api, search_intent, search_period,
               wikimedia_discovery, wikimedia_knowledge)
from .public_knowledge import ReviewedSubject, SearchKnowledge, SubjectFact, match_label, normalize_label, public_label


router = APIRouter(prefix="/api/ai/public-knowledge", tags=["Public knowledge"])
_lookups = OrderedDict()
_sessions = OrderedDict()
_alias_budget: deque[float] = deque()
_alias_lock = threading.Lock()
_lookups_inflight: dict[str, asyncio.Task] = {}
_apply_slot = asyncio.Semaphore(2)
_SESSION_AGE = 600
_PASS_KEYS = {"category", "color", "region", "from", "to"}
_PHOTO_CAP = 8


class LookupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entityId: str = Field(pattern=wikimedia_knowledge.ITEM_ID)
    consent: Literal[True]


class PublicRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=120)
    name: str = Field(default="", max_length=200)
    subject: str = Field(default="", max_length=1000)
    notes: str = Field(default="", max_length=1800)
    category: str = Field(default="", max_length=100)
    color: str = Field(default="", max_length=50)
    foundPlace: str = Field(default="", max_length=200)
    imageUrl: str = Field(default="", max_length=500)
    compared: bool = False


class ApplyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{32}$")
    query: str = Field(min_length=1, max_length=300)
    filters: dict[str, str] = Field(default_factory=dict, max_length=5)
    candidates: list[PublicRow] = Field(default_factory=list, max_length=120)


@dataclass
class _Session:
    item: wikimedia_knowledge.WikimediaSubject
    until: float


def _enabled(flag: str) -> bool:
    return os.getenv(flag, "").strip().lower() in {"1", "yes", "true"}


def _bounded(storage: OrderedDict, key, value, limit: int):
    storage[key] = value
    storage.move_to_end(key)
    while len(storage) > limit:
        storage.popitem(last=False)


async def _get_item(id_: str):
    cached = _lookups.get(id_)
    if cached and time.monotonic() < cached[0]:
        return cached[1]

    async def get():
        try:
            item = await wikimedia_knowledge.lookup_subject(id_)
            _bounded(_lookups, id_, (time.monotonic() + (1800 if item else 120), item), 32)
            return item
        finally:
            _lookups_inflight.pop(id_, None)

    active = _lookups_inflight.get(id_)
    if not active:
        if len(_lookups_inflight) >= 2:
            raise wikimedia_knowledge.PublicProviderUnavailable
        active = asyncio.create_task(get())
        _lookups_inflight[id_] = active
    return await asyncio.shield(active)


@router.post("/lookup")
async def lookup_public_knowledge(payload: LookupInput, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not _enabled("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA"):
        return {"status": "disabled"}
    try:
        item = await _get_item(payload.entityId)
    except wikimedia_knowledge.PublicProviderUnavailable:
        return {"status": "failed"}
    return _ready(item) if item else {"status": "skipped"}


def _ready(item):
    token = secrets.token_urlsafe(24)
    _bounded(_sessions, token, _Session(item, time.monotonic() + _SESSION_AGE), 64)
    return {"status": "ready", "token": token, "canonical": item.fact.canonical,
            "aliases": item.fact.aliases, "alternateLabels": item.alternate_labels,
            "kind": item.fact.kind, "source": item.fact.source_url, "checkedAt": item.fact.checked_at.isoformat(),
            "trust": item.fact.trust, "representativeColors": item.fact.representative_colors,
            "visibleDetails": item.fact.visible_details, "visualHint": item.fact.visual_hint,
            "reference": None if not item.reference else {"source": item.reference.source, "license": item.reference.license,
                                                           "attribution": item.reference.attribution,
                                                           "licenseUrl": item.reference.license_url}}


class AutomaticDiscoverInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=300)


class DiscoverInput(AutomaticDiscoverInput):
    publicName: str = Field(default="", max_length=40)
    kind: Literal["", "character", "design", "brand", "product"] = ""
    consent: Literal[True]


_private_context = re.compile(r"보호자|소유자|성함|이름이|연락처|전화번호|명의|"
                              r"^.*(?:에게|님이|님께)\s|\b(?:owner|contact|phone|my name)\b", re.I)
_discovery_cache = OrderedDict()
_typed_public_name = re.compile(
    r"(?<![가-힣A-Za-z0-9])(캐릭터|작품|브랜드|제품)(?:명)?\s*[:：]\s*"
    r"([가-힣A-Za-z][가-힣A-Za-z0-9-]{1,29})(?![가-힣A-Za-z0-9@._-])"
)
_public_kinds = {"캐릭터": "character", "작품": "design", "브랜드": "brand", "제품": "product"}


def _safe_unlisted_name(name, clues):
    return (public_label(name)
            and bool(re.fullmatch(r"(?:[가-힣]{2,30}|[A-Za-z][A-Za-z0-9-]{2,29})", name))
            and not name_terms.person_name(name)
            and not local_vision.is_public_object_name(name)
            and not any(clue.text == name and clue.role in {"color", "context", "time", "private_text"} for clue in clues))


def discoverable_name(payload: AutomaticDiscoverInput) -> tuple[str, tuple[str, ...], str] | None:
    query = payload.query
    clues = search_intent.clues_for(query)
    registered = [clue for clue in clues if clue.scope == "public_entity"]
    selected = ""
    kind = ""
    if isinstance(payload, DiscoverInput):
        selected, kind = payload.publicName.strip(), payload.kind
    if selected:
        if not public_label(selected) or not match_label(query, selected):
            return None
        known = next((clue for clue in registered if any(normalize_label(alias) == normalize_label(selected)
                                                         for alias in clue.aliases)), None)
        cached = next((item.fact for until, item in _lookups.copy().values() if item and until > time.monotonic()
                       and any(normalize_label(alias) == normalize_label(selected) for alias in item.fact.names)), None)
        if cached and not _private_context.search(query) and (not kind or kind == cached.kind):
            return cached.canonical, cached.names, cached.kind
        if known and not _private_context.search(query):
            return known.text, known.aliases, kind
        # Free text is never inferred as public. A separately confirmed single name
        # may be discovered, except a probable owner name or a generic object.
        if _private_context.search(query) or not _safe_unlisted_name(selected, clues):
            return None
        return selected, (), kind
    if _private_context.search(query) or not any(clue.role == "target" for clue in clues):
        return None
    cached = [item.fact for until, item in _lookups.copy().values() if item and until > time.monotonic()
              and any(match_label(query, alias) for alias in item.fact.names)]
    if len(cached) == 1 and (not registered or len(registered) == 1 and bound_fact(query, cached[0])):
        fact = cached[0]
        return fact.canonical, fact.names, fact.kind
    if len(registered) == 1:
        known = registered[0]
        return known.text, known.aliases, "character" if known.dimension == "character" else ""
    if registered or cached:
        return None
    labelled = set(_typed_public_name.findall(query))
    if len(labelled) == 1:
        role, name = next(iter(labelled))
        if _safe_unlisted_name(name, clues):
            return name, (), _public_kinds[role]
    return None


def should_lookup_public_name(query: str) -> bool:
    return _enabled("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA") and discoverable_name(AutomaticDiscoverInput(query=query)) is not None


@router.post("/discover")
async def discover_public_knowledge(payload: DiscoverInput, response: Response):
    return await _discover(payload, response)


@router.post("/discover-auto")
async def auto_discover_public_knowledge(payload: AutomaticDiscoverInput, response: Response):
    return await _discover(payload, response)


async def _discover(payload: AutomaticDiscoverInput, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not _enabled("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA"):
        return {"status": "disabled"}
    query = payload.query
    selected = discoverable_name(payload)
    if not selected:
        return {"status": "skipped"}
    name, aliases, kind = selected
    key = (normalize_label(name), kind)
    try:
        # A valid Wikidata record can be reused without issuing a provider request.
        local = [item for until, item in _lookups.values() if item and until > time.monotonic()
                 and (not kind or item.fact.kind == kind) and any(
                     normalize_label(term) == normalize_label(name) for term in item.fact.names)]
        if len(local) == 1 and bound_fact(query, local[0].fact):
            return _ready(local[0])
        article = await wikimedia_discovery.discover_character_article(name, aliases, kind)
        if article and bound_fact(query, article.fact):
            _bounded(_lookups, article.fact.subject_id, (time.monotonic() + 1800, article), 32)
            return _ready(article)
        cached = _discovery_cache.get(key)
        if cached and time.monotonic() < cached[0]:
            result = cached[1]
        else:
            result = await wikimedia_discovery.discover(name, aliases=aliases, kind=kind)
            _bounded(_discovery_cache, key, (time.monotonic() + (900 if result.chosen else 120), result), 48)
        if result.chosen:
            item = await _get_item(result.chosen.id)
            if item and bound_fact(query, item.fact):
                return _ready(item)
        options = [asdict(row) for row in result.options]
        related = [asdict(row) for row in result.related]
        return {"status": "review" if options or related else "skipped", "options": options, "related": related}
    except wikimedia_knowledge.PublicProviderUnavailable:
        return {"status": "failed"}


def bound_fact(query: str, fact: SubjectFact) -> SubjectFact | None:
    names = fact.names
    # Reuse the local reviewed public vocabulary to bridge established transliterations.
    # Keep the Wikidata source and its assertions separate from these local spellings.
    compacts = set(map(search_intent.compact, names))
    approved = tuple(alias for aliases, _ in search_intent.PUBLIC_ENTITIES.values()
                     if compacts.intersection(map(search_intent.compact, aliases)) for alias in aliases)
    if fact.kind == "product":
        approved += tuple(alias for aliases, _, _ in search_intent._COMMON_FORMS
                          if compacts.intersection(map(search_intent.compact, aliases)) for alias in aliases)
    if not any(match_label(query, label) for label in (*names, *approved)):
        return None
    merged = {normalize_label(alias): alias for alias in (*fact.aliases, *approved)}
    return replace(fact, aliases=tuple(merged.values()))


def _additional_rows(fact: SubjectFact, query: str, filters: dict, known: set[str]) -> tuple[str, list[dict]]:
    if not _enabled("GEUGEO_PUBLIC_KNOWLEDGE_ALIAS_LIST") or not config.POLICE_SERVICE_KEY:
        return "skipped", []
    if not any(clue.role == "target" for clue in search_intent.clues_for(query)):
        return "skipped", []
    sent = {normalize_label(value) for value in search_intent.approved_public_terms(query)}
    term = next((name for name in fact.names if normalize_label(name) not in sent and not match_label(query, name)), None)
    if not term:
        return "skipped", []
    # At most six independently authorized supplemental searches per minute.
    with _alias_lock:
        now = time.monotonic()
        while _alias_budget and _alias_budget[0] <= now - 60:
            _alias_budget.popleft()
        if len(_alias_budget) >= 6:
            return "skipped", []
        _alias_budget.append(now)
    lane = SearchKnowledge()
    lane.apply(fact)
    subject = ReviewedSubject(fact.subject_id, fact.kind, fact.names, ("www.wikidata.org",), term)
    period = search_period.resolve_period(filters, {}, query=query)
    outcome = []
    rows = police_api.search_verified_name_lane(lane, subject, {**filters, "from": period["from"], "to": period["to"]},
                                                known, outcomes=outcome)
    return ("done" if all(outcome) else "partial" if any(outcome) else "failed"), rows


def _visual_annotations(query: str, fact: SubjectFact, rows: list[dict], item):
    if not local_vision.clip_available():
        return {}
    eligible = [row for row in rows if row.get("imageUrl") and any(
        clue["role"] == "target" and clue["state"] == "supported"
        for clue in search_intent.text_evidence(query, row, fact)
    )][:_PHOTO_CAP]
    if not eligible or not (item.reference or fact.visual_hint):
        return {}
    try:
        reference = (public_photo_api.thumbnail_data(item.reference.content, side=320, quality=86)
                     if item.reference else None)
        reference_vector = local_vision.embed_image(reference) if reference else None
        clue_prompt = local_vision.embed_text("a close-up of a " + fact.visual_hint) if fact.visual_hint else None
    except (ValueError, OSError, RuntimeError, ImportError):
        return {}
    result = {}
    for row in eligible:
        url = row["imageUrl"]
        data = public_photo_api.recent_public_thumbnail(url)
        reused = data is not None
        if not data and not row.get("compared"):
            data, _failure = public_photo_api.read_public_thumbnail(
                url, side=config.VISUAL_MATCH_THUMBNAIL_SIDE, quality=config.VISUAL_MATCH_THUMBNAIL_QUALITY,
            )
        if not data:
            continue
        try:
            vector = local_vision.embed_image(data)
            result[row["id"]] = {"photoSimilarity": round(local_vision._cosine(vector, reference_vector), 4) if reference_vector else None,
                                 "featureSimilarity": round(local_vision._cosine(vector, clue_prompt), 4) if clue_prompt else None,
                                 "reusedThumbnail": reused}
        except (ValueError, OSError, RuntimeError, ImportError):
            continue
    return result


@router.post("/apply")
async def apply_public_knowledge(payload: ApplyInput, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if not _enabled("GEUGEO_PUBLIC_KNOWLEDGE_WIKIMEDIA"):
        return {"status": "disabled"}
    session = _sessions.get(payload.token)
    if not session or session.until < time.monotonic():
        return {"status": "expired"}
    fact = bound_fact(payload.query, session.item.fact)
    if not fact:
        return {"status": "unrelated"}
    if not (_PASS_KEYS.issuperset(payload.filters) and all(len(value) <= 100 for value in payload.filters.values())):
        raise HTTPException(422, detail="Invalid existing search filters")
    # Consume only once. A new primary search, page, or retry cannot repeat this alias lane.
    _sessions.pop(payload.token, None)
    visible = [row.model_dump() for row in payload.candidates]
    try:
        async with asyncio.timeout(8), _apply_slot:
            listing, added = await asyncio.to_thread(_additional_rows, session.item.fact, payload.query, payload.filters,
                                                     {row["id"] for row in visible})
    except TimeoutError:
        listing, added = "failed", []
    combined = visible + added
    annotations = {}
    verified = {clue.id for clue in search_intent.clues_for(payload.query, fact) if clue.origin == "verified_public"}
    added_ids = {row["id"] for row in added}
    for row in combined:
        evidence = search_intent.text_evidence(payload.query, row, fact)
        if any(item["id"] in verified and item["state"] == "supported" for item in evidence):
            annotations[row["id"]] = {"contextScore": search_intent.public_context_score(evidence),
                                      "contextTier": search_intent.evidence_tier(evidence)}
            if row["id"] in added_ids:
                row["searchContextScore"] = annotations[row["id"]]["contextScore"]
                row["searchEvidence"] = evidence
    try:
        async with asyncio.timeout(8), _apply_slot:
            visual = await asyncio.to_thread(_visual_annotations, payload.query, fact, combined, session.item)
    except (TimeoutError, ImportError, RuntimeError):
        visual = {}
    for id_, score in visual.items():
        annotations.setdefault(id_, {}).update(score)
    return {"status": "done", "listing": listing, "items": added, "annotations": annotations,
            "referenceCompared": sum(1 for item in visual.values() if item["photoSimilarity"] is not None)}
