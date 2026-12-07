import pytest

from app import local_vision, police_api


@pytest.mark.parametrize(("word", "label"), [
    ("당근", "carrot"), ("토마토", "tomato"), ("칫솔", "toothbrush"),
    ("연필", "pencil"), ("브로콜리", "broccoli"), ("망고", "mango"),
    ("구슬", "bead"), ("유리구슬", "glass marble"), ("공깃돌", "gonggi game pieces"),
])
def test_public_name_and_visual_prompt_share_the_same_noun(word, label):
    query = f"비공개메모 {word}를 잃어버렸어요"
    terms = police_api._public_text_query_terms(query)
    assert police_api._public_lookup_keywords(terms) == [word]
    assert label in local_vision.direct_object_labels(word + "를")
    assert "a photo of " + label in local_vision.text_prompts((word + "를",), "")


def test_no_public_name_is_extracted_from_private_substrings():
    assert not police_api._public_lookup_keywords(["비공개당근주소", "01012345678"])
    assert "carrot" not in local_vision.direct_object_labels("비공개당근주소")


def test_unknown_name_search_filters_the_broad_feed_without_sending_private_text(monkeypatch):
    calls = []

    def read(source, keyword, page, rows):
        calls.append(keyword)
        record = {"subject": "", "category": "", "foundDate": "2026-11-28"}
        return {
            "items": [
                {**record, "id": source + ":matching", "name": "기타물품", "notes": "가명단서 표기"},
                {**record, "id": source + ":other", "name": "일반 지갑"},
            ],
            "totalCount": 300,
        }

    monkeypatch.setattr(police_api, "search", read)
    result = police_api.search_all("가명단서", minimize_lookup=True)

    assert calls == ["", ""]
    assert {item["id"] for item in result["items"]} == {"police:matching", "portal:matching"}
    assert result["total"] == 2
    assert result["hasMore"]
