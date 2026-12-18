# -*- coding: utf-8 -*-
"""患者档案、提醒偏好与医护可见患者列表。"""
from __future__ import annotations

import json
import sqlite3
from datetime import date
from typing import Any

from .. import security, timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from .accounts import account_public

PROFILE_FIELDS = [
    ("name", "患者姓名"),
    ("sex", "性别"),
    ("birth_date", "出生日期"),
    ("contact", "联系方式"),
    ("health_summary", "健康概况"),
    ("rehab_precautions", "康复注意事项"),
]
SEX_LABELS = {"male": "男", "female": "女", "other": "其他"}


def missing_profile_fields(patient: dict) -> list[dict]:
    missing = []
    for field, label in PROFILE_FIELDS:
        value = patient.get(field)
        if field == "name" and not value:
            value = patient.get("patient_name")
        if value is None or str(value).strip() == "":
            missing.append({"field": field, "label": label})
    return missing


def _profile_snapshot(patient: sqlite3.Row | dict) -> dict:
    data = dict(patient)
    return {
        "name": data.get("name"),
        "sex": data.get("sex"),
        "birth_date": data.get("birth_date"),
        "contact": data.get("contact"),
        "address": data.get("address"),
        "emergency_contact": data.get("emergency_contact"),
        "health_summary": data.get("health_summary"),
        "rehab_precautions": data.get("rehab_precautions"),
    }


def patient_public(patient: sqlite3.Row | dict) -> dict:
    data = dict(patient)
    missing = missing_profile_fields(data)
    try:
        tags = json.loads(data.get("tags_json") or "[]")
    except ValueError:
        tags = []
    sex = data.get("sex")
    return {
        "id": data.get("id"),
        "patient_code": data.get("patient_code"),
        "account_id": data.get("account_id"),
        "name": data.get("name"),
        "sex": sex,
        "sex_label": SEX_LABELS.get(sex or "", "未填写"),
        "birth_date": data.get("birth_date"),
        "age": timeutil.age_from_birth_date(data.get("birth_date")),
        "contact": data.get("contact"),
        "address": data.get("address"),
        "emergency_contact": data.get("emergency_contact"),
        "health_summary": data.get("health_summary") or "",
        "rehab_precautions": data.get("rehab_precautions") or "",
        "tags": tags,
        "created_at": data.get("created_at"),
        "updated_at": data.get("updated_at"),
        "profile_complete": len(missing) == 0,
        "missing_fields": missing,
    }


def preference_public(row: sqlite3.Row | dict | None) -> dict | None:
    if row is None:
        return None
    data = dict(row)
    return {
        "version": data["version"],
        "allow_reminders": bool(data["allow_reminders"]),
        "allowed_start": data["allowed_start"],
        "allowed_end": data["allowed_end"],
        "daily_limit": data["daily_limit"],
        "min_interval_minutes": data["min_interval_minutes"],
        "quiet_start": data["quiet_start"],
        "quiet_end": data["quiet_end"],
        "allow_ai": bool(data["allow_ai"]),
        "created_at": data.get("created_at"),
    }


def get_patient_by_id(conn: sqlite3.Connection, patient_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
    if row is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "患者档案不存在")
    return row


def get_visible_patient(conn: sqlite3.Connection, patient_id: int) -> sqlite3.Row:
    """医护端可见患者：已审核（正常或停用）；待审核/已拒绝账号不可见。"""
    row = conn.execute(
        """
        SELECT p.* FROM patients p JOIN accounts a ON a.id = p.account_id
        WHERE p.id = ? AND a.status IN ('active', 'disabled')
        """,
        (patient_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "患者档案不存在")
    return row


def get_patient_for_account(conn: sqlite3.Connection, account_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM patients WHERE account_id = ?", (account_id,)).fetchone()
    if row is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "未找到当前账号对应的患者档案")
    return row


def current_preference(conn: sqlite3.Connection, patient_id: int) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM patient_preference_versions WHERE patient_id = ? ORDER BY version DESC LIMIT 1",
        (patient_id,),
    ).fetchone()


def preference_history(conn: sqlite3.Connection, patient_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM patient_preference_versions WHERE patient_id = ? ORDER BY version DESC",
        (patient_id,),
    ).fetchall()
    return [preference_public(row) for row in rows if row is not None]  # type: ignore[misc]


