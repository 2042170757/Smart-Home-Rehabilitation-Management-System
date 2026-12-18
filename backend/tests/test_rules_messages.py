# -*- coding: utf-8 -*-
from __future__ import annotations

import json
from datetime import timedelta

from fastapi.testclient import TestClient

from backend import config, db, timeutil
from backend.tests.conftest import admin_client, approve_new_account, login_client
from backend.tests.test_feedback import _active_plan
from backend.tests.test_plans import _setup, dates, plan_payload


def _set_prefs(patient, **overrides):
    cur = patient.get("/api/patient/preferences").json()["current"]
    payload = {k: cur[k] for k in ("allow_reminders", "allowed_start", "allowed_end", "daily_limit", "min_interval_minutes", "quiet_start", "quiet_end", "allow_ai")}
    payload.update(overrides)
    r = patient.put("/api/patient/preferences", json=payload)
    assert r.status_code == 200, r.text
    return r.json()


def _fb(patient, instance_id, state, tags, note="", reporter="self"):
    return patient.post(f"/api/patient/task-instances/{instance_id}/feedback", json={"feedback_state": state, "tags": tags, "note": note, "reporter": reporter})


def _followups_for(med, pid, **params):
    q = {"patient_id": pid, "status": "all", **params}
    r = med.get("/api/medical/followups", params=q)
    assert r.status_code == 200, r.text
    return r.json()


def _db_followups(pid):
    conn = db.connect(config.db_path())
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM followups WHERE patient_id = ? ORDER BY id", (pid,)).fetchall()]
    finally:
        conn.close()


