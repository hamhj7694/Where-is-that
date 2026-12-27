"""Local, deterministic intent used by public search and gallery prompt generation."""
from dataclasses import asdict, dataclass
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata

from . import local_vision, name_terms, search_period
from .public_knowledge import SubjectFact, label_spans, match_label


# Fixed public concepts only. Free-form names are never turned into official lookups.
PUBLIC_ENTITIES = {
    "킹콩": (("킹콩", "king kong"), "King Kong giant gorilla character"),
    "짱구": (("짱구", "신짱", "크레용신짱", "crayon shin chan", "shin-chan"), "Crayon Shin-chan cartoon print"),
    "하치와레": (("하치와레", "hachiware"), "Hachiware blue-eared white cat cartoon print"),
    "치이카와": (("치이카와", "chiikawa"), "Chiikawa cartoon print"),
    "헬로키티": (("헬로키티", "헬로 키티", "hello kitty"), "Hello Kitty cartoon print"),
    "스누피": (("스누피", "snoopy"), "Snoopy cartoon print"),
    "피카츄": (("피카츄", "pikachu"), "Pikachu cartoon print"),
    "신한카드": (("신한카드", "신한 카드", "shinhan card"), "Shinhan logo"),
}
SCENES = {
    "바다": "ocean", "파도": "waves", "해안": "coast", "해변": "beach", "절벽": "cliff",
    "노을": "sunset", "일몰": "sunset", "야경": "night cityscape", "구름": "clouds",
    "산책": "walking", "달리는": "running", "눈밭": "snowy landscape",
}
STATE_WORDS = {
    "고장": "damaged", "찢어진": "torn", "긁힌": "scratched", "깨진": "broken", "구겨진": "crumpled",
}
WORD = re.compile(r"[가-힣A-Za-z0-9][가-힣A-Za-z0-9-]*")
SUFFIX = re.compile(r"(?:에서|에는|으로|이나|하고|처럼|까지|부터|을|를|은|는|이|가|에|와|과|도)$")
RELATION = re.compile(r"모양|그림|무늬|문양|로고|프린트|캐릭터|도안|자수|각인")
PRINTED_TEXT = re.compile(r'[“"「]([가-힣A-Za-z0-9 -]{1,28})[”"」]\s*(?:글자|문구|글씨|각인)')
_COMMON_FORMS = (
    (("곰돌이", "곰 모양", "곰인형", "곰 인형"), "bear shape", "shape"),
    (("네모난", "사각형", "네모 모양"), "rectangular shape", "shape"),
    (("동그란", "원형", "동그라미 모양"), "round shape", "shape"),
    (("타원형", "타원 모양"), "oval shape", "shape"),
    (("접이식", "접히는"), "folding shape", "shape"),
    (("세모난", "삼각형"), "triangular shape", "shape"),
    (("투명", "투명한"), "transparent material", "material"),
    (("나무", "목재", "나무로 된"), "wooden material", "material"),
    (("고무", "고무로 된"), "rubber material", "material"),
    (("세로 줄무늬", "가로 줄무늬", "줄무늬"), "stripe pattern", "pattern"),
    (("체크무늬", "격자 무늬", "격자무늬"), "checkerboard pattern", "pattern"),
)
_MATERIALS = frozenset(("leather", "fabric", "metal"))
_MARKS = frozenset(("pattern", "print", "logo", "text"))
_GARMENT_WORDS = frozenset(("상의", "윗옷", "하의"))
_RELATION_KIND = {"모양":"shape", "로고":"logo", "각인":"mark", "무늬":"pattern", "문양":"pattern"}
FILLER = re.compile(r"찾\w*|잃\w*|분실\w*|습득\w*|있\w*|없\w*|보이\w*|생겼\w*|같\w*|비슷\w*|"
                    r"사진|이미지|물건|물품|관련|있는|그려진|달린|난|때|경|하지만|빼고|제외|일|년|월")


@dataclass(frozen=True)
class Clue:
    id: str
    role: str
    text: str
    aliases: tuple[str, ...]
    visual: str = ""
    scope: str = "local"
    dimension: str = ""
    origin: str = "input"


def normal(text: object) -> str:
    return unicodedata.normalize("NFKC", str(text or "")).lower()


