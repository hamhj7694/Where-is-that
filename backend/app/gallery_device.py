"""Same-device gallery inference. Served directly on a fixed loopback socket."""

import os
from threading import Lock
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

HOST = "127.0.0.1"
PORT = 5181
WEB_ORIGIN = "http://127.0.0.1:5179"
PROTOCOL = "dasichatda-device-gallery-v1"
FORWARDED = {"forwarded", "via", "x-real-ip", "x-original-host"}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(CORSMiddleware, allow_origins=[WEB_ORIGIN], allow_methods=["GET", "POST"],
                   allow_headers=["Content-Type", "X-Dasichatda-Device"])


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, __: RequestValidationError):
    # Do not echo body fields (they can contain personal text or images).
    return JSONResponse(status_code=422, content={"message": "기기 내 검색 입력을 확인해 주세요."})


def require_direct_device(request: Request) -> None:
    headers = request.headers
    if (
        not request.client or request.client.host != HOST or tuple(request.scope.get("server") or ()) != (HOST, PORT)
        or headers.get("host") != f"{HOST}:{PORT}" or headers.get("origin") != WEB_ORIGIN
        or any(name in FORWARDED or name.startswith("x-forwarded-") for name in headers)
        or headers.get("x-dasichatda-device") != PROTOCOL
        or os.environ.get("DASICHATDA_DEVICE_PROCESS") != "1"
    ):
        raise HTTPException(403, detail={"message": "이 기기에 직접 연결된 사진 분석을 확인하지 못했어요."})


from . import gallery_rank, local_reference_rank, reference_categories, reference_ocr  # noqa: E402
from .ai_pipeline import AiPipelineError  # noqa: E402
from .ai_schemas import AiGalleryIntentRequest, AiGalleryRankRequest, GalleryThumbnail  # noqa: E402


# A running process holds a single loaded checkpoint. A restart can replace it
# even when a configured weights file keeps the same name.
RANK_REVISION = f"device-clip-v1:{uuid4().hex}"
_REFERENCE_BATCH_LOCK = Lock()


@app.get("/v1/status", dependencies=[Depends(require_direct_device)])
def device_status():
    return JSONResponse(content={"service": PROTOCOL, "rankRevision": RANK_REVISION}, headers={"Cache-Control": "no-store"})


@app.get("/v1/lost-reference-status", dependencies=[Depends(require_direct_device)])
def lost_reference_status():
    return JSONResponse(content={"service": PROTOCOL, "rankRevision": RANK_REVISION, "lostReferenceSearch": True},
                        headers={"Cache-Control": "no-store"})


@app.post("/v1/gallery-intent", dependencies=[Depends(require_direct_device)])
def prepare_gallery(payload: AiGalleryIntentRequest):
    return gallery_rank.gallery_search_prompts(payload.query)


@app.post("/v1/gallery-local", dependencies=[Depends(require_direct_device)])
def rank_gallery(payload: AiGalleryRankRequest):
    try:
        return {**gallery_rank.rank_gallery_batch(payload), "rankRevision": RANK_REVISION}
    except AiPipelineError as error:
        raise HTTPException(error.status_code, detail={"message": error.message}) from None


class LocalReferenceCategoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    references: list[GalleryThumbnail] = Field(min_length=1, max_length=6)


@app.post("/v1/lost-reference-category", dependencies=[Depends(require_direct_device)])
def classify_lost_reference(payload: LocalReferenceCategoryRequest):
    try:
        category = reference_categories.infer_reference_category(payload.references)
    except AiPipelineError as error:
        raise HTTPException(error.status_code, detail={"message": error.message}) from None
    return JSONResponse(content={"category": category, "rankRevision": RANK_REVISION},
                        headers={"Cache-Control": "no-store"})


class LocalReferenceOcrRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    photo: GalleryThumbnail


@app.post("/v1/lost-reference-ocr", dependencies=[Depends(require_direct_device)])
def ocr_lost_reference(payload: LocalReferenceOcrRequest):
    try:
        lines = reference_ocr.read_reference_lines(payload.photo)
    except AiPipelineError as error:
        raise HTTPException(error.status_code, detail={"message": error.message}) from None
    return JSONResponse(content={"lines": lines}, headers={"Cache-Control": "no-store"})


@app.post("/v1/lost-reference-local", dependencies=[Depends(require_direct_device)])
def rank_lost_reference(payload: local_reference_rank.LocalReferenceRequest):
    if not _REFERENCE_BATCH_LOCK.acquire(blocking=False):
        raise HTTPException(429, detail={"message": "이 기기의 사진 비교가 진행 중이에요. 잠시 뒤 다시 시도해 주세요."})
    try:
        results = local_reference_rank.rank_reference_batch(payload)
        return JSONResponse(content={"rankRevision": RANK_REVISION, "results": results}, headers={"Cache-Control": "no-store"})
    except AiPipelineError as error:
        raise HTTPException(error.status_code, detail={"message": error.message}) from None
    finally:
        _REFERENCE_BATCH_LOCK.release()


if __name__ == "__main__":
    import uvicorn

    os.environ["DASICHATDA_DEVICE_PROCESS"] = "1"
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    uvicorn.run(app, host=HOST, port=PORT, proxy_headers=False, access_log=False)
