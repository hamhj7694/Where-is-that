"""사전학습 YOLOE + CLIP으로 관심 물건만 크롭해 벡터 비교하는 로컬 비전.

추가 학습은 하지 않는다. YOLOE는 자연어에서 뽑은 타깃 라벨로 물건 위치를 찾아
바운딩박스만 남기고, CLIP은 그 크롭(또는 텍스트 프롬프트)과 공개 사진을 같은
벡터 공간에서 비교한다. 탐지 실패 시 원본으로 폴백한다.
"""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import io
import logging
import math
import os
import re
from pathlib import Path
import threading
from collections import OrderedDict
from functools import lru_cache
from typing import Any

from . import config
from .public_object_labels import OBJECT_LABELS
from .public_knowledge import SubjectFact

logger = logging.getLogger(__name__)

_DATA_URL = re.compile(r"^data:image/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$")
_MODEL_LOCK = threading.RLock()
_CLIP_LOAD_LOCK = threading.Lock()
_GALLERY_VECTOR_LOCK = threading.Lock()
_GALLERY_VECTORS: OrderedDict[bytes, tuple[float, ...]] = OrderedDict()
_GALLERY_VECTOR_LIMIT = 2048

# 자연어에 자주 나오는 습득물·시각 특징을 YOLOE/CLIP이 잘 아는 영어 라벨로 바꾼다.
# 모델은 영어 텍스트 프롬프트에 훨씬 강하므로 한국어 입력을 여기서 번역한다.
_LABEL_MAP = {
    "지갑": "wallet", "돈지갑": "wallet", "재갑": "wallet", "필통": "pencil case",
    "카드지갑": "wallet", "반지갑": "wallet", "장지갑": "wallet", "동전지갑": "wallet",
    "지폐": "banknote", "돈": "money", "동전": "coin",
    "카드": "card", "신용카드": "credit card", "교통카드": "transit card",
    "우산": "umbrella", "장우산": "umbrella",
    "열쇠": "key", "키": "key", "자물쇠": "lock",
    "안경": "eyeglasses", "돋보기": "eyeglasses", "선글라스": "sunglasses",
    "휴대폰": "cell phone", "핸드폰": "cell phone", "스마트폰": "cell phone", "전화기": "telephone",
    "가방": "handbag", "손가방": "handbag", "배낭": "backpack", "백팩": "backpack", "서류가방": "briefcase",
    "시계": "watch", "손목시계": "wristwatch",
    "반지": "ring", "목걸이": "necklace", "귀걸이": "earring", "팔찌": "bracelet",
    "신발": "shoe", "운동화": "sneaker", "구두": "dress shoe", "슬리퍼": "sandal",
    "모자": "hat", "장갑": "glove", "마스크": "mask", "스카프": "scarf", "넥타이": "tie",
    "옷": "clothing", "의류": "clothing", "상의": "shirt", "윗옷": "shirt", "하의": "pants",
    "책": "book", "수첩": "notebook", "노트북": "laptop", "컴퓨터": "computer", "태블릿": "tablet",
    "카메라": "camera", "이어폰": "earphone", "헤드폰": "headphones", "충전기": "charger", "케이블": "cable",
    "병": "bottle", "물병": "water bottle", "컵": "cup", "텀블러": "tumbler", "도시락": "lunch box",
    "여권": "passport", "주민등록증": "identity card", "운전면허증": "driver license", "우표": "stamp",
    "딸기": "strawberry", "사과": "apple", "바나나": "banana", "오렌지": "orange",
    "고양이": "cat", "강아지": "dog", "꽃": "flower", "인형": "stuffed toy", "열매": "fruit",
    "오징어": "squid", "문어": "octopus", "물고기": "fish", "토끼": "rabbit", "과일": "fruit",
    "손": "hand", "사람": "person", "책상": "desk", "의자": "chair", "컴퓨터 본체": "computer",
}


def is_public_object_name(word: str) -> bool:
    """Only recognized standalone object words may leave the device as public name lookups."""
    return (word in OBJECT_LABELS or word in _LABEL_MAP) and word not in {"손", "사람"}


def _object_label(token: str) -> str | None:
    # A whole noun or a noun with a case particle; never translate part of an unknown word.
    for word in (token, re.sub(r"(?:에서|에는|으로|이나|하고|처럼|을|를|은|는|이|가|에|와|과|도)$", "", token)):
        label = _LABEL_MAP.get(word) or OBJECT_LABELS.get(word)
        if label:
            return label
    return None


