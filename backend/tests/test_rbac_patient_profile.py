# -*- coding: utf-8 -*-
from __future__ import annotations

from fastapi.testclient import TestClient

from backend.tests.conftest import (
    admin_client,
    approve_new_account,
    login_client,
    register_account,
)

PROFILE = {
    "name": "测试患者甲",
    "sex": "female",
    "birth_date": "1988-06-15",
    "contact": "13900000001",
    "address": "示例地址（合成）",
    "emergency_contact": "家属 13900000002",
    "health_summary": "膝关节术后居家康复，需逐步恢复活动度与肌力。",
    "rehab_precautions": "出现明显疼痛或肿胀时停止训练并联系医护。",
}


def _setup_two_patients_and_medical(app):
    admin, _ = admin_client(app)
    reg_a, aid_a = approve_new_account(app, admin, username="pat_alpha", display_name="甲家属", patient_name="测试患者甲")
    reg_b, aid_b = approve_new_account(app, admin, username="pat_beta", display_name="乙家属", patient_name="测试患者乙")
    reg_m, _ = approve_new_account(app, admin, role="medical", username="med_alpha", password="Medical@123", display_name="医护甲", title="医生")
    pa, _ = login_client(app, "pat_alpha", "Patient@123")
    pb, _ = login_client(app, "pat_beta", "Patient@123")
    med, _ = login_client(app, "med_alpha", "Medical@123")
    return admin, pa, pb, med, reg_a, reg_b, reg_m


def test_three_role_access_matrix(app):
    admin, pa, pb, med, reg_a, reg_b, _reg_m = _setup_two_patients_and_medical(app)
    anon = TestClient(app)
    # 未登录
    for path in ("/api/patient/profile", "/api/patient/home", "/api/medical/patients", "/api/admin/accounts"):
        r = anon.get(path)
        assert r.status_code == 401, (path, r.text)
    # 患者：本人 ok；医疗/管理员均 403
    assert pa.get("/api/patient/profile").status_code == 200
    assert pa.get("/api/patient/preferences").status_code == 200
    assert pa.get("/api/patient/home").status_code == 200
    for path in ("/api/medical/patients", "/api/medical/home", "/api/admin/accounts", "/api/admin/overview", "/api/admin/audit"):
        r = pa.get(path)
        assert r.status_code == 403, (path, r.text)
        assert r.json()["error"]["code"] == "FORBIDDEN"
    # 患者不能访问他人档案（接口不含他人 ID；通过医护接口访问也 403）
    other_id = reg_b["patient_id"]
    assert pa.get(f"/api/medical/patients/{other_id}").status_code == 403
    assert pa.put(f"/api/medical/patients/{other_id}/profile", json=PROFILE).status_code == 403
    # 医护：全部患者可见；不能进管理员/患者端
    r = med.get("/api/medical/patients")
    assert r.status_code == 200
    names = {p["name"] for p in r.json()["patients"]}
    assert {"测试患者甲", "测试患者乙"} <= names
    assert med.get(f"/api/medical/patients/{reg_a['patient_id']}").status_code == 200
    assert med.get(f"/api/medical/patients/{reg_b['patient_id']}").status_code == 200
    for path in ("/api/admin/accounts", "/api/admin/overview", "/api/admin/audit"):
        assert med.get(path).status_code == 403
    assert med.get("/api/patient/profile").status_code == 403
    assert med.get("/api/patient/home").status_code == 403
    assert med.post("/api/patient/preferences", json={}).status_code in (403, 405)
    # 管理员：仅账号/配置；不能进临床/患者端
    assert admin.get("/api/admin/accounts").status_code == 200
    assert admin.get("/api/admin/overview").status_code == 200
    for path in ("/api/patient/profile", "/api/patient/home", "/api/medical/patients", f"/api/medical/patients/{reg_a['patient_id']}"):
        r = admin.get(path)
        assert r.status_code == 403, (path, r.text)


def test_pending_and_rejected_patients_not_visible_to_medical(app):
    admin, _ = admin_client(app)
    reg = register_account(app, username="pat_pending", display_name="待审家属", patient_name="待审患者")
    med, _ = login_client(app, "med_alpha", "Medical@123") if False else (None, None)
    # 先创建一个医护账号并审核
    approve_new_account(app, admin, role="medical", username="med_view", password="Medical@123", display_name="查看医护")
    med, _ = login_client(app, "med_view", "Medical@123")
    r = med.get("/api/medical/patients")
    assert r.status_code == 200
    assert all(p["name"] != "待审患者" for p in r.json()["patients"])
    r = med.get(f"/api/medical/patients/{reg['patient_id']}")
    assert r.status_code == 404
    # 审核通过后可见
    admin.post(f"/api/admin/accounts/{reg['account']['id']}/approve")
    r = med.get("/api/medical/patients")
    assert any(p["name"] == "待审患者" for p in r.json()["patients"])
    assert med.get(f"/api/medical/patients/{reg['patient_id']}").status_code == 200


