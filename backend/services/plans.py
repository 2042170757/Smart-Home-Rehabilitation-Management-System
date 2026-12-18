# -*- coding: utf-8 -*-
"""康复计划版本：人工/AI 草案、提交冻结、审核生效、任务实例、差异与患者当前计划（P0 切片 4）。"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from . import clinical as clinical_svc
from . import feedback as feedback_svc
from . import llm_gateway as llm_gateway_svc
from .patients import current_preference, get_visible_patient, patient_public

MAX_WINDOW_DAYS = 56
TASK_CODE_RE = re.compile(r"^T\d{2,3}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
TASK_FIELD_LABELS = {
    "name": "任务名称",
    "instructions": "动作说明",
    "frequency_per_day": "每日频次",
    "schedule_times": "提醒时间点",
    "duration_minutes": "单次时长",
    "precautions": "任务注意事项",
    "completion_criteria": "完成标准",
    "rationale": "安排依据",
    "evidence_refs": "证据引用",
    "needs_professional_supplement": "需医护补充",
}


def _canonical(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _hash_content(obj: Any) -> str:
    return hashlib.sha256(_canonical(obj).encode("utf-8")).hexdigest()


def _snapshot_refs(conn: sqlite3.Connection, snapshot_id: int | None) -> set[str]:
    if snapshot_id is None:
        return set()
    row = conn.execute("SELECT data_json FROM stage_snapshots WHERE id = ?", (int(snapshot_id),)).fetchone()
    if row is None:
        return set()
    try:
        data = json.loads(row["data_json"] or "{}")
    except ValueError:
        return set()
    return {str(f.get("id")) for f in data.get("facts", []) if isinstance(f, dict) and f.get("id")}


def _today() -> date:
    return timeutil.utcnow().astimezone(timeutil.SHANGHAI).date()


def _text(value: Any, label: str, low: int, high: int, code: str = "INVALID_PLAN_CONTENT") -> str:
    s = "" if value is None else str(value).strip()
    if len(s) < low:
        raise ApiError(422, code, f"{label}不能为空")
    if len(s) > high:
        raise ApiError(422, code, f"{label}不能超过 {high} 个字符")
    return s


def _date(value: Any, label: str) -> date:
    raw = "" if value is None else str(value).strip()
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise ApiError(422, "INVALID_PLAN_DATES", f"{label}格式不合法，请使用 YYYY-MM-DD")


def _plan_dates(start_value: Any, end_value: Any, review_value: Any) -> tuple[date, date, date]:
    start = _date(start_value, "计划开始日期")
    end = _date(end_value, "计划结束日期")
    review = _date(review_value, "复评日期")
    if not (start <= review <= end):
        raise ApiError(422, "INVALID_PLAN_DATES", "日期需满足：开始日期 ≤ 复评日期 ≤ 结束日期")
    span = (end - start).days + 1
    if span < 1 or span > MAX_WINDOW_DAYS:
        raise ApiError(422, "INVALID_PLAN_DATES", f"计划周期需为 1–{MAX_WINDOW_DAYS} 天")
    return start, end, review


# ============================================================
# 读取与序列化
# ============================================================


def _get_version(conn: sqlite3.Connection, plan_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT v.*, c.display_name AS creator_name, c.username AS creator_username,
               s.display_name AS submitter_name, r.display_name AS reviewer_name
        FROM plan_versions v
        LEFT JOIN accounts c ON c.id = v.created_by_account_id
        LEFT JOIN accounts s ON s.id = v.submitted_by_account_id
        LEFT JOIN accounts r ON r.id = v.reviewed_by_account_id
        WHERE v.id = ?
        """,
        (plan_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "PLAN_NOT_FOUND", "计划版本不存在")
    return row


def _load_tasks(conn: sqlite3.Connection, plan_id: int) -> list[dict]:
    rows = conn.execute("SELECT * FROM plan_tasks WHERE plan_version_id = ? ORDER BY sort_order, id", (plan_id,)).fetchall()
    tasks = []
    for row in rows:
        tasks.append(
            {
                "id": row["id"],
                "task_code": row["task_code"],
                "name": row["name"],
                "instructions": row["instructions"],
                "frequency_per_day": row["frequency_per_day"],
                "schedule_times": json.loads(row["schedule_times_json"]),
                "duration_minutes": row["duration_minutes"],
                "precautions": row["precautions"],
                "completion_criteria": row["completion_criteria"],
                "rationale": row["rationale"],
                "evidence_refs": json.loads(row["evidence_refs_json"]),
                "needs_professional_supplement": bool(row["needs_professional_supplement"]),
            }
        )
    return tasks


def _content_from_row(row: sqlite3.Row, tasks: list[dict]) -> dict:
    return {
        "overall_goal": row["overall_goal"],
        "start_date": row["start_date"],
        "end_date": row["end_date"],
        "review_date": row["review_date"],
        "precautions": row["precautions"],
        "change_summary": row["change_summary"] or "",
        "open_questions": json.loads(row["open_questions_json"] or "[]"),
        "tasks": [
            {
                "task_code": t["task_code"],
                "name": t["name"],
                "instructions": t["instructions"],
                "frequency_per_day": t["frequency_per_day"],
                "schedule_times": t["schedule_times"],
                "duration_minutes": t["duration_minutes"],
                "precautions": t["precautions"],
                "completion_criteria": t["completion_criteria"],
                "rationale": t["rationale"],
                "evidence_refs": t["evidence_refs"],
                "needs_professional_supplement": t["needs_professional_supplement"],
            }
            for t in tasks
        ],
    }


