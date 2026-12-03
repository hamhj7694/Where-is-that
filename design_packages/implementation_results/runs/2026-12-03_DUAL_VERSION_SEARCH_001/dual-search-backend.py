"""Run each checkout's real API against the same small, fixed QA catalogue."""

import base64
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from io import BytesIO
import json
import os
from pathlib import Path
import socket
import sys
from time import sleep
from urllib.parse import urlsplit

import uvicorn
from fastapi.responses import FileResponse
from PIL import Image, ImageOps

backend, photos, data = map(Path, sys.argv[1:4])
port, web_port = map(int, sys.argv[4:6])
late_photo_case = "--late-photo" in sys.argv
origin = f"http://127.0.0.1:{web_port}"
for key in tuple(os.environ):
    if key.startswith(("GEUGEO_", "POLICE_", "KAKAO_", "OPENAI_")):
        del os.environ[key]
os.environ.update(
    GEUGEO_DATA_DIR=str(data), GEUGEO_ALLOWED_ORIGINS=origin,
    HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", PYTHONDONTWRITEBYTECODE="1",
)
if len(sys.argv) > 6:
    os.environ["GEUGEO_YOLOE_MODEL"] = sys.argv[6]
sys.path.insert(0, str(backend))

original_connect = socket.socket.connect


def loopback_only(conn, address):
    if isinstance(address, tuple) and address[0] not in {"127.0.0.1", "::1"}:
        raise OSError("External network is disabled for this QA run")
    return original_connect(conn, address)


socket.socket.connect = loopback_only

from app import ai_pipeline, config, police_api, public_photo_api
from app.main import app

config.POLICE_SERVICE_KEY = "isolated-fixture"
config.WEB_REFERENCE_ENABLED = False
today = datetime.now(timezone(timedelta(hours=9))).date()
cases = (
    ("접이식 검정 우산 (검수 정답)", "기타물품 > 기타", "블랙(검정)", "umbrella-closed.jpg"),
    ("남색 접이식 우산 (검수 비교)", "기타물품 > 기타", "남색(남색)", "umbrella-navy.jpg"),
    ("검정색 배낭 (검수 비교)", "가방 > 기타가방", "블랙(검정)", "bag-plain.jpg"),
    ("이어폰 케이스 (검수 비교)", "전자기기 > 기타", "", None),
)
catalogue = []
for index, (name, category, color, photo) in enumerate(cases, 1):
    atc = f"F202612030001{index:03}"
    catalogue.append({
        "id": f"police:{atc}:1", "atcId": atc, "fdSn": "1", "source": "police",
        "name": name, "subject": name, "category": category, "color": color, "notes": "",
        "foundDate": (today - timedelta(days=index)).isoformat(),
        "imageUrl": f"{origin}/api/qa/photos/{photo}" if photo else None,
    })
allowed_photos = {photo for _, _, _, photo in cases if photo}
if late_photo_case:
    early_photos = [
        {
            **catalogue[2], "id": f"police:F202612030002{index:03}:1",
            "atcId": f"F202612030002{index:03}",
            "imageUrl": f"{origin}/api/qa/photos/bag-plain.jpg?earlier={index}",
        }
        for index in range(100)
    ]
    catalogue = [*early_photos, *catalogue]


def search(source, term, page, rows):
    selected = [item for item in catalogue if source == "police" and term in item["name"]]
    return select(selected, page, rows)


def select(items, page, rows):
    start = (page - 1) * rows
    return {"items": [item.copy() for item in items[start:start + rows]], "totalCount": len(items)}


def filtered(source, params, page, rows):
    def matches(item):
        dated = item["foundDate"].replace("-", "")
        return params.get("START_YMD", "") <= dated <= params.get("END_YMD", "99999999")
    return select([item for item in catalogue if source == "police" and matches(item)], page, rows)


def dated(source, params, page):
    if late_photo_case and source == "police" and page == 2:
        sleep(0.45)
    return filtered(source, params, page, police_api.PERIOD_PAGE_ROWS)


def detail(source, atc, fd_sn):
    return next(row.copy() for row in catalogue if (row["source"], row["atcId"], row["fdSn"]) == (source, atc, fd_sn))


def file_for(url):
    parsed = urlsplit(url)
    name = parsed.path.rsplit("/", 1)[-1]
    return photos / name if parsed.netloc == urlsplit(origin).netloc and name in allowed_photos else None


@lru_cache(maxsize=8)
def thumbnail(url):
    file = file_for(url)
    if not file or not file.is_file():
        return None
    with Image.open(file) as original:
        image = ImageOps.exif_transpose(original).convert("RGB")
        image.thumbnail((448, 448), Image.Resampling.LANCZOS)
        buffer = BytesIO()
        image.save(buffer, format="JPEG", quality=86)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def public_thumbnail(url, **options):
    if late_photo_case:
        if "earlier=" in url:
            sleep(0.5)
        print(json.dumps({"photo": urlsplit(url).path.rsplit("/", 1)[-1], "early": "earlier=" in url}), flush=True)
    result = thumbnail(url)
    return result, None if result else "missing"


police_api.search = search
police_api.search_filtered = filtered
police_api._cached_period_page = dated
police_api.detail = detail
ai_pipeline._fetch_public_image = thumbnail
if hasattr(public_photo_api, "read_public_thumbnail"):
    public_photo_api.read_public_thumbnail = public_thumbnail


@app.get("/api/qa/photos/{name}")
def qa_photo(name: str):
    if name not in allowed_photos:
        from fastapi import HTTPException
        raise HTTPException(status_code=404)
    return FileResponse(photos / name, media_type="image/jpeg")


@app.middleware("http")
async def trace(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith(("/api/ai/", "/api/lostfound/")):
        print(json.dumps({"path": request.url.path, "status": response.status_code}), flush=True)
    return response


uvicorn.run(app, host="127.0.0.1", port=port, access_log=False, proxy_headers=False)
