"""Loopback-only UI timing replay. Metadata, pagination and scores are controlled."""
import argparse
import asyncio
import sys
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

backend = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(backend))
from app import ai_api
from app.schemas import FoundItem, LostFoundSearchResponse

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--port", type=int, default=5233)
parser.add_argument("--site", required=True, type=Path)
args = parser.parse_args()
port = args.port
site = args.site.resolve()
app = FastAPI()
@app.post("/api/ai/search/prepare-local")
def prepare(request: ai_api.PublicTextInput):
    plan = ai_api.prepare_public_text(request)
    # This replay provides its own controlled server score endpoint below.
    plan.intent["publicClipAvailable"] = True
    return plan

app.post("/api/ai/search/rank-context-local")(ai_api.rank_public_context)

@app.get("/api/auth/me")
def me():
    return {"user": None}

@app.post("/api/lostfound/search", response_model=LostFoundSearchResponse)
async def search(body: dict):
    second = bool(body.get("periodCursor")) or body.get("page", 1) > 1
    if second:
        await asyncio.sleep(7)
    rows = [FoundItem(id=f"police:QA{i}:1", source="police", atcId=f"QA{i}", fdSn="1",
              name=f"검정 가죽 지갑 {i}", subject="검정 지갑", notes="검정 가죽 재질의 지갑",
              category="지갑 > 기타 지갑", color="블랙(검정)", foundDate="2026-12-05",
              imageUrl=f"http://127.0.0.1:{port}/images/wallet.jpg?id={i}", matchScore=92, matchTier=1
            ).model_dump() for i in (range(2, 7) if second else [1])]
    return {"query": body.get("keyword", ""), "items": rows, "photoItems": rows, "contextItems": rows,
            "sources":["police"], "total":6, "matched":len(rows), "periodRows":len(rows),
            "hasMore":not second, "periodCursor":None if second else {"scope":"a"*64,"pages":{"broad:police:0":1}}}

@app.post("/api/ai/vision/match-public-local")
def score(body: dict):
    return {"source":"vision-model", "results":[{"id":item["id"],"basis":"photo","imageSimilarity":86,
             "reason":"고정 응답을 사용한 화면 검수"} for item in body["candidates"]]}

for folder in ("assets","fonts","images","brand"):
    app.mount("/"+folder, StaticFiles(directory=site/folder))

@app.get("/{path:path}")
def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404)
    return FileResponse(site/"index.html")

uvicorn.run(app,host="127.0.0.1",port=port,access_log=False)
