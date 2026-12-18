# -*- coding: utf-8 -*-
"""合成演示种子：仅本地演示使用，不包含真实个人信息。

用法：
  python backend/seed.py            # 若库中仅有内置管理员则写入演示账号；否则跳过
  python backend/seed.py --force    # 补齐缺失的演示账号（不覆盖已有账号/密码）
  python backend/seed.py --reset    # 清空新库并重建（旧儿童库会先备份到 data/legacy/）
"""
from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import timedelta
from pathlib import Path

from . import config, security, timeutil
from .db import connect, prepare_database
from .services import accounts as account_svc

DEMO_PATIENT_PASSWORD = "Patient@123"
DEMO_MEDICAL_PASSWORD = "Medical@123"

DEMO_MEDICAL = [
    {"username": "medical_zhang", "display_name": "张医生", "title": "医生", "status": "active"},
    {"username": "medical_wang", "display_name": "王护士", "title": "护理人员", "status": "active"},
    {"username": "medical_li", "display_name": "李医生", "title": "医生", "status": "pending"},
]

DEMO_PATIENTS = [
    {
        "username": "patient_chen", "display_name": "陈建国", "patient_name": "陈建国", "status": "active",
        "sex": "male", "birth_date": "1964-03-08", "contact": "13800000001",
        "address": "示例市示例区示例路 1 号（合成）", "emergency_contact": "陈女士 13800000011",
        "health_summary": "脑卒中后居家康复，右侧肢体活动受限，可在辅助下完成日常活动。",
        "rehab_precautions": "训练时需家属陪同；出现头晕、胸闷或明显不适立即停止并联系医护。",
    },
    {
        "username": "patient_lin", "display_name": "林晓雯", "patient_name": "林晓雯", "status": "active",
        "sex": "female", "birth_date": "1992-08-20", "contact": "13800000002",
        "address": "示例市示例区示例路 2 号（合成）", "emergency_contact": "林先生 13800000012",
        "health_summary": "腰椎术后居家康复，久坐后腰部酸胀，需逐步恢复核心与下肢功能。",
        "rehab_precautions": "避免弯腰搬重物；训练中如出现下肢麻木或疼痛加重请停止并联系医护。",
    },
    {
        "username": "patient_zhou", "display_name": "周明远", "patient_name": "周明远", "status": "active",
        "sex": "male", "birth_date": "1999-11-02", "contact": "13800000003",
        "address": "示例市示例区示例路 3 号（合成）", "emergency_contact": "周女士 13800000013",
        "health_summary": "运动损伤术后康复，关节活动度与肌力需逐步恢复。",
        "rehab_precautions": "避免突然增加训练强度；出现关节肿胀或明显疼痛请停止并联系医护。",
    },
    {
        "username": "patient_wu", "display_name": "吴女士", "patient_name": "吴女士", "status": "pending",
        "sex": None, "birth_date": None, "contact": None,
    },
]


def _insert_demo_medical(conn: sqlite3.Connection, admin: sqlite3.Row, force: bool = False) -> dict:
    created = 0
    skipped = 0
    existing = {r["username"].lower() for r in conn.execute("SELECT username FROM accounts")}
    for item in DEMO_MEDICAL:
        username = item["username"].lower()
        if username in existing:
            skipped += 1
            continue
        now = timeutil.now_iso()
        active = item["status"] == "active"
        cur = conn.execute(
            """
            INSERT INTO accounts(username, password_hash, role, display_name, title, status, created_at, reviewed_by, reviewed_at)
            VALUES (?, ?, 'medical', ?, ?, ?, ?, ?, ?)
            """,
            (
                username, security.hash_password(DEMO_MEDICAL_PASSWORD), item["display_name"], item["title"],
                item["status"], now, admin["id"] if active else None, now if active else None,
            ),
        )
        account_id = int(cur.lastrowid)
        account_svc.log_audit(
            None,  # type: ignore[arg-type]
            actor_account_id=admin["id"] if active else None,
            actor_role="admin" if active else "system",
            action="seed.demo_medical",
            entity_type="account",
            entity_id=account_id,
            after={"username": username, "role": "medical", "status": item["status"]},
            reason="合成演示种子",
        ) if False else None
        created += 1
    return {"created": created, "skipped": skipped}


