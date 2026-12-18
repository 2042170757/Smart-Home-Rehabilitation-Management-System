# -*- coding: utf-8 -*-
from __future__ import annotations

import json
import sqlite3
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from backend import config, db, timeutil
from backend.services import llm_gateway
from backend.tests.conftest import admin_client, approve_new_account, login_client, register_account

PROFILE = {
    "name": "计划测试患者",
    "sex": "male",
    "birth_date": "1970-04-12",
    "contact": "13900002222",
    "address": "示例市计划路 1 号（合成）",
    "emergency_contact": "家属 13900003333",
    "health_summary": "脑卒中后居家康复，右侧肢体活动受限。",
    "rehab_precautions": "训练需家属陪同；出现头晕、胸闷立即停止并联系医护。",
}


def _today():
    return timeutil.utcnow().astimezone(timeutil.SHANGHAI).date()


def dates(start_offset=0, span=2, review_offset=1):
    s = _today() + timedelta(days=start_offset)
    return {"start_date": s.isoformat(), "end_date": (s + timedelta(days=span)).isoformat(), "review_date": (s + timedelta(days=review_offset)).isoformat()}


def _setup(app, ai_allowed=True):
    admin, _ = admin_client(app)
    approve_new_account(app, admin, role="medical", username="med_plan_a", password="Medical@123", display_name="计划医生A", title="医生")
    approve_new_account(app, admin, role="medical", username="med_plan_b", password="Medical@123", display_name="计划医生B", title="医生")
    reg, _ = approve_new_account(app, admin, username="pat_plan", display_name="计划家属", patient_name="计划测试患者")
    patient, _ = login_client(app, "pat_plan", "Patient@123")
    assert patient.put("/api/patient/profile", json=PROFILE).status_code == 200
    med_a, _ = login_client(app, "med_plan_a", "Medical@123")
    med_b, _ = login_client(app, "med_plan_b", "Medical@123")
    pid = reg["patient_id"]
    assessment = med_a.post(
        f"/api/medical/patients/{pid}/assessments",
        json={
            "assessed_at": timeutil.to_iso(timeutil.utcnow() - timedelta(hours=2)),
            "source": "门诊评估（合成）",
            "health_summary": "脑卒中后居家康复，右侧肢体活动受限。",
            "functional_status": "坐位平衡可，站立需辅助。",
            "rehab_goals": "4 周内提高右上肢主动活动与坐站转移能力。",
            "precautions": "训练需家属陪同；头晕、胸闷或明显不适立即停止并联系医护。",
            "notes": "",
        },
    )
    assert assessment.status_code == 201, assessment.text
    ref = med_a.post(
        f"/api/medical/patients/{pid}/reference-plans",
        json={
            "title": "脑卒中后居家功能训练参考方案（合成）",
            "source": "康复医学科参考方案（合成）",
            "target_goals": "改善右上肢活动与坐站转移。",
            "activities": "坐位上肢抬举与抓握练习；辅助下坐站转移。",
            "frequency": "每日 1 次，每周 5 天",
            "duration": "每次约 20 分钟",
            "intensity": "低至中等强度",
            "precautions": "需家属陪同；明显不适立即停止并联系医护。",
        },
    )
    assert ref.status_code == 201, ref.text
    if not ai_allowed:
        pref = patient.get("/api/patient/preferences").json()["current"]
        payload = {
            "allow_reminders": pref["allow_reminders"], "allowed_start": pref["allowed_start"], "allowed_end": pref["allowed_end"],
            "daily_limit": pref["daily_limit"], "min_interval_minutes": pref["min_interval_minutes"],
            "quiet_start": pref["quiet_start"], "quiet_end": pref["quiet_end"], "allow_ai": False,
        }
        assert patient.put("/api/patient/preferences", json=payload).status_code == 200
    return {
        "admin": admin, "patient": patient, "med_a": med_a, "med_b": med_b, "pid": pid,
        "assessment_id": assessment.json()["assessment"]["id"], "reference_id": ref.json()["reference_plan"]["id"],
    }


