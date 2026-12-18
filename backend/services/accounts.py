# -*- coding: utf-8 -*-
"""账号、注册审核、会话与管理员账号管理。"""
from __future__ import annotations

import logging
import sqlite3
import threading
import time
from typing import Any

from .. import config, security, timeutil
from ..audit import request_meta, log_audit
from ..db import transaction
from ..errors import ApiError

logger = logging.getLogger("jiakang.accounts")

DEFAULT_PREFERENCES = {
    "allow_reminders": True,
    "allowed_start": "08:00",
    "allowed_end": "21:00",
    "daily_limit": 3,
    "min_interval_minutes": 60,
    "quiet_start": "22:00",
    "quiet_end": "07:00",
    "allow_ai": True,
}

ACCOUNT_PUBLIC_FIELDS = (
    "id", "username", "role", "display_name", "title", "status",
    "rejection_reason", "created_at", "reviewed_by", "reviewed_at",
)


class LoginRateLimiter:
    """进程内滑动窗口：同一用户名+IP 10 分钟内失败 5 次后拒绝。单实例演示足够。"""

    def __init__(self, max_failures: int = 5, window_seconds: int = 600):
        self.max_failures = max_failures
        self.window_seconds = window_seconds
        self._events: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> list[float]:
        items = [t for t in self._events.get(key, []) if now - t < self.window_seconds]
        if items:
            self._events[key] = items
        else:
            self._events.pop(key, None)
        return items

    def is_blocked(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            return len(self._prune(key, now)) >= self.max_failures

    def record_failure(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            items = self._prune(key, now)
            items.append(now)
            self._events[key] = items

    def reset(self, key: str) -> None:
        with self._lock:
            self._events.pop(key, None)


def account_public(row: sqlite3.Row | dict) -> dict:
    data = dict(row)
    return {key: data.get(key) for key in ACCOUNT_PUBLIC_FIELDS}


def _role_label(role: str) -> str:
    return {"patient": "患者/家属", "medical": "医护", "admin": "管理员"}.get(role, role)


def _get_account(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()


def _get_patient_by_account(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM patients WHERE account_id = ?", (account_id,)).fetchone()


def _create_default_preferences(conn: sqlite3.Connection, patient_id: int, actor_account_id: int) -> None:
    p = DEFAULT_PREFERENCES
    conn.execute(
        """
        INSERT INTO patient_preference_versions(
            patient_id, version, allow_reminders, allowed_start, allowed_end, daily_limit,
            min_interval_minutes, quiet_start, quiet_end, allow_ai, created_by_account_id, created_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            patient_id,
            1 if p["allow_reminders"] else 0,
            p["allowed_start"],
            p["allowed_end"],
            p["daily_limit"],
            p["min_interval_minutes"],
            p["quiet_start"],
            p["quiet_end"],
            1 if p["allow_ai"] else 0,
            actor_account_id,
            timeutil.now_iso(),
        ),
    )


def ensure_admin(conn: sqlite3.Connection) -> sqlite3.Row:
    """内置管理员：启动时从环境变量写入，不开放注册。已存在则不覆盖密码。"""
    username = security.normalize_username(config.admin_username())
    with transaction(conn, immediate=True):
        existing = conn.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
        if existing is not None:
            if existing["role"] != "admin":
                logger.error("ADMIN_USERNAME '%s' 已被非管理员账号占用，未写入内置管理员", username)
                raise RuntimeError("ADMIN_USERNAME 被非管理员账号占用")
            return existing
        password = config.admin_initial_password()
        problem = security.password_problem(password)
        if problem:
            raise RuntimeError(f"ADMIN_INITIAL_PASSWORD 不符合密码规则：{problem}")
        cur = conn.execute(
            """
            INSERT INTO accounts(username, password_hash, role, display_name, status, created_at, reviewed_at)
            VALUES (?, ?, 'admin', ?, 'active', ?, ?)
            """,
            (username, security.hash_password(password), "系统管理员", timeutil.now_iso(), timeutil.now_iso()),
        )
        admin_id = int(cur.lastrowid)
        log_audit(
            conn,
            actor_account_id=None,
            actor_role="system",
            action="admin.bootstrap",
            entity_type="account",
            entity_id=admin_id,
            after={"username": username, "role": "admin", "status": "active"},
            reason="内置管理员初始化",
        )
        return _get_account(conn, admin_id)  # type: ignore[return-value]


def _next_patient_code(conn: sqlite3.Connection) -> str:
    row = conn.execute(
        "SELECT COALESCE(MAX(CAST(SUBSTR(patient_code, 2) AS INTEGER)), 0) AS n FROM patients WHERE patient_code LIKE 'P%'"
    ).fetchone()
    return f"P{int(row['n']) + 1:05d}"


def register(conn: sqlite3.Connection, payload, request=None) -> dict:
    role = payload.role
    username = security.normalize_username(payload.username)
    problem = security.username_problem(username)
    if problem:
        raise ApiError(422, "INVALID_USERNAME", problem)
    if username == security.normalize_username(config.admin_username()):
        raise ApiError(409, "USERNAME_TAKEN", "该用户名不可用，请更换后重试")
    problem = security.password_problem(payload.password)
    if problem:
        raise ApiError(422, "WEAK_PASSWORD", problem)
    display_name = (payload.display_name or "").strip()
    if not (1 <= len(display_name) <= 30):
        raise ApiError(422, "INVALID_DISPLAY_NAME", "姓名/昵称需为 1–30 个字符")

    patient_name = None
    title = None
    if role == "patient":
        patient_name = (payload.patient_name or "").strip()
        if not (1 <= len(patient_name) <= 30):
            raise ApiError(422, "INVALID_PATIENT_NAME", "患者姓名需为 1–30 个字符，请填写")
    else:
        title = (payload.title or "").strip() or None
        if title is not None and len(title) > 20:
            raise ApiError(422, "INVALID_TITLE", "职称/岗位说明不能超过 20 个字符")

    with transaction(conn, immediate=True):
        exists = conn.execute("SELECT id FROM accounts WHERE username = ?", (username,)).fetchone()
        if exists is not None:
            raise ApiError(409, "USERNAME_TAKEN", "该用户名已被注册，请更换后重试")
        now = timeutil.now_iso()
        cur = conn.execute(
            """
            INSERT INTO accounts(username, password_hash, role, display_name, title, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'pending', ?)
            """,
            (username, security.hash_password(payload.password), role, display_name, title, now),
        )
        account_id = int(cur.lastrowid)
        patient_id = None
        patient_code = None
        if role == "patient":
            patient_code = _next_patient_code(conn)
            pcur = conn.execute(
                """
                INSERT INTO patients(patient_code, account_id, name, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (patient_code, account_id, patient_name, now, now),
            )
            patient_id = int(pcur.lastrowid)
            _create_default_preferences(conn, patient_id, account_id)
        log_audit(
            conn,
            actor_account_id=account_id,
            actor_role=role,
            action="auth.register",
            entity_type="account",
            entity_id=account_id,
            patient_id=patient_id,
            after={
                "username": username,
                "role": role,
                "display_name": display_name,
                "patient_name": patient_name,
                "title": title,
                "status": "pending",
            },
            reason="自助注册，待管理员审核",
            request=request,
        )
    account = _get_account(conn, account_id)
    return {
        "account": account_public(account),
        "patient_id": patient_id,
        "patient_code": patient_code,
        "message": "注册成功，请等待管理员审核通过后登录",
    }


def _audit_login_failed(conn: sqlite3.Connection, username: str, reason: str, request=None) -> None:
    try:
        with transaction(conn):
            log_audit(
                conn,
                actor_account_id=None,
                actor_role="anonymous",
                action="auth.login_failed",
                entity_type="account",
                entity_id=None,
                after={"username": username, "reason": reason},
                request=request,
            )
    except sqlite3.Error:  # 审计失败不应泄露登录细节
        logger.exception("failed to write login failure audit")


def _create_session(conn: sqlite3.Connection, account_id: int, request=None) -> tuple[str, str]:
    token = security.generate_session_token()
    now = timeutil.utcnow()
    absolute = now + timeutil.timedelta(hours=config.session_absolute_hours())
    idle = now + timeutil.timedelta(minutes=config.session_idle_minutes())
    expires = min(absolute, idle)
    meta = request_meta(request)
    conn.execute(
        """
        INSERT INTO sessions(token_hash, account_id, created_at, last_seen_at, expires_at, ip, user_agent)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            security.hash_token(token),
            account_id,
            timeutil.to_iso(now),
            timeutil.to_iso(now),
            timeutil.to_iso(expires),
            meta["ip"],
            (request.headers.get("user-agent") if request is not None else None),
        ),
    )
    return token, timeutil.to_iso(expires)


def authenticate(conn: sqlite3.Connection, limiter: LoginRateLimiter, username: str, password: str, request=None) -> dict:
    norm = security.normalize_username(username)
    meta = request_meta(request)
    key = f"{norm}:{meta['ip'] or 'unknown'}"
    if limiter.is_blocked(key):
        raise ApiError(429, "LOGIN_RATE_LIMITED", "登录失败次数过多，请 10 分钟后再试")
    account = conn.execute("SELECT * FROM accounts WHERE username = ?", (norm,)).fetchone()
    if account is None or not security.verify_password(password or "", account["password_hash"]):
        limiter.record_failure(key)
        _audit_login_failed(conn, norm, "invalid_credentials", request)
        raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码错误")
    status = account["status"]
    if status == "pending":
        raise ApiError(403, "ACCOUNT_PENDING", "账号正在等待管理员审核，通过后即可登录")
    if status == "rejected":
        raise ApiError(403, "ACCOUNT_REJECTED", "账号审核未通过，请联系管理员了解原因")
    if status == "disabled":
        raise ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员")
    if status != "active":
        raise ApiError(403, "ACCOUNT_UNAVAILABLE", "账号当前不可用，请联系管理员")
    limiter.reset(key)
    with transaction(conn, immediate=True):
        token, _expires = _create_session(conn, int(account["id"]), request)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role=account["role"],
            action="auth.login",
            entity_type="account",
            entity_id=account["id"],
            after={"username": account["username"], "role": account["role"]},
            request=request,
        )
    patient = _get_patient_by_account(conn, int(account["id"])) if account["role"] == "patient" else None
    return {"token": token, "account": account, "patient": patient}


def session_account(conn: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    if not token:
        return None
    token_hash = security.hash_token(token)
    session = conn.execute("SELECT * FROM sessions WHERE token_hash = ?", (token_hash,)).fetchone()
    if session is None or session["revoked_at"]:
        return None
    now = timeutil.utcnow()
    expires = timeutil.parse_iso(session["expires_at"])
    if expires is None or expires <= now:
        conn.execute("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", (timeutil.now_iso(), token_hash))
        return None
    account = _get_account(conn, int(session["account_id"]))
    if account is None or account["status"] != "active":
        conn.execute("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", (timeutil.now_iso(), token_hash))
        return None
    created = timeutil.parse_iso(session["created_at"]) or now
    absolute = created + timeutil.timedelta(hours=config.session_absolute_hours())
    new_expires = min(now + timeutil.timedelta(minutes=config.session_idle_minutes()), absolute)
    conn.execute(
        "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?",
        (timeutil.to_iso(now), timeutil.to_iso(new_expires), token_hash),
    )
    return account


def logout(conn: sqlite3.Connection, token: str | None, request=None) -> None:
    if not token:
        return
    token_hash = security.hash_token(token)
    account = session_account(conn, token)
    with transaction(conn):
        conn.execute("UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL", (timeutil.now_iso(), token_hash))
        if account is not None:
            log_audit(
                conn,
                actor_account_id=int(account["id"]),
                actor_role=account["role"],
                action="auth.logout",
                entity_type="account",
                entity_id=account["id"],
                request=request,
            )


def _revoke_sessions(conn: sqlite3.Connection, account_id: int) -> None:
    conn.execute(
        "UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL",
        (timeutil.now_iso(), account_id),
    )


def change_password(conn: sqlite3.Connection, account: sqlite3.Row, current_password: str, new_password: str, request=None) -> str:
    if not security.verify_password(current_password or "", account["password_hash"]):
        raise ApiError(400, "CURRENT_PASSWORD_INCORRECT", "当前密码不正确")
    problem = security.password_problem(new_password)
    if problem:
        raise ApiError(422, "WEAK_PASSWORD", problem)
    if current_password == new_password:
        raise ApiError(422, "PASSWORD_UNCHANGED", "新密码不能与当前密码相同")
    with transaction(conn, immediate=True):
        conn.execute("UPDATE accounts SET password_hash = ? WHERE id = ?", (security.hash_password(new_password), account["id"]))
        _revoke_sessions(conn, int(account["id"]))
        token, _expires = _create_session(conn, int(account["id"]), request)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role=account["role"],
            action="auth.password_changed",
            entity_type="account",
            entity_id=account["id"],
            request=request,
        )
    return token


# ============================================================
# 管理员账号管理
# ============================================================


def _patient_completeness_preview(row: sqlite3.Row) -> tuple[bool, list[str]]:
    from .patients import missing_profile_fields

    patient = dict(row)
    if patient.get("patient_id") is None:
        return False, []
    missing = missing_profile_fields(patient)
    return (len(missing) == 0), [m["label"] for m in missing]


def admin_overview(conn: sqlite3.Connection) -> dict:
    rows = conn.execute("SELECT role, status, COUNT(*) AS n FROM accounts GROUP BY role, status").fetchall()
    counts: dict[str, dict[str, int]] = {}
    for row in rows:
        counts.setdefault(row["role"], {})[row["status"]] = int(row["n"])
    pending = sum(v.get("pending", 0) for v in counts.values())
    return {
        "counts": counts,
        "pending_total": pending,
        "patient_total": sum(counts.get("patient", {}).values()),
        "medical_total": sum(counts.get("medical", {}).values()),
        "admin_total": sum(counts.get("admin", {}).values()),
    }


def list_accounts(conn: sqlite3.Connection, role: str | None = None, status: str | None = None, q: str | None = None) -> list[dict]:
    sql = """
        SELECT a.*, p.id AS patient_id, p.patient_code, p.name AS patient_name, p.sex, p.birth_date,
               p.contact, p.health_summary, p.rehab_precautions
        FROM accounts a LEFT JOIN patients p ON p.account_id = a.id
        WHERE 1=1
    """
    args: list[Any] = []
    if role:
        sql += " AND a.role = ?"
        args.append(role)
    if status:
        sql += " AND a.status = ?"
        args.append(status)
    if q and q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (a.username LIKE ? OR a.display_name LIKE ? OR p.patient_code LIKE ? OR p.name LIKE ?)"
        args.extend([like, like, like, like])
    sql += " ORDER BY CASE a.status WHEN 'pending' THEN 0 ELSE 1 END, a.created_at DESC, a.id DESC"
    rows = conn.execute(sql, args).fetchall()
    out = []
    for row in rows:
        data = dict(row)
        complete, missing = _patient_completeness_preview(row) if data["role"] == "patient" else (None, None)
        out.append({
            **account_public(row),
            "patient_id": data.get("patient_id"),
            "patient_code": data.get("patient_code"),
            "patient_name": data.get("patient_name"),
            "profile_complete": complete,
            "missing_fields": missing,
        })
    return out


def _require_account(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row:
    row = _get_account(conn, account_id)
    if row is None:
        raise ApiError(404, "ACCOUNT_NOT_FOUND", "账号不存在")
    return row


def _status_snapshot(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "role": row["role"],
        "status": row["status"],
        "rejection_reason": row["rejection_reason"],
    }


def _admin_set_status(
    conn: sqlite3.Connection,
    admin: sqlite3.Row,
    account_id: int,
    *,
    from_status: str,
    to_status: str,
    action: str,
    reason: str | None = None,
    request=None,
) -> sqlite3.Row:
    with transaction(conn, immediate=True):
        target = _require_account(conn, account_id)
        if target["role"] == "admin":
            raise ApiError(403, "ADMIN_PROTECTED", "内置管理员账号不通过此接口变更")
        if target["status"] != from_status:
            raise ApiError(409, "INVALID_ACCOUNT_STATUS", f"账号当前状态不允许该操作（当前：{_status_label(target['status'])}）")
        before = _status_snapshot(target)
        now = timeutil.now_iso()
        if to_status == "active":
            conn.execute(
                "UPDATE accounts SET status = 'active', reviewed_by = ?, reviewed_at = ?, disabled_at = NULL, rejection_reason = NULL WHERE id = ?",
                (admin["id"], now, account_id),
            )
        elif to_status == "rejected":
            conn.execute(
                "UPDATE accounts SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, rejection_reason = ? WHERE id = ?",
                (admin["id"], now, reason, account_id),
            )
        elif to_status == "disabled":
            conn.execute("UPDATE accounts SET status = 'disabled', disabled_at = ? WHERE id = ?", (now, account_id))
            _revoke_sessions(conn, account_id)
        else:
            conn.execute("UPDATE accounts SET status = ? WHERE id = ?", (to_status, account_id))
        after = _status_snapshot(_get_account(conn, account_id))  # type: ignore[arg-type]
        log_audit(
            conn,
            actor_account_id=int(admin["id"]),
            actor_role="admin",
            action=action,
            entity_type="account",
            entity_id=account_id,
            patient_id=(_get_patient_by_account(conn, account_id)["id"] if target["role"] == "patient" else None),
            before=before,
            after=after,
            reason=reason,
            request=request,
        )
    return _require_account(conn, account_id)


def _status_label(status: str) -> str:
    return {"pending": "待审核", "active": "正常", "disabled": "已停用", "rejected": "已拒绝"}.get(status, status)


def approve_account(conn: sqlite3.Connection, admin: sqlite3.Row, account_id: int, request=None) -> sqlite3.Row:
    return _admin_set_status(conn, admin, account_id, from_status="pending", to_status="active", action="admin.account.approved", request=request)


def reject_account(conn: sqlite3.Connection, admin: sqlite3.Row, account_id: int, reason: str, request=None) -> sqlite3.Row:
    reason = (reason or "").strip()
    if not reason:
        raise ApiError(422, "REJECT_REASON_REQUIRED", "拒绝账号必须填写原因")
    if len(reason) > 200:
        raise ApiError(422, "REJECT_REASON_TOO_LONG", "拒绝原因不能超过 200 个字符")
    return _admin_set_status(conn, admin, account_id, from_status="pending", to_status="rejected", action="admin.account.rejected", reason=reason, request=request)


def disable_account(conn: sqlite3.Connection, admin: sqlite3.Row, account_id: int, request=None) -> sqlite3.Row:
    return _admin_set_status(conn, admin, account_id, from_status="active", to_status="disabled", action="admin.account.disabled", request=request)


def enable_account(conn: sqlite3.Connection, admin: sqlite3.Row, account_id: int, request=None) -> sqlite3.Row:
    return _admin_set_status(conn, admin, account_id, from_status="disabled", to_status="active", action="admin.account.enabled", request=request)


def reset_password(conn: sqlite3.Connection, admin: sqlite3.Row, account_id: int, request=None) -> dict:
    with transaction(conn, immediate=True):
        target = _require_account(conn, account_id)
        if target["role"] == "admin":
            raise ApiError(403, "ADMIN_PROTECTED", "内置管理员请使用修改密码功能")
        if target["status"] not in ("active", "disabled"):
            raise ApiError(409, "INVALID_ACCOUNT_STATUS", "仅正常或已停用账号可重置密码")
        before = _status_snapshot(target)
        temp_password = security.generate_temp_password()
        conn.execute("UPDATE accounts SET password_hash = ? WHERE id = ?", (security.hash_password(temp_password), account_id))
        _revoke_sessions(conn, account_id)
        log_audit(
            conn,
            actor_account_id=int(admin["id"]),
            actor_role="admin",
            action="admin.account.password_reset",
            entity_type="account",
            entity_id=account_id,
            patient_id=(_get_patient_by_account(conn, account_id)["id"] if target["role"] == "patient" else None),
            before=before,
            after={"username": target["username"], "status": target["status"], "password": "temporary-reset"},
            reason="管理员重置密码（临时密码仅返回一次）",
            request=request,
        )
    return {"account_id": account_id, "username": target["username"], "temporary_password": temp_password, "message": "临时密码仅显示一次，请转交账号本人并提醒其登录后修改密码"}


def admin_audit(conn: sqlite3.Connection, limit: int = 100) -> list[dict]:
    rows = conn.execute(
        """
        SELECT * FROM audit_logs
        WHERE action LIKE 'admin.%' OR action LIKE 'auth.%' OR action = 'admin.bootstrap'
        ORDER BY id DESC LIMIT ?
        """,
        (max(1, min(limit, 300)),),
    ).fetchall()
    out = []
    for row in rows:
        data = dict(row)
        data["before"] = _loads(data.pop("before_json", None))
        data["after"] = _loads(data.pop("after_json", None))
        out.append(data)
    return out


def _loads(raw: str | None):
    if not raw:
        return None
    import json

    try:
        return json.loads(raw)
    except ValueError:
        return raw