def _insert_demo_patients(conn: sqlite3.Connection, admin: sqlite3.Row) -> dict:
    created = 0
    skipped = 0
    existing = {r["username"].lower() for r in conn.execute("SELECT username FROM accounts")}
    for item in DEMO_PATIENTS:
        username = item["username"].lower()
        if username in existing:
            skipped += 1
            continue
        now = timeutil.now_iso()
        active = item["status"] == "active"
        cur = conn.execute(
            """
            INSERT INTO accounts(username, password_hash, role, display_name, status, created_at, reviewed_by, reviewed_at)
            VALUES (?, ?, 'patient', ?, ?, ?, ?, ?)
            """,
            (
                username, security.hash_password(DEMO_PATIENT_PASSWORD), item["display_name"], item["status"], now,
                admin["id"] if active else None, now if active else None,
            ),
        )
        account_id = int(cur.lastrowid)
        code = account_svc._next_patient_code(conn)  # noqa: SLF001 - 同包复用序列
        pcur = conn.execute(
            """
            INSERT INTO patients(patient_code, account_id, name, sex, birth_date, contact, address, emergency_contact,
                                 health_summary, rehab_precautions, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                code, account_id, item["patient_name"], item.get("sex"), item.get("birth_date"), item.get("contact"),
                item.get("address"), item.get("emergency_contact"), item.get("health_summary") or "",
                item.get("rehab_precautions") or "", now, now,
            ),
        )
        patient_id = int(pcur.lastrowid)
        account_svc._create_default_preferences(conn, patient_id, account_id)  # noqa: SLF001
        created += 1
    return {"created": created, "skipped": skipped}


DEMO_CLINICAL = {
    "patient_chen": {
        "assessment": {
            "source": "门诊评估（合成）",
            "health_summary": "脑卒中后居家康复，右侧肢体活动受限，可在辅助下完成日常活动。",
            "functional_status": "坐位平衡可，站立需辅助；右上肢抬举与抓握受限，步行需助行器短距离完成。",
            "rehab_goals": "4 周内提高右上肢主动活动与坐站转移能力，降低跌倒风险。",
            "precautions": "训练时需家属陪同；出现头晕、胸闷、明显乏力或肢体无力加重时立即停止并联系医护。",
            "notes": "合成演示数据，仅用于演示资料完整性与后续计划流程。",
        },
        "reference": {
            "title": "脑卒中后居家功能训练参考方案（合成）",
            "source": "康复医学科参考方案（合成）",
            "target_goals": "改善右上肢活动、坐站转移与日常生活活动参与。",
            "activities": "坐位上肢抬举与抓握练习；辅助下坐站转移；家属陪同下短距离步行。",
            "frequency": "每日 1 次，每周 5 天",
            "duration": "每次约 20–30 分钟，可分次完成",
            "intensity": "以可完成动作、轻微疲劳但可恢复为宜",
            "precautions": "需家属陪同；头晕、胸闷或明显不适立即停止并联系医护。",
        },
    },
    "patient_lin": {
        "assessment": {
            "source": "术后复评（合成）",
            "health_summary": "腰椎术后居家康复，久坐后腰部酸胀，需逐步恢复核心与下肢功能。",
            "functional_status": "可独立行走；核心稳定性不足，久坐后腰部酸胀；下肢肌力待恢复。",
            "rehab_goals": "4 周内建立每日核心稳定训练习惯，改善久坐耐受与下肢肌力。",
            "precautions": "避免弯腰搬重物；训练中如出现下肢麻木或疼痛加重请停止并联系医护。",
            "notes": "合成演示数据，仅用于演示资料完整性与后续计划流程。",
        },
        "reference": {
            "title": "腰椎术后核心稳定与下肢肌力训练参考方案（合成）",
            "source": "康复医学科参考方案（合成）",
            "target_goals": "提高核心稳定性与下肢肌力，改善久坐耐受。",
            "activities": "腹式呼吸与核心激活；臀桥；直腿抬高；短时步行。",
            "frequency": "每日 1 次，每周 5 天",
            "duration": "每次约 20 分钟",
            "intensity": "低至中等强度，动作质量优先",
            "precautions": "避免弯腰搬重物；出现下肢麻木或疼痛加重立即停止并联系医护。",
        },
    },
}


def _ensure_demo_clinical(conn: sqlite3.Connection) -> dict:
    """为已有演示患者补齐合成评估/参考方案（幂等；用于 --force 或重置后）。"""
    created_assessments = 0
    created_references = 0
    now = timeutil.utcnow()
    med = conn.execute("SELECT id FROM accounts WHERE role = 'medical' AND status = 'active' ORDER BY id LIMIT 1").fetchone()
    if med is None:
        return {"assessments": 0, "reference_plans": 0}
    assessor_id = int(med["id"])
    for username, data in DEMO_CLINICAL.items():
        row = conn.execute(
            "SELECT p.id FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.username = ?",
            (username,),
        ).fetchone()
        if row is None:
            continue
        patient_id = int(row["id"])
        if conn.execute("SELECT COUNT(*) AS n FROM assessments WHERE patient_id = ?", (patient_id,)).fetchone()["n"] == 0:
            a = data["assessment"]
            conn.execute(
                """
                INSERT INTO assessments(patient_id, assessed_at, assessor_account_id, source, health_summary,
                                        functional_status, rehab_goals, precautions, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    patient_id, timeutil.to_iso(now - timedelta(days=2)), assessor_id, a["source"], a["health_summary"],
                    a["functional_status"], a["rehab_goals"], a["precautions"], a["notes"], timeutil.to_iso(now - timedelta(days=2)),
                ),
            )
            created_assessments += 1
        if conn.execute("SELECT COUNT(*) AS n FROM reference_plans WHERE patient_id = ?", (patient_id,)).fetchone()["n"] == 0:
            r = data["reference"]
            conn.execute(
                """
                INSERT INTO reference_plans(patient_id, title, source, target_goals, activities, frequency, duration,
                                            intensity, precautions, recorded_by_account_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    patient_id, r["title"], r["source"], r["target_goals"], r["activities"], r["frequency"],
                    r["duration"], r["intensity"], r["precautions"], assessor_id, timeutil.to_iso(now - timedelta(days=2)),
                ),
            )
            created_references += 1
    return {"assessments": created_assessments, "reference_plans": created_references}


def _ensure_demo_plans(conn: sqlite3.Connection) -> dict:
    """为演示患者陈建国/林晓雯补齐审核生效的合成计划与任务实例（幂等）；陈建国补一条已完成反馈。"""
    from types import SimpleNamespace

    from .services import feedback as feedback_svc
    from .services import plans as plan_svc

    med = conn.execute("SELECT * FROM accounts WHERE username = 'medical_zhang' AND role = 'medical'").fetchone()
    if med is None:
        return {"plans_created": 0, "feedback_created": 0}
    today = timeutil.today_shanghai()
    start = today
    review = today + timedelta(days=13)
    end = today + timedelta(days=27)
    created_plans = 0
    created_feedback = 0
    for username in ("patient_chen", "patient_lin"):
        patient = conn.execute("SELECT p.* FROM patients p JOIN accounts a ON a.id = p.account_id WHERE a.username = ?", (username,)).fetchone()
        if patient is None:
            continue
        active = conn.execute("SELECT id FROM plan_versions WHERE patient_id = ? AND status = 'active' ORDER BY version_no DESC LIMIT 1", (int(patient["id"]),)).fetchone()
        if active is not None:
            plan_id = int(active["id"])
        else:
            aid = conn.execute("SELECT id FROM assessments WHERE patient_id = ? ORDER BY assessed_at DESC, id DESC LIMIT 1", (int(patient["id"]),)).fetchone()
            rid = conn.execute("SELECT id FROM reference_plans WHERE patient_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", (int(patient["id"]),)).fetchone()
            if aid is None or rid is None:
                continue
            refs = [f"assessment:{int(aid['id'])}", f"reference_plan:{int(rid['id'])}"]
            payload = {
                "overall_goal": "循序渐进恢复日常活动能力，提升训练执行稳定性并降低跌倒风险。",
                "start_date": start.isoformat(), "end_date": end.isoformat(), "review_date": review.isoformat(),
                "precautions": "训练需家属陪同；出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。",
                "change_summary": "演示种子：根据合成评估与参考方案生成的首版人工计划，经医护审核生效。",
                "tasks": [
                    {
                        "task_code": "T01", "name": "关节活动与肌力训练", "instructions": "按参考方案进行低强度关节活动与肌力练习，动作缓慢，组间充分休息。",
                        "frequency_per_day": 1, "schedule_times": ["09:00"], "duration_minutes": 15,
                        "precautions": "出现头晕、胸闷或明显疼痛时立即停止并联系医护。", "completion_criteria": "按动作要点完成计划组数，无明显不适。",
                        "rationale": "依据当前评估的康复目标与参考方案建议活动安排。", "evidence_refs": refs, "needs_professional_supplement": False,
                    },
                    {
                        "task_code": "T02", "name": "坐站转移与短距离步行", "instructions": "在安全环境与家属陪同下进行辅助下坐站转移和短距离步行；如感不适立即坐下休息并联系医护。",
                        "frequency_per_day": 2, "schedule_times": ["10:00", "16:00"], "duration_minutes": 10,
                        "precautions": "如感头晕或明显不适立即停止并联系医护。", "completion_criteria": "安全完成当日两次练习，无跌倒或明显不适。",
                        "rationale": "围绕评估中的功能与活动目标安排低强度练习。", "evidence_refs": refs, "needs_professional_supplement": False,
                    },
                ],
                "open_questions": [],
            }
            draft = plan_svc.create_manual_draft(conn, med, patient, payload)
            plan_svc.submit_plan(conn, med, int(draft["id"]))
            plan_svc.review_plan(conn, med, int(draft["id"]), "approve", SimpleNamespace(comment="演示种子：资料完整，已核对任务与注意事项，同意生效。", confirm_self_review=True))
            plan_id = int(draft["id"])
            created_plans += 1
        if username == "patient_chen" and conn.execute("SELECT COUNT(*) AS n FROM task_feedback WHERE patient_id = ?", (int(patient["id"]),)).fetchone()["n"] == 0:
            inst = conn.execute(
                "SELECT i.id FROM task_instances i WHERE i.plan_version_id = ? AND i.scheduled_date = ? AND i.status = 'pending' AND NOT EXISTS (SELECT 1 FROM task_feedback f WHERE f.task_instance_id = i.id) ORDER BY i.id LIMIT 1",
                (plan_id, today.isoformat()),
            ).fetchone()
            if inst is not None:
                feedback_svc.create_patient_feedback(conn, patient, int(inst["id"]), SimpleNamespace(feedback_state="completed", tags=[], note="演示种子：今日已完成首次训练，动作顺畅，无明显不适。", reporter="self"))
                created_feedback += 1
    return {"plans_created": created_plans, "feedback_created": created_feedback}


def seed_demo(conn: sqlite3.Connection, force: bool = False) -> dict:
    """写入演示账号；若已有非管理员账号且非 force，则跳过。调用方负责事务。"""
    admin = account_svc.ensure_admin(conn)
    non_admin = conn.execute("SELECT COUNT(*) AS n FROM accounts WHERE role != 'admin'").fetchone()["n"]
    if non_admin and not force:
        clinical = _ensure_demo_clinical(conn)
        plans = _ensure_demo_plans(conn)
        return {"seeded": False, "reason": "已有非管理员账号，跳过账号种子；补齐演示临床资料/计划", "medical": 0, "patients": 0, "clinical": clinical, "plans": plans}
    if non_admin and force:
        # 补齐缺失项，不覆盖已有账号/密码
        now = timeutil.now_iso()
        existing = {r["username"].lower() for r in conn.execute("SELECT username FROM accounts")}
        med_created = 0
        for item in DEMO_MEDICAL:
            username = item["username"].lower()
            if username in existing:
                continue
            active = item["status"] == "active"
            conn.execute(
                """
                INSERT INTO accounts(username, password_hash, role, display_name, title, status, created_at, reviewed_by, reviewed_at)
                VALUES (?, ?, 'medical', ?, ?, ?, ?, ?, ?)
                """,
                (username, security.hash_password(DEMO_MEDICAL_PASSWORD), item["display_name"], item["title"], item["status"], now, admin["id"] if active else None, now if active else None),
            )
            med_created += 1
        med = {"created": med_created, "skipped": len(DEMO_MEDICAL) - med_created}
    else:
        med = _insert_demo_medical(conn, admin)
    pat = _insert_demo_patients(conn, admin)
    clinical = _ensure_demo_clinical(conn)
    plans = _ensure_demo_plans(conn)
    return {"seeded": True, "medical": med, "patients": pat, "clinical": clinical, "plans": plans}


def reset_database() -> None:
    """备份旧库（如有）→ 删除新库 → 重建并写入演示数据。"""
    db_file = config.db_path()
    prepare_database(db_file)  # 旧儿童库会先被移动到 legacy/
    for suffix in ("", "-wal", "-shm"):
        target = Path(str(db_file) + suffix)
        if target.exists():
            target.unlink()
    prepare_database(db_file)
    conn = connect(db_file)
    try:
        admin = account_svc.ensure_admin(conn)
        result = seed_demo(conn, force=True)
        print(json.dumps({"db": str(db_file), "admin": admin["username"], "seed": result}, ensure_ascii=False))
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="家康演示种子")
    parser.add_argument("--reset", action="store_true", help="清空新库并重建演示数据（旧儿童库会先备份）")
    parser.add_argument("--force", action="store_true", help="补齐缺失的演示账号（不覆盖已有密码）")
    args = parser.parse_args()
    if args.reset:
        reset_database()
        return
    db_file = prepare_database()
    conn = connect(db_file)
    try:
        admin = account_svc.ensure_admin(conn)
        result = seed_demo(conn, force=args.force)
        print(json.dumps({"db": str(db_file), "admin": admin["username"], "seed": result}, ensure_ascii=False))
    finally:
        conn.close()


if __name__ == "__main__":
    main()