_ITEM_NOUNS = {**OBJECT_LABELS, **_LABEL_MAP}
_NOUN_TAIL = re.compile(r"[가-힣]*")
_NOUN_ENDING = re.compile(r"(?:입니다|이에요|예요|에서는|에서|에는|으로|하고|처럼|까지|부터|이랑|랑|[을를은는이가에와과도])$")


def has_object_word(text: str, word: str) -> bool:
    """Match an item unless the occurrence belongs to a compound with a different head."""
    for match in re.finditer(re.escape(word), text):
        tail = _NOUN_TAIL.match(text, match.end()).group()
        if not tail or _NOUN_ENDING.fullmatch(tail):
            return True
        # In 반지갑 the head overlaps the apparent hit; in 카드지갑 it follows it.
        # Check both spellings because a final syllable can itself look like a particle.
        endings = (tail, _NOUN_ENDING.sub("", tail))
        heads = (word[start:] + end for end in endings if end for start in range(len(word) + 1))
        if not any(len(head) >= 2 and head in _ITEM_NOUNS for head in heads):
            return True
    return False


_SKIP_LABELS = {
    "black", "white", "red", "blue", "color", "photo", "picture", "image",
    "with", "drawing", "and", "the", "for",
}
# CLIP 코사인 유사도는 완전 일치가 1.0이 아니라 보통 0.25~0.40대라서
# 실서비스 점수로 쓰기 위해 그 구간을 0~100으로 늘린다.
_CLIP_SCORE_BASE = 0.10
_CLIP_SCORE_SPAN = 0.35
# 사진↔사진은 같은 종류끼리도 0.58~0.80으로 높게 나온다. 텍스트 보정치를 그대로
# 쓰면 0.45 이상이 모두 100점이 되어 1위가 사전순으로 깨진다(실측 R@1 1.0→0.167).
# 사진↔사진은 더 높은 기준선을 써 100점이 자기 사진에만 붙게 한다.
_CLIP_IMAGE_SCORE_BASE = 0.45
_CLIP_IMAGE_SCORE_SPAN = 0.55

# 한국어 시각 형용사·재질·무늬는 객체 라벨(_LABEL_MAP)과 분리해 텍스트 프롬프트에만 쓴다.
# YOLOE 타깃 라벨에 색상을 넣으면 오탐이 늘므로 target_labels에는 영향이 없다.
_VISUAL_FEATURE_MAP = {
    "검정": "black", "검은": "black", "블랙": "black",
    "하양": "white", "하얀": "white", "흰": "white", "화이트": "white",
    "빨강": "red", "빨간": "red", "레드": "red",
    "파랑": "blue", "파란": "blue", "블루": "blue", "남색": "blue", "네이비": "blue",
    "노랑": "yellow", "노란": "yellow", "옐로": "yellow",
    "초록": "green", "녹색": "green", "그린": "green",
    "갈색": "brown", "브라운": "brown", "회색": "gray", "그레이": "gray",
    "실버": "silver", "은색": "silver", "황금": "gold", "금색": "gold", "금빛": "gold", "골드": "gold",
    "퓨시아": "fuchsia", "자홍": "fuchsia",
    "베이지": "beige", "피치": "peach", "오렌지": "orange", "오렌지색": "orange", "핑크": "pink",
    "라임": "green", "에메랄드": "green", "샤르트뢰즈": "green", "역녹": "green",
    "바이올렛": "purple", "보라": "purple", "알리자린": "red",
    "코럴": "pink", "산호": "pink", "터키오이스": "teal",
    "코발트": "teal", "청록": "teal", "철제": "metal", "토끼": "rabbit",
    "가죽": "leather", "천": "fabric", "금속": "metal", "체인": "chain",
    "지퍼": "zipper", "무늬": "pattern", "그림": "print", "패턴": "pattern",
    "로고": "logo", "글씨": "text", "스트랩": "strap", "손잡이": "handle",
    "작은": "small", "큰": "large",
}
# 요청한 색상이 사진에 보이지 않으면 객체 종류만 맞은 점수로 등급이 오르지 않게 한다.
_COLOR_WORDS = frozenset({
    "black", "white", "red", "blue", "yellow", "green", "brown", "gray",
    "silver", "gold", "fuchsia", "beige", "peach", "orange", "pink", "purple", "teal", "metal",
})

