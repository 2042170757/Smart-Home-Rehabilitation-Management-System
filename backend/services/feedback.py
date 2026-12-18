# -*- coding: utf-8 -*-
"""任务三态反馈、24h 更正、医护更正/补录、不适上报 T-01 高优跟进与历史回放（P0 切片 5）。"""
from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from .patients import get_visible_patient
from . import messages as messages_svc
from . import rules_config as rules_config_svc
from . import rules as rules_svc

FEEDBACK_STATES = ("completed", "partial", "not_completed")
STATE_LABELS = {"completed": "已完成", "partial": "部分完成", "not_completed": "未完成"}
FEEDBACK_TAGS = ("forgot", "unclear", "time_unsuitable", "discomfort", "other")
TAG_LABELS = {
    "forgot": "忘记了",
    "unclear": "动作不理解",
    "time_unsuitable": "时间不合适",
    "discomfort": "身体不适",
    "other": "其他",
}
REPORTER_LABELS = {"self": "患者本人", "family": "家属代填", "medical": "医护补录/更正"}
CORRECTION_WINDOW_HOURS = 24


def _today() -> date:
    return timeutil.utcnow().astimezone(timeutil.SHANGHAI).date()


def _get_instance(conn: sqlite3.Connection, instance_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT i.*, t.instructions, t.duration_minutes, t.precautions, t.completion_criteria,
               v.version_no, v.status AS plan_status, v.start_date, v.end_date
        FROM task_instances i
        JOIN plan_tasks t ON t.id = i.plan_task_id
        JOIN plan_versions v ON v.id = i.plan_version_id
        WHERE i.id = ?
        """,
        (instance_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "TASK_INSTANCE_NOT_FOUND", "任务实例不存在")
    return row


def _get_feedback_row(conn: sqlite3.Connection, feedback_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT f.*, acc.display_name AS reporter_name
        FROM task_feedback f LEFT JOIN accounts acc ON acc.id = f.reported_by_account_id
        WHERE f.id = ?
        """,
        (feedback_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "FEEDBACK_NOT_FOUND", "反馈记录不存在")
    return row


def _feedback_for_instance(conn: sqlite3.Connection, instance_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM task_feedback WHERE task_instance_id = ?", (instance_id,)).fetchone()


def _revision_public(row: sqlite3.Row, names: dict[int, str]) -> dict:
    tags = json.loads(row["tags_json"] or "[]")
    return {
        "id": row["id"],
        "feedback_id": row["feedback_id"],
        "revision_no": row["revision_no"],
        "feedback_state": row["feedback_state"],
        "state_label": STATE_LABELS.get(row["feedback_state"], row["feedback_state"]),
        "tags": tags,
        "tag_labels": [TAG_LABELS.get(t, t) for t in tags],
        "note": row["note"],
        "reporter": row["reporter"],
        "reporter_label": REPORTER_LABELS.get(row["reporter"], row["reporter"]),
        "source": row["source"],
        "changed_by_account_id": row["changed_by_account_id"],
        "changed_by_name": names.get(int(row["changed_by_account_id"]), "—"),
        "change_type": row["change_type"],
        "reason": row["reason"],
        "created_at": row["created_at"],
    }


def _revisions(conn: sqlite3.Connection, feedback_id: int) -> list[dict]:
    rows = conn.execute("SELECT * FROM task_feedback_revisions WHERE feedback_id = ? ORDER BY revision_no", (feedback_id,)).fetchall()
    ids = {int(r["changed_by_account_id"]) for r in rows}
    names: dict[int, str] = {}
    if ids:
        placeholders = ",".join("?" for _ in ids)
        for acc in conn.execute(f"SELECT id, display_name FROM accounts WHERE id IN ({placeholders})", tuple(ids)).fetchall():
            names[int(acc["id"])] = acc["display_name"]
    return [_revision_public(r, names) for r in rows]


def _within_correction_window(row: sqlite3.Row) -> bool:
    try:
        created = timeutil.parse_iso(row["created_at"])
    except Exception:
        return False
    return timeutil.utcnow() <= created + timedelta(hours=CORRECTION_WINDOW_HOURS)


def _can_patient_correct(row: sqlite3.Row | None) -> bool:
    return bool(row is not None and row["source"] == "patient" and _within_correction_window(row))


def _feedback_public(row: sqlite3.Row, *, can_correct: bool = False) -> dict:
    tags = json.loads(row["tags_json"] or "[]")
    data = {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "task_instance_id": row["task_instance_id"],
        "plan_version_id": row["plan_version_id"],
        "plan_task_id": row["plan_task_id"],
        "feedback_state": row["feedback_state"],
        "state_label": STATE_LABELS.get(row["feedback_state"], row["feedback_state"]),
        "tags": tags,
        "tag_labels": [TAG_LABELS.get(t, t) for t in tags],
        "note": row["note"],
        "reporter": row["reporter"],
        "reporter_label": REPORTER_LABELS.get(row["reporter"], row["reporter"]),
        "reporter_name": row["reporter_name"] if "reporter_name" in row.keys() else None,
        "source": row["source"],
        "reported_by_account_id": row["reported_by_account_id"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "revision_no": row["revision_no"],
        "last_corrected_by_account_id": row["last_corrected_by_account_id"],
        "last_correction_reason": row["last_correction_reason"],
        "corrected_at": row["corrected_at"],
        "can_correct": can_correct,
    }
    return data


def _validate_state_tags_note(state: str, tags: Any, note: str) -> tuple[str, list[str], str]:
    st = (state or "").strip()
    if st not in FEEDBACK_STATES:
        raise ApiError(422, "INVALID_FEEDBACK_STATE", "反馈状态必须为已完成、部分完成或未完成")
    if not isinstance(tags, list):
        raise ApiError(422, "INVALID_FEEDBACK_TAG", "反馈标签必须为数组")
    normalized: list[str] = []
    for raw in tags:
        tag = str(raw).strip()
        if tag not in FEEDBACK_TAGS:
            raise ApiError(422, "INVALID_FEEDBACK_TAG", f"不支持的反馈标签：{tag}")
        if tag not in normalized:
            normalized.append(tag)
    note_s = str(note or "").strip()
    if len(note_s) > 500:
        raise ApiError(422, "FEEDBACK_NOTE_TOO_LONG", "补充说明不能超过 500 个字符")
    if "discomfort" in normalized and not note_s:
        raise ApiError(422, "DISCOMFORT_NOTE_REQUIRED", "选择“身体不适”时必须填写具体不适情况，便于医护优先跟进")
    return st, normalized, note_s


def _validate_reporter(reporter: str) -> str:
    r = (reporter or "").strip()
    if r not in ("self", "family"):
        raise ApiError(422, "INVALID_REPORTER", "患者端反馈必须选择“患者本人”或“家属代填”")
    return r


def _validate_reason(reason: str, *, required: bool = True) -> str:
    r = str(reason or "").strip()
    if required and not r:
        raise ApiError(422, "CORRECTION_REASON_REQUIRED", "更正/补录必须填写原因")
    if len(r) > 200:
        raise ApiError(422, "CORRECTION_REASON_TOO_LONG", "原因不能超过 200 个字符")
    return r


def _audit_feedback_summary(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    return {
        "feedback_id": row["id"],
        "task_instance_id": row["task_instance_id"],
        "feedback_state": row["feedback_state"],
        "tags": json.loads(row["tags_json"] or "[]"),
        "note": row["note"],
        "reporter": row["reporter"],
        "source": row["source"],
        "revision_no": row["revision_no"],
        "last_correction_reason": row["last_correction_reason"],
    }


def _ensure_discomfort_followup(conn: sqlite3.Connection, feedback_id: int, instance: sqlite3.Row, request=None) -> tuple[int | None, bool]:
    """身体不适 → 立即创建 T-01 高优共享待办；同一反馈只建一条，不受冷却抑制、不自动改计划。"""
    row = conn.execute("SELECT * FROM task_feedback WHERE id = ?", (feedback_id,)).fetchone()
    if row is None:
        return None, False
    tags = json.loads(row["tags_json"] or "[]")
    if "discomfort" not in tags:
        return None, False
    dedupe_key = f"T-01:feedback:{feedback_id}"
    existing = conn.execute("SELECT * FROM followups WHERE dedupe_key = ?", (dedupe_key,)).fetchone()
    note = row["note"] or "患者反馈身体不适"
    reason = f"患者反馈身体不适：{note}"
    evidence = {
        "trigger": "T-01",
        "feedback_id": feedback_id,
        "task_instance_id": instance["id"],
        "task_code": instance["task_code"],
        "task_name": instance["task_name"],
        "scheduled_date": instance["scheduled_date"],
        "scheduled_time": instance["scheduled_time"],
        "feedback_state": row["feedback_state"],
        "tags": tags,
        "note": note,
        "reporter": row["reporter"],
        "feedback_revision_no": row["revision_no"],
    }
    if existing is not None:
        if existing["status"] != "resolved":
            conn.execute(
                "UPDATE followups SET reason = ?, evidence_json = ?, updated_at = ? WHERE id = ?",
                (reason[:500], json.dumps(evidence, ensure_ascii=False), timeutil.now_iso(), int(existing["id"])),
            )
            conn.execute(
                "INSERT INTO followup_events(followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, detail_json, created_at) VALUES (?, 'evidence_appended', ?, ?, ?, ?, ?, ?, ?)",
                (int(existing["id"]), int(row["reported_by_account_id"]), "patient" if row["source"] == "patient" else "medical", existing["status"], existing["status"], "追加/更新身体不适证据", json.dumps(evidence, ensure_ascii=False), timeutil.now_iso()),
            )
        return int(existing["id"]), False
    now = timeutil.now_iso()
    cfg = rules_config_svc.get_current_config(conn)
    cur = conn.execute(
        """
        INSERT INTO followups(patient_id, plan_version_id, task_instance_id, feedback_id, trigger_code, problem_key, priority,
                              title, reason, evidence_json, status, dedupe_key, config_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'T-01', ?, 'high', ?, ?, ?, 'open', ?, ?, ?, ?)
        """,
        (
            int(row["patient_id"]), int(row["plan_version_id"]), int(row["task_instance_id"]), feedback_id,
            dedupe_key, "身体不适高优跟进", reason[:500], json.dumps(evidence, ensure_ascii=False), dedupe_key,
            int(cfg["version_no"]), now, now,
        ),
    )
    followup_id = int(cur.lastrowid)
    conn.execute(
        "INSERT INTO followup_events(followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, detail_json, created_at) VALUES (?, 'created', ?, ?, NULL, 'open', ?, ?, ?)",
        (followup_id, int(row["reported_by_account_id"]), "patient" if row["source"] == "patient" else "medical", "触发 T-01 身体不适高优跟进；不受冷却抑制、不自动改计划", json.dumps({"trigger_code": "T-01", "config_version": cfg["version_no"], "dedupe_key": dedupe_key}, ensure_ascii=False), now),
    )
    # 患者回执（交易性，不占自动提醒配额） + 所有正常医护站内通知
    templates = cfg["config"].get("message_templates", {})
    patient_row = conn.execute("SELECT account_id FROM patients WHERE id = ?", (int(row["patient_id"]),)).fetchone()
    if patient_row is not None:
        receipt = templates.get("discomfort_receipt", {"title": "身体不适已记录", "body": "你反馈的身体不适已记录并进入医护高优跟进。请先停止当前训练并联系医护；如症状严重或加重请及时就医。"})
        messages_svc.send_message(
            conn, recipient_account_id=int(patient_row["account_id"]), recipient_role="patient", template="discomfort_receipt",
            title=receipt["title"], body=receipt["body"], link="/app/history", related_type="followup", related_id=followup_id,
            dedupe_key=f"followup:{followup_id}:patient:receipt", auto_reminder=False,
        )
    assigned = templates.get("followup_assigned", {"title": "新的跟进待办", "body": "{title}：{reason}"})
    sent_medical = messages_svc.notify_medical(
        conn, template="followup_assigned", title=assigned["title"],
        body=assigned["body"].format(title="身体不适高优跟进", reason=reason[:420]),
        link=f"/workbench/followups/{followup_id}", related_type="followup", related_id=followup_id,
        dedupe_prefix=f"followup:{followup_id}:high",
    )
    conn.execute(
        "INSERT INTO followup_events(followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, detail_json, created_at) VALUES (?, 'message_sent', NULL, 'system', 'open', 'open', ?, ?, ?)",
        (followup_id, "已发送患者不适回执并通知所有正常医护账号", json.dumps({"medical_notified": sent_medical, "patient_receipt": patient_row is not None}, ensure_ascii=False), now),
    )
    log_audit(
        conn,
        actor_account_id=int(row["reported_by_account_id"]),
        actor_role="patient" if row["source"] == "patient" else "medical",
        action="followup.created",
        entity_type="followup",
        entity_id=followup_id,
        patient_id=int(row["patient_id"]),
        after={"trigger_code": "T-01", "priority": "high", "status": "open", "reason": reason[:500], "feedback_id": feedback_id},
        reason="身体不适立即进入高优共享待办（不受冷却抑制、不自动修改计划）",
        request=request,
    )
    return followup_id, True


def _insert_revision(conn: sqlite3.Connection, *, feedback_id: int, revision_no: int, state: str, tags: list[str], note: str, reporter: str, source: str, changed_by: int, change_type: str, reason: str | None, created_at: str) -> None:
    conn.execute(
        """
        INSERT INTO task_feedback_revisions(feedback_id, revision_no, feedback_state, tags_json, note, reporter, source,
                                            changed_by_account_id, change_type, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (feedback_id, revision_no, state, json.dumps(tags, ensure_ascii=False), note, reporter, source, changed_by, change_type, reason, created_at),
    )


def _check_instance_due(instance: sqlite3.Row) -> None:
    if instance["status"] == "cancelled":
        raise ApiError(409, "TASK_CANCELLED", "该任务所属计划已被取代或取消，不能填写/补录反馈")
    if instance["scheduled_date"] > _today().isoformat():
        raise ApiError(422, "TASK_NOT_YET_DUE", "未来任务尚未到执行日期，不能提前填写反馈")


def _result(conn: sqlite3.Connection, feedback_id: int, *, message: str, followup_id: int | None = None, idempotent: bool = False, for_medical: bool = False) -> dict:
    row = _get_feedback_row(conn, feedback_id)
    data = _feedback_public(row, can_correct=(for_medical or _can_patient_correct(row)))
    data["revisions"] = _revisions(conn, feedback_id)
    return {
        "message": message,
        "feedback": data,
        "followup_id": followup_id,
        "idempotent_replay": idempotent,
    }


def create_patient_feedback(conn: sqlite3.Connection, patient: sqlite3.Row, instance_id: int, payload, request=None) -> dict:
    instance = _get_instance(conn, instance_id)
    if int(instance["patient_id"]) != int(patient["id"]):
        raise ApiError(404, "TASK_INSTANCE_NOT_FOUND", "任务实例不存在")
    _check_instance_due(instance)
    state, tags, note = _validate_state_tags_note(payload.feedback_state, payload.tags, payload.note)
    reporter = _validate_reporter(payload.reporter)
    existing = _feedback_for_instance(conn, instance_id)
    if existing is not None:
        if existing["feedback_state"] == state and json.loads(existing["tags_json"] or "[]") == tags and existing["note"] == note and existing["reporter"] == reporter:
            followup = conn.execute("SELECT id FROM followups WHERE feedback_id = ?", (int(existing["id"]),)).fetchone()
            return _result(conn, int(existing["id"]), message="反馈已提交（重复提交未新增记录）", followup_id=int(followup["id"]) if followup else None, idempotent=True)
        raise ApiError(409, "FEEDBACK_ALREADY_EXISTS", "该任务已有反馈；如需修改请在提交后 24 小时内使用“更正反馈”", {"feedback_id": int(existing["id"])})
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        existing = _feedback_for_instance(conn, instance_id)
        if existing is not None:
            raise ApiError(409, "FEEDBACK_ALREADY_EXISTS", "该任务已有反馈，请刷新后使用更正")
        cur = conn.execute(
            """
            INSERT INTO task_feedback(patient_id, task_instance_id, plan_version_id, plan_task_id, feedback_state, tags_json,
                                      note, reporter, source, reported_by_account_id, created_at, updated_at, revision_no)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'patient', ?, ?, ?, 1)
            """,
            (int(patient["id"]), instance_id, int(instance["plan_version_id"]), int(instance["plan_task_id"]), state, json.dumps(tags, ensure_ascii=False), note, reporter, int(patient["account_id"]), now, now),
        )
        feedback_id = int(cur.lastrowid)
        _insert_revision(conn, feedback_id=feedback_id, revision_no=1, state=state, tags=tags, note=note, reporter=reporter, source="patient", changed_by=int(patient["account_id"]), change_type="create", reason=None, created_at=now)
        conn.execute("UPDATE task_instances SET status = ? WHERE id = ?", (state, instance_id))
        followup_id, _created = _ensure_discomfort_followup(conn, feedback_id, instance, request=request)
        row = _get_feedback_row(conn, feedback_id)
        log_audit(conn, actor_account_id=int(patient["account_id"]), actor_role="patient", action="feedback.created", entity_type="task_feedback", entity_id=feedback_id, patient_id=int(patient["id"]), after=_audit_feedback_summary(conn, row), reason="患者端提交任务反馈", request=request)
    rules_svc.evaluate_feedback_rules(conn, int(patient["id"]), latest_feedback_id=feedback_id, request=request)
    return _result(conn, feedback_id, message="反馈已提交，感谢你的记录。", followup_id=followup_id)


def correct_patient_feedback(conn: sqlite3.Connection, patient: sqlite3.Row, feedback_id: int, payload, request=None) -> dict:
    row = _get_feedback_row(conn, feedback_id)
    if int(row["patient_id"]) != int(patient["id"]):
        raise ApiError(404, "FEEDBACK_NOT_FOUND", "反馈记录不存在")
    if row["source"] != "patient":
        raise ApiError(403, "FEEDBACK_NOT_EDITABLE", "该记录由医护补录，患者端不能修改；请联系医护更正")
    if not _within_correction_window(row):
        raise ApiError(403, "FEEDBACK_CORRECTION_WINDOW_CLOSED", "已超过提交后 24 小时更正时限；如需修改请联系医护更正")
    state, tags, note = _validate_state_tags_note(payload.feedback_state, payload.tags, payload.note)
    reporter = _validate_reporter(payload.reporter or row["reporter"])
    reason = _validate_reason(payload.reason)
    instance = _get_instance(conn, int(row["task_instance_id"]))
    if row["feedback_state"] == state and json.loads(row["tags_json"] or "[]") == tags and row["note"] == note and row["reporter"] == reporter:
        raise ApiError(422, "FEEDBACK_NO_CHANGES", "未修改任何反馈内容；如仅需补充说明，请同时修改备注")
    now = timeutil.now_iso()
    before = _audit_feedback_summary(conn, row)
    with transaction(conn, immediate=True):
        new_revision = int(row["revision_no"]) + 1
        conn.execute(
            """
            UPDATE task_feedback SET feedback_state = ?, tags_json = ?, note = ?, reporter = ?, updated_at = ?,
                revision_no = ?, last_corrected_by_account_id = ?, last_correction_reason = ?, corrected_at = ?
            WHERE id = ?
            """,
            (state, json.dumps(tags, ensure_ascii=False), note, reporter, now, new_revision, int(patient["account_id"]), reason, now, feedback_id),
        )
        _insert_revision(conn, feedback_id=feedback_id, revision_no=new_revision, state=state, tags=tags, note=note, reporter=reporter, source="patient", changed_by=int(patient["account_id"]), change_type="correct", reason=reason, created_at=now)
        conn.execute("UPDATE task_instances SET status = ? WHERE id = ?", (state, int(row["task_instance_id"])))
        followup_id, _created = _ensure_discomfort_followup(conn, feedback_id, instance, request=request)
        updated = _get_feedback_row(conn, feedback_id)
        log_audit(conn, actor_account_id=int(patient["account_id"]), actor_role="patient", action="feedback.corrected", entity_type="task_feedback", entity_id=feedback_id, patient_id=int(patient["id"]), before=before, after=_audit_feedback_summary(conn, updated), reason=reason, request=request)
    rules_svc.evaluate_feedback_rules(conn, int(patient["id"]), latest_feedback_id=feedback_id, request=request)
    return _result(conn, feedback_id, message="反馈更正已保存，更正前后的内容与原因均已记录。", followup_id=followup_id)


def backfill_feedback(conn: sqlite3.Connection, account: sqlite3.Row, instance_id: int, payload, request=None) -> dict:
    instance = _get_instance(conn, instance_id)
    get_visible_patient(conn, int(instance["patient_id"]))
    _check_instance_due(instance)
    state, tags, note = _validate_state_tags_note(payload.feedback_state, payload.tags, payload.note)
    reason = _validate_reason(payload.reason)
    existing = _feedback_for_instance(conn, instance_id)
    if existing is not None:
        raise ApiError(409, "FEEDBACK_ALREADY_EXISTS", "该任务已有反馈，如需修改请使用“更正反馈”", {"feedback_id": int(existing["id"])})
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        cur = conn.execute(
            """
            INSERT INTO task_feedback(patient_id, task_instance_id, plan_version_id, plan_task_id, feedback_state, tags_json,
                                      note, reporter, source, reported_by_account_id, created_at, updated_at, revision_no)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'medical', 'medical_backfill', ?, ?, ?, 1)
            """,
            (int(instance["patient_id"]), instance_id, int(instance["plan_version_id"]), int(instance["plan_task_id"]), state, json.dumps(tags, ensure_ascii=False), note, int(account["id"]), now, now),
        )
        feedback_id = int(cur.lastrowid)
        _insert_revision(conn, feedback_id=feedback_id, revision_no=1, state=state, tags=tags, note=note, reporter="medical", source="medical_backfill", changed_by=int(account["id"]), change_type="backfill", reason=reason, created_at=now)
        conn.execute("UPDATE task_instances SET status = ? WHERE id = ?", (state, instance_id))
        followup_id, _created = _ensure_discomfort_followup(conn, feedback_id, instance, request=request)
        row = _get_feedback_row(conn, feedback_id)
        log_audit(conn, actor_account_id=int(account["id"]), actor_role="medical", action="feedback.backfilled", entity_type="task_feedback", entity_id=feedback_id, patient_id=int(instance["patient_id"]), after=_audit_feedback_summary(conn, row), reason=reason, request=request)
    rules_svc.evaluate_feedback_rules(conn, int(instance["patient_id"]), latest_feedback_id=feedback_id, request=request)
    return _result(conn, feedback_id, message="医护补录已保存，并记录补录原因、操作者与时间。", followup_id=followup_id, for_medical=True)


def correct_medical_feedback(conn: sqlite3.Connection, account: sqlite3.Row, feedback_id: int, payload, request=None) -> dict:
    row = _get_feedback_row(conn, feedback_id)
    get_visible_patient(conn, int(row["patient_id"]))
    state, tags, note = _validate_state_tags_note(payload.feedback_state, payload.tags, payload.note)
    reason = _validate_reason(payload.reason)
    instance = _get_instance(conn, int(row["task_instance_id"]))
    if row["feedback_state"] == state and json.loads(row["tags_json"] or "[]") == tags and row["note"] == note:
        raise ApiError(422, "FEEDBACK_NO_CHANGES", "未修改任何反馈内容")
    now = timeutil.now_iso()
    before = _audit_feedback_summary(conn, row)
    with transaction(conn, immediate=True):
        new_revision = int(row["revision_no"]) + 1
        conn.execute(
            """
            UPDATE task_feedback SET feedback_state = ?, tags_json = ?, note = ?, updated_at = ?, revision_no = ?,
                last_corrected_by_account_id = ?, last_correction_reason = ?, corrected_at = ?
            WHERE id = ?
            """,
            (state, json.dumps(tags, ensure_ascii=False), note, now, new_revision, int(account["id"]), reason, now, feedback_id),
        )
        _insert_revision(conn, feedback_id=feedback_id, revision_no=new_revision, state=state, tags=tags, note=note, reporter=row["reporter"], source=row["source"], changed_by=int(account["id"]), change_type="correct", reason=reason, created_at=now)
        conn.execute("UPDATE task_instances SET status = ? WHERE id = ?", (state, int(row["task_instance_id"])))
        followup_id, _created = _ensure_discomfort_followup(conn, feedback_id, instance, request=request)
        updated = _get_feedback_row(conn, feedback_id)
        log_audit(conn, actor_account_id=int(account["id"]), actor_role="medical", action="feedback.corrected", entity_type="task_feedback", entity_id=feedback_id, patient_id=int(row["patient_id"]), before=before, after=_audit_feedback_summary(conn, updated), reason=reason, request=request)
    rules_svc.evaluate_feedback_rules(conn, int(row["patient_id"]), latest_feedback_id=feedback_id, request=request)
    return _result(conn, feedback_id, message="医护更正已保存，更正前后的内容与原因均已记录。", followup_id=followup_id, for_medical=True)


# ============================================================
# 历史回放与跟进列表
# ============================================================


def _instance_public_with_feedback(conn: sqlite3.Connection, instance: sqlite3.Row, feedback: sqlite3.Row | None, *, for_medical: bool) -> dict:
    inst_status = instance["status"]
    data = {
        "id": instance["id"],
        "plan_version_id": instance["plan_version_id"],
        "plan_version_no": instance["version_no"] if "version_no" in instance.keys() else None,
        "plan_task_id": instance["plan_task_id"],
        "task_code": instance["task_code"],
        "task_name": instance["task_name"],
        "scheduled_date": instance["scheduled_date"],
        "scheduled_time": instance["scheduled_time"],
        "scheduled_at": instance["scheduled_at"],
        "status": inst_status,
        "instructions": instance["instructions"] if "instructions" in instance.keys() else None,
        "duration_minutes": instance["duration_minutes"] if "duration_minutes" in instance.keys() else None,
        "precautions": instance["precautions"] if "precautions" in instance.keys() else None,
        "completion_criteria": instance["completion_criteria"] if "completion_criteria" in instance.keys() else None,
        "feedback": None,
        "can_feedback": False,
        "can_correct": False,
        "discomfort_followup_id": None,
    }
    due = instance["scheduled_date"] <= _today().isoformat()
    if feedback is not None:
        fb = _feedback_public(feedback, can_correct=(for_medical or _can_patient_correct(feedback)))
        fb["revisions"] = _revisions(conn, int(feedback["id"]))
        data["feedback"] = fb
        data["can_correct"] = bool(for_medical or _can_patient_correct(feedback))
        f = conn.execute("SELECT id FROM followups WHERE feedback_id = ? AND trigger_code = 'T-01'", (int(feedback["id"]),)).fetchone()
        data["discomfort_followup_id"] = int(f["id"]) if f else None
    else:
        data["can_feedback"] = bool(due and inst_status != "cancelled")
    return data


def enrich_instances(conn: sqlite3.Connection, patient_id: int, instances: list[dict], *, for_medical: bool = False) -> list[dict]:
    """给 patient_plan 的今日实例附加反馈/可操作标记（不重复查询整段历史）。"""
    result = []
    for item in instances:
        row = _get_instance(conn, int(item["id"]))
        fb = _feedback_for_instance(conn, int(item["id"]))
        enriched = _instance_public_with_feedback(conn, row, fb, for_medical=for_medical)
        # 保留 patient_plan 原先提供的字段
        merged = {**item, **enriched}
        result.append(merged)
    return result


def feedback_history(conn: sqlite3.Connection, patient_id: int, *, days: int = 14, for_medical: bool = False) -> dict:
    days = max(1, min(int(days), 60))
    today = _today()
    from_date = today - timedelta(days=days - 1)
    rows = conn.execute(
        """
        SELECT i.*, t.instructions, t.duration_minutes, t.precautions, t.completion_criteria,
               v.version_no, v.status AS plan_status
        FROM task_instances i
        JOIN plan_tasks t ON t.id = i.plan_task_id
        JOIN plan_versions v ON v.id = i.plan_version_id
        WHERE i.patient_id = ? AND i.scheduled_date BETWEEN ? AND ?
          AND (i.status != 'cancelled' OR EXISTS (SELECT 1 FROM task_feedback f WHERE f.task_instance_id = i.id))
        ORDER BY i.scheduled_date DESC, i.scheduled_time, i.id
        """,
        (patient_id, from_date.isoformat(), today.isoformat()),
    ).fetchall()
    items = []
    for inst in rows:
        fb = _feedback_for_instance(conn, int(inst["id"]))
        items.append(_instance_public_with_feedback(conn, inst, fb, for_medical=for_medical))
    return {
        "today": today.isoformat(),
        "from_date": from_date.isoformat(),
        "to_date": today.isoformat(),
        "days": days,
        "items": items,
        "notice": "没有填写反馈的任务不会被判定为“未完成”；只显示任务记录与已填写的反馈。",
    }


def followup_public(row: sqlite3.Row) -> dict:
    evidence = {}
    try:
        evidence = json.loads(row["evidence_json"] or "{}")
    except ValueError:
        evidence = {}
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "patient_name": row["patient_name"] if "patient_name" in row.keys() else None,
        "patient_code": row["patient_code"] if "patient_code" in row.keys() else None,
        "plan_version_id": row["plan_version_id"],
        "task_instance_id": row["task_instance_id"],
        "feedback_id": row["feedback_id"],
        "trigger_code": row["trigger_code"],
        "priority": row["priority"],
        "title": row["title"],
        "reason": row["reason"],
        "evidence": evidence,
        "status": row["status"],
        "resolution_note": row["resolution_note"],
        "resolved_by_account_id": row["resolved_by_account_id"],
        "resolved_at": row["resolved_at"],
        "dedupe_key": row["dedupe_key"],
        "adjust_count": row["adjust_count"],
        "last_adjusted_at": row["last_adjusted_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_followups(conn: sqlite3.Connection, *, status: str | None = "open", priority: str | None = None, patient_id: int | None = None, limit: int = 100) -> dict:
    clauses = []
    params: list[Any] = []
    if status and status != "all":
        if status not in ("open", "in_progress", "pending_confirmation", "resolved", "cancelled"):
            raise ApiError(422, "INVALID_FOLLOWUP_STATUS", "跟进状态筛选不合法")
        clauses.append("f.status = ?")
        params.append(status)
    if priority:
        if priority not in ("high", "normal"):
            raise ApiError(422, "INVALID_FOLLOWUP_PRIORITY", "优先级筛选不合法")
        clauses.append("f.priority = ?")
        params.append(priority)
    if patient_id is not None:
        clauses.append("f.patient_id = ?")
        params.append(int(patient_id))
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    limit = max(1, min(int(limit), 200))
    rows = conn.execute(
        f"""
        SELECT f.*, p.name AS patient_name, p.patient_code AS patient_code
        FROM followups f JOIN patients p ON p.id = f.patient_id
        {where}
        ORDER BY CASE f.priority WHEN 'high' THEN 0 ELSE 1 END, f.created_at DESC, f.id DESC
        LIMIT ?
        """,
        (*params, limit),
    ).fetchall()
    open_counts = conn.execute(
        """
        SELECT SUM(CASE WHEN status IN ('open', 'in_progress', 'pending_confirmation') THEN 1 ELSE 0 END) AS open_total,
               SUM(CASE WHEN status IN ('open', 'in_progress', 'pending_confirmation') AND priority = 'high' THEN 1 ELSE 0 END) AS high_open
        FROM followups
        """
    ).fetchone()
    return {
        "followups": [rules_svc.followup_public(r) for r in rows],
        "counts": {"open_total": int(open_counts["open_total"] or 0), "high_open": int(open_counts["high_open"] or 0)},
    }
