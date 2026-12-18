# -*- coding: utf-8 -*-
"""临床资料：评估、参考方案（只追加/更正）与资料完整性检查（PLN-01～03）。"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from .patients import (
    current_preference,
    get_visible_patient,
    missing_profile_fields,
    patient_public,
)

ASSESSMENT_TEXT_LIMITS = {
    "source": (1, 50, "评估来源"),
    "health_summary": (1, 1000, "健康概况"),
    "functional_status": (1, 1000, "功能与活动情况"),
    "rehab_goals": (1, 1000, "康复目标"),
    "precautions": (1, 500, "禁忌/注意事项"),
    "notes": (0, 1000, "补充备注"),
}

REFERENCE_LIMITS = {
    "title": (1, 80, "参考方案标题"),
    "source": (1, 80, "方案来源"),
    "target_goals": (1, 1000, "适用目标"),
    "activities": (1, 2000, "建议活动"),
    "frequency": (1, 100, "建议频次"),
    "duration": (1, 100, "建议时长"),
    "intensity": (1, 100, "建议强度"),
    "precautions": (1, 500, "注意事项"),
}


def _clean_fields(payload: Any, limits: dict, extra: tuple[str, ...] = ()) -> dict:
    values: dict[str, Any] = {}
    for field, (low, high, label) in limits.items():
        value = getattr(payload, field, "")
        value = "" if value is None else str(value).strip()
        if len(value) < low:
            raise ApiError(422, f"INVALID_{field.upper()}", f"{label}不能为空")
        if len(value) > high:
            raise ApiError(422, f"INVALID_{field.upper()}", f"{label}不能超过 {high} 个字符")
        values[field] = value
    for field in extra:
        value = getattr(payload, field, None)
        value = None if value is None else str(value).strip()
        values[field] = value or None
    return values


def _reason(payload: Any) -> str:
    reason = str(getattr(payload, "correction_reason", "") or "").strip()
    if not reason:
        raise ApiError(422, "CORRECTION_REASON_REQUIRED", "更正必须填写原因")
    if len(reason) > 200:
        raise ApiError(422, "CORRECTION_REASON_TOO_LONG", "更正原因不能超过 200 个字符")
    return reason


def _parse_assessed_at(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        raise ApiError(422, "INVALID_ASSESSED_AT", "请填写评估时间")
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ApiError(422, "INVALID_ASSESSED_AT", "评估时间格式不合法，请使用 YYYY-MM-DDTHH:MM")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timeutil.SHANGHAI)
    parsed = parsed.astimezone(timezone.utc)
    if parsed > timeutil.utcnow().replace(microsecond=0) + timeutil.timedelta(minutes=5):
        raise ApiError(422, "ASSESSED_AT_IN_FUTURE", "评估时间不能晚于当前时间")
    if parsed.year < 2000:
        raise ApiError(422, "INVALID_ASSESSED_AT", "评估时间超出合理范围")
    return parsed.isoformat()


# ============================================================
# 评估
# ============================================================


def _assessment_public(row: sqlite3.Row, superseded_by_id: int | None = None) -> dict:
    data = dict(row)
    return {
        "id": data["id"],
        "patient_id": data["patient_id"],
        "assessed_at": data["assessed_at"],
        "assessor_account_id": data["assessor_account_id"],
        "assessor_name": data.get("assessor_name"),
        "source": data["source"],
        "health_summary": data["health_summary"],
        "functional_status": data["functional_status"],
        "rehab_goals": data["rehab_goals"],
        "precautions": data["precautions"],
        "notes": data.get("notes") or "",
        "supersedes_id": data.get("supersedes_id"),
        "correction_reason": data.get("correction_reason"),
        "created_at": data["created_at"],
        "is_current": superseded_by_id is None,
        "superseded_by_id": superseded_by_id,
    }


def list_assessments(conn: sqlite3.Connection, patient_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT a.*, acc.display_name AS assessor_name,
               (SELECT b.id FROM assessments b WHERE b.supersedes_id = a.id) AS superseded_by_id
        FROM assessments a JOIN accounts acc ON acc.id = a.assessor_account_id
        WHERE a.patient_id = ?
        ORDER BY a.assessed_at DESC, a.id DESC
        """,
        (patient_id,),
    ).fetchall()
    return [_assessment_public(row, row["superseded_by_id"]) for row in rows]


