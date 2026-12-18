# -*- coding: utf-8 -*-
"""规则驱动跟进（T-02～T-06）、去重/冷却、提醒调整、不适跟进状态机、巡检与时间线（P0 切片 6）。"""
from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError
from . import messages as messages_svc
from . import rules_config as config_svc
from .patients import get_visible_patient

ACTIVE_STATES = ("open", "in_progress", "pending_confirmation")
STATUS_LABELS = {
    "open": "待处理",
    "in_progress": "跟进中",
    "pending_confirmation": "待人工确认",
    "resolved": "已解决",
    "cancelled": "已取消",
}


def _now() -> datetime:
    return timeutil.utcnow()


def _today() -> date:
    return _now().astimezone(timeutil.SHANGHAI).date()


def _parse_dt(value: str) -> datetime:
    return timeutil.parse_iso(value)


def _current_pref(conn: sqlite3.Connection, patient_id: int) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM patient_preference_versions WHERE patient_id = ? ORDER BY version DESC LIMIT 1", (patient_id,)).fetchone()


def _in_window(t: dtime, start: dtime, end: dtime) -> bool:
    if start <= end:
        return start <= t <= end
    return t >= start or t <= end


def _parse_time(value: str) -> dtime:
    hh, mm = value.split(":")
    return dtime(int(hh), int(mm))


def _add_event(conn: sqlite3.Connection, followup_id: int, event_type: str, summary: str, *, actor_account_id: int | None = None, actor_role: str | None = "system", from_status: str | None = None, to_status: str | None = None, detail: Any = None) -> None:
    conn.execute(
        "INSERT INTO followup_events(followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, json.dumps(detail or {}, ensure_ascii=False, default=str), timeutil.now_iso()),
    )


def _log_trigger(conn: sqlite3.Connection, patient_id: int, rule_code: str, problem_key: str | None, outcome: str, followup_id: int | None, config_version: int, detail: dict | None = None) -> None:
    conn.execute(
        "INSERT INTO trigger_logs(patient_id, rule_code, problem_key, outcome, followup_id, config_version, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (patient_id, rule_code, problem_key, outcome, followup_id, config_version, json.dumps(detail or {}, ensure_ascii=False, default=str), timeutil.now_iso()),
    )


