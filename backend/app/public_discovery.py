"""Small, anonymous public collection. No account data or images are copied."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import re
from threading import Lock
import time

from fastapi import APIRouter, HTTPException

from . import config, police_api
from .search_period import KST

router = APIRouter(prefix="/api/discovery")
ENABLED = config._bool_env("DASICHATDA_DISCOVERY_ENABLED", False)
REFRESH_SECONDS = 900
MAX_STALE_SECONDS = 86400
TYPES = ("우산", "가방", "지갑", "생활용품", "도서", "열쇠", "의류")
COLORS = {"검정", "검은색", "회색", "남색", "파랑", "흰색", "빨강", "노랑", "갈색", "초록"}
_cache: dict | None = None
_cached_at = 0.0
_retry_at = 0.0
_lock = Lock()


def build_public_items(rows: list[dict], today: date) -> list[dict]:
    oldest = today - timedelta(days=6)
    items: dict[str, dict] = {}
    for row in rows:
        source, atc_id, serial = (str(row.get(field) or "") for field in ("source", "atcId", "fdSn"))
        if source not in ("police", "portal") or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", atc_id) or not re.fullmatch(r"\d{1,8}", serial):
            continue
        try:
            found = date.fromisoformat(str(row.get("foundDate") or ""))
        except ValueError:
            continue
        if not oldest <= found <= today:
            continue
        text = " ".join(str(row.get(field) or "") for field in ("category", "name", "subject"))
        if re.search(r"신분증|여권|카드|면허증|휴대폰|휴대전화|전자기기|개인정보", text):
            continue
        status = str(row.get("status") or "")
        if status and ("보관" not in status or re.search(r"종료|완료|기간 만료", status)):
            continue
        category = next((label for label in TYPES if label in text), "")
        if not category:
            continue
        color = str(row.get("color") or "").split("(")[0].strip()
        color = color if color in COLORS else ""
        custody = str(row.get("orgName") or row.get("storagePlace") or "").strip()
        if not re.fullmatch(r"[가-힣A-Za-z0-9 ·_.()\-]{1,56}", custody) or re.search(r"\d{5,}", custody):
            custody = ""
        identity = f"{source}:{atc_id}:{serial}"
        items.setdefault(identity, {
            "id": identity, "source": source, "atcId": atc_id, "fdSn": serial,
            "title": f"{color} {category}".strip(), "category": category,
            "color": color, "foundAt": found.isoformat(), "custodyName": custody,
            "photoStatus": "withheld" if row.get("imageUrl") else "no_photo",
        })
    return sorted(items.values(), key=lambda item: (item["foundAt"], item["id"]), reverse=True)[:12]


def _stale(now: float) -> dict:
    if _cache is not None and now - _cached_at < MAX_STALE_SECONDS:
        return {**_cache, "stale": True}
    raise HTTPException(status_code=503, detail="공개 목록에 연결하지 못했어요.")


@router.get("/public")
def public_discovery() -> dict:
    global _cache, _cached_at, _retry_at
    if not ENABLED:
        raise HTTPException(status_code=404, detail="공개 발견 기능을 사용할 수 없어요.")
    now = time.monotonic()
    if _cache is not None and now - _cached_at < REFRESH_SECONDS:
        return _cache
    if now < _retry_at or not _lock.acquire(blocking=False):
        return _stale(now)
    try:
        if not police_api.configured():
            return _stale(now)
        try:
            result = police_api.search_all("", page=1, rows=40, allow_empty=True)
        except police_api.PoliceError:
            _retry_at = time.monotonic() + 60
            return _stale(now)
        if not result.get("sources"):
            _retry_at = time.monotonic() + 60
            return _stale(now)
        _cache = {
            "items": build_public_items(result["items"], datetime.now(KST).date()),
            "fetchedAt": datetime.now(timezone.utc).isoformat(),
            "freshnessBasis": "foundAt",
            "partial": bool(result.get("errors")),
            "stale": False,
        }
        _cached_at = time.monotonic()
        return _cache
    finally:
        _lock.release()
