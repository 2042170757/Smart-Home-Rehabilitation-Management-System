"""SQLite storage helpers and schema bootstrap for the Rehab data backend."""

from __future__ import annotations

import logging
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

try:  # imported as ``backend.db``
    from .common import hash_family_code
except ImportError:  # imported as a top-level module from ``backend/`` (uvicorn --app-dir backend)
    from common import hash_family_code  # type: ignore[no-redef]

logger = logging.getLogger("rehab.db")

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = BASE_DIR / "data" / "rehab.db"
# v2: tracking symptoms gained optional brace_* / sleep fields (seed rows from
# v1 databases are backfilled on startup; SQLite columns are unchanged).
SCHEMA_VERSION = "2"

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS family_links (
    patient_id       TEXT PRIMARY KEY,
    family_code_hash TEXT NOT NULL UNIQUE,
    display_name     TEXT NOT NULL,
    sex              TEXT NOT NULL DEFAULT '',
    age              INTEGER,
    height_cm        INTEGER,
    weight_kg        REAL,
    created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assessments (
    summary_id              TEXT PRIMARY KEY,
    patient_id              TEXT NOT NULL,
    patient_name            TEXT,
    session_id              TEXT NOT NULL DEFAULT '',
    risk_level              TEXT NOT NULL DEFAULT 'none',
    risk_label              TEXT NOT NULL DEFAULT '',
    summary_text            TEXT NOT NULL DEFAULT '',
    concerns                TEXT NOT NULL DEFAULT '[]',
    recommendations         TEXT NOT NULL DEFAULT '[]',
    translated_summary_text TEXT,
    created_at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assessments_patient_created
    ON assessments(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS plans (
    plan_id                TEXT PRIMARY KEY,
    patient_id             TEXT NOT NULL,
    patient_name           TEXT,
    therapist_name         TEXT,
    plan_content           TEXT NOT NULL,
    status                 TEXT NOT NULL DEFAULT 'pending',
    translated_plan_content TEXT,
    created_at             TEXT NOT NULL,
    updated_at             TEXT
);
CREATE INDEX IF NOT EXISTS idx_plans_patient_created
    ON plans(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tracking (
    id                  TEXT PRIMARY KEY,
    patient_id          TEXT NOT NULL,
    patient_name        TEXT,
    tracking_date       TEXT NOT NULL,
    exercises_completed TEXT NOT NULL DEFAULT '[]',
    total_duration_min  INTEGER NOT NULL DEFAULT 0,
    symptoms            TEXT NOT NULL DEFAULT '{}',
    notes               TEXT NOT NULL DEFAULT '',
    submitted_at        TEXT NOT NULL,
    UNIQUE(patient_id, tracking_date)
);
CREATE INDEX IF NOT EXISTS idx_tracking_patient_date
    ON tracking(patient_id, tracking_date DESC);

CREATE TABLE IF NOT EXISTS scale_tasks (
    task_id       TEXT PRIMARY KEY,
    patient_id    TEXT NOT NULL,
    patient_name  TEXT,
    session_id    TEXT NOT NULL,
    scale_id      TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending',
    scale_data    TEXT,
    created_at    TEXT NOT NULL,
    submitted_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_scale_tasks_patient_status
    ON scale_tasks(patient_id, status);
CREATE INDEX IF NOT EXISTS idx_scale_tasks_session
    ON scale_tasks(session_id);

CREATE TABLE IF NOT EXISTS prescriptions (
    id          TEXT PRIMARY KEY,
    patient_id  TEXT NOT NULL,
    session_id  TEXT,
    title       TEXT,
    content     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active',
    created_by  TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prescriptions_patient_created
    ON prescriptions(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS prescription_feedback (
    id              TEXT PRIMARY KEY,
    prescription_id TEXT NOT NULL,
    patient_id      TEXT NOT NULL,
    feedback_type   TEXT NOT NULL,
    content         TEXT,
    rating          REAL,
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prescription_feedback_prescription
    ON prescription_feedback(prescription_id);
"""

DATA_TABLES = (
    "family_links",
    "assessments",
    "plans",
    "tracking",
    "scale_tasks",
    "prescriptions",
    "prescription_feedback",
)


def get_db_path() -> Path:
    """Resolve the SQLite file path.

    Defaults to ``backend/data/rehab.db``.  ``REHAB_DB_PATH`` may override it
    (absolute, or relative to the backend directory) for tests / demos.
    """
    override = (os.environ.get("REHAB_DB_PATH") or "").strip()
    if override:
        candidate = Path(override).expanduser()
        if not candidate.is_absolute():
            candidate = (BASE_DIR / candidate).resolve()
        return candidate
    return DEFAULT_DB_PATH


def connect() -> sqlite3.Connection:
    """Open a fresh autocommit connection (one per request / operation)."""
    path = get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


@contextmanager
def connection() -> Iterator[sqlite3.Connection]:
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def immediate_transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """Write transaction that takes the SQLite write lock up front."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    else:
        conn.execute("COMMIT")


def _database_is_empty(conn: sqlite3.Connection) -> bool:
    for table in DATA_TABLES:
        count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        if count:
            return False
    return True


def init_db() -> bool:
    """Create tables when missing and seed only a completely empty database.

    Returns True when demo seed data was inserted during this call.  Repeated
    calls (restarts, concurrent startup) never seed twice thanks to the
    ``meta.seeded`` marker plus the empty-database check.

    Existing databases created before ``schema_version`` 2 are upgraded in
    place: only the legacy seed tracking rows get their brace / sleep fields
    backfilled (see ``seed.upgrade_seed_data``); user data is not touched.
    """
    path = get_db_path()
    conn = connect()
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA_SQL)

        try:  # imported as ``backend.db``
            from . import seed as seed_module
        except ImportError:
            import seed as seed_module  # type: ignore[no-redef]

        seeded_now = False
        upgraded_rows = 0
        with immediate_transaction(conn):
            marker = conn.execute(
                "SELECT value FROM meta WHERE key = 'seeded'"
            ).fetchone()
            if marker is None:
                if _database_is_empty(conn):
                    seed_module.seed_database(conn)
                    seeded_now = True
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES ('seeded', '1') "
                    "ON CONFLICT(key) DO UPDATE SET value = '1'"
                )
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES ('schema_version', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (SCHEMA_VERSION,),
                )
            else:
                version_row = conn.execute(
                    "SELECT value FROM meta WHERE key = 'schema_version'"
                ).fetchone()
                current_version = version_row[0] if version_row is not None else None
                if current_version != SCHEMA_VERSION:
                    upgraded_rows = seed_module.upgrade_seed_data(conn)
                    conn.execute(
                        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (SCHEMA_VERSION,),
                    )

        if seeded_now:
            logger.info("Seeded demo data into empty database: %s", path)
        else:
            logger.info("Database ready: %s", path)
        if upgraded_rows:
            logger.info(
                "Upgraded legacy seed tracking rows with brace/sleep fields: %s row(s)",
                upgraded_rows,
            )
        return seeded_now
    finally:
        conn.close()