# YOLOE는 텍스트 프롬프트로 열린 어휘 탐지를 한다. 타깃 라벨만 주면 사진 속 다른
# 물건을 보지 못하므로, 흔한 습득물·배경 사물 목록을 함께 넣어 객체 수와 종류를
# 먼저 센 뒤 여러 객체가 있을 때만 타깃을 크롭한다.
_CENSUS_CLASSES = (
    "person", "bag", "handbag", "backpack", "briefcase", "wallet", "credit card",
    "key", "umbrella", "cell phone", "telephone", "book", "notebook", "bottle",
    "cup", "shoe", "hat", "watch", "eyeglasses", "sunglasses", "camera",
    "earphone", "headphones", "laptop", "tablet", "ring", "necklace", "bracelet",
    "stuffed toy", "flower", "fruit", "desk", "chair", "box", "paper", "cloth",
)


def clip_available() -> bool:
    return bool(
        config.LOCAL_VISION_ENABLED
        and importlib.util.find_spec("torch")
        and importlib.util.find_spec("open_clip")
    )


def yoloe_available() -> bool:
    return bool(config.YOLOE_ENABLED and importlib.util.find_spec("ultralytics"))


@lru_cache(maxsize=256)
def target_labels(hints: str) -> tuple[str, ...]:
    """검색어·시각 특징에서 YOLOE/CLIP에 줄 영어 타깃 라벨을 뽑는다."""
    text = re.sub(r"\s+", " ", (hints or "").strip().lower())
    if not text:
        return ()
    labels: list[str] = []
    for token in re.findall(r"[가-힣]+", text):
        label = _object_label(token)
        if label and label not in labels:
            labels.append(label)
    for korean, english in _LABEL_MAP.items():
        if korean in text and english not in labels and has_object_word(text, korean):
            labels.append(english)
    for word in re.findall(r"[a-zA-Z][a-zA-Z\-]{2,30}", text):
        cleaned = word.strip().lower()
        if cleaned and cleaned not in _SKIP_LABELS and cleaned not in labels:
            labels.append(cleaned)
    return tuple(labels[:6])


@lru_cache(maxsize=256)
def direct_object_labels(query: str) -> tuple[str, ...]:
    """Only object names in the submitted query can anchor a direct photo match."""
    labels = []
    for token in re.findall(r"[가-힣]+|[a-zA-Z]+", query.lower()):
        if token.endswith("색") and requested_colors((token,)):
            continue
        label = _object_label(token)
        if label:
            labels.append(label)
            continue
        matches = [key for key in _LABEL_MAP if len(key) > 1 and key in token and has_object_word(token, key)]
        if matches:
            labels.append(_LABEL_MAP[max(matches, key=len)])
        elif token in _LABEL_MAP.values():
            labels.append(token)
    return tuple(dict.fromkeys(labels))


def direct_subject_labels(query: str) -> tuple[str, ...]:
    # In 'X 모양의 Y', Y identifies the physical object and X describes it.
    parts = re.split(r"(?:모양|그림|무늬|문양|로고)(?:의|이|가)?\s+(?:있는\s+|그려진\s+|달린\s+)?", query)
    if len(parts) > 1:
        subject = direct_object_labels(parts[-1])
        if subject:
            return subject
    return direct_object_labels(query)


@lru_cache(maxsize=256)
def text_prompts(texts: tuple[str, ...], targets: str) -> tuple[str, ...]:
    """CLIP 텍스트 임베딩용 영어 프롬프트를 만든다(한국어 특징도 라벨로 변환)."""
    combined = " ".join([*texts, targets])
    labels = target_labels(combined)
    prompts = [f"a photo of {label}" for label in labels]
    features: list[str] = []
    for korean, english in _VISUAL_FEATURE_MAP.items():
        if _contains_visual_phrase(combined, korean) and english not in features:
            features.append(english)
    for feature in features:
        prompts.append(
            f"a photo of {labels[0]} with {feature}" if labels else f"a photo of {feature}"
        )
    for text in texts:
        if re.search(r"[A-Za-z]{3,}", text):
            prompts.append(text.strip()[:120])
    unique = list(dict.fromkeys(prompt for prompt in prompts if prompt.strip()))
    return tuple(unique[:8]) or labels or texts[:8]


