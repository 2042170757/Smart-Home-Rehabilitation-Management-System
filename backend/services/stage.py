# -*- coding: utf-8 -*-
"""阶段快照、阶段分析与调整草案（P0 切片 7）：确定性聚合、不可变快照、LLM 证据校验与血缘。"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import date, timedelta
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from . import llm_gateway as llm_gateway_svc
from . import plans as plans_svc
from . import rules_config as config_svc
from .patients import get_visible_patient, patient_public

STATE_LABELS = {"completed": "已完成", "partial": "部分完成", "not_completed": "未完成"}
TAG_LABELS = {"forgot": "忘记了", "unclear": "动作不理解", "time_unsuitable": "时间不合适", "discomfort": "身体不适", "other": "其他"}
FOLLOWUP_STATUS = {"open": "待处理", "in_progress": "跟进中", "pending_confirmation": "待人工确认", "resolved": "已解决", "cancelled": "已取消"}


def _today() -> date:
    return timeutil.utcnow().astimezone(timeutil.SHANGHAI).date()


def _canonical(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _hash(obj: Any) -> str:
    return hashlib.sha256(_canonical(obj).encode("utf-8")).hexdigest()


def _local_bounds(start: date, end: date) -> tuple[str, str]:
    from datetime import datetime, time as dtime, timezone

    s = datetime.combine(start, dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    e = datetime.combine(end + timedelta(days=1), dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    return s, e


def _snapshot_public(row: sqlite3.Row, data: dict | None = None) -> dict:
    base = {
        "id": row["id"], "patient_id": row["patient_id"], "plan_version_id": row["plan_version_id"],
        "version_no": row["version_no"], "period_start": row["period_start"], "period_end": row["period_end"],
        "supersedes_id": row["supersedes_id"], "correction_reason": row["correction_reason"],
        "content_hash": row["content_hash"], "created_by_account_id": row["created_by_account_id"], "created_at": row["created_at"],
    }
    if data is not None:
        base["patient_name"] = data.get("patient_name")
        base["patient_code"] = data.get("patient_code")
        base["plan_version_no"] = data.get("plan_version_no")
        base["plan_overall_goal"] = data.get("plan_overall_goal")
        base["aggregate"] = data.get("aggregate")
        base["facts"] = data.get("facts", [])
        base["evidence_index"] = data.get("evidence_index", {})
        base["sufficiency"] = data.get("sufficiency", {})
    return base


def _analysis_public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"], "snapshot_id": row["snapshot_id"], "patient_id": row["patient_id"], "source": row["source"],
        "conclusion": row["conclusion"], "summary": row["summary"], "reasons": json.loads(row["reasons_json"] or "[]"),
        "next_review_date": row["next_review_date"], "missing_info": json.loads(row["missing_info_json"] or "[]"),
        "model": row["model"], "prompt_version": row["prompt_version"], "degraded": bool(row["degraded"]),
        "llm_invocation_id": row["llm_invocation_id"], "created_by_account_id": row["created_by_account_id"],
        "created_at": row["created_at"],
    }


def _load_snapshot_row(conn: sqlite3.Connection, snapshot_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM stage_snapshots WHERE id = ?", (snapshot_id,)).fetchone()
    if row is None:
        raise ApiError(404, "SNAPSHOT_NOT_FOUND", "阶段快照不存在")
    return row


def _aggregate_snapshot_data(conn: sqlite3.Connection, patient: sqlite3.Row, plan: sqlite3.Row, period_start: date, period_end: date) -> dict:
    cfg = config_svc.get_current_config(conn)
    min_feedback = int(cfg["config"].get("stage", {}).get("min_feedback", 3))
    instances = conn.execute(
        """
        SELECT i.*, f.id AS fb_id, f.feedback_state, f.tags_json, f.note, f.reporter, f.revision_no, f.created_at AS fb_created_at
        FROM task_instances i
        LEFT JOIN task_feedback f ON f.task_instance_id = i.id
        WHERE i.plan_version_id = ? AND i.scheduled_date BETWEEN ? AND ?
        ORDER BY i.scheduled_date, i.scheduled_time, i.id
        """,
        (int(plan["id"]), period_start.isoformat(), period_end.isoformat()),
    ).fetchall()
    now = timeutil.utcnow()
    feedback_count = completed = partial = not_completed = no_feedback = 0
    barrier: dict[str, int] = {}
    facts: list[dict] = []
    occurrence_ids: list[str] = []
    feedback_ids: list[str] = []
    for inst in instances:
        if inst["fb_id"] is not None:
            feedback_count += 1
            state = inst["feedback_state"]
            if state == "completed":
                completed += 1
            elif state == "partial":
                partial += 1
            elif state == "not_completed":
                not_completed += 1
            try:
                tags = json.loads(inst["tags_json"] or "[]")
            except ValueError:
                tags = []
            for tag in tags:
                barrier[tag] = barrier.get(tag, 0) + 1
            fid = f"feedback:{int(inst['fb_id'])}"
            feedback_ids.append(fid)
            tag_text = "、".join(TAG_LABELS.get(t, t) for t in tags) if tags else "无"
            facts.append({
                "id": fid, "type": "feedback", "date": inst["scheduled_date"],
                "text": f"{inst['scheduled_date']} {inst['scheduled_time']} 任务「{inst['task_name']}」（{inst['task_code']}），反馈：{STATE_LABELS.get(state, state)}；原因标签：{tag_text}；说明：{inst['note'] or '（无）'}；反馈人：{ {'self': '患者本人', 'family': '家属代填', 'medical': '医护补录'}.get(inst['reporter'], inst['reporter']) }；第 {inst['revision_no']} 版。",
            })
        else:
            scheduled_at = timeutil.parse_iso(inst["scheduled_at"])
            if scheduled_at is not None and scheduled_at <= now:
                no_feedback += 1
                oid = f"occurrence:{int(inst['id'])}"
                occurrence_ids.append(oid)
                facts.append({"id": oid, "type": "occurrence", "date": inst["scheduled_date"], "text": f"{inst['scheduled_date']} {inst['scheduled_time']} 任务「{inst['task_name']}」（{inst['task_code']}）到期后未填写反馈；仅表示尚未记录，不判定为未完成。"})
    expected = len(instances)
    start_iso, end_iso = _local_bounds(period_start, period_end)
    followups = conn.execute("SELECT * FROM followups WHERE patient_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at, id", (int(patient["id"]), start_iso, end_iso)).fetchall()
    followup_ids: list[str] = []
    followup_open = followup_resolved = 0
    for f in followups:
        followup_ids.append(f"followup:{int(f['id'])}")
        if f["status"] in ("open", "in_progress", "pending_confirmation"):
            followup_open += 1
        elif f["status"] == "resolved":
            followup_resolved += 1
        facts.append({"id": f"followup:{int(f['id'])}", "type": "followup", "date": (timeutil.parse_iso(f["created_at"]).astimezone(timeutil.SHANGHAI).date().isoformat() if timeutil.parse_iso(f["created_at"]) else period_end.isoformat()), "text": f"规则跟进 {f['trigger_code']}「{f['title']}」，状态：{FOLLOWUP_STATUS.get(f['status'], f['status'])}；原因：{f['reason']}；自动调整提醒 {f['adjust_count']} 次。"})
    adjustments = conn.execute("SELECT COUNT(*) AS n FROM reminder_adjustments WHERE patient_id = ? AND created_at >= ? AND created_at < ?", (int(patient["id"]), start_iso, end_iso)).fetchone()["n"]
    aggregate = {
        "plan_version_id": int(plan["id"]), "plan_version_no": int(plan["version_no"]),
        "period_start": period_start.isoformat(), "period_end": period_end.isoformat(),
        "expected_occurrences": expected, "feedback_count": feedback_count, "completed": completed, "partial": partial,
        "not_completed": not_completed, "no_feedback_count": no_feedback,
        "completion_rate": round(completed / feedback_count, 4) if feedback_count else 0.0,
        "feedback_coverage": round(feedback_count / expected, 4) if expected else 0.0,
        "barrier_distribution": barrier,
        "followup_count": len(followups), "followup_open": followup_open, "followup_resolved": followup_resolved,
        "auto_adjust_count": int(adjustments),
        "reconciliation": {"expected_equals_reported_plus_no_feedback": expected == feedback_count + no_feedback, "expected": expected, "reported": feedback_count, "no_feedback": no_feedback},
    }
    info = patient_public(patient)
    return {
        "patient_id": int(patient["id"]), "patient_name": info["name"], "patient_code": info["patient_code"],
        "plan_version_id": int(plan["id"]), "plan_version_no": int(plan["version_no"]), "plan_overall_goal": plan["overall_goal"],
        "period_start": period_start.isoformat(), "period_end": period_end.isoformat(),
        "aggregate": aggregate, "facts": facts,
        "evidence_index": {"feedback": feedback_ids, "occurrence": occurrence_ids, "followup": followup_ids},
        "sufficiency": {"min_feedback": min_feedback, "feedback_count": feedback_count, "sufficient": feedback_count >= min_feedback},
    }


def _snapshot_detail(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    data = json.loads(row["data_json"])
    detail = _snapshot_public(row, data)
    analyses = conn.execute("SELECT * FROM stage_analyses WHERE snapshot_id = ? ORDER BY created_at DESC, id DESC", (int(row["id"]),)).fetchall()
    detail["analyses"] = [_analysis_public(a) for a in analyses]
    ids = [int(a["id"]) for a in analyses]
    plans = []
    if ids:
        marks = ",".join("?" for _ in ids)
        plans = [dict(r) for r in conn.execute(f"SELECT id, version_no, status, change_type, source_analysis_id, overall_goal, created_at FROM plan_versions WHERE source_analysis_id IN ({marks}) ORDER BY id DESC", tuple(ids)).fetchall()]
    detail["adjustment_plans"] = plans
    return detail


def list_snapshots(conn: sqlite3.Connection, patient_id: int) -> dict:
    patient = get_visible_patient(conn, patient_id)
    cfg = config_svc.get_current_config(conn)
    active = conn.execute("SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'active' ORDER BY version_no DESC LIMIT 1", (patient_id,)).fetchone()
    rows = conn.execute("SELECT * FROM stage_snapshots WHERE patient_id = ? ORDER BY id DESC", (patient_id,)).fetchall()
    summaries = []
    for r in rows:
        d = json.loads(r["data_json"])
        s = _snapshot_public(r, d)
        summaries.append({k: s[k] for k in ("id", "plan_version_id", "plan_version_no", "version_no", "period_start", "period_end", "supersedes_id", "correction_reason", "content_hash", "aggregate", "sufficiency", "created_at")})
    return {
        "patient": patient_public(patient), "active_plan_id": int(active["id"]) if active is not None else None,
        "active_plan_version_no": int(active["version_no"]) if active is not None else None,
        "period_days": int(cfg["config"].get("stage", {}).get("period_days", 14)),
        "min_feedback": int(cfg["config"].get("stage", {}).get("min_feedback", 3)),
        "snapshots": summaries,
    }


def create_snapshot(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row, payload, request=None) -> dict:
    cfg = config_svc.get_current_config(conn)
    patient_id = int(patient["id"])
    days = int(cfg["config"].get("stage", {}).get("period_days", 14))
    today = _today()
    ps_raw = getattr(payload, "period_start", None)
    pe_raw = getattr(payload, "period_end", None)
    try:
        period_end = date.fromisoformat(pe_raw) if pe_raw else today
        period_start = date.fromisoformat(ps_raw) if ps_raw else period_end - timedelta(days=days - 1)
    except ValueError:
        raise ApiError(422, "INVALID_SNAPSHOT_PERIOD", "观察窗日期格式不合法，请使用 YYYY-MM-DD")
    if period_start > period_end:
        raise ApiError(422, "INVALID_SNAPSHOT_PERIOD", "观察窗开始日期不能晚于结束日期")
    if period_end > today:
        raise ApiError(422, "INVALID_SNAPSHOT_PERIOD", "观察窗结束日期不能晚于今天")
    if (period_end - period_start).days + 1 > 90:
        raise ApiError(422, "INVALID_SNAPSHOT_PERIOD", "观察窗最长 90 天")
    active = conn.execute("SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'active' ORDER BY version_no DESC LIMIT 1", (patient_id,)).fetchone()
    if active is None:
        raise ApiError(422, "NO_ACTIVE_PLAN", "患者当前没有生效计划，不能生成阶段快照")
    data = _aggregate_snapshot_data(conn, patient, active, period_start, period_end)
    if data["aggregate"]["feedback_count"] == 0:
        raise ApiError(422, "NO_FEEDBACK_DATA", "观察窗内没有任何有效反馈，暂不能生成阶段快照；请先积累反馈")
    data["sufficiency"] = {"min_feedback": data["sufficiency"]["min_feedback"], "feedback_count": data["aggregate"]["feedback_count"], "sufficient": data["aggregate"]["feedback_count"] >= data["sufficiency"]["min_feedback"]}
    content_hash = _hash({"plan_version_id": int(active["id"]), "period_start": period_start.isoformat(), "period_end": period_end.isoformat(), "aggregate": data["aggregate"], "facts": data["facts"]})
    data["content_hash"] = content_hash
    refresh = bool(getattr(payload, "refresh", False))
    correction_reason = (getattr(payload, "correction_reason", None) or "").strip()
    existing = conn.execute(
        "SELECT * FROM stage_snapshots WHERE patient_id = ? AND plan_version_id = ? AND period_start = ? AND period_end = ? ORDER BY version_no DESC LIMIT 1",
        (patient_id, int(active["id"]), period_start.isoformat(), period_end.isoformat()),
    ).fetchone()
    if existing is not None and (not refresh or existing["content_hash"] == content_hash):
        detail = _snapshot_detail(conn, existing)
        detail["idempotent_replay"] = True
        detail["message"] = "同一观察窗与计划版本的快照已存在；本次幂等返回既有快照（内容未变化不新增版本）。"
        return detail
    if refresh and existing is not None and not correction_reason:
        raise ApiError(422, "CORRECTION_REASON_REQUIRED", "刷新生成新快照必须填写更正/刷新原因")
    if refresh and existing is None and not correction_reason:
        correction_reason = "首次生成后刷新"
    max_no = conn.execute("SELECT COALESCE(MAX(version_no), 0) AS n FROM stage_snapshots WHERE patient_id = ?", (patient_id,)).fetchone()["n"]
    version_no = int(max_no) + 1
    supersedes = int(existing["id"]) if (existing is not None and refresh) else None
    with transaction(conn, immediate=True):
        cur = conn.execute(
            "INSERT INTO stage_snapshots(patient_id, plan_version_id, version_no, period_start, period_end, supersedes_id, correction_reason, data_json, content_hash, created_by_account_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (patient_id, int(active["id"]), version_no, period_start.isoformat(), period_end.isoformat(), supersedes, correction_reason or None, json.dumps(data, ensure_ascii=False), content_hash, int(account["id"]), timeutil.now_iso()),
        )
        sid = int(cur.lastrowid)
        log_audit(
            conn, actor_account_id=int(account["id"]), actor_role="medical", action="stage.snapshot_created", entity_type="stage_snapshot", entity_id=sid, patient_id=patient_id,
            after={"version_no": version_no, "plan_version_id": int(active["id"]), "period_start": period_start.isoformat(), "period_end": period_end.isoformat(), "supersedes_id": supersedes, "content_hash": content_hash, "aggregate": data["aggregate"]},
            reason=correction_reason or "医护发起阶段快照（确定性聚合，不依赖模型）", request=request,
        )
    row = _load_snapshot_row(conn, sid)
    detail = _snapshot_detail(conn, row)
    detail["message"] = "阶段快照已生成并固定（不可修改）；可继续发起阶段分析。"
    return detail


def _get_analysis(conn: sqlite3.Connection, analysis_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM stage_analyses WHERE id = ?", (analysis_id,)).fetchone()
    if row is None:
        raise ApiError(404, "ANALYSIS_NOT_FOUND", "阶段分析不存在")
    return row


def _store_analysis(conn: sqlite3.Connection, *, snapshot_id: int, patient_id: int, account_id: int, source: str, conclusion: str, summary: str, reasons: list, next_review_date: str, missing_info: list, model: str | None, prompt_version: str | None, degraded: bool, llm_invocation_id: int | None, audit_action: str, reason: str, request=None) -> dict:
    with transaction(conn, immediate=True):
        cur = conn.execute(
            """
            INSERT INTO stage_analyses(snapshot_id, patient_id, source, conclusion, summary, reasons_json, next_review_date, missing_info_json, model, prompt_version, degraded, llm_invocation_id, created_by_account_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (snapshot_id, patient_id, source, conclusion, summary[:2000], json.dumps(reasons, ensure_ascii=False), next_review_date, json.dumps(missing_info, ensure_ascii=False), model, prompt_version, 1 if degraded else 0, llm_invocation_id, account_id, timeutil.now_iso()),
        )
        aid = int(cur.lastrowid)
        log_audit(
            conn, actor_account_id=account_id, actor_role="medical", action=audit_action, entity_type="stage_analysis", entity_id=aid,
            patient_id=patient_id,
            after={"snapshot_id": snapshot_id, "source": source, "conclusion": conclusion, "next_review_date": next_review_date, "degraded": degraded, "model": model, "prompt_version": prompt_version, "llm_invocation_id": llm_invocation_id},
            reason=reason, request=request,
        )
    return _analysis_public(_get_analysis(conn, aid))