def _summary(row: sqlite3.Row, task_count: int | None = None) -> dict:
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "version_no": row["version_no"],
        "status": row["status"],
        "source": row["source"],
        "overall_goal": row["overall_goal"],
        "start_date": row["start_date"],
        "end_date": row["end_date"],
        "review_date": row["review_date"],
        "precautions": row["precautions"],
        "change_summary": row["change_summary"] or "",
        "created_by_account_id": row["created_by_account_id"],
        "creator_name": row["creator_name"] if "creator_name" in row.keys() else None,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "submitted_by_account_id": row["submitted_by_account_id"],
        "submitter_name": row["submitter_name"] if "submitter_name" in row.keys() else None,
        "submitted_at": row["submitted_at"],
        "reviewed_by_account_id": row["reviewed_by_account_id"],
        "reviewer_name": row["reviewer_name"] if "reviewer_name" in row.keys() else None,
        "reviewed_at": row["reviewed_at"],
        "review_comment": row["review_comment"],
        "effective_from": row["effective_from"],
        "ai_invocation_id": row["ai_invocation_id"],
        "based_on_version_id": row["based_on_version_id"],
        "change_type": row["change_type"] if "change_type" in row.keys() else "initial",
        "source_snapshot_id": row["source_snapshot_id"] if "source_snapshot_id" in row.keys() else None,
        "source_analysis_id": row["source_analysis_id"] if "source_analysis_id" in row.keys() else None,
        "superseded_by_version_id": row["superseded_by_version_id"],
        "task_count": task_count if task_count is not None else None,
    }


def _audit_summary(row: sqlite3.Row, tasks: list[dict]) -> dict:
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "version_no": row["version_no"],
        "status": row["status"],
        "source": row["source"],
        "overall_goal": row["overall_goal"],
        "start_date": row["start_date"],
        "end_date": row["end_date"],
        "review_date": row["review_date"],
        "task_codes": [t["task_code"] for t in tasks],
        "ai_invocation_id": row["ai_invocation_id"],
        "change_type": row["change_type"] if "change_type" in row.keys() else "initial",
        "source_snapshot_id": row["source_snapshot_id"] if "source_snapshot_id" in row.keys() else None,
        "source_analysis_id": row["source_analysis_id"] if "source_analysis_id" in row.keys() else None,
        "submitted_by_account_id": row["submitted_by_account_id"],
    }


