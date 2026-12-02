"""Local, deterministic intent used by public search and gallery prompt generation."""
from dataclasses import asdict, dataclass
from functools import lru_cache
import re
import unicodedata

from . import local_vision, name_terms


# Fixed public concepts only. Free-form names are never turned into official lookups.
PUBLIC_ENTITIES = {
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
RELATION = re.compile(r"모양|그림|무늬|문양|로고|프린트|캐릭터")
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


@lru_cache(maxsize=512)
def clues_for(query: str) -> tuple[Clue, ...]:
    text = normal(query)
    words = [(match.group(), match.start()) for match in WORD.finditer(text)]
    relation = next((match for match in RELATION.finditer(text)
                     if match.start() > 0 and any(position < match.start() for _, position in words)), None)
    findings: list[Clue] = []

    def add(kind: str, term: str, aliases: tuple[str, ...], visual: str = "", scope: str = "local") -> None:
        identity = (kind, compact(term), visual)
        if len(findings) < 12 and not any((c.role, compact(c.text), c.visual) == identity for c in findings):
            findings.append(Clue(str(len(findings)), kind, term, aliases, visual, scope))

    consumed = set()
    for canonical, (aliases, visual) in PUBLIC_ENTITIES.items():
        if any(compact(alias) in compact(text) for alias in aliases):
            # Only send a canonical, reviewed public token. Compound private forms stay local.
            exact = any(token in {canonical, *aliases} or SUFFIX.sub("", token) in {canonical, *aliases}
                        for token, _ in words)
            if not exact and not any(re.search(r"(?<![가-힣a-z0-9])" + re.escape(alias) + r"(?![가-힣a-z0-9])", text)
                                     for alias in aliases):
                continue
            add("distinguishing", canonical, aliases, visual, "public_entity")
            consumed.update(part for alias in aliases for part in WORD.findall(alias) if len(part) >= 2)
    for token, position in words:
        stem = SUFFIX.sub("", token)
        guesses = (token, stem)
        if any(guess in consumed for guess in guesses) or FILLER.fullmatch(token) or token.isnumeric():
            continue
        if re.fullmatch(r"\d+(?:년|월|일|시|분)", token):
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
        colors = local_vision.requested_colors((token,))
        if colors and (token.endswith("색") or any(guess in local_vision._VISUAL_FEATURE_MAP for guess in guesses)):
            color = colors[0]
            aliases = tuple(key for key, value in local_vision._VISUAL_FEATURE_MAP.items() if value == color)
            add("color", token, aliases, color)
            continue
        feature = next((local_vision._VISUAL_FEATURE_MAP[guess] for guess in guesses if guess in local_vision._VISUAL_FEATURE_MAP), "")
        label = next((local_vision._object_label(guess) for guess in guesses if guess), None)
        if relation and position < relation.start() and label:
            noun = token if local_vision._object_label(token) else stem
            add("distinguishing", noun, (noun,), label + " illustration")
        elif label:
            noun = next((guess for guess in guesses if local_vision.is_public_object_name(guess)), token)
            aliases = tuple(word for word, value in local_vision._LABEL_MAP.items() if value == label)
            add("target", noun, tuple(dict.fromkeys((noun, *aliases, label))), label, "public_item")
        elif feature and not RELATION.match(token):
            add("attribute", token, (token, stem) if len(stem) >= 2 else (token,), feature)
        elif stem.endswith(("역", "공항", "터미널", "정류장")) or token.endswith(("역", "공항", "터미널", "정류장", "에서")):
            term = stem if stem.endswith(("역", "공항", "터미널", "정류장")) or token.endswith("에서") else token
            add("context", term, (term,))
        elif RELATION.match(token):
            continue
        elif name_terms.is_person_name(token):
            add("private_text", token, (token,))
        elif relation and position < relation.start():
            add("distinguishing", token, (token,))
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


def intent_payload(query: str, filters: dict) -> dict:
    clues = clues_for(query)
    return {
        "version": 1,
        "inputMode": "text",
        "requiresPublicPhoto": requires_public_photo(query),
        "clues": [asdict(clue) for clue in clues],
        "explicitFilters": {key: value for key, value in filters.items() if value},
        "uncertainTarget": not any(clue.role == "target" for clue in clues),
        "referenceRelation": "preserve_with_text_changes" if re.search(r"(?:사진|이미지).{0,18}(?:비슷|같).{0,12}(?:하지만|다만|대신)", query) else None,
    }


def approved_public_terms(query: str) -> list[str]:
    clues = clues_for(query)
    return [clue.text for scope in ("public_entity", "public_item") for clue in clues if clue.scope == scope]


def visual_clues(query: str) -> tuple[Clue, ...]:
    return tuple(clue for clue in clues_for(query)
                 if clue.visual and clue.role in {"target", "color", "attribute", "distinguishing", "state", "scene"})


def text_evidence(query: str, row: dict) -> list[dict]:
    title = str(row.get("name") or "")
    description = " ".join(str(row.get(field) or "") for field in ("subject", "notes"))
    title_targets = {clue.visual for clue in clues_for(title) if clue.role == "target"}
    evidence = []
    for clue in clues_for(query):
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
        basis = next((key for key, value in fields if any(matches(value, alias) for alias in clue.aliases)), "")
        # Only an explicit comparable registry color can contradict a color clue.
        colors = local_vision.colors_from_label(row.get("color")) if clue.role == "color" else ()
        conflicts = (colors and clue.visual not in colors) or (
            clue.role == "target" and title_targets and clue.visual not in title_targets)
        state = "supported" if basis else "contradicted" if conflicts else "unknown"
        evidence.append({"id": clue.id, "role": clue.role, "state": state, "basis": basis or "text"})
    return evidence


def public_context_score(evidence: list[dict]) -> float | None:
    """Compare the same registry clues across every page of one search."""
    weights = {"target": 4, "distinguishing": 4, "context": 3, "color": 2,
               "attribute": 2, "state": 2, "scene": 2}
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