def compact(text: object) -> str:
    return re.sub(r"[\s_\-]+", "", normal(text))


def matches(text: str, alias: str) -> bool:
    word = compact(alias)
    if not word:
        return False
    if len(word) > 1:
        return word in compact(text)
    return any(SUFFIX.sub("", token) == word or token == word for token in WORD.findall(normal(text)))


def _target_field(text: str, aliases: tuple[str, ...]) -> str:
    """Look for an independent occurrence before declaring a compound collision."""
    value = normal(text)
    collision = False
    for alias in aliases:
        if not matches(value, alias):
            continue
        if re.fullmatch("[a-z -]+", alias):
            if re.search(r"(?<![a-z])" + re.escape(alias) + r"s?(?![a-z])", value):
                return "supported"
            collision = True
        elif len(alias) < 2 or not re.fullmatch("[가-힣]+", alias):
            return "supported"
        elif alias not in value:
            # A spaced spelling can be legitimate, but two unrelated words
            # in adjacent fields or across a word boundary prove no conflict.
            if re.search(r"(?<![가-힣])" + r"\s*".join(alias) + r"(?![가-힣])", value):
                return "supported"
        elif local_vision.has_object_word(value, alias):
            return "supported"
        else:
            collision = True
    return "contradicted" if collision else "unknown"


# Local catalog stores organizational labels and their public IDs, never user inputs.
@lru_cache(maxsize=1)
def _fashion_labels() -> dict:
    path = Path(__file__).with_name("public_fashion_labels.json")
    return json.loads(path.read_text(encoding="utf8"))["labels"]


FASHION_ITEMS = frozenset(("wallet", "handbag", "backpack", "briefcase", "clutch bag", "shoe", "sneaker",
                           "dress shoe", "shirt", "pants", "clothing", "coat", "jacket", "hat", "scarf",
                           "sunglasses", "wristwatch", "necklace", "earring", "bracelet", "ring"))


@lru_cache(maxsize=256)
def catalog_brand(query: str) -> tuple[str, str] | None:
    # A bare name, owner statement or arbitrary query substring cannot authorize a brand lookup.
    words = normal(query).split()
    explicit = len(words) == 3 and words[0] in {"브랜드", "브랜드:"}
    if explicit:
        words = words[1:]
    if len(words) != 2 or local_vision._object_label(words[1]) not in FASHION_ITEMS:
        return None
    ko = words[0]
    entry = _fashion_labels().get(ko)
    if not entry or (not explicit and local_vision.is_public_object_name(ko)):
        return None
    return ko, entry[1]


def public_catalog_terms(query: str) -> tuple[str, ...]:
    brand = catalog_brand(query)
    if not brand:
        return ()
    ko, en = brand
    # For name-like Korean spellings only the independently sourced company label
    # is eligible. The Korean spelling stays local unless explicitly identified as a brand.
    if name_terms.person_name(ko) and not normal(query).startswith(("브랜드 ", "브랜드: ")):
        return (en,)
    return (ko, en)


# A storage relation has a grammatical direction. The noun before "에" is
# the container; before an attributive "을 넣을 수 있는" it is the contents.
_STORAGE_RELATION = re.compile(
    r"(?<![가-힣A-Za-z0-9])(?P<noun>[가-힣]+?)"
    r"(?:(?:\s*(?:안|속))?에(?:는|도)?\s*(?:쏙\s*)?"
    r"(?:넣(?:을\s*수\s*있(?:게|는|도록)|는|은|어\s*(?:둔|놓은)|었[가-힣]*)|들어가(?:는|도록)|들어간|있던|들어\s*있던)"
    r"|(?P<contents>(?:을|를)\s*(?:넣(?:을\s*수\s*있는|는|은|어\s*(?:둔|놓은))|담(?:을\s*수\s*있는|는|은))|(?:이|가)\s*들어가는))"
    r"(?=\s|[.,!?]|$)"
)


# Only resolve explicit corrections with two independently recognized object
# nouns. Never turn an ambiguous negation or a color guess into an exclusion.
_CORRECTION = re.compile(
    r"(?<!\w)(?P<noun>[가-힣]+?)(?:(?:이|가|은|는)?\s*아니(?:라|고)|(?:이|가)?\s*아닌|(?:을|를)?\s*말고)"
    r"(?=\s|,)\s*,?\s*"
)


