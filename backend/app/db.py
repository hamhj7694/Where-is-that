from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import closing, contextmanager

from .config import DB_PATH


class _RemoteRow(tuple):
    """Keep SQLite's named and positional access for rows returned by libSQL."""

    def __new__(cls, values, columns):
        row = super().__new__(cls, values)
        row.columns = columns
        return row

    def keys(self):
        return self.columns

    def __getitem__(self, key):
        return super().__getitem__(self.columns.index(key) if isinstance(key, str) else key)


class _RemoteCursor:
    def __init__(self, cursor):
        self.cursor = cursor

    @property
    def lastrowid(self):
        return self.cursor.lastrowid

    def fetchone(self):
        with _remote_operation():
            values = self.cursor.fetchone()
            if values is None:
                return None
            return _RemoteRow(values, tuple(column[0] for column in self.cursor.description))

    def fetchall(self):
        with _remote_operation():
            columns = tuple(column[0] for column in self.cursor.description or ())
            return [_RemoteRow(values, columns) for values in self.cursor.fetchall() or ()]

    def __iter__(self):
        return iter(self.fetchall())


class _RemoteConnection:
    def __init__(self, connection):
        self.connection = connection

    def execute(self, sql, params=()):
        with _remote_operation():
            return _RemoteCursor(self.connection.execute(sql, tuple(params)))

    def executescript(self, script):
        with _remote_operation():
            self.connection.executescript(script)

    def commit(self):
        with _remote_operation():
            self.connection.commit()

    def close(self):
        self.connection.close()

    def __enter__(self):
        self.connection.__enter__()
        return self

    def __exit__(self, *exc):
        with _remote_operation():
            return self.connection.__exit__(*exc)


@contextmanager
def _remote_operation():
    # libsql reports remote statement and transaction failures as ValueError.
    # Existing optional-cache callers already recover from SQLite DB errors.
    try:
        yield
    except ValueError as error:
        raise sqlite3.OperationalError("Remote SQLite operation failed.") from error


