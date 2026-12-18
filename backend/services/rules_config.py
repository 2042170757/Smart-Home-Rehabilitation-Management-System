# -*- coding: utf-8 -*-
"""规则/障碍/消息模板配置版本（P0 切片 6）。默认阈值仅演示基线，非临床标准。"""
from __future__ import annotations

import copy
import json
import sqlite3
from typing import Any

from .. import timeutil
from ..audit import log_audit
from ..db import transaction
from ..errors import ApiError

DEFAULT_CONFIG: dict[str, Any] = {
    "barriers": {
        "forgot": {"label": "忘记了", "rule": "T-02"},
        "unclear": {"label": "动作不理解", "rule": "T-03"},
        "time_unsuitable": {"label": "时间不合适", "rule": "T-04"},
        "discomfort": {"label": "身体不适", "rule": "T-01"},
        "other": {"label": "其他", "rule": "T-06"},
    },
    "rules": {
        "T-02": {"threshold": 2, "window_days": 7},
        "T-03": {"threshold": 1, "window_days": 7},
        "T-04": {"threshold": 2, "window_days": 7},
        "T-05": {"grace_hours": 24},
        "T-06": {"threshold": 2, "window_days": 7},
        "cooldown_hours": 24,
        "auto_adjust": True,
        "reminder_shift_minutes": 30,
        "verify_once": True,
    },
    "message_templates": {
        "task_reminder": {"title": "训练提醒", "body": "该进行今天的任务了：{task_name}（{scheduled_time}）。如身体不适请立即停止并联系医护。"},
        "verification": {"title": "任务反馈核实", "body": "我们注意到你还没有记录「{task_name}」（{scheduled_date} {scheduled_time}）的反馈。方便时请补填或联系医护；没有反馈不会被判定为未完成。"},
        "reminder_adjusted": {"title": "提醒时间已调整", "body": "根据你近期的反馈，已把「{task_name}」的下一次提醒时间调整为 {after_time}（仅移动提醒，不改变任务应执行时间，也不增加频次）。"},
        "plan_effective": {"title": "康复计划已生效", "body": "医护已审核通过新的康复计划（v{version_no}），生效日期 {effective_from}。请到「康复计划」查看。"},
        "followup_assigned": {"title": "新的跟进待办", "body": "{title}：{reason}"},
        "discomfort_receipt": {"title": "身体不适已记录", "body": "你反馈的身体不适已记录并进入医护高优跟进。请先停止当前训练并联系医护；如症状严重或加重请及时就医。"},
        "account_approved": {"title": "账号已通过审核", "body": "你的账号已通过审核，现在可以登录使用家康。"},
        "account_rejected": {"title": "账号审核未通过", "body": "很抱歉，你的账号注册未通过：{reason}"},
        "new_registration": {"title": "新的账号注册申请", "body": "{display_name}（{username}）提交了{role_label}注册申请，请到账号管理审核。"},
    },
    "stage": {"min_feedback": 3, "period_days": 14},
}
TEMPLATE_KEYS = tuple(DEFAULT_CONFIG["message_templates"].keys())


def default_config() -> dict:
    return copy.deepcopy(DEFAULT_CONFIG)


