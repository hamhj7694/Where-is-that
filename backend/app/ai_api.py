import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import description_reranker, local_vision, name_terms, police_api, public_knowledge_api, search_intent, search_period, web_reference
from . import config, local_target_graph
from .ai_pipeline import (
    AiPipelineError,
    match_visual_features,
    prepare_search,
    rank_candidates,
    rank_context_candidates,
    status_payload,
)
from .ai_schemas import (
    AiChannelPlan, AiContextCandidate, AiContextRankRequest, AiContextRankedCandidate, AiFilters, AiRankRequest,
    AiSearchCriteria, AiSearchPlan, AiSearchRequest, AiVisualMatchCandidate, AiVisualMatchRequest,
)

router = APIRouter(prefix="/api/ai", tags=["AI search"])


def _http_error(error: AiPipelineError) -> HTTPException:
    return HTTPException(status_code=error.status_code, detail={"code": error.code, "message": error.message})


def require_external_policy() -> None:
    # A browser flag is not a verified provider agreement or separate consent.
    raise HTTPException(403, detail={"code": "external_search_disabled", "message": "외부 AI 검색은 현재 사용하지 않아요."})


@router.post("/vision/gallery-intent")
@router.post("/vision/gallery-local")
def reject_proxy_gallery() -> None:
    raise HTTPException(403, detail={
        "code": "local_gallery_required", "message": "갤러리 사진 분석은 이 기기에 직접 연결해야 해요.",
    })


def _context_terms(query: str) -> list[str]:
    words = re.findall(r"[가-힣A-Za-z][가-힣A-Za-z0-9-]+", query)
    return list(dict.fromkeys(name_terms.person_name(word) or word for word in words))[:8]


class PublicTextInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(min_length=1, max_length=300)
    filters: AiFilters = Field(default_factory=AiFilters)


@router.post("/search/prepare-local")
def prepare_public_text(request: PublicTextInput) -> AiSearchPlan:
    query = request.query.strip()
    if not query:
        raise HTTPException(422, detail={"message": "물건의 특징을 글로 적어 주세요."})
    focused = search_intent.focused_item_query(query)
    terms = _context_terms(search_period.without_time_expression(focused))
    # Keep free text and unknown words available for in-service matching, not as consent for an outside model.
    channel = AiChannelPlan(query=focused[:100], keywords=terms)
    intent = search_intent.intent_payload(query, request.filters.model_dump())
    # Lightweight package check only. No model initialization or photo transfer.
    intent["publicClipAvailable"] = local_vision.clip_available()
    if focused != query:
        intent["itemQuery"] = focused
    if description_reranker.configured_directory():
        intent["descriptionReranker"] = True
    if config.LOCAL_TARGET_GRAPH and local_target_graph.choices_for(query):
        intent["refineTargetLocally"] = True
    intent["publicLookupRecommended"] = public_knowledge_api.should_lookup_public_name(focused)
    if intent["uncertainTarget"] and "그림" in query:
        question = ["어떤 물건에 그려져 있는지 기억나면 함께 적어 주세요."]
    elif intent["lookupAdvice"] == "clarify_design_or_name":
        question = ["적은 이름이 물건에 적힌 글자, 그림, 제품명 중 어디에 해당하는지 기억나나요?"]
    else:
        question = []
    return AiSearchPlan(
        originalQuery=query, refinedQuery=" ".join(query.split())[:200],
        channels={name: channel for name in ("combined", "image", "context")},
        filters=request.filters, criteria=AiSearchCriteria(prefer=terms),
        intent=intent, clarificationQuestions=question,
    )


class TargetQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=300)


@router.post("/search/refine-target-local")
def refine_public_target(request: TargetQuery) -> dict:
    return local_target_graph.refine(request.query.strip())


class PublicVisualCandidate(AiVisualMatchCandidate):
    model_config = ConfigDict(extra="forbid")


class PublicVisualInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=300)
    imageFeatures: list[str] = Field(default_factory=list, max_length=8)
    candidates: list[PublicVisualCandidate] = Field(min_length=1, max_length=12)
    reportPhotoFailures: bool = False
    photoView: Literal["existing", "original", "region"] = "existing"


