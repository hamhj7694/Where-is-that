from io import BytesIO

import httpx
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from app import main, public_photo_api


def png(color: str, description: str = "") -> bytes:
    pixels = Image.new("RGB", (16, 12), color)
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("Description", description)
    with BytesIO() as buffer:
        pixels.save(buffer, format="PNG", pnginfo=metadata)
        return buffer.getvalue()


def test_public_photo_fingerprints_compare_pixels_and_keep_other_records(monkeypatch):
    base = "https://minwon24.police.go.kr"
    images = {
        "/first.png": png("blue", "first record"),
        "/copy.png": png("blue", "second record"),
        "/different.png": png("red"),
    }
    assert images["/first.png"] != images["/copy.png"]
    called = []

    def serve(request):
        called.append(request.url.host)
        if request.url.path == "/redirect.png":
            return httpx.Response(302, headers={"location": "https://example.invalid/other.png"})
        return httpx.Response(200, content=images[request.url.path], headers={"content-type": "image/png"})

    public_photo_api._download_fingerprint.cache_clear()
    with httpx.Client(transport=httpx.MockTransport(serve), follow_redirects=False) as photos:
        monkeypatch.setattr(public_photo_api, "_client", photos)
        with TestClient(main.app) as client:
            response = client.post("/api/lostfound/photos/fingerprints", json={"urls": [
                base + "/first.png", base + "/copy.png", base + "/different.png",
                base + "/redirect.png", "https://example.invalid/photo.png",
            ]})
    public_photo_api._download_fingerprint.cache_clear()

    assert response.status_code == 200
    result = response.json()["fingerprints"]
    assert result[base + "/first.png"] == result[base + "/copy.png"]
    assert result[base + "/first.png"] != result[base + "/different.png"]
    assert set(result) == {base + path for path in images}
    assert called == ["minwon24.police.go.kr"] * 4


def test_browser_thumbnails_share_only_successful_same_size_downloads(monkeypatch):
    from collections import OrderedDict
    from concurrent.futures import ThreadPoolExecutor
    import time

    now = [100.]
    calls = []
    monkeypatch.setattr(public_photo_api, "monotonic", lambda: now[0])
    monkeypatch.setattr(public_photo_api, "_recent_thumbnails", OrderedDict())
    monkeypatch.setattr(public_photo_api.config, "VISUAL_MATCH_THUMBNAIL_SIDE", 512)
    monkeypatch.setattr(public_photo_api.config, "VISUAL_MATCH_THUMBNAIL_QUALITY", 70)

    def download(url):
        calls.append(url)
        time.sleep(.01)
        return png("blue") if len(calls) > 1 else b"broken"

    monkeypatch.setattr(public_photo_api, "_download_public_bytes", download)
    url = "https://www.lost112.go.kr/test/public-shared.jpg"
    read = public_photo_api.read_public_thumbnail
    assert read(url) == (None, "decode")
    with ThreadPoolExecutor(max_workers=4) as pool:
        photos = list(pool.map(read, [url] * 4))
    assert len(set(photos)) == 1 and photos[0][0] and len(calls) == 2
    assert public_photo_api.recent_public_thumbnail(url) is None
    assert read(url, side=512, quality=70)[0]
    assert len(calls) == 3
    assert read(url) == photos[0] and len(calls) == 3
    now[0] += 301
    assert read(url)[0] and len(calls) == 4
