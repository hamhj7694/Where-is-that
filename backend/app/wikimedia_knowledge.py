"""Read a user-selected public item from the Wikimedia structured APIs."""

import asyncio
import json
import re
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from html import unescape
from urllib.parse import parse_qsl, quote, urlsplit, urlunsplit

import httpx

from .public_knowledge import SubjectFact, _COLORS, normalize_label, public_label


WIKIDATA = "https://www.wikidata.org/w/api.php"
COMMONS = "https://commons.wikimedia.org/w/api.php"
USER_AGENT = "Dasichatda/1.8 (https://github.com/hamhj7694/Where-is-that)"
ITEM_ID = r"^Q[1-9][0-9]{0,11}$"
_TYPES = {
    "Q95074": "character", "Q15632617": "character", "Q14514600": "character",
    "Q20643955": "character", "Q196600": "design", "Q21198342": "design",
    "Q18591554": "design", "Q1941779": "brand", "Q431289": "brand",
    "Q6881511": "brand", "Q2424752": "product", "Q22937791": "product",
    "Q682582": "product", "Q223557": "product", "Q15142889": "design",
    "Q1569167": "character", "Q15711870": "character", "Q15773317": "character",
    "Q18327510": "character", "Q17486927": "character", "Q386208": "character",
    "Q80447738": "character", "Q87576284": "character", "Q89050913": "character",
    "Q5398426": "design", "Q11424": "design", "Q167270": "brand",
}
_COLOR_IDS = dict(zip(
    ("Q23445", "Q23444", "Q3142", "Q1088", "Q3133", "Q943", "Q428", "Q429", "Q47071", "Q42519", "Q39338"),
    ("black", "white", "red", "blue", "green", "yellow", "purple", "pink", "brown", "gray", "orange"),
))
_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
_query_budget: deque[float] = deque()
_cooldown = 0.0
_slot = asyncio.Lock()


class PublicProviderUnavailable(Exception):
    pass


@dataclass(frozen=True)
class PublicReference:
    filename: str
    source: str
    license: str
    content: bytes
    attribution: str = ""
    license_url: str = ""


@dataclass(frozen=True)
class WikimediaSubject:
    fact: SubjectFact
    alternate_labels: tuple[str, ...]
    reference: PublicReference | None


async def _fetch(client: httpx.AsyncClient, url: str, params: dict, maximum: int, types: set[str]) -> bytes:
    global _cooldown
    now = time.monotonic()
    while _query_budget and _query_budget[0] <= now - 60:
        _query_budget.popleft()
    if len(_query_budget) >= 24 or now < _cooldown:
        raise PublicProviderUnavailable
    _query_budget.append(now)
    async with client.stream("GET", url, params=params) as response:
        if response.status_code == 429:
            retry = response.headers.get("Retry-After", "")
            _cooldown = now + min(3600, max(60, int(retry) if retry.isascii() and retry.isdigit() and len(retry) < 8 else 60))
        response.raise_for_status()
        if response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() not in types:
            raise PublicProviderUnavailable
        data = bytearray()
        async for chunk in response.aiter_bytes(chunk_size=16_384):
            if len(data) + len(chunk) > maximum:
                raise PublicProviderUnavailable
            data.extend(chunk)
    return bytes(data)


async def _structured(client, url, **params):
    result = json.loads(await _fetch(client, url, {"format": "json", "formatversion": "2", **params},
                                     750_000, {"application/json"}))
    if not isinstance(result, dict) or "error" in result:
        raise PublicProviderUnavailable
    return result


def _statements(entity: dict, prop: str):
    for row in entity.get("claims", {}).get(prop, ()):
        if row.get("rank") != "deprecated":
            value = row.get("mainsnak", {}).get("datavalue", {}).get("value")
            if value is not None:
                yield value


def _ids(entity: dict, prop: str) -> tuple[str, ...]:
    return tuple(row.get("id", "") for row in _statements(entity, prop) if isinstance(row, dict))


def _aliases(entity: dict) -> tuple[str, ...]:
    labels = entity.get("labels", {})
    aliases = entity.get("aliases", {})
    ordered = [labels.get(language, {}).get("value") for language in ("ko", "en")]
    ordered += [row.get("value") for language in ("ko", "en") for row in aliases.get(language, ())]
    result: dict[str, str] = {}
    for value in ordered:
        if isinstance(value, str) and public_label(value):
            result.setdefault(normalize_label(value), value)
    return tuple(result.values())[:7]


def image_url(value: str) -> str | None:
    url = urlsplit(value)
    if (url.scheme != "https" or url.netloc not in {"upload.wikimedia.org", "thumb.wikimedia.org"}
            or not url.path.startswith("/wikipedia/commons/") or url.fragment
            or "\\" in url.path or len(value) >= 750):
        return None
    tracking = parse_qsl(url.query, keep_blank_values=True, max_num_fields=3)
    if url.query and (len(tracking) != 3 or dict(tracking) not in (
        {"utm_source": "commons.wikimedia.org", "utm_campaign": "imageinfo", "utm_content": "original"},
        {"utm_source": "commons.wikimedia.org", "utm_campaign": "imageinfo", "utm_content": "thumbnail"},
    )):
        return None
    return urlunsplit(("https", url.netloc, url.path, "", ""))