def _validate_profile_payload(payload) -> dict:
    def clean(value: Any) -> str:
        return (value or "").strip()

    name = clean(payload.name)
    if not (1 <= len(name) <= 30):
        raise ApiError(422, "INVALID_NAME", "患者姓名需为 1–30 个字符")
    if payload.sex not in ("male", "female", "other"):
        raise ApiError(422, "INVALID_SEX", "性别取值不合法")
    birth_raw = clean(payload.birth_date)
    try:
        birth = date.fromisoformat(birth_raw)
    except ValueError:
        raise ApiError(422, "INVALID_BIRTH_DATE", "出生日期格式应为 YYYY-MM-DD")
    today = timeutil.today_shanghai()
    if birth > today:
        raise ApiError(422, "INVALID_BIRTH_DATE", "出生日期不能晚于今天")
    if birth.year < 1900:
        raise ApiError(422, "INVALID_BIRTH_DATE", "出生日期超出合理范围")
    contact = clean(payload.contact)
    if not (1 <= len(contact) <= 50):
        raise ApiError(422, "INVALID_CONTACT", "联系方式需为 1–50 个字符")
    address = clean(payload.address)
    if len(address) > 200:
        raise ApiError(422, "INVALID_ADDRESS", "地址不能超过 200 个字符")
    emergency = clean(payload.emergency_contact)
    if len(emergency) > 60:
        raise ApiError(422, "INVALID_EMERGENCY_CONTACT", "紧急联系人不能超过 60 个字符")
    health = clean(payload.health_summary)
    if len(health) > 1000:
        raise ApiError(422, "INVALID_HEALTH_SUMMARY", "健康概况不能超过 1000 个字符")
    precautions = clean(payload.rehab_precautions)
    if len(precautions) > 1000:
        raise ApiError(422, "INVALID_REHAB_PRECAUTIONS", "康复注意事项不能超过 1000 个字符")
    return {
        "name": name,
        "sex": payload.sex,
        "birth_date": birth.isoformat(),
        "contact": contact,
        "address": address or None,
        "emergency_contact": emergency or None,
        "health_summary": health,
        "rehab_precautions": precautions,
    }


