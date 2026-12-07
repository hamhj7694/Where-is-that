"""Serve the built search UI with fixed public metadata. No public API key required."""
import argparse
from base64 import b64encode
from datetime import date
from functools import partial
import json
from pathlib import Path
import sys
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from app import ai_api, lostfound_codes, police_api, reference_categories, search_period
from app.schemas import FoundItem, LostFoundSearchRequest, LostFoundSearchResponse


def serve(site: Path, port: int, models: Path | None = None, records_path: Path | None = None) -> None:
    records = json.loads((records_path or BACKEND / "audit/storage_relation_records.json").read_text(encoding="utf-8"))
    samples = BACKEND.parent / "파이프라인" / "images"
    photos = {}
    rows = []
    for i, record in enumerate(records):
        row = dict(record)
        sample = row.pop("qaImage", None)
        if sample is not None:
            if sample not in {"wallet.jpg", "bag.jpg", "card.jpg"}:
                raise ValueError("Unknown evaluation photograph")
            url = f"http://127.0.0.1:{port}/qa-photos/{sample}"
            row["imageUrl"] = url
            photos[url] = samples / sample
        rows.append(FoundItem(**row, id=f"{row['source']}:QA{i}:1", atcId=f"QA{i}", fdSn="1").model_dump())
    app = FastAPI()
    app.post("/api/ai/search/prepare-local")(ai_api.prepare_public_text)
    app.post("/api/ai/search/rank-context-local")(ai_api.rank_public_context)
    app.post("/api/ai/search/rerank-descriptions-local")(ai_api.rerank_public_descriptions)
    app.get("/api/lostfound/reference-categories")(reference_categories.category_catalog)
    if models:
        app.mount("/local-models", StaticFiles(directory=models))
    if photos:
        @app.get("/qa-photos/{filename}")
        def photograph(filename: str):
            file = photos.get(f"http://127.0.0.1:{port}/qa-photos/{filename}")
            if file is None:
                raise HTTPException(404)
            return FileResponse(file)

        @app.post("/api/lostfound/photos/local-thumbnails")
        def thumbnails(body: dict):
            return {"photos": {
                url: "data:image/jpeg;base64," + b64encode(photos[url].read_bytes()).decode("ascii")
                for url in body.get("urls", []) if url in photos
            }}

    def page(items, number, size):
        start = (number - 1) * size
        return {"items": items[start:start + size], "totalCount": len(items), "pageRows": size, "pageNumber": number}

    def by_name(source, name, number, size):
        return page([r for r in rows if r["source"] == source and name in r["name"]], number, size)

    def by_period(source, params, number):
        items = []
        for row in rows:
            day = row["foundDate"].replace("-", "")
            codes = lostfound_codes.category_params(row["category"])
            if row["source"] == source and params["START_YMD"] <= day <= params["END_YMD"] and all(
                codes.get(k) == val for k, val in params.items() if k.startswith("PRDT_CL_CD")
            ):
                items.append(row)
        return page(items, number, police_api.PERIOD_PAGE_ROWS)

    @app.post("/api/lostfound/search", response_model=LostFoundSearchResponse)
    def search(body: LostFoundSearchRequest):
        return police_api.search_in_period(
            body.keyword, body.page, body.rows, body.hints, body.periodCursor.model_dump() if body.periodCursor else None,
            original_query=body.originalQuery, photo_category=body.photoCategory,
            filters={"from": body.fromDate, "to": body.toDate},
            reference_category=body.referenceCategory, include_reference_text=body.photoSearch and body.includeReferenceText,
        )

    @app.get("/api/auth/me")
    def me():
        return {"user": None}

    for name in ("assets", "fonts", "brand", "images"):
        app.mount("/" + name, StaticFiles(directory=site / name))

    @app.get("/{path:path}")
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404)
        return FileResponse(site / "index.html")

    period_at_capture = partial(search_period.resolve_period, today=date(2026, 12, 7))
    with (patch.object(police_api, "search", by_name),
          patch.object(police_api, "_cached_period_page", by_period),
          patch.object(search_period, "resolve_period", period_at_capture)):
        uvicorn.run(app, host="127.0.0.1", port=port, access_log=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, type=Path)
    parser.add_argument("--port", default=5232, type=int)
    parser.add_argument("--local-models", type=Path, help="Serve installed browser model files for reference-photo searches.")
    parser.add_argument("--records", type=Path, help="Use an alternate fixed set of public-format evaluation records.")
    args = parser.parse_args()
    serve(args.site.resolve(), args.port, args.local_models, args.records)