def plan_payload(d, *, goal="提高右上肢主动活动与坐站转移能力", extra_task=False):
    tasks = [
        {
            "name": "关节活动与肌力训练",
            "instructions": "按参考方案进行低强度关节活动与肌力练习，动作缓慢，组间充分休息。",
            "frequency_per_day": 1,
            "schedule_times": ["09:00"],
            "duration_minutes": 15,
            "precautions": "出现头晕、胸闷或明显疼痛时立即停止并联系医护。",
            "completion_criteria": "按动作要点完成计划组数，无明明显不适。",
            "rationale": "依据当前评估目标与参考方案。",
        },
        {
            "name": "坐站转移与短距离步行",
            "instructions": "在安全环境与家属陪同下进行辅助下坐站转移和短距离步行。",
            "frequency_per_day": 2,
            "schedule_times": ["10:00", "16:00"],
            "duration_minutes": 10,
            "precautions": "如感不适立即坐下休息并联系医护。",
            "completion_criteria": "安全完成当日两次练习，无跌倒或明显不适。",
            "rationale": "围绕功能与活动目标安排低强度练习。",
        },
    ]
    if extra_task:
        tasks.append({
            "name": "放松与呼吸练习", "instructions": "坐位缓慢腹式呼吸 5 分钟。", "frequency_per_day": 1, "schedule_times": ["20:00"],
            "duration_minutes": 8, "precautions": "不适即停。", "completion_criteria": "完成 5 分钟。", "rationale": "缓解训练后疲劳。",
        })
    return {
        "overall_goal": goal,
        **d,
        "precautions": "训练需家属陪同；出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。",
        "change_summary": "首版人工草案（合成）。",
        "tasks": tasks,
    }


def ai_ready_output(d, assessment_id, reference_id):
    return {
        "overall_goal": "4 周内提高右上肢主动活动与坐站转移能力，降低跌倒风险。",
        **d,
        "precautions": "训练需家属陪同；出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。",
        "tasks": [
            {
                "task_code": "T01", "name": "关节活动与肌力训练", "instructions": "按参考方案进行低强度关节活动与肌力练习。",
                "frequency_per_day": 1, "schedule_times": ["09:00"], "duration_minutes": 15,
                "precautions": "出现头晕、胸闷或明显疼痛时立即停止并联系医护。",
                "completion_criteria": "完成计划组数，无明明显不适。", "rationale": "依据评估目标与参考方案。",
                "evidence_refs": [f"assessment:{assessment_id}", f"reference_plan:{reference_id}"],
                "needs_professional_supplement": False,
            }
        ],
        "open_questions": ["请医护审核训练强度。"],
    }