def _corrected_query(query: str) -> str | None:
    matches = list(_CORRECTION.finditer(query))
    if not matches:
        return None
    if len(matches) != 1 or not local_vision.is_public_object_name(matches[0]["noun"]):
        return query
    match = matches[0]
    rest = query[match.end():]
    words = re.split(r"[.,!?]", rest, 1)[0].split()
    if words and local_vision.requested_colors((words[0],)):
        words = words[1:]
    if not words or _STORAGE_RELATION.match(rest):
        return query
    noun = re.sub(r"[을를이가은는]$", "", words[0])
    if not any(c.role == "target" and c.text in (noun, words[0]) for c in clues_for(rest)):
        return query
    prefix = query[:match.start()]
    modifier = re.search(r"([가-힣]+)\s+$", prefix)
    if modifier and local_vision.requested_colors((modifier[1],)):
        prefix = prefix[:modifier.start()]
    return (prefix + rest).strip()


@lru_cache(maxsize=512)
def focused_item_query(query: str) -> str:
    """Keep the original interpretation unless an independent target survives."""
    corrected = _corrected_query(query)
    if corrected is not None:
        return corrected
    spans = []
    for match in _STORAGE_RELATION.finditer(query):
        if not local_vision.is_public_object_name(match["noun"]):
            continue
        if match["contents"] and not any(local_vision._object_label(word) for word in
                                         WORD.findall(re.split(r"[.,!?]", query[match.end():], 1)[0])[:4]):
            continue
        start = match.start()
        # A color immediately qualifying the container does not describe its contents.
        modifier = re.search(r"([가-힣]+)\s+$", query[:start])
        if modifier and local_vision.requested_colors((modifier[1],)):
            start = modifier.start()
        spans.append((start, match.end()))
    if not spans:
        return query
    parts = []
    cursor = 0
    for start, end in spans:
        parts.append(query[cursor:start])
        cursor = end
    remaining = " ".join(" ".join([*parts, query[cursor:]]).split())
    if any(clue.role == "target" for clue in clues_for(remaining)):
        return remaining
    return query


