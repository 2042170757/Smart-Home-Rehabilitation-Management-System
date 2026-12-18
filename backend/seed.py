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
from pathlib import Path

from . import config, security, timeutil
from .db import connect, prepare_database
from .services import accounts as account_svc
from .services import patients as patient_svc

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


def seed_demo(conn: sqlite3.Connection, force: bool = False) -> dict:
    """写入演示账号；若已有非管理员账号且非 force，则跳过。调用方负责事务。"""
    admin = account_svc.ensure_admin(conn)
    non_admin = conn.execute("SELECT COUNT(*) AS n FROM accounts WHERE role != 'admin'").fetchone()["n"]
    if non_admin and not force:
        return {"seeded": False, "reason": "已有非管理员账号，跳过演示种子", "medical": 0, "patients": 0}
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
    return {"seeded": True, "medical": med, "patients": pat}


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
