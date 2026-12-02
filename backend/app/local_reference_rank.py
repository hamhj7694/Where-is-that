"""Stateless, same-device comparison of selected F2 photos and public thumbnails."""

import re

from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import gallery_rank, local_vision
from .ai_pipeline import AiPipelineError
from .ai_schemas import GalleryThumbnail

_COLOR_CHANGE = re.compile(r"색(?:상|깔)?(?:은|이|만)?\s*(?:다른|달라|다르|빼고)|(?:하지만|다만|대신)")


class ReferenceCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=120)
    image: GalleryThumbnail


class LocalReferenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(default="", max_length=300)
    references: list[GalleryThumbnail] = Field(min_length=1, max_length=6)
    candidates: list[ReferenceCandidate] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def distinct_ids(self):
        if len({candidate.id for candidate in self.candidates}) != len(self.candidates):
            raise ValueError("Duplicate candidate")
        return self


def rank_reference_batch(request: LocalReferenceRequest) -> list[dict]:
    if not local_vision.clip_available():
        raise AiPipelineError(503, "local_vision_unavailable", "이 기기에서 사진 비교를 사용할 수 없어요.")
    query = request.query.strip()
    disregard_reference_color = bool(_COLOR_CHANGE.search(query)) and (
        bool(local_vision.requested_colors((query,))) or "색" in query
    )
    try:
        references = local_vision.embed_transient_photos(
            {str(index): photo for index, photo in enumerate(request.references)},
            grayscale=disregard_reference_color,
        )
        if not references:
            raise AiPipelineError(422, "reference_unreadable", "참고 사진을 읽지 못했어요. 사진을 다시 선택해 주세요.")
        candidates = {row.id: row.image for row in request.candidates}
        vectors = local_vision.embed_transient_photos(candidates, grayscale=disregard_reference_color)
        text_vectors = (local_vision.embed_transient_photos(candidates)
                        if query and disregard_reference_color else vectors)
        prompts = gallery_rank.gallery_search_prompts(query) if query else {}
        prompt = prompts.get("contextPrompt") or prompts.get("prompt")
        text = local_vision.embed_transient_text(prompt) if prompt else None
        reference_vectors = list(references.values())
        return [{
            "id": item_id,
            "imageSimilarity": round(local_vision.similarity_score(vector, reference_vectors, image=True), 2),
            "basis": "photo", "reason": "기기에서 참고 사진과 공개 사진을 비교했어요.",
            **({"textSimilarity": round(local_vision.similarity_score(text_vectors[item_id], [text], text_headroom=True), 2)}
               if text is not None and item_id in text_vectors else {}),
        } for item_id, vector in vectors.items()]
    except (ValueError, OSError, RuntimeError, ImportError):
        raise AiPipelineError(503, "local_vision_unavailable", "이 기기에서 사진 비교를 마치지 못했어요.") from None