def update_profile(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    values = _validate_profile_payload(payload)
    before = _profile_snapshot(patient)
    with transaction(conn, immediate=True):
        conn.execute(
            """
            UPDATE patients SET name = ?, sex = ?, birth_date = ?, contact = ?, address = ?,
                emergency_contact = ?, health_summary = ?, rehab_precautions = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                values["name"], values["sex"], values["birth_date"], values["contact"], values["address"],
                values["emergency_contact"], values["health_summary"], values["rehab_precautions"],
                timeutil.now_iso(), patient["id"],
            ),
        )
        after_row = get_patient_by_id(conn, int(patient["id"]))
        after = _profile_snapshot(after_row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role=account["role"],
            action="patient.profile.updated",
            entity_type="patient",
            entity_id=patient["id"],
            patient_id=int(patient["id"]),
            before=before,
            after=after,
            request=request,
        )
    return patient_public(after_row)


def update_preferences(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    for field, label in (("allowed_start", "允许开始时间"), ("allowed_end", "允许结束时间"), ("quiet_start", "免打扰开始时间"), ("quiet_end", "免打扰结束时间")):
        problem = security.time_problem(getattr(payload, field), label)
        if problem:
            raise ApiError(422, "INVALID_TIME", problem)
    if security.hhmm_to_minutes(payload.allowed_start) >= security.hhmm_to_minutes(payload.allowed_end):
        raise ApiError(422, "INVALID_ALLOWED_WINDOW", "允许提醒的开始时间必须早于结束时间")
    if not (1 <= payload.daily_limit <= 10):
        raise ApiError(422, "INVALID_DAILY_LIMIT", "每日自动提醒上限需为 1–10 条")
    if not (15 <= payload.min_interval_minutes <= 720):
        raise ApiError(422, "INVALID_MIN_INTERVAL", "最小提醒间隔需为 15–720 分钟")
    with transaction(conn, immediate=True):
        current = current_preference(conn, int(patient["id"]))
        next_version = (int(current["version"]) + 1) if current else 1
        before = preference_public(current)
        conn.execute(
            """
            INSERT INTO patient_preference_versions(
                patient_id, version, allow_reminders, allowed_start, allowed_end, daily_limit,
                min_interval_minutes, quiet_start, quiet_end, allow_ai, created_by_account_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(patient["id"]), next_version, 1 if payload.allow_reminders else 0,
                payload.allowed_start, payload.allowed_end, int(payload.daily_limit), int(payload.min_interval_minutes),
                payload.quiet_start, payload.quiet_end, 1 if payload.allow_ai else 0, int(account["id"]), timeutil.now_iso(),
            ),
        )
        after_row = current_preference(conn, int(patient["id"]))
        after = preference_public(after_row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role=account["role"],
            action="patient.preferences.updated",
            entity_type="patient",
            entity_id=patient["id"],
            patient_id=int(patient["id"]),
            before=before,
            after=after,
            request=request,
        )
    return after  # type: ignore[return-value]


def _medical_patient_row(row: sqlite3.Row) -> dict:
    data = dict(row)
    missing = missing_profile_fields(data)
    return {
        "patient": patient_public(data),
        "account": account_public(data),
        "profile_complete": len(missing) == 0,
    }


def list_patients_for_medical(conn: sqlite3.Connection, q: str | None = None) -> list[dict]:
    sql = """
        SELECT p.*, a.username, a.display_name, a.status AS account_status, a.title
        FROM patients p JOIN accounts a ON a.id = p.account_id
        WHERE a.status IN ('active', 'disabled')
    """
    args: list[Any] = []
    if q and q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (p.name LIKE ? OR p.patient_code LIKE ? OR a.username LIKE ? OR a.display_name LIKE ?)"
        args.extend([like, like, like, like])
    sql += " ORDER BY p.created_at DESC, p.id DESC"
    rows = conn.execute(sql, args).fetchall()
    out = []
    for row in rows:
        data = dict(row)
        out.append({
            "patient_id": data["id"],
            "patient_code": data["patient_code"],
            "name": data["name"],
            "sex": data["sex"],
            "sex_label": SEX_LABELS.get(data["sex"] or "", "未填写"),
            "age": timeutil.age_from_birth_date(data["birth_date"]),
            "birth_date": data["birth_date"],
            "contact": data["contact"],
            "account_status": data["account_status"],
            "username": data["username"],
            "profile_complete": len(missing_profile_fields(data)) == 0,
            "created_at": data["created_at"],
            "updated_at": data["updated_at"],
        })
    return out


def patient_detail_for_medical(conn: sqlite3.Connection, patient_id: int) -> dict:
    row = conn.execute(
        """
        SELECT p.*, a.username, a.display_name, a.role, a.status, a.title, a.created_at AS account_created_at,
               a.reviewed_at, a.reviewed_by, a.rejection_reason
        FROM patients p JOIN accounts a ON a.id = p.account_id
        WHERE p.id = ?
        """,
        (patient_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "患者档案不存在")
    data = dict(row)
    if data["status"] in ("pending", "rejected"):
        raise ApiError(404, "PATIENT_NOT_FOUND", "患者档案不存在")
    account = {
        "id": data["account_id"], "username": data["username"], "role": data["role"],
        "display_name": data["display_name"], "title": data["title"], "status": data["status"],
    }
    return {
        "patient": patient_public(data),
        "account": account,
        "profile_complete": len(missing_profile_fields(data)) == 0,
    }


def patient_home(conn: sqlite3.Connection, account: sqlite3.Row) -> dict:
    patient = get_patient_for_account(conn, int(account["id"]))
    pref = current_preference(conn, int(patient["id"]))
    assessment_count = conn.execute(
        "SELECT COUNT(*) AS n FROM assessments a WHERE a.patient_id = ? AND NOT EXISTS (SELECT 1 FROM assessments b WHERE b.supersedes_id = a.id)",
        (int(patient["id"]),),
    ).fetchone()["n"]
    reference_count = conn.execute(
        "SELECT COUNT(*) AS n FROM reference_plans r WHERE r.patient_id = ? AND NOT EXISTS (SELECT 1 FROM reference_plans b WHERE b.supersedes_id = r.id)",
        (int(patient["id"]),),
    ).fetchone()["n"]
    today_local = timeutil.utcnow().astimezone(timeutil.SHANGHAI).date().isoformat()
    today_tasks = conn.execute(
        "SELECT COUNT(*) AS n FROM task_instances WHERE patient_id = ? AND scheduled_date = ? AND status = 'pending'",
        (int(patient["id"]), today_local),
    ).fetchone()["n"]
    active_plan = conn.execute("SELECT id, version_no FROM plan_versions WHERE patient_id = ? AND status = 'active'", (int(patient["id"]),)).fetchone()
    unread_messages = conn.execute("SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = ? AND is_read = 0", (int(account["id"]),)).fetchone()["n"]
    return {
        "account": account_public(account),
        "patient": patient_public(patient),
        "preference": preference_public(pref),
        "summary": {
            "today_tasks": int(today_tasks),
            "unread_messages": int(unread_messages),
            "assessments": int(assessment_count),
            "reference_plans": int(reference_count),
            "active_plan_id": int(active_plan["id"]) if active_plan is not None else None,
            "active_plan_version_no": int(active_plan["version_no"]) if active_plan is not None else None,
        },
        "notice": "当前已开放：账号与档案、评估与参考方案、康复计划与今日任务、任务反馈（24 小时更正）与执行记录；规则跟进与站内消息将在后续切片接入。",
    }


def medical_home(conn: sqlite3.Connection, account: sqlite3.Row) -> dict:
    patient_count = conn.execute(
        "SELECT COUNT(*) AS n FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.status IN ('active', 'disabled')"
    ).fetchone()["n"]
    pending_reviews = conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE status = 'pending_review'").fetchone()["n"]
    followup_counts = conn.execute(
        """
        SELECT SUM(CASE WHEN status IN ('open', 'in_progress', 'pending_confirmation') THEN 1 ELSE 0 END) AS open_total,
               SUM(CASE WHEN status IN ('open', 'in_progress', 'pending_confirmation') AND priority = 'high' THEN 1 ELSE 0 END) AS high_open
        FROM followups
        """
    ).fetchone()
    return {
        "account": account_public(account),
        "patient_count": int(patient_count),
        "todo": {
            "pending_reviews": int(pending_reviews),
            "pending_followups": int(followup_counts["open_total"] or 0),
            "high_priority_followups": int(followup_counts["high_open"] or 0),
        },
        "notice": "当前已开放：患者档案、临床评估与参考方案、资料完整性、计划草案/审核、任务反馈与不适高优跟进；规则跟进、消息与阶段分析将在后续切片接入。",
    }