def _current_assessment_rows(conn: sqlite3.Connection, patient_id: int) -> list[sqlite3.Row]:
    return conn.execute(
        """
        SELECT a.* FROM assessments a
        WHERE a.patient_id = ?
          AND NOT EXISTS (SELECT 1 FROM assessments b WHERE b.supersedes_id = a.id)
        ORDER BY a.assessed_at DESC, a.id DESC
        """,
        (patient_id,),
    ).fetchall()


def create_assessment(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    values = _clean_fields(payload, ASSESSMENT_TEXT_LIMITS)
    assessed_at = _parse_assessed_at(payload.assessed_at)
    with transaction(conn, immediate=True):
        cur = conn.execute(
            """
            INSERT INTO assessments(patient_id, assessed_at, assessor_account_id, source, health_summary,
                                    functional_status, rehab_goals, precautions, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(patient["id"]), assessed_at, int(account["id"]), values["source"], values["health_summary"],
                values["functional_status"], values["rehab_goals"], values["precautions"], values["notes"], timeutil.now_iso(),
            ),
        )
        new_id = int(cur.lastrowid)
        row = _get_assessment(conn, new_id)
        public = _assessment_public(row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="clinical.assessment.created",
            entity_type="assessment",
            entity_id=new_id,
            patient_id=int(patient["id"]),
            after=public,
            request=request,
        )
    return public


def _get_assessment(conn: sqlite3.Connection, assessment_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT a.*, acc.display_name AS assessor_name
        FROM assessments a JOIN accounts acc ON acc.id = a.assessor_account_id
        WHERE a.id = ?
        """,
        (assessment_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "ASSESSMENT_NOT_FOUND", "评估记录不存在")
    return row


def correct_assessment(conn: sqlite3.Connection, account: sqlite3.Row, assessment_id: int, payload, request=None) -> dict:
    values = _clean_fields(payload, ASSESSMENT_TEXT_LIMITS)
    assessed_at = _parse_assessed_at(payload.assessed_at)
    reason = _reason(payload)
    with transaction(conn, immediate=True):
        target = _get_assessment(conn, assessment_id)
        patient = get_visible_patient(conn, int(target["patient_id"]))
        child = conn.execute("SELECT id FROM assessments WHERE supersedes_id = ?", (assessment_id,)).fetchone()
        if child is not None:
            raise ApiError(409, "NOT_CURRENT_VERSION", "该评估已被更正，请对当前有效版本再次更正")
        try:
            cur = conn.execute(
                """
                INSERT INTO assessments(patient_id, assessed_at, assessor_account_id, source, health_summary,
                                        functional_status, rehab_goals, precautions, notes, supersedes_id, correction_reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    int(patient["id"]), assessed_at, int(account["id"]), values["source"], values["health_summary"],
                    values["functional_status"], values["rehab_goals"], values["precautions"], values["notes"],
                    assessment_id, reason, timeutil.now_iso(),
                ),
            )
        except sqlite3.IntegrityError:
            raise ApiError(409, "NOT_CURRENT_VERSION", "该评估刚被其他账号更正，请刷新后重试")
        new_id = int(cur.lastrowid)
        row = _get_assessment(conn, new_id)
        public = _assessment_public(row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="clinical.assessment.corrected",
            entity_type="assessment",
            entity_id=new_id,
            patient_id=int(patient["id"]),
            before=_assessment_public_target(target),
            after=public,
            reason=reason,
            request=request,
        )
    return public


def _assessment_public_target(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "assessed_at": row["assessed_at"],
        "source": row["source"],
        "health_summary": row["health_summary"],
        "functional_status": row["functional_status"],
        "rehab_goals": row["rehab_goals"],
        "precautions": row["precautions"],
        "notes": row.get("notes") if isinstance(row, dict) else row["notes"],
    }


# ============================================================
# 参考方案
# ============================================================


def _reference_public(row: sqlite3.Row, superseded_by_id: int | None = None) -> dict:
    data = dict(row)
    return {
        "id": data["id"],
        "patient_id": data["patient_id"],
        "title": data["title"],
        "source": data["source"],
        "target_goals": data["target_goals"],
        "activities": data["activities"],
        "frequency": data["frequency"],
        "duration": data["duration"],
        "intensity": data["intensity"],
        "precautions": data["precautions"],
        "attachment_name": data.get("attachment_name"),
        "recorded_by_account_id": data["recorded_by_account_id"],
        "recorder_name": data.get("recorder_name"),
        "supersedes_id": data.get("supersedes_id"),
        "correction_reason": data.get("correction_reason"),
        "created_at": data["created_at"],
        "is_current": superseded_by_id is None,
        "superseded_by_id": superseded_by_id,
    }


def list_reference_plans(conn: sqlite3.Connection, patient_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT r.*, acc.display_name AS recorder_name,
               (SELECT b.id FROM reference_plans b WHERE b.supersedes_id = r.id) AS superseded_by_id
        FROM reference_plans r JOIN accounts acc ON acc.id = r.recorded_by_account_id
        WHERE r.patient_id = ?
        ORDER BY r.created_at DESC, r.id DESC
        """,
        (patient_id,),
    ).fetchall()
    return [_reference_public(row, row["superseded_by_id"]) for row in rows]


def _current_reference_rows(conn: sqlite3.Connection, patient_id: int) -> list[sqlite3.Row]:
    return conn.execute(
        """
        SELECT r.* FROM reference_plans r
        WHERE r.patient_id = ?
          AND NOT EXISTS (SELECT 1 FROM reference_plans b WHERE b.supersedes_id = r.id)
        ORDER BY r.created_at DESC, r.id DESC
        """,
        (patient_id,),
    ).fetchall()


def _get_reference(conn: sqlite3.Connection, reference_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT r.*, acc.display_name AS recorder_name
        FROM reference_plans r JOIN accounts acc ON acc.id = r.recorded_by_account_id
        WHERE r.id = ?
        """,
        (reference_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "REFERENCE_PLAN_NOT_FOUND", "参考方案不存在")
    return row


def create_reference_plan(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    values = _clean_fields(payload, REFERENCE_LIMITS, extra=("attachment_name",))
    if values["attachment_name"] and len(values["attachment_name"]) > 120:
        raise ApiError(422, "INVALID_ATTACHMENT_NAME", "附件名称不能超过 120 个字符")
    with transaction(conn, immediate=True):
        cur = conn.execute(
            """
            INSERT INTO reference_plans(patient_id, title, source, target_goals, activities, frequency, duration,
                                        intensity, precautions, attachment_name, recorded_by_account_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(patient["id"]), values["title"], values["source"], values["target_goals"], values["activities"],
                values["frequency"], values["duration"], values["intensity"], values["precautions"],
                values["attachment_name"], int(account["id"]), timeutil.now_iso(),
            ),
        )
        new_id = int(cur.lastrowid)
        row = _get_reference(conn, new_id)
        public = _reference_public(row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="clinical.reference_plan.created",
            entity_type="reference_plan",
            entity_id=new_id,
            patient_id=int(patient["id"]),
            after=public,
            request=request,
        )
    return public


def correct_reference_plan(conn: sqlite3.Connection, account: sqlite3.Row, reference_id: int, payload, request=None) -> dict:
    values = _clean_fields(payload, REFERENCE_LIMITS, extra=("attachment_name",))
    if values["attachment_name"] and len(values["attachment_name"]) > 120:
        raise ApiError(422, "INVALID_ATTACHMENT_NAME", "附件名称不能超过 120 个字符")
    reason = _reason(payload)
    with transaction(conn, immediate=True):
        target = _get_reference(conn, reference_id)
        patient = get_visible_patient(conn, int(target["patient_id"]))
        child = conn.execute("SELECT id FROM reference_plans WHERE supersedes_id = ?", (reference_id,)).fetchone()
        if child is not None:
            raise ApiError(409, "NOT_CURRENT_VERSION", "该参考方案已被更正，请对当前有效版本再次更正")
        try:
            cur = conn.execute(
                """
                INSERT INTO reference_plans(patient_id, title, source, target_goals, activities, frequency, duration,
                                            intensity, precautions, attachment_name, recorded_by_account_id,
                                            supersedes_id, correction_reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    int(patient["id"]), values["title"], values["source"], values["target_goals"], values["activities"],
                    values["frequency"], values["duration"], values["intensity"], values["precautions"],
                    values["attachment_name"], int(account["id"]), reference_id, reason, timeutil.now_iso(),
                ),
            )
        except sqlite3.IntegrityError:
            raise ApiError(409, "NOT_CURRENT_VERSION", "该参考方案刚被其他账号更正，请刷新后重试")
        new_id = int(cur.lastrowid)
        row = _get_reference(conn, new_id)
        public = _reference_public(row)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="clinical.reference_plan.corrected",
            entity_type="reference_plan",
            entity_id=new_id,
            patient_id=int(patient["id"]),
            before={"id": target["id"], "title": target["title"], "source": target["source"], "target_goals": target["target_goals"], "activities": target["activities"]},
            after=public,
            reason=reason,
            request=request,
        )
    return public


# ============================================================
# 资料完整性与患者只读
# ============================================================


def readiness(conn: sqlite3.Connection, patient_id: int) -> dict:
    patient = get_visible_patient(conn, patient_id)
    missing_profile = missing_profile_fields(dict(patient))
    current_assessments = _current_assessment_rows(conn, patient_id)
    current_refs = _current_reference_rows(conn, patient_id)
    latest = current_assessments[0] if current_assessments else None
    pref = current_preference(conn, patient_id)
    items = [
        {
            "key": "profile",
            "label": "患者档案完整",
            "ok": len(missing_profile) == 0,
            "detail": "姓名、性别、出生日期、联系方式、健康概况与康复注意事项均已填写" if not missing_profile else "尚缺：" + "、".join(m["label"] for m in missing_profile),
        },
        {
            "key": "assessment",
            "label": "至少一份有效评估",
            "ok": latest is not None,
            "detail": (
                f"最近评估：{timeutil.parse_iso(latest['assessed_at']).astimezone(timeutil.SHANGHAI).strftime('%Y-%m-%d %H:%M') if latest else ''} · {latest['source']}"
                if latest is not None else "尚未录入评估"
            ),
        },
        {
            "key": "reference_plan",
            "label": "至少一份参考方案",
            "ok": len(current_refs) > 0,
            "detail": f"当前有效参考方案 {len(current_refs)} 份" if current_refs else "尚未登记参考方案",
        },
        {
            "key": "precautions",
            "label": "禁忌/注意事项已确认",
            "ok": bool(latest is not None and str(latest["precautions"]).strip()),
            "detail": "最近评估已填写禁忌/注意事项（没有请填写“无”）" if latest is not None and str(latest["precautions"]).strip() else "需要最近一份评估填写禁忌/注意事项（可为“无”）",
        },
    ]
    missing = [item["label"] for item in items if not item["ok"]]
    return {
        "patient_id": patient_id,
        "ready": len(missing) == 0,
        "items": items,
        "missing": missing,
        "ai_allowed": bool(pref["allow_ai"]) if pref is not None else False,
        "assessment_count": len(current_assessments),
        "reference_plan_count": len(current_refs),
        "latest_assessment": _assessment_public(latest) if latest is not None else None,
        "patient": patient_public(patient),
    }


def clinical_bundle(conn: sqlite3.Connection, patient_id: int, *, current_only: bool = False) -> dict:
    assessments = list_assessments(conn, patient_id)
    references = list_reference_plans(conn, patient_id)
    if current_only:
        assessments = [a for a in assessments if a["is_current"]]
        references = [r for r in references if r["is_current"]]
    return {"assessments": assessments, "reference_plans": references}


def patient_clinical(conn: sqlite3.Connection, patient_id: int) -> dict:
    bundle = clinical_bundle(conn, patient_id, current_only=True)
    return {
        "assessments": bundle["assessments"],
        "reference_plans": bundle["reference_plans"],
        "notice": "仅展示当前有效的评估与参考方案；更正历史由医护端保存。参考方案不是执行计划，计划须经医护审核后生效。",
    }