def region_candidate_ids(query: str, results: list) -> list[str]:
    """Spend detector time on uncertain objects that already have some visual evidence."""
    if not local_vision.direct_subject_labels(query) or not local_vision.yoloe_available():
        return []
    candidates = []
    for row in results:
        if row.basis != "photo" or row.imageSimilarity >= 65:
            continue
        clues = row.searchEvidence or []
        confidence = max([row.imageSimilarity, *(c.get("similarity", 0) for c in clues)])
        if confidence >= 40:
            candidates.append((confidence, row.imageSimilarity, row.id))
    candidates.sort(key=lambda item: (-item[0], -item[1], item[2]))
    return [item[2] for item in candidates[:(len(results) + 5) // 6]]


@router.post("/vision/match-public-local")
def match_public_locally(request: PublicVisualInput) -> dict:
    if not local_vision.clip_available():
        raise HTTPException(503, detail={"code": "public_clip_unavailable", "message": "공개 사진 비교를 사용할 수 없어요. 글로 확인한 후보는 볼 수 있어요."})
    try:
        focused = search_intent.focused_item_query(request.query)
        response = match_visual_features(AiVisualMatchRequest(
            query=focused, imageFeatures=request.imageFeatures,
            candidates=request.candidates, localOnly=True, photoOnly=True, intentEvidence=True,
            reportPhotoFailures=request.reportPhotoFailures,
            originalPhotoOnly=request.photoView == "original",
        ))
        payload = response.model_dump()
        if request.photoView == "original":
            payload["refineIds"] = region_candidate_ids(focused, response.results)
        return payload
    except AiPipelineError as error:
        raise _http_error(error) from error


class PublicContextCandidate(AiContextCandidate):
    model_config = ConfigDict(extra="forbid")


class DescriptionDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=2000)


class DescriptionRerankInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=300)
    candidates: list[DescriptionDocument] = Field(min_length=2, max_length=12)


@router.post("/search/rerank-descriptions-local")
def rerank_public_descriptions(request: DescriptionRerankInput) -> dict:
    ids = [item.id for item in request.candidates]
    if len(set(ids)) != len(ids) or not request.query.strip():
        raise HTTPException(422, detail="Invalid description comparison")
    directory = description_reranker.configured_directory()
    if directory is None:
        raise HTTPException(503, detail="Description reranker is disabled")
    if not description_reranker.inference_slot.acquire(blocking=False):
        raise HTTPException(429, detail="Description reranker is busy")
    try:
        model = description_reranker.load_model(directory)
        logits = model.score(request.query, [item.text for item in request.candidates])
        return {"scores": dict(zip(ids, logits, strict=True))}
    except Exception as error:
        raise HTTPException(503, detail="Description comparison unavailable") from error
    finally:
        description_reranker.inference_slot.release()


class PublicContextInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    originalQuery: str = Field(default="", max_length=300)
    searchQuery: str = Field(default="", max_length=300)
    candidates: list[PublicContextCandidate] = Field(min_length=1, max_length=12)


@router.post("/search/rank-context-local")
def rank_public_context(request: PublicContextInput) -> dict:
    query = request.originalQuery.strip() or request.searchQuery.strip()
    terms = _context_terms(search_intent.focused_item_query(query))
    results = []
    for candidate in request.candidates:
        row = candidate.model_dump()
        lexical = police_api.score_criteria(row, {"prefer": terms})
        evidence = search_intent.text_evidence(query, row)
        score = search_intent.public_context_score(evidence)
        reasons = ["등록 내용을 검색 단서와 비교했어요."] if score else []
        if score is None:
            score = lexical["score"]
            reasons = ["공개 기록에 맞는 단어: " + ", ".join(lexical["hits"])] if lexical["hits"] else []
        results.append(AiContextRankedCandidate(
            id=candidate.id, score=round(score),
            reasons=reasons or ["공개 기록에서 일치하는 단서를 확인하지 못했어요."],
            locationRelation="not_applicable",
            uncertainty="습득 장소와 현재 보관 장소는 공식 기록에서 확인해 주세요.",
        ))
    results.sort(key=lambda item: item.score, reverse=True)
    return {"results": results}


@router.get("/status")
def ai_status() -> dict:
    return status_payload()


@router.post("/search/prepare", dependencies=[Depends(require_external_policy)])
def ai_prepare_search(request: AiSearchRequest) -> dict:
    try:
        return prepare_search(request).model_dump()
    except AiPipelineError as error:
        raise _http_error(error) from error


@router.post("/vision/compare", dependencies=[Depends(require_external_policy)])
def ai_compare_candidates(request: AiRankRequest) -> dict:
    try:
        return rank_candidates(request).model_dump()
    except AiPipelineError as error:
        raise _http_error(error) from error


@router.post("/vision/match-public", dependencies=[Depends(require_external_policy)])
def ai_match_public_images(request: AiVisualMatchRequest) -> dict:
    """참고 사진 유무와 무관하게 공개 항목의 사진·설명을 시각 특징으로 비교한다.

    말로만 모르는 캐릭터는 웹에서 찾은 참고 사진·특징을 중간 단계에서 추가한다.
    """
    try:
        if request.webReferenceApplied or request.localOnly:
            return match_visual_features(request).model_dump()
        features, references = web_reference.enrich(
            list(request.imageFeatures), list(request.references)
        )
        enriched = request.model_copy(update={
            "imageFeatures": features, "references": references,
            "webReferenceApplied": True,
            "preferSemantic": request.photoOnly and not request.localOnly and (
                request.preferSemantic or not request.references
            ),
        })
        return match_visual_features(enriched).model_dump()
    except AiPipelineError as error:
        raise _http_error(error) from error


@router.post("/search/rank-context", dependencies=[Depends(require_external_policy)])
def ai_rank_context_candidates(request: AiContextRankRequest) -> dict:
    try:
        return rank_context_candidates(request).model_dump()
    except AiPipelineError as error:
        raise _http_error(error) from error