def test_t02_forgot_threshold_auto_adjust_single_adjust_cooldown_and_reopen(app):
    s, plan, pp = _active_plan(app)
    med, patient, pid, admin = s["med_b"], s["patient"], s["pid"], s["admin"]
    _set_prefs(patient, allowed_start="08:00", allowed_end="21:00", daily_limit=10, min_interval_minutes=15, quiet_start="22:00", quiet_end="07:00")
    i1, i2, i3 = pp["today_instances"]

    r = _fb(patient, i1["id"], "not_completed", ["forgot"], "上午忘记做训练。")
    assert r.status_code == 201, r.text
    assert _db_followups(pid) == []  # 1/2 不触发
    r = _fb(patient, i2["id"], "not_completed", ["forgot"], "又忘记做训练了。")
    assert r.status_code == 201, r.text
    fs = _db_followups(pid)
    assert len(fs) == 1
    f = fs[0]
    assert f["trigger_code"] == "T-02" and f["priority"] == "normal"
    assert f["problem_key"] == f"T-02:patient:{pid}:task:{i2['plan_task_id']}"
    assert f["status"] == "in_progress" and f["adjust_count"] == 1 and f["config_version"] == 1
    assert f["last_adjusted_at"] is not None

    detail = med.get(f"/api/medical/followups/{f['id']}").json()["followup"]
    assert detail["trigger_code"] == "T-02"
    adj = detail["reminder_adjustments"][0]
    assert adj["rule_code"] == "T-02" and adj["before_time"] > adj["after_time"]
    assert adj["consent_version"] >= 1 and adj["config_version"] == 1
    # 提醒前移，任务执行时间不变；同一跟进只调一次
    conn = db.connect(config.db_path())
    try:
        inst = conn.execute("SELECT * FROM task_instances WHERE id = ?", (adj["task_instance_id"],)).fetchone()
        assert inst["reminder_at"] == adj["after_reminder_at"] and inst["reminder_at"] != adj["before_reminder_at"]
        assert inst["scheduled_at"] != inst["reminder_at"] or inst["scheduled_at"] == adj["after_reminder_at"]
        assert conn.execute("SELECT COUNT(*) AS n FROM reminder_adjustments WHERE followup_id = ?", (f["id"],)).fetchone()["n"] == 1
        assert int(inst["plan_task_id"]) == int(i2["plan_task_id"])
        assert inst["status"] == "pending"
        events = [e["event_type"] for e in detail["events"]]
        assert "created" in events and "reminder_adjusted" in events and "message_sent" in events
        # 患者收到提醒调整通知（交易性）
        msgs = conn.execute("SELECT * FROM messages WHERE recipient_account_id = ? AND template = 'reminder_adjusted'", (patient.get("/api/auth/me").json()["account"]["id"],)).fetchall()
        assert len(msgs) == 1 and "仅移动提醒" in msgs[0]["body"]
        audit = conn.execute("SELECT * FROM audit_logs WHERE action = 'followup.reminder_adjusted'").fetchone()
        assert audit is not None and json.loads(audit["before_json"])["adjust_count"] == 0 and json.loads(audit["after_json"])["adjust_count"] == 1
    finally:
        conn.close()

    # 第三次忘记：复用同一跟进、不再次调整
    r = _fb(patient, i3["id"], "not_completed", ["forgot"], "第三次忘记。")
    assert r.status_code == 201
    fs = _db_followups(pid)
    assert len([x for x in fs if x["trigger_code"] == "T-02"]) == 1
    same = next(x for x in fs if x["trigger_code"] == "T-02")
    assert same["id"] == f["id"] and same["adjust_count"] == 1
    conn = db.connect(config.db_path())
    try:
        outcomes = [r["outcome"] for r in conn.execute("SELECT outcome FROM trigger_logs WHERE rule_code = 'T-02' ORDER BY id")]
        assert outcomes.count("created") == 1 and "reused" in outcomes
    finally:
        conn.close()

    # 解决后 24h 冷却：再次触发被抑制并留痕
    r = med.post(f"/api/medical/followups/{f['id']}/resolve", json={"note": "已电话沟通并确认提醒调整", "manual_confirmed": True})
    assert r.status_code == 200, r.text
    fb3 = patient.get("/api/patient/plan").json()["today_instances"][2]["feedback"]
    fid3 = fb3["id"]
    r = patient.put(f"/api/patient/feedback/{fid3}", json={"feedback_state": "not_completed", "tags": ["forgot"], "note": "第三次忘记（补充说明）。", "reporter": "self", "reason": "补充说明"})
    assert r.status_code == 200, r.text
    fs = _db_followups(pid)
    t02 = [x for x in fs if x["trigger_code"] == "T-02"]
    assert len(t02) == 1 and t02[0]["status"] == "resolved"
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM trigger_logs WHERE rule_code = 'T-02' AND outcome = 'suppressed_cooldown'").fetchone()["n"] >= 1
    finally:
        conn.close()

    # 管理员把冷却改为 0（配置新版本）；再次评估 → 冷却后可新建并关联前序已解决跟进
    cfg = admin.get("/api/admin/config").json()["current"]["config"]
    cfg["rules"]["cooldown_hours"] = 0
    cfg["rules"]["T-02"]["threshold"] = 2
    r = admin.put("/api/admin/config", json={"config": cfg, "note": "端到端配置：冷却改为 0"})
    assert r.status_code == 200, r.text
    assert r.json()["current"]["version_no"] == 2
    fb3b = patient.get("/api/patient/plan").json()["today_instances"][2]["feedback"]
    r = patient.put(f"/api/patient/feedback/{fid3}", json={"feedback_state": "not_completed", "tags": ["forgot"], "note": "第三次忘记（冷却后重新触发）。", "reporter": "self", "reason": "再次补充"})
    assert r.status_code == 200, r.text
    t02 = [x for x in _db_followups(pid) if x["trigger_code"] == "T-02"]
    assert len(t02) == 2
    newest = t02[-1]
    assert newest["id"] != f["id"] and newest["reopens_followup_id"] == f["id"] and newest["config_version"] == 2

    # 同一问题键活动跟进唯一：数据库部分唯一索引拒绝重复 active
    conn = db.connect(config.db_path())
    try:
        try:
            conn.execute(
                "INSERT INTO followups(patient_id, trigger_code, problem_key, priority, title, reason, status, created_at, updated_at) VALUES (?, 'T-02', ?, 'normal', 'x', 'x', 'open', ?, ?)",
                (pid, newest["problem_key"], timeutil.now_iso(), timeutil.now_iso()),
            )
            raise AssertionError("duplicate active should fail")
        except Exception as exc:
            assert "UNIQUE" in str(exc)
    finally:
        conn.close()


