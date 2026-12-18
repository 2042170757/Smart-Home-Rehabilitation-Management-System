# -*- coding: utf-8 -*-
from __future__ import annotations

import sqlite3
from datetime import timedelta

from fastapi.testclient import TestClient

from backend import config, db, timeutil
from backend.tests.conftest import admin_client, approve_new_account, login_client, register_account

PROFILE = {
    "name": "临床测试患者",
    "sex": "male",
    "birth_date": "1970-04-12",
    "contact": "13900002222",
    "address": "示例市临床路 1 号（合成）",
    "emergency_contact": "家属 13900003333",
    "health_summary": "脑卒中后居家康复，右侧肢体活动受限。",
    "rehab_precautions": "训练需家属陪同；出现头晕、胸闷立即停止并联系医护。",
}


def _assessed_at(hours_ago: int = 1) -> str:
    return timeutil.to_iso(timeutil.utcnow() - timedelta(hours=hours_ago))


def assessment_payload(**overrides):
    payload = {
        "assessed_at": _assessed_at(2),
        "source": "门诊评估（合成）",
        "health_summary": "脑卒中后居家康复，右侧肢体活动受限。",
        "functional_status": "坐位平衡可，站立需辅助；右上肢抬举受限。",
        "rehab_goals": "4 周内提高右上肢主动活动与坐站转移能力。",
        "precautions": "训练需家属陪同；头晕、胸闷或明显不适立即停止并联系医护。",
        "notes": "首次评估（合成）",
    }
    payload.update(overrides)
    return payload


def reference_payload(**overrides):
    payload = {
        "title": "脑卒中后居家功能训练参考方案（合成）",
        "source": "康复医学科参考方案（合成）",
        "target_goals": "改善右上肢活动、坐站转移与日常生活活动参与。",
        "activities": "坐位上肢抬举与抓握练习；辅助下坐站转移；家属陪同下短距离步行。",
        "frequency": "每日 1 次，每周 5 天",
        "duration": "每次约 20–30 分钟，可分次完成",
        "intensity": "以可完成动作、轻微疲劳但可恢复为宜",
        "precautions": "需家属陪同；头晕、胸闷或明显不适立即停止并联系医护。",
        "attachment_name": "参考方案摘要（合成）.pdf",
    }
    payload.update(overrides)
    return payload


def _setup(app):
    admin, _ = admin_client(app)
    approve_new_account(app, admin, role="medical", username="med_clin", password="Medical@123", display_name="临床医生", title="医生")
    reg, _ = approve_new_account(app, admin, username="pat_clin", display_name="临床家属", patient_name="临床测试患者")
    patient, _ = login_client(app, "pat_clin", "Patient@123")
    r = patient.put("/api/patient/profile", json=PROFILE)
    assert r.status_code == 200, r.text
    medical, _ = login_client(app, "med_clin", "Medical@123")
    return admin, medical, patient, reg


