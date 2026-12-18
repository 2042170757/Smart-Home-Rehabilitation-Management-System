# -*- coding: utf-8 -*-
"""医护端（共享全部患者；本切片提供工作台概览、患者列表/详情与档案编辑）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Query, Request

from ..db import get_db
from ..deps import require_medical
from ..schemas import ProfileUpdateRequest
from ..services import patients as svc

router = APIRouter(prefix="/api/medical", tags=["medical"])


@router.get("/home")
def home(account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    return svc.medical_home(conn, account)


@router.get("/patients")
def patients(
    q: str | None = Query(default=None),
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    rows = svc.list_patients_for_medical(conn, q=q)
    return {"patients": rows, "total": len(rows)}


@router.get("/patients/{patient_id}")
def patient_detail(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return svc.patient_detail_for_medical(conn, patient_id)


@router.put("/patients/{patient_id}/profile")
def update_patient_profile(
    patient_id: int,
    payload: ProfileUpdateRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    svc.patient_detail_for_medical(conn, patient_id)  # 可见性校验（pending/rejected 不可见）
    patient = svc.get_patient_by_id(conn, patient_id)
    updated = svc.update_profile(conn, account, patient, payload, request=request)
    detail = svc.patient_detail_for_medical(conn, patient_id)
    return {"message": "患者档案已保存", "patient": updated, **detail}
