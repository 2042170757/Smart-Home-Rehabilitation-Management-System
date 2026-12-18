# -*- coding: utf-8 -*-
"""追加式审计日志写入。所有关键写操作与业务写入在同一事务中调用。"""
from __future__ import annotations

import json
import sqlite3
from typing import Any

from .timeutil import now_iso


def _json(value: Any) -> str | None:
    if value is None:
        return None
    return json.dumps(value, ensure_ascii=False, default=str)


def request_meta(request) -> dict:
    if request is None:
        return {"request_id": None, "ip": None}
    request_id = getattr(request.state, "request_id", None)
    ip = None
    try:
        ip = request.client.host if request.client else None
    except Exception:  # pragma: no cover
        ip = None
    return {"request_id": request_id, "ip": ip}


def log_audit(
    conn: sqlite3.Connection,
    *,
    actor_account_id: int | None,
    actor_role: str,
    action: str,
    entity_type: str,
    entity_id: Any = None,
    patient_id: int | None = None,
    before: Any = None,
    after: Any = None,
    reason: str | None = None,
    request=None,
) -> None:
    meta = request_meta(request)
    conn.execute(
        """
        INSERT INTO audit_logs(
            actor_account_id, actor_role, action, entity_type, entity_id, patient_id,
            before_json, after_json, reason, request_id, ip, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            actor_account_id,
            actor_role,
            action,
            entity_type,
            None if entity_id is None else str(entity_id),
            patient_id,
            _json(before),
            _json(after),
            reason,
            meta["request_id"],
            meta["ip"],
            now_iso(),
        ),
    )
