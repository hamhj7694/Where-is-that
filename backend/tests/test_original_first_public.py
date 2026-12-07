from app import local_vision
from app.ai_api import region_candidate_ids
from app.ai_schemas import AiVisualMatchResult


def test_region_budget_uses_scores_independently_of_item_name_or_id(monkeypatch):
    monkeypatch.setattr(local_vision, "yoloe_available", lambda: True)
    for ids in (list("abcdef"), list("fedcba")):
        rows = [AiVisualMatchResult(id=key, imageSimilarity=score)
                for key, score in zip(ids, [80, 22, 43, 51, 48, 2])]
        assert region_candidate_ids("시계", rows) == [ids[3]]
        assert region_candidate_ids("우산", rows) == [ids[3]]
        assert not region_candidate_ids("", rows)


def test_original_frame_scores_without_detector(monkeypatch):
    monkeypatch.setattr(local_vision, "clip_available", lambda: True)
    monkeypatch.setattr(local_vision, "embed_image", lambda _: (1., 0.))
    monkeypatch.setattr(local_vision, "embed_text", lambda _: (1., 0.))
    def no_crop(*args): raise AssertionError("Original pass started the detector")
    monkeypatch.setattr(local_vision, "crop_target", no_crop)
    result = local_vision.score_text_image_similarity(["우산"], {"a":"frame","b":"other"}, object_query="우산", original_only=True)
    assert set(result) == {"a","b"}
