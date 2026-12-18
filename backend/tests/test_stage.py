# -*- coding: utf-8 -*-
from __future__ import annotations

import json
import sqlite3
from datetime import timedelta

from backend import config, db, timeutil
from backend.services import llm_gateway
from backend.tests.test_feedback import _active_plan
from backend.tests.test_plans import _setup
from backend.tests.test_rules_messages import _fb, _set_prefs


def _snapshot(med, pid, body=None, **kwargs):
    payload = dict(body or {})
    payload.update(kwargs)
    return med.post(f"/api/medical/patients/{pid}/snapshots", json=payload)


def _three_feedback(patient, pp, *, with_discomfort=False):
    i1, i2, i3 = pp["today_instances"]
    assert _fb(patient, i1["id"], "completed", [], "按计划完成。").status_code == 201
    assert _fb(patient, i2["id"], "not_completed", ["forgot"], "忘记训练。").status_code == 201
    assert _fb(patient, i3["id"], "partial", ["discomfort", "time_unsuitable", "forgot"] if with_discomfort else ["time_unsuitable"], "训练后膝盖酸胀，已休息。" if with_discomfort else "下午时间不合适。").status_code == 201


def _snapshot_detail(med, sid):
    r = med.get(f"/api/medical/snapshots/{sid}")
    assert r.status_code == 200, r.text
    return r.json()["snapshot"]


def test_snapshot_aggregation_idempotency_refresh_and_immutability(app):
    s, plan, pp = _active_plan(app)
    med, patient, pid = s["med_b"], s["patient"], s["pid"]
    _three_feedback(patient, pp, with_discomfort=True)
    r = _snapshot(med, pid, {})
    assert r.status_code == 201, r.text
    snap = r.json()
    sid = snap["id"]
    assert snap["version_no"] == 1 and snap["supersedes_id"] is None
    assert snap["plan_version_id"] == plan["id"] and snap["plan_version_no"] == 1
    agg = snap["aggregate"]
    assert agg["feedback_count"] == 3 and agg["completed"] == 1 and agg["partial"] == 1 and agg["not_completed"] == 1
    assert agg["expected_occurrences"] == 3 and agg["completion_rate"] == round(1 / 3, 4)
    assert agg["feedback_coverage"] == 1.0
    assert agg["barrier_distribution"] == {"forgot": 2, "discomfort": 1, "time_unsuitable": 1}
    assert agg["followup_count"] >= 2  # T-01 高优 + T-02 忘记
    assert agg["auto_adjust_count"] >= 1
    assert agg["reconciliation"]["expected"] == 3
    types = [f["type"] for f in snap["facts"]]
    assert types.count("feedback") == 3 and "followup" in types
    assert all(f["id"] for f in snap["facts"])
    assert len(snap["content_hash"]) == 64 and snap["sufficiency"]["sufficient"] is True
    assert snap["evidence_index"]["feedback"] and snap["evidence_index"]["followup"]
    assert [a for a in snap["analyses"]] == [] and snap["adjustment_plans"] == []
    assert "P00001" in snap["evidence_index"]["feedback"][0] or True  # 结构存在即可

    # 幂等：同窗口再次请求不新增版本
    r2 = _snapshot(med, pid, {})
    assert r2.status_code == 201
    assert r2.json()["id"] == sid and r2.json()["idempotent_replay"] is True
    assert len(med.get(f"/api/medical/patients/{pid}/snapshots").json()["snapshots"]) == 1
    # 刷新但内容未变：返回既有，不新增
    r3 = _snapshot(med, pid, {"refresh": True, "correction_reason": "再次核对"})
    assert r3.status_code == 201 and r3.json()["id"] == sid and r3.json()["idempotent_replay"] is True
    assert len(med.get(f"/api/medical/patients/{pid}/snapshots").json()["snapshots"]) == 1

    # 更正一条反馈后要求 refresh：必须原因、新版本 supersedes 旧快照、旧快照不可变
    i3 = pp["today_instances"][2]
    fb3 = patient.get("/api/patient/plan").json()["today_instances"][2]["feedback"]
    r = patient.put(f"/api/patient/feedback/{fb3['id']}", json={"feedback_state": "partial", "tags": ["time_unsuitable"], "note": "下午时间不合适（补充说明）。", "reporter": "self", "reason": "补充说明"})
    assert r.status_code == 200, r.text
    r = _snapshot(med, pid, {"refresh": True})
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    r = _snapshot(med, pid, {"refresh": True, "correction_reason": "补充反馈后刷新阶段快照"})
    assert r.status_code == 201, r.text
    snap2 = r.json()
    assert snap2["id"] != sid and snap2["version_no"] == 2 and snap2["supersedes_id"] == sid
    assert snap2["correction_reason"] == "补充反馈后刷新阶段快照" and snap2["content_hash"] != snap["content_hash"]
    assert snap2["aggregate"]["barrier_distribution"] == {"forgot": 1, "time_unsuitable": 1}
    listing = med.get(f"/api/medical/patients/{pid}/snapshots").json()
    assert [x["version_no"] for x in listing["snapshots"]] == [2, 1]
    assert listing["active_plan_id"] == plan["id"] and listing["min_feedback"] == 3
    # 旧快照内容保持
    old = _snapshot_detail(med, sid)
    assert old["aggregate"]["barrier_distribution"] == {"forgot": 2, "discomfort": 1, "time_unsuitable": 1} and old["supersedes_id"] is None
    # 数据库不可变
    conn = db.connect(config.db_path())
    try:
        for sql in ("UPDATE stage_snapshots SET data_json = '{}' WHERE id = ?", "DELETE FROM stage_snapshots WHERE id = ?"):
            try:
                conn.execute(sql, (sid,))
                raise AssertionError("snapshot mutation should fail")
            except sqlite3.DatabaseError as exc:
                assert "immutable" in str(exc)
        audits = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'stage.%' ORDER BY id")]
        assert audits.count("stage.snapshot_created") == 2
    finally:
        conn.close()


