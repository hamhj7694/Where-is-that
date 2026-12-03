"""Bounded, separately authorized lookup of structured public subject facts.

The live search routes currently have no external provider. The provider
boundary accepts a reviewed ID and never accepts search text, photos or records.
"""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import re
import unicodedata
from typing import Literal, Protocol
from urllib.parse import urlsplit


EntityKind = Literal["character", "brand", "product", "design"]
_KINDS = frozenset(("character", "brand", "product", "design"))
_COLORS = frozenset(("black", "white", "red", "blue", "green", "yellow", "purple", "pink", "brown", "gray", "orange"))
_DETAILS = {
    "bear": "bear illustration", "cat": "cat illustration", "rabbit": "rabbit illustration",
    "round_face": "round face", "pointed_ears": "pointed ears", "round_ears": "round ears",
    "oval": "oval shape", "rectangular": "rectangular shape", "striped": "stripe pattern",
    "checkerboard": "checkerboard pattern", "star": "star print", "monogram": "monogram",
    "wordmark": "wordmark logo", "badge": "badge logo", "embossed": "embossed lettering",
    **{f"{color}_head_marking": f"{color} head marking" for color in _COLORS},
}
_WORD = re.compile(r"^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 -]{0,39}$")
_PUBLIC_ID = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,39}$")


def normalize_label(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def public_label(value: str) -> bool:
    return bool(_WORD.fullmatch(value) and any(char.isalpha() for char in value)
                and len(value.split()) <= 4 and not re.search(r"\d{6}", value))


def label_spans(text: str, label: str) -> tuple[tuple[int, int], ...]:
    """Whole aliases in normalized text, with optional Hangul particles."""
    value = normalize_label(label)
    if not value or value not in text:
        return ()
    optional_particle = r"(?:에서|으로|이나|하고|처럼|을|를|은|는|이|가|에|와|과|도)?" if re.search("[가-힣]$", value) else ""
    pattern = r"(?<![가-힣a-z0-9])" + re.escape(value) + optional_particle + r"(?![가-힣a-z0-9])"
    return tuple(match.span() for match in re.finditer(pattern, text))


def match_label(text: str, label: str) -> bool:
    return bool(label_spans(normalize_label(text), label))


@dataclass(frozen=True)
class ReviewedSubject:
    id: str
    kind: EntityKind
    names: tuple[str, ...]
    source_hosts: tuple[str, ...]
    public_list_name: str = ""

    def __post_init__(self):
        if (not _PUBLIC_ID.fullmatch(self.id) or self.kind not in _KINDS or not self.names
                or not all(public_label(name) for name in self.names)
                or self.public_list_name and self.public_list_name not in self.names):
            raise ValueError("Invalid reviewed subject")


@dataclass(frozen=True)
class SubjectFact:
    subject_id: str
    kind: EntityKind
    canonical: str
    aliases: tuple[str, ...]
    product_types: tuple[str, ...]
    visible_details: tuple[str, ...]
    representative_colors: tuple[str, ...]
    source_url: str
    checked_at: datetime
    trust: Literal["official", "reviewed"]

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys((self.canonical, *self.aliases)))

    @property
    def visual_hint(self) -> str:
        # Use a fixed visual vocabulary. Source prose and URL are not prompts.
        return " and ".join(_DETAILS[key] for key in self.visible_details)


class PublicFactProvider(Protocol):
    name: str

    async def lookup_subject(self, subject_id: str) -> tuple[SubjectFact, ...]: ...


class PublicKnowledge:
    """One bounded lookup per explicit request and a non-personal TTL cache."""
    def __init__(self, subjects: tuple[ReviewedSubject, ...], provider: PublicFactProvider | None = None,
                 *, timeout: float = 2, ttl: timedelta = timedelta(days=7)):
        self.subjects = {subject.id: subject for subject in subjects}
        self.provider = provider
        self.timeout = min(max(timeout, .01), 4)
        self.ttl = min(ttl, timedelta(days=7))
        self.cache: OrderedDict[str, SubjectFact] = OrderedDict()
        self._slot = asyncio.Lock()

    def cached(self, subject_id: str, now: datetime | None = None) -> SubjectFact | None:
        now = now or datetime.now(timezone.utc)
        fact = self.cache.get(subject_id)
        if fact and now - fact.checked_at <= self.ttl:
            self.cache.move_to_end(subject_id)
            return fact
        self.cache.pop(subject_id, None)
        return None

    def _valid(self, approved: ReviewedSubject, fact: SubjectFact, now: datetime) -> bool:
        try:
            url = urlsplit(fact.source_url)
            host = url.hostname
            safe_source = (url.scheme == "https" and host in approved.source_hosts and url.netloc == host
                           and bool(url.path and url.path != "/") and not url.query and not url.fragment
                           and not re.search(r"[\s<>\\]", fact.source_url))
            fresh = now - self.ttl <= fact.checked_at <= now
            return bool(fact.subject_id == approved.id and fact.kind == approved.kind and safe_source and fresh
                and fact.trust in {"official", "reviewed"} and len(fact.source_url) <= 360
                and normalize_label(fact.canonical) in {normalize_label(name) for name in approved.names}
                and len(fact.aliases) <= 6 and all(public_label(alias) for alias in fact.names)
                and len(fact.product_types) <= 5 and all(public_label(item) for item in fact.product_types)
                and len(fact.visible_details) <= 4 and all(key in _DETAILS for key in fact.visible_details)
                and len(fact.representative_colors) <= 4 and set(fact.representative_colors) <= _COLORS)
        except (TypeError, ValueError, AttributeError):
            return False

    async def load(self, subject_id: str, *, consented_subject: str | None) -> SubjectFact | None:
        subject = self.subjects.get(subject_id)
        if not subject:
            return None
        cached = self.cached(subject_id)
        if cached or not self.provider or consented_subject != subject_id:
            return cached
        try:
            async with asyncio.timeout(self.timeout):
                async with self._slot:
                    if cached := self.cached(subject_id):
                        return cached
                    rows = await self.provider.lookup_subject(subject_id)
                    now = datetime.now(timezone.utc)
                    # Reject ambiguity even when only one of several results looks credible.
                    if len(rows) != 1 or not self._valid(subject, rows[0], now):
                        return None
                    fact = rows[0]
                    self.cache[subject_id] = fact
                    if len(self.cache) > 128:
                        self.cache.popitem(last=False)
                    return fact
        except Exception:
            # A provider error must never fail the local search.
            return None


@dataclass
class SearchKnowledge:
    """Per-search facts and independent supplemental name-lane accounting."""
    revision: int = 0
    fact: SubjectFact | None = None
    _issued: bool = False

    def apply(self, fact: SubjectFact | None) -> bool:
        if not fact or fact == self.fact:
            return False
        self.fact = fact
        self.revision += 1
        return True

    def take_name_lookup(self, subject: ReviewedSubject) -> str | None:
        if not self.fact or self.fact.subject_id != subject.id or self._issued or not subject.public_list_name:
            return None
        self._issued = True
        return subject.public_list_name
