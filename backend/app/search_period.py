from __future__ import annotations

import calendar
import re
from datetime import date, datetime, timedelta, timezone

from . import lostfound_codes

KST = timezone(timedelta(hours=9))
DEFAULT_MONTHS = 2
MAX_MONTHS = 6
LOSS_DATE_BUFFER_DAYS = 10


def _shift_months(value: date, months: int) -> date:
    year, month = divmod(value.year * 12 + value.month - 1 + months, 12)
    if year < 1:
        return date.min
    if year > date.max.year:
        return date.max
    day = min(value.day, calendar.monthrange(year, month + 1)[1])
    return date(year, month + 1, day)


def _iso_date(value: object) -> date | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


_ABSOLUTE_DAY = re.compile(
    r"(?<!\d)(\d{4})\s*(?:년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일|[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})(?!\d))"
)
_ABSOLUTE_MONTH = re.compile(r"(?<!\d)(\d{4})\s*년\s*(\d{1,2})\s*월(?!\s*\d{1,2}\s*일)")
_RELATIVE_WEEK = re.compile(r"(지난|저번|이번)\s*주(?![가-힣]?(?:제|문))")
_RELATIVE_MONTH = re.compile(r"(지난|저번|이번)\s*달")
_AGO = re.compile(r"(?:약\s*)?(\d{1,2}|한|두|세|네|일|이|삼)\s*(개월|달|주일|주|일)\s*(쯤\s*)?전")
_RELATIVE_DAY = re.compile(r"그저께|그제|어제|오늘|금일")
_DATE_PATTERNS = (_ABSOLUTE_DAY, _ABSOLUTE_MONTH, _RELATIVE_WEEK, _RELATIVE_MONTH, _AGO, _RELATIVE_DAY)
_AMOUNTS = {"한": 1, "두": 2, "세": 3, "네": 4, "일": 1, "이": 2, "삼": 3}


def time_expression_spans(query: str) -> tuple[tuple[int, int], ...]:
    return tuple(match.span() for pattern in _DATE_PATTERNS for match in pattern.finditer(query))


def without_time_expression(query: str) -> str:
    for pattern in _DATE_PATTERNS:
        query = pattern.sub(" ", query)
    return " ".join(query.split())


def _month_end(value: date) -> date:
    return value.replace(day=calendar.monthrange(value.year, value.month)[1])


def _query_dates(query: str, current: date) -> tuple[date, date, str] | None:
    days = []
    for match in _ABSOLUTE_DAY.finditer(query):
        year, month, day, numeric_month, numeric_day = match.groups()
        try:
            days.append(date(int(year), int(month or numeric_month), int(day or numeric_day)))
        except ValueError:
            continue
    if days:
        return min(days), max(days), "day"
    if match := _ABSOLUTE_MONTH.search(query):
        try:
            first = date(int(match[1]), int(match[2]), 1)
            return first, _month_end(first), "month"
        except ValueError:
            pass
    if match := _RELATIVE_WEEK.search(query):
        monday = current - timedelta(days=current.weekday() + (0 if match[1] == "이번" else 7))
        return monday, monday + timedelta(days=6), "week"
    if match := _RELATIVE_MONTH.search(query):
        first = _shift_months(current.replace(day=1), 0 if match[1] == "이번" else -1)
        return first, _month_end(first), "month"
    if match := _AGO.search(query):
        amount = _AMOUNTS.get(match[1], int(match[1]) if match[1].isdigit() else 0)
        unit = match[2]
        if unit in {"달", "개월"}:
            anchor = _shift_months(current, -amount)
        else:
            elapsed = amount * (7 if unit in {"주", "주일"} else 1)
            anchor = current - timedelta(days=min(elapsed, (current - date.min).days))
        return anchor, anchor, "day"
    relative = {"그저께": 2, "그제": 2, "어제": 1, "오늘": 0, "금일": 0}
    days = [current - timedelta(days=relative[word]) for word in _RELATIVE_DAY.findall(query)]
    if days:
        return min(days), max(days), "day"
    return None


def _priority_period(parsed: tuple[date, date, str], current: date) -> dict:
    start, end, precision = parsed
    if precision == "month":
        start = _shift_months(start, -1)
        end = _month_end(_shift_months(end, 2))
    start, end = min(start, current), min(end, current)
    latest = _shift_months(start, MAX_MONTHS)
    end = min(end, latest)
    return {
        "from": start.isoformat(), "to": end.isoformat(), "basis": "inferred",
        "priorityFrom": start.isoformat(), "priorityTo": end.isoformat(),
        "followupThrough": current.isoformat(), "clipped": end == latest and parsed[1] > latest,
    }


def continuation_period(priority: dict, window: int) -> dict | None:
    if window == 0:
        return priority
    first = date.fromisoformat(priority["priorityTo"]) + timedelta(days=1)
    limit = date.fromisoformat(priority["followupThrough"])
    start = _shift_months(first, (window - 1) * DEFAULT_MONTHS)
    if start > limit:
        return None
    stop = _shift_months(first, window * DEFAULT_MONTHS)
    end = min(limit, stop - timedelta(days=1))
    return {**priority, "from": start.isoformat(), "to": end.isoformat(), "clipped": False}


def resolve_period(filters: dict | None, hints: dict | None, today: date | None = None, *, query: str = "") -> dict:
    current = today or datetime.now(KST).date()
    filters = filters or {}
    hints = hints or {}
    explicit = (_iso_date(filters.get("from")), _iso_date(filters.get("to")))
    inferred = (_iso_date(hints.get("fromDate")), _iso_date(hints.get("toDate")))
    if query:
        parsed = _query_dates(query, current)
        if parsed and not any(explicit):
            return _priority_period(parsed, current)
        if not parsed and not re.search(r"(지난|이번|저번|최근|며칠|얼마|오래|그저께|그제|\d\s*(?:년|월|일|주|달)|(?:한|두|세|몇)\s*(?:달|주|개월))", query):
            inferred = (None, None)
    source = "explicit" if any(explicit) else "inferred" if any(inferred) else "default"
    start, end = explicit if source == "explicit" else inferred
    if start and end and start > end:
        start, end = end, start
    if source == "inferred":
        anchor = min(start or end or current, current)
        buffer = min(LOSS_DATE_BUFFER_DAYS, (anchor - date.min).days)
        start = anchor - timedelta(days=buffer)
        # 오래된 분실일은 검색 범위에 남기고, 그 시점부터 가능한 최신 습득일까지 확인한다.
        latest = _shift_months(start, MAX_MONTHS)
        return {
            "from": start.isoformat(),
            "to": min(current, latest).isoformat(),
            "basis": source,
            "clipped": latest < current,
            "dateBufferDays": buffer,
        }
    end = min(end or current, current)
    start = min(start or _shift_months(end, -DEFAULT_MONTHS), end)
    earliest = _shift_months(end, -MAX_MONTHS)
    return {
        "from": max(start, earliest).isoformat(),
        "to": end.isoformat(),
        "basis": source,
        "clipped": start < earliest,
    }


def category_priority(hint: object, query: str, keywords: list[str]) -> dict[str, str]:
    # 모델 분류와 원문의 마지막 품목어는 별도 조회의 우선순위로만 쓴다.
    if isinstance(hint, str) and (params := lostfound_codes.category_params(hint)):
        return params
    for word in [*reversed(re.findall(r"[가-힣A-Za-z0-9]+", query)), *reversed(keywords)]:
        if params := lostfound_codes.category_params(word):
            return params
    return {}