@lru_cache(maxsize=512)
def clues_for(query: str, fact: SubjectFact | None = None) -> tuple[Clue, ...]:
    text = re.sub(
        r"(?<=[가-힣])(모양|그림|무늬|문양|로고|도안|자수|각인)(?=(?:의|이|가|을|를)?(?:\s|$))",
        r" \1", " ".join(normal(query).split()),
    )
    words = [(match.group(), match.start()) for match in WORD.finditer(text)]
    relation = next((match for match in RELATION.finditer(text)
                     if match.start() > 0 and any(position < match.start() for _, position in words)), None)
    # An explicitly depicted object modifies its carrier. Only resolve the relation
    # locally when both adjacent nouns are recognized; longer phrases can stay ambiguous.
    depicted = {match.start(1): match for match in re.finditer(
        r"(?<!\w)([가-힣]+?)[이가]\s+(그려진|새겨진|수놓인)\s+([가-힣]+)", text,
    ) if local_vision.is_public_object_name(match[1]) and local_vision._object_label(match[3])}
    findings: list[Clue] = []

    def add(kind: str, term: str, aliases: tuple[str, ...], visual: str = "", scope: str = "local",
            dimension: str = "", origin: str = "input") -> None:
        identity = (kind, compact(term), visual)
        if len(findings) < 12 and not any((c.role, compact(c.text), c.visual) == identity for c in findings):
            findings.append(Clue(str(len(findings)), kind, term, aliases, visual, scope, dimension, origin))

    consumed: set[int] = set()
    consumed.update(match.start(2) for match in depicted.values())

    def consume(matched: tuple[str, ...]) -> None:
        for alias in matched:
            for start, end in label_spans(text, alias):
                consumed.update(position for _, position in words if start <= position < end)

    if fact and any(match_label(text, name) for name in fact.names):
        add("distinguishing", fact.canonical, fact.names, fact.visual_hint, dimension=fact.kind, origin="verified_public")
        consume(fact.names)
    brand = catalog_brand(query)
    if brand and not (fact and any(match_label(query, alias) for alias in fact.names)):
        ko, en = brand
        add("distinguishing", ko, (ko, en), en + " logo", dimension="brand", origin="local_catalog")
        consume((ko,))
        consumed.update(position for word, position in words if word == "브랜드")
    for canonical, (aliases, visual) in PUBLIC_ENTITIES.items():
        if any(compact(alias) in compact(text) for alias in aliases):
            # Only send a canonical, reviewed public token. Compound private forms stay local.
            exact = any(token in {canonical, *aliases} or SUFFIX.sub("", token) in {canonical, *aliases}
                        for token, _ in words)
            if not exact and not any(re.search(r"(?<![가-힣a-z0-9])" + re.escape(alias) + r"(?![가-힣a-z0-9])", text)
                                     for alias in aliases):
                continue
            selected = tuple(alias for alias in (canonical, *aliases) if match_label(text, alias))
            if not selected or (fact and set(map(compact, aliases)) & set(map(compact, fact.names))):
                continue
            add("distinguishing", canonical, aliases, visual, "public_entity",
                "product" if visual.endswith("logo") else "character", "local_lexicon")
            consume(selected)

    for aliases, visual, dimension in _COMMON_FORMS:
        matched = tuple(alias for alias in aliases if match_label(text, alias))
        if matched:
            add("attribute", matched[0], aliases, visual, dimension=dimension)
            consume(matched)
            if dimension == "shape" and any(alias == "곰인형" for alias in matched):
                add("target", "인형", ("인형", "stuffed toy"), "stuffed toy", "public_item")
    for printed in PRINTED_TEXT.finditer(text):
        add("attribute", printed[1], (printed[1],), dimension="printed_text")
        consumed.update(position for _, position in words if printed.start() <= position < printed.end())
    date_spans = search_period.time_expression_spans(text)
    specific_clothing = any(token in _GARMENT_WORDS for token, _ in words)
    for token, position in words:
        stem = SUFFIX.sub("", token)
        if token.endswith("만") and local_vision.is_public_object_name(token[:-1]):
            stem = token[:-1]
        guesses = (token, stem)
        if position in consumed or FILLER.fullmatch(token) or token.isnumeric() or (specific_clothing and token in {"옷", "의류"}):
            continue
        if any(start <= position < end for start, end in date_spans) or re.fullmatch(r"\d+(?:년|월|일|시|분)", token):
            add("time", token, (token,))
            continue
        if any(guess in SCENES for guess in guesses):
            term = next(guess for guess in guesses if guess in SCENES)
            if relation is None or position > relation.start():
                add("scene", term, (term,), SCENES[term])
                continue
        if any(guess in STATE_WORDS for guess in guesses):
            term = next(guess for guess in guesses if guess in STATE_WORDS)
            add("state", term, (term,), STATE_WORDS[term])
            continue
        # A two-syllable family-name spelling on its own remains a private-text clue.
        # In front of an item, the same spelling can be a visual modifier.
        if (name_terms.person_name(token) and local_vision._VISUAL_FEATURE_MAP.get(token) in local_vision._COLOR_WORDS
                and not local_vision.is_public_object_name(token)
                and not any(local_vision._object_label(word) for word, pos in words if pos > position)):
            add("private_text", token, (token,))
            continue
        colors = local_vision.requested_colors((token,))
        if colors and (token.endswith("색") or any(guess in local_vision._VISUAL_FEATURE_MAP for guess in guesses)):
            color = colors[0]
            aliases = tuple(key for key, value in local_vision._VISUAL_FEATURE_MAP.items() if value == color)
            add("color", token, aliases, color)
            continue
        feature = next((local_vision._VISUAL_FEATURE_MAP[guess] for guess in guesses if guess in local_vision._VISUAL_FEATURE_MAP), "")
        label = local_vision._object_label(token) or local_vision._object_label(stem)
        if position in depicted and label:
            noun = depicted[position][1]
            add("distinguishing", noun, (noun,), label + " illustration", dimension="print")
        elif relation and position < relation.start() and label:
            noun = token if local_vision._object_label(token) else stem
            relation_kind = _RELATION_KIND.get(relation.group(), "print")
            detail = label + (" shape" if relation_kind == "shape" else " logo" if relation_kind == "logo" else " illustration")
            add("distinguishing", noun, (noun,), detail, dimension=relation_kind)
        elif label:
            noun = next((guess for guess in guesses if local_vision.is_public_object_name(guess)), token)
            aliases = tuple(word for word, value in local_vision._LABEL_MAP.items() if value == label)
            add("target", noun, tuple(dict.fromkeys((noun, *aliases, label))), label, "public_item")
        elif feature and not RELATION.match(token):
            dimension = "material" if feature in _MATERIALS else "mark" if feature in _MARKS else "feature"
            add("attribute", token, (token, stem) if len(stem) >= 2 else (token,), feature, dimension=dimension)
        elif stem.endswith(("역", "공항", "터미널", "정류장")) or token.endswith(("역", "공항", "터미널", "정류장", "에서")):
            term = stem if stem.endswith(("역", "공항", "터미널", "정류장")) or token.endswith("에서") else token
            add("context", term, (term,))
        elif RELATION.match(token):
            continue
        elif name := name_terms.person_name(token):
            add("private_text", name, (name,))
        elif relation and position < relation.start():
            add("distinguishing", token, (token,), dimension=_RELATION_KIND.get(relation.group(), "print"))
        else:
            add("uncertain", token, (token,))
    return tuple(findings)


