# -*- coding: utf-8 -*-
from __future__ import annotations

from backend import config, db


def test_seed_demo_plans_feedback_and_idempotency(app):
    from backend.seed import seed_demo

    conn = db.connect(config.db_path())
    try:
        result = seed_demo(conn)
    finally:
        conn.close()
    assert result["seeded"] is True
    assert result["plans"]["plans_created"] == 2 and result["plans"]["feedback_created"] == 1

    conn = db.connect(config.db_path())
    try:
        chen = conn.execute("SELECT p.id FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.username = 'patient_chen'").fetchone()
        lin = conn.execute("SELECT p.id FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.username = 'patient_lin'").fetchone()
        chen_plan = conn.execute("SELECT id, status, version_no FROM plan_versions WHERE patient_id = ?", (int(chen["id"]),)).fetchall()
        lin_plan = conn.execute("SELECT id, status FROM plan_versions WHERE patient_id = ?", (int(lin["id"]),)).fetchall()
        assert len(chen_plan) == 1 and chen_plan[0]["status"] == "active" and chen_plan[0]["version_no"] == 1
        assert len(lin_plan) == 1 and lin_plan[0]["status"] == "active"
        assert conn.execute("SELECT COUNT(*) AS n FROM task_instances WHERE plan_version_id = ?", (int(chen_plan[0]["id"]),)).fetchone()["n"] > 0
        assert conn.execute("SELECT COUNT(*) AS n FROM task_feedback WHERE patient_id = ?", (int(chen["id"]),)).fetchone()["n"] == 1
        assert conn.execute("SELECT COUNT(*) AS n FROM plan_tasks WHERE plan_version_id = ?", (int(chen_plan[0]["id"]),)).fetchone()["n"] == 2
    finally:
        conn.close()

    # 再次种子：账号、计划与反馈均幂等，不重复写入
    conn = db.connect(config.db_path())
    try:
        again = seed_demo(conn)
        counts = {
            "accounts": conn.execute("SELECT COUNT(*) AS n FROM accounts").fetchone()["n"],
            "plans": conn.execute("SELECT COUNT(*) AS n FROM plan_versions").fetchone()["n"],
            "feedback": conn.execute("SELECT COUNT(*) AS n FROM task_feedback").fetchone()["n"],
        }
    finally:
        conn.close()
    assert again["seeded"] is False
    assert again["plans"] == {"plans_created": 0, "feedback_created": 0}
    assert counts == {"accounts": 8, "plans": 2, "feedback": 1}


def test_demo_seed_only_creates_followups_after_rule_or_patrol(app):
    """种子的 completed 反馈不带障碍标签：不误触发规则跟进；T-01/规则只由真实反馈/巡检产生。"""
    from backend.seed import seed_demo

    conn = db.connect(config.db_path())
    try:
        seed_demo(conn)
        assert conn.execute("SELECT COUNT(*) AS n FROM followups").fetchone()["n"] == 0
        assert conn.execute("SELECT COUNT(*) AS n FROM config_versions").fetchone()["n"] == 1
        assert conn.execute("SELECT COUNT(*) AS n FROM llm_invocations").fetchone()["n"] == 0
    finally:
        conn.close()