def test_readiness_progression_and_patient_readonly(app):
    admin, medical, patient, reg = _setup(app)
    pid = reg["patient_id"]
    r = medical.get(f"/api/medical/patients/{pid}/readiness")
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["ready"] is False
    assert {i["key"] for i in data["items"] if not i["ok"]} == {"assessment", "reference_plan", "precautions"}
    assert data["ai_allowed"] is True

    r = medical.post(f"/api/medical/patients/{pid}/assessments", json=assessment_payload())
    assert r.status_code == 201, r.text
    aid = r.json()["assessment"]["id"]
    assert r.json()["assessment"]["assessor_name"] == "临床医生"
    r = medical.get(f"/api/medical/patients/{pid}/assessments")
    assert r.status_code == 200 and r.json()["total"] == 1 and r.json()["current_count"] == 1
    r = medical.get(f"/api/medical/patients/{pid}/readiness")
    assert r.json()["ready"] is False
    assert {i["key"] for i in r.json()["items"] if not i["ok"]} == {"reference_plan"}

    r = medical.post(f"/api/medical/patients/{pid}/reference-plans", json=reference_payload())
    assert r.status_code == 201, r.text
    rid = r.json()["reference_plan"]["id"]
    r = medical.get(f"/api/medical/patients/{pid}/readiness")
    assert r.status_code == 200 and r.json()["ready"] is True
    assert r.json()["missing"] == []
    assert r.json()["assessment_count"] == 1 and r.json()["reference_plan_count"] == 1
    assert r.json()["latest_assessment"]["id"] == aid

    bundle = medical.get(f"/api/medical/patients/{pid}/clinical").json()
    assert bundle["readiness"]["ready"] is True
    assert [a["id"] for a in bundle["assessments"]] == [aid]
    assert [x["id"] for x in bundle["reference_plans"]] == [rid]

    # 患者只读本人当前内容
    r = patient.get("/api/patient/clinical")
    assert r.status_code == 200
    body = r.json()
    assert [a["id"] for a in body["assessments"]] == [aid]
    assert [x["id"] for x in body["reference_plans"]] == [rid]
    # 角色越权
    assert patient.post(f"/api/medical/patients/{pid}/assessments", json=assessment_payload()).status_code == 403
    assert admin.get(f"/api/medical/patients/{pid}/clinical").status_code == 403
    assert admin.get("/api/patient/clinical").status_code == 403
    assert patient.get(f"/api/medical/patients/{pid}/readiness").status_code == 403
    assert TestClient(app).get(f"/api/medical/patients/{pid}/readiness").status_code == 401

    # 待审核患者对医护不可见
    pending = register_account(app, username="pat_pending_clin", display_name="待审家属", patient_name="待审临床患者")
    assert medical.get(f"/api/medical/patients/{pending['patient_id']}/readiness").status_code == 404
    assert medical.post(f"/api/medical/patients/{pending['patient_id']}/assessments", json=assessment_payload()).status_code == 404

    # 审计记录（直接查库）
    conn = db.connect(config.db_path())
    try:
        rows = conn.execute("SELECT action, patient_id FROM audit_logs WHERE action LIKE 'clinical.%' ORDER BY id").fetchall()
        assert [r["action"] for r in rows] == ["clinical.assessment.created", "clinical.reference_plan.created"]
        assert all(r["patient_id"] == pid for r in rows)
    finally:
        conn.close()


def test_assessment_validation_and_correction_chain(app):
    admin, medical, patient, reg = _setup(app)
    pid = reg["patient_id"]
    base = assessment_payload()
    invalid_cases = [
        (dict(base, source=""), 422, "INVALID_SOURCE"),
        (dict(base, health_summary=""), 422, "INVALID_HEALTH_SUMMARY"),
        (dict(base, health_summary="x" * 1001), 422, "INVALID_HEALTH_SUMMARY"),
        (dict(base, assessed_at="not-a-date"), 422, "INVALID_ASSESSED_AT"),
        (dict(base, assessed_at=timeutil.to_iso(timeutil.utcnow() + timedelta(days=2))), 422, "ASSESSED_AT_IN_FUTURE"),
        ({k: v for k, v in base.items() if k != "rehab_goals"}, 422, "VALIDATION_ERROR"),
    ]
    for payload, status, code in invalid_cases:
        r = medical.post(f"/api/medical/patients/{pid}/assessments", json=payload)
        assert r.status_code == status, (code, r.text)
        assert r.json()["error"]["code"] == code

    r = medical.post(f"/api/medical/patients/{pid}/assessments", json=base)
    assert r.status_code == 201, r.text
    aid = r.json()["assessment"]["id"]

    # 更正必须写原因
    r = medical.post(f"/api/medical/assessments/{aid}/correct", json=dict(base, correction_reason=" "))
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"

    corrected = dict(base, health_summary="更正后的健康概况", functional_status="更正后的功能状态", correction_reason="补充评估信息")
    r = medical.post(f"/api/medical/assessments/{aid}/correct", json=corrected)
    assert r.status_code == 200, r.text
    new_id = r.json()["assessment"]["id"]
    assert new_id != aid and r.json()["assessment"]["supersedes_id"] == aid

    listing = medical.get(f"/api/medical/patients/{pid}/assessments").json()
    by_id = {a["id"]: a for a in listing["assessments"]}
    assert by_id[aid]["is_current"] is False and by_id[aid]["superseded_by_id"] == new_id
    assert by_id[new_id]["is_current"] is True
    assert listing["current_count"] == 1 and listing["total"] == 2
    # 患者只看到当前有效版本
    patient_view = patient.get("/api/patient/clinical").json()["assessments"]
    assert [a["id"] for a in patient_view] == [new_id]
    assert patient_view[0]["health_summary"] == "更正后的健康概况"
    # 已更正旧版本不能再更正
    r = medical.post(f"/api/medical/assessments/{aid}/correct", json=dict(base, correction_reason="再次更正旧版本"))
    assert r.status_code == 409 and r.json()["error"]["code"] == "NOT_CURRENT_VERSION"
    # 对当前版本可以继续更正（链式）
    r = medical.post(f"/api/medical/assessments/{new_id}/correct", json=dict(corrected, health_summary="第二次更正", correction_reason="再次补充"))
    assert r.status_code == 200
    listing = medical.get(f"/api/medical/patients/{pid}/assessments").json()
    assert listing["current_count"] == 1 and listing["total"] == 3
    assert [a["id"] for a in patient.get("/api/patient/clinical").json()["assessments"]][0] == r.json()["assessment"]["id"]

    # 数据库触发器：评估不可原地更新/删除
    conn = db.connect(config.db_path())
    try:
        try:
            conn.execute("UPDATE assessments SET health_summary = '篡改' WHERE id = ?", (aid,))
            raise AssertionError("update should fail")
        except sqlite3.DatabaseError as exc:
            assert "append-only" in str(exc)
        try:
            conn.execute("DELETE FROM assessments WHERE id = ?", (aid,))
            raise AssertionError("delete should fail")
        except sqlite3.DatabaseError as exc:
            assert "append-only" in str(exc)
        actions = [r["action"] for r in conn.execute("SELECT action FROM audit_logs WHERE action LIKE 'clinical.assessment.%' ORDER BY id")]
        assert actions.count("clinical.assessment.corrected") == 2
    finally:
        conn.close()