def _int(value: Any, label: str, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not (low <= value <= high):
        raise ApiError(422, "INVALID_CONFIG", f"{label}需为 {low}–{high} 的整数")
    return value


def validate_config(raw: Any, base: dict | None = None) -> dict:
    base = base or default_config()
    if not isinstance(raw, dict):
        raise ApiError(422, "INVALID_CONFIG", "配置必须为对象")
    rules_raw = raw.get("rules")
    if not isinstance(rules_raw, dict):
        raise ApiError(422, "INVALID_CONFIG", "rules 必须为对象")
    rules = copy.deepcopy(base["rules"])
    for code in ("T-02", "T-03", "T-04", "T-06"):
        entry = rules_raw.get(code)
        if not isinstance(entry, dict):
            raise ApiError(422, "INVALID_CONFIG", f"缺少规则 {code} 配置")
        cur = rules.get(code, {})
        rules[code] = {
            "threshold": _int(entry.get("threshold", cur.get("threshold")), f"{code} 阈值", 1, 10),
            "window_days": _int(entry.get("window_days", cur.get("window_days", 7)), f"{code} 观察窗天数", 1, 30),
        }
    t05 = rules_raw.get("T-05")
    if not isinstance(t05, dict):
        raise ApiError(422, "INVALID_CONFIG", "缺少规则 T-05 配置")
    rules["T-05"] = {"grace_hours": _int(t05.get("grace_hours", 24), "T-05 无反馈宽限小时数", 1, 168)}
    rules["cooldown_hours"] = _int(rules_raw.get("cooldown_hours", rules.get("cooldown_hours", 24)), "冷却小时数", 0, 168)
    rules["reminder_shift_minutes"] = _int(rules_raw.get("reminder_shift_minutes", rules.get("reminder_shift_minutes", 30)), "提醒前移分钟数", 5, 120)
    if not isinstance(rules_raw.get("auto_adjust", rules.get("auto_adjust", True)), bool):
        raise ApiError(422, "INVALID_CONFIG", "auto_adjust 必须为布尔值")
    rules["auto_adjust"] = rules_raw.get("auto_adjust", rules.get("auto_adjust", True))
    if not isinstance(rules_raw.get("verify_once", rules.get("verify_once", True)), bool):
        raise ApiError(422, "INVALID_CONFIG", "verify_once 必须为布尔值")
    rules["verify_once"] = rules_raw.get("verify_once", rules.get("verify_once", True))

    barriers = copy.deepcopy(base["barriers"])
    if "barriers" in raw:
        if not isinstance(raw["barriers"], dict):
            raise ApiError(422, "INVALID_CONFIG", "barriers 必须为对象")
        for key in ("forgot", "unclear", "time_unsuitable", "discomfort", "other"):
            item = raw["barriers"].get(key, barriers.get(key))
            if not isinstance(item, dict) or not isinstance(item.get("label"), str) or not item["label"].strip():
                raise ApiError(422, "INVALID_CONFIG", f"障碍 {key} 的 label 不能为空")
            barriers[key] = {"label": item["label"].strip()[:20], "rule": item.get("rule", barriers[key].get("rule", ""))}

    templates = copy.deepcopy(base["message_templates"])
    if "message_templates" in raw:
        if not isinstance(raw["message_templates"], dict):
            raise ApiError(422, "INVALID_CONFIG", "message_templates 必须为对象")
        for key, item in raw["message_templates"].items():
            if key not in templates:
                continue
            if not isinstance(item, dict):
                raise ApiError(422, "INVALID_CONFIG", f"消息模板 {key} 格式不合法")
            title = str(item.get("title", templates[key]["title"])).strip()
            body = str(item.get("body", templates[key]["body"])).strip()
            if not title or not body:
                raise ApiError(422, "INVALID_CONFIG", f"消息模板 {key} 的标题和正文不能为空")
            if len(title) > 80 or len(body) > 500:
                raise ApiError(422, "INVALID_CONFIG", f"消息模板 {key} 标题不能超过 80 字、正文不能超过 500 字")
            templates[key] = {"title": title, "body": body}
    stage = copy.deepcopy(base.get("stage", {"min_feedback": 3, "period_days": 14}))
    if "stage" in raw:
        if not isinstance(raw["stage"], dict):
            raise ApiError(422, "INVALID_CONFIG", "stage 必须为对象")
        stage = {
            "min_feedback": _int(raw["stage"].get("min_feedback", stage.get("min_feedback", 3)), "阶段分析最小有效反馈数", 1, 20),
            "period_days": _int(raw["stage"].get("period_days", stage.get("period_days", 14)), "默认阶段观察窗天数", 1, 90),
        }
    return {"barriers": barriers, "rules": rules, "message_templates": templates, "stage": stage}


def _public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "version_no": row["version_no"],
        "config": json.loads(row["config_json"]),
        "note": row["note"],
        "created_by_account_id": row["created_by_account_id"],
        "created_at": row["created_at"],
    }


def ensure_default_config(conn: sqlite3.Connection) -> dict:
    row = conn.execute("SELECT * FROM config_versions ORDER BY version_no DESC LIMIT 1").fetchone()
    if row is not None:
        return _public(row)
    with transaction(conn, immediate=True):
        row = conn.execute("SELECT * FROM config_versions ORDER BY version_no DESC LIMIT 1").fetchone()
        if row is not None:
            return _public(row)
        conn.execute(
            "INSERT INTO config_versions(version_no, config_json, note, created_by_account_id, created_at) VALUES (1, ?, ?, NULL, ?)",
            (json.dumps(default_config(), ensure_ascii=False), "系统默认配置（演示初值，非临床标准）", timeutil.now_iso()),
        )
        row = conn.execute("SELECT * FROM config_versions WHERE version_no = 1").fetchone()
        return _public(row)


def get_current_config(conn: sqlite3.Connection) -> dict:
    return ensure_default_config(conn)


def get_config_by_version(conn: sqlite3.Connection, version_no: int | None) -> dict:
    if version_no is not None:
        row = conn.execute("SELECT * FROM config_versions WHERE version_no = ?", (version_no,)).fetchone()
        if row is not None:
            return _public(row)
    return get_current_config(conn)


def list_config_versions(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("SELECT * FROM config_versions ORDER BY version_no DESC").fetchall()
    return [_public(r) for r in rows]


def update_config(conn: sqlite3.Connection, admin: sqlite3.Row, raw_config: Any, note: str | None, request=None) -> dict:
    current = get_current_config(conn)
    validated = validate_config(raw_config, current["config"])
    note_s = (note or "").strip() or "管理员更新规则/模板配置"
    if len(note_s) > 200:
        raise ApiError(422, "INVALID_CONFIG", "配置说明不能超过 200 个字符")
    with transaction(conn, immediate=True):
        max_no = conn.execute("SELECT COALESCE(MAX(version_no), 0) AS n FROM config_versions").fetchone()["n"]
        new_no = int(max_no) + 1
        cur = conn.execute(
            "INSERT INTO config_versions(version_no, config_json, note, created_by_account_id, created_at) VALUES (?, ?, ?, ?, ?)",
            (new_no, json.dumps(validated, ensure_ascii=False), note_s, int(admin["id"]), timeutil.now_iso()),
        )
        row = conn.execute("SELECT * FROM config_versions WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        log_audit(
            conn, actor_account_id=int(admin["id"]), actor_role="admin", action="admin.config.updated",
            entity_type="config_version", entity_id=new_no, before={"version_no": current["version_no"], "rules": current["config"].get("rules")},
            after={"version_no": new_no, "rules": validated["rules"]}, reason=note_s, request=request,
        )
    return _public(row)