def _contains_visual_phrase(text: str, phrase: str) -> bool:
    if phrase == "은색":
        # '검은색', '밝은색' and similar compounds don't describe silver.
        return bool(re.search(r"(?<![가-힣])은색", text))
    return phrase in text


def requested_colors(texts: tuple[str, ...] | list[str], targets: str = "") -> tuple[str, ...]:
    """검색어·시각 특징에서 명시적으로 요청한 색상만 뽑는다."""
    combined = " ".join([*texts, targets])
    colors: list[str] = []
    for korean, english in _VISUAL_FEATURE_MAP.items():
        if english in _COLOR_WORDS and _contains_visual_phrase(combined, korean) and english not in colors:
            colors.append(english)
    return tuple(colors)


def colors_from_label(label: object) -> tuple[str, ...]:
    """공식 색상 표시명('화이트(흰)', '시안(청록)')을 표준 색상어로 바꾼다."""
    text = str(label or "")
    if not text:
        return ()
    colors: list[str] = []
    for korean, english in _VISUAL_FEATURE_MAP.items():
        if english in _COLOR_WORDS and korean in text and english not in colors:
            colors.append(english)
    return tuple(colors)


@lru_cache(maxsize=256)
def scope_keywords(hints: str) -> tuple[str, ...]:
    """카테고리 범위 제한에 쓸 한국어·영어 키워드를 만든다."""
    text = re.sub(r"\s+", " ", (hints or "").strip().lower())
    keywords: list[str] = list(target_labels(text))
    for korean in _LABEL_MAP:
        if korean in text and korean not in keywords:
            keywords.append(korean)
    return tuple(keywords[:8])


def scope_candidates(
    candidates: dict[str, str],
    texts: dict[str, str],
    hints: str,
    limit: int | None = None,
) -> dict[str, str]:
    """카테고리 키워드가 있는 후보만 남겨 불필요한 임베딩 비교를 줄인다."""
    cap = limit or config.VISUAL_MATCH_MAX_COMPARE
    items = list(candidates.items())[:cap]
    if not items:
        return {}
    keywords = scope_keywords(hints)
    if not keywords:
        return dict(items)
    matched: dict[str, str] = {}
    unknown: dict[str, str] = {}
    for candidate_id, image in items:
        text = texts.get(candidate_id, "").strip().lower()
        if not text:
            unknown[candidate_id] = image
        elif any(keyword.lower() in text for keyword in keywords):
            matched[candidate_id] = image
    scoped = dict((list(matched.items()) + list(unknown.items()))[:cap])
    return scoped or dict(items)


def _clip_bundle() -> Any:
    # lru_cache can run concurrent misses more than once. Lock before checking it.
    with _CLIP_LOAD_LOCK:
        return _load_clip_bundle()


@lru_cache(maxsize=1)
def _load_clip_bundle() -> Any:
    import open_clip

    weights = config.LOCAL_CLIP_PRETRAINED
    if os.environ.get("DASICHATDA_DEVICE_PROCESS") == "1" and not Path(weights).is_file():
        from huggingface_hub import try_to_load_from_cache

        metadata = open_clip.get_pretrained_cfg(config.LOCAL_CLIP_MODEL, weights)
        # open_clip uses a repo ID of the form publisher/model[/filename].
        parts = (metadata.get("hf_hub") or "").strip("/").split("/")
        cached = None
        if len(parts) in {2, 3} and all(parts):
            repository = "/".join(parts[:2])
            filenames = [parts[2]] if len(parts) == 3 else ["open_clip_model.safetensors", "open_clip_pytorch_model.bin"]
            cached = next((path for name in filenames
                           if isinstance(path := try_to_load_from_cache(repository, name), str)), None)
        if not cached:
            raise OSError("Local CLIP weights are not available")
        weights = cached
    model, _, preprocess = open_clip.create_model_and_transforms(
        config.LOCAL_CLIP_MODEL, pretrained=weights
    )
    tokenizer = open_clip.get_tokenizer(config.LOCAL_CLIP_MODEL)
    model.eval()
    return model, preprocess, tokenizer