def test_t03_unclear_t04_time_t06_ambiguous_triggers_and_threshold_config(app):
    # T-03 / T-04 触发（同患者；T-04 两次时间不合适）
    s, plan, pp = _active_plan(app)
    med, patient, pid, admin = s["med_b"], s["patient"], s["pid"], s["admin"]
    _set_prefs(patient, allowed_start="08:00", allowed_end="21:00", daily_limit=10, min_interval_minutes=15, quiet_start="22:00", quiet_end="07:00")
    i1, i2, i3 = pp["today_instances"]
    r = _fb(patient, i1["id"], "partial", ["unclear"], "看不懂第二步怎么做。")
    assert r.status_code == 201
    fs = [x for x in _db_followups(pid) if x["trigger_code"] == "T-03"]
    assert len(fs) == 1 and fs[0]["status"] == "open" and fs[0]["priority"] == "normal"
    f3 = fs[0]
    detail = med.get(f"/api/medical/followups/{f3['id']}").json()["followup"]
    assert detail["events"][0]["event_type"] == "created"
    # T-04 阈值 2
    assert _fb(patient, i2["id"], "not_completed", ["time_unsuitable"], "上午时间不合适。").status_code == 201
    assert not [x for x in _db_followups(pid) if x["trigger_code"] == "T-04"]
    assert _fb(patient, i3["id"], "not_completed", ["time_unsuitable"], "下午时间也不合适。").status_code == 201
    f4s = [x for x in _db_followups(pid) if x["trigger_code"] == "T-04"]
    assert len(f4s) == 1
    f4 = f4s[0]
    assert f4["problem_key"] == f"T-04:patient:{pid}:task:{i3['plan_task_id']}"
    assert f4["status"] in ("in_progress", "pending_confirmation")
    assert f4["adjust_count"] in (0, 1)

    # 管理员修改阈值：把 T-03 阈值改为 2 后，一次不理解不再触发
    cfg = admin.get("/api/admin/config").json()["current"]["config"]
    cfg["rules"]["T-03"]["threshold"] = 2
    r = admin.put("/api/admin/config", json={"config": cfg, "note": "阈值演示调整：T-03 改为 2"})
    assert r.status_code == 200, r.text
    assert r.json()["current"]["version_no"] == 2 and r.json()["current"]["config"]["rules"]["T-03"]["threshold"] == 2
    assert admin.get("/api/admin/config").json()["history"][0]["version_no"] == 2

    # 新患者仅一次 unclear → 不触发 T-03（阈值 2）
    admin2, _ = admin_client(app)
    approve_new_account(app, admin2, role="medical", username="med_rules2", password="Medical@123", display_name="规则医生2", title="医生")
    reg, _ = approve_new_account(app, admin2, username="pat_rules2", display_name="规则家属2", patient_name="规则测试患者2")
    p2, _ = login_client(app, "pat_rules2", "Patient@123")
    from backend.tests.test_plans import PROFILE
    assert p2.put("/api/patient/profile", json={**PROFILE, "name": "规则测试患者2"}).status_code == 200
    m2, _ = login_client(app, "med_rules2", "Medical@123")
    pid2 = reg["patient_id"]
    a = m2.post(f"/api/medical/patients/{pid2}/assessments", json={"assessed_at": timeutil.to_iso(timeutil.utcnow() - timedelta(hours=1)), "source": "评估", "health_summary": "健康概况", "functional_status": "功能", "rehab_goals": "目标", "precautions": "注意", "notes": ""})
    assert a.status_code == 201, a.text
    ref = m2.post(f"/api/medical/patients/{pid2}/reference-plans", json={"title": "参考方案", "source": "来源", "target_goals": "目标", "activities": "活动", "frequency": "每日1次", "duration": "10分钟", "intensity": "低", "precautions": "注意"})
    assert ref.status_code == 201, ref.text
    d = dates()
    p2plan = m2.post(f"/api/medical/patients/{pid2}/plans", json=plan_payload(d)).json()["plan"]
    m2.post(f"/api/medical/plans/{p2plan['id']}/submit")
    assert m2.post(f"/api/medical/plans/{p2plan['id']}/approve", json={"comment": "ok", "confirm_self_review": True}).status_code == 200
    inst2 = p2.get("/api/patient/plan").json()["today_instances"][0]
    assert _fb(p2, inst2["id"], "partial", ["unclear"], "第一次不理解。").status_code == 201
    assert [x for x in _db_followups(pid2) if x["trigger_code"] == "T-03"] == []
    # 第二次 unclear → 达到阈值 2，触发并记录新配置版本 2
    assert _fb(p2, p2.get("/api/patient/plan").json()["today_instances"][1]["id"], "partial", ["unclear"], "第二次不理解。").status_code == 201
    f3b = [x for x in _db_followups(pid2) if x["trigger_code"] == "T-03"]
    assert len(f3b) == 1 and f3b[0]["config_version"] == 2


