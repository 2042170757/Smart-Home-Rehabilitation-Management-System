# -*- coding: utf-8 -*-
"""站内消息：模板变量替换、去重、患者自动提醒偏好约束、医护通知与未读/已读。"""
from __future__ import annotations

import sqlite3
from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Any

from .. import timeutil
from ..errors import ApiError

AUTO_REMINDER_TEMPLATES = ("task_reminder", "verification")
STATE_SUPPRESS = {
    "REMINDER_DISABLED": "患者已关闭站内提醒",
    "QUIET_HOURS": "当前处于免打扰时段",
    "OUTSIDE_ALLOWED_WINDOW": "当前不在允许提醒时段",
    "DAILY_LIMIT_REACHED": "今日自动提醒已达上限",
    "MIN_INTERVAL_NOT_MET": "距上一条自动提醒未达到最小间隔",
}


def _now_local(now: datetime | None = None) -> datetime:
    dt = now or timeutil.utcnow()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timeutil.SHANGHAI)


def _parse_time(value: str) -> dtime:
    try:
        hh, mm = value.split(":")
        return dtime(int(hh), int(mm))
    except Exception:
        raise ApiError(422, "INVALID_CONFIG", f"时间格式不合法：{value}")


def _in_window(local_t: dtime, start: dtime, end: dtime) -> bool:
    if start <= end:
        return start <= local_t <= end
    return local_t >= start or local_t <= end


