from concurrent.futures import ThreadPoolExecutor
import sys
from threading import Event, Lock
from types import SimpleNamespace

from app import local_vision


def test_concurrent_photo_batches_share_one_cold_clip_model(monkeypatch):
    first_load, second_at_lock, finish_load = Event(), Event(), Event()
    loads = []

    class ObservedLock:
        def __init__(self):
            self.lock = Lock()

        def __enter__(self):
            if first_load.is_set():
                second_at_lock.set()
            self.lock.acquire()

        def __exit__(self, *_):
            self.lock.release()

    def create_model(*_args, **_kwargs):
        loads.append(object())
        first_load.set()
        assert finish_load.wait(5)
        return SimpleNamespace(eval=lambda: None), None, object()

    cache = local_vision._load_clip_bundle
    cache.cache_clear()
    monkeypatch.delenv("DASICHATDA_DEVICE_PROCESS", raising=False)
    monkeypatch.setattr(local_vision, "_CLIP_LOAD_LOCK", ObservedLock())
    monkeypatch.setitem(sys.modules, "open_clip", SimpleNamespace(
        create_model_and_transforms=create_model, get_tokenizer=lambda _: object(),
    ))
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(local_vision._clip_bundle)
            assert first_load.wait(5)
            second = pool.submit(local_vision._clip_bundle)
            try:
                assert second_at_lock.wait(5)
            finally:
                finish_load.set()
            assert first.result(timeout=5) is second.result(timeout=5)
        assert len(loads) == 1
    finally:
        cache.cache_clear()