@lru_cache(maxsize=1)
def _yoloe_model() -> Any:
    with _MODEL_LOCK:
        if not importlib.util.find_spec("clip"):
            raise ImportError("Local YOLOE tokenizer is unavailable")
        from ultralytics import YOLOE
        from ultralytics.nn import text_model
        from torch.jit._serialization import load as load_script

        class LocalYOLOE(YOLOE):
            def get_text_pe(self, texts):
                return self.model.get_text_pe(texts, cache_clip_model=True)

        model_path = Path(config.YOLOE_MODEL).resolve()
        if not model_path.is_file():
            raise OSError("Local YOLOE weights are unavailable")
        model = LocalYOLOE(str(model_path))
        variant = getattr(model.model, "text_model", "mobileclip:blt")
        filename = {"mobileclip:blt": "mobileclip_blt.ts", "mobileclip2:b": "mobileclip2_b.ts"}.get(variant)
        encoder = model_path.with_name(filename) if filename else None
        if not encoder or not encoder.is_file():
            raise OSError("Local YOLOE text encoder is unavailable")
        device = next(model.model.parameters()).device
        # The vendor constructor feeds a path string to TorchScript. A file handle
        # preserves Unicode Windows paths and avoids its optional download path.
        classifier = text_model.MobileCLIPTS.__new__(text_model.MobileCLIPTS)
        text_model.TextModel.__init__(classifier)
        with encoder.open("rb") as handle:
            classifier.encoder = load_script(handle, map_location=device)
        classifier.device = device
        classifier.tokenizer = text_model.clip.clip.tokenize
        model.model.clip_model = classifier
        return model


class _UnreadableImage(ValueError):
    pass


def _decode(data_url: str, *, max_pixels: int | None = None):
    if not isinstance(data_url, str) or not _DATA_URL.fullmatch(data_url):
        raise _UnreadableImage("Invalid photo data URL")
    from PIL import Image, ImageOps

    try:
        raw = base64.b64decode(data_url.split(",", 1)[1])
        with Image.open(io.BytesIO(raw)) as original:
            if max_pixels is not None and original.width * original.height > max_pixels:
                raise _UnreadableImage("Photo exceeds the pixel limit")
            return ImageOps.exif_transpose(original).convert("RGB")
    except _UnreadableImage:
        raise
    except (ValueError, OSError, Image.DecompressionBombError) as error:
        raise _UnreadableImage("Cannot decode photo") from error


def _encode(image) -> str:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=88, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def object_census(image, labels: tuple[str, ...]) -> tuple[int, int, list[tuple[str, float, tuple[float, float, float, float]]]]:
    """사진 속 객체 수와 서로 다른 객체 종류 수, 탐지 결과를 한 번의 추론으로 센다."""
    if not yoloe_available():
        return 0, 0, []
    image = image.copy()
    image.thumbnail((1024, 1024))
    model = _yoloe_model()
    classes = list(dict.fromkeys([*_CENSUS_CLASSES, *labels]))
    with _MODEL_LOCK:
        model.set_classes(classes)
        results = model.predict(
            image,
            conf=config.CROP_CENSUS_CONFIDENCE,
            max_det=config.YOLOE_MAX_DETECTIONS,
            verbose=False,
        )
    detections: list[tuple[str, float, tuple[float, float, float, float]]] = []
    types: set[str] = set()
    for result in results:
        boxes = getattr(result, "boxes", None)
        if boxes is None:
            continue
        names = getattr(result, "names", {}) or {}
        for index in range(len(boxes)):
            name = str(names.get(int(boxes.cls[index]), "")).strip().lower()
            if not name:
                continue
            x1, y1, x2, y2 = (float(value) for value in boxes.xyxy[index])
            detections.append((name, float(boxes.conf[index]), (x1, y1, x2, y2)))
            types.add(name)
    return len(detections), len(types), detections


def needs_crop(image, labels: tuple[str, ...]) -> bool:
    """여러 객체가 찍혔을 때만 크롭한다. 단일 객체 사진은 원본을 그대로 쓴다."""
    count, types, _ = object_census(image, labels)
    return count >= config.CROP_MIN_OBJECTS or types >= config.CROP_MIN_OBJECT_TYPES


