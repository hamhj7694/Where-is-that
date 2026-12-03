"""Stateless, same-device comparison of selected F2 photos and public thumbnails."""

import colorsys
import math
import re

from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import gallery_rank, local_vision
from .ai_pipeline import AiPipelineError
from .ai_schemas import GalleryThumbnail

_COLOR_CHANGE = re.compile(r"색(?:상|깔)?(?:은|이|만)?\s*(?:다른|달라|다르|빼고)|(?:하지만|다만|대신)")


def _photo_view(payload: str) -> tuple[str, list[float]]:
    from PIL import Image, ImageOps

    image = local_vision._decode(payload, max_pixels=448 * 448)
    palette = [0.0] * 12
    for r, g, b in image.resize((96, 96), Image.Resampling.BILINEAR).getdata():
        high, low = max(r, g, b), min(r, g, b)
        if high <= 71 or high - low <= 60 or (high - low) / high <= 0.5:
            continue
        hue = colorsys.rgb_to_hsv(r, g, b)[0]
        palette[math.floor(hue * 12 + 0.5) % 12] += 100 / (96 * 96)
    fitted = ImageOps.pad(image, (224, 224), method=Image.Resampling.BILINEAR, color=(128, 128, 128))
    return local_vision._encode(fitted), palette


def _has_shared_pattern(first: list[float], second: list[float]) -> bool:
    if sum(first) > 25 or sum(second) > 25:
        return False
    common = [index for index, (left, right) in enumerate(zip(first, second)) if min(left, right) >= 0.15]
    if len(common) < 3 or not any(min(abs(i - j), 12 - abs(i - j)) >= 3 for i in common for j in common):
        return False
    magnitude = math.sqrt(sum(value**2 for value in first) * sum(value**2 for value in second))
    return magnitude > 0 and sum(left * right for left, right in zip(first, second)) / magnitude >= 0.72


def _additional_support(
    reference_photos: list[tuple[str, str]],
    candidates: dict[str, str],
    references: dict[str, tuple[float, ...]],
    vectors: dict[str, tuple[float, ...]],
) -> dict[str, str]:
    raw_scores = {item_id: {ref_id: local_vision.similarity_score(vector, [ref], image=True)
                            for ref_id, ref in references.items()} for item_id, vector in vectors.items()}
    weak = {key: values for key, values in raw_scores.items() if 22 <= max(values.values()) < 65}
    if not weak:
        return {}
    reference_views = {key: _photo_view(payload) for key, payload in reference_photos if key in references}
    candidate_views = {key: _photo_view(candidates[key]) for key in weak}
    possible: dict[str, dict[str, str]] = {}
    for key, scores in weak.items():
        palette = candidate_views[key][1]
        for ref_id, raw in scores.items():
            colors = reference_views[ref_id][1]
            if raw >= 45 and max(min(left, right) for left, right in zip(colors, palette)) >= 4:
                possible.setdefault(key, {})[ref_id] = "frame"
            elif raw >= 22 and _has_shared_pattern(colors, palette):
                possible.setdefault(key, {})[ref_id] = "pattern"
    if not possible:
        return {}
    ref_frames = local_vision.embed_transient_photos({
        key: reference_views[key][0] for key in {ref_id for pair in possible.values() for ref_id in pair}
    })
    candidate_frames = local_vision.embed_transient_photos({key: candidate_views[key][0] for key in possible})
    supported: dict[str, str] = {}
    for key, vector in candidate_frames.items():
        for ref_id, support in possible[key].items():
            if ref_id not in ref_frames:
                continue
            score = local_vision.similarity_score(vector, [ref_frames[ref_id]], image=True)
            if score >= (53 if support == "frame" else 17):
                supported[key] = support
                if support == "frame":
                    break
    return supported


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
        supporting = {}
        if not disregard_reference_color and vectors:
            try:
                supporting = _additional_support(
                    [(str(index), photo) for index, photo in enumerate(request.references)], candidates, references, vectors,
                )
            except (ValueError, OSError, RuntimeError, ImportError):
                # The extra view is optional. Keep the existing original-frame scores.
                pass
        reference_vectors = list(references.values())
        return [{
            "id": item_id,
            "imageSimilarity": round(local_vision.similarity_score(vector, reference_vectors, image=True), 2),
            "basis": "photo", "reason": "기기에서 참고 사진과 공개 사진을 비교했어요.",
            **({"referenceSupport": supporting[item_id]} if item_id in supporting else {}),
            **({"textSimilarity": round(local_vision.similarity_score(text_vectors[item_id], [text], text_headroom=True), 2)}
               if text is not None and item_id in text_vectors else {}),
        } for item_id, vector in vectors.items()]
    except (ValueError, OSError, RuntimeError, ImportError):
        raise AiPipelineError(503, "local_vision_unavailable", "이 기기에서 사진 비교를 마치지 못했어요.") from None
