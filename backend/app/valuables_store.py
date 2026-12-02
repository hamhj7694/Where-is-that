"""A per-item F3 boundary over the existing account row, without moving legacy records."""

import base64
import binascii
import io
import json
import sqlite3
import time
from contextlib import closing
from typing import Literal

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from . import db
from .schemas import ImageDataUrl

PhotoKind = Literal["photo", "screenshot"]
PhotoView = Literal["unspecified", "front", "back", "side", "top", "bottom", "diagonal"]
_SAMPLE_PATH = r"^/images/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif)$"
LimitId = r"^[a-zA-Z0-9_-]{1,120}$"


class ValuablePhoto(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=LimitId)
    name: str = Field(max_length=200)
    dataUrl: ImageDataUrl = None
    sampleUrl: str | None = Field(default=None, pattern=_SAMPLE_PATH, max_length=200)
    kind: PhotoKind = "photo"
    photoView: PhotoView | None = None
    updatedAt: int | None = None


class ValuableItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=LimitId)
    name: str = Field(min_length=1, max_length=100)
    notes: str = Field(default="", max_length=2000)
    category: str = Field(default="기타", max_length=50)
    status: Literal["kept", "lost", "found"]
    photos: list[ValuablePhoto] = Field(default_factory=list, max_length=200)
    createdAt: int | None = None
    viewedAt: int | None = None
    updatedAt: int


class ValuableWrite(ValuableItem):
    @field_validator("photos")
    @classmethod
    def validate_photos(cls, photos: list[ValuablePhoto]) -> list[ValuablePhoto]:
        if not photos or len({photo.id for photo in photos}) != len(photos):
            raise ValueError("저장할 사진을 확인해 주세요.")
        for photo in photos:
            if photo.dataUrl is None:
                if photo.sampleUrl is None:
                    raise ValueError("저장할 사진을 확인해 주세요.")
                continue
            if photo.sampleUrl is not None:
                raise ValueError("저장할 사진은 한 가지 형식으로 보내 주세요.")
            try:
                header, data = photo.dataUrl.split(",", 1)
                mime = header.removeprefix("data:image/").removesuffix(";base64").upper()
                with Image.open(io.BytesIO(base64.b64decode(data, validate=True))) as image:
                    if image.format != ("JPEG" if mime == "JPG" else mime) or image.width * image.height > 40_000_000:
                        raise ValueError
                    image.verify()
            except (ValueError, OSError, SyntaxError, Image.DecompressionBombError, binascii.Error):
                raise ValueError("저장할 이미지 형식이나 크기를 확인해 주세요.") from None
        return photos


class UnsafeStoredContent(Exception):
    """A malformed legacy row cannot be changed safely."""


def _check_container(connection: sqlite3.Connection, user_id: int) -> bool:
    row = connection.execute(
        """SELECT CASE WHEN json_valid(payload_json) THEN
                    CASE WHEN json_type(payload_json) = 'object'
                         THEN COALESCE(json_type(payload_json, '$.valuables') = 'array', 1)
                         ELSE 0 END
                  ELSE 0 END AS safe
           FROM user_content WHERE user_id = ?""", (user_id,),
    ).fetchone()
    if row and not row["safe"]:
        raise UnsafeStoredContent
    return row is not None


def _project_item(value: object) -> ValuableItem | None:
    if not isinstance(value, dict) or not isinstance(value.get("photos", []), list):
        return None
    photos = []
    for photo in value.get("photos", []):
        if not isinstance(photo, dict):
            continue
        try:
            parsed = ValuablePhoto.model_validate({key: photo[key] for key in ValuablePhoto.model_fields if key in photo})
        except ValidationError:
            continue
        photos.append(parsed)
    try:
        fields = {key: value[key] for key in ValuableItem.model_fields if key in value and key != "photos"}
        return ValuableItem(**fields, photos=photos)
    except ValidationError:
        return None


def list_items(user_id: int) -> list[ValuableItem]:
    with closing(db.connect()) as connection:
        if not _check_container(connection, user_id):
            return []
        rows = connection.execute(
            """SELECT entry.value FROM user_content AS content,
               json_each(content.payload_json, '$.valuables') AS entry
               WHERE content.user_id = ? AND entry.type = 'object'""", (user_id,),
        ).fetchall()
    return [item for row in rows if (item := _project_item(json.loads(row["value"]))) is not None]


def change_item(
    user_id: int, item_id: str, operation: Literal["save", "delete", "view"], item: ValuableWrite | None = None,
) -> int | None:
    """Patch only the F3 path in SQLite. Legacy search values never enter this write DTO."""
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        exists = _check_container(connection, user_id)
        if not exists:
            if operation != "save":
                return None
            connection.execute(
                "INSERT INTO user_content (user_id, payload_json, updated_at) VALUES (?, ?, ?)",
                (user_id, '{"valuables":[]}', int(time.time())),
            )
        matches = connection.execute(
            """SELECT entry.key AS item_index, json_extract(entry.value, '$.viewedAt') AS viewed_at
               FROM user_content AS content, json_each(content.payload_json, '$.valuables') AS entry
               WHERE content.user_id = ? AND entry.type = 'object'
               AND json_extract(CASE WHEN entry.type = 'object' THEN entry.value ELSE '{}' END, '$.id') = ?""",
            (user_id, item_id),
        ).fetchall()
        if len(matches) > 1:
            raise UnsafeStoredContent
        previous = matches[0] if matches else None
        path = "$.valuables[#]" if previous is None else f"$.valuables[{previous['item_index']}]"
        viewed_at = None
        now = int(time.time())
        if operation == "save":
            assert item is not None
            updated = item.model_dump(exclude={"viewedAt"})
            if previous is not None and isinstance(previous["viewed_at"], int):
                updated["viewedAt"] = previous["viewed_at"]
            connection.execute(
                """UPDATE user_content SET
                   payload_json = json_set(json_insert(payload_json, '$.valuables', json('[]')), ?, json(?)),
                   updated_at = ? WHERE user_id = ?""",
                (path, json.dumps(updated, ensure_ascii=False, separators=(",", ":")), now, user_id),
            )
        elif previous is not None and operation == "delete":
            connection.execute(
                "UPDATE user_content SET payload_json = json_remove(payload_json, ?), updated_at = ? WHERE user_id = ?",
                (path, now, user_id),
            )
        elif previous is not None:
            viewed_at = max(int(time.time() * 1000), previous["viewed_at"] if isinstance(previous["viewed_at"], int) else 0)
            connection.execute(
                "UPDATE user_content SET payload_json = json_set(payload_json, ?, ?), updated_at = ? WHERE user_id = ?",
                (path + ".viewedAt", viewed_at, now, user_id),
            )
        return viewed_at
