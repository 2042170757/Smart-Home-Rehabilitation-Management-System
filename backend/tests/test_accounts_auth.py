# -*- coding: utf-8 -*-
from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient

from backend import config, db, timeutil
from backend.tests.conftest import (
    ADMIN,
    admin_client,
    approve_new_account,
    get_account_id,
    login_client,
    register_account,
)


def test_health_and_initial_admin(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    r = client.get("/api/auth/me")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "UNAUTHENTICATED"
    assert "X-Request-ID" in r.headers


def test_register_pending_then_admin_approve_and_login(app):
    admin, _ = admin_client(app)
    reg = register_account(app, username="zhang_san", display_name="张三", patient_name="张三")
    assert reg["account"]["status"] == "pending"
    assert reg["patient_code"].startswith("P")
    # 待审核不能登录（密码正确才提示状态，密码错误统一 401）
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"username": "zhang_san", "password": "Patient@123"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "ACCOUNT_PENDING"
    r = c.post("/api/auth/login", json={"username": "zhang_san", "password": "Wrong@123"})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "INVALID_CREDENTIALS"

    # 管理员可见待审核
    pending = admin.get("/api/admin/accounts", params={"status": "pending"})
    assert pending.status_code == 200
    assert any(a["username"] == "zhang_san" for a in pending.json()["accounts"])

    aid = reg["account"]["id"]
    r = admin.post(f"/api/admin/accounts/{aid}/approve")
    assert r.status_code == 200, r.text
    assert r.json()["account"]["status"] == "active"
    # 不能重复审核
    r = admin.post(f"/api/admin/accounts/{aid}/approve")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "INVALID_ACCOUNT_STATUS"

    c, body = login_client(app, "zhang_san", "Patient@123")
    assert body["account"]["role"] == "patient"
    assert body["patient"]["profile_complete"] is False
    assert body["redirect"] == "/app/profile"
    me = c.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["account"]["username"] == "zhang_san"


def test_registration_validation_and_duplicate(app):
    c = TestClient(app)
    valid = {"role": "patient", "username": "u_valid", "password": "Patient@123", "display_name": "有效", "patient_name": "有效患者"}
    assert c.post("/api/auth/register", json=valid).status_code == 201
    # 用户名大小写不敏感唯一
    dup = dict(valid, username="U_VALID")
    r = c.post("/api/auth/register", json=dup)
    assert r.status_code == 409 and r.json()["error"]["code"] == "USERNAME_TAKEN"
    cases = [
        (dict(valid, username="ab", password="Patient@123"), 422, "INVALID_USERNAME"),
        (dict(valid, username="another1", password="short"), 422, "WEAK_PASSWORD"),
        (dict(valid, username="another2", password="abcdefgh"), 422, "WEAK_PASSWORD"),
        (dict(valid, username="another3", patient_name=""), 422, "INVALID_PATIENT_NAME"),
        (dict(valid, username="another4", display_name=""), 422, "INVALID_DISPLAY_NAME"),
        (dict(valid, username="admin"), 409, "USERNAME_TAKEN"),
        (dict(valid, role="admin", username="another5"), 422, "VALIDATION_ERROR"),
    ]
    for payload, status, code in cases:
        r = c.post("/api/auth/register", json=payload)
        assert r.status_code == status, (payload, r.text)
        assert r.json()["error"]["code"] == code
    # 医护可以注册，无需 patient_name
    r = c.post("/api/auth/register", json={"role": "medical", "username": "med_one", "password": "Medical@123", "display_name": "王医护", "title": "护理人员"})
    assert r.status_code == 201
    assert r.json()["account"]["status"] == "pending"


def test_reject_disable_enable(app):
    admin, _ = admin_client(app)
    reg = register_account(app, role="medical", username="med_reject", password="Medical@123", display_name="待拒绝医护")
    aid = reg["account"]["id"]
    r = admin.post(f"/api/admin/accounts/{aid}/reject", json={"reason": "   "})
    assert r.status_code == 422 and r.json()["error"]["code"] == "REJECT_REASON_REQUIRED"
    r = admin.post(f"/api/admin/accounts/{aid}/reject", json={"reason": "资料不完整，请联系管理员"})
    assert r.status_code == 200
    assert r.json()["account"]["status"] == "rejected"
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"username": "med_reject", "password": "Medical@123"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "ACCOUNT_REJECTED"

    reg2, aid2 = approve_new_account(app, admin, role="medical", username="med_disable", password="Medical@123", display_name="待停用医护")
    c2, _ = login_client(app, "med_disable", "Medical@123")
    assert c2.get("/api/auth/me").status_code == 200
    r = admin.post(f"/api/admin/accounts/{aid2}/disable")
    assert r.status_code == 200 and r.json()["account"]["status"] == "disabled"
    # 旧会话立即失效
    assert c2.get("/api/auth/me").status_code == 401
    r = TestClient(app).post("/api/auth/login", json={"username": "med_disable", "password": "Medical@123"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "ACCOUNT_DISABLED"
    r = admin.post(f"/api/admin/accounts/{aid2}/enable")
    assert r.status_code == 200 and r.json()["account"]["status"] == "active"
    c3, body = login_client(app, "med_disable", "Medical@123")
    assert body["redirect"] == "/workbench"
    # 管理员账号不可被停用/重置
    admin_id = get_account_id(app, admin, "admin")
    r = admin.post(f"/api/admin/accounts/{admin_id}/disable")
    assert r.status_code == 403 and r.json()["error"]["code"] == "ADMIN_PROTECTED"
    r = admin.post(f"/api/admin/accounts/{admin_id}/reset-password")
    assert r.status_code == 403 and r.json()["error"]["code"] == "ADMIN_PROTECTED"


def test_reset_password_and_change_password(app):
    admin, _ = admin_client(app)
    reg, aid = approve_new_account(app, admin, username="pwd_user", password="Patient@123", display_name="改密用户", patient_name="改密患者")
    old_client, _ = login_client(app, "pwd_user", "Patient@123")
    other_client, _ = login_client(app, "pwd_user", "Patient@123")
    assert old_client.get("/api/auth/me").status_code == 200

    r = admin.post(f"/api/admin/accounts/{aid}/reset-password")
    assert r.status_code == 200, r.text
    temp = r.json()["temporary_password"]
    assert len(temp) >= 8 and any(c.isdigit() for c in temp) and any(c.isalpha() for c in temp)
    # 重置后旧会话全部失效
    assert old_client.get("/api/auth/me").status_code == 401
    assert other_client.get("/api/auth/me").status_code == 401
    assert TestClient(app).post("/api/auth/login", json={"username": "pwd_user", "password": "Patient@123"}).status_code == 401
    c1, _ = login_client(app, "pwd_user", temp)
    c2, _ = login_client(app, "pwd_user", temp)
    # 修改密码：校验旧密码，修改成功后其他会话失效
    r = c1.post("/api/auth/change-password", json={"current_password": "wrong", "new_password": "NewPass@123"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "CURRENT_PASSWORD_INCORRECT"
    r = c1.post("/api/auth/change-password", json={"current_password": temp, "new_password": temp})
    assert r.status_code == 422 and r.json()["error"]["code"] == "PASSWORD_UNCHANGED"
    r = c1.post("/api/auth/change-password", json={"current_password": temp, "new_password": "NewPass@123"})
    assert r.status_code == 200, r.text
    assert c1.get("/api/auth/me").status_code == 200
    assert c2.get("/api/auth/me").status_code == 401
    assert TestClient(app).post("/api/auth/login", json={"username": "pwd_user", "password": temp}).status_code == 401
    login_client(app, "pwd_user", "NewPass@123")


def test_logout_and_session_expiry(app):
    c, _ = login_client(app, *ADMIN)
    assert c.get("/api/auth/me").status_code == 200
    r = c.post("/api/auth/logout")
    assert r.status_code == 200
    assert c.get("/api/auth/me").status_code == 401

    admin, _ = admin_client(app)
    approve_new_account(app, admin, username="session_user", display_name="会话用户", patient_name="会话患者")
    c2, _ = login_client(app, "session_user", "Patient@123")
    conn = db.connect(config.db_path())
    try:
        row = conn.execute(
            "SELECT s.token_hash FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE a.username = ? ORDER BY s.created_at DESC LIMIT 1",
            ("session_user",),
        ).fetchone()
        assert row is not None
        conn.execute("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", ("2000-01-01T00:00:00+00:00", row["token_hash"]))
        assert c2.get("/api/auth/me").status_code == 401
    finally:
        conn.close()


def test_login_rate_limit(app):
    admin, _ = admin_client(app)
    approve_new_account(app, admin, username="limit_user", display_name="限流用户", patient_name="限流患者")
    c = TestClient(app)
    for _ in range(5):
        r = c.post("/api/auth/login", json={"username": "limit_user", "password": "WrongPass1"})
        assert r.status_code == 401
    r = c.post("/api/auth/login", json={"username": "limit_user", "password": "Patient@123"})
    assert r.status_code == 429
    assert r.json()["error"]["code"] == "LOGIN_RATE_LIMITED"
    # 其他用户名不受影响（按用户名+IP 计）
    assert c.post("/api/auth/login", json={"username": "admin", "password": ADMIN[1]}).status_code == 200


def test_seed_demo_accounts(app):
    from backend.seed import DEMO_MEDICAL_PASSWORD, DEMO_PATIENT_PASSWORD, seed_demo

    conn = db.connect(config.db_path())
    try:
        result = seed_demo(conn)
    finally:
        conn.close()
    assert result["seeded"] is True
    c, body = login_client(app, "patient_chen", DEMO_PATIENT_PASSWORD)
    assert body["patient"]["profile_complete"] is True
    assert body["redirect"] == "/app/home"
    c2, body2 = login_client(app, "medical_zhang", DEMO_MEDICAL_PASSWORD)
    assert body2["account"]["role"] == "medical"
    r = TestClient(app).post("/api/auth/login", json={"username": "medical_li", "password": DEMO_MEDICAL_PASSWORD})
    assert r.status_code == 403 and r.json()["error"]["code"] == "ACCOUNT_PENDING"
    # 幂等：再次调用不会重复账号
    conn = db.connect(config.db_path())
    try:
        again = seed_demo(conn)
        count = conn.execute("SELECT COUNT(*) AS n FROM accounts").fetchone()["n"]
    finally:
        conn.close()
    assert again["seeded"] is False
    assert count == 8  # admin + 3 medical + 4 patient


def test_audit_append_only_and_admin_endpoint(app):
    admin, _ = admin_client(app)
    reg, aid = approve_new_account(app, admin, username="audit_user", display_name="审计用户", patient_name="审计患者")
    r = admin.get("/api/admin/audit", params={"limit": 50})
    assert r.status_code == 200
    actions = [x["action"] for x in r.json()["items"]]
    assert "admin.account.approved" in actions
    assert "auth.register" in actions
    # 非管理员不能访问
    assert TestClient(app).get("/api/admin/audit").status_code == 401
    c, _ = login_client(app, "audit_user", "Patient@123")
    # 直接改/删审计被数据库触发器拒绝
    conn = db.connect(config.db_path())
    try:
        row = conn.execute("SELECT id FROM audit_logs ORDER BY id LIMIT 1").fetchone()
        try:
            conn.execute("UPDATE audit_logs SET action = 'tampered' WHERE id = ?", (row["id"],))
            raise AssertionError("audit update should be rejected")
        except sqlite3.DatabaseError as exc:
            assert "append-only" in str(exc)
        try:
            conn.execute("DELETE FROM audit_logs WHERE id = ?", (row["id"],))
            raise AssertionError("audit delete should be rejected")
        except sqlite3.DatabaseError as exc:
            assert "append-only" in str(exc)
    finally:
        conn.close()
    assert c.get("/api/admin/audit").status_code == 403


def test_legacy_database_backup(tmp_path, monkeypatch):
    db_file = tmp_path / "legacy.db"
    conn = sqlite3.connect(db_file)
    conn.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
    conn.execute("CREATE TABLE family_links (id INTEGER PRIMARY KEY, code_hash TEXT)")
    conn.commit()
    conn.close()
    monkeypatch.setenv("REHAB_DB_PATH", str(db_file))
    monkeypatch.setenv("REHAB_AUTO_SEED", "0")
    monkeypatch.setenv("ADMIN_INITIAL_PASSWORD", "Admin@123456")
    from backend import db as db_module

    db_module.prepare_database(db_file)
    backups = list((tmp_path / "legacy").glob("rehab-v2-legacy-*.db"))
    assert len(backups) == 1
    conn = db.connect(db_file)
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert "accounts" in tables and "schema_migrations" in tables
        assert "family_links" not in tables
    finally:
        conn.close()