def list_versions(conn: sqlite3.Connection, patient_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT v.*, c.display_name AS creator_name, s.display_name AS submitter_name, r.display_name AS reviewer_name,
               (SELECT COUNT(*) FROM plan_tasks t WHERE t.plan_version_id = v.id) AS task_count
        FROM plan_versions v
        LEFT JOIN accounts c ON c.id = v.created_by_account_id
        LEFT JOIN accounts s ON s.id = v.submitted_by_account_id
        LEFT JOIN accounts r ON r.id = v.reviewed_by_account_id
        WHERE v.patient_id = ?
        ORDER BY v.version_no DESC
        """,
        (patient_id,),
    ).fetchall()
    return [_summary(row, row["task_count"]) for row in rows]


def _plan_diff(base: dict, target: dict) -> dict:
    """轻量差异：meta + 任务新增/删除/字段变化，用于审核与历史追溯。"""
    meta_changes = []
    for field, label in (
        ("overall_goal", "总体目标"),
        ("start_date", "开始日期"),
        ("end_date", "结束日期"),
        ("review_date", "复评日期"),
        ("precautions", "通用注意事项"),
        ("change_summary", "调整说明"),
    ):
        if base.get(field) != target.get(field):
            meta_changes.append({"field": field, "label": label, "before": base.get(field), "after": target.get(field)})
    base_tasks = {t["task_code"]: t for t in base["tasks"]}
    target_tasks = {t["task_code"]: t for t in target["tasks"]}
    added = [{"task_code": c, "name": target_tasks[c]["name"]} for c in target_tasks if c not in base_tasks]
    removed = [{"task_code": c, "name": base_tasks[c]["name"]} for c in base_tasks if c not in target_tasks]
    changed = []
    unchanged = []
    for code, t in target_tasks.items():
        if code not in base_tasks:
            continue
        b = base_tasks[code]
        fields = []
        for field, label in TASK_FIELD_LABELS.items():
            if b.get(field) != t.get(field):
                fields.append({"field": field, "label": label, "before": b.get(field), "after": t.get(field)})
        if fields:
            changed.append({"task_code": code, "name": t["name"], "changes": fields})
        else:
            unchanged.append(code)
    return {
        "from": {"id": base.get("id"), "version_no": base.get("version_no"), "status": base.get("status")},
        "to": {"id": target.get("id"), "version_no": target.get("version_no"), "status": target.get("status")},
        "meta_changes": meta_changes,
        "added_tasks": added,
        "removed_tasks": removed,
        "changed_tasks": changed,
        "unchanged_task_codes": unchanged,
    }


def get_plan_detail(conn: sqlite3.Connection, plan_id: int, account: sqlite3.Row | None = None) -> dict:
    row = _get_version(conn, plan_id)
    get_visible_patient(conn, int(row["patient_id"]))
    tasks = _load_tasks(conn, plan_id)
    content = _content_from_row(row, tasks)
    content_with_meta = {**content, "id": row["id"], "version_no": row["version_no"], "status": row["status"]}
    # 调整草案优先与它的基准生效版本比较；普通版本与上一版本比较。
    if row["based_on_version_id"] is not None:
        prev = conn.execute("SELECT * FROM plan_versions WHERE id = ?", (int(row["based_on_version_id"]),)).fetchone()
    else:
        prev = conn.execute(
            "SELECT * FROM plan_versions WHERE patient_id = ? AND version_no < ? ORDER BY version_no DESC LIMIT 1",
            (int(row["patient_id"]), int(row["version_no"])),
        ).fetchone()
    diff = None
    if prev is not None:
        prev_tasks = _load_tasks(conn, int(prev["id"]))
        prev_content = _content_from_row(prev, prev_tasks)
        prev_content.update({"id": prev["id"], "version_no": prev["version_no"], "status": prev["status"]})
        diff = _plan_diff(prev_content, content_with_meta)
    instance_counts = conn.execute(
        "SELECT status, COUNT(*) AS n FROM task_instances WHERE plan_version_id = ? GROUP BY status", (plan_id,)
    ).fetchall()
    instances_by_status = {r["status"]: int(r["n"]) for r in instance_counts}
    detail = {
        **_summary(row, len(tasks)),
        "tasks": tasks,
        "open_questions": content["open_questions"],
        "diff_from_previous": diff,
        "frozen": row["status"] != "draft",
        "content_hash": row["content_hash"],
    }
    if account is not None:
        detail["can_edit"] = row["status"] == "draft"
        detail["can_submit"] = row["status"] == "draft"
        detail["can_review"] = row["status"] == "pending_review"
        detail["is_self_review"] = row["status"] == "pending_review" and row["submitted_by_account_id"] == account["id"]
    detail["instance_counts"] = instances_by_status
    return detail


def patient_plan(conn: sqlite3.Connection, patient_id: int) -> dict:
    today = _today().isoformat()
    active = conn.execute(
        "SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'active' ORDER BY version_no DESC LIMIT 1", (patient_id,)
    ).fetchone()
    plan = None
    today_instances: list[dict] = []
    if active is not None:
        row = _get_version(conn, int(active["id"]))
        tasks = _load_tasks(conn, int(active["id"]))
        plan = {**_summary(row, len(tasks)), "tasks": tasks, "open_questions": json.loads(row["open_questions_json"] or "[]")}
        instances = conn.execute(
            """
            SELECT i.*, t.instructions, t.duration_minutes, t.precautions, t.completion_criteria, t.rationale
            FROM task_instances i JOIN plan_tasks t ON t.id = i.plan_task_id
            WHERE i.patient_id = ? AND i.scheduled_date = ? AND i.status != 'cancelled'
            ORDER BY i.scheduled_time, i.id
            """,
            (patient_id, today),
        ).fetchall()
        raw_today_instances = [
            {
                "id": r["id"],
                "plan_version_id": r["plan_version_id"],
                "task_code": r["task_code"],
                "task_name": r["task_name"],
                "scheduled_date": r["scheduled_date"],
                "scheduled_time": r["scheduled_time"],
                "scheduled_at": r["scheduled_at"],
                "status": r["status"],
                "instructions": r["instructions"],
                "duration_minutes": r["duration_minutes"],
                "precautions": r["precautions"],
                "completion_criteria": r["completion_criteria"],
            }
            for r in instances
        ]
        today_instances = feedback_svc.enrich_instances(conn, patient_id, raw_today_instances)
    history_rows = conn.execute(
        """
        SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'superseded' ORDER BY version_no DESC
        """,
        (patient_id,),
    ).fetchall()
    history = []
    for r in history_rows:
        n = conn.execute("SELECT COUNT(*) AS n FROM plan_tasks WHERE plan_version_id = ?", (r["id"],)).fetchone()["n"]
        history.append({"id": r["id"], "version_no": r["version_no"], "overall_goal": r["overall_goal"], "start_date": r["start_date"], "end_date": r["end_date"], "task_count": int(n), "superseded_by_version_id": r["superseded_by_version_id"]})
    return {"today": today, "plan": plan, "today_instances": today_instances, "history": history}


# ============================================================
# 校验与规范化
# ============================================================


def _allowed_evidence_refs(conn: sqlite3.Connection, patient_id: int) -> set[str]:
    refs = {f"assessment:{r['id']}" for r in conn.execute("SELECT id FROM assessments WHERE patient_id = ?", (patient_id,)).fetchall()}
    refs |= {f"reference_plan:{r['id']}" for r in conn.execute("SELECT id FROM reference_plans WHERE patient_id = ?", (patient_id,)).fetchall()}
    return refs


def _normalize_content(conn: sqlite3.Connection, patient_id: int, raw: Any, *, source: str, extra_allowed_refs: set[str] | None = None) -> dict:
    if hasattr(raw, "model_dump"):
        data = raw.model_dump()
    elif isinstance(raw, dict):
        data = raw
    else:
        raise ApiError(422, "INVALID_PLAN_CONTENT", "计划内容必须为对象")
    overall_goal = _text(data.get("overall_goal"), "总体康复目标", 5, 200)
    start, end, review = _plan_dates(data.get("start_date"), data.get("end_date"), data.get("review_date"))
    precautions = _text(data.get("precautions"), "通用注意事项", 1, 500)
    change_summary = str(data.get("change_summary") or "").strip()
    if len(change_summary) > 500:
        raise ApiError(422, "INVALID_PLAN_CONTENT", "调整说明不能超过 500 个字符")
    raw_questions = data.get("open_questions") or []
    if not isinstance(raw_questions, list) or len(raw_questions) > 5:
        raise ApiError(422, "INVALID_PLAN_CONTENT", "待确认问题最多 5 条")
    open_questions = [_text(q, f"待确认问题 {i + 1}", 1, 200) for i, q in enumerate(raw_questions)]

    raw_tasks = data.get("tasks")
    if not isinstance(raw_tasks, list) or not (1 <= len(raw_tasks) <= 8):
        raise ApiError(422, "INVALID_PLAN_TASK", "计划任务需为 1–8 项")
    allowed_refs = _allowed_evidence_refs(conn, patient_id)
    if extra_allowed_refs:
        allowed_refs |= set(extra_allowed_refs)

    # 第一遍：先登记所有显式 task_code，避免自动编号与之冲突
    used_codes: set[str] = set()
    explicit: list[str | None] = []
    for i, t in enumerate(raw_tasks):
        if not isinstance(t, dict):
            raise ApiError(422, "INVALID_PLAN_TASK", f"第 {i + 1} 个任务格式不合法")
        code = t.get("task_code")
        code = str(code).strip() if code is not None else ""
        if code:
            if not TASK_CODE_RE.match(code):
                raise ApiError(422, "INVALID_PLAN_TASK", f"第 {i + 1} 个任务编号必须形如 T01")
            if code in used_codes:
                raise ApiError(422, "INVALID_PLAN_TASK", f"任务编号重复：{code}")
            used_codes.add(code)
            explicit.append(code)
        else:
            explicit.append(None)

    tasks: list[dict] = []
    next_num = 1
    for i, t in enumerate(raw_tasks):
        code = explicit[i]
        if code is None:
            while f"T{next_num:02d}" in used_codes:
                next_num += 1
            code = f"T{next_num:02d}"
            used_codes.add(code)
        name = _text(t.get("name"), f"任务 {code} 名称", 1, 40, "INVALID_PLAN_TASK")
        instructions = _text(t.get("instructions"), f"任务 {code} 动作说明", 1, 500, "INVALID_PLAN_TASK")
        freq = t.get("frequency_per_day")
        if not isinstance(freq, int) or isinstance(freq, bool) or not (1 <= freq <= 3):
            raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 每日频次需为 1–3 的整数")
        times_raw = t.get("schedule_times")
        if not isinstance(times_raw, list) or len(times_raw) != freq:
            raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 的提醒时间点数量必须等于每日频次（{freq}）")
        times: list[str] = []
        for raw_time in times_raw:
            time_s = str(raw_time).strip() if raw_time is not None else ""
            if not TIME_RE.match(time_s):
                raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 的提醒时间点必须为 HH:MM")
            if time_s in times:
                raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 的提醒时间点不能重复")
            times.append(time_s)
        duration = t.get("duration_minutes")
        if not isinstance(duration, int) or isinstance(duration, bool) or not (1 <= duration <= 120):
            raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 单次时长需为 1–120 的整数（分钟）")
        task_precautions = _text(t.get("precautions"), f"任务 {code} 注意事项", 1, 300, "INVALID_PLAN_TASK")
        completion = _text(t.get("completion_criteria"), f"任务 {code} 完成标准", 1, 200, "INVALID_PLAN_TASK")
        rationale = str(t.get("rationale") or "").strip()
        if len(rationale) > 300:
            raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 安排依据不能超过 300 个字符")
        if not rationale:
            if source == "ai":
                raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 缺少安排依据")
            rationale = "由医护人工制定"
        needs = t.get("needs_professional_supplement", False)
        if not isinstance(needs, bool):
            raise ApiError(422, "INVALID_PLAN_TASK", f"任务 {code} 的需医护补充标记必须为布尔值")
        raw_refs = t.get("evidence_refs") or []
        if not isinstance(raw_refs, list):
            raise ApiError(422, "INVALID_EVIDENCE_REF", f"任务 {code} 证据引用必须为数组")
        refs: list[str] = []
        for raw_ref in raw_refs:
            ref = str(raw_ref)
            if ref not in allowed_refs:
                raise ApiError(422, "INVALID_EVIDENCE_REF", f"任务 {code} 引用了不存在或不属于该患者的证据：{ref}")
            if ref not in refs:
                refs.append(ref)
        if source == "ai" and not refs and not needs:
            raise ApiError(422, "INVALID_EVIDENCE_REF", f"AI 草案任务 {code} 缺少合法证据引用，且未标记需医护补充")
        tasks.append(
            {
                "task_code": code,
                "name": name,
                "instructions": instructions,
                "frequency_per_day": freq,
                "schedule_times": times,
                "duration_minutes": duration,
                "precautions": task_precautions,
                "completion_criteria": completion,
                "rationale": rationale,
                "evidence_refs": refs,
                "needs_professional_supplement": needs,
            }
        )
    if source == "ai" and not any(t["evidence_refs"] for t in tasks):
        raise ApiError(422, "INVALID_EVIDENCE_REF", "AI 草案至少一个任务需要真实证据引用")
    return {
        "overall_goal": overall_goal,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "review_date": review.isoformat(),
        "precautions": precautions,
        "change_summary": change_summary,
        "open_questions": open_questions,
        "tasks": tasks,
    }


# ============================================================
# 草案创建 / 更新
# ============================================================


def _insert_tasks(conn: sqlite3.Connection, plan_id: int, tasks: list[dict]) -> None:
    for idx, t in enumerate(tasks):
        conn.execute(
            """
            INSERT INTO plan_tasks(plan_version_id, task_code, sort_order, name, instructions, frequency_per_day,
                                   schedule_times_json, duration_minutes, precautions, completion_criteria, rationale,
                                   evidence_refs_json, needs_professional_supplement)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                plan_id, t["task_code"], idx, t["name"], t["instructions"], t["frequency_per_day"],
                json.dumps(t["schedule_times"], ensure_ascii=False), t["duration_minutes"], t["precautions"],
                t["completion_criteria"], t["rationale"], json.dumps(t["evidence_refs"], ensure_ascii=False),
                1 if t["needs_professional_supplement"] else 0,
            ),
        )


