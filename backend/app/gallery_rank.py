"""Rank a browser-connected gallery using the device's CLIP model."""

import re

from . import local_vision, search_intent
from .ai_pipeline import AiPipelineError
from .ai_schemas import AiGalleryRankRequest
from .public_object_labels import MECHANICAL_OBJECT_LABELS

def gallery_query_prompt(query: str) -> str:
    return gallery_search_prompts(query)["prompt"]


def gallery_search_prompts(query: str) -> dict[str, str]:
    query = query.strip()
    clues = search_intent.visual_clues(query)
    words = [word for token in search_intent.WORD.findall(query) for word in (token, search_intent.SUFFIX.sub("", token))]
    targets = list(dict.fromkeys(
        [clue.visual for clue in clues if clue.role == "target"]
        + [MECHANICAL_OBJECT_LABELS[word] for word in words if word in MECHANICAL_OBJECT_LABELS]
    ))
    details = list(dict.fromkeys(clue.visual for clue in clues if clue.role not in {"target", "scene"}))
    scenes = list(dict.fromkeys(clue.visual for clue in clues if clue.role == "scene"))
    fallback = local_vision.text_prompts((query,), "") if query else ()
    primary = next((prompt for prompt in reversed(fallback) if re.search("[a-zA-Z]", prompt)), query)
    if not targets:
        if scenes:
            primary = "a photo of " + " and ".join(scenes)
        if scenes or (len(details) > 1 and not local_vision.target_labels(query)):
            context = primary + " with " + " and ".join(details) if scenes and details else (
                "a photo of " + " and ".join(details) if details else primary)
        else:
            context = ""
        return {"prompt": primary[:160], "contextPrompt": context[:160]}

    subject = "a photo of " + " and ".join(targets)
    fallback_object = primary.removeprefix("a photo of ").split(" with ", 1)[0]
    if (len(targets) > 1 or any(word in MECHANICAL_OBJECT_LABELS for word in words)
            or (primary != query and primary.startswith("a photo of ") and fallback_object not in targets)):
        primary = subject
    context = subject
    if details:
        context += " with " + " and ".join(details)
    if scenes:
        context += " in a scene with " + " and ".join(scenes)
    return {"prompt": primary[:160], "contextPrompt": context[:160] if details or scenes else ""}


def rank_gallery_batch(request: AiGalleryRankRequest) -> dict:
    if not local_vision.clip_available():
        raise AiPipelineError(503, "local_vision_unavailable", "이 기기의 사진 분석 모델을 사용할 수 없어요.")
    try:
        query = local_vision.embed_text(request.queryPrompt) if request.queryPrompt else None
        context_query = (local_vision.embed_text(request.contextPrompt) if request.contextPrompt else None)
        reference = None
        if request.reference:
            reference = local_vision.embed_gallery_images({"reference": request.reference}).get("reference")
            if reference is None:
                raise AiPipelineError(422, "reference_unreadable", "참고 사진을 읽지 못했어요. 다른 사진을 선택해 주세요.")
        vectors = local_vision.embed_gallery_images({item.id: item.image for item in request.candidates})
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        raise AiPipelineError(503, "local_vision_unavailable", "이 기기에서 사진 분석을 마치지 못했어요.") from error

    results = []
    for item_id, vector in vectors.items():
        text_score = local_vision.similarity_score(vector, [query], text_headroom=True) if query else None
        image_score = local_vision.similarity_score(vector, [reference], image=True) if reference else text_score
        if request.contextPrompt is None:
            context_score = text_score if text_score is not None else image_score
        elif context_query is not None:
            context_score = local_vision.similarity_score(vector, [context_query], text_headroom=True)
        else:
            context_score = text_score if reference and text_score is not None else None
        combined = 0.3 * image_score + 0.7 * context_score if context_score is not None else image_score
        results.append({
            "id": item_id,
            "score": round(combined, 4),
            "imageSimilarity": round(image_score, 4),
            "contextRelevance": round(context_score or 0, 4),
        })
    return {"results": results}
