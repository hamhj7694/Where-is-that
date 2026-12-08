import json
from unittest.mock import Mock

import httpx
import pytest
from pydantic import ValidationError

from app import ai_api, config, local_target_graph as target, search_intent


QUERY = "열쇠 말고 같이 두었던 시계를 찾습니다"


@pytest.fixture
def local_provider(monkeypatch):
    monkeypatch.setattr(config, "LOCAL_TARGET_GRAPH", True)
    client = httpx.Client
    handler = Mock()

    def connect(**kwargs):
        assert kwargs["base_url"] == "http://127.0.0.1:11434"
        assert kwargs["trust_env"] is False and kwargs["follow_redirects"] is False
        return client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(target.httpx, "Client", connect)
    return handler


def test_preparation_does_not_wait_for_model(local_provider):
    plan = ai_api.prepare_public_text(ai_api.PublicTextInput(query=QUERY))
    assert plan.intent["refineTargetLocally"]
    local_provider.assert_not_called()


@pytest.mark.parametrize("answer,status", [("시계", "selected"), ("등록되지 않은 새 단어", "abstained"), ("", "abstained")])
def test_only_original_clue_can_be_selected(local_provider, answer, status):
    local_provider.side_effect = [
        httpx.Response(200, json={"details": {"format": "gguf"}}),
        httpx.Response(200, json={"message": {"content": json.dumps({"target": answer})}}),
    ]
    result = ai_api.refine_public_target(ai_api.TargetQuery(query=QUERY))
    assert result == {"targetId": target.choices_for(QUERY).get(answer), "status": status}
    assert [c.args[0].url.path for c in local_provider.call_args_list] == ["/api/show", "/api/chat"]


def test_default_and_unambiguous_paths_never_call_model(monkeypatch, local_provider):
    assert target.refine("검은 지갑")["status"] == "skipped"
    assert target.refine("가방에 넣을 수 있게 작게 접히는 남색 우산")["status"] == "skipped"
    monkeypatch.setattr(config, "LOCAL_TARGET_GRAPH", False)
    assert target.refine(QUERY)["status"] == "skipped"
    local_provider.assert_not_called()


def test_remote_model_failure_and_busy_keep_baseline(local_provider):
    local_provider.side_effect = [httpx.Response(200, json={"remote_model": "cloud"}), httpx.ReadTimeout("offline")]
    assert target.refine(QUERY)["status"] == "unavailable"
    assert target.refine(QUERY)["status"] == "unavailable"
    with target._slot:
        assert target.refine(QUERY)["status"] == "busy"
    assert all(c.args[0].url.path == "/api/show" for c in local_provider.call_args_list)


def test_photo_and_private_data_fields_are_rejected():
    with pytest.raises(ValidationError):
        ai_api.TargetQuery(query=QUERY, images=["private-photo"])


def test_particle_only_is_recognized_for_known_objects():
    assert set(target.choices_for("가방은 찾았고 지갑만 잃어버렸어요")) == {"가방", "지갑"}


@pytest.mark.parametrize("query,carrier,motif", [
    ("남색 우산이 그려진 가방", "가방", "우산"),
    ("모자가 새겨진 우산", "우산", "모자"),
])
def test_depiction_keeps_both_carrier_and_visual_clue(query, carrier, motif, local_provider):
    intent = search_intent.intent_payload(query, {})
    assert intent["primaryItems"] == [carrier]
    assert intent["relation"] == "marked_item"
    assert any(c["text"] == motif and c["dimension"] == "print" and c["visual"] for c in intent["clues"])
    assert target.refine(query)["status"] == "skipped"
    local_provider.assert_not_called()