def test_manual_draft_update_submit_freeze_and_self_review_approve(app):
    s = _setup(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    d = dates()
    r = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d))
    assert r.status_code == 201, r.text
    plan = r.json()["plan"]
    plan_id = plan["id"]
    assert plan["status"] == "draft" and plan["source"] == "manual" and plan["version_no"] == 1
    assert [t["task_code"] for t in plan["tasks"]] == ["T01", "T02"]
    assert plan["can_edit"] is True and plan["can_submit"] is True and plan["can_review"] is False

    # 草稿可编辑：新增任务、自动分配编号 T03；仍是同一版本
    updated_payload = plan_payload(d, goal="提高活动能力并降低跌倒风险", extra_task=True)
    r = med_a.put(f"/api/medical/plans/{plan_id}", json=updated_payload)
    assert r.status_code == 200, r.text
    updated = r.json()["plan"]
    assert updated["version_no"] == 1 and len(updated["tasks"]) == 3
    assert [t["task_code"] for t in updated["tasks"]] == ["T01", "T02", "T03"]
    assert updated["overall_goal"] == "提高活动能力并降低跌倒风险"

    # 提交冻结
    r = med_a.post(f"/api/medical/plans/{plan_id}/submit")
    assert r.status_code == 200, r.text
    submitted = r.json()["plan"]
    assert submitted["status"] == "pending_review" and submitted["frozen"] is True
    assert submitted["content_hash"] and len(submitted["content_hash"]) == 64
    assert submitted["submitted_by_account_id"] == submitted["created_by_account_id"]

    # 提交后不能编辑（服务层与数据库触发器双重保护）
    r = med_a.put(f"/api/medical/plans/{plan_id}", json=plan_payload(d))
    assert r.status_code == 409 and r.json()["error"]["code"] == "PLAN_NOT_EDITABLE"
    conn = db.connect(config.db_path())
    try:
        for sql, code in [
            ("UPDATE plan_versions SET overall_goal = '篡改目标' WHERE id = ?", "immutable"),
            ("UPDATE plan_tasks SET name = '篡改任务' WHERE plan_version_id = ?", "frozen"),
            ("DELETE FROM plan_tasks WHERE plan_version_id = ?", "frozen"),
        ]:
            try:
                conn.execute(sql, (plan_id,))
                raise AssertionError(f"should fail: {sql}")
            except sqlite3.DatabaseError as exc:
                assert code in str(exc)
    finally:
        conn.close()

    # 同账号审核必须显式确认
    r = med_a.post(f"/api/medical/plans/{plan_id}/approve", json={"comment": "同意"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "SELF_REVIEW_CONFIRMATION_REQUIRED"
    assert med_a.get(f"/api/medical/plans/{plan_id}").json()["plan"]["status"] == "pending_review"
    # 其他医护审核不需要 self confirm（可另行审核）
    r = med_b.post(f"/api/medical/plans/{plan_id}/approve", json={"comment": "已核对，可执行"})
    assert r.status_code == 200, r.text
    active = r.json()["plan"]
    assert active["status"] == "active" and active["reviewed_by_account_id"] != active["submitted_by_account_id"]
    assert active["effective_from"] == d["start_date"]
    # 窗口 3 天：T01 每日 1 次 + T02 每日 2 次 + T03 每日 1 次 → 12 条实例
    assert active["instance_counts"].get("pending") == 12

    # 患者当前计划与今日任务
    r = patient.get("/api/patient/plan")
    assert r.status_code == 200, r.text
    pp = r.json()
    assert pp["plan"]["id"] == plan_id and pp["plan"]["status"] == "active"
    assert [t["task_code"] for t in pp["plan"]["tasks"]] == ["T01", "T02", "T03"]
    assert len(pp["today_instances"]) == 4  # 1 + 2 + 1
    assert all(i["status"] == "pending" for i in pp["today_instances"])
    assert pp["history"] == []
    home = patient.get("/api/patient/home").json()
    assert home["summary"]["today_tasks"] == 4
    assert home["summary"]["active_plan_id"] == plan_id and home["summary"]["active_plan_version_no"] == 1

    # 审计
    conn = db.connect(config.db_path())
    try:
        actions = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'plan.%' ORDER BY id")]
        assert actions == ["plan.draft_created", "plan.draft_updated", "plan.submitted", "plan.approved"]
        approved_audit = conn.execute("SELECT * FROM audit_logs WHERE action = 'plan.approved'").fetchone()
        after = json.loads(approved_audit["after_json"])
        assert after["self_review_confirmed"] is False and after["instance_count"] == 12
        assert approved_audit["reason"] == "已核对，可执行"
    finally:
        conn.close()


def test_self_review_requires_explicit_confirm_and_is_audited(app):
    s = _setup(app)
    med_a, pid = s["med_a"], s["pid"]
    d = dates()
    plan = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    med_a.post(f"/api/medical/plans/{plan['id']}/submit")
    r = med_a.post(f"/api/medical/plans/{plan['id']}/approve", json={"comment": "本人复核通过", "confirm_self_review": True})
    assert r.status_code == 200, r.text
    detail = r.json()["plan"]
    assert detail["status"] == "active"
    # 审计 actor 为提交者本人且 reason/after 记录显式确认
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT a.actor_account_id, a.action, a.reason, a.after_json, v.submitted_by_account_id FROM audit_logs a JOIN plan_versions v ON v.id = ? WHERE a.action = 'plan.approved' ORDER BY a.id DESC LIMIT 1", (plan["id"],)).fetchone()
        assert row["actor_account_id"] == row["submitted_by_account_id"]
        assert json.loads(row["after_json"])["self_review_confirmed"] is True
        assert "显式确认" in row["reason"]
    finally:
        conn.close()


def test_second_active_supersedes_previous_cancels_old_instances_and_audits_diff(app):
    s = _setup(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    d = dates()
    v1 = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    med_a.post(f"/api/medical/plans/{v1['id']}/submit")
    a1 = med_b.post(f"/api/medical/plans/{v1['id']}/approve", json={}).json()["plan"]
    assert a1["status"] == "active"
    old_count = a1["instance_counts"]["pending"]

    d2 = dates(span=4, review_offset=2)
    v2_payload = plan_payload(d2, goal="提高活动能力并降低跌倒风险", extra_task=True)
    # 修改 T01 的时长，新增 T03
    v2_payload["tasks"][0]["duration_minutes"] = 20
    v2 = med_a.post(f"/api/medical/patients/{pid}/plans", json=v2_payload).json()["plan"]
    assert v2["version_no"] == 2
    med_a.post(f"/api/medical/plans/{v2['id']}/submit")
    r = med_b.post(f"/api/medical/plans/{v2['id']}/approve", json={"comment": "第二版通过"})
    assert r.status_code == 200, r.text
    a2 = r.json()["plan"]
    assert a2["status"] == "active"
    d1 = med_a.get(f"/api/medical/plans/{v1['id']}").json()["plan"]
    assert d1["status"] == "superseded" and d1["superseded_by_version_id"] == v2["id"]
    # 旧版待执行实例被取消；新版按 5 天窗口生成：T01(1)+T02(2)+T03(1) = 4*5 = 20
    conn = db.connect(config.db_path())
    try:
        old_pending = conn.execute("SELECT COUNT(*) AS n FROM task_instances WHERE plan_version_id = ? AND status = 'pending'", (v1["id"],)).fetchone()["n"]
        old_cancelled = conn.execute("SELECT COUNT(*) AS n FROM task_instances WHERE plan_version_id = ? AND status = 'cancelled'", (v1["id"],)).fetchone()["n"]
        assert old_pending == 0 and old_cancelled == old_count
        active_rows = conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE patient_id = ? AND status = 'active'", (pid,)).fetchone()["n"]
        assert active_rows == 1
    finally:
        conn.close()
    assert a2["instance_counts"]["pending"] == 20

    # 差异：上一版本对比
    assert a2["diff_from_previous"]["from"]["version_no"] == 1
    diff = a2["diff_from_previous"]
    assert any(m["field"] == "overall_goal" for m in diff["meta_changes"])
    assert "T03" in [t["task_code"] for t in diff["added_tasks"]]
    changed = {c["task_code"]: c for c in diff["changed_tasks"]}
    assert "T01" in changed and any(f["field"] == "duration_minutes" and f["before"] == 15 and f["after"] == 20 for f in changed["T01"]["changes"])
    assert a2["diff_from_previous"]["removed_tasks"] == []

    # 列表与患者历史
    listing = med_b.get(f"/api/medical/patients/{pid}/plans").json()
    assert listing["active_plan_id"] == v2["id"]
    assert [v["version_no"] for v in listing["versions"]] == [2, 1]
    pp = patient.get("/api/patient/plan").json()
    assert pp["plan"]["id"] == v2["id"]
    assert [h["id"] for h in pp["history"]] == [v1["id"]]
    assert pp["history"][0]["superseded_by_version_id"] == v2["id"]


def test_reject_requires_reason_confirmation_and_keeps_history_and_previous_active(app):
    s = _setup(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    d = dates()
    # 先有一个 active v1
    v1 = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    med_a.post(f"/api/medical/plans/{v1['id']}/submit")
    med_b.post(f"/api/medical/plans/{v1['id']}/approve", json={})
    # v2 提交后驳回
    v2 = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(dates(span=3), goal="新一阶段目标，待审核验证")).json()["plan"]
    med_a.post(f"/api/medical/plans/{v2['id']}/submit")
    r = med_b.post(f"/api/medical/plans/{v2['id']}/reject", json={"comment": "  "})
    assert r.status_code == 422 and r.json()["error"]["code"] == "REVIEW_COMMENT_REQUIRED"
    r = med_b.post(f"/api/medical/plans/{v2['id']}/reject", json={"comment": "训练强度过高，请调整后重新提交"})
    assert r.status_code == 200, r.text
    rej = r.json()["plan"]
    assert rej["status"] == "rejected" and rej["review_comment"] == "训练强度过高，请调整后重新提交"
    # 驳回后不可编辑/不可再审核；原 active 不受影响
    assert med_a.put(f"/api/medical/plans/{v2['id']}", json=plan_payload(dates(span=3))).status_code == 409
    assert med_b.post(f"/api/medical/plans/{v2['id']}/approve", json={}).status_code == 409
    assert med_b.get(f"/api/medical/plans/{v1['id']}").json()["plan"]["status"] == "active"
    assert patient.get("/api/patient/plan").json()["plan"]["id"] == v1["id"]
    # 新版本号递增
    v3 = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(dates(span=3), goal="调整后的第三版目标")).json()["plan"]
    assert v3["version_no"] == 3 and v3["status"] == "draft"
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT reason, after_json FROM audit_logs WHERE action = 'plan.rejected' ORDER BY id DESC LIMIT 1").fetchone()
        assert "训练强度过高" in row["reason"]
        assert json.loads(row["after_json"])["status"] == "rejected"
    finally:
        conn.close()


def test_rbac_for_plans_and_pending_patient_invisible(app):
    s = _setup(app)
    med_a, med_b, patient, pid, admin = s["med_a"], s["med_b"], s["patient"], s["pid"], s["admin"]
    d = dates()
    plan = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    # 未登录/管理员/患者不能访问医护计划接口
    anon = TestClient(app)
    assert anon.get(f"/api/medical/patients/{pid}/plans").status_code == 401
    assert admin.get(f"/api/medical/patients/{pid}/plans").status_code == 403
    assert patient.get(f"/api/medical/plans/{plan['id']}").status_code == 403
    assert patient.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).status_code == 403
    assert patient.post(f"/api/medical/plans/{plan['id']}/submit").status_code == 403
    assert patient.post(f"/api/medical/plans/{plan['id']}/approve", json={"confirm_self_review": True}).status_code == 403
    # 管理员不能读患者计划
    assert admin.get("/api/patient/plan").status_code == 403
    # 医护 B 可读/可改共享草稿（共享患者池，无个人分管）
    assert med_b.get(f"/api/medical/plans/{plan['id']}").status_code == 200
    assert med_b.put(f"/api/medical/plans/{plan['id']}", json=plan_payload(d, goal="医护B协助修改的目标")).status_code == 200
    # 待审核患者对医护不可见
    reg = register_account(app, username="pat_plan_pending", display_name="待审家属", patient_name="待审计划患者")
    assert med_a.get(f"/api/medical/patients/{reg['patient_id']}/plans").status_code == 404
    assert med_a.post(f"/api/medical/patients/{reg['patient_id']}/plans", json=plan_payload(d)).status_code == 404


def test_ai_draft_requires_readiness_ai_consent_and_records_invocation(app, monkeypatch):
    # 无评估/参考方案的患者：AI 草案被资料完整性拒绝，不调用网关
    admin, _ = admin_client(app)
    reg, _ = approve_new_account(app, admin, username="pat_plan_empty", display_name="空资料家属", patient_name="空资料患者")
    empty_patient, _ = login_client(app, "pat_plan_empty", "Patient@123")
    assert empty_patient.put("/api/patient/profile", json={**PROFILE, "name": "空资料患者"}).status_code == 200
    # 用另一个带临床资料的 setup 医生访问新患者
    s = _setup(app)
    med_a, patient, pid = s["med_a"], s["patient"], s["pid"]
    called = {"n": 0}
    monkeypatch.setattr(llm_gateway, "_post_gateway", lambda *a, **k: called.__setitem__("n", called["n"] + 1) or (500, None))
    r = med_a.post(f"/api/medical/patients/{reg['patient_id']}/plans/ai-draft", json={})
    assert r.status_code == 422 and r.json()["error"]["code"] == "READINESS_INCOMPLETE"
    assert called["n"] == 0
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM llm_invocations").fetchone()["n"] == 0
    finally:
        conn.close()

    # 关闭 AI 同意：不调用模型
    pref = patient.get("/api/patient/preferences").json()["current"]
    off = {k: pref[k] for k in ("allow_reminders", "allowed_start", "allowed_end", "daily_limit", "min_interval_minutes", "quiet_start", "quiet_end")}
    off["allow_ai"] = False
    assert patient.put("/api/patient/preferences", json=off).status_code == 200
    r = med_a.post(f"/api/medical/patients/{pid}/plans/ai-draft", json={})
    assert r.status_code == 422 and r.json()["error"]["code"] == "AI_NOT_ALLOWED"
    assert called["n"] == 0
    # 重新允许 AI
    off["allow_ai"] = True
    assert patient.put("/api/patient/preferences", json=off).status_code == 200

    today = _today()
    default_dates = {"start_date": today.isoformat(), "end_date": (today + timedelta(days=27)).isoformat(), "review_date": (today + timedelta(days=13)).isoformat()}
    captured = {}

    def fake_post(path, payload, timeout):
        captured["payload"] = payload
        captured["path"] = path
        return 200, {
            "data": ai_ready_output(default_dates, s["assessment_id"], s["reference_id"]),
            "meta": {"model": "deepseek-chat", "prompt_version": "plan_draft_v1", "attempts": 1, "mode": "deepseek"},
        }

    monkeypatch.setattr(llm_gateway, "_post_gateway", fake_post)
    r = med_a.post(f"/api/medical/patients/{pid}/plans/ai-draft", json={})
    assert r.status_code == 201, r.text
    plan = r.json()["plan"]
    assert plan["source"] == "ai" and plan["status"] == "draft" and plan["version_no"] == 1
    assert plan["ai_invocation_id"] is not None
    assert plan["tasks"][0]["evidence_refs"] == [f"assessment:{s['assessment_id']}", f"reference_plan:{s['reference_id']}"]
    assert "AI 生成的首版草案" in plan["change_summary"] and "调用 #" in plan["change_summary"]
    assert captured["path"] == "/internal/llm/plan-draft"
    assert captured["payload"]["constraints"] == default_dates
    assert captured["payload"]["preference"]["allow_ai"] is True
    assert "name" not in captured["payload"]["patient"]  # 不把患者姓名发给模型；仅患者编号/年龄等必要字段
    rows = llm_gateway.list_invocations(db.connect(config.db_path()), patient_id=pid)
    assert len(rows) == 1
    inv = rows[0]
    assert inv["status"] == "success" and inv["purpose"] == "plan-draft" and inv["prompt_version"] == "plan_draft_v1"
    assert inv["model"] == "deepseek-chat" and inv["related_type"] == "plan_version" and inv["related_id"] == str(plan["id"])
    assert inv["output_json"]["overall_goal"].startswith("4 周内")
    conn = db.connect(config.db_path())
    try:
        actions = [row["action"] for row in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'plan.%' ORDER BY id")]
        assert actions == ["plan.ai_draft_generated"]
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE patient_id = ?", (pid,)).fetchone()["n"] == 1
    finally:
        conn.close()


def test_ai_draft_python_second_validation_marks_invocation_invalid(app, monkeypatch):
    s = _setup(app)
    med_a, pid = s["med_a"], s["pid"]
    today = _today()
    d = {"start_date": today.isoformat(), "end_date": (today + timedelta(days=27)).isoformat(), "review_date": (today + timedelta(days=13)).isoformat()}
    bad = ai_ready_output(d, s["assessment_id"], s["reference_id"])
    bad["tasks"][0]["evidence_refs"] = ["assessment:99999"]  # 模拟网关放过但后端二次校验发现的编造引用
    monkeypatch.setattr(
        llm_gateway, "_post_gateway",
        lambda path, payload, timeout: (200, {"data": bad, "meta": {"model": "deepseek-chat", "prompt_version": "plan_draft_v1", "attempts": 1}}),
    )
    r = med_a.post(f"/api/medical/patients/{pid}/plans/ai-draft", json={})
    assert r.status_code == 422, r.text
    body = r.json()["error"]
    assert body["code"] == "LLM_INVALID_OUTPUT"
    assert body["details"]["invocation_id"] >= 1
    conn = db.connect(config.db_path())
    try:
        inv = conn.execute("SELECT * FROM llm_invocations ORDER BY id DESC LIMIT 1").fetchone()
        assert inv["status"] == "invalid_output" and inv["error_code"] == "LLM_INVALID_OUTPUT"
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE patient_id = ?", (pid,)).fetchone()["n"] == 0
    finally:
        conn.close()


def test_ai_draft_approval_generates_instances_and_self_review_confirm(app, monkeypatch):
    s = _setup(app)
    med_a, patient, pid = s["med_a"], s["patient"], s["pid"]
    today = _today()
    d = {"start_date": today.isoformat(), "end_date": (today + timedelta(days=2)).isoformat(), "review_date": (today + timedelta(days=1)).isoformat()}
    monkeypatch.setattr(
        llm_gateway, "_post_gateway",
        lambda path, payload, timeout: (200, {"data": ai_ready_output(d, s["assessment_id"], s["reference_id"]), "meta": {"model": "deepseek-chat", "prompt_version": "plan_draft_v1", "attempts": 1}}),
    )
    r = med_a.post(f"/api/medical/patients/{pid}/plans/ai-draft", json={"start_date": d["start_date"], "end_date": d["end_date"], "review_date": d["review_date"]})
    assert r.status_code == 201, r.text
    plan = r.json()["plan"]
    # AI 草案可人工编辑后提交（通过同账号显式确认审核）
    edit = plan_payload(d, goal="AI 草案人工修订后的目标")
    edit["tasks"] = [{
        "task_code": "T01", "name": "人工修订后的关节活动训练", "instructions": "缓慢进行关节活动，每次 10 分钟。",
        "frequency_per_day": 1, "schedule_times": ["09:30"], "duration_minutes": 10,
        "precautions": "出现明显疼痛立即停止。", "completion_criteria": "完成 10 分钟。", "rationale": "结合 AI 草案人工修订。",
        "evidence_refs": [f"assessment:{s['assessment_id']}"],
    }]
    assert med_a.put(f"/api/medical/plans/{plan['id']}", json=edit).status_code == 200
    assert med_a.post(f"/api/medical/plans/{plan['id']}/submit").status_code == 200
    r = med_a.post(f"/api/medical/plans/{plan['id']}/approve", json={"comment": "本人复核确认", "confirm_self_review": True})
    assert r.status_code == 200, r.text
    active = r.json()["plan"]
    assert active["status"] == "active" and active["source"] == "ai"
    assert active["instance_counts"]["pending"] == 3
    pp = patient.get("/api/patient/plan").json()
    assert len(pp["today_instances"]) == 1 and pp["today_instances"][0]["scheduled_time"] == "09:30"
    assert pp["today_instances"][0]["task_name"] == "人工修订后的关节活动训练"