def _get_followup(conn: sqlite3.Connection, followup_id: int) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT f.*, p.name AS patient_name, p.patient_code AS patient_code, p.account_id AS patient_account_id
        FROM followups f JOIN patients p ON p.id = f.patient_id WHERE f.id = ?
        """,
        (followup_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "FOLLOWUP_NOT_FOUND", "跟进记录不存在")
    return row


def followup_public(row: sqlite3.Row) -> dict:
    evidence = {}
    try:
        evidence = json.loads(row["evidence_json"] or "{}")
    except ValueError:
        evidence = {}
    keys = row.keys()
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "patient_name": row["patient_name"] if "patient_name" in keys else None,
        "patient_code": row["patient_code"] if "patient_code" in keys else None,
        "plan_version_id": row["plan_version_id"],
        "task_instance_id": row["task_instance_id"],
        "feedback_id": row["feedback_id"],
        "trigger_code": row["trigger_code"],
        "problem_key": row["problem_key"],
        "priority": row["priority"],
        "title": row["title"],
        "reason": row["reason"],
        "evidence": evidence,
        "status": row["status"],
        "status_label": STATUS_LABELS.get(row["status"], row["status"]),
        "resolution_note": row["resolution_note"],
        "resolved_by_account_id": row["resolved_by_account_id"],
        "resolved_at": row["resolved_at"],
        "dedupe_key": row["dedupe_key"],
        "config_version": row["config_version"],
        "handled_by_account_id": row["handled_by_account_id"] if "handled_by_account_id" in keys else None,
        "reopens_followup_id": row["reopens_followup_id"] if "reopens_followup_id" in keys else None,
        "adjust_count": row["adjust_count"],
        "last_adjusted_at": row["last_adjusted_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _event_public(row: sqlite3.Row) -> dict:
    try:
        detail = json.loads(row["detail_json"] or "{}")
    except ValueError:
        detail = {}
    return {
        "id": row["id"], "followup_id": row["followup_id"], "event_type": row["event_type"],
        "actor_account_id": row["actor_account_id"], "actor_role": row["actor_role"],
        "from_status": row["from_status"], "to_status": row["to_status"], "summary": row["summary"],
        "detail": detail, "created_at": row["created_at"],
    }


def get_followup_detail(conn: sqlite3.Connection, followup_id: int) -> dict:
    row = _get_followup(conn, followup_id)
    get_visible_patient(conn, int(row["patient_id"]))
    events = conn.execute("SELECT * FROM followup_events WHERE followup_id = ? ORDER BY created_at, id", (followup_id,)).fetchall()
    adjustments = conn.execute("SELECT * FROM reminder_adjustments WHERE followup_id = ? ORDER BY id", (followup_id,)).fetchall()
    messages = conn.execute("SELECT * FROM messages WHERE related_type = 'followup' AND related_id = ? ORDER BY id", (str(followup_id),)).fetchall()
    data = followup_public(row)
    data["events"] = [_event_public(e) for e in events]
    data["reminder_adjustments"] = [dict(a) for a in adjustments]
    data["messages"] = [
        {"id": m["id"], "recipient_role": m["recipient_role"], "template": m["template"], "title": m["title"], "body": m["body"], "is_read": bool(m["is_read"]), "created_at": m["created_at"]}
        for m in messages
    ]
    status = row["status"]
    data["allowed_actions"] = {
        "start": status in ("open", "pending_confirmation"),
        "pending_confirmation": status in ("open", "in_progress"),
        "resolve": status in ACTIVE_STATES,
        "cancel": status in ACTIVE_STATES,
        "reopen": status == "resolved",
    }
    return data


# ============================================================
# 规则评估（反馈提交/更正后）
# ============================================================


def _window_feedback(conn: sqlite3.Connection, patient_id: int, window_days: int) -> list[sqlite3.Row]:
    since = (timeutil.utcnow() - timedelta(days=window_days)).isoformat()
    return conn.execute(
        """
        SELECT f.*, i.plan_task_id, i.task_code, i.task_name, i.scheduled_date, i.scheduled_time,
               i.scheduled_at, i.plan_version_id AS inst_plan_version_id
        FROM task_feedback f JOIN task_instances i ON i.id = f.task_instance_id
        WHERE f.patient_id = ? AND f.created_at >= ?
        ORDER BY f.created_at DESC, f.id DESC
        """,
        (patient_id, since),
    ).fetchall()


def _append_existing(conn: sqlite3.Connection, row: sqlite3.Row, latest: sqlite3.Row, evidence: dict, trigger_code: str) -> None:
    old_ev = {}
    try:
        old_ev = json.loads(row["evidence_json"] or "{}")
    except ValueError:
        old_ev = {}
    old_ev["latest_evidence"] = evidence
    conn.execute("UPDATE followups SET evidence_json = ?, updated_at = ? WHERE id = ?", (json.dumps(old_ev, ensure_ascii=False), timeutil.now_iso(), int(row["id"])))
    _add_event(conn, int(row["id"]), "evidence_appended", f"追加证据：反馈 #{latest['id']}（{trigger_code}）", actor_role="system", from_status=row["status"], to_status=row["status"], detail={"feedback_id": latest["id"], "trigger_code": trigger_code})


def _create_or_reuse(
    conn: sqlite3.Connection,
    *,
    patient_id: int,
    latest: sqlite3.Row,
    rule_code: str,
    problem_key: str,
    title: str,
    reason: str,
    evidence: dict,
    config_version: int,
    cooldown_hours: int,
    dedupe_key: str | None = None,
    notify_medical: bool = True,
    request=None,
) -> tuple[int, str]:
    """必须在 BEGIN IMMEDIATE 事务内调用；返回 (followup_id, outcome)。"""
    now = _now()
    if dedupe_key:
        existing_dedupe = conn.execute("SELECT * FROM followups WHERE dedupe_key = ?", (dedupe_key,)).fetchone()
        if existing_dedupe is not None:
            _append_existing(conn, existing_dedupe, latest, evidence, rule_code)
            _log_trigger(conn, patient_id, rule_code, problem_key, "reused", int(existing_dedupe["id"]), config_version, {"dedupe_key": dedupe_key})
            return int(existing_dedupe["id"]), "reused"
    active = conn.execute("SELECT * FROM followups WHERE problem_key = ? AND status IN ('open', 'in_progress', 'pending_confirmation')", (problem_key,)).fetchone()
    if active is not None:
        _append_existing(conn, active, latest, evidence, rule_code)
        _log_trigger(conn, patient_id, rule_code, problem_key, "reused", int(active["id"]), config_version, {"reason": "active_exists"})
        return int(active["id"]), "reused"
    previous = conn.execute("SELECT * FROM followups WHERE problem_key = ? AND status IN ('resolved', 'cancelled') ORDER BY id DESC LIMIT 1", (problem_key,)).fetchone()
    reopen_id = None
    if previous is not None and rule_code != "T-01":
        closed_at = previous["resolved_at"] or previous["updated_at"]
        try:
            closed_dt = _parse_dt(closed_at)
        except Exception:
            closed_dt = now
        if now < closed_dt + timedelta(hours=max(0, cooldown_hours)):
            _log_trigger(conn, patient_id, rule_code, problem_key, "suppressed_cooldown", int(previous["id"]), config_version, {"closed_at": closed_at, "cooldown_hours": cooldown_hours})
            return int(previous["id"]), "suppressed_cooldown"
        if previous["status"] == "resolved":
            reopen_id = int(previous["id"])
    now_iso = timeutil.now_iso()
    try:
        cur = conn.execute(
            """
            INSERT INTO followups(patient_id, plan_version_id, task_instance_id, feedback_id, trigger_code, problem_key, priority,
                                  title, reason, evidence_json, status, dedupe_key, config_version, reopens_followup_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'normal', ?, ?, ?, 'open', ?, ?, ?, ?, ?)
            """,
            (patient_id, int(latest["plan_version_id"]), int(latest["task_instance_id"]), int(latest["id"]) if latest["id"] is not None else None, rule_code, problem_key, title, reason[:500], json.dumps(evidence, ensure_ascii=False), dedupe_key, config_version, reopen_id, now_iso, now_iso),
        )
    except sqlite3.IntegrityError:
        # 并发兜底：其他事务已创建 active 或 dedupe 记录
        existing = conn.execute("SELECT * FROM followups WHERE (problem_key = ? AND status IN ('open', 'in_progress', 'pending_confirmation')) OR (dedupe_key IS NOT NULL AND dedupe_key = ?) ORDER BY id DESC LIMIT 1", (problem_key, dedupe_key)).fetchone()
        if existing is None:
            raise
        _append_existing(conn, existing, latest, evidence, rule_code)
        _log_trigger(conn, patient_id, rule_code, problem_key, "reused", int(existing["id"]), config_version, {"reason": "integrity_conflict"})
        return int(existing["id"]), "reused"
    fid = int(cur.lastrowid)
    _log_trigger(conn, patient_id, rule_code, problem_key, "created", fid, config_version, {"reopens_followup_id": reopen_id})
    _add_event(
        conn, fid, "created", f"规则 {rule_code} 触发：{title}", actor_role="system", from_status=None, to_status="open",
        detail={"trigger_code": rule_code, "config_version": config_version, "problem_key": problem_key, "reopens_followup_id": reopen_id, "evidence": evidence},
    )
    log_audit(
        conn, actor_account_id=None, actor_role="system", action="followup.created", entity_type="followup", entity_id=fid,
        patient_id=patient_id,
        after={"trigger_code": rule_code, "priority": "normal", "status": "open", "problem_key": problem_key, "title": title, "reason": reason[:300], "reopens_followup_id": reopen_id, "config_version": config_version},
        reason=f"规则 {rule_code} 自动触发（配置 v{config_version}）", request=request,
    )
    if notify_medical:
        sent = messages_svc.notify_medical(
            conn, template="followup_assigned", title=title, body=reason[:500], link=f"/workbench/followups/{fid}",
            related_type="followup", related_id=fid, dedupe_prefix=f"followup:{fid}:assigned",
        )
        _add_event(conn, fid, "message_sent", "已向所有正常医护账号发送跟进提醒", detail={"medical_notified": sent, "transactional": True})
    return fid, "created"


def _try_adjust_reminder_in_tx(conn: sqlite3.Connection, followup_id: int, rule_code: str, cfg: dict, request=None) -> tuple[bool, str, str | None]:
    """同意范围内自动调整提醒：只移动 reminder_at，不改变任务执行时间、不加频；同一跟进最多 1 次。"""
    rules = cfg["config"]["rules"]
    f = conn.execute("SELECT * FROM followups WHERE id = ?", (followup_id,)).fetchone()
    if f is None:
        return False, "FOLLOWUP_NOT_FOUND", None
    if int(f["adjust_count"]) >= 1:
        return False, "ALREADY_ADJUSTED", None
    if not bool(rules.get("auto_adjust", True)):
        return False, "AUTO_ADJUST_DISABLED", None
    pref = _current_pref(conn, int(f["patient_id"]))
    if pref is None or not bool(pref["allow_reminders"]):
        return False, "REMINDER_DISABLED", None
    inst = conn.execute("SELECT * FROM task_instances WHERE id = ?", (f["task_instance_id"],)).fetchone()
    if inst is None:
        return False, "NO_FUTURE_REMINDER", None
    now = _now()
    next_inst = conn.execute(
        "SELECT * FROM task_instances WHERE plan_task_id = ? AND status = 'pending' AND scheduled_at > ? ORDER BY scheduled_at, id LIMIT 1",
        (int(inst["plan_task_id"]), now.isoformat()),
    ).fetchone()
    if next_inst is None:
        return False, "NO_FUTURE_REMINDER", None
    old_at_s = next_inst["reminder_at"] or next_inst["scheduled_at"]
    old_dt = _parse_dt(old_at_s)
    shift = int(rules.get("reminder_shift_minutes", 30))
    candidate = old_dt - timedelta(minutes=shift)
    if candidate <= now + timedelta(minutes=5):
        return False, "NO_FEASIBLE_TIME", None
    local_candidate = candidate.astimezone(timeutil.SHANGHAI)
    t = local_candidate.timetz().replace(tzinfo=None)
    if not _in_window(t, _parse_time(pref["allowed_start"]), _parse_time(pref["allowed_end"])):
        return False, "OUTSIDE_ALLOWED_WINDOW", None
    if _in_window(t, _parse_time(pref["quiet_start"]), _parse_time(pref["quiet_end"])):
        return False, "QUIET_HOURS", None
    # 每日自动提醒上限：候选日已发送自动消息 + 该候选提醒本身 ≤ 上限
    day_start = datetime.combine(local_candidate.date(), dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    day_end = datetime.combine(local_candidate.date() + timedelta(days=1), dtime(0, 0), tzinfo=timeutil.SHANGHAI).astimezone(timezone.utc).isoformat()
    daily_used = conn.execute(
        "SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = ? AND auto_reminder = 1 AND created_at >= ? AND created_at < ?",
        (int(f["patient_account_id"]) if "patient_account_id" in f.keys() else int(conn.execute("SELECT account_id FROM patients WHERE id = ?", (int(f["patient_id"]),)).fetchone()["account_id"]), day_start, day_end),
    ).fetchone()["n"]
    if int(daily_used) + 1 > int(pref["daily_limit"]):
        return False, "DAILY_LIMIT_REACHED", None
    # 与其他待执行提醒保持最小间隔
    others = conn.execute(
        "SELECT reminder_at FROM task_instances WHERE patient_id = ? AND id != ? AND status = 'pending' AND scheduled_at > ? AND reminder_at IS NOT NULL",
        (int(f["patient_id"]), int(next_inst["id"]), now.isoformat()),
    ).fetchall()
    min_gap = timedelta(minutes=int(pref["min_interval_minutes"]))
    for other in others:
        try:
            if abs(_parse_dt(other["reminder_at"]) - candidate) < min_gap:
                return False, "MIN_INTERVAL_NOT_MET", None
        except Exception:
            continue
    before_time = old_dt.astimezone(timeutil.SHANGHAI).strftime("%H:%M")
    after_time = local_candidate.strftime("%H:%M")
    try:
        conn.execute(
            "INSERT INTO reminder_adjustments(followup_id, patient_id, task_instance_id, plan_task_id, rule_code, before_reminder_at, after_reminder_at, before_time, after_time, consent_version, config_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (followup_id, int(f["patient_id"]), int(next_inst["id"]), int(next_inst["plan_task_id"]), rule_code, old_dt.astimezone(timezone.utc).isoformat(), candidate.astimezone(timezone.utc).isoformat(), before_time, after_time, int(pref["version"]), int(cfg["version_no"]), timeutil.now_iso()),
        )
    except sqlite3.IntegrityError:
        return False, "ALREADY_ADJUSTED", None
    conn.execute("UPDATE task_instances SET reminder_at = ? WHERE id = ?", (candidate.astimezone(timezone.utc).isoformat(), int(next_inst["id"])))
    conn.execute("UPDATE followups SET adjust_count = adjust_count + 1, last_adjusted_at = ?, status = 'in_progress', updated_at = ? WHERE id = ?", (timeutil.now_iso(), timeutil.now_iso(), followup_id))
    _add_event(
        conn, followup_id, "reminder_adjusted", f"自动调整提醒时间：{before_time} → {after_time}（仅移动提醒，不改任务执行时间、不加频）",
        actor_role="system", from_status=f["status"], to_status="in_progress",
        detail={"rule_code": rule_code, "task_instance_id": next_inst["id"], "before_reminder_at": old_dt.astimezone(timezone.utc).isoformat(), "after_reminder_at": candidate.astimezone(timezone.utc).isoformat(), "before_time": before_time, "after_time": after_time, "consent_version": int(pref["version"]), "config_version": int(cfg["version_no"])},
    )
    log_audit(
        conn, actor_account_id=None, actor_role="system", action="followup.reminder_adjusted", entity_type="followup", entity_id=followup_id,
        patient_id=int(f["patient_id"]),
        before={"reminder_at": old_dt.astimezone(timezone.utc).isoformat(), "reminder_time": before_time, "adjust_count": int(f["adjust_count"])},
        after={"reminder_at": candidate.astimezone(timezone.utc).isoformat(), "reminder_time": after_time, "adjust_count": int(f["adjust_count"]) + 1, "consent_version": int(pref["version"]), "config_version": int(cfg["version_no"]), "rule_code": rule_code},
        reason=f"规则 {rule_code} 同意范围内自动调整（仅移动提醒时间、不自动加频；同一跟进最多 1 次）", request=request,
    )
    templates = cfg["config"].get("message_templates", {})
    tpl = templates.get("reminder_adjusted", {"title": "提醒时间已调整", "body": "根据你近期的反馈，已把「{task_name}」的下一次提醒时间调整为 {after_time}（仅移动提醒，不改变任务应执行时间，也不增加频次）。"})
    patient_account = conn.execute("SELECT account_id FROM patients WHERE id = ?", (int(f["patient_id"]),)).fetchone()
    if patient_account is not None:
        sent = messages_svc.send_message(
            conn, recipient_account_id=int(patient_account["account_id"]), recipient_role="patient", template="reminder_adjusted",
            title=tpl["title"], body=tpl["body"].format(task_name=next_inst["task_name"], before_time=before_time, after_time=after_time),
            link="/app/messages", related_type="followup", related_id=followup_id, dedupe_key=f"followup:{followup_id}:adjust-notice",
            auto_reminder=False,
        )
        _add_event(conn, followup_id, "message_sent", "已向患者发送提醒调整通知（交易性）", detail={"sent": sent.get("sent"), "template": "reminder_adjusted"})
    return True, "ADJUSTED", after_time


def evaluate_feedback_rules(conn: sqlite3.Connection, patient_id: int, latest_feedback_id: int | None = None, request=None) -> list[dict]:
    """反馈提交/更正/医护补录后评估 T-02/T-03/T-04/T-06；T-01 已在反馈服务内即时处理。"""
    cfg = config_svc.get_current_config(conn)
    rules = cfg["config"]["rules"]
    results: list[dict] = []
    max_window = max(int(rules[c]["window_days"]) for c in ("T-02", "T-03", "T-04", "T-06"))
    rows = _window_feedback(conn, patient_id, max_window)
    by_window: dict[int, list[sqlite3.Row]] = {}
    for c in ("T-02", "T-03", "T-04", "T-06"):
        w = int(rules[c]["window_days"])
        by_window[c] = [r for r in rows if _parse_dt(r["created_at"]) >= _now() - timedelta(days=w)]
    cooldown = int(rules.get("cooldown_hours", 24))

    def tags_of(row: sqlite3.Row) -> list[str]:
        try:
            return json.loads(row["tags_json"] or "[]")
        except ValueError:
            return []

    def latest_with(tag: str, subset: list[sqlite3.Row]):
        for r in subset:
            if tag in tags_of(r):
                return r
        return None

    forgotten = [r for r in by_window["T-02"] if "forgot" in tags_of(r)]
    unclear = [r for r in by_window["T-03"] if "unclear" in tags_of(r)]
    time_bad = [r for r in by_window["T-04"] if "time_unsuitable" in tags_of(r)]
    ambiguous = [r for r in by_window["T-06"] if r["feedback_state"] in ("partial", "not_completed") and not [t for t in tags_of(r) if t != "other"]]

    with transaction(conn, immediate=True):
        for code, subset, threshold, title, reason_prefix in [
            ("T-02", forgotten, int(rules["T-02"]["threshold"]), "多次忘记：提醒调整 / 人工确认", f"近 {rules['T-02']['window_days']} 天含“忘记了”的反馈 {len(forgotten)} 次，达到阈值 {rules['T-02']['threshold']}"),
            ("T-03", unclear, int(rules["T-03"]["threshold"]), "动作不理解：护理讲解 / 示范确认", f"近 {rules['T-03']['window_days']} 天含“动作不理解”的反馈 {len(unclear)} 次，达到阈值 {rules['T-03']['threshold']}"),
            ("T-04", time_bad, int(rules["T-04"]["threshold"]), "时间不合适：协商安排", f"近 {rules['T-04']['window_days']} 天含“时间不合适”的反馈 {len(time_bad)} 次，达到阈值 {rules['T-04']['threshold']}"),
            ("T-06", ambiguous, int(rules["T-06"]["threshold"]), "原因不明：人工复核", f"近 {rules['T-06']['window_days']} 天“部分完成/未完成且无明确原因”的反馈 {len(ambiguous)} 次，达到阈值 {rules['T-06']['threshold']}"),
        ]:
            if len(subset) < threshold:
                continue
            latest = subset[0]
            problem_key = f"{code}:patient:{patient_id}:task:{int(latest['plan_task_id'])}"
            latest_tags = tags_of(latest)
            evidence = {
                "trigger": code, "feedback_id": int(latest["id"]), "task_instance_id": int(latest["task_instance_id"]),
                "task_code": latest["task_code"], "task_name": latest["task_name"], "scheduled_date": latest["scheduled_date"],
                "scheduled_time": latest["scheduled_time"], "feedback_state": latest["feedback_state"], "tags": latest_tags,
                "count": len(subset), "window_days": int(rules[code]["window_days"]), "threshold": threshold,
                "feedback_ids": [int(r["id"]) for r in subset],
            }
            reason = reason_prefix + (f"；最近一次：{latest['note']}" if latest["note"] else "")
            fid, outcome = _create_or_reuse(
                conn, patient_id=patient_id, latest=latest, rule_code=code, problem_key=problem_key, title=title,
                reason=reason, evidence=evidence, config_version=int(cfg["version_no"]), cooldown_hours=cooldown, request=request,
            )
            result = {"rule": code, "outcome": outcome, "followup_id": fid, "problem_key": problem_key}
            if code in ("T-02", "T-04") and outcome == "created":
                f = conn.execute("SELECT * FROM followups WHERE id = ?", (fid,)).fetchone()
                adjusted, adjust_outcome, after_time = _try_adjust_reminder_in_tx(conn, fid, code, cfg, request=request)
                result["adjust_outcome"] = adjust_outcome
                result["after_time"] = after_time
                if not adjusted:
                    conn.execute("UPDATE followups SET status = 'pending_confirmation', updated_at = ? WHERE id = ? AND status = 'open'", (timeutil.now_iso(), fid))
                    _add_event(conn, fid, "status_changed", f"无法在同意范围内自动调整提醒（{adjust_outcome}），转人工确认", actor_role="system", from_status="open", to_status="pending_confirmation", detail={"adjust_outcome": adjust_outcome, "rule_code": code})
                    if f is not None:
                        conn.execute("UPDATE followups SET status = 'pending_confirmation', updated_at = ? WHERE id = ? AND status = 'open'", (timeutil.now_iso(), fid))
                    _log_trigger(conn, patient_id, code, problem_key, "pending_confirmation", fid, int(cfg["version_no"]), {"adjust_outcome": adjust_outcome})
                else:
                    result["status"] = "in_progress"
            results.append(result)
    return results


# ============================================================
# 巡检：无反馈核实 T-05
# ============================================================


def run_patrol(conn: sqlite3.Connection, request=None) -> dict:
    cfg = config_svc.get_current_config(conn)
    rules = cfg["config"]["rules"]
    grace_hours = int(rules["T-05"]["grace_hours"])
    now = _now()
    cutoff = now - timedelta(hours=grace_hours)
    rows = conn.execute(
        """
        SELECT i.*, v.version_no FROM task_instances i JOIN plan_versions v ON v.id = i.plan_version_id
        WHERE v.status = 'active' AND i.status = 'pending' AND i.scheduled_at <= ?
          AND NOT EXISTS (SELECT 1 FROM task_feedback f WHERE f.task_instance_id = i.id)
        ORDER BY i.scheduled_at, i.id
        """,
        (cutoff.isoformat(),),
    ).fetchall()
    created = 0
    skipped = 0
    results: list[dict] = []
    for inst in rows:
        dedupe_key = f"T-05:occurrence:{int(inst['id'])}"
        problem_key = f"T-05:patient:{int(inst['patient_id'])}:occurrence:{int(inst['id'])}"
        with transaction(conn, immediate=True):
            exists = conn.execute("SELECT * FROM followups WHERE dedupe_key = ?", (dedupe_key,)).fetchone()
            if exists is not None:
                skipped += 1
                _log_trigger(conn, int(inst["patient_id"]), "T-05", problem_key, "skipped_verify_once", int(exists["id"]), int(cfg["version_no"]), {"dedupe_key": dedupe_key})
                results.append({"instance_id": inst["id"], "followup_id": exists["id"], "outcome": "skipped_verify_once"})
                continue
            # 构造一个伪 latest 行给 _create_or_reuse
            pseudo = {
                "id": None, "plan_version_id": inst["plan_version_id"], "task_instance_id": inst["id"], "plan_task_id": inst["plan_task_id"],
                "task_code": inst["task_code"], "task_name": inst["task_name"], "scheduled_date": inst["scheduled_date"],
                "scheduled_time": inst["scheduled_time"], "feedback_state": None, "note": "", "tags_json": "[]",
            }
            evidence = {"trigger": "T-05", "task_instance_id": int(inst["id"]), "task_code": inst["task_code"], "task_name": inst["task_name"], "scheduled_date": inst["scheduled_date"], "scheduled_time": inst["scheduled_time"], "scheduled_at": inst["scheduled_at"], "grace_hours": grace_hours, "feedback": None, "note": "到期超过宽限时间仍无反馈；仅表示尚未记录，不判定未完成"}
            reason = f"任务「{inst['task_name']}」({inst['scheduled_date']} {inst['scheduled_time']}) 到期超过 {grace_hours} 小时仍无反馈；仅表示尚未记录，不判定为未完成，请人工核实并允许补录。"
            # 使用真实行形状的轻量 dict 兼容 _create_or_reuse 的 row[key] 访问
            class _Pseudo(dict):
                def __getitem__(self, key):  # noqa: D105
                    return super().get(key)
                def __contains__(self, key):  # noqa: D105
                    return key in self.keys()
            pseudo_row = _Pseudo(pseudo)
            fid, outcome = _create_or_reuse(
                conn, patient_id=int(inst["patient_id"]), latest=pseudo_row, rule_code="T-05", problem_key=problem_key,
                title="无反馈核实（不判定未完成）", reason=reason, evidence=evidence, config_version=int(cfg["version_no"]),
                cooldown_hours=int(rules.get("cooldown_hours", 24)), dedupe_key=dedupe_key, notify_medical=False, request=request,
            )
            if outcome == "created":
                created += 1
                templates = cfg["config"].get("message_templates", {})
                tpl = templates.get("verification", {"title": "任务反馈核实", "body": "我们注意到你还没有记录「{task_name}」（{scheduled_date} {scheduled_time}）的反馈。方便时请补填或联系医护；没有反馈不会被判定为未完成。"})
                patient_account = conn.execute("SELECT account_id FROM patients WHERE id = ?", (int(inst["patient_id"]),)).fetchone()
                sent = messages_svc.send_message(
                    conn, recipient_account_id=int(patient_account["account_id"]), recipient_role="patient", template="verification",
                    title=tpl["title"], body=tpl["body"].format(task_name=inst["task_name"], scheduled_date=inst["scheduled_date"], scheduled_time=inst["scheduled_time"]),
                    link="/app/history", related_type="followup", related_id=fid, dedupe_key=f"followup:{fid}:verification",
                    auto_reminder=True,
                )
                if sent.get("sent"):
                    _add_event(conn, fid, "message_sent", "已向患者发送一次核实消息（遵守提醒偏好）", detail={"template": "verification", "auto_reminder": True})
                else:
                    _add_event(conn, fid, "message_suppressed", f"核实消息未发送：{sent.get('detail', sent.get('reason'))}", detail={"reason": sent.get("reason"), "detail": sent.get("detail")})
                _add_event(conn, fid, "status_changed", "已生成无反馈核实跟进；任务仍为“未填写反馈”，不写未完成", actor_role="system", from_status="open", to_status="open", detail={"verification_sent": bool(sent.get("sent"))})
            results.append({"instance_id": inst["id"], "followup_id": fid, "outcome": outcome, "verification_sent": True if outcome == "created" else None})
    return {"checked": len(rows), "created": created, "skipped": skipped, "results": results, "config_version": int(cfg["version_no"]), "grace_hours": grace_hours}


# ============================================================
# 跟进状态机
# ============================================================


def _require_reason(reason: str, label: str = "原因") -> str:
    s = str(reason or "").strip()
    if not s:
        raise ApiError(422, "FOLLOWUP_REASON_REQUIRED", f"{label}不能为空")
    if len(s) > 500:
        raise ApiError(422, "FOLLOWUP_REASON_TOO_LONG", f"{label}不能超过 500 个字符")
    return s


def _transition(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, *, targets: tuple[str, ...], new_status: str, event_type: str, summary: str, reason: str, audit_action: str, extra_sets: str = "", extra_params: tuple = (), detail: dict | None = None, request=None) -> dict:
    with transaction(conn, immediate=True):
        row = _get_followup(conn, followup_id)
        get_visible_patient(conn, int(row["patient_id"]))
        if row["status"] not in targets:
            raise ApiError(409, "INVALID_FOLLOWUP_STATUS", f"当前状态“{STATUS_LABELS.get(row['status'], row['status'])}”不允许该操作")
        sets = "status = ?, updated_at = ?"
        params: list[Any] = [new_status, timeutil.now_iso()]
        if extra_sets:
            sets += ", " + extra_sets
            params.extend(extra_params)
        params.append(followup_id)
        try:
            conn.execute(f"UPDATE followups SET {sets} WHERE id = ?", tuple(params))
        except sqlite3.IntegrityError:
            raise ApiError(409, "FOLLOWUP_ACTIVE_CONFLICT", "该患者同一问题已有其他活动跟进，无法重开；请先处理现有跟进")
        _add_event(conn, followup_id, event_type, summary, actor_account_id=int(account["id"]), actor_role="medical", from_status=row["status"], to_status=new_status, detail=detail)
        log_audit(
            conn, actor_account_id=int(account["id"]), actor_role="medical", action=audit_action, entity_type="followup", entity_id=followup_id,
            patient_id=int(row["patient_id"]), before={"status": row["status"]}, after={"status": new_status, "handled_by_account_id": int(account["id"])},
            reason=reason, request=request,
        )
    return get_followup_detail(conn, followup_id)


def start_followup(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, request=None) -> dict:
    return _transition(conn, account, followup_id, targets=("open", "pending_confirmation"), new_status="in_progress", event_type="status_changed", summary="医护开始处理跟进", reason="开始处理", audit_action="followup.started", extra_sets="handled_by_account_id = ?", extra_params=(int(account["id"]),), request=request)


def pending_confirmation_followup(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, payload, request=None) -> dict:
    reason = _require_reason(getattr(payload, "reason", ""), "转人工确认原因")
    return _transition(conn, account, followup_id, targets=("open", "in_progress"), new_status="pending_confirmation", event_type="status_changed", summary=f"转人工确认：{reason}", reason=reason, audit_action="followup.pending_confirmation", extra_sets="handled_by_account_id = ?", extra_params=(int(account["id"]),), detail={"reason": reason}, request=request)


def resolve_followup(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, payload, request=None) -> dict:
    note = _require_reason(getattr(payload, "note", ""), "处理说明")
    if not bool(getattr(payload, "manual_confirmed", False)):
        raise ApiError(422, "RESOLUTION_CONFIRMATION_REQUIRED", "解决跟进必须人工确认已核实/处理（manual_confirmed=true），不能由系统自动认定")
    return _transition(conn, account, followup_id, targets=ACTIVE_STATES, new_status="resolved", event_type="status_changed", summary=f"医护人工解决：{note}", reason=note, audit_action="followup.resolved", extra_sets="resolution_note = ?, resolved_by_account_id = ?, resolved_at = ?, handled_by_account_id = ?", extra_params=(note, int(account["id"]), timeutil.now_iso(), int(account["id"])), detail={"note": note, "manual_confirmed": True}, request=request)


def cancel_followup(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, payload, request=None) -> dict:
    reason = _require_reason(getattr(payload, "reason", ""), "取消原因")
    return _transition(conn, account, followup_id, targets=ACTIVE_STATES, new_status="cancelled", event_type="status_changed", summary=f"医护取消跟进：{reason}", reason=reason, audit_action="followup.cancelled", extra_sets="resolution_note = ?, resolved_by_account_id = ?, resolved_at = ?, handled_by_account_id = ?", extra_params=(reason, int(account["id"]), timeutil.now_iso(), int(account["id"])), detail={"reason": reason}, request=request)


def reopen_followup(conn: sqlite3.Connection, account: sqlite3.Row, followup_id: int, payload, request=None) -> dict:
    reason = _require_reason(getattr(payload, "reason", ""), "重开原因")
    return _transition(conn, account, followup_id, targets=("resolved",), new_status="in_progress", event_type="reopened", summary=f"医护重开已解决跟进：{reason}", reason=reason, audit_action="followup.reopened", extra_sets="resolved_by_account_id = NULL, resolved_at = NULL, resolution_note = NULL, handled_by_account_id = ?", extra_params=(int(account["id"]),), detail={"reason": reason}, request=request)