def requires_public_photo(query: str, features: tuple[str, ...] = ()) -> bool:
    # A plain object, date, location, or owner text can be matched against the record.
    if features or re.search(
        r"모양|그림|무늬|문양|로고|프린트|캐릭터|접이식|접히|뚜껑|손잡이|장식|투명|형태|가죽|금속|긁히|긁힌|찢어|깨진|구겨|printed|pattern|logo|shaped|folding|transparent",
        query, re.IGNORECASE,
    ):
        return True
    return any(clue.role in {"distinguishing", "color", "attribute", "state", "scene"} for clue in clues_for(query))


def intent_payload(query: str, filters: dict, fact: SubjectFact | None = None) -> dict:
    query = focused_item_query(query)
    clues = clues_for(query, fact)
    targets = [clue for clue in clues if clue.role == "target"]
    unresolved = [clue for clue in clues if clue.role == "uncertain"
                  or clue.role == "distinguishing" and not clue.visual]
    # Do not promote an unknown word or a private-name candidate to a brand.
    lookup_reason = "clarify_design_or_name" if targets and unresolved else "local_understanding"
    matched_fact = fact if fact and any(clue.origin == "verified_public" for clue in clues) else None
    if matched_fact:
        lookup_reason = "verified_knowledge"
    return {
        "version": 2,
        "primaryItems": [clue.text for clue in targets],
        "relation": "marked_item" if targets and (RELATION.search(query) or any(c.dimension == "print" for c in clues))
                    else "multiple_objects" if len(targets) > 1 else None,
        "lookupAdvice": lookup_reason,
        "unresolved": [{"text": clue.text, "hypotheses": ["label_or_alias", "visual_description"]}
                       for clue in unresolved[:3]],
        "publicKnowledge": None if not matched_fact else {
            "kind": matched_fact.kind, "canonical": matched_fact.canonical, "aliases": matched_fact.aliases,
            "relatedProducts": matched_fact.product_types, "visibleDetails": matched_fact.visible_details,
            "representativeColors": matched_fact.representative_colors, "source": matched_fact.source_url,
            "checkedAt": matched_fact.checked_at.isoformat(), "trust": matched_fact.trust,
        },
        "inputMode": "text",
        "requiresPublicPhoto": requires_public_photo(query) or bool(matched_fact and matched_fact.visible_details),
        "clues": [asdict(clue) for clue in clues],
        "explicitFilters": {key: value for key, value in filters.items() if value},
        "uncertainTarget": not any(clue.role == "target" for clue in clues),
        "referenceRelation": "preserve_with_text_changes" if re.search(r"(?:사진|이미지).{0,18}(?:비슷|같).{0,12}(?:하지만|다만|대신)", query) else None,
    }


def approved_public_terms(query: str) -> list[str]:
    clues = clues_for(focused_item_query(query))
    return [clue.text for scope in ("public_entity", "public_item") for clue in clues if clue.scope == scope]