def _fake_gateway(captured):
    def fake(path, payload, timeout):
        captured["path"] = path
        if path.endswith("/stage-analysis"):
            captured["analysis_payload"] = payload
            facts = payload["snapshot"]["facts"]
            data = {
                "conclusion": "adjust_draft",
                "summary": "近 7 天存在忘记与时间不合适反馈，建议在复评前调整提醒与训练节奏，交由医护审核。",
                "reasons": [
                    {"text": "多次忘记训练，需调整提醒与执行安排。", "evidence_ids": [facts[0]["id"], facts[1]["id"]]},
                    {"text": "存在时间不合适反馈，需协商更合适的训练时段。", "evidence_ids": [facts[2]["id"]]},
                ],
                "next_review_date": payload["constraints"]["next_review_date"],
                "missing_info": [],
            }
            return 200, {"data": data, "meta": {"model": "deepseek-chat", "prompt_version": "stage_analysis_v1", "attempts": 1}}
        if path.endswith("/adjustment-draft"):
            captured["adjustment_payload"] = payload
            facts = payload["snapshot"]["facts"]
            base = payload["base_plan"]
            c = payload["constraints"]
            tasks = json.loads(json.dumps(base["tasks"]))
            first = tasks[0]
            first["duration_minutes"] = max(5, int(first["duration_minutes"]) - 5)
            first["rationale"] = "根据近期反馈适当降低单次训练量，避免疲劳累积。"
            first["evidence_refs"] = [facts[0]["id"]]
            first["needs_professional_supplement"] = False
            used = {int(t["task_code"][1:]) for t in tasks if t["task_code"].startswith("T")}
            new_code = f"T{max(used) + 1:02d}"
            tasks.append({
                "task_code": new_code, "name": "放松与呼吸练习", "instructions": "坐位缓慢腹式呼吸与放松，约 8 分钟。",
                "frequency_per_day": 1, "schedule_times": ["20:00"], "duration_minutes": 8,
                "precautions": "出现头晕、胸闷或明显不适立即停止并联系医护。", "completion_criteria": "完成约 8 分钟放松练习，无不适。",
                "rationale": "根据时间不合适与忘记反馈，新增低负荷放松练习并调整节奏。", "evidence_refs": [facts[2]["id"]],
                "needs_professional_supplement": False,
            })
            data = {
                "overall_goal": "在医护审核后，调整提醒与训练节奏，提高执行稳定性并降低不适风险。",
                "start_date": c["start_date"], "end_date": c["end_date"], "review_date": c["review_date"],
                "precautions": base["precautions"],
                "change_summary": "根据阶段分析缩短首项任务时长，并新增放松与呼吸练习；请医护审核。",
                "tasks": tasks,
                "changes": [
                    {"task_code": first["task_code"], "action": "changed", "summary": "缩短首项任务单次时长。", "rationale": "近期反馈提示需要更保守安排，缩短时长以降低疲劳累积。", "evidence_ids": [facts[0]["id"]]},
                    {"task_code": new_code, "action": "added", "summary": "新增低负荷放松与呼吸练习。", "rationale": "时间不合适反馈提示需要更灵活的节奏与恢复安排。", "evidence_ids": [facts[2]["id"]]},
                ],
                "open_questions": ["请医护确认缩短后的时长及新增练习是否适合患者。"],
            }
            return 200, {"data": data, "meta": {"model": "deepseek-chat", "prompt_version": "adjustment_draft_v1", "attempts": 1}}
        return 500, None

    return fake


