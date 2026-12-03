"""Bounded, same-device reference classification for public category lookup."""

from functools import lru_cache

from . import local_vision, lostfound_codes
from .ai_pipeline import AiPipelineError

# Public groups with recognizable visual exemplars. The last prompts are abstention examples.
CATEGORY_EXAMPLES = {
    "가방": ("backpack", "handbag"),
    "지갑": ("wallet",),
    "카드": ("credit card",),
    "휴대폰": ("smartphone",),
    "컴퓨터": ("laptop computer",),
    "전자기기": ("wireless earbuds", "digital camera"),
    "도서용품": ("book",),
    "의류": ("shirt", "jacket"),
    "쇼핑백": ("paper shopping bag",),
    "": ("umbrella", "plush toy", "water bottle", "keys", "room with objects", "outdoor landscape"),
}
OPENCLIP_MIN = 0.20
OPENCLIP_GAP = 0.03


def category_catalog() -> dict[str, tuple[str, ...]]:
    return {group: tuple(f"a photo of a {example}" for example in examples)
            for group, examples in CATEGORY_EXAMPLES.items() if not group or lostfound_codes.category_params(group)}


@lru_cache(maxsize=1)
def _text_vectors():
    return {group: tuple(local_vision.embed_text(prompt) for prompt in prompts)
            for group, prompts in category_catalog().items()}


def category_scores(vector):
    return sorted(
        ((group, max(local_vision._cosine(vector, target) for target in vectors))
         for group, vectors in _text_vectors().items()),
        key=lambda result: result[1], reverse=True,
    )


def infer_reference_category(references: list[str]) -> str:
    try:
        vectors = local_vision.embed_transient_photos({str(index): photo for index, photo in enumerate(references)})
        selections = set()
        for vector in vectors.values():
            (group, score), (_, second) = category_scores(vector)[:2]
            if group and score >= OPENCLIP_MIN and score - second >= OPENCLIP_GAP:
                selections.add(group)
            else:
                # A clearly different photo blocks a forced common category.
                selections.add("")
        return next(iter(selections)) if len(selections) == 1 else ""
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        raise AiPipelineError(503, "local_vision_unavailable", "사진의 품목을 확인하지 못했어요.") from error