def visual_clues(query: str, fact: SubjectFact | None = None) -> tuple[Clue, ...]:
    return tuple(clue for clue in clues_for(query, fact)
                 if clue.visual and clue.role in {"target", "color", "attribute", "distinguishing", "state", "scene"})


def text_evidence(query: str, row: dict, fact: SubjectFact | None = None) -> list[dict]:
    query = focused_item_query(query)
    title = str(row.get("name") or "")
    description = " ".join(str(row.get(field) or "") for field in ("subject", "notes"))
    title_targets = {clue.visual for clue in clues_for(title) if clue.role == "target"}
    evidence = []
    for clue in clues_for(query, fact):
        fields = [("title", title), ("description", description)]
        if clue.role == "target":
            fields.append(("category", str(row.get("category") or "")))
        elif clue.role == "color":
            fields.append(("color", str(row.get("color") or "")))
        elif clue.role == "context":
            # The location where an item was found is separate from where it is kept.
            fields = [("location", str(row.get("foundPlace") or ""))]
        elif clue.role == "time":
            evidence.append({"id": clue.id, "role": clue.role, "state": "unknown", "basis": "text"})
            continue
        exact = clue.origin in {"verified_public", "local_lexicon", "local_catalog"} or clue.dimension in {"printed_text", "shape", "material", "pattern"}
        matcher = match_label if exact else matches
        compound_conflict = False
        if clue.role == "target":
            states = [(key, _target_field(value, clue.aliases)) for key, value in fields]
            basis = next((key for key, state in states if state == "supported"), "")
            compound_conflict = any(state == "contradicted" for _, state in states)
        else:
            basis = next((key for key, value in fields if any(matcher(value, alias) for alias in clue.aliases)), "")
        # Only an explicit comparable registry color can contradict a color clue.
        colors = local_vision.colors_from_label(row.get("color")) if clue.role == "color" else ()
        conflicts = compound_conflict or (colors and clue.visual not in colors) or (
            clue.role == "target" and title_targets and clue.visual not in title_targets
            and not (clue.visual == "clothing" and title_targets & {"shirt", "pants"}))
        state = "supported" if basis else "contradicted" if conflicts else "unknown"
        evidence.append({"id": clue.id, "role": clue.role, "state": state, "basis": basis or "text"})
    return evidence


def public_context_score(evidence: list[dict]) -> float | None:
    """Compare the same registry clues across every page of one search."""
    weights = {"target": 4, "distinguishing": 4, "context": 3, "color": 2,
               "attribute": 2, "state": 2, "scene": 2, "uncertain": 2}
    if not any(clue["role"] == "target" for clue in evidence):
        weights.pop("uncertain")
    signals = {"title": 1.0, "description": 0.9, "location": 1.0, "color": 1.0,
               "category": 0.5}
    if any(clue["role"] == "private_text" for clue in evidence):
        # The lexical ranker supports masked public names.
        return None
    total = sum(weights.get(clue["role"], 0) for clue in evidence)
    if not total:
        return None
    score = sum(weights.get(clue["role"], 0) * signals.get(clue["basis"], 0)
                for clue in evidence if clue["state"] == "supported")
    return round(100 * score / total, 2)


def evidence_tier(evidence: list[dict], photos: list[dict] | None = None) -> int:
    target = [clue for clue in evidence if clue["role"] == "target"]
    extra = [clue for clue in evidence if clue["role"] in {"distinguishing", "color", "attribute", "state", "scene", "uncertain"}]
    if any(clue["state"] == "contradicted" for clue in evidence):
        return 0
    target_matches = [clue for clue in target if clue["state"] == "supported"]
    extra_matches = [clue for clue in extra if clue["state"] == "supported"]
    if (target or extra) and len(target_matches) == len(target) and len(extra_matches) == len(extra):
        return 3
    similar = {clue["id"] for clue in photos or [] if clue.get("similarity", 0) >= 65}
    target_supported = bool(target_matches) or any(clue["id"] in similar for clue in target)
    extra_supported = bool(extra_matches) or any(clue["id"] in similar for clue in extra)
    if (not target or target_supported) and extra_supported:
        return 2
    return 1 if target_supported or (not target and extra_supported) else 0