def _day_bounds_utc(local_day: date) -> tuple[str, str]:
    start = datetime.combine(local_day, dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    end = datetime.combine(local_day + timedelta(days=1), dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    return start, end


def _current_pref(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row | None:
    return conn.execute(
        """
        SELECT pv.* FROM patient_preference_versions pv
        JOIN patients p ON p.id = pv.patient_id
        WHERE p.account_id = ? ORDER BY pv.version DESC LIMIT 1
        """,
        (account_id,),
    ).fetchone()


def _message_public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "recipient_account_id": row["recipient_account_id"],
        "recipient_role": row["recipient_role"],
        "template": row["template"],
        "title": row["title"],
        "body": row["body"],
        "link": row["link"],
        "related_type": row["related_type"],
        "related_id": row["related_id"],
        "dedupe_key": row["dedupe_key"],
        "is_read": bool(row["is_read"]),
        "read_at": row["read_at"],
        "auto_reminder": bool(row["auto_reminder"]),
        "created_at": row["created_at"],
    }


def send_message(
    conn: sqlite3.Connection,
    *,
    recipient_account_id: int,
    recipient_role: str,
    template: str,
    title: str,
    body: str,
    link: str | None = None,
    related_type: str | None = None,
    related_id: str | int | None = None,
    dedupe_key: str | None = None,
    auto_reminder: bool = False,
    now: datetime | None = None,
) -> dict:
    """发送站内消息；dedupe_key 唯一。auto_reminder=True 时严格遵守当前提醒偏好（不自动加频）。"""
    if dedupe_key:
        existing = conn.execute("SELECT * FROM messages WHERE dedupe_key = ?", (dedupe_key,)).fetchone()
        if existing is not None:
            return {"sent": True, "created": False, "message": _message_public(existing)}
    local_now = _now_local(now)
    if auto_reminder:
        pref = _current_pref(conn, recipient_account_id)
        if pref is None or not bool(pref["allow_reminders"]):
            return {"sent": False, "created": False, "reason": "REMINDER_DISABLED", "detail": STATE_SUPPRESS["REMINDER_DISABLED"]}
        t = local_now.timetz().replace(tzinfo=None)
        if not _in_window(t, _parse_time(pref["allowed_start"]), _parse_time(pref["allowed_end"])):
            return {"sent": False, "created": False, "reason": "OUTSIDE_ALLOWED_WINDOW", "detail": STATE_SUPPRESS["OUTSIDE_ALLOWED_WINDOW"]}
        if _in_window(t, _parse_time(pref["quiet_start"]), _parse_time(pref["quiet_end"])):
            return {"sent": False, "created": False, "reason": "QUIET_HOURS", "detail": STATE_SUPPRESS["QUIET_HOURS"]}
        day_start, day_end = _day_bounds_utc(local_now.date())
        count_today = conn.execute(
            "SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = ? AND auto_reminder = 1 AND created_at >= ? AND created_at < ?",
            (recipient_account_id, day_start, day_end),
        ).fetchone()["n"]
        if count_today >= int(pref["daily_limit"]):
            return {"sent": False, "created": False, "reason": "DAILY_LIMIT_REACHED", "detail": STATE_SUPPRESS["DAILY_LIMIT_REACHED"]}
        last = conn.execute(
            "SELECT created_at FROM messages WHERE recipient_account_id = ? AND auto_reminder = 1 ORDER BY created_at DESC, id DESC LIMIT 1",
            (recipient_account_id,),
        ).fetchone()
        if last is not None:
            last_dt = timeutil.parse_iso(last["created_at"])
            if local_now - last_dt.astimezone(timeutil.SHANGHAI) < timedelta(minutes=int(pref["min_interval_minutes"])):
                return {"sent": False, "created": False, "reason": "MIN_INTERVAL_NOT_MET", "detail": STATE_SUPPRESS["MIN_INTERVAL_NOT_MET"]}
    now_iso = local_now.astimezone(timezone.utc).isoformat()
    cur = conn.execute(
        """
        INSERT INTO messages(recipient_account_id, recipient_role, template, title, body, link, related_type, related_id,
                             dedupe_key, auto_reminder, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (recipient_account_id, recipient_role, template, title, body, link, related_type, str(related_id) if related_id is not None else None, dedupe_key, 1 if auto_reminder else 0, now_iso),
    )
    row = conn.execute("SELECT * FROM messages WHERE id = ?", (int(cur.lastrowid),)).fetchone()
    return {"sent": True, "created": True, "message": _message_public(row)}


def notify_medical(
    conn: sqlite3.Connection,
    *,
    template: str,
    title: str,
    body: str,
    link: str | None = None,
    related_type: str | None = None,
    related_id: str | int | None = None,
    dedupe_prefix: str,
    now: datetime | None = None,
) -> int:
    """站内通知所有正常医护账号（内部待办，不受患者偏好限制）。"""
    rows = conn.execute("SELECT id FROM accounts WHERE role = 'medical' AND status = 'active' ORDER BY id").fetchall()
    sent = 0
    for row in rows:
        result = send_message(
            conn, recipient_account_id=int(row["id"]), recipient_role="medical", template=template, title=title, body=body,
            link=link, related_type=related_type, related_id=related_id, dedupe_key=f"{dedupe_prefix}:medical:{int(row['id'])}",
            auto_reminder=False, now=now,
        )
        if result.get("created"):
            sent += 1
    return sent


def list_messages(conn: sqlite3.Connection, account: sqlite3.Row, limit: int = 100) -> dict:
    limit = max(1, min(int(limit), 200))
    rows = conn.execute(
        "SELECT * FROM messages WHERE recipient_account_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
        (int(account["id"]), limit),
    ).fetchall()
    unread = conn.execute("SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = ? AND is_read = 0", (int(account["id"]),)).fetchone()["n"]
    return {"messages": [_message_public(r) for r in rows], "unread_count": int(unread)}


def mark_read(conn: sqlite3.Connection, account: sqlite3.Row, message_id: int) -> dict:
    row = conn.execute("SELECT * FROM messages WHERE id = ? AND recipient_account_id = ?", (message_id, int(account["id"]))).fetchone()
    if row is None:
        raise ApiError(404, "MESSAGE_NOT_FOUND", "消息不存在")
    if not row["is_read"]:
        conn.execute("UPDATE messages SET is_read = 1, read_at = ? WHERE id = ?", (timeutil.now_iso(), message_id))
        row = conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
    return {"message": _message_public(row)}


def mark_all_read(conn: sqlite3.Connection, account: sqlite3.Row) -> dict:
    conn.execute("UPDATE messages SET is_read = 1, read_at = ? WHERE recipient_account_id = ? AND is_read = 0", (timeutil.now_iso(), int(account["id"])))
    return {"message": "已全部标记为已读", "unread_count": 0}


def unread_count(conn: sqlite3.Connection, account_id: int) -> int:
    return int(conn.execute("SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = ? AND is_read = 0", (account_id,)).fetchone()["n"])
