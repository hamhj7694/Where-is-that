from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from time import monotonic
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from typing import Annotated
import base64
from urllib.parse import urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from . import config, police_api

router = APIRouter(prefix="/api/lostfound", tags=["Lost found"])
_MAX_PIXELS = 16_000_000
_IMAGE_TYPES = {"image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/bmp"}
_recent_thumbnails: OrderedDict[str, tuple[float, str]] = OrderedDict()
_thumbnail_lock = Lock()
_workers = ThreadPoolExecutor(max_workers=6, thread_name_prefix="public-photo")
_client = httpx.Client(
    timeout=config.VISUAL_MATCH_FETCH_TIMEOUT,
    limits=httpx.Limits(max_connections=6, max_keepalive_connections=6),
    follow_redirects=False,
)


class PhotoFingerprintRequest(BaseModel):
    urls: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(max_length=16)


class PublicThumbnailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    urls: list[Annotated[str, Field(min_length=1, max_length=500)]] = Field(min_length=1, max_length=8)


def _public_photo_url(url: str) -> str | None:
    normalized = police_api._image_key(url)
    try:
        parsed = urlsplit(normalized)
        if (
            parsed.scheme not in {"http", "https"}
            or parsed.hostname not in config.VISUAL_MATCH_ALLOWED_HOSTS
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in {None, 443 if parsed.scheme == "https" else 80}
        ):
            return None
        return urlunsplit(("https", parsed.hostname, parsed.path, parsed.query, ""))
    except ValueError:
        return None


def _fingerprint(data: bytes) -> str:
    with Image.open(BytesIO(data)) as original:
        if original.width * original.height > _MAX_PIXELS or getattr(original, "is_animated", False):
            return "file:" + sha256(data).hexdigest()
        image = ImageOps.exif_transpose(original).convert("RGBA")
        digest = sha256(f"{image.width}x{image.height}:".encode("ascii"))
        digest.update(image.tobytes())
        return "pixels:" + digest.hexdigest()


class PublicPhotoPayloadError(ValueError):
    pass


def _download_public_bytes(url: str) -> bytes:
    with _client.stream("GET", url) as response:
        response.raise_for_status()
        media_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        generic_binary = media_type == "application/octet-stream"
        if media_type not in _IMAGE_TYPES and not generic_binary:
            raise PublicPhotoPayloadError("mime")
        data = bytearray()
        for chunk in response.iter_bytes(chunk_size=64 * 1024):
            if len(data) + len(chunk) > config.VISUAL_MATCH_MAX_BYTES:
                raise PublicPhotoPayloadError("size")
            data.extend(chunk)
    payload = bytes(data)
    if generic_binary:
        # Some public attachments omit the image MIME type. Only allow known raster formats.
        try:
            with Image.open(BytesIO(payload), formats=("JPEG", "PNG", "WEBP", "GIF", "BMP")):
                pass
        except UnidentifiedImageError as error:
            raise PublicPhotoPayloadError("mime") from error
    return payload


@lru_cache(maxsize=4096)
def _download_fingerprint(url: str) -> str:
    return _fingerprint(_download_public_bytes(url))


def _identify(url: str) -> tuple[str, str | None]:
    public_url = _public_photo_url(url)
    if not public_url:
        return url, None
    try:
        return url, _download_fingerprint(public_url)
    except (OSError, httpx.HTTPError, ValueError, Image.DecompressionBombError):
        return url, None


@router.post("/photos/fingerprints")
def photo_fingerprints(request: PhotoFingerprintRequest) -> dict[str, dict[str, str]]:
    return {"fingerprints": {
        url: fingerprint
        for url, fingerprint in _workers.map(_identify, dict.fromkeys(request.urls))
        if fingerprint
    }}


def thumbnail_data(content: bytes, *, side: int, quality: int) -> str | None:
    with Image.open(BytesIO(content)) as original:
        source_pixels = original.width * original.height
        if source_pixels > _MAX_PIXELS:
            if original.format not in {"JPEG", "MPO"} or source_pixels > 2 * _MAX_PIXELS:
                return None
            # JPEG and MPO's primary image can be decoded small, before EXIF rotation.
            original.draft("RGB", (side, side))
            if original.width * original.height > _MAX_PIXELS:
                return None
        image = ImageOps.exif_transpose(original).convert("RGB")
    image.thumbnail((side, side), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def recent_public_thumbnail(url: str) -> str | None:
    public_url = _public_photo_url(url)
    if not public_url:
        return None
    with _thumbnail_lock:
        saved = _recent_thumbnails.get(public_url)
        if saved and saved[0] > monotonic():
            _recent_thumbnails.move_to_end(public_url)
            return saved[1]
        _recent_thumbnails.pop(public_url, None)
    return None


def read_public_thumbnail(url: str, *, side: int = 448, quality: int = 86) -> tuple[str | None, str | None]:
    public_url = _public_photo_url(url)
    if not url:
        return None, "missing"
    if not public_url:
        return None, "invalid"
    cacheable = (side, quality) == (config.VISUAL_MATCH_THUMBNAIL_SIDE, config.VISUAL_MATCH_THUMBNAIL_QUALITY)
    if cacheable and (cached := recent_public_thumbnail(public_url)):
        return cached, None
    try:
        data = thumbnail_data(_download_public_bytes(public_url), side=side, quality=quality)
        if data and cacheable:
            with _thumbnail_lock:
                _recent_thumbnails[public_url] = (monotonic() + 300, data)
                _recent_thumbnails.move_to_end(public_url)
                while len(_recent_thumbnails) > 192:
                    _recent_thumbnails.popitem(last=False)
        return (data, None) if data else (None, "decode")
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        if status >= 500:
            return None, "upstream"
        reasons = {403: "forbidden", 404: "not_found", 408: "timeout", 410: "gone",
                   425: "upstream", 429: "rate_limit"}
        return None, reasons.get(status, "unavailable")
    except httpx.TimeoutException:
        return None, "timeout"
    except httpx.RequestError:
        return None, "network"
    except PublicPhotoPayloadError as error:
        return None, str(error)
    except MemoryError:
        return None, "resource"
    except (OSError, ValueError, Image.DecompressionBombError):
        return None, "decode"


@router.post("/photos/local-thumbnails")
def public_thumbnails(request: PublicThumbnailRequest, response: Response) -> dict[str, dict[str, str]]:
    response.headers["Cache-Control"] = "no-store"
    urls = list(dict.fromkeys(request.urls))
    responses = list(zip(urls, _workers.map(read_public_thumbnail, urls)))
    return {
        "photos": {url: photo for url, (photo, _) in responses if photo},
        "failures": {url: failure for url, (_, failure) in responses if failure},
    }
