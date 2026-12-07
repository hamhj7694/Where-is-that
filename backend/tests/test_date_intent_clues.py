import pytest

from app import search_intent


@pytest.mark.parametrize("date_text", ["7일전에", "한 달 전에", "저번주에", "어제", "2026년 11월 27일에"])
def test_recognized_loss_date_does_not_weaken_the_item_match(date_text):
    basic = "킹콩 인형"
    query = f"{basic} {date_text} 잃어버렸어."
    record = {"name": "킹콩 인형"}
    assert search_intent.evidence_tier(search_intent.text_evidence(query, record)) == search_intent.evidence_tier(
        search_intent.text_evidence(basic, record),
    )
    assert search_intent.intent_payload(query, {})["unresolved"] == []


def test_reference_to_spelling_on_the_item_remains_literal():
    clues = search_intent.clues_for('"어제" 글자가 적힌 인형')
    assert any(clue.text == "어제" and clue.dimension == "printed_text" for clue in clues)