def connect() -> sqlite3.Connection:
    url = os.environ.get("TURSO_DATABASE_URL")
    token = os.environ.get("TURSO_AUTH_TOKEN")
    if url or token or os.environ.get("VERCEL") == "1":
        if not (url and url.startswith(("libsql://", "https://", "wss://")) and token):
            raise RuntimeError("A remote SQLite database and its server token are required.")
        import libsql

        endpoint = "https://" + url.split("://", 1)[1]
        with _remote_operation():
            connection = _RemoteConnection(libsql.connect(endpoint, auth_token=token, timeout=10))
    else:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(DB_PATH, timeout=10)
        connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def init_db() -> None:
    with closing(connect()) as connection:
        with connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT NOT NULL DEFAULT '',
                    nickname TEXT NOT NULL,
                    password_hash TEXT,
                    provider TEXT NOT NULL DEFAULT 'local',
                    provider_id TEXT,
                    recovery_question TEXT NOT NULL DEFAULT '',
                    recovery_answer_hash TEXT NOT NULL DEFAULT '',
                    profile_image TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    last_visit_at TEXT
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_users_local_email
                    ON users(email) WHERE provider = 'local';
                CREATE UNIQUE INDEX IF NOT EXISTS idx_users_kakao_id
                    ON users(provider_id) WHERE provider = 'kakao';
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
                CREATE TABLE IF NOT EXISTS traffic_browsers (
                    digest TEXT PRIMARY KEY,
                    first_day TEXT NOT NULL,
                    last_day TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS traffic_days (
                    day TEXT PRIMARY KEY,
                    visitors INTEGER NOT NULL,
                    new_visitors INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS traffic_visit_days (
                    day TEXT PRIMARY KEY,
                    visits INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS traffic_recent (
                    digest TEXT PRIMARY KEY,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_traffic_recent_expiry ON traffic_recent(expires_at);
                CREATE TABLE IF NOT EXISTS bug_reports (
                    id TEXT PRIMARY KEY,
                    created_at INTEGER NOT NULL,
                    description TEXT NOT NULL,
                    events_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_bug_reports_created ON bug_reports(created_at);
                CREATE TABLE IF NOT EXISTS oauth_states (
                    nonce_hash TEXT PRIMARY KEY,
                    return_to TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);
                CREATE TABLE IF NOT EXISTS user_content (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    payload_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS lostfound_cache (
                    cache_key TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    fetched_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_lostfound_cache_fetched
                    ON lostfound_cache(fetched_at);
                CREATE TABLE IF NOT EXISTS direct_browse_results (
                    job_id TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_direct_browse_results_expires
                    ON direct_browse_results(expires_at);
                CREATE TABLE IF NOT EXISTS geo_cache (
                    query_hash TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    fetched_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_geo_cache_fetched
                    ON geo_cache(fetched_at);
                """
            )
            if os.environ.get("VERCEL") != "1":
                connection.executescript("""
                    CREATE TABLE IF NOT EXISTS owner_logins (
                        digest TEXT PRIMARY KEY,
                        role TEXT NOT NULL,
                        expires_at INTEGER NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_owner_expiry ON owner_logins(expires_at);
                """)
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(users)")}
            if "recovery_question" not in columns:
                connection.execute("ALTER TABLE users ADD COLUMN recovery_question TEXT NOT NULL DEFAULT ''")
            if "recovery_answer_hash" not in columns:
                connection.execute("ALTER TABLE users ADD COLUMN recovery_answer_hash TEXT NOT NULL DEFAULT ''")
            if "profile_image" not in columns:
                connection.execute("ALTER TABLE users ADD COLUMN profile_image TEXT NOT NULL DEFAULT ''")
            if "last_visit_at" not in columns:
                connection.execute("ALTER TABLE users ADD COLUMN last_visit_at TEXT")
            # Record a zero baseline on the first active production day. This
            # distinguishes an empty day from dates before collection started.
            if os.environ.get("VERCEL_ENV") == "production" and os.environ.get("GEUGEO_METRICS") == "1":
                connection.execute(
                    """INSERT OR IGNORE INTO traffic_days(day, visitors, new_visitors)
                       SELECT date('now','+9 hours'), 0, 0 WHERE NOT EXISTS (SELECT 1 FROM traffic_days)"""
                )
                connection.execute(
                    """INSERT OR IGNORE INTO traffic_visit_days(day, visits)
                       SELECT date('now','+9 hours'), 0 WHERE NOT EXISTS (SELECT 1 FROM traffic_visit_days)"""
                )


CACHE_TABLES = {"lostfound": "lostfound_cache", "geo": "geo_cache"}
CACHE_COLUMNS = {"lostfound": "cache_key", "geo": "query_hash"}


def direct_browse_result_get(connection: sqlite3.Connection, job_id: str) -> dict | None:
    row = connection.execute(
        "SELECT payload_json FROM direct_browse_results WHERE job_id = ? AND expires_at > ?",
        (job_id, int(time.time())),
    ).fetchone()
    return json.loads(row["payload_json"]) if row is not None else None


def direct_browse_result_save(connection: sqlite3.Connection, job_id: str, result: dict, ttl: int) -> None:
    now = int(time.time())
    encoded = json.dumps(result, ensure_ascii=False)
    with connection:
        connection.execute("DELETE FROM direct_browse_results WHERE expires_at <= ?", (now,))
        connection.execute(
            "INSERT INTO direct_browse_results (job_id, payload_json, expires_at) VALUES (?, ?, ?)",
            (job_id, encoded, now + ttl),
        )


def cache_get(
    connection: sqlite3.Connection,
    kind: str,
    cache_key: str,
    ttl: int,
    now: int | None = None,
) -> dict | None:
    table = CACHE_TABLES[kind]
    column = CACHE_COLUMNS[kind]
    current = now if now is not None else int(time.time())
    row = connection.execute(
        f"SELECT payload_json, fetched_at FROM {table} WHERE {column} = ?",
        (cache_key,),
    ).fetchone()
    if row is None:
        return None
    if current - row["fetched_at"] > ttl:
        connection.execute(f"DELETE FROM {table} WHERE {column} = ?", (cache_key,))
        connection.commit()
        return None
    try:
        payload = json.loads(row["payload_json"])
    except (TypeError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def cache_set(
    connection: sqlite3.Connection,
    kind: str,
    cache_key: str,
    payload: dict,
    now: int | None = None,
) -> None:
    table = CACHE_TABLES[kind]
    column = CACHE_COLUMNS[kind]
    current = now if now is not None else int(time.time())
    encoded = json.dumps(payload, ensure_ascii=False)
    with connection:
        connection.execute(
            f"""INSERT INTO {table} ({column}, payload_json, fetched_at) VALUES (?, ?, ?)
                ON CONFLICT({column}) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    fetched_at = excluded.fetched_at""",
            (cache_key, encoded, current),
        )


def cache_prune(connection: sqlite3.Connection, kind: str, ttl: int, now: int | None = None) -> None:
    table = CACHE_TABLES[kind]
    current = now if now is not None else int(time.time())
    with connection:
        connection.execute(f"DELETE FROM {table} WHERE fetched_at < ?", (current - ttl,))