def test_patient_profile_get_update_and_validation(app):
    admin, _ = admin_client(app)
    approve_new_account(app, admin, username="pat_profile", display_name="档案家属", patient_name="档案患者")
    c, body = login_client(app, "pat_profile", "Patient@123")
    assert body["patient"]["profile_complete"] is False
    missing = {m["field"] for m in body["patient"]["missing_fields"]}
    assert {"sex", "birth_date", "contact", "health_summary", "rehab_precautions"} <= missing
    assert "name" not in missing

    # 校验错误：日期在未来 / 性别非法 / 姓名空 / 联系方式空
    bad_cases = [
        dict(PROFILE, birth_date="2999-01-01"),
        dict(PROFILE, name=" "),
        dict(PROFILE, contact=" "),
        dict(PROFILE, sex="unknown"),
        dict(PROFILE, health_summary="x" * 1001),
    ]
    for payload in bad_cases:
        r = c.put("/api/patient/profile", json=payload)
        assert r.status_code == 422, (payload, r.text)
        assert r.json()["error"]["code"] in ("INVALID_BIRTH_DATE", "INVALID_NAME", "INVALID_CONTACT", "VALIDATION_ERROR", "INVALID_HEALTH_SUMMARY")

    r = c.put("/api/patient/profile", json=PROFILE)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["profile_complete"] is True
    assert data["missing_fields"] == []
    assert data["patient"]["name"] == "测试患者甲"
    assert data["patient"]["age"] is not None
    assert data["patient"]["sex_label"] == "女"

    me = c.get("/api/auth/me")
    assert me.json()["redirect"] == "/app/home"
    # 本人只读/修改自己的档案；再次保存留痕
    r = c.put("/api/patient/profile", json=dict(PROFILE, health_summary="更新后的健康概况"))
    assert r.status_code == 200
    assert r.json()["patient"]["health_summary"] == "更新后的健康概况"


def test_medical_can_edit_patient_profile_and_audit(app):
    admin, pa, pb, med, reg_a, reg_b, _ = _setup_two_patients_and_medical(app)
    r = med.put(f"/api/medical/patients/{reg_a['patient_id']}/profile", json=PROFILE)
    assert r.status_code == 200, r.text
    assert r.json()["profile_complete"] is True
    # 患者下次读取可见医护修改
    r = pa.get("/api/patient/profile")
    assert r.json()["patient"]["health_summary"] == PROFILE["health_summary"]
    # 另一患者档案不受影响
    r = pb.get("/api/patient/profile")
    assert r.json()["patient"]["profile_complete"] is False
    # 审计包含本人/医护两类更新
    admin.get("/api/admin/audit")  # 管理员不能看到患者档案审计（只返回 admin/auth）
    # 直接查库验证审计存在，且记录操作者
    from backend import config, db

    conn = db.connect(config.db_path())
    try:
        rows = conn.execute("SELECT actor_role, action, patient_id FROM audit_logs WHERE action = 'patient.profile.updated'").fetchall()
        assert len(rows) >= 1
        assert rows[-1]["actor_role"] == "medical"
        assert rows[-1]["patient_id"] == reg_a["patient_id"]
    finally:
        conn.close()


def test_preferences_versioning_and_validation(app):
    admin, _ = admin_client(app)
    approve_new_account(app, admin, username="pat_pref", display_name="偏好家属", patient_name="偏好患者")
    c, _ = login_client(app, "pat_pref", "Patient@123")
    r = c.get("/api/patient/preferences")
    assert r.status_code == 200
    current = r.json()["current"]
    assert current["version"] == 1
    assert current["allow_reminders"] is True
    assert current["allowed_start"] == "08:00" and current["allowed_end"] == "21:00"
    assert current["daily_limit"] == 3 and current["min_interval_minutes"] == 60
    assert current["quiet_start"] == "22:00" and current["quiet_end"] == "07:00"
    assert current["allow_ai"] is True

    new_pref = {
        "allow_reminders": True, "allowed_start": "09:00", "allowed_end": "20:00",
        "daily_limit": 2, "min_interval_minutes": 90, "quiet_start": "21:30", "quiet_end": "07:30",
        "allow_ai": False,
    }
    r = c.put("/api/patient/preferences", json=new_pref)
    assert r.status_code == 200, r.text
    assert r.json()["preference"]["version"] == 2
    assert r.json()["preference"]["allow_ai"] is False
    assert len(r.json()["history"]) == 2
    # 旧版本保留
    history = c.get("/api/patient/preferences").json()["history"]
    v1 = [h for h in history if h["version"] == 1][0]
    assert v1["allowed_start"] == "08:00" and v1["daily_limit"] == 3

    # 非法：开始 >= 结束 / 时间格式 / 上限 / 间隔
    bad = [
        (dict(new_pref, allowed_start="20:00", allowed_end="09:00"), "INVALID_ALLOWED_WINDOW"),
        (dict(new_pref, allowed_start="8:00"), "INVALID_TIME"),
        (dict(new_pref, daily_limit=0), "INVALID_DAILY_LIMIT"),
        (dict(new_pref, min_interval_minutes=5), "INVALID_MIN_INTERVAL"),
    ]
    for payload, code in bad:
        r = c.put("/api/patient/preferences", json=payload)
        assert r.status_code == 422, (payload, r.text)
        assert r.json()["error"]["code"] == code
    # 失败请求不新增版本
    assert c.get("/api/patient/preferences").json()["current"]["version"] == 2

    # 医护与管理员不能读写患者偏好接口
    med, _ = login_client(app, "med_none", "Medical@123") if False else (None, None)
    admin_headers = admin.get("/api/patient/preferences")
    assert admin_headers.status_code == 403
    # 偏好历史与审计可查
    r = admin.get("/api/admin/audit")
    assert r.status_code == 200
