from __future__ import annotations

import hashlib
import hmac
import html
import json
import logging
import math
import re
import secrets
import sqlite3
import threading
import unicodedata
import xml.etree.ElementTree as ET
from collections import deque
from concurrent.futures import Future, as_completed
from .search_metrics import PublicPool as ThreadPoolExecutor, count as count_metric
from contextlib import closing
from .public_knowledge import ReviewedSubject, SearchKnowledge

from datetime import date, datetime, timedelta, timezone
from typing import Callable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from weakref import WeakValueDictionary

import httpx

from . import config, db, local_vision, lostfound_codes, name_terms, search_intent, search_period

logger = logging.getLogger(__name__)
_PUBLIC_LABEL_CURSOR_KEY = secrets.token_bytes(32)

BASE_URL = "https://apis.data.go.kr/1320000"
SEARCH_PATHS = {
    "police": "/LosfundInfoInqireService/getLosfundInfoAccTpNmCstdyPlace",
    "portal": "/LosPtfundInfoInqireService/getPtLosfundInfoAccTpNmCstdyPlace",
}
# 분류·지역·색상·기간을 서버에서 좁혀 주는 전용 필터 API.
FILTER_PATHS = {
    "police": "/LosfundInfoInqireService/getLosfundInfoAccToClAreaPd",
    "portal": "/LosPtfundInfoInqireService/getPtLosfundInfoAccToClAreaPd",
}
DETAIL_PATHS = {
    "police": "/LosfundInfoInqireService/getLosfundDetailInfo",
    "portal": "/LosPtfundInfoInqireService/getPtLosfundDetailInfo",
}
SOURCES = ("police", "portal")
PHOTO_SEARCH_RECENT_DAYS = 3
PERIOD_PAGE_ROWS = 100
PERIOD_MAX_PAGE = 9999
_PERIOD_CACHE_LOCKS: WeakValueDictionary = WeakValueDictionary()
_PERIOD_LOCK_GUARD = threading.Lock()
IMAGE_BASE = "https://www.lost112.go.kr"
MAX_XML_BYTES = 2_000_000
# 요청마다 새 커넥션을 만들면 TLS 핸드셰이크 때문에 전체 스캔이 몇 배 느려진다.
# 스레드 안전한 공용 클라이언트로 연결을 재사용한다.
_http_client = httpx.Client(
    timeout=config.POLICE_API_TIMEOUT,
    limits=httpx.Limits(
        max_connections=config.POLICE_API_MAX_CONNECTIONS,
        max_keepalive_connections=config.POLICE_API_MAX_CONNECTIONS,
    ),
)
# 실제 응답은 F2018113000002322뿐 아니라 V0007722L11170002 같은 영문+숫자 형식도 온다.
ATC_ID_PATTERN = re.compile(r"[A-Za-z0-9]{6,40}")


class PoliceError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def configured() -> bool:
    return bool(config.POLICE_SERVICE_KEY)


def _request(path: str, params: dict[str, str | int]) -> ET.Element:
    query = {"serviceKey": config.POLICE_SERVICE_KEY}
    query.update({key: str(value) for key, value in params.items()})
    try:
        count_metric("list_calls")
        response = _http_client.get(BASE_URL + path, params=query)
    except httpx.TimeoutException:
        count_metric("list_timeout")
        raise PoliceError("lostfound_timeout", "경찰청 유실물 서버 응답이 늦어요.")
    except httpx.HTTPError:
        raise PoliceError("lostfound_upstream", "경찰청 유실물 서버에 연결하지 못했어요.")
    if response.status_code != 200:
        if response.status_code in (408, 429):
            count_metric("list_timeout" if response.status_code == 408 else "list_429")
        # The upstream body may echo request parameters or record details.
        logger.warning("police api failed: status=%s", response.status_code)
        raise PoliceError("lostfound_upstream", "경찰청 유실물 정보를 가져오지 못했어요.")
    content = response.content[:MAX_XML_BYTES]
    try:
        root = ET.fromstring(content)
    except ET.ParseError:
        logger.warning("police api returned invalid xml")
        raise PoliceError("lostfound_upstream", "경찰청 유실물 정보 형식을 확인하지 못했어요.")
    _check_result(root)
    return root


def _check_result(root: ET.Element) -> None:
    for node in root.iter("resultCode"):
        if (node.text or "").strip() not in {"", "00"}:
            raise PoliceError("lostfound_upstream", "경찰청 유실물 조회에 실패했어요.")


def _text(item: ET.Element, *tags: str) -> str:
    for tag in tags:
        node = item.find(tag)
        if node is not None and node.text:
            return node.text.strip()
    return ""


def _date(value: str) -> str:
    cleaned = value.strip()
    if re.fullmatch(r"\d{8}", cleaned):
        return cleaned[:4] + "-" + cleaned[4:6] + "-" + cleaned[6:]
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
        return cleaned
    return ""


def _image_url(value: str) -> str:
    cleaned = value.strip()
    if not cleaned or "no_img" in cleaned.lower():
        return ""
    if cleaned.startswith("//"):
        cleaned = "https:" + cleaned
    elif cleaned.startswith("/"):
        cleaned = IMAGE_BASE + cleaned
    elif not re.match(r"^https?://", cleaned):
        return ""
    return cleaned[:500]


def _notes(value: str) -> str:
    cleaned = html.unescape(re.sub(r"<[^>]+>", "", value.strip()))
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:4000]


def _display_time(value: str) -> str:
    cleaned = value.strip()
    if cleaned in {"24", "2400"}:
        return "24:00"
    if re.fullmatch(r"\d{4}", cleaned):
        return cleaned[:2] + ":" + cleaned[2:]
    if re.fullmatch(r"\d{1,2}:\d{2}", cleaned):
        return cleaned
    return cleaned[:20]


def _normalize(source: str, item: ET.Element) -> dict:
    atc_id = _text(item, "atcId")[:40]
    fd_sn = _text(item, "fdSn")[:10]
    found_date = _date(_text(item, "fdYmd"))
    row = {
        "id": f"{source}:{atc_id}:{fd_sn}",
        "source": source,
        "atcId": atc_id,
        "fdSn": fd_sn,
        "name": _text(item, "fdPrdtNm")[:200],
        "subject": _text(item, "fdSbjt")[:300],
        "category": _text(item, "prdtClNm")[:100],
        "color": _text(item, "clrNm")[:100],
        "imageUrl": _image_url(_text(item, "fdFilePathImg")),
        "foundDate": found_date,
        "foundTime": _text(item, "fdHor")[:10],
        "foundPlace": _text(item, "fdPlace")[:100],
        "storagePlace": _text(item, "depPlace")[:100],
        "orgId": _text(item, "orgId")[:20],
        "orgName": _text(item, "orgNm")[:200],
        "tel": _text(item, "tel")[:30],
        "status": _text(item, "csteSteNm")[:50],
        "keepType": _text(item, "fndKeepOrgnSeNm")[:50],
        "notes": _notes(_text(item, "uniq")),
        "address": _text(item, "addr")[:200],
        "detailLoaded": False,
    }
    row["mapQuery"] = (
        row["storagePlace"] or row["orgName"] or row["address"] or row["foundPlace"]
    )
    row["display"] = {
        "date": found_date,
        "time": _display_time(row["foundTime"]),
        "category": row["category"],
        "color": row["color"],
        "place": row["storagePlace"] or row["orgName"],
    }
    return row


def _score(item: dict, keyword: str) -> float:
    name = item["name"].lower()
    subject = item["subject"].lower()
    category = item["category"].lower()
    score = 0.0
    if keyword:
        if keyword in name:
            score += 5
        elif keyword in subject:
            score += 3
        elif keyword in category:
            score += 1
    for token in {token for token in re.split(r"[\s,]+", keyword.lower()) if len(token) >= 2}:
        if token in name:
            score += 2
        elif token in subject:
            score += 1
        elif token in category:
            score += 0.5
    item["matchScore"] = round(score, 2)
    return score


def _keyword(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip())[:100]


CRITERIA_TEXT_FIELDS = (
    "name", "subject", "notes", "category", "color", "foundPlace",
    "storagePlace", "orgName", "address", "status", "keepType",
)
CRITERIA_LIMITS = {"apiKeywords": 3, "include": 8, "any": 8, "exclude": 8, "prefer": 8, "imageFeatures": 8}
# 직접 찾기는 점수로 순위를 바꾸지 않고, 어떤 신호가 맞았는지 등급으로만 줄 세운다.
MATCH_TIERS = {
    0: "AI+검색어+필터 일치",
    1: "AI 조건 일치",
    2: "검색어 일치",
    3: "조건 필터 일치",
    4: "부분 일치",
    5: "공개 원문",
}


