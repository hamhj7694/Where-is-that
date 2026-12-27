import pytest

from app import config


@pytest.fixture(autouse=True)
def disable_web_reference_by_default():
    """회귀 테스트는 인터넷에 나가지 않는다. 웹 참조가 필요하면 개별 테스트에서 켠다."""
    original = config.WEB_REFERENCE_ENABLED
    config.WEB_REFERENCE_ENABLED = False
    yield
    config.WEB_REFERENCE_ENABLED = original


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path):
    """A developer's local .env must never select a remote DB in the test suite."""
    from app import db

    # Scope these overrides separately so model patches are undone before cache teardown.
    with pytest.MonkeyPatch.context() as patch:
        for name in ("TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "VERCEL", "VERCEL_ENV"):
            patch.delenv(name, raising=False)
        patch.setattr(db, "DB_PATH", tmp_path / "suite.db")
        yield
