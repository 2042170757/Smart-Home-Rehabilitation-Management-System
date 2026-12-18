# -*- coding: utf-8 -*-
"""阶段快照、阶段分析与调整草案路由（P0 切片 7）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request

from ..db import get_db
from ..deps import require_medical
from ..schemas import SnapshotCreateRequest
from ..services import patients as patient_svc
from ..services import stage as stage_svc

router = APIRouter(prefix="/api/medical", tags=["stage"])


@router.get("/patients/{patient_id}/snapshots")
def snapshots(patient_id: int, _account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    return stage_svc.list_snapshots(conn, patient_id)


@router.post("/patients/{patient_id}/snapshots", status_code=201)
def create_snapshot(patient_id: int, payload: SnapshotCreateRequest, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    patient = patient_svc.get_visible_patient(conn, patient_id)
    result = stage_svc.create_snapshot(conn, account, patient, payload, request=request)
    return result


@router.get("/snapshots/{snapshot_id}")
def snapshot_detail(snapshot_id: int, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    row = stage_svc._load_snapshot_row(conn, snapshot_id)
    patient_svc.get_visible_patient(conn, int(row["patient_id"]))
    detail = stage_svc._snapshot_detail(conn, row)
    detail["allowed"] = {
        "analyze": True,
        "adjust_draft": bool(detail["analyses"] and detail["analyses"][0]["conclusion"] == "adjust_draft" and not detail["adjustment_plans"]),
    }
    detail["active_plan"] = None
    active = conn.execute("SELECT id, version_no, status FROM plan_versions WHERE patient_id = ? AND status = 'active'", (int(row["patient_id"]),)).fetchone()
    if active is not None:
        detail["active_plan"] = dict(active)
    return {"snapshot": detail}


@router.post("/snapshots/{snapshot_id}/analyze")
def analyze(snapshot_id: int, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    result = stage_svc.analyze_snapshot(conn, account, snapshot_id, request=request)
    return result


@router.post("/analyses/{analysis_id}/adjustment-draft", status_code=201)
def adjustment_draft(analysis_id: int, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    plan = stage_svc.generate_adjustment_draft(conn, account, analysis_id, request=request)
    return {"message": plan.pop("message", "调整草案已生成"), "plan": plan}