def _create_draft(
    conn: sqlite3.Connection,
    account: sqlite3.Row,
    patient: sqlite3.Row,
    content: dict,
    *,
    source: str,
    audit_action: str,
    reason: str | None = None,
    ai_invocation_id: int | None = None,
    based_on_version_id: int | None = None,
    change_type: str = "initial",
    source_snapshot_id: int | None = None,
    source_analysis_id: int | None = None,
    request=None,
) -> dict:
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        max_no = conn.execute("SELECT COALESCE(MAX(version_no), 0) AS n FROM plan_versions WHERE patient_id = ?", (int(patient["id"]),)).fetchone()["n"]
        version_no = int(max_no) + 1
        cur = conn.execute(
            """
            INSERT INTO plan_versions(patient_id, version_no, status, source, overall_goal, start_date, end_date,
                                      review_date, precautions, change_summary, open_questions_json,
                                      created_by_account_id, created_at, updated_by_account_id, updated_at,
                                      ai_invocation_id, based_on_version_id, change_type, source_snapshot_id, source_analysis_id)
            VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(patient["id"]), version_no, source, content["overall_goal"], content["start_date"], content["end_date"],
                content["review_date"], content["precautions"], content["change_summary"],
                json.dumps(content["open_questions"], ensure_ascii=False), int(account["id"]), now, int(account["id"]), now,
                ai_invocation_id, based_on_version_id, change_type, source_snapshot_id, source_analysis_id,
            ),
        )
        plan_id = int(cur.lastrowid)
        _insert_tasks(conn, plan_id, content["tasks"])
        row = _get_version(conn, plan_id)
        tasks = _load_tasks(conn, plan_id)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action=audit_action,
            entity_type="plan_version",
            entity_id=plan_id,
            patient_id=int(patient["id"]),
            after=_audit_summary(row, tasks),
            reason=reason,
            request=request,
        )
    return get_plan_detail(conn, plan_id, account)


def create_manual_draft(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    content = _normalize_content(conn, int(patient["id"]), payload, source="manual")
    return _create_draft(
        conn, account, patient, content, source="manual", audit_action="plan.draft_created",
        reason="医护人工新建草案", request=request,
    )


def update_draft(conn: sqlite3.Connection, account: sqlite3.Row, plan_id: int, payload, request=None) -> dict:
    initial_row = _get_version(conn, plan_id)
    content = _normalize_content(conn, int(initial_row["patient_id"]), payload, source="manual", extra_allowed_refs=_snapshot_refs(conn, initial_row["source_snapshot_id"] if "source_snapshot_id" in initial_row.keys() else None))
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        row = _get_version(conn, plan_id)
        patient = get_visible_patient(conn, int(row["patient_id"]))
        if row["status"] != "draft":
            raise ApiError(409, "PLAN_NOT_EDITABLE", "只有草稿状态的计划可以编辑；提交后内容已冻结")
        if row["source"] == "ai":
            # AI 草案人工编辑后仍保留原来源与调用关联；证据引用允许保留/调整，但不强制严格 AI 校验
            pass
        before_tasks = _load_tasks(conn, plan_id)
        before = {**_audit_summary(row, before_tasks), "content": _content_from_row(row, before_tasks)}
        try:
            conn.execute(
                """
                UPDATE plan_versions SET overall_goal = ?, start_date = ?, end_date = ?, review_date = ?, precautions = ?,
                    change_summary = ?, open_questions_json = ?, updated_by_account_id = ?, updated_at = ?
                WHERE id = ? AND status = 'draft'
                """,
                (
                    content["overall_goal"], content["start_date"], content["end_date"], content["review_date"],
                    content["precautions"], content["change_summary"], json.dumps(content["open_questions"], ensure_ascii=False),
                    int(account["id"]), now, plan_id,
                ),
            )
            conn.execute("DELETE FROM plan_tasks WHERE plan_version_id = ?", (plan_id,))
            _insert_tasks(conn, plan_id, content["tasks"])
        except sqlite3.IntegrityError:
            raise ApiError(409, "PLAN_NOT_EDITABLE", "草稿状态已变化或内容被冻结，请刷新后重试")
        row = _get_version(conn, plan_id)
        tasks = _load_tasks(conn, plan_id)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="plan.draft_updated",
            entity_type="plan_version",
            entity_id=plan_id,
            patient_id=int(patient["id"]),
            before=before,
            after={**_audit_summary(row, tasks), "content": _content_from_row(row, tasks)},
            reason="编辑草稿",
            request=request,
        )
    return get_plan_detail(conn, plan_id, account)


def generate_ai_draft(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    patient_id = int(patient["id"])
    readiness = clinical_svc.readiness(conn, patient_id)
    if not readiness["ready"]:
        raise ApiError(422, "READINESS_INCOMPLETE", "资料不完整，不能调用模型生成 AI 草案；请先补齐：" + "、".join(readiness["missing"]), {"missing": readiness["missing"]})
    if not readiness["ai_allowed"]:
        raise ApiError(422, "AI_NOT_ALLOWED", "患者/家属尚未允许 AI 辅助，不能生成 AI 草案；可改由医护人工起草，或请患者开启同意后重试。")
    today = _today()
    start_s = getattr(payload, "start_date", None) or today.isoformat()
    review_s = getattr(payload, "review_date", None) or (_date(start_s, "计划开始日期") + timedelta(days=13)).isoformat()
    end_s = getattr(payload, "end_date", None) or (_date(start_s, "计划开始日期") + timedelta(days=27)).isoformat()
    start, end, review = _plan_dates(start_s, end_s, review_s)
    if start < today or end < today:
        raise ApiError(422, "PLAN_WINDOW_ENDED", "AI 草案的开始日期不能早于今天，结束日期不能早于今天")
    constraints = {"start_date": start.isoformat(), "end_date": end.isoformat(), "review_date": review.isoformat()}
    bundle = clinical_svc.clinical_bundle(conn, patient_id, current_only=True)
    current_assessments = bundle["assessments"]
    current_references = bundle["reference_plans"]
    latest = current_assessments[0]
    pref = current_preference(conn, patient_id)
    patient_info = patient_public(patient)
    llm_payload = {
        "patient": {
            "patient_code": patient["patient_code"],
            "sex": patient["sex"],
            "age": patient_info["age"],
            "health_summary": patient["health_summary"],
            "rehab_precautions": patient["rehab_precautions"],
        },
        "assessment": {
            "id": latest["id"],
            "source": latest["source"],
            "assessed_at": latest["assessed_at"],
            "health_summary": latest["health_summary"],
            "functional_status": latest["functional_status"],
            "rehab_goals": latest["rehab_goals"],
            "precautions": latest["precautions"],
            "notes": latest["notes"],
        },
        "reference_plans": [
            {
                "id": r["id"], "title": r["title"], "source": r["source"], "target_goals": r["target_goals"],
                "activities": r["activities"], "frequency": r["frequency"], "duration": r["duration"],
                "intensity": r["intensity"], "precautions": r["precautions"],
            }
            for r in current_references
        ],
        "preference": {
            "allowed_start": pref["allowed_start"] if pref is not None else "08:00",
            "allowed_end": pref["allowed_end"] if pref is not None else "21:00",
            "daily_limit": pref["daily_limit"] if pref is not None else 3,
            "min_interval_minutes": pref["min_interval_minutes"] if pref is not None else 60,
            "allow_ai": True,
        },
        "constraints": constraints,
        "today": today.isoformat(),
    }
    result = llm_gateway_svc.call_llm(
        conn, "plan-draft", llm_payload, patient_id=patient_id,
        related_type="patient", related_id=patient_id, created_by_account_id=int(account["id"]),
    )
    invocation_id = int(result["invocation_id"])
    meta = result.get("meta") or {}
    data = result.get("data")
    try:
        content = _normalize_content(conn, patient_id, data, source="ai")
        if (content["start_date"], content["end_date"], content["review_date"]) != (constraints["start_date"], constraints["end_date"], constraints["review_date"]):
            raise ApiError(422, "INVALID_PLAN_CONTENT", "模型输出的日期与约束不一致")
    except ApiError as exc:
        llm_gateway_svc.mark_invocation_invalid(conn, invocation_id, f"Python 二次校验失败：{exc.message}")
        raise ApiError(422, "LLM_INVALID_OUTPUT", "模型输出未通过后端二次校验；请改由医护人工起草或稍后重试，未生成任何计划。", {"invocation_id": invocation_id, "reason": exc.message})
    if not content["change_summary"]:
        content["change_summary"] = (
            f"AI 生成的首版草案（提示版本 {meta.get('prompt_version', 'plan_draft_v1')}，调用 #{invocation_id}，模型 {meta.get('model', '—')}）；待医护审核。"
        )
    detail = _create_draft(
        conn, account, patient, content, source="ai", audit_action="plan.ai_draft_generated",
        reason=f"AI 生成草案（invocation #{invocation_id}，prompt {meta.get('prompt_version')}，model {meta.get('model')}）",
        ai_invocation_id=invocation_id, request=request,
    )
    llm_gateway_svc.link_invocation_related(conn, invocation_id, "plan_version", detail["id"])
    detail["message"] = "AI 草案已生成并保存为草稿；请医护核对、修改后提交审核，未提交/未审核不生效。"
    return detail


# ============================================================
# 提交与审核
# ============================================================


def submit_plan(conn: sqlite3.Connection, account: sqlite3.Row, plan_id: int, request=None) -> dict:
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        row = _get_version(conn, plan_id)
        patient = get_visible_patient(conn, int(row["patient_id"]))
        if row["status"] != "draft":
            raise ApiError(409, "INVALID_PLAN_STATUS", "只有草稿可以提交审核")
        tasks = _load_tasks(conn, plan_id)
        content = _content_from_row(row, tasks)
        # 提交前再次按当前数据库事实校验（证据引用、结构、日期）；不改变内容
        # 提交时按通用结构校验（AI 证据规则已在生成时严格校验；人工编辑后仍需真实引用但不再阻断缺证据的补充任务）
        normalized = _normalize_content(conn, int(patient["id"]), content, source="manual", extra_allowed_refs=_snapshot_refs(conn, row["source_snapshot_id"] if "source_snapshot_id" in row.keys() else None))
        if normalized != content:
            # 保存时已规范化；若出现差异说明存储内容不一致，拒绝提交以防冻结不一致内容
            raise ApiError(409, "PLAN_CONTENT_MISMATCH", "计划内容校验不一致，请联系管理员；未提交")
        start, end, _review = _plan_dates(content["start_date"], content["end_date"], content["review_date"])
        today = _today()
        if end < today:
            raise ApiError(422, "PLAN_WINDOW_ENDED", "计划结束日期已早于今天，请编辑草稿后重新提交")
        frozen = _content_from_row(row, tasks)
        content_hash = _hash_content(frozen)
        conn.execute(
            """
            UPDATE plan_versions SET status = 'pending_review', submitted_by_account_id = ?, submitted_at = ?,
                content_hash = ?, frozen_json = ?, updated_by_account_id = ?, updated_at = ?
            WHERE id = ? AND status = 'draft'
            """,
            (int(account["id"]), now, content_hash, json.dumps(frozen, ensure_ascii=False), int(account["id"]), now, plan_id),
        )
        if conn.execute("SELECT changes() AS n").fetchone()["n"] == 0:
            raise ApiError(409, "INVALID_PLAN_STATUS", "草稿状态已变化，请刷新后重试")
        row = _get_version(conn, plan_id)
        log_audit(
            conn,
            actor_account_id=int(account["id"]),
            actor_role="medical",
            action="plan.submitted",
            entity_type="plan_version",
            entity_id=plan_id,
            patient_id=int(patient["id"]),
            before={"status": "draft", "version_no": row["version_no"]},
            after={**_audit_summary(row, tasks), "content_hash": content_hash, "status": "pending_review"},
            reason="提交审核并冻结内容",
            request=request,
        )
    detail = get_plan_detail(conn, plan_id, account)
    detail["message"] = "已提交审核；内容已冻结，不能再编辑。审核通过后生成任务实例。"
    return detail


def _verify_frozen(conn: sqlite3.Connection, row: sqlite3.Row, tasks: list[dict]) -> dict:
    if not row["frozen_json"] or not row["content_hash"]:
        raise ApiError(409, "FROZEN_CONTENT_MISSING", "冻结快照缺失，无法审核；请重新提交")
    try:
        frozen = json.loads(row["frozen_json"])
    except (TypeError, ValueError):
        raise ApiError(409, "FROZEN_CONTENT_TAMPERED", "冻结快照损坏，无法审核")
    if _hash_content(frozen) != row["content_hash"]:
        raise ApiError(409, "FROZEN_CONTENT_TAMPERED", "冻结快照哈希不一致，无法审核")
    current = _content_from_row(row, tasks)
    if _canonical(current) != _canonical(frozen):
        raise ApiError(409, "FROZEN_CONTENT_TAMPERED", "计划当前内容与冻结快照不一致，无法审核")
    return frozen


def _create_instances(conn: sqlite3.Connection, row: sqlite3.Row, tasks: list[dict], *, today: date) -> int:
    start = max(date.fromisoformat(row["start_date"]), today)
    end = date.fromisoformat(row["end_date"])
    if start > end:
        return 0
    now = timeutil.now_iso()
    count = 0
    for task in tasks:
        task_id = int(task["id"])
        for day_offset in range((end - start).days + 1):
            d = start + timedelta(days=day_offset)
            for time_s in task["schedule_times"]:
                hh, mm = (int(x) for x in time_s.split(":"))
                local_dt = datetime.combine(d, dtime(hh, mm), tzinfo=timeutil.SHANGHAI)
                scheduled_at = local_dt.astimezone(timezone.utc).isoformat()
                conn.execute(
                    """
                    INSERT INTO task_instances(patient_id, plan_version_id, plan_task_id, task_code, task_name,
                                               scheduled_date, scheduled_time, scheduled_at, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                    """,
                    (int(row["patient_id"]), int(row["id"]), task_id, task["task_code"], task["name"], d.isoformat(), time_s, scheduled_at, now),
                )
                count += 1
    return count


def review_plan(conn: sqlite3.Connection, account: sqlite3.Row, plan_id: int, action: str, payload, request=None) -> dict:
    if action not in ("approve", "reject"):
        raise ApiError(400, "INVALID_REVIEW_ACTION", "审核动作不合法")
    comment = str(getattr(payload, "comment", "") or "").strip()
    if len(comment) > 500:
        raise ApiError(422, "REVIEW_COMMENT_TOO_LONG", "审核意见不能超过 500 个字符")
    now = timeutil.now_iso()
    with transaction(conn, immediate=True):
        row = _get_version(conn, plan_id)
        patient = get_visible_patient(conn, int(row["patient_id"]))
        if row["status"] != "pending_review":
            raise ApiError(409, "INVALID_PLAN_STATUS", "只有待审核计划可以审核；该版本可能已被处理，请刷新")
        self_review = int(row["submitted_by_account_id"]) == int(account["id"])
        if self_review and not bool(getattr(payload, "confirm_self_review", False)):
            raise ApiError(422, "SELF_REVIEW_CONFIRMATION_REQUIRED", "该计划由当前账号提交；同一医护账号审核必须显式勾选确认")
        if action == "reject" and not comment:
            raise ApiError(422, "REVIEW_COMMENT_REQUIRED", "驳回计划必须填写原因")
        tasks = _load_tasks(conn, plan_id)
        _verify_frozen(conn, row, tasks)
        before = {"status": "pending_review", "version_no": row["version_no"], "submitted_by_account_id": row["submitted_by_account_id"]}
        if action == "reject":
            conn.execute(
                "UPDATE plan_versions SET status = 'rejected', reviewed_by_account_id = ?, reviewed_at = ?, review_comment = ? WHERE id = ? AND status = 'pending_review'",
                (int(account["id"]), now, comment, plan_id),
            )
            new_row = _get_version(conn, plan_id)
            log_audit(
                conn, actor_account_id=int(account["id"]), actor_role="medical", action="plan.rejected",
                entity_type="plan_version", entity_id=plan_id, patient_id=int(patient["id"]), before=before,
                after={**_audit_summary(new_row, tasks), "self_review_confirmed": self_review},
                reason=(comment + "（本人审核，已显式确认）") if self_review else comment,
                request=request,
            )
            detail = get_plan_detail(conn, plan_id, account)
            detail["message"] = "计划已驳回；内容与历史保留，可新建版本重新起草。"
            return detail

        end = date.fromisoformat(row["end_date"])
        today = _today()
        if end < today:
            raise ApiError(422, "PLAN_WINDOW_ENDED", "计划结束日期已早于今天，不能生效；请驳回并重新起草")
        previous = conn.execute("SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'active'", (int(patient["id"]),)).fetchone()
        if previous is not None:
            conn.execute("UPDATE plan_versions SET status = 'superseded' WHERE id = ? AND status = 'active'", (int(previous["id"]),))
            conn.execute("UPDATE plan_versions SET superseded_by_version_id = ? WHERE id = ?", (plan_id, int(previous["id"])))
            conn.execute("UPDATE task_instances SET status = 'cancelled' WHERE plan_version_id = ? AND status = 'pending'", (int(previous["id"]),))
        effective_from = max(date.fromisoformat(row["start_date"]), today).isoformat()
        try:
            conn.execute(
                """
                UPDATE plan_versions SET status = 'active', reviewed_by_account_id = ?, reviewed_at = ?, review_comment = ?,
                    effective_from = ?, superseded_by_version_id = NULL
                WHERE id = ? AND status = 'pending_review'
                """,
                (int(account["id"]), now, comment, effective_from, plan_id),
            )
        except sqlite3.IntegrityError:
            raise ApiError(409, "PLAN_CONFLICT", "该患者已有其他生效计划，请刷新后重试")
        instance_count = _create_instances(conn, row, tasks, today=today)
        new_row = _get_version(conn, plan_id)
        log_audit(
            conn, actor_account_id=int(account["id"]), actor_role="medical", action="plan.approved",
            entity_type="plan_version", entity_id=plan_id, patient_id=int(patient["id"]),
            before={**before, "superseded_version_id": int(previous["id"]) if previous is not None else None},
            after={**_audit_summary(new_row, tasks), "effective_from": effective_from, "instance_count": instance_count, "self_review_confirmed": self_review},
            reason=(comment + "（本人审核，已显式确认）") if self_review else (comment or "审核通过并生效"),
            request=request,
        )
    detail = get_plan_detail(conn, plan_id, account)
    detail["message"] = f"计划已审核通过并生效，已生成 {instance_count} 条任务实例；患者端可查看当前计划。"
    return detail
