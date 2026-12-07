"""Bounded, same-device reference classification for public category lookup."""

from functools import lru_cache
import json
from pathlib import Path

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


@lru_cache(maxsize=1)
def _attribute_facets():
    return json.loads(Path(__file__).with_name("reference_attributes.json").read_text(encoding="utf-8"))


def infer_reference_profile(references: list[str], *, include_details: bool = True) -> dict:
    try:
        vectors = local_vision.embed_transient_photos({str(index): photo for index, photo in enumerate(references)})
        selections = []
        for vector in vectors.values():
            (group, score), (_, second) = category_scores(vector)[:2]
            if score < OPENCLIP_MIN or score - second < OPENCLIP_GAP:
                return {"category": ""}
            objects = sorted(zip(CATEGORY_EXAMPLES[group], (local_vision._cosine(vector, target)
                             for target in _text_vectors()[group])), key=lambda entry: -entry[1])
            exemplar = objects[0][0] if len(objects) == 1 or objects[0][1] - objects[1][1] >= .014 else ""
            selections.append((group, exemplar))
        if not selections or len({group for group, _ in selections}) != 1:
            return {"category": ""}
        group, exemplar = selections[0]
        profile = {"category": group}
        if not include_details or len(set(selections)) != 1 or exemplar in {"", "room with objects", "outdoor landscape"}:
            return profile
        profile["object"] = exemplar
        details = []
        for facet in _attribute_facets():
            options = [(option["label"], local_vision.embed_text("a photo of a " + option["phrase"].replace("ITEM", exemplar)))
                       for option in facet]
            votes = set()
            for vector in vectors.values():
                first, second = sorted(((label, local_vision._cosine(vector, target)) for label, target in options),
                                       key=lambda entry: -entry[1])[:2]
                votes.add(first[0] if first[1] >= OPENCLIP_MIN and first[1] - second[1] >= .022 else "")
            if len(votes) == 1 and "" not in votes:
                details.append(votes.pop())
        return {**profile, "details": details}
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        raise AiPipelineError(503, "local_vision_unavailable", "사진의 품목을 확인하지 못했어요.") from error


def infer_reference_category(references: list[str]) -> str:
    return infer_reference_profile(references, include_details=False)["category"]