def analyze_snapshot(conn: sqlite3.Connection, account: sqlite3.Row, snapshot_id: int, request=None) -> dict:
    snap = _load_snapshot_row(conn, snapshot_id)
    patient = get_visible_patient(conn, int(snap["patient_id"]))
    data = json.loads(snap["data_json"])
    cfg = config_svc.get_current_config(conn)
    min_feedback = int(cfg["config"].get("stage", {}).get("min_feedback", 3))
    aggregate = data["aggregate"]
    facts = data.get("facts", [])
    allowed = {str(f["id"]) for f in facts if f.get("id")}
    plan = conn.execute("SELECT * FROM plan_versions WHERE id = ?", (int(snap["plan_version_id"]),)).fetchone()
    today = _today()
    try:
        base_review = date.fromisoformat(plan["review_date"])
    except Exception:
        base_review = today + timedelta(days=14)
    next_review = max(base_review, today + timedelta(days=7))
    if int(aggregate["feedback_count"]) < min_feedback:
        reasons = []
        if facts:
            reasons.append({"text": f"观察窗内有效反馈 {aggregate['feedback_count']} 条，少于充分性要求 {min_feedback} 条；先补充反馈后再分析。", "evidence_ids": [facts[0]["id"]]})
        analysis = _store_analysis(
            conn, snapshot_id=snapshot_id, patient_id=int(snap["patient_id"]), account_id=int(account["id"]), source="sufficiency_rule",
            conclusion="need_more_info", summary=f"当前观察窗仅有 {aggregate['feedback_count']} 条有效反馈，未达到阶段分析最低要求（{min_feedback} 条），暂不调用模型、不生成调整草案。",
            reasons=reasons, next_review_date=next_review.isoformat(),
            missing_info=[f"继续收集至少 {min_feedback - int(aggregate['feedback_count'])} 条有效任务反馈后再复评"],
            model=None, prompt_version=None, degraded=False, llm_invocation_id=None,
            audit_action="stage.analysis_sufficiency", reason="充分性不足：仅生成 need_more_info，不调用 LLM", request=request,
        )
        return {"message": "有效反馈不足，已生成“需要更多信息”分析（未调用模型、未生成草案）。", "analysis": analysis}
    tasks = plans_svc._load_tasks(conn, int(plan["id"]))
    current_plan = {
        "version_id": int(plan["id"]), "version_no": int(plan["version_no"]), "overall_goal": plan["overall_goal"],
        "start_date": plan["start_date"], "end_date": plan["end_date"], "review_date": plan["review_date"], "precautions": plan["precautions"],
        "tasks": [{"task_code": t["task_code"], "name": t["name"], "instructions": t["instructions"], "frequency_per_day": t["frequency_per_day"], "schedule_times": t["schedule_times"], "duration_minutes": t["duration_minutes"], "precautions": t["precautions"], "completion_criteria": t["completion_criteria"], "rationale": t["rationale"]} for t in tasks],
    }
    llm_payload = {
        "snapshot": {"id": int(snap["id"]), "period_start": snap["period_start"], "period_end": snap["period_end"], "facts": facts, "summary": aggregate},
        "current_plan": current_plan,
        "patient": {"patient_code": data.get("patient_code"), "age": patient_public(patient)["age"]},
        "constraints": {"next_review_date": next_review.isoformat()},
    }
    invocation_id: int | None = None
    try:
        result = llm_gateway_svc.call_llm(conn, "stage-analysis", llm_payload, patient_id=int(snap["patient_id"]), related_type="stage_snapshot", related_id=snapshot_id, created_by_account_id=int(account["id"]))
        invocation_id = int(result["invocation_id"])
        meta = result.get("meta") or {}
        out = result.get("data")
        # Python 二次校验：结论枚举、shifting 证据归属、日期约束
        if not isinstance(out, dict) or out.get("conclusion") not in ("continue", "need_more_info", "adjust_draft") or out.get("next_review_date") != next_review.isoformat():
            raise ApiError(422, "INVALID_ANALYSIS", "模型输出未通过后端校验")
        reasons_out = out.get("reasons") or []
        if not isinstance(reasons_out, list) or not reasons_out:
            raise ApiError(422, "INVALID_ANALYSIS", "模型分析缺少理由")
        for reason in reasons_out:
            ids = reason.get("evidence_ids") if isinstance(reason, dict) else None
            if not isinstance(ids, list) or not ids or any(str(i) not in allowed for i in ids):
                raise ApiError(422, "INVALID_ANALYSIS_EVIDENCE", "模型分析的证据引用不属于当前快照")
        missing_out = [str(x) for x in (out.get("missing_info") or [])][:5]
        analysis = _store_analysis(
            conn, snapshot_id=snapshot_id, patient_id=int(snap["patient_id"]), account_id=int(account["id"]), source="llm",
            conclusion=out["conclusion"], summary=str(out.get("summary") or ""), reasons=[{"text": str(r.get("text") or ""), "evidence_ids": [str(i) for i in r.get("evidence_ids") or []]} for r in reasons_out],
            next_review_date=next_review.isoformat(), missing_info=missing_out, model=meta.get("model"), prompt_version=meta.get("prompt_version"),
            degraded=False, llm_invocation_id=invocation_id, audit_action="stage.analysis_created",
            reason=f"LLM 阶段分析（prompt {meta.get('prompt_version')}, model {meta.get('model')}, invocation #{invocation_id}）；证据已按快照校验", request=request,
        )
        return {"message": "阶段分析已生成；结论与证据已按当前快照校验。", "analysis": analysis}
    except ApiError as exc:
        if invocation_id is None:
            details = exc.details if isinstance(exc.details, dict) else {}
            invocation_id = details.get("invocation_id") if isinstance(details.get("invocation_id"), int) else None
        if invocation_id is not None and exc.code in ("LLM_INVALID_OUTPUT", "INVALID_ANALYSIS", "INVALID_ANALYSIS_EVIDENCE"):
            llm_gateway_svc.mark_invocation_invalid(conn, invocation_id, f"Python 阶段分析二次校验失败：{exc.message}")
        reasons = []
        if facts:
            reasons.append({"text": f"AI 阶段分析暂不可用（{exc.code}）；系统已降级为人工复核，不生成调整草案。", "evidence_ids": [facts[0]["id"]]})
        analysis = _store_analysis(
            conn, snapshot_id=snapshot_id, patient_id=int(snap["patient_id"]), account_id=int(account["id"]), source="rule_fallback",
            conclusion="need_more_info", summary=f"AI 阶段分析不可用或输出未通过校验（{exc.message}），已按规则降级为人工复核；当前不生成调整草案，原计划保持不变。",
            reasons=reasons, next_review_date=next_review.isoformat(),
            missing_info=["请医护人工阅读快照证据并复核；可在模型/网关恢复后重试，或手工发起计划调整"], model=None, prompt_version=None,
            degraded=True, llm_invocation_id=invocation_id, audit_action="stage.analysis_fallback", reason=f"LLM 失败降级：{exc.code} {exc.message[:200]}", request=request,
        )
        return {"message": "AI 阶段分析失败，已降级为人工复核（未生成调整草案）。", "analysis": analysis}