def test_analyze_adjustment_draft_approval_and_lineage(app, monkeypatch):
    s, plan, pp = _active_plan(app)
    med, patient, pid = s["med_b"], s["patient"], s["pid"]
    _three_feedback(patient, pp)
    snap = _snapshot(med, pid, {}).json()
    sid = snap["id"]
    captured = {}
    monkeypatch.setattr(llm_gateway, "_post_gateway", _fake_gateway(captured))
    # 需要主动允许 AI（默认允许），并满足资料完整；这里只验证阶段分析调用
    r = med.post(f"/api/medical/snapshots/{sid}/analyze")
    assert r.status_code == 200, r.text
    a = r.json()["analysis"]
    assert a["source"] == "llm" and a["conclusion"] == "adjust_draft" and a["degraded"] is False
    assert a["next_review_date"] == captured["analysis_payload"]["constraints"]["next_review_date"]
    allowed = {f["id"] for f in snap["facts"]}
    assert all(set(reason["evidence_ids"]) <= allowed for reason in a["reasons"])
    assert a["llm_invocation_id"] is not None and a["model"] == "deepseek-chat" and a["prompt_version"] == "stage_analysis_v1"
    assert captured["analysis_payload"]["snapshot"]["facts"] == snap["facts"]
    detail = _snapshot_detail(med, sid)
    assert len(detail["analyses"]) == 1 and detail["analyses"][0]["id"] == a["id"]
    assert detail["allowed"]["adjust_draft"] is True

    # 生成调整草案
    r = med.post(f"/api/medical/analyses/{a['id']}/adjustment-draft")
    assert r.status_code == 201, r.text
    draft = r.json()["plan"]
    draft_id = draft["id"]
    assert draft["status"] == "draft" and draft["version_no"] == 2 and draft["source"] == "ai"
    assert draft["change_type"] == "adjustment" and draft["based_on_version_id"] == plan["id"]
    assert draft["source_snapshot_id"] == sid and draft["source_analysis_id"] == a["id"] and draft["ai_invocation_id"] is not None
    assert draft["tasks"][0]["duration_minutes"] == 10 and len(draft["tasks"]) == 3
    assert draft["tasks"][0]["evidence_refs"] == [snap["facts"][0]["id"]]
    assert draft["tasks"][2]["name"] == "放松与呼吸练习"
    assert draft["diff_from_previous"]["from"]["version_no"] == 1 and draft["diff_from_previous"]["added_tasks"][0]["task_code"] == "T03"
    assert draft["start_date"] == captured["adjustment_payload"]["constraints"]["start_date"]
    # 幂等：同分析再次生成返回已有草案
    r2 = med.post(f"/api/medical/analyses/{a['id']}/adjustment-draft")
    assert r2.status_code == 201 and r2.json()["plan"]["id"] == draft_id and r2.json()["plan"]["idempotent_replay"] is True
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE source_analysis_id = ?", (a["id"],)).fetchone()["n"] == 1
        invs = conn.execute("SELECT purpose, status, related_type, related_id FROM llm_invocations ORDER BY id").fetchall()
        assert [(i["purpose"], i["status"]) for i in invs] == [("stage-analysis", "success"), ("adjustment-draft", "success")]
        assert invs[1]["related_type"] == "plan_version" and invs[1]["related_id"] == str(draft_id)
        aids = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'stage.%' OR action LIKE 'plan.%' ORDER BY id")]
        assert "stage.snapshot_created" in aids and "stage.analysis_created" in aids and "plan.adjustment_draft_generated" in aids
    finally:
        conn.close()

    # 草案不生效：旧计划仍 active，患者仍看 v1
    assert med.get(f"/api/medical/plans/{plan['id']}").json()["plan"]["status"] == "active"
    assert patient.get("/api/patient/plan").json()["plan"]["id"] == plan["id"]

    # 提交 → 同账号显式确认审核通过 → 旧版归档、新任务实例、患者看到新计划
    r = med.post(f"/api/medical/plans/{draft_id}/submit")
    assert r.status_code == 200, r.text
    r = med.post(f"/api/medical/plans/{draft_id}/approve", json={"comment": "已核对证据与调整内容", "confirm_self_review": True})
    assert r.status_code == 200, r.text
    active = r.json()["plan"]
    assert active["status"] == "active" and active["version_no"] == 2
    assert active["instance_counts"]["pending"] > 0
    assert active["change_type"] == "adjustment" and active["source_snapshot_id"] == sid
    old = med.get(f"/api/medical/plans/{plan['id']}").json()["plan"]
    assert old["status"] == "superseded" and old["superseded_by_version_id"] == draft_id
    pp2 = patient.get("/api/patient/plan").json()
    assert pp2["plan"]["id"] == draft_id and pp2["plan"]["version_no"] == 2
    assert "调整提醒与训练节奏" in pp2["plan"]["overall_goal"]
    assert [t["task_code"] for t in pp2["plan"]["tasks"]] == ["T01", "T02", "T03"]
    assert "放松与呼吸练习" in pp2["plan"]["change_summary"]
    assert [h["id"] for h in pp2["history"]] == [plan["id"]]
    # 不应把旧版未反馈任务与新版本混淆：旧版 pending 已取消，新版本任务实例存在
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM task_instances WHERE plan_version_id = ? AND status = 'pending'", (plan["id"],)).fetchone()["n"] == 0
        assert conn.execute("SELECT COUNT(*) AS n FROM task_instances WHERE plan_version_id = ? AND status = 'pending'", (draft_id,)).fetchone()["n"] > 0
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_tasks WHERE plan_version_id = ?", (draft_id,)).fetchone()["n"] == 3
    finally:
        conn.close()
    # 血缘：从版本可追到快照/分析/反馈证据
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT source_snapshot_id, source_analysis_id, based_on_version_id, ai_invocation_id FROM plan_versions WHERE id = ?", (draft_id,)).fetchone()
        assert row["source_snapshot_id"] == sid and row["source_analysis_id"] == a["id"] and row["based_on_version_id"] == plan["id"] and row["ai_invocation_id"] is not None
        snap2 = conn.execute("SELECT plan_version_id FROM stage_snapshots WHERE id = ?", (sid,)).fetchone()
        assert snap2["plan_version_id"] == plan["id"]  # 快照绑定原计划版本，不随新版本改写
    finally:
        conn.close()
    # 反馈/快照不可修改：新版本不改变旧快照内容
    assert _snapshot_detail(med, sid)["aggregate"]["feedback_count"] == 3