@lru_cache(maxsize=128)
def crop_target(data_url: str, labels: tuple[str, ...], vlm_multi: bool = False) -> tuple[str, bool]:
    """타깃 물건만 남긴(data url, 크롭 여부)을 반환한다. 실패하면 원본을 쓴다.

    vlm_multi는 VLM이 '객체 종류가 2가지 이상'이라고 판정한 사진에만 True다.
    YOLOE 게이팅과 OR로 더해지므로 VLM이 단일 객체라고 해도 YOLOE 판정은 유지된다.
    """
    if not labels or not yoloe_available():
        return data_url, False
    try:
        image = _decode(data_url)
        image.thumbnail((1024, 1024))
        count, types, detections = object_census(image, labels)
        yolo_multi = count >= config.CROP_MIN_OBJECTS or types >= config.CROP_MIN_OBJECT_TYPES
        # 두 판정 모두 단일 객체일 때만 원본을 그대로 쓴다.
        if not yolo_multi and not vlm_multi:
            return data_url, False
        best: tuple[float, float, tuple[float, float, float, float]] | None = None
        for name, confidence, box in detections:
            if not any(label.split()[-1] in name or name in label for label in labels):
                continue
            x1, y1, x2, y2 = box
            area = max(0.0, x2 - x1) * max(0.0, y2 - y1)
            score = confidence * math.sqrt(max(area, 1.0))
            if best is None or score > best[0]:
                best = (score, confidence, box)
        if best is None:
            return data_url, False
        x1, y1, x2, y2 = best[2]
        box_ratio = max(0.0, x2 - x1) * max(0.0, y2 - y1) / max(1, image.width * image.height)
        if box_ratio >= config.CROP_MAX_BOX_RATIO:
            return data_url, False
        pad_x = (x2 - x1) * 0.05
        pad_y = (y2 - y1) * 0.05
        box = (
            max(0, int(x1 - pad_x)), max(0, int(y1 - pad_y)),
            min(image.width, int(x2 + pad_x)), min(image.height, int(y2 + pad_y)),
        )
        if box[2] - box[0] < 12 or box[3] - box[1] < 12:
            return data_url, False
        return _encode(image.crop(box)), True
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        logger.warning("local vision crop failed: %s", error)
        return data_url, False


@lru_cache(maxsize=512)
def embed_image(data_url: str) -> tuple[float, ...]:
    import torch

    model, preprocess, _ = _clip_bundle()
    image = _decode(data_url)
    with torch.inference_mode():
        tensor = preprocess(image).unsqueeze(0)
        vector = model.encode_image(tensor)
        vector = vector / vector.norm(dim=-1, keepdim=True)
        return tuple(float(value) for value in vector[0])


@lru_cache(maxsize=256)
def embed_text(prompt: str) -> tuple[float, ...]:
    return embed_transient_text(prompt)


def embed_transient_text(prompt: str) -> tuple[float, ...]:
    import torch

    model, _, tokenizer = _clip_bundle()
    with torch.inference_mode():
        vector = model.encode_text(tokenizer([prompt[:120]]))
        vector = vector / vector.norm(dim=-1, keepdim=True)
        return tuple(float(value) for value in vector[0])


def embed_transient_photos(images: dict[str, str], *, grayscale: bool = False) -> dict[str, tuple[float, ...]]:
    """Encode bounded F2 thumbnails without the gallery or public-image caches."""
    import torch
    from PIL import Image, ImageOps

    model, preprocess, _ = _clip_bundle()
    tensors = {}
    for item_id, data in images.items():
        try:
            image = _decode(data, max_pixels=448 * 448)
            tensors[item_id] = preprocess(ImageOps.grayscale(image).convert("RGB") if grayscale else image)
        except (OSError, ValueError, Image.DecompressionBombError):
            continue
    if not tensors:
        return {}
    with _GALLERY_VECTOR_LOCK, torch.inference_mode():
        encoded = model.encode_image(torch.stack(list(tensors.values())))
        vectors = torch.nn.functional.normalize(encoded, dim=-1).tolist()
    return {item_id: tuple(vector) for item_id, vector in zip(tensors, vectors)}


