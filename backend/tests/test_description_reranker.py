from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app import ai_api, description_reranker


app = FastAPI()
app.include_router(ai_api.router)
client = TestClient(app)
route = "/api/ai/search/rerank-descriptions-local"
payload = {"query": "토끼가 그려진 필통", "candidates": [
    {"id": "a", "text": "필통"}, {"id": "b", "text": "토끼 그림이 있는 필통"}]}


def test_optional_model_and_plan_agree(monkeypatch):
    monkeypatch.delenv("GEUGEO_DESCRIPTION_RERANKER_DIR", raising=False)
    plan = client.post("/api/ai/search/prepare-local", json={"query": payload["query"]}).json()
    assert not plan["intent"].get("descriptionReranker")
    assert client.post(route, json=payload).status_code == 503


@pytest.mark.parametrize("candidates", [
    [payload["candidates"][0]] * 2, [{"id": str(i), "text": "기록"} for i in range(13)],
    [{**payload["candidates"][0], "imageUrl": "private"}, payload["candidates"][1]],
])
def test_invalid_batch_rejected(candidates):
    assert client.post(route, json={**payload, "candidates": candidates}).status_code == 422


def test_busy_and_failed_comparisons_release_slot(monkeypatch, tmp_path):
    monkeypatch.setattr(description_reranker, "configured_directory", lambda: tmp_path)
    class Model:
        def score(self, query, documents):
            assert query == payload["query"]
            assert documents == ["필통", "토끼 그림이 있는 필통"]
            return [-1.5, 2.0]

    def broken(_directory):
        raise RuntimeError("model unavailable")

    with description_reranker.inference_slot:
        assert client.post(route, json=payload).status_code == 429
    monkeypatch.setattr(description_reranker, "load_model", broken)
    assert client.post(route, json=payload).status_code == 503
    monkeypatch.setattr(description_reranker, "load_model", lambda _: Model())
    assert client.post(route, json=payload).json() == {"scores": {"a": -1.5, "b": 2.0}}