async def _reference(client, entity: dict, kind: str) -> PublicReference | None:
    # A company store or a photo of a work's creator does not depict the design.
    field = "P154" if kind in {"brand", "design"} else "P18"
    filenames = [value for value in _statements(entity, field)
                 if isinstance(value, str) and re.fullmatch(r"[^\x00-\x1f\x7f#|<>\\]{1,185}\.(?:jpe?g|png|webp)", value, re.I)]
    if not filenames:
        return None
    filename = filenames[0]
    packet = await _structured(client, COMMONS, action="query", titles=f"File:{filename}", prop="imageinfo",
                               iiprop="url|mime|size|extmetadata", iiurlwidth="320",
                               iiextmetadatafilter="LicenseShortName|License|Copyrighted|Restrictions|Artist")
    pages = packet.get("query", {}).get("pages", [])
    info = pages[0].get("imageinfo", []) if len(pages) == 1 else []
    if not info or info[0].get("mime") not in _IMAGE_TYPES:
        return None
    row = info[0]
    metadata = row.get("extmetadata", {})
    raw_license = metadata.get("License", {}).get("value", "").casefold()
    if "Restrictions" not in metadata or metadata["Restrictions"].get("value", "").strip():
        return None
    artist = unescape(re.sub(r"<[^>]*>", "", metadata.get("Artist", {}).get("value", ""))).strip()[:160]
    license_match = re.fullmatch(r"cc-(by|by-sa)-(2\.0|2\.5|3\.0|4\.0)", raw_license)
    if raw_license in {"cc-zero", "cc0", "cc0-1.0"}:
        license_name, license_url = "CC0", "https://creativecommons.org/publicdomain/zero/1.0/"
    elif raw_license in {"pd-self", "pd-author"} and metadata.get("Copyrighted", {}).get("value", "").casefold() == "false":
        license_name, license_url = "PD", ""
    elif license_match and artist:
        mode, version = license_match.groups()
        license_name, license_url = f"CC {mode.upper()} {version}", f"https://creativecommons.org/licenses/{mode}/{version}/"
    else:
        return None
    selected = row.get("url", "") if 0 < int(row.get("size") or 0) <= 1_500_000 else row.get("thumburl", "")
    url = image_url(selected)
    if not url:
        return None
    content = await _fetch(client, url, {}, 1_500_000, _IMAGE_TYPES)
    source = "https://commons.wikimedia.org/wiki/File:" + quote(filename.replace(" ", "_"))
    return PublicReference(filename, source, license_name, content, artist, license_url)


def subject_kind(entity: dict) -> str | None:
    instance = _ids(entity, "P31")
    if "Q5" in instance:
        return None
    kinds = {_TYPES[key] for key in (instance or _ids(entity, "P279")) if key in _TYPES}
    return kinds.pop() if len(kinds) == 1 else None


async def lookup_subject(entity_id: str) -> WikimediaSubject | None:
    if not re.fullmatch(ITEM_ID, entity_id):
        return None
    try:
        async with asyncio.timeout(6), _slot, httpx.AsyncClient(
            headers={"User-Agent": USER_AGENT}, timeout=2.5, follow_redirects=False,
        ) as client:
            result = await _structured(client, WIKIDATA, action="wbgetentities", ids=entity_id,
                                       props="labels|aliases|claims", languages="ko|en|ja")
            entity = result.get("entities", {}).get(entity_id, {})
            if entity.get("id") != entity_id:
                return None
            kind = subject_kind(entity)
            names = _aliases(entity)
            if not kind or not names:
                return None
            colors = tuple(dict.fromkeys(_COLOR_IDS[item] for item in _ids(entity, "P462")
                                         if _COLOR_IDS.get(item) in _COLORS))[:4]
            fact = SubjectFact(entity_id, kind, names[0], names[1:], (), (), colors,
                               f"https://www.wikidata.org/wiki/{entity_id}", datetime.now(timezone.utc), "reviewed")
            # Reference I/O has its own shorter budget. Failure keeps the verified text.
            try:
                async with asyncio.timeout(3):
                    image = await _reference(client, entity, kind)
            except (TimeoutError, httpx.HTTPError, PublicProviderUnavailable, ValueError, TypeError, KeyError, AttributeError):
                image = None
            japanese = entity.get("labels", {}).get("ja", {}).get("value", "")
            alternate = (japanese,) if isinstance(japanese, str) and re.fullmatch(r"[\w ・ー]{1,50}", japanese) else ()
            return WikimediaSubject(fact, alternate, image)
    except (TimeoutError, httpx.HTTPError, PublicProviderUnavailable, ValueError, TypeError, KeyError, AttributeError) as error:
        raise PublicProviderUnavailable from error
