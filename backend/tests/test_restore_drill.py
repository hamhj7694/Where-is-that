"""Offline recovery drill. All inputs are generated here under pytest's temporary directory."""
from base64 import b64encode
from contextlib import closing
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import sqlite3
from time import perf_counter

from PIL import Image
import pytest

from app import db, owner_report, valuables_store

TRANSIENT = ("sessions", "owner_logins", "oauth_states", "traffic_recent",
             "lostfound_cache", "direct_browse_results", "geo_cache")


def restore_copy(source, destination, expected_digest):
    if sha256(source.read_bytes()).digest() != expected_digest:
        raise ValueError("snapshot mismatch")
    # Refuse to replace an existing file, including the original database.
    destination.touch(exist_ok=False)
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as backup, \
            closing(sqlite3.connect(destination)) as restored:
        backup.backup(restored)
        if restored.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("integrity check failed")
        restored.execute("PRAGMA foreign_keys = ON")
        with restored:
            for table in TRANSIENT:
                restored.execute(f"DELETE FROM {table}")
            # Simulate reapplying a deletion recorded after the snapshot.
            restored.execute("DELETE FROM users WHERE id = 3")
        if restored.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("orphaned records")


def test_isolated_restore_after_changes(tmp_path, monkeypatch):
    for key in ("VERCEL", "VERCEL_ENV", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"):
        monkeypatch.delenv(key, raising=False)
    original, snapshot, target = [tmp_path / name for name in ("original.db", "snapshot.db", "restored.db")]
    monkeypatch.setattr(db, "DB_PATH", original)
    db.init_db()
    now = datetime(2026, 12, 26, 13, tzinfo=owner_report.KST)
    with closing(db.connect()) as conn, conn:
        for uid in (1, 2, 3):
            conn.execute("INSERT INTO users(id, email, nickname, created_at) VALUES (?, ?, ?, ?)",
                         (uid, f"test{uid}@example.invalid", "fixture", now.isoformat()))
        conn.executescript("""
            INSERT INTO sessions VALUES ('fixture',1,9999999999);
            INSERT INTO oauth_states VALUES ('fixture','/',9999999999);
            INSERT INTO owner_logins VALUES ('fixture','test',9999999999);
            INSERT INTO traffic_recent VALUES ('fixture',9999999999);
            INSERT INTO traffic_days VALUES ('2026-12-26',2,2);
            INSERT INTO traffic_visit_days VALUES ('2026-12-26',3);
            INSERT INTO bug_reports VALUES ('fixture',1,'example','[]');
            INSERT INTO lostfound_cache VALUES ('fixture','{}',1);
            INSERT INTO direct_browse_results VALUES ('fixture','{}',9999999999);
            INSERT INTO geo_cache VALUES ('fixture','{}',1);
        """)
    pixels = BytesIO()
    Image.new("RGB", (3, 4), "green").save(pixels, format="PNG")
    image = "data:image/png;base64," + b64encode(pixels.getvalue()).decode("ascii")
    for uid in (1, 2, 3):
        item = valuables_store.ValuableWrite(
            id=f"object{uid}", name="fixture", status="kept", updatedAt=100,
            photos=[{"id": "picture", "name": "test.png", "dataUrl": image}],
        )
        valuables_store.change_item(uid, item.id, "save", item)
    with closing(db.connect()) as conn, closing(sqlite3.connect(snapshot)) as backup:
        conn.backup(backup)
        schema = conn.execute("SELECT name, sql FROM sqlite_master ORDER BY name").fetchall()
    digest = sha256(snapshot.read_bytes()).digest()
    with closing(db.connect()) as conn, conn:
        conn.execute("DELETE FROM users WHERE id=3")
    expected = owner_report.build_report(db.connect, now)
    valuables_store.change_item(1, "object1", "delete")
    assert not valuables_store.list_items(1)
    start = perf_counter()
    restore_copy(snapshot, target, digest)
    with monkeypatch.context() as patch:
        patch.setattr(db, "DB_PATH", target)
        with closing(db.connect()) as conn:
            assert conn.execute("SELECT name, sql FROM sqlite_master ORDER BY name").fetchall() == schema
            for table in TRANSIENT:
                assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
            assert conn.execute("SELECT COUNT(*) FROM bug_reports").fetchone()[0] == 1
        for uid in (1, 2):
            items = valuables_store.list_items(uid)
            assert [item.id for item in items] == [f"object{uid}"]
            assert items[0].photos[0].dataUrl == image
        assert not valuables_store.list_items(3)
        assert owner_report.build_report(db.connect, now) == expected
    print(f"Isolated restore and validation: {(perf_counter()-start)*1000:.1f} ms")
    with pytest.raises(FileExistsError):
        restore_copy(snapshot, original, digest)
    snapshot.write_bytes(b"truncated")
    with pytest.raises(ValueError, match="mismatch"):
        restore_copy(snapshot, tmp_path / "broken.db", digest)
    with pytest.raises(FileNotFoundError):
        restore_copy(tmp_path / "missing.db", tmp_path / "empty.db", digest)
    assert not valuables_store.list_items(1)