def _clean_terms(value: object, limit: int) -> list[str]:
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for term in value:
        if not isinstance(term, str):
            continue
        cleaned = re.sub(r"\s+", " ", term.strip())[:40].lower()
        if cleaned and cleaned not in result:
            result.append(cleaned)
        if len(result) >= limit:
            break
    return result


def _normalize_criteria(hints: object) -> dict[str, list[str]]:
    if not isinstance(hints, dict):
        return {}
    criteria = {key: _clean_terms(hints.get(key), limit) for key, limit in CRITERIA_LIMITS.items()}
    return criteria if any(criteria.values()) else {}


def _item_text(item: dict) -> str:
    text = " ".join(str(item.get(field) or "") for field in CRITERIA_TEXT_FIELDS)
    return re.sub(r"\s+", " ", text).lower()


# 공개 API는 개인정보를 '류*진'처럼 가려서 준다. 사용자가 '류영진'을 쳐도 같은 사람으로 찾아야 한다.
MASK_CHARS = "*?●○×"
_MASKED_SPAN = re.compile(r"[^\s()\[\],·|]+[" + re.escape(MASK_CHARS) + r"][^\s()\[\],·|]+")
_WORD = re.compile(r"[^\s()\[\],·|]+")


def _mask_pattern(token: str) -> re.Pattern | None:
    """가려진 글자를 한 글자 이상의 와일드카드로 바꾼 정규식."""
    if not any(char in token for char in MASK_CHARS) or not any(char.isalnum() for char in token):
        return None
    # '*'는 실제 이름에서 0글자 이상을 가릴 수 있다(예: 공개값 '류*진' ↔ 원문 '류진'·'류영진').
    parts = [".{0,3}" if char in MASK_CHARS else re.escape(char) for char in token]
    return re.compile("^" + "".join(parts) + "$", re.IGNORECASE)


def _masked_name_match(needle: str, text: str) -> bool:
    """검색어 쪽이나 공개값 쪽이 가려진 이름이어도 서로 맞는지 본다."""
    query_pattern = _mask_pattern(needle)
    if query_pattern:
        return any(query_pattern.fullmatch(token) for token in _WORD.findall(text))
    for span in _MASKED_SPAN.findall(text):
        span_pattern = _mask_pattern(span)
        if span_pattern and any(span_pattern.fullmatch(token) for token in needle.split()):
            return True
    return False


def _term_matches(term: str, text: str) -> bool:
    if not term or not text:
        return False
    if term in text:
        return True
    tokens = term.split()
    if len(tokens) > 1 and all(token in text for token in tokens):
        return True
    return _masked_name_match(term.lower(), text.lower())


_PUBLIC_QUERY_WORD = re.compile(r"[0-9a-z가-힣]+(?:[*●○×?][0-9a-z가-힣]+)*")
_PUBLIC_QUERY_FILLER = re.compile(
    r"^(?:혹시|제가|제|내|저는|나는|저|분실물|물건|것|같은|같아요|있어요|있는|"
    r"잃어\S*|잃었\S*|분실했\S*|분실한|놓고|두고|찾아\S*|찾고|싶어요|언젠지|언제인지|모르지만|모르겠\S*|그때|그즈음|"
    r"해주세요|부탁\S*|어제|그제|그저께|오늘|지난\S*|이번\S*|최근|쯤|근처|인근|"
    r"\d+(?:년|월|일|시|분|주|달|개월|일에|월에)?)$"
)
_PUBLIC_QUERY_MODIFIER = re.compile(
    r"^(?:(?:검정|검은|까만|흰|하얀|하양|파란|파랑|푸른|남|빨간|빨강|노란|노랑|"
    r"초록|녹|하늘|갈|분홍|보라|주황|회|은|금)(?:색)?|작은|큰|가죽|금속|플라스틱|그림|무늬|로고)$"
)


def _public_text_query_terms(query: str) -> list[str]:
    words = []
    for word in _PUBLIC_QUERY_WORD.findall(unicodedata.normalize("NFKC", search_period.without_time_expression(query)).lower()):
        if _PUBLIC_QUERY_FILLER.fullmatch(word):
            continue
        if local_vision.is_public_object_name(word):
            words.append(word)
            continue
        name = name_terms.person_name(word)
        stem = name if name and name != word else re.sub(r"(?:에서|에는|으로|이나|하고|처럼|을|를|은|는|이|가|에|와|과|도)$", "", word)
        if len(stem) >= 2:
            words.append(stem)
        elif len(word) >= 2 or word in {"책", "키", "컵"}:
            words.append(word)
    anchors = [word for word in words if not _PUBLIC_QUERY_MODIFIER.fullmatch(word)]
    return list(dict.fromkeys(anchors or words))


def _has_public_text_evidence(item: dict, terms: list[str]) -> bool:
    fields = ("name", "subject", "notes", "category")
    if terms and all(_PUBLIC_QUERY_MODIFIER.fullmatch(term) for term in terms):
        fields += ("color",)
    values = [unicodedata.normalize("NFKC", str(item.get(field) or "")).lower() for field in fields]
    text = re.sub(r"\s+", " ", " ".join(values))
    if any(_term_matches(term, text) for term in terms):
        return True
    # Match a joined Korean compound inside one field. A title ending in the
    # first half and a note beginning with the other half are separate clues.
    for term in terms:
        if re.fullmatch(r"[가-힣]{4,}", term):
            pattern = re.compile(r"(?<!\w)" + r"\s*".join(term) + r"(?!\w)")
            if any(pattern.search(value) for value in values):
                return True
    return False


def _direct_name_terms(query: str) -> list[str]:
    terms = _public_text_query_terms(query)
    subjects = set(local_vision.direct_subject_labels(query))
    objects = [term for term in terms if subjects.intersection(local_vision.direct_object_labels(term))]
    # Keep the user's item in the bounded name lookup. Do not add free-form memories.
    return objects[:2] or (terms[:1] if len(query.split()) == 1 else [])


def has_period_text_evidence(item: dict, terms: list[str]) -> bool:
    evidence = item.get("searchEvidence") or []
    targets = {clue["state"] for clue in evidence if clue["role"] == "target"}
    if "contradicted" in targets and "supported" not in targets:
        return False
    return _has_public_text_evidence(item, terms) or any(
        clue["state"] == "supported" and clue["role"] in {"target", "distinguishing"}
        for clue in evidence
    )


def text_signal_score(item: dict, criteria: dict[str, list[str]], keyword: str) -> int:
    """제목에 핵심어가 들어간 정도를 점수로 만든다(사진 점수와 함께 순위에 쓴다)."""
    terms = []
    for key in ("include", "any", "prefer", "imageFeatures"):
        terms.extend(criteria.get(key, []))
    terms.extend(token for token in re.split(r"\s+", search_period.without_time_expression(keyword).lower()) if len(token) >= 2)
    terms = list(dict.fromkeys(terms))
    name = str(item.get("name") or "").lower()
    subject = str(item.get("subject") or "").lower()
    category = str(item.get("category") or "").lower()
    score = 0
    for term in terms:
        if _term_matches(term, name):
            score += 4
        elif _term_matches(term, subject):
            score += 2
        elif _term_matches(term, category):
            score += 1
    if any(_term_matches(term, _item_text(item)) for term in criteria.get("exclude", [])):
        score -= 6
    return score


def score_criteria(item: dict, criteria: dict[str, list[str]]) -> dict:
    """공개 API 항목의 전체 텍스트에 AND/OR/NOT과 사진 특징을 적용한다.

    AI 단서를 점수로 돌려주고, 제외 단서에 해당해도 호출자가 후보 전체를 유지할 수 있게 한다.
    조건이 없으면 원래 공개 API 순서를 유지한다.
    """
    result = {"score": 0.0, "hits": [], "allInclude": False, "excluded": None}
    if not criteria:
        return result
    text = _item_text(item)
    include = criteria.get("include", [])
    varied = criteria.get("any", []) + criteria.get("imageFeatures", [])
    preferred = criteria.get("prefer", [])
    result["excluded"] = next((term for term in criteria.get("exclude", []) if _term_matches(term, text)), None)
    include_hits = [term for term in include if _term_matches(term, text)]
    varied_hits = [term for term in varied if _term_matches(term, text)]
    preferred_hits = [term for term in preferred if _term_matches(term, text)]
    result["allInclude"] = bool(include) and len(include_hits) == len(include)
    result["hits"] = include_hits + varied_hits + preferred_hits
    weight = len(include) * 3 + len(varied) + len(preferred)
    if weight:
        achieved = len(include_hits) * 3 + len(varied_hits) + len(preferred_hits)
        result["score"] = round(achieved / weight * 90 + (10 if result["allInclude"] else 0), 2)
    return result


