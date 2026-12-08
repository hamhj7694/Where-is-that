"""Serve a controlled browser replay with six records and the locally installed model."""
import argparse
from pathlib import Path
import os
import sys

import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("port", type=int, choices=(5237, 5238), help="5237 baseline, 5238 local target graph")
port = parser.parse_args().port
os.environ["GEUGEO_LOCAL_TARGET_GRAPH"] = str(int(port == 5238))
from app import ai_api, search_intent
from app.schemas import FoundItem

app = FastAPI()
app.include_router(ai_api.router)
counts = {"list": 0, "modelRoute": 0}

@app.middleware("http")
async def measured(request, call_next):
    if request.url.path == "/api/ai/search/refine-target-local":
        counts["modelRoute"] += 1
    return await call_next(request)

@app.get("/qa-counts")
def measured_counts():
    return counts

@app.get("/api/auth/me")
def auth():
    return {"user": None}

@app.post("/api/lostfound/search")
def candidates(body: dict):
    counts["list"] += 1
    items = []
    for i, name in enumerate(("열쇠", "시계", "열쇠", "시계", "열쇠", "시계")):
        row = FoundItem(id=f"police:F202611300000000{i}:1", source="police", atcId=f"F202611300000000{i}",
                        fdSn="1", name=name, category=name, foundDate="2026-11-30").model_dump()
        evidence = search_intent.text_evidence(body["originalQuery"], row)
        items.append(dict(row, searchEvidence=evidence, searchContextScore=search_intent.public_context_score(evidence)))
    return dict(items=items, contextItems=items, photoItems=[], periodRows=6, total=6, errors=[], hasMore=False)

@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
def missing(path: str):
    return JSONResponse({}, status_code=404)

dist = ROOT / "frontend/dist"
for prefix in ("assets", "brand", "fonts", "images"):
    app.mount("/" + prefix, StaticFiles(directory=dist / prefix))

@app.get("/{path:path}")
def page(path: str):
    return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})

uvicorn.run(app, host="127.0.0.1", port=port, access_log=False)