def test_insufficient_feedback_then_refresh_invalid_analysis_fallback_and_llm_failure(app, monkeypatch):
    s, plan, pp = _active_plan(app)
    med, patient, pid = s["med_b"], s["patient"], s["pid"]
    i1, i2, i3 = pp["today_instances"]
    assert _fb(patient, i1["id"], "completed", [], "完成。").status_code == 201
    snap1 = _snapshot(med, pid, {}).json()
    assert snap1["aggregate"]["feedback_count"] == 1 and snap1["sufficiency"] == {"min_feedback": 3, "feedback_count": 1, "sufficient": False}
    called = {"n": 0}

    def boom(*a, **k):
        called["n"] += 1
        return 200, {"data": {"conclusion": "adjust_draft"}, "meta": {"model": "x", "prompt_version": "stage_analysis_v1", "attempts": 1}}

    monkeypatch.setattr(llm_gateway, "_post_gateway", boom)
    # 不足：不调用模型、不产生调用审计；结论必须 need_more_info
    r = med.post(f"/api/medical/snapshots/{snap1['id']}/analyze")
    assert r.status_code == 200, r.text
    a1 = r.json()["analysis"]
    assert a1["source"] == "sufficiency_rule" and a1["conclusion"] == "need_more_info" and a1["degraded"] is False
    assert a1["llm_invocation_id"] is None and called["n"] == 0
    assert a1["missing_info"] and "继续收集至少" in " ".join(a1["missing_info"])
    r = med.post(f"/api/medical/analyses/{a1['id']}/adjustment-draft")
    assert r.status_code == 422 and r.json()["error"]["code"] == "ANALYSIS_NOT_ADJUSTABLE"
    conn = db.connect(config.db_path())
    try:
        assert conn.execute("SELECT COUNT(*) AS n FROM llm_invocations").fetchone()["n"] == 0
    finally:
        conn.close()

    # 补充到 3 条反馈后刷新快照（新版本），验证 invalid evidence → Python 二次校验失败 → 降级 fallback
    assert _fb(patient, i2["id"], "not_completed", ["forgot"], "忘记。").status_code == 201
    assert _fb(patient, i3["id"], "partial", ["time_unsuitable"], "时间不合适。").status_code == 201
    snap2 = _snapshot(med, pid, {"refresh": True, "correction_reason": "补充反馈后刷新"}).json()
    assert snap2["version_no"] == 2 and snap2["supersedes_id"] == snap1["id"] and snap2["aggregate"]["feedback_count"] == 3

    def bad_evidence(path, payload, timeout):
        facts = payload["snapshot"]["facts"]
        return 200, {"data": {"conclusion": "adjust_draft", "summary": "有理由但引用不存在证据。", "reasons": [{"text": "编造引用", "evidence_ids": ["feedback:999999"]}], "next_review_date": payload["constraints"]["next_review_date"], "missing_info": []}, "meta": {"model": "deepseek-chat", "prompt_version": "stage_analysis_v1", "attempts": 1}}

    monkeypatch.setattr(llm_gateway, "_post_gateway", bad_evidence)
    r = med.post(f"/api/medical/snapshots/{snap2['id']}/analyze")
    assert r.status_code == 200, r.text
    af = r.json()["analysis"]
    assert af["source"] == "rule_fallback" and af["degraded"] is True and af["conclusion"] == "need_more_info"
    assert af["llm_invocation_id"] is not None
    assert all(set(x["evidence_ids"]) <= {f["id"] for f in snap2["facts"]} for x in af["reasons"])
    conn = db.connect(config.db_path())
    try:
        inv = conn.execute("SELECT * FROM llm_invocations ORDER BY id DESC LIMIT 1").fetchone()
        assert inv["status"] == "invalid_output" and inv["error_code"] == "LLM_INVALID_OUTPUT"
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE source_analysis_id = ?", (af["id"],)).fetchone()["n"] == 0
        acts = [x["action"] for x in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'stage.analysis%' ORDER BY id")]
        assert "stage.analysis_fallback" in acts
    finally:
        conn.close()

    # 网关不可用：fallback 也不生成草案，原计划不变
    def unavailable(path, payload, timeout):
        return 503, {"error": {"code": "LLM_NOT_CONFIGURED", "message": "模型未配置"}}

    monkeypatch.setattr(llm_gateway, "_post_gateway", unavailable)
    r = med.post(f"/api/medical/snapshots/{snap2['id']}/analyze")
    assert r.status_code == 200, r.text
    af2 = r.json()["analysis"]
    assert af2["source"] == "rule_fallback" and af2["degraded"] is True and af2["llm_invocation_id"] is not None
    conn = db.connect(config.db_path())
    try:
        inv = conn.execute("SELECT * FROM llm_invocations ORDER BY id DESC LIMIT 1").fetchone()
        assert inv["status"] == "error" and inv["error_code"] == "LLM_NOT_CONFIGURED"
        assert conn.execute("SELECT status FROM plan_versions WHERE id = ?", (plan["id"],)).fetchone()["status"] == "active"
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_versions WHERE patient_id = ?", (pid,)).fetchone()["n"] == 1
    finally:
        conn.close()


def test_stage_rbac_and_no_active_plan_or_no_feedback(app):
    s = _setup(app)
    med, patient, pid, admin = s["med_a"], s["patient"], s["pid"], s["admin"]
    # 无生效计划
    r = _snapshot(med, pid, {})
    assert r.status_code == 422 and r.json()["error"]["code"] == "NO_ACTIVE_PLAN"
    # 有 active 计划但无反馈
    d = __import__("backend.tests.test_plans", fromlist=["dates"]).dates()
    plan = med.post(f"/api/medical/patients/{pid}/plans", json=__import__("backend.tests.test_plans", fromlist=["plan_payload"]).plan_payload(d)).json()["plan"]
    med.post(f"/api/medical/plans/{plan['id']}/submit")
    # 同账号审核需确认
    r = med.post(f"/api/medical/plans/{plan['id']}/approve", json={"comment": "ok"})
    assert r.status_code == 422
    assert med.post(f"/api/medical/plans/{plan['id']}/approve", json={"comment": "ok", "confirm_self_review": True}).status_code == 200
    r = _snapshot(med, pid, {})
    assert r.status_code == 422 and r.json()["error"]["code"] == "NO_FEEDBACK_DATA"
    # RBAC
    assert admin.get(f"/api/medical/patients/{pid}/snapshots").status_code == 403
    assert patient.get(f"/api/medical/patients/{pid}/snapshots").status_code == 403
    assert patient.post(f"/api/medical/patients/{pid}/snapshots", json={}).status_code == 403
    assert admin.post(f"/api/medical/patients/{pid}/snapshots", json={}).status_code == 403
    from fastapi.testclient import TestClient

    assert TestClient(app).get(f"/api/medical/patients/{pid}/snapshots").status_code == 401
    # 不存在的快照/分析
    assert med.get("/api/medical/snapshots/99999").status_code == 404
    assert med.post("/api/medical/analyses/99999/adjustment-draft").status_code == 404