def search(source: str, keyword: str, page: int = 1, rows: int = 20) -> dict:
    if source not in SEARCH_PATHS:
        raise PoliceError("lostfound_invalid_source", "유실물 검색 대상을 확인해 주세요.")
    root = _request(
        SEARCH_PATHS[source],
        {"PRDT_NM": keyword, "pageNo": page, "numOfRows": rows},
    )
    items = [_normalize(source, node) for node in root.iter("item")]
    total = 0
    for node in root.iter("totalCount"):
        try:
            total = int((node.text or "").strip())
        except ValueError:
            total = len(items)
        break
    return {"items": items, "totalCount": total or len(items)}


def _api_date(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    return digits[:8] if len(digits) == 8 else ""


def search_filtered(source: str, params: dict[str, str], page: int, rows: int) -> dict:
    """분류·지역·색상·기간 코드로 서버에서 좁힌 결과를 한 페이지 가져온다."""
    if source not in FILTER_PATHS:
        raise PoliceError("lostfound_invalid_source", "유실물 검색 대상을 확인해 주세요.")
    if source == "portal" and "FD_COL_CD" in params:
        params = {**params, "CLR_CD": params["FD_COL_CD"]}
        del params["FD_COL_CD"]
    root = _request(
        FILTER_PATHS[source],
        {**params, "pageNo": page, "numOfRows": rows},
    )
    items = [_normalize(source, node) for node in root.iter("item")]

    def field(tag: str, low: int, high: int | None = None) -> int | None:
        value = root.findtext(".//" + tag, "").strip()
        if not re.fullmatch(r"[0-9]{1,12}", value):
            return None
        parsed = int(value)
        return parsed if parsed >= low and (high is None or parsed <= high) else None

    total = field("totalCount", 0)
    return {"items": items, "totalCount": total if total is not None else len(items),
            "totalKnown": total is not None, "pageRows": field("numOfRows", 1, rows),
            "pageNumber": field("pageNo", 1, PERIOD_MAX_PAGE)}


def _cached_period_page(source: str, params: dict[str, str], page: int) -> dict:
    key = "period:v2:" + json.dumps([source, params, page, PERIOD_PAGE_ROWS], sort_keys=True)
    # Coalesce only identical pages. Unrelated upstream requests must never
    # wait for each other because their cache keys shared a lock bucket.
    with _PERIOD_LOCK_GUARD:
        page_lock = _PERIOD_CACHE_LOCKS.setdefault(key, threading.Lock())
    with page_lock:
        try:
            with closing(db.connect()) as connection:
                cached = db.cache_get(connection, "lostfound", key, config.LOSTFOUND_SEARCH_TTL)
            if cached is not None:
                count_metric("page_cache")
                return cached
        except sqlite3.Error:
            logger.warning("Public period page cache unavailable")
        result = search_filtered(source, params, page, PERIOD_PAGE_ROWS)
        try:
            with closing(db.connect()) as connection:
                db.cache_set(connection, "lostfound", key, result)
        except sqlite3.Error:
            logger.warning("Public period page could not be cached")
        return result


def _period_candidates(
    period: dict, filters: dict | None, category: dict[str, str], cursor: dict | None,
    on_page: Callable[[list[dict]], None] | None = None,
    on_scope: Callable[[str, dict, dict | None], None] | None = None,
    *, reference_category: str = "", split_category: bool = False, focus_day: str = "",
) -> dict:
    # 매 요청에서 출처별 한 페이지를 진행한다. 우선 분류가 전체 날짜 조회를 막지 않는다.
    date_params = {"START_YMD": period["from"].replace("-", ""), "END_YMD": period["to"].replace("-", "")}
    applied = {**(filters or {}), "from": period["from"], "to": period["to"]}
    # 여러 공식 코드가 같은 표시 색상을 뜻한다. 공개 목록을 한 번 읽어 표시 색상을 확인한다.
    upstream_filters = {key: value for key, value in applied.items() if key != "color"}
    broad = lostfound_codes.filter_param_sets(upstream_filters, _api_date) or [date_params]
    priority = [{**params, **category} for params in broad] if category and not applied.get("category") else []
    if focus_day:
        day = focus_day.replace("-", "")
        priority = [{**params, "START_YMD": day, "END_YMD": day} for params in (priority or broad)]
    # 원천의 여러 날짜 응답은 날짜순이 아님을 실측했다. 기본 기간에는 최근 일자의
    # 품목 페이지를 조금씩 별도 조회해 최신 품목이 여러 페이지 사이에 묻히는 일을 줄인다.
    daily = []
    if priority and period["basis"] == "default":
        end = date.fromisoformat(period["to"])
        for offset in range(7):
            day = (end - timedelta(days=offset)).strftime("%Y%m%d")
            daily.append({**priority[0], "START_YMD": day, "END_YMD": day})
    # A narrow subgroup can reveal an object whose public title uses a different name.
    # Use one independent sample per source and share the existing daily sampling budget.
    subcategories = []
    if split_category and len(priority) == 1 and not category.get("PRDT_CL_CD_02"):
        major = category["PRDT_CL_CD_01"]
        children = [(name, minor) for name, (parent, minor) in lostfound_codes.CATEGORY_CODES.items() if parent == major]
        subcategories = [
            {**priority[0], "PRDT_CL_CD_02": minor}
            for _, minor in sorted(children, key=lambda pair: ("기타" not in pair[0], pair[0]))
        ]
    scope = hashlib.sha256(json.dumps([broad, priority, daily, *subcategories], sort_keys=True).encode()).hexdigest()
    pages = dict(cursor.get("pages", {})) if cursor and cursor.get("scope") == scope else {}
    signatures = dict(cursor.get("pageSignatures") or {}) if cursor and cursor.get("scope") == scope else {}
    sizes = dict(cursor.get("pageSizes") or {}) if cursor and cursor.get("scope") == scope else {}
    # Photo-derived priority is an independent lane, which may arrive after broad page 1.
    reference_params = lostfound_codes.category_params(reference_category)
    reference = [{**params, **reference_params} for params in broad] if reference_params and not priority else []
    if not cursor or cursor.get("referenceCategory") != reference_category:
        for storage in (pages, signatures, sizes):
            for key in list(storage):
                if key.startswith("reference:"):
                    del storage[key]
    seen: set[str] = set()
    sources: dict[str, list[dict]] = {source: [] for source in SOURCES}
    photo_priority: list[str] = []
    period_rows = 0
    available: set[str] = set()
    errors: list[dict] = []

    if on_scope:
        on_scope(scope, period, cursor)
    with ThreadPoolExecutor(max_workers=min(4, config.BROWSE_MAX_WORKERS)) as executor:
        jobs = {}
        for kind, group in (("priority", priority), ("reference", reference), ("broad", broad)):
            for source in SOURCES:
                for index, params in enumerate(group):
                    key = f"{kind}:{source}:{index}"
                    number = pages.get(key, 1)
                    if number < 0:
                        available.add(source)
                    elif number <= PERIOD_MAX_PAGE:
                        jobs[executor.submit(_cached_period_page, source, params, number)] = (key, source, number)
        for source in SOURCES:
            pending_days = [(f"priority:{source}:{i + 1}", params) for i, params in enumerate(daily)
                            if f"priority:{source}:{i + 1}" not in pages]
            child = next(((f"subcategory:{source}:{index}", params)
                          for index, params in enumerate(subcategories)
                          if f"subcategory:{source}:{index}" not in pages), None)
            samples = [child, *pending_days[:1]] if child else pending_days[:2]
            for key, params in samples:
                jobs[executor.submit(_cached_period_page, source, params, 1)] = (key, source, 1)
        for future in as_completed(jobs) if on_page else jobs:
            key, source, number = jobs[future]
            try:
                result = future.result()
            except PoliceError as error:
                errors.append({"source": source, "page": number, "lane": key.split(":")[0], "code": error.code, "message": error.message})
                continue
            available.add(source)
            declared = result.get("pageRows")
            actual_size = declared or sizes.get(key, PERIOD_PAGE_ROWS)
            if (result.get("pageNumber") not in (None, number)
                    or declared is not None and key in sizes and declared != sizes[key]
                    or len(result["items"]) > actual_size):
                errors.append({"source": source, "page": number, "lane": key.split(":")[0],
                               "code": "lostfound_page_shape_changed", "message": "공개 API의 페이지 응답 범위가 달라졌어요."})
                continue
            sizes[key] = actual_size
            if result["items"]:
                signature = hashlib.sha256(json.dumps(sorted(item["id"] for item in result["items"])).encode()).hexdigest()
                if number > 1 and signatures.get(key) == signature:
                    errors.append({"source": source, "page": number, "lane": key.split(":")[0], "code": "lostfound_repeated_page",
                                   "message": "공개 API가 같은 목록을 다시 반환했어요. 해당 범위는 아직 확인하지 못했어요."})
                    continue
                signatures[key] = signature
            focused = focus_day and key.startswith(("priority:", "subcategory:"))
            lane_filters = {**applied, "to": focus_day} if focused else applied
            items = [item.copy() for item in result["items"] if metadata_pass(
                item, lane_filters, skip_region=bool(lostfound_codes.region_param(str(applied.get("region") or ""))),
            )]
            new_items = []
            for item in items:
                if item["id"] not in seen:
                    seen.add(item["id"])
                    new_items.append(item)
            sources[source].extend(new_items)
            if on_page:
                on_page(new_items)
            if key.startswith(("priority:", "reference:", "subcategory:")):
                photo_priority.extend(item["id"] for item in items if item.get("imageUrl"))
            records_seen = (number - 1) * actual_size + len(result["items"])
            one_page_sample = key.startswith("subcategory:") or (key.startswith("priority:") and not key.endswith(":0"))
            total_known = result.get("totalKnown", True)
            if (one_page_sample or total_known and records_seen >= result["totalCount"]
                    or not total_known and not result["items"]):
                pages[key] = -number
            elif len(result["items"]) != actual_size:
                # 공급자가 요청한 페이지 크기보다 적게 주면 다음 시작점을 신뢰할 수 없다.
                errors.append({"source": source, "page": number, "lane": key.split(":")[0], "code": "lostfound_short_page",
                               "message": "공개 API의 페이지 범위를 확인하지 못했어요."})
            else:
                pages[key] = number + 1
            if key.startswith("broad:") and pages.get(key) != number and key in pages:
                period_rows += len(result["items"])

    coverage = {}
    for source in SOURCES:
        positions = [pages.get(f"broad:{source}:{i}", 1) for i in range(len(broad))]
        coverage[source] = {
            "pagesRead": sum(abs(position) - int(position > 0) for position in positions),
            "complete": all(position < 0 for position in positions),
        }
    reference_pending = any(0 < pages.get(f"reference:{source}:{i}", 1) <= PERIOD_MAX_PAGE
                            for source in SOURCES for i in range(len(reference)))
    return {
        "bySource": sources,
        "sources": [source for source in SOURCES if source in available],
        "photoPriority": list(dict.fromkeys(photo_priority)),
        "referencePending": reference_pending,
        "periodRows": period_rows,
        "errors": errors,
        "coverage": {**period, "sources": coverage, "complete": all(value["complete"] for value in coverage.values())},
        "periodCursor": {"scope": scope, "pages": pages, "pageSignatures": signatures, "pageSizes": sizes,
                         **({"referenceCategory": reference_category} if reference_category else {})},
        "hasMore": reference_pending or any(0 < pages.get(f"broad:{source}:{i}", 1) <= PERIOD_MAX_PAGE
                       for source in SOURCES for i in range(len(broad))),
    }


def _collect_period_windows(
    period, filters, category, cursor, query, on_page=None, *, reference_category="", spread_recent_day=False,
    on_scope=None,
):
    photo_options = {"reference_category": reference_category} if reference_category else {}
    if category.get("PRDT_CL_CD_01") and not category.get("PRDT_CL_CD_02") and search_intent.RELATION.search(query):
        photo_options["split_category"] = True
    if "priorityTo" not in period:
        return _period_candidates(period, filters, category, cursor, on_page, on_scope, **photo_options), cursor
    # For a recent loss day, finish neither lane before giving the other one a page.
    # An existing sequential cursor can still continue in its original date windows.
    if spread_recent_day and period["priorityFrom"] == period["priorityTo"] and not (cursor or {}).get("dateScope"):
        following = search_period.continuation_period(period, 1)
        if following and following["to"] == period["followupThrough"]:
            active = {**period, "to": following["to"], "phase": "loss-to-present"}
            return _period_candidates(active, filters, category, cursor, on_page, on_scope,
                                      **photo_options, focus_day=period["priorityFrom"]), cursor
    signature = hashlib.sha256(json.dumps([period, filters, category, query], sort_keys=True).encode()).hexdigest()
    current = cursor if cursor and cursor.get("dateScope") == signature else None
    index = (current.get("dateWindow") or 0) if current else 0
    if current and current.get("dateAdvance"):
        index += 1
        current = None
    active = search_period.continuation_period(period, index)
    if active is None:
        active, index, current = period, 0, None
    active = {**active, "phase": "priority" if index == 0 else "followup"}
    collected = _period_candidates(active, filters, category, current, on_page, on_scope, **photo_options)
    collected["periodCursor"].update(dateScope=signature, dateWindow=index)
    return collected, current


def _finish_period_window(collection: dict) -> None:
    coverage = collection["coverage"]
    if "followupThrough" not in coverage:
        return
    pending = coverage["to"] < coverage["followupThrough"]
    complete = coverage["complete"] and not collection["errors"]
    coverage["followupPending"] = pending
    collection["periodCursor"]["dateAdvance"] = pending and complete and not collection.get("referencePending", False)
    # Once the date feed is complete, additional unfiltered name pages cannot improve its coverage.
    if complete:
        collection["hasMore"] = pending or collection.get("referencePending", False)


def order_period_photos(items: list[dict], priority_ids: list[str], criteria: dict, query: str) -> list[dict]:
    priority = set(priority_ids)
    ordered = sorted((item for item in items if item.get("imageUrl")), key=lambda item: (
        text_signal_score(item, criteria, query), item["foundDate"], item["id"],
    ), reverse=True)
    # Reserve two early comparisons for candidates with both object and detail evidence.
    # Then keep alternating the narrower category and broad date feeds.
    output = [item for item in ordered if search_intent.evidence_tier(item.get("searchEvidence") or []) >= 2][:2]
    early = {item["id"] for item in output}
    preferred = deque(item for item in ordered if item["id"] in priority and item["id"] not in early)
    broad = deque(item for item in ordered if item["id"] not in priority and item["id"] not in early)
    while preferred or broad:
        for lane in (preferred, preferred, broad):
            if lane:
                output.append(lane.popleft())
    return output


def criteria_pass(item: dict, criteria: dict[str, list[str]]) -> bool:
    """공개 설명이 AI 단서와 일치하는지 확인한다."""
    if not criteria:
        return True
    text = _item_text(item)
    if any(_term_matches(term, text) for term in criteria.get("exclude", [])):
        return False
    include = criteria.get("include", [])
    if include and not all(_term_matches(term, text) for term in include):
        return False
    alternatives = criteria.get("any", []) + criteria.get("imageFeatures", [])
    if alternatives and not any(_term_matches(term, text) for term in alternatives):
        return False
    return True


def metadata_pass(item: dict, filters: dict | None, *, skip_region: bool = False) -> bool:
    """URL 필터를 공개 항목 전체 필드에 적용한다(현재 페이지가 아니라 스캔한 전체 풀)."""
    values = filters if isinstance(filters, dict) else {}
    category = str(values.get("category") or "").strip()
    if category:
        actual = str(item.get("category") or "")
        broad_match = " > " not in category and actual.startswith(category + " >")
        if actual != category and not broad_match:
            return False
    color = str(values.get("color") or "").strip()
    if color and str(item.get("color") or "") != color:
        return False
    region = str(values.get("region") or "").strip()
    # 전용 필터 API가 지역 코드로 이미 좁혔으면 응답에 시도명이 없으므로 텍스트 검사를 생략한다.
    if region and not skip_region:
        places = " ".join(str(item.get(field) or "") for field in ("foundPlace", "address", "storagePlace", "orgName"))
        if region not in places:
            return False
    found_date = str(item.get("foundDate") or "")
    date_from = str(values.get("from") or "").strip()
    date_to = str(values.get("to") or "").strip()
    if date_from and (not found_date or found_date < date_from):
        return False
    if date_to and (not found_date or found_date > date_to):
        return False
    return True


def _image_key(value: object) -> str:
    """사진 경로의 추적용 쿼리만 빼고 비교한다. 사진이 없으면 빈 문자열."""
    raw = str(value or "").strip()
    if not raw or "no_img" in raw.lower():
        return ""
    if raw.startswith("//"):
        raw = "https:" + raw
    elif raw.startswith("/"):
        raw = IMAGE_BASE + raw
    elif not re.match(r"^https?://", raw):
        return ""
    try:
        parsed = urlsplit(raw)
        host = parsed.netloc.lower()
        if parsed.scheme == "https" and host.endswith(":443"):
            host = host[:-4]
        if parsed.scheme == "http" and host.endswith(":80"):
            host = host[:-3]
        query = urlencode([
            (key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True)
            if not re.match(r"^(utm_|fbclid$|gclid$|msclkid$)", key, re.I)
        ])
        return urlunsplit((parsed.scheme.lower(), host, parsed.path, query, ""))
    except ValueError:
        return raw.lower()


def _browse_dedupe_key(item: dict) -> str:
    """제목·사진 경로가 같으면 한 건으로 본다. 사진이 없으면 기존 내용 키로 폴백한다."""
    def clean(value: object) -> str:
        text = unicodedata.normalize("NFKC", str(value or ""))
        text = re.sub(r"[\u200b-\u200d\ufeff]", "", text)
        return re.sub(r"\s+", " ", text.strip()).lower()

    image = _image_key(item.get("imageUrl"))
    if image:
        return "title-image:" + clean(item.get("name")) + "|" + image
    fields = (
        item.get("name"), item.get("color"), item.get("category"), item.get("foundDate"),
        item.get("storagePlace") or item.get("orgName"),
    )
    return "content:" + "|".join(clean(value) for value in fields)


def _browse_page(
    cache: dict[str, dict] | None, lookup, source: str, query, page: int, rows: int,
) -> dict:
    if cache is None:
        return lookup(source, query, page, rows)
    raw_key = json.dumps([lookup is search_filtered, source, query, page, rows], sort_keys=True, ensure_ascii=False)
    key = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    if key not in cache:
        cache[key] = lookup(source, query, page, rows)
    payload = cache[key]
    # 정렬과 사진 분석이 바꾼 필드는 원본 페이지에 쓰지 않는다.
    return {**payload, "items": [item.copy() for item in payload["items"]]}


def _browse_filtered(
    param_sets: list[dict[str, str]],
    rows: int,
    max_pages: int | None,
    visual_need: int = 0,
    page_cache: dict[str, dict] | None = None,
    on_page: Callable[[list[dict]], None] | None = None,
) -> tuple[dict[str, list[dict]], list[dict], int, bool]:
    """전용 필터 API로 서버에서 좁힌 뒤, 사진 분석 풀을 채울 때까지 다음 페이지를 읽는다."""
    results: dict[str, list[dict]] = {}
    errors: list[dict] = []
    total_reported = 0
    pages_scanned = 0
    limit_reached = False
    # 페이지와 무관하게 같은 풀을 읽어야 page만 바꿀 때 재조회·재분석하지 않는다.
    needed = visual_need or rows
    cap = config.LOSTFOUND_MAX_PAGES if max_pages is None else max_pages

    for params in param_sets:
        first: dict[str, dict] = {}
        with ThreadPoolExecutor(max_workers=config.BROWSE_MAX_WORKERS) as executor:
            futures = {executor.submit(_browse_page, page_cache, search_filtered, source, params, 1, rows): source for source in SOURCES}
            for future in as_completed(futures) if on_page else futures:
                source = futures[future]
                try:
                    first[source] = future.result()
                    if on_page:
                        on_page(first[source]["items"])
                except PoliceError as error:
                    if not any(entry["source"] == source for entry in errors):
                        errors.append({"source": source, "code": error.code, "message": error.message})
        if not first:
            continue
        for payload in first.values():
            total_reported = max(total_reported, payload["totalCount"])
        for source, payload in first.items():
            results.setdefault(source, []).extend(payload["items"])
        pages_scanned += len(first)

        source_pages = {source: math.ceil(payload["totalCount"] / (payload.get("pageRows") or rows))
                        for source, payload in first.items()}
        if cap:
            limit_reached = limit_reached or any(limit > cap for limit in source_pages.values())
            source_pages = {source: min(cap, limit) for source, limit in source_pages.items()}
        available = max(source_pages.values(), default=0)

        number = 2
        while number <= available:
            batch = list(range(number, min(number + 4, available + 1)))
            with ThreadPoolExecutor(max_workers=config.BROWSE_MAX_WORKERS) as executor:
                futures = {
                    executor.submit(_browse_page, page_cache, search_filtered, source, params, page_number, rows): source
                    for page_number in batch for source, last in source_pages.items() if page_number <= last
                }
                for future in as_completed(futures) if on_page else futures:
                    source = futures[future]
                    try:
                        payload = future.result()
                    except PoliceError as error:
                        if not any(entry["source"] == source for entry in errors):
                            errors.append({"source": source, "code": error.code, "message": error.message})
                        continue
                    results.setdefault(source, []).extend(payload["items"])
                    pages_scanned += 1
                    if on_page:
                        on_page(payload["items"])
            number += 4
            if sum(len(rows_for_source) for rows_for_source in results.values()) >= needed:
                limit_reached = limit_reached or number <= available
                break
    return results, errors, total_reported, pages_scanned, limit_reached


def browse_all(
    keyword: str,
    page: int = 1,
    rows: int = 20,
    filters: dict | None = None,
    hints: dict | None = None,
    max_pages: int | None = None,
    visual_need: int = 0,
    search_mode: str | None = None,
    page_cache: dict[str, dict] | None = None,
    period_mode: bool = False,
    period_cursor: dict | None = None,
    name_page: int | None = None,
    on_candidates: Callable[[list[dict], int], None] | None = None,
    exact_ids: bool = False,
) -> dict:
    """직접 찾기용: 필터가 있으면 전용 API로, 없으면 이름 검색으로 여러 페이지를 스캔한다."""
    cleaned = _keyword(keyword)
    criteria = {} if search_mode == "basic" else _normalize_criteria(hints)
    has_ai = search_mode == "ai" or bool(criteria)
    has_keyword = bool(cleaned)
    has_filters = any(str(value or "").strip() for value in (filters or {}).values())
    param_sets = lostfound_codes.filter_param_sets(filters, _api_date)
    api_keywords: list[str] = []
    reported_totals: dict[str, int] = {}
    pages_scanned = 0
    limit_reached = False
    photo_priority: list[str] = []
    use_codes = bool(param_sets)
    # 지역 텍스트 검사를 건너뛸 수 있는 건 공식 코드로 지역을 실제 좁혔을 때뿐이다.
    # 코드 없는 지역값(구·동 등)은 다른 필터가 코드로 가도 텍스트 검사를 유지한다.
    region_applied = bool(lostfound_codes.region_param(str((filters or {}).get("region") or "")))

    active_signals = has_ai + has_keyword + has_filters

    def classify(item: dict) -> dict | None:
        if has_filters and not metadata_pass(item, filters, skip_region=(use_codes or period_mode) and region_applied):
            return None
        keyword_ok = has_keyword and _term_matches(cleaned.lower(), _item_text(item))
        if has_keyword and not has_ai and not keyword_ok:
            return None
        match = score_criteria(item, criteria)
        ai_ok = bool(criteria) and criteria_pass(item, criteria)
        signals = (("AI", ai_ok), ("검색어", keyword_ok), ("조건 필터", has_filters))
        matched = [name for name, ok in signals if ok]
        if active_signals >= 2 and len(matched) == active_signals:
            tier = 0
        elif ai_ok:
            tier = 1
        elif keyword_ok:
            tier = 2
        elif has_filters:
            tier = 3
        elif match["hits"] and not match["excluded"]:
            tier = 4
        else:
            tier = 5
        return {
            **item,
            "matchTier": tier,
            "matchLabel": "+".join(matched) + " 일치" if tier == 0 else MATCH_TIERS[tier],
            "matchScore": _score(item, cleaned),
            "aiMatch": {"hits": match["hits"], "allInclude": match["allInclude"]},
        }

    def publish_page(items: list[dict]) -> None:
        if on_candidates:
            on_candidates([candidate for item in items if (candidate := classify(item)) is not None], len(items))

    on_page = publish_page if on_candidates else None
    collection = None
    if period_mode:
        period = search_period.resolve_period(filters, hints if has_ai else None, query=cleaned if has_ai else "")
        api_keywords = criteria.get("apiKeywords") or ([cleaned] if cleaned else [])
        preferred = search_period.category_priority((hints or {}).get("itemCategory"), cleaned, api_keywords) if has_ai else {}
        collection, active_cursor = _collect_period_windows(period, filters, preferred, period_cursor, cleaned, on_page)
        period = {**period, **collection["coverage"]}
        results, errors = collection["bySource"], collection["errors"]
        photo_priority = collection["photoPriority"]
        limit_reached = not collection["coverage"]["complete"]
        pages_scanned = sum(row["pagesRead"] for row in collection["coverage"]["sources"].values())
        use_codes = True
        # Continue the name lane independently of the much larger date lane.
        lookup_page = name_page
        if lookup_page is None:
            lookup_page = (active_cursor.get("namePage") or 0) if active_cursor else 1
        if period.get("phase") == "followup":
            lookup_page = 0
        approved = _public_lookup_keywords([*search_intent.approved_public_terms(cleaned), *_direct_name_terms(cleaned)]) if has_ai else []
        if cleaned and lookup_page > 0 and (approved or not has_ai):
            lookup_options = {}
            if has_ai:
                lookup_options["minimize_lookup"] = True
            named = search_all(approved[0] if has_ai else cleaned, lookup_page, rows,
                               hints={**criteria, "apiKeywords": approved} if has_ai else None, **lookup_options)
            named_items = [item for item in named["items"] if metadata_pass(item, {**(filters or {}), **period})]
            for item in named_items:
                results[item["source"]].append(item)
            if on_page:
                on_page(named_items)
            collection["sources"] = [source for source in SOURCES if source in collection["sources"] or source in named["sources"]]
            errors.extend(named.get("errors", []))
            collection["_nextNamePage"] = lookup_page if named.get("errors") else (
                lookup_page + 1 if named.get("hasMore") else 0
            )
            collection["hasMore"] = collection["hasMore"] or bool(collection["_nextNamePage"])
        if cleaned and collection.get("periodCursor") is not None:
            collection["periodCursor"]["namePage"] = collection.get("_nextNamePage", 0)
        _finish_period_window(collection)
    elif use_codes:
        results, errors, total_reported, pages_scanned, limit_reached = _browse_filtered(
            param_sets, rows, max_pages, visual_need, page_cache, on_page,
        )
        reported_totals["filtered"] = total_reported
    else:
        raw_keywords = criteria.get("apiKeywords") or ([cleaned] if cleaned else [""])
        if has_ai and cleaned:
            raw_keywords = [*_direct_name_terms(cleaned), *raw_keywords]
        split_keywords: list[str] = []
        for term in raw_keywords:
            split_keywords.extend(term.split())
        api_keywords = list(dict.fromkeys(split_keywords))[:3] or [""]
        cap = config.LOSTFOUND_MAX_PAGES if max_pages is None else max_pages
        results: dict[str, list[dict]] = {}
        errors: list[dict] = []

        scanned_by_term: dict[str, int] = {}

        def scan_terms(terms: list[str]) -> int:
            per_term = max(1, cap // len(terms)) if cap else 1
            scanned_by_term.update(dict.fromkeys(terms, per_term))
            with ThreadPoolExecutor(max_workers=config.BROWSE_MAX_WORKERS) as executor:
                futures = {
                    executor.submit(_browse_page, page_cache, search, source, term, number, rows): (term, source)
                    for term in terms
                    for number in range(1, per_term + 1)
                    for source in SOURCES
                }
                for future in as_completed(futures) if on_page else futures:
                    term, source = futures[future]
                    try:
                        payload = future.result()
                    except PoliceError as error:
                        if not any(error_item["source"] == source for error_item in errors):
                            errors.append({"source": source, "code": error.code, "message": error.message})
                        continue
                    results.setdefault(source, []).extend(payload["items"])
                    reported_totals[term] = max(reported_totals.get(term, 0), payload["totalCount"])
                    if on_page:
                        on_page(payload["items"])
            return per_term * len(terms)

        # AI 검색은 이름 조회 결과에 최근 공개 목록을 추가해 사진과 설명도 비교한다.
        scan_terms_list = list(dict.fromkeys([*api_keywords, ""])) if has_ai else api_keywords
        pages_scanned = scan_terms(scan_terms_list)
        # 일반 검색의 이름 조회가 빗나가면 최근 공개 설명에서도 입력어를 확인한다.
        if not has_ai and has_keyword and not any(
            _term_matches(cleaned.lower(), _item_text(item))
            for source_items in results.values() for item in source_items
        ):
            pages_scanned += scan_terms([""])
        limit_reached = cap > 0 and any(value > scanned_by_term[term] * rows for term, value in reported_totals.items())

        if search_mode == "ai" and has_keyword and not has_filters:
            # 분실물 찾기와 같은 날짜·품목 목록에서 이름과 별도로 사진을 가져온다.
            with ThreadPoolExecutor(max_workers=config.BROWSE_MAX_WORKERS) as executor:
                jobs = _recent_photo_pages(executor, [*cleaned.split(), *api_keywords], "", 1, rows, page_cache)
                for (source, _day), future in jobs.items():
                    try:
                        payload = future.result()
                    except PoliceError as error:
                        if not any(entry["source"] == source for entry in errors):
                            errors.append({"source": source, "code": error.code, "message": error.message})
                        continue
                    rows_for_day = payload["items"]
                    results.setdefault(source, []).extend(rows_for_day)
                    photo_priority.extend(item["id"] for item in rows_for_day if item.get("imageUrl"))
                    pages_scanned += 1
                    limit_reached = limit_reached or payload["totalCount"] > rows

    deduped: dict[str, dict] = {}
    seen_ids: set[str] = set()
    for source in SOURCES:
        for item in results.get(source, []):
            if item["id"] in seen_ids:
                continue
            candidate = classify(item)
            if candidate is not None:
                seen_ids.add(candidate["id"])
                key = candidate["id"] if exact_ids else _browse_dedupe_key(candidate)
                deduped.setdefault(key, candidate)
    items = sorted(deduped.values(), key=lambda row: (row["foundDate"], row["id"]), reverse=True)
    # 같은 등급 안에서도 제목·본문에 맞은 말이 많은 물건부터 보여준다.
    # 사진 점수는 텍스트 신호×10과 합산해 텍스트 우선 순위를 유지한다(최종 정렬도 같은 규칙).
    items.sort(key=lambda row: (
        row["matchTier"], -text_signal_score(row, criteria, cleaned),
    ))
    total = len(items)
    start = max(0, (page - 1) * rows)
    return {
        "query": cleaned,
        "apiKeywords": api_keywords,
        "sources": collection["sources"] if collection is not None else [source for source in SOURCES if source in results],
        "total": total,
        "items": items[start:start + rows],
        # 사진 분석은 페이지에 잘려 나간 항목도 봐야 하므로 전체 후보를 함께 넘긴다.
        # 응답 모델에서는 제외되고, 서버 안에서만 재정렬·재페이지네이션에 쓴다.
        "allItems": items,
        "photoPriority": list(dict.fromkeys(photo_priority)),
        "errors": errors,
        "page": page,
        "rows": rows,
        "scanned": sum(len(rows_for_source) for rows_for_source in results.values()),
        "pagesScanned": pages_scanned,
        "scanLimitReached": limit_reached,
        "filterApi": use_codes,
        "criteriaApplied": bool(criteria),
        "filtersApplied": {key: str(value) for key, value in (filters or {}).items() if str(value or "").strip()},
        **({"_nextNamePage": collection.get("_nextNamePage", 0)} if collection is not None else {}),
        **({key: collection[key] for key in ("coverage", "periodCursor", "hasMore")} if collection is not None else {}),
    }


def _photo_params(terms: list[str], category_hint: str) -> dict[str, str]:
    # 원문 품목을 우선한다. 어느 쪽이든 별도 조회에만 사용한다.
    for term in [*terms, category_hint]:
        params = lostfound_codes.category_params(term)
        if params:
            return params
    return {}


def _recent_photo_pages(
    executor: ThreadPoolExecutor, terms: list[str], category_hint: str, page: int, rows: int,
    page_cache: dict[str, dict] | None = None,
) -> dict[tuple[str, str], Future[dict]]:
    category = _photo_params(terms, category_hint)
    today = datetime.now(timezone(timedelta(hours=9))).date()
    days = [(today - timedelta(days=offset)).strftime("%Y%m%d") for offset in range(PHOTO_SEARCH_RECENT_DAYS)]
    return {
        (source, day): executor.submit(
            _browse_page, page_cache, search_filtered, source, {**category, "START_YMD": day, "END_YMD": day}, page, rows,
        )
        for source in SOURCES for day in days
    }


def _public_lookup_keywords(terms: list[str], catalog_terms: tuple[str, ...] = ()) -> list[str]:
    # The official name field needs product words, never the raw memory or address.
    words = _PUBLIC_QUERY_WORD.findall(" ".join(terms).lower())
    approved = list(dict.fromkeys(word for word in words
                                  if word in search_intent.PUBLIC_ENTITIES or local_vision.is_public_object_name(word)
                                  or (len(word) >= 2 and lostfound_codes.is_category_term(word))))
    if any(local_vision._object_label(word) in {"shirt", "pants"} for word in approved):
        approved = [word for word in approved if local_vision._object_label(word) != "clothing"]
    return list(dict.fromkeys([*catalog_terms, *approved]))[:3]


def _published_merchandise_label(label: str, rows: dict[str, list[dict]]) -> bool:
    """Corroborate a catalog label independently in public merchandise titles."""
    for items in rows.values():
        for item in items:
            title = str(item.get("name") or "").strip()
            category = str(item.get("category") or "").split(">")[0].strip()
            if not category or local_vision._object_label(category) not in search_intent.FASHION_ITEMS:
                continue
            match = re.fullmatch(re.escape(label) + r"\s+([가-힣]{1,14})", title)
            if match and match[1].endswith(category):
                return True
    return False


def search_all(
    keyword: str, page: int = 1, rows: int = 20, allow_empty: bool = False, hints: dict | None = None,
    *, original_query: str = "", photo_search: bool = False, photo_category: str = "", minimize_lookup: bool = False,
    name_positions: dict[str, int] | None = None, catalog_terms: tuple[str, ...] = (),
) -> dict:
    cleaned = _keyword(keyword)
    original = _keyword(original_query)
    if not cleaned and not original and not (allow_empty or photo_search):
        raise PoliceError("lostfound_invalid_query", "검색할 물품명을 입력해 주세요.")
    criteria = _normalize_criteria(hints)
    ai_terms = [word for term in criteria.get("apiKeywords", []) for word in term.split()]
    name_terms = ai_terms or cleaned.split()
    # 원문 단서와 AI가 찾은 탐색어를 모두 이름 조회에 사용한다.
    api_keywords = list(dict.fromkeys([*original.split()[:2], *name_terms]))[:3]
    if minimize_lookup:
        api_keywords = _public_lookup_keywords([*api_keywords, original, cleaned], catalog_terms)
    local_only_terms = (
        _public_text_query_terms(original or cleaned)
        if minimize_lookup and not api_keywords and (original or cleaned) else None
    )
    if not api_keywords and not photo_search:
        api_keywords = [""]

    results: dict[str, list[dict]] = {}
    photo_results: dict[str, dict] = {}
    context_results: dict[str, dict] = {}
    available_sources: set[str] = set()
    errors: list[dict] = []
    totals: dict[str, int] = {}
    has_more = False
    name_keys = {(term, source): f"{source}:{index}" for index, term in enumerate(api_keywords) for source in SOURCES}
    positions = dict(name_positions or {})
    with ThreadPoolExecutor(max_workers=config.BROWSE_MAX_WORKERS) as executor:
        futures = {
            (False, term, source): executor.submit(search, source, term, number, rows)
            for (term, source), key in name_keys.items()
            if (number := positions.get(key, page)) > 0
        }
        if photo_search:
            photo_terms = original.split() + cleaned.split() + ai_terms
            if minimize_lookup:
                photo_terms = _public_lookup_keywords(photo_terms)
            recent = _recent_photo_pages(executor, photo_terms, photo_category, page, rows)
            for source in SOURCES:
                for (recent_source, day), job in recent.items():
                    if recent_source == source:
                        futures[True, day, source] = job
                # 최신 일자와 함께 전체 공개 목록도 이어서 볼 수 있다.
                futures[True, "", source] = executor.submit(search, source, "", page, rows)
        for (is_photo, term, source), future in futures.items():
            try:
                payload = future.result()
            except PoliceError as error:
                if not any(error_item["source"] == source for error_item in errors):
                    errors.append({"source": source, "code": error.code, "message": error.message})
                continue
            available_sources.add(source)
            if is_photo:
                for item in payload["items"]:
                    if item.get("imageUrl"):
                        photo_results.setdefault(item["id"], item)
                    # 설명이 구체적인 항목은 사진이 없어도 맥락 후보에 들어간다.
                    literal = (original or cleaned).lower()
                    if _term_matches(literal, _item_text(item)) or score_criteria(item, criteria)["hits"]:
                        context_results.setdefault(item["id"], item)
            else:
                results.setdefault(source, []).extend(payload["items"])
                totals[term] = max(totals.get(term, 0), payload["totalCount"])
                if name_positions is not None:
                    key = name_keys[term, source]
                    number = positions.get(key, page)
                    remaining = number * rows < payload["totalCount"]
                    if remaining and len(payload["items"]) < rows:
                        errors.append({"source": source, "code": "lostfound_short_page", "message": "공개 물품명 목록의 페이지 범위를 확인하지 못했어요."})
                    else:
                        positions[key] = number + 1 if remaining and number < config.LOSTFOUND_SEARCH_MAX_PAGES else 0
            # Each source and term paginates independently. The merged item count can
            # exceed an individual source's total even when it has more pages.
            has_more = has_more or page * rows < payload["totalCount"]

    merged: dict[str, dict] = {}
    for source in SOURCES:
        for item in results.get(source, []):
            merged.setdefault(item["id"], item)
    items = []
    for item in merged.values():
        if local_only_terms is not None and not _has_public_text_evidence(item, local_only_terms):
            continue
        match = score_criteria(item, criteria)
        base_score = _score(item, cleaned)
        item["matchScore"] = round(base_score + (0 if match["excluded"] else match["score"]), 2)
        item["aiMatch"] = {
            "hits": [] if match["excluded"] else match["hits"],
            "allInclude": bool(not match["excluded"] and match["allInclude"]),
        }
        items.append(item)
    items.sort(key=lambda item: item["id"])
    items.sort(key=lambda item: item["foundDate"], reverse=True)
    items.sort(key=lambda item: item["matchScore"], reverse=True)
    return {
        "query": cleaned,
        "apiKeywords": api_keywords,
        "matched": sum(1 for item in items if item["aiMatch"]["hits"]),
        "sources": [source for source in SOURCES if source in available_sources],
        "total": len(items) if local_only_terms is not None else max(totals.values(), default=0),
        "hasMore": has_more and page < config.LOSTFOUND_SEARCH_MAX_PAGES,
        "scanLimitReached": has_more and page >= config.LOSTFOUND_SEARCH_MAX_PAGES,
        "items": items,
        "photoItems": list(photo_results.values()),
        "contextItems": [item for item_id, item in context_results.items() if item_id not in merged],
        "errors": errors,
        **({"namePages": positions} if name_positions is not None else {}),
    }


def search_verified_name_lane(
    knowledge: "SearchKnowledge", subject: "ReviewedSubject", filters: dict, known_ids: set[str],
    *, outcomes: list[bool] | None = None,
) -> list[dict]:
    """One optional page per source, independent of the primary search cursor."""
    term = knowledge.take_name_lookup(subject)
    if not term:
        return []
    items = {}
    with ThreadPoolExecutor(max_workers=2) as executor:
        pending = [executor.submit(search, source, term, 1, 40) for source in SOURCES]
        for worker in pending:
            try:
                result = worker.result()
            except PoliceError:
                if outcomes is not None:
                    outcomes.append(False)
                continue
            if outcomes is not None:
                outcomes.append(True)
            for item in result["items"]:
                if item["id"] not in known_ids and metadata_pass(item, filters):
                    items.setdefault(item["id"], item)
    return list(items.values())


def search_in_period(
    keyword: str, page: int, rows: int, hints: dict | None, cursor: dict | None,
    *, original_query: str, photo_category: str, filters: dict | None, reference_category: str = "",
    include_reference_text: bool = False,
) -> dict:
    criteria = _normalize_criteria(hints)
    query = original_query or keyword
    period = search_period.resolve_period(filters, hints, query=query)
    keywords = criteria.get("apiKeywords", [])
    focused = search_intent.focused_item_query(query)
    lookup_keyword = keyword
    if focused != query:
        # Older clients can still send the container as an explicit name hint.
        # Rebuild the item-name lane from this request's approved public clues.
        query = focused
        keywords = search_intent.approved_public_terms(query)
        criteria = {**criteria, "apiKeywords": keywords}
        lookup_keyword = focused
    terms = _public_text_query_terms(query)
    preferred = search_period.category_priority(photo_category, " ".join(terms), keywords)
    photo_options = {"reference_category": reference_category} if reference_category else {}
    found_region = (filters or {}).get("region", "")
    # Unrecognized free text stays local; the date feed already supplies the broad candidate pool.
    # Public name APIs have no found-region parameter. Use the date/category
    # region stream and score its descriptions, including records without photos.
    catalog_terms = search_intent.public_catalog_terms(query)
    lookups = [] if found_region else _public_lookup_keywords(
        [*search_intent.approved_public_terms(query), *terms, *keywords, lookup_keyword], catalog_terms)
    brand = search_intent.catalog_brand(query)
    needs_label_check = bool(brand and brand[0] not in catalog_terms)

    def read_names(number: int, offsets: dict) -> dict:
        return search_all(lookups[0], number, rows, hints={**criteria, "apiKeywords": lookups},
                          minimize_lookup=True, name_positions=offsets,
                          **({"catalog_terms": catalog_terms} if catalog_terms else {}))

    def name_key(scope: str) -> str:
        return hashlib.sha256(json.dumps([scope, lookups, rows]).encode()).hexdigest()

    def name_position(key: str, window: dict, previous: dict | None) -> tuple[int, dict]:
        if previous and previous.get("nameScope") == key and previous.get("namePage") is not None:
            return previous["namePage"], previous.get("namePages") or {}
        # A saved date-only cursor has never read the new name stream.
        return (1 if previous or window.get("phase") else page), {}

    # Only start independent name pages after the active window and scope
    # have been resolved. Labels requiring corroboration still wait for dates.
    pending_names = None

    def start_names(scope: str, window: dict, previous: dict | None) -> None:
        nonlocal pending_names
        if not lookups or needs_label_check or window.get("phase") == "followup":
            return
        # Four date workers plus at most three approved terms per source.
        if config.BROWSE_MAX_WORKERS < 4 + 3 * len(SOURCES):
            return
        number, offsets = name_position(name_key(scope), window, previous)
        if number:
            pending_names = executor.submit(read_names, number, offsets)

    with ThreadPoolExecutor(max_workers=1) as executor:
        collected, cursor = _collect_period_windows(
            period, filters, preferred, cursor, query, **photo_options, spread_recent_day=True, on_scope=start_names,
        )
    period = {**period, **collected["coverage"]}
    if period.get("phase") == "followup":
        lookups = []
    next_cursor = dict(collected["periodCursor"])
    name_scope = name_key(next_cursor["scope"])
    if lookups and brand and needs_label_check:
        # A name-shaped token alone is insufficient. The Korean organization label
        # must also occur as a merchandise title in the official records we just read.
        # Bind this decision to the continuation so pages neither repeat nor change lanes.
        binding = json.dumps([name_scope, brand[0], query], ensure_ascii=False).encode()
        localized_scope = hmac.new(_PUBLIC_LABEL_CURSOR_KEY, binding, hashlib.sha256).hexdigest()
        previous_scope = (cursor or {}).get("nameScope", "")
        localized = hmac.compare_digest(str(previous_scope).encode(), localized_scope.encode()) if previous_scope else (
            _published_merchandise_label(brand[0], collected["bySource"]))
        if localized:
            catalog_terms = (brand[0], *catalog_terms)
            lookups = _public_lookup_keywords(lookups, catalog_terms)
            name_scope = localized_scope
    name_page, positions = name_position(name_scope, period, cursor)
    named = pending_names.result() if pending_names is not None else (
        read_names(name_page, positions) if lookups and name_page else {}
    )
    next_cursor["nameScope"] = name_scope
    next_positions = named.get("namePages", positions)
    if lookups and name_page:
        for index in range(len(lookups)):
            for source in SOURCES:
                next_positions.setdefault(f"{source}:{index}", name_page)
    next_name_page = min((number for number in next_positions.values() if number > 0), default=0)
    next_cursor["namePage"] = next_name_page
    next_cursor["namePages"] = next_positions
    # Query evidence belongs to this request, even when source rows are reused.
    named_items = [dict(item) for item in named.get("items", [])]
    pool = {item["id"]: dict(item) for rows in collected["bySource"].values() for item in rows}
    if found_region:
        for item_id, item in list(pool.items()):
            reported = next((region for region in lostfound_codes.REGION_CODES
                             if str(item.get("foundPlace") or "").strip().startswith(region)), "")
            if reported and reported != found_region:
                del pool[item_id]
                continue
            # This value comes from the documented found-region endpoint, not
            # the custody office. The exact foundPlace may still be missing.
            item["foundRegion"] = found_region
    if search_intent.clues_for(query):
        for item in [*named_items, *pool.values()]:
            evidence = search_intent.text_evidence(query, item)
            item["searchEvidence"] = evidence
            item["searchContextScore"] = search_intent.public_context_score(evidence)

    # The default date window bounds the broad feed. The name endpoint can
    # return older, directly relevant records when the user gave no date.
    unrestricted_names = period["basis"] == "default"
    name_filters = filters if unrestricted_names else {**(filters or {}), **period}
    lexical = [item for item in named_items if metadata_pass(item, name_filters) and has_period_text_evidence(item, terms)]
    lexical_ids = {item["id"] for item in lexical}
    priority = set(collected["photoPriority"])
    ordered = sorted(pool.values(), key=lambda item: (
        item["id"] in priority,
        text_signal_score(item, criteria, query),
        item["foundDate"],
    ), reverse=True)
    photos = order_period_photos(ordered, collected["photoPriority"], criteria, query)
    reference_params = lostfound_codes.category_params(reference_category) if not query else {}
    context = [
        item for item in ordered if item["id"] not in lexical_ids
        and (has_period_text_evidence(item, terms) or reference_params and lostfound_codes.category_params(
            str(item.get("category") or ""),
        ).get("PRDT_CL_CD_01") == reference_params["PRDT_CL_CD_01"])
    ]
    # Reference searches score these descriptions in the browser using photo evidence.
    # Reuse the public pages already collected for the visual search.
    reference_text = []
    if include_reference_text:
        existing = lexical_ids | {item["id"] for item in context}
        reference_text = [
            item for item in ordered if item["id"] not in existing and not item.get("imageUrl")
            and (item.get("name") or item.get("subject") or item.get("notes"))
        ]
    errors = [*collected["errors"], *named.get("errors", [])]
    collected["errors"] = errors
    if unrestricted_names and named.get("sources"):
        collected["coverage"]["unrestrictedNameLookup"] = True
    collected["hasMore"] = collected["hasMore"] or bool(next_cursor["namePage"])
    collected["periodCursor"] = next_cursor
    _finish_period_window(collected)
    return {
        "query": keyword, "apiKeywords": named.get("apiKeywords", []), "matched": named.get("matched", 0),
        "sources": [source for source in SOURCES if source in collected["sources"] or source in named.get("sources", [])],
        "items": lexical, "photoItems": photos, "contextItems": context, "errors": errors,
        "referenceTextItems": reference_text,
        "periodRows": collected.get("periodRows"),
        "total": len(lexical) + len(context), "hasMore": collected["hasMore"],
        "scanLimitReached": not collected["coverage"]["complete"] or bool(named.get("scanLimitReached")),
        "coverage": collected["coverage"], "periodCursor": next_cursor,
    }


def detail(source: str, atc_id: str, fd_sn: str) -> dict:
    if source not in DETAIL_PATHS:
        raise PoliceError("lostfound_invalid_source", "유실물 검색 대상을 확인해 주세요.")
    if not ATC_ID_PATTERN.fullmatch(atc_id):
        raise PoliceError("lostfound_invalid_id", "관리번호를 확인해 주세요.")
    if not re.fullmatch(r"\d{1,3}", fd_sn) or not 1 <= int(fd_sn) <= 999:
        raise PoliceError("lostfound_invalid_id", "습득순번을 확인해 주세요.")
    root = _request(
        DETAIL_PATHS[source],
        {"ATC_ID": atc_id, "FD_SN": fd_sn},
    )
    nodes = list(root.iter("item"))
    if not nodes:
        raise PoliceError("lostfound_not_found", "해당 습득물 정보를 찾지 못했어요.")
    row = _normalize(source, nodes[0])
    row["detailLoaded"] = True
    return row