def generate_adjustment_draft(conn: sqlite3.Connection, account: sqlite3.Row, analysis_id: int, request=None) -> dict:
    analysis_row = _get_analysis(conn, analysis_id)
    snapshot = _load_snapshot_row(conn, int(analysis_row["snapshot_id"]))
    patient = get_visible_patient(conn, int(analysis_row["patient_id"]))
    patient_id = int(patient["id"])
    if analysis_row["conclusion"] != "adjust_draft":
        raise ApiError(422, "ANALYSIS_NOT_ADJUSTABLE", "只有结论为“建议调整计划”的分析才能生成调整草案")
    existing = conn.execute("SELECT * FROM plan_versions WHERE source_analysis_id = ? ORDER BY id DESC LIMIT 1", (analysis_id,)).fetchone()
    if existing is not None:
        detail = plans_svc.get_plan_detail(conn, int(existing["id"]), account)
        detail["idempotent_replay"] = True
        detail["message"] = "该分析已生成过调整草案；已幂等返回既有草案。"
        return detail
    active = conn.execute("SELECT * FROM plan_versions WHERE patient_id = ? AND status = 'active' ORDER BY version_no DESC LIMIT 1", (patient_id,)).fetchone()
    if active is None:
        raise ApiError(422, "NO_ACTIVE_PLAN", "患者当前没有生效计划，无法生成调整草案")
    data = json.loads(snapshot["data_json"])
    facts = data.get("facts", [])
    allowed = {str(f["id"]) for f in facts if f.get("id")}
    base_tasks = plans_svc._load_tasks(conn, int(active["id"]))
    base_task_refs = {t["task_code"]: set(t["evidence_refs"]) for t in base_tasks}
    today = _today()
    base_end = date.fromisoformat(active["end_date"])
    try:
        base_review = date.fromisoformat(analysis_row["next_review_date"])
    except Exception:
        base_review = today + timedelta(days=14)
    start = today
    end = base_end if base_end >= start else start + timedelta(days=27)
    review = base_review if base_review >= start else start + timedelta(days=13)
    if review > end:
        end = review + timedelta(days=13)
    if (end - start).days + 1 > 56:
        end = start + timedelta(days=55)
    if review > end:
        review = end
    constraints = {"start_date": start.isoformat(), "end_date": end.isoformat(), "review_date": review.isoformat()}
    analysis = _analysis_public(analysis_row)
    llm_payload = {
        "snapshot": {"id": int(snapshot["id"]), "period_start": snapshot["period_start"], "period_end": snapshot["period_end"], "facts": facts, "summary": data.get("aggregate")},
        "analysis": {"conclusion": analysis["conclusion"], "summary": analysis["summary"], "reasons": analysis["reasons"], "next_review_date": analysis["next_review_date"]},
        "base_plan": {"version_id": int(active["id"]), "version_no": int(active["version_no"]), "overall_goal": active["overall_goal"], "start_date": active["start_date"], "end_date": active["end_date"], "review_date": active["review_date"], "precautions": active["precautions"], "tasks": base_tasks},
        "constraints": constraints,
        "patient": {"patient_code": patient["patient_code"], "age": patient_public(patient)["age"]},
    }
    result = llm_gateway_svc.call_llm(conn, "adjustment-draft", llm_payload, patient_id=patient_id, related_type="stage_analysis", related_id=analysis_id, created_by_account_id=int(account["id"]))
    invocation_id = int(result["invocation_id"])
    meta = result.get("meta") or {}
    out = result.get("data")
    try:
        if not isinstance(out, dict):
            raise ApiError(422, "INVALID_ADJUSTMENT", "模型输出不是对象")
        if (out.get("start_date"), out.get("end_date"), out.get("review_date")) != (constraints["start_date"], constraints["end_date"], constraints["review_date"]):
            raise ApiError(422, "INVALID_ADJUSTMENT", "调整草案日期与约束不一致")
        changes = out.get("changes") or []
        if not isinstance(changes, list) or not changes:
            raise ApiError(422, "INVALID_ADJUSTMENT", "调整草案缺少变更清单")
        for ch in changes:
            ids = ch.get("evidence_ids") if isinstance(ch, dict) else None
            if not isinstance(ids, list) or not ids or any(str(i) not in allowed for i in ids):
                raise ApiError(422, "INVALID_ADJUSTMENT_EVIDENCE", "调整项证据引用不属于当前快照")
        # 任务证据：基础任务可沿用旧证据；被改/新增任务只能引用快照证据（Node 已校验，此处再次校验）
        changed_codes = {str(ch.get("task_code")) for ch in changes if isinstance(ch, dict) and ch.get("action") in ("added", "changed")}
        for t in out.get("tasks") or []:
            refs = t.get("evidence_refs") or []
            code = str(t.get("task_code") or "")
            allowed_task_refs = allowed | (base_task_refs.get(code, set()) if code not in changed_codes else set())
            if any(str(r) not in allowed_task_refs for r in refs):
                raise ApiError(422, "INVALID_ADJUSTMENT_EVIDENCE", f"任务 {code} 引用了不在允许范围的证据")
        # 调整草案：changed/added 任务证据已在上面与 Node 双校验；未修改的保留任务可沿用旧证据或为空，故按通用结构校验
        content = plans_svc._normalize_content(conn, patient_id, out, source="manual", extra_allowed_refs=allowed)
        if (content["start_date"], content["end_date"], content["review_date"]) != (constraints["start_date"], constraints["end_date"], constraints["review_date"]):
            raise ApiError(422, "INVALID_ADJUSTMENT", "调整草案日期与约束不一致")
    except ApiError as exc:
        llm_gateway_svc.mark_invocation_invalid(conn, invocation_id, f"Python 调整草案二次校验失败：{exc.message}")
        raise ApiError(422, "LLM_INVALID_OUTPUT", "调整草案未通过后端证据/结构校验；未生成任何计划，请稍后重试或人工调整。", {"invocation_id": invocation_id, "reason": exc.message})
    detail = plans_svc._create_draft(
        conn, account, patient, content, source="ai", audit_action="plan.adjustment_draft_generated",
        reason=f"AI 调整草案（analysis #{analysis_id}, snapshot #{snapshot['id']}, invocation #{invocation_id}, prompt {meta.get('prompt_version')}, model {meta.get('model')}）",
        ai_invocation_id=invocation_id, based_on_version_id=int(active["id"]), change_type="adjustment",
        source_snapshot_id=int(snapshot["id"]), source_analysis_id=analysis_id, request=request,
    )
    llm_gateway_svc.link_invocation_related(conn, invocation_id, "plan_version", detail["id"])
    detail["message"] = "调整草案已生成并保存为草稿；须医护核对、编辑、提交并审核，未审核不生效、不生成任务。"
    return detail
