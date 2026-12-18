# -*- coding: utf-8 -*-
from __future__ import annotations

import json
from datetime import timedelta

from fastapi.testclient import TestClient

from backend import config, db, timeutil
from backend.tests.conftest import admin_client, approve_new_account, login_client, register_account
from backend.tests.test_plans import PROFILE, _setup, dates, plan_payload


def _active_plan(app):
    s = _setup(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    d = dates()
    plan = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    assert med_a.post(f"/api/medical/plans/{plan['id']}/submit").status_code == 200
    r = med_b.post(f"/api/medical/plans/{plan['id']}/approve", json={})
    assert r.status_code == 200, r.text
    pp = patient.get("/api/patient/plan").json()
    return s, plan, pp


def test_feedback_create_idempotent_validation_and_24h_correction(app):
    (s, plan, pp) = _active_plan(app)
    patient, pid = s["patient"], s["pid"]
    instances = pp["today_instances"]
    assert len(instances) == 3
    first = instances[0]
    assert first["feedback"] is None and first["can_feedback"] is True

    # 校验
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json={"feedback_state": "missed", "tags": [], "note": "", "reporter": "self"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_FEEDBACK_STATE"
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json={"feedback_state": "partial", "tags": ["made_up"], "note": "", "reporter": "self"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_FEEDBACK_TAG"
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json={"feedback_state": "partial", "tags": ["discomfort"], "note": "  ", "reporter": "self"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "DISCOMFORT_NOTE_REQUIRED"
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json={"feedback_state": "partial", "tags": [], "note": "", "reporter": "medical"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_REPORTER"

    payload = {"feedback_state": "partial", "tags": ["forgot", "time_unsuitable"], "note": "上午外出忘记，时间也不合适。", "reporter": "family"}
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json=payload)
    assert r.status_code == 201, r.text
    body = r.json()
    fb = body["feedback"]
    assert body["idempotent_replay"] is False and body["followup_id"] is None
    assert fb["feedback_state"] == "partial" and fb["state_label"] == "部分完成"
    assert fb["tags"] == ["forgot", "time_unsuitable"] and fb["tag_labels"] == ["忘记了", "时间不合适"]
    assert fb["reporter"] == "family" and fb["reporter_label"] == "家属代填"
    assert fb["source"] == "patient" and fb["revision_no"] == 1 and fb["can_correct"] is True
    assert len(fb["revisions"]) == 1 and fb["revisions"][0]["change_type"] == "create"
    feedback_id = fb["id"]

    # 幂等重放：同 payload 不新增反馈/修订
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json=payload)
    assert r.status_code == 201
    assert r.json()["idempotent_replay"] is True and r.json()["feedback"]["id"] == feedback_id
    # 不同内容 → 409，提示更正
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json={**payload, "feedback_state": "completed"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "FEEDBACK_ALREADY_EXISTS"
    assert r.json()["error"]["details"]["feedback_id"] == feedback_id

    # 实例状态与计划读取联动
    pp2 = patient.get("/api/patient/plan").json()
    row = next(i for i in pp2["today_instances"] if i["id"] == first["id"])
    assert row["status"] == "partial" and row["feedback"]["id"] == feedback_id and row["can_correct"] is True
    # 首页待执行数减少（原 3，已反馈 1）
    assert patient.get("/api/patient/home").json()["summary"]["today_tasks"] == 2

    # 24 小时内更正：不写原因/未修改/错误 reporter 均被拒
    correct = {"feedback_state": "completed", "tags": ["time_unsuitable"], "note": "回忆后确认已完成全部动作，只是时间偏晚。", "reporter": "self", "reason": ""}
    r = patient.put(f"/api/patient/feedback/{feedback_id}", json=correct)
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    correct["reason"] = "回忆后确认已完成"
    r = patient.put(f"/api/patient/feedback/{feedback_id}", json={**correct, "feedback_state": "partial", "tags": ["forgot", "time_unsuitable"], "note": payload["note"], "reporter": "family"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "FEEDBACK_NO_CHANGES"
    r = patient.put(f"/api/patient/feedback/{feedback_id}", json={**correct, "reporter": "medical"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_REPORTER"
    r = patient.put(f"/api/patient/feedback/{feedback_id}", json=correct)
    assert r.status_code == 200, r.text
    updated = r.json()["feedback"]
    assert updated["feedback_state"] == "completed" and updated["reporter"] == "self"
    assert updated["revision_no"] == 2 and len(updated["revisions"]) == 2
    assert [x["change_type"] for x in updated["revisions"]] == ["create", "correct"]
    assert updated["revisions"][1]["reason"] == "回忆后确认已完成"
    assert updated["revisions"][0]["feedback_state"] == "partial"
    assert updated["last_correction_reason"] == "回忆后确认已完成"
    assert updated["can_correct"] is True

    # 数据库：修订 append-only；审计
    conn = db.connect(config.db_path())
    try:
        try:
            conn.execute("UPDATE task_feedback_revisions SET note = '篡改' WHERE feedback_id = ?", (feedback_id,))
            raise AssertionError("revision update should fail")
        except Exception as exc:
            assert "append-only" in str(exc)
        actions = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'feedback.%' ORDER BY id")]
        assert actions == ["feedback.created", "feedback.corrected"]
        assert conn.execute("SELECT COUNT(*) AS n FROM followups").fetchone()["n"] == 0
    finally:
        conn.close()

    # 超过 24h：患者更正被拒
    old = timeutil.to_iso(timeutil.utcnow() - timedelta(hours=25))
    conn = db.connect(config.db_path())
    try:
        conn.execute("UPDATE task_feedback SET created_at = ? WHERE id = ?", (old, feedback_id))
    finally:
        conn.close()
    r = patient.put(f"/api/patient/feedback/{feedback_id}", json={**correct, "note": "超时后再改", "reason": "尝试超时更正"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "FEEDBACK_CORRECTION_WINDOW_CLOSED"

    # 历史回放：包含所有今日实例（含未反馈的）；未反馈不判未完成
    hist = patient.get("/api/patient/history?days=14").json()
    assert len(hist["items"]) == 3
    assert "不会被判定" in hist["notice"]
    hist_first = next(i for i in hist["items"] if i["id"] == first["id"])
    assert hist_first["feedback"]["revision_no"] == 2 and len(hist_first["feedback"]["revisions"]) == 2
    assert hist_first["can_correct"] is False  # 已超 24h
    untouched = [i for i in hist["items"] if i["id"] != first["id"]]
    assert all(i["feedback"] is None and i["status"] == "pending" and i["can_feedback"] is True for i in untouched)


def test_medical_backfill_correction_and_rbac(app):
    (s, plan, pp) = _active_plan(app)
    med_a, med_b, patient, pid, admin = s["med_a"], s["med_b"], s["patient"], s["pid"], s["admin"]
    instances = pp["today_instances"]
    target = instances[1]

    # 医护补录：必须原因；重复/已有反馈被拒
    r = med_a.post(f"/api/medical/task-instances/{target['id']}/feedback", json={"feedback_state": "not_completed", "tags": ["unclear"], "note": "电话随访：动作不理解。", "reason": " "})
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    r = med_a.post(f"/api/medical/task-instances/{target['id']}/feedback", json={"feedback_state": "not_completed", "tags": ["unclear"], "note": "电话随访：动作不理解。", "reason": "电话随访补录"})
    assert r.status_code == 201, r.text
    fb = r.json()["feedback"]
    assert fb["reporter"] == "medical" and fb["source"] == "medical_backfill"
    assert fb["revision_no"] == 1 and fb["revisions"][0]["change_type"] == "backfill"
    assert fb["revisions"][0]["reason"] == "电话随访补录"
    fid = fb["id"]
    assert patient.get("/api/patient/plan").json()["today_instances"][1]["status"] == "not_completed"
    r = med_a.post(f"/api/medical/task-instances/{target['id']}/feedback", json={"feedback_state": "partial", "tags": [], "note": "", "reason": "再次补录"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "FEEDBACK_ALREADY_EXISTS"

    # 患者不能更正医护补录
    r = patient.put(f"/api/patient/feedback/{fid}", json={"feedback_state": "completed", "tags": [], "note": "自己改", "reporter": "self", "reason": "试图修改补录"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "FEEDBACK_NOT_EDITABLE"

    # 医护更正（无需 24h 窗口；必须原因）
    r = med_b.put(f"/api/medical/feedback/{fid}", json={"feedback_state": "partial", "tags": ["unclear"], "note": "复听录音后确认：完成了部分动作，仍不理解第二步。", "reason": ""})
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    r = med_b.put(f"/api/medical/feedback/{fid}", json={"feedback_state": "partial", "tags": ["unclear"], "note": "复听录音后确认：完成了部分动作，仍不理解第二步。", "reason": "复听录音后更正"})
    assert r.status_code == 200, r.text
    fb2 = r.json()["feedback"]
    assert fb2["revision_no"] == 2 and [x["change_type"] for x in fb2["revisions"]] == ["backfill", "correct"]
    assert fb2["reporter"] == "medical"  # 保留原 reporter
    assert fb2["last_correction_reason"] == "复听录音后更正"
    assert patient.get("/api/patient/plan").json()["today_instances"][1]["status"] == "partial"

    # 医护历史视图
    mh = med_a.get(f"/api/medical/patients/{pid}/feedback-history?days=14").json()
    assert mh["patient"]["id"] == pid and len(mh["items"]) == 3
    mrow = next(i for i in mh["items"] if i["id"] == target["id"])
    assert mrow["can_correct"] is True and mrow["can_feedback"] is False
    third = next(i for i in mh["items"] if i["feedback"] is None)
    assert third["can_feedback"] is True and third["can_correct"] is False

    # RBAC：管理员/患者不能调用医护反馈接口；匿名 401；其他患者不能改本患者反馈
    assert admin.get("/api/medical/followups").status_code == 403
    assert patient.get("/api/medical/followups").status_code == 403
    assert patient.get(f"/api/medical/patients/{pid}/feedback-history").status_code == 403
    assert admin.get("/api/patient/history").status_code == 403
    assert TestClient(app).get("/api/patient/history").status_code == 401
    assert patient.post(f"/api/medical/task-instances/{instances[2]['id']}/feedback", json={"feedback_state": "completed", "tags": [], "note": "", "reason": "越权"}).status_code == 403
    assert patient.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(dates())).status_code == 403

    admin2, _ = admin_client(app)
    approve_new_account(app, admin2, username="pat_feedback_other", display_name="其他家属", patient_name="其他反馈患者")
    other, _ = login_client(app, "pat_feedback_other", "Patient@123")
    assert other.put(f"/api/patient/feedback/{fid}", json={"feedback_state": "completed", "tags": [], "note": "越权修改", "reporter": "self", "reason": "越权"}).status_code == 404
    oh = other.get("/api/patient/history?days=14").json()
    assert oh["items"] == []
    assert other.post(f"/api/patient/task-instances/{instances[2]['id']}/feedback", json={"feedback_state": "completed", "tags": [], "note": "", "reporter": "self"}).status_code == 404

    # 待审核患者对医护不可见
    pending = register_account(app, username="pat_feedback_pending", display_name="待审反馈家属", patient_name="待审反馈患者")
    assert med_a.get(f"/api/medical/patients/{pending['patient_id']}/feedback-history").status_code == 404
    # 审计 actor
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT action, actor_role FROM audit_logs WHERE action IN ('feedback.backfilled', 'feedback.corrected') ORDER BY id").fetchall()
        assert [(x["action"], x["actor_role"]) for x in row] == [("feedback.backfilled", "medical"), ("feedback.corrected", "medical")]
    finally:
        conn.close()


def test_discomfort_creates_high_priority_t1_followup_without_cooldown(app):
    (s, plan, pp) = _active_plan(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    first, second, third = pp["today_instances"]

    # 仅部分完成但出现身体不适 → 仍立即建 T-01 高优跟进
    payload = {"feedback_state": "partial", "tags": ["discomfort", "time_unsuitable"], "note": "训练后右膝内侧持续酸胀约 20 分钟，休息后稍有缓解。", "reporter": "self"}
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json=payload)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["followup_id"] is not None
    fid = body["feedback"]["id"]
    f1 = body["followup_id"]
    # 幂等重放不新增跟进
    r = patient.post(f"/api/patient/task-instances/{first['id']}/feedback", json=payload)
    assert r.json()["idempotent_replay"] is True and r.json()["followup_id"] == f1
    # 更正（仍不适）更新同一跟进、不新增
    r = patient.put(f"/api/patient/feedback/{fid}", json={"feedback_state": "partial", "tags": ["discomfort"], "note": "补充：右膝酸胀伴轻微肿胀，已停止训练并联系医护。", "reporter": "self", "reason": "补充不适细节"})
    assert r.status_code == 200, r.text
    assert r.json()["followup_id"] == f1

    conn = db.connect(config.db_path())
    try:
        rows = conn.execute("SELECT * FROM followups ORDER BY id").fetchall()
        assert len(rows) == 1
        f = rows[0]
        assert f["trigger_code"] == "T-01" and f["priority"] == "high" and f["status"] == "open"
        assert f["patient_id"] == pid and f["feedback_id"] == fid and f["task_instance_id"] == first["id"]
        assert f["dedupe_key"] == f"T-01:feedback:{fid}"
        assert "轻微肿胀" in f["reason"]
        ev = json.loads(f["evidence_json"])
        assert ev["trigger"] == "T-01" and ev["feedback_revision_no"] == 2 and "discomfort" in ev["tags"]
        actions = [x["action"] for x in conn.execute("SELECT action FROM audit_logs WHERE action IN ('feedback.corrected', 'followup.created') ORDER BY id")]
        assert actions.count("followup.created") == 1
        # 不自动修改计划/任务
        assert conn.execute("SELECT status FROM plan_versions WHERE id = ?", (plan["id"],)).fetchone()["status"] == "active"
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_tasks WHERE plan_version_id = ?", (plan["id"],)).fetchone()["n"] == 2
        assert f["adjust_count"] == 0 and f["last_adjusted_at"] is None
    finally:
        conn.close()

    # 另一条反馈再次不适 → 不受冷却抑制，再建一条 T-01
    r = patient.post(f"/api/patient/task-instances/{second['id']}/feedback", json={"feedback_state": "not_completed", "tags": ["discomfort"], "note": "站立时头晕，未完成本次训练。", "reporter": "family"})
    assert r.status_code == 201, r.text
    f2 = r.json()["followup_id"]
    assert f2 is not None and f2 != f1

    listing = med_a.get(f"/api/medical/followups?status=open&priority=high").json()
    assert listing["counts"]["high_open"] == 2 and listing["counts"]["open_total"] == 2
    assert len(listing["followups"]) == 2
    assert all(x["trigger_code"] == "T-01" and x["priority"] == "high" and x["patient_name"] == "计划测试患者" for x in listing["followups"])
    assert med_b.get(f"/api/medical/followups?patient_id={pid}").json()["counts"]["open_total"] == 2
    assert med_b.get(f"/api/medical/followups?patient_id=99999").json()["followups"] == []
    home = med_a.get("/api/medical/home").json()
    assert home["todo"]["high_priority_followups"] == 2 and home["todo"]["pending_followups"] == 2
    assert home["todo"]["pending_reviews"] == 0

    # 更正时去掉 discomfort：已建的高优跟进保留（不自动关闭/删除），需要人工处理
    r = patient.put(f"/api/patient/feedback/{fid}", json={"feedback_state": "completed", "tags": [], "note": "疼痛已缓解，确认完成。", "reporter": "self", "reason": "复核后已无不适"})
    assert r.status_code == 200
    assert r.json()["followup_id"] is None
    conn = db.connect(config.db_path())
    try:
        f = conn.execute("SELECT * FROM followups WHERE id = ?", (f1,)).fetchone()
        assert f["status"] == "open" and f["priority"] == "high"
        assert conn.execute("SELECT COUNT(*) AS n FROM followups").fetchone()["n"] == 2
    finally:
        conn.close()


def test_future_tasks_cannot_receive_feedback_or_backfill(app):
    s = _setup(app)
    med_a, med_b, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    d = dates(start_offset=1, span=1, review_offset=0)  # 明天开始、明天复评、后天结束
    d["review_date"] = d["start_date"]
    plan = med_a.post(f"/api/medical/patients/{pid}/plans", json=plan_payload(d)).json()["plan"]
    med_a.post(f"/api/medical/plans/{plan['id']}/submit")
    r = med_b.post(f"/api/medical/plans/{plan['id']}/approve", json={})
    assert r.status_code == 200, r.text
    pp = patient.get("/api/patient/plan").json()
    assert pp["today_instances"] == []
    conn = db.connect(config.db_path())
    try:
        inst = conn.execute("SELECT * FROM task_instances WHERE plan_version_id = ? ORDER BY id LIMIT 1", (plan["id"],)).fetchone()
        iid = int(inst["id"])
    finally:
        conn.close()
    r = patient.post(f"/api/patient/task-instances/{iid}/feedback", json={"feedback_state": "completed", "tags": [], "note": "", "reporter": "self"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "TASK_NOT_YET_DUE"
    r = med_a.post(f"/api/medical/task-instances/{iid}/feedback", json={"feedback_state": "completed", "tags": [], "note": "", "reason": "提前补录"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "TASK_NOT_YET_DUE"
    assert patient.get("/api/patient/history?days=14").json()["items"] == []
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM task_feedback").fetchone()["n"] == 0
    finally:
        conn.close()