def test_reference_plan_validation_and_correction(app):
    admin, medical, patient, reg = _setup(app)
    pid = reg["patient_id"]
    base = reference_payload()
    bad = [
        (dict(base, title=" "), "INVALID_TITLE"),
        (dict(base, activities="x" * 2001), "INVALID_ACTIVITIES"),
        (dict(base, attachment_name="x" * 121), "INVALID_ATTACHMENT_NAME"),
    ]
    for payload, code in bad:
        r = medical.post(f"/api/medical/patients/{pid}/reference-plans", json=payload)
        assert r.status_code == 422, (code, r.text)
        assert r.json()["error"]["code"] == code

    r = medical.post(f"/api/medical/patients/{pid}/reference-plans", json=base)
    assert r.status_code == 201, r.text
    rid = r.json()["reference_plan"]["id"]
    r = medical.post(f"/api/medical/reference-plans/{rid}/correct", json=dict(base, correction_reason=""))
    assert r.status_code == 422 and r.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    r = medical.post(f"/api/medical/reference-plans/{rid}/correct", json=dict(base, intensity="低强度起步", correction_reason="调整强度描述"))
    assert r.status_code == 200, r.text
    new_id = r.json()["reference_plan"]["id"]
    listing = medical.get(f"/api/medical/patients/{pid}/reference-plans").json()
    assert listing["total"] == 2 and listing["current_count"] == 1
    by_id = {x["id"]: x for x in listing["reference_plans"]}
    assert by_id[rid]["is_current"] is False and by_id[new_id]["supersedes_id"] == rid
    assert patient.get("/api/patient/clinical").json()["reference_plans"][0]["id"] == new_id
    r = medical.post(f"/api/medical/reference-plans/{rid}/correct", json=dict(base, correction_reason="重复更正旧版"))
    assert r.status_code == 409 and r.json()["error"]["code"] == "NOT_CURRENT_VERSION"
    # 另一患者的评估不能被本患者路径访问（使用错误 patient_id 创建不适用；更正接口按记录自身患者校验）
    other, _ = approve_new_account(app, admin, username="pat_clin_other", display_name="另一家属", patient_name="另一患者")
    pending = register_account(app, username="pat_pending_ref", display_name="待审家属2", patient_name="待审患者2")
    assert medical.post(f"/api/medical/patients/{pending['patient_id']}/reference-plans", json=base).status_code == 404
    r = medical.post(f"/api/medical/patients/{other['patient_id']}/reference-plans", json=base)
    assert r.status_code == 201
    conn = db.connect(config.db_path())
    try:
        try:
            conn.execute("UPDATE reference_plans SET title = '篡改' WHERE id = ?", (rid,))
            raise AssertionError("update should fail")
        except sqlite3.DatabaseError as exc:
            assert "append-only" in str(exc)
    finally:
        conn.close()