def test_t06_ambiguous_reason_triggers_manual_review(app):
    s, plan, pp = _active_plan(app)
    med, patient, pid = s["med_b"], s["patient"], s["pid"]
    i1, i2, i3 = pp["today_instances"]
    # 部分完成/未完成但没有任何原因标签（或仅“其他”）→ 2 次触发 T-06
    assert _fb(patient, i1["id"], "partial", [], "").status_code == 201
    assert not [x for x in _db_followups(pid) if x["trigger_code"] == "T-06"]
    assert _fb(patient, i2["id"], "not_completed", ["other"], "就是没做完。").status_code == 201
    f6 = [x for x in _db_followups(pid) if x["trigger_code"] == "T-06"]
    assert len(f6) == 1
    assert f6[0]["status"] == "open" and f6[0]["priority"] == "normal"
    assert f6[0]["problem_key"] == f"T-06:patient:{pid}:task:{i2['plan_task_id']}"
    assert "不自动贴" not in f6[0]["reason"]  # 说明中明确不自动贴不依从标签的重点在规则与审计
    assert _fb(patient, i3["id"], "partial", ["forgot"], "忘记了一部分。").status_code == 201
    # 明确原因标签的不计入 T-06；T-02 计数 1 也不触发
    assert len([x for x in _db_followups(pid) if x["trigger_code"] == "T-06"]) == 1
    assert not [x for x in _db_followups(pid) if x["trigger_code"] == "T-02"]