def embed_gallery_images(images: dict[str, str]) -> dict[str, tuple[float, ...]]:
    """Encode local thumbnails in batches and keep only their digests and vectors."""
    import torch
    from PIL import Image

    model, preprocess, _ = _clip_bundle()
    keys = {item_id: hashlib.sha256(image.encode("ascii")).digest() for item_id, image in images.items()}
    with _GALLERY_VECTOR_LOCK:
        vectors: dict[bytes, tuple[float, ...]] = {}
        pending = {}
        for item_id, image in images.items():
            key = keys[item_id]
            if key in _GALLERY_VECTORS:
                _GALLERY_VECTORS.move_to_end(key)
                vectors[key] = _GALLERY_VECTORS[key]
            elif key not in pending:
                try:
                    pending[key] = preprocess(_decode(image))
                except (ValueError, OSError, Image.DecompressionBombError):
                    continue

        pending_keys = list(pending)
        batch_size = config.LOCAL_CLIP_BATCH_SIZE
        with torch.inference_mode():
            for offset in range(0, len(pending_keys), batch_size):
                batch_keys = pending_keys[offset:offset + batch_size]
                encoded = model.encode_image(torch.stack([pending[key] for key in batch_keys]))
                normalized = torch.nn.functional.normalize(encoded, dim=-1)
                for key, values in zip(batch_keys, normalized.tolist()):
                    vector = tuple(values)
                    _GALLERY_VECTORS[key] = vector
                    vectors[key] = vector
        while len(_GALLERY_VECTORS) > _GALLERY_VECTOR_LIMIT:
            _GALLERY_VECTORS.popitem(last=False)
        return {item_id: vectors[key] for item_id, key in keys.items() if key in vectors}


def _cosine(left: tuple[float, ...], right: tuple[float, ...]) -> float:
    if len(left) != len(right):
        return 0.0
    dot = sum(a * b for a, b in zip(left, right))
    left_norm = math.sqrt(sum(a * a for a in left))
    right_norm = math.sqrt(sum(b * b for b in right))
    if not left_norm or not right_norm:
        return 0.0
    return max(-1.0, min(1.0, dot / (left_norm * right_norm)))


def similarity_score(
    vector: tuple[float, ...], references: list[tuple[float, ...]], *, image: bool = False,
    text_headroom: bool = False,
) -> float:
    best = max((_cosine(vector, reference) for reference in references), default=0.0)
    base, span = (
        (_CLIP_IMAGE_SCORE_BASE, _CLIP_IMAGE_SCORE_SPAN) if image
        else (_CLIP_SCORE_BASE, _CLIP_SCORE_SPAN)
    )
    calibrated = (best - base) / span
    if text_headroom and not image:
        # 갤러리 맥락 정렬에서는 보정 구간 위의 서로 다른 점수도 구별한다.
        upper = base + span
        if best > upper:
            return 95 + 5 * (best - upper) / (1 - upper)
        return max(0.0, calibrated) * 95
    return max(0.0, min(1.0, calibrated)) * 100


def _score(
    vector: tuple[float, ...], references: list[tuple[float, ...]], *, image: bool = False
) -> int:
    return round(similarity_score(vector, references, image=image))


def score_similarity(
    references: list[str],
    candidates: dict[str, str],
    targets: str = "",
    vlm_multi: dict[str, bool] | None = None,
) -> dict[str, int]:
    """참고 사진과 공개 사진을 타깃 크롭 후 CLIP 코사인 유사도로 비교한다."""
    if not references or not candidates or not clip_available():
        return {}
    labels = target_labels(targets)
    flags = vlm_multi or {}

    def image_vector(image: str) -> tuple[float, ...] | None:
        try:
            return embed_image(crop_target(image, labels, flags.get(image, False))[0])
        except _UnreadableImage:
            return None

    try:
        reference_vectors = [vector for image in references if (vector := image_vector(image)) is not None]
        if not reference_vectors:
            return {}
        return {
            candidate_id: _score(vector, reference_vectors, image=True)
            for candidate_id, image in candidates.items()
            if (vector := image_vector(image)) is not None
        }
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        logger.warning("local vision similarity failed: %s", error)
        return {}


