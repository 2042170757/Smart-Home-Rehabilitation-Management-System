# -*- coding: utf-8 -*-
"""SQLite 连接、版本化迁移与旧库备份。Python 为业务与数据的唯一事实源。"""
from __future__ import annotations

import logging
import shutil
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from . import config
from .migrations import MIGRATIONS
from .timeutil import now_iso, utcnow

logger = logging.getLogger("jiakang.db")

_LAST_PREPARED: set[str] = set()


def connect(path: Path | str | None = None) -> sqlite3.Connection:
    db_file = Path(path) if path is not None else config.db_path()
    db_file.parent.mkdir(parents=True, exist_ok=True)
    # FastAPI 的依赖与同步路由可能在线程池的不同线程中执行；每请求独立连接，
    # 且 SQLite 事务由本应用的显式事务管理；因此关闭 Python 的同线程检查。
    conn = sqlite3.connect(str(db_file), timeout=15, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def _table_names(conn: sqlite3.Connection) -> set[str]:
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _backup_legacy(path: Path) -> None:
    stamp = utcnow().strftime("%Y%m%d-%H%M%S")
    backup_dir = path.parent / "legacy"
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / f"rehab-v2-legacy-{stamp}.db"
    shutil.move(str(path), str(backup))
    for suffix in ("-wal", "-shm"):
        src = Path(str(path) + suffix)
        if src.exists():
            shutil.move(str(src), str(backup) + suffix)
    logger.warning("legacy database backed up to %s; a new v3 database will be created", backup)


def _apply_migrations(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)"
    )
    applied = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")}
    for version, name, sql in MIGRATIONS:
        if version in applied:
            continue
        stamp = now_iso().replace("'", "''")
        safe_name = name.replace("'", "''")
        script = (
            "BEGIN IMMEDIATE;\n"
            + sql
            + f"\nINSERT INTO schema_migrations(version, name, applied_at) VALUES ({int(version)}, '{safe_name}', '{stamp}');\n"
            + "COMMIT;"
        )
        try:
            conn.executescript(script)
        except Exception:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        logger.info("applied migration v%s %s", version, name)


def prepare_database(path: Path | str | None = None) -> Path:
    """初始化数据库：旧儿童库整体备份后新建；按版本应用迁移。幂等。"""
    db_file = Path(path) if path is not None else config.db_path()
    db_file.parent.mkdir(parents=True, exist_ok=True)
    if db_file.exists() and db_file.stat().st_size > 0:
        try:
            probe = connect(db_file)
            try:
                tables = _table_names(probe)
            finally:
                probe.close()
            if tables and "schema_migrations" not in tables:
                _backup_legacy(db_file)
        except sqlite3.DatabaseError:
            stamp = utcnow().strftime("%Y%m%d-%H%M%S")
            backup = db_file.with_name(f"rehab-corrupt-{stamp}.db")
            shutil.move(str(db_file), str(backup))
            logger.warning("unreadable database moved to %s", backup)

    conn = connect(db_file)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        _apply_migrations(conn)
    finally:
        conn.close()
    _LAST_PREPARED.add(str(db_file))
    return db_file


@contextmanager
def transaction(conn: sqlite3.Connection, immediate: bool = False) -> Iterator[sqlite3.Connection]:
    """显式事务；immediate=True 用于并发去重/唯一 active 等关键写入。"""
    conn.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
    try:
        yield conn
        conn.execute("COMMIT")
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI 依赖：每请求一个连接，结束时关闭。"""
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()


def row_to_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row is not None else None


def rows_to_dicts(rows: list[sqlite3.Row]) -> list[dict]:
    return [dict(r) for r in rows]