def test_followup_state_machine_timeline_and_messages(app):
    s, plan, pp = _active_plan(app)
    med1, med2, patient, pid = s["med_a"], s["med_b"], s["patient"], s["pid"]
    i1, i2, _ = pp["today_instances"]
    assert _fb(patient, i1["id"], "partial", ["unclear"], "不理解动作。").status_code == 201
    f = [x for x in _db_followups(pid) if x["trigger_code"] == "T-03"][0]
    fid = f["id"]
    # 非法：解决需人工确认；取消需原因；尚未开始的已解决状态等
    r = med1.post(f"/api/medical/followups/{fid}/resolve", json={"note": "已讲解", "manual_confirmed": False})
    assert r.status_code == 422 and r.json()["error"]["code"] == "RESOLUTION_CONFIRMATION_REQUIRED"
    r = med1.post(f"/api/medical/followups/{fid}/cancel", json={"reason": " "})
    assert r.status_code == 422 and r.json()["error"]["code"] == "FOLLOWUP_REASON_REQUIRED"
    r = med1.post(f"/api/medical/followups/{fid}/reopen", json={"reason": "未解决前不能重开"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "INVALID_FOLLOWUP_STATUS"
    # open → in_progress（共享池：任意医护）
    r = med1.post(f"/api/medical/followups/{fid}/start")
    assert r.status_code == 200 and r.json()["followup"]["status"] == "in_progress"
    assert r.json()["followup"]["handled_by_account_id"] is not None
    # in_progress → pending_confirmation（必须原因）
    r = med2.post(f"/api/medical/followups/{fid}/pending-confirmation", json={"reason": "需要家属确认理解"})
    assert r.status_code == 200 and r.json()["followup"]["status"] == "pending_confirmation"
    # resolve
    r = med2.post(f"/api/medical/followups/{fid}/resolve", json={"note": "已电话讲解并让家属复述，确认理解", "manual_confirmed": True})
    assert r.status_code == 200, r.text
    d = r.json()["followup"]
    assert d["status"] == "resolved" and d["resolution_note"].startswith("已电话讲解") and d["resolved_by_account_id"] is not None and d["resolved_at"]
    types = [e["event_type"] for e in d["events"]]
    assert types.count("created") == 1 and "status_changed" in types and "reopened" not in types
    assert any(e["to_status"] == "resolved" for e in d["events"])
    # 再次操作非法
    assert med1.post(f"/api/medical/followups/{fid}/start").status_code == 409
    assert med1.post(f"/api/medical/followups/{fid}/cancel", json={"reason": "已解决"}).status_code == 409
    # resolved → in_progress 重开（必须原因）→ cancelled（必须原因）
    assert med1.post(f"/api/medical/followups/{fid}/reopen", json={"reason": " "}).status_code == 422
    r = med1.post(f"/api/medical/followups/{fid}/reopen", json={"reason": "患者再次表示不理解"})
    assert r.status_code == 200, r.text
    d = r.json()["followup"]
    assert d["status"] == "in_progress" and d["resolved_at"] is None and d["resolution_note"] is None
    r = med1.post(f"/api/medical/followups/{fid}/cancel", json={"reason": "患者已自行掌握，无需继续跟进"})
    assert r.status_code == 200 and r.json()["followup"]["status"] == "cancelled"
    d = med1.get(f"/api/medical/followups/{fid}").json()["followup"]
    assert d["status"] == "cancelled" and d["resolution_note"].startswith("患者已自行掌握")
    assert [e["event_type"] for e in d["events"]].count("reopened") == 1
    # 审计与只追加事件
    conn = db.connect(config.db_path())
    try:
        actions = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'followup.%' ORDER BY id")]
        for needed in ("followup.created", "followup.started", "followup.pending_confirmation", "followup.resolved", "followup.reopened", "followup.cancelled"):
            assert needed in actions, needed
        try:
            conn.execute("UPDATE followup_events SET summary = '篡改' WHERE followup_id = ?", (fid,))
            raise AssertionError("events update should fail")
        except Exception as exc:
            assert "append-only" in str(exc)
    finally:
        conn.close()

    # 站内消息：医护收到新跟进消息；未读/已读；患者消息（若有）仅本人可见
    mm = med1.get("/api/medical/messages").json()
    assert mm["unread_count"] >= 1 and any(m["template"] == "followup_assigned" and str(fid) in (m["link"] or "") for m in mm["messages"])
    mid = next(m["id"] for m in mm["messages"] if m["template"] == "followup_assigned" and str(fid) in (m["link"] or ""))
    assert med1.post(f"/api/medical/messages/{mid}/read").json()["message"]["is_read"] is True
    # 患者不能读取医护消息接口 / 其他患者消息
    assert patient.get("/api/medical/messages").status_code == 403
    admin2, _ = admin_client(app)
    approve_new_account(app, admin2, username="pat_msg_other", display_name="他人", patient_name="其他消息患者")
    other, _ = login_client(app, "pat_msg_other", "Patient@123")
    pm = patient.get("/api/patient/messages").json()
    if pm["messages"]:
        first_id = pm["messages"][0]["id"]
        assert other.post(f"/api/patient/messages/{first_id}/read").status_code == 404
    assert other.get("/api/medical/messages").status_code == 403
    assert admin2.get("/api/patient/messages").status_code == 403


def test_t05_patrol_no_feedback_verification_once_and_not_marked_not_completed(app):
    s, plan, pp = _active_plan(app)
    med, patient, pid = s["med_b"], s["patient"], s["pid"]
    # 让自动核实消息可在当前时间发送：放宽允许时段、避开免打扰、min interval 1、上限 10
    now_local = timeutil.utcnow().astimezone(timeutil.SHANGHAI)
    quiet_start = (now_local + timedelta(hours=2)).strftime("%H:%M")
    quiet_end = (now_local + timedelta(hours=3)).strftime("%H:%M")
    _set_prefs(patient, allow_reminders=True, allowed_start="00:00", allowed_end="23:59", daily_limit=10, min_interval_minutes=15, quiet_start=quiet_start, quiet_end=quiet_end)
    # 将两条待执行任务改到昨天（到期 + 已超 24h 宽限），模拟无反馈
    conn = db.connect(config.db_path())
    try:
        ids = [r["id"] for r in conn.execute("SELECT id FROM task_instances WHERE plan_version_id = ? AND scheduled_date = ? ORDER BY id LIMIT 2", (plan["id"], now_local.date().isoformat())).fetchall()]
        yday = (now_local.date() - timedelta(days=2)).isoformat()
        for iid in ids:
            old = conn.execute("SELECT scheduled_time FROM task_instances WHERE id = ?", (iid,)).fetchone()["scheduled_time"]
            dt = timeutil.parse_iso(f"{yday}T{old}:00+08:00").astimezone(timeutil.utcnow().tzinfo).isoformat()
            conn.execute("UPDATE task_instances SET scheduled_date = ?, scheduled_at = ?, reminder_at = ? WHERE id = ?", (yday, dt, dt, iid))
    finally:
        conn.close()
    r = med.post("/api/medical/patrol")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["checked"] >= 2 and body["created"] >= 2
    fs = [x for x in _db_followups(pid) if x["trigger_code"] == "T-05"]
    assert len(fs) >= 2
    sent_any = 0
    for f in fs:
        assert f["status"] == "open" and f["priority"] == "normal" and f["dedupe_key"].startswith("T-05:occurrence:")
        assert "不判定" in f["reason"]
    # 任务仍为 pending（未填写反馈），绝不写未完成
    conn = db.connect(config.db_path())
    try:
        for f in fs:
            inst = conn.execute("SELECT * FROM task_instances WHERE id = ?", (f["task_instance_id"],)).fetchone()
            assert inst["status"] == "pending"
            assert conn.execute("SELECT COUNT(*) AS n FROM task_feedback WHERE task_instance_id = ?", (inst["id"],)).fetchone()["n"] == 0
            sent = conn.execute("SELECT COUNT(*) AS n FROM messages WHERE recipient_account_id = (SELECT account_id FROM patients WHERE id = ?) AND template = 'verification' AND dedupe_key = ?", (pid, f"followup:{f['id']}:verification")).fetchone()["n"]
            suppressed = conn.execute("SELECT COUNT(*) AS n FROM followup_events WHERE followup_id = ? AND event_type = 'message_suppressed'", (f["id"],)).fetchone()["n"]
            # 同一轮巡检发送多条核实消息时，受最小间隔约束：至少一条要发出，其余可为“已抑制”事件
            assert sent == 1 or (suppressed == 1 and sent == 0)
            sent_any += sent
    finally:
        conn.close()
    assert sent_any >= 1
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM messages WHERE auto_reminder = 1 AND template = 'verification'").fetchone()["n"] >= 1
    finally:
        conn.close()
    # 再次巡检：不重复建跟进/不重复发核实消息（只发一次）
    r2 = med.post("/api/medical/patrol").json()
    assert r2["created"] == 0 and r2["skipped"] >= len(fs)
    assert len([x for x in _db_followups(pid) if x["trigger_code"] == "T-05"]) == len(fs)
    # 补录反馈后：不自动关闭核实跟进；证据追加到该跟进（如后续更正触发）且仍需人工处理
    inst0 = _db_followups(pid)[-1]["task_instance_id"]
    r = med.post(f"/api/medical/task-instances/{inst0}/feedback", json={"feedback_state": "completed", "tags": [], "note": "电话确认已完成，补录。", "reason": "电话随访补录"})
    assert r.status_code == 201, r.text
    conn = db.connect(config.db_path())
    try:
        f = conn.execute("SELECT * FROM followups WHERE trigger_code = 'T-05' AND task_instance_id = ?", (inst0,)).fetchone()
        assert f["status"] == "open"
        assert conn.execute("SELECT status FROM task_instances WHERE id = ?", (inst0,)).fetchone()["status"] == "completed"
    finally:
        conn.close()
    # 关闭提醒后，另一条无反馈仍生成跟进但不发核实消息（偏好约束）
    _set_prefs(patient, allow_reminders=False)
    conn = db.connect(config.db_path())
    try:
        ids = [r["id"] for r in conn.execute("SELECT id FROM task_instances WHERE plan_version_id = ? AND status = 'pending' AND scheduled_date >= ? AND NOT EXISTS (SELECT 1 FROM task_feedback f WHERE f.task_instance_id = task_instances.id) ORDER BY id LIMIT 1", (plan["id"], now_local.date().isoformat())).fetchall()]
        yday = (now_local.date() - timedelta(days=3)).isoformat()
        iid = ids[0]
        old = conn.execute("SELECT scheduled_time FROM task_instances WHERE id = ?", (iid,)).fetchone()["scheduled_time"]
        dt = timeutil.parse_iso(f"{yday}T{old}:00+08:00").astimezone(timeutil.utcnow().tzinfo).isoformat()
        conn.execute("UPDATE task_instances SET scheduled_date = ?, scheduled_at = ?, reminder_at = ? WHERE id = ?", (yday, dt, dt, iid))
    finally:
        conn.close()
    r3 = med.post("/api/medical/patrol").json()
    assert r3["created"] >= 1
    conn = db.connect(config.db_path())
    try:
        latest = conn.execute("SELECT * FROM followups WHERE trigger_code = 'T-05' ORDER BY id DESC LIMIT 1").fetchone()
        assert latest is not None and latest["task_instance_id"] == iid
        assert conn.execute("SELECT COUNT(*) AS n FROM messages WHERE dedupe_key = ?", (f"followup:{latest['id']}:verification",)).fetchone()["n"] == 0
        ev = conn.execute("SELECT event_type FROM followup_events WHERE followup_id = ? ORDER BY id", (latest["id"],)).fetchall()
        assert "message_suppressed" in [e["event_type"] for e in ev]
    finally:
        conn.close()


def test_admin_config_versions_validation_and_audit(app):
    s = _setup(app)
    admin, med, patient = s["admin"], s["med_a"], s["patient"]
    r = admin.get("/api/admin/config")
    assert r.status_code == 200
    data = r.json()
    assert data["current"]["version_no"] == 1
    assert data["current"]["config"]["rules"]["T-02"]["threshold"] == 2 and data["current"]["config"]["rules"]["cooldown_hours"] == 24
    # 权限
    assert med.get("/api/admin/config").status_code == 403
    assert patient.get("/api/admin/config").status_code == 403
    assert TestClient(app).get("/api/admin/config").status_code == 401
    # 非法配置
    bad = data["current"]["config"]
    bad["rules"]["T-02"]["threshold"] = 0
    r = admin.put("/api/admin/config", json={"config": bad, "note": "非法阈值"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_CONFIG"
    bad["rules"]["T-02"]["threshold"] = 2
    bad["rules"]["cooldown_hours"] = 999
    assert admin.put("/api/admin/config", json={"config": bad, "note": "非法冷却"}).status_code == 422
    # 合法新版本：修改消息模板与规则，保留旧版本
    good = data["current"]["config"]
    good["rules"]["T-02"]["threshold"] = 3
    good["rules"]["cooldown_hours"] = 12
    good["message_templates"]["verification"]["title"] = "请补填任务反馈"
    r = admin.put("/api/admin/config", json={"config": good, "note": "管理员演示：T-02 阈值 3、冷却 12h"})
    assert r.status_code == 200, r.text
    cur = r.json()["current"]
    assert cur["version_no"] == 2 and cur["config"]["rules"]["T-02"]["threshold"] == 3
    assert cur["config"]["message_templates"]["verification"]["title"] == "请补填任务反馈"
    hist = admin.get("/api/admin/config").json()
    assert len(hist["history"]) == 2 and hist["history"][1]["config"]["rules"]["T-02"]["threshold"] == 2
    # 历史配置不被新修改影响；审计记录且管理员审计可见
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT * FROM audit_logs WHERE action = 'admin.config.updated' ORDER BY id DESC LIMIT 1").fetchone()
        assert row is not None and json.loads(row["before_json"])["version_no"] == 1 and json.loads(row["after_json"])["version_no"] == 2
        assert row["actor_role"] == "admin" and "T-02 阈值" in row["reason"]
        old = json.loads(conn.execute("SELECT config_json FROM config_versions WHERE version_no = 1").fetchone()["config_json"])
        assert old["rules"]["T-02"]["threshold"] == 2
    finally:
        conn.close()
    audit = admin.get("/api/admin/audit").json()["items"]
    assert any(i["action"] == "admin.config.updated" for i in audit)