def score_text_image_similarity(
    texts: list[str],
    candidates: dict[str, str],
    targets: str = "",
    vlm_multi: dict[str, bool] | None = None,
    *, object_query: str = "",
    evidence_out: dict[str, list[dict]] | None = None,
    knowledge: "SubjectFact | None" = None,
    original_only: bool = False,
) -> dict[str, int]:
    """텍스트 시각 특징을 영어 프롬프트로 바꿔 공개 사진(크롭)과 비교한다."""
    clean_texts = tuple(text.strip()[:120] for text in texts if isinstance(text, str) and text.strip())
    if not clean_texts or not candidates or not clip_available():
        return {}
    labels = target_labels(" ".join(clean_texts) + " " + targets)
    prompts = text_prompts(clean_texts, targets)
    object_labels = direct_subject_labels(object_query)
    anchor_prompts = tuple(f"a photo of {name}" for name in object_labels)
    if object_query and not anchor_prompts:
        anchor_prompts = text_prompts((object_query,), "")
    explicit_colors = requested_colors((object_query,)) if object_query else _COLOR_WORDS
    flags = vlm_multi or {}
    color_vectors = [
        index for index, prompt in enumerate(prompts)
        if " with " in prompt and prompt.split(" with ", 1)[1] in explicit_colors
    ]
    try:
        text_vectors = [embed_text(prompt) for prompt in prompts]
        anchor_vectors = [embed_text(prompt) for prompt in anchor_prompts]
        clue_vectors = []
        if evidence_out is not None:
            from .search_intent import visual_clues
            clues = visual_clues(object_query, knowledge)
            subject = next((clue.visual for clue in clues if clue.role == "target"), "")
            for clue in clues:
                base = subject if clue.role not in {"target", "scene"} else ""
                phrase = f"{base} with {clue.visual}" if base else clue.visual
                detail = embed_text("a close-up of " + clue.visual) if clue.role == "distinguishing" and base else None
                shape_vectors = None
                if subject and clue.role == "distinguishing" and clue.dimension == "shape":
                    motif = clue.visual.removesuffix(" shape")
                    shape_vectors = (
                        embed_text(f"a photo of a {subject} shaped like {motif}"),
                        embed_text(f"a close-up photo of {motif}"),
                        embed_text(f"a photo of a {subject}"),
                    )
                clue_vectors.append((clue, embed_text("a photo of " + phrase), detail, shape_vectors))
        has_scene = any(clue.role == "scene" for clue, *_ in clue_vectors)
        scores: dict[str, int] = {}
        for candidate_id, image in candidates.items():
            try:
                selected = image if original_only else crop_target(image, object_labels or labels, flags.get(image, False))[0]
                vector = embed_image(selected)
                scene_vector = embed_image(image) if has_scene else vector
            except _UnreadableImage:
                continue
            score = _score(vector, text_vectors)
            if anchor_vectors:
                # Inferred attributes can refine an object match but cannot establish one.
                object_score = _score(vector, anchor_vectors)
                score = min(object_score, round(0.8 * object_score + 0.2 * score))
            # 색상을 직접 말했으면 색상 프롬프트도 맞아야 높은 점수를 받는다.
            # 파란 카드에 '하얀 카드'라고 한 경우 객체 프롬프트만으로 90점이 나오지 않게 한다.
            if color_vectors:
                score = min(score, _score(vector, [text_vectors[index] for index in color_vectors]))
            scores[candidate_id] = score
            if evidence_out is not None:
                evidence_out[candidate_id] = []
                for clue, clue_vector, detail, shape_vectors in clue_vectors:
                    compared = scene_vector if clue.role == "scene" else vector
                    relevance = _score(compared, [clue_vector])
                    if detail:
                        relevance = min(relevance, _score(compared, [detail]))
                    contrast = {}
                    if shape_vectors:
                        shaped, motif, plain = shape_vectors
                        shape_similarity = min(_cosine(compared, shaped), _cosine(compared, motif))
                        contrast["contrast"] = round(shape_similarity - _cosine(compared, plain), 3)
                        relevance = max(relevance, min(_score(compared, [shaped]), _score(compared, [motif])))
                    # An embedding comparison is a weak signal even when the score is high.
                    evidence_out[candidate_id].append({
                        "id": clue.id, "role": clue.role, "basis": "photo", "state": "unknown",
                        "similarity": relevance, **contrast,
                    })
        return scores
    except (ValueError, OSError, RuntimeError, ImportError) as error:
        logger.warning("local vision text similarity failed: %s", error)
        return {}


def crop_notes(
    targets: str, candidates: dict[str, str], vlm_multi: dict[str, bool] | None = None
) -> dict[str, str]:
    """어느 후보에서 타깃을 크롭했는지 근거 문구를 만든다."""
    if not candidates or not yoloe_available():
        return {}
    labels = target_labels(targets)
    if not labels:
        return {}
    flags = vlm_multi or {}
    notes: dict[str, str] = {}
    for candidate_id, image in candidates.items():
        try:
            if crop_target(image, labels, flags.get(image, False))[1]:
                notes[candidate_id] = "사진에서 관심 물건 부분만 잘라 비교했어요."
        except (ValueError, OSError, RuntimeError, ImportError):
            continue
    return notes
