# -*- coding: utf-8 -*-
"""医护端（共享全部患者；本切片提供工作台概览、患者列表/详情与档案编辑）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Query, Request

from ..db import get_db
from ..deps import require_medical
from ..schemas import (
    AssessmentCorrectRequest,
    AssessmentCreateRequest,
    ProfileUpdateRequest,
    ReferencePlanCorrectRequest,
    ReferencePlanCreateRequest,
)
from ..services import clinical as clinical_svc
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


# ============================================================
# 临床资料：评估、参考方案、资料完整性（PLN-01～03）
# ============================================================


@router.get("/patients/{patient_id}/clinical")
def clinical_bundle(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    svc.get_visible_patient(conn, patient_id)
    bundle = clinical_svc.clinical_bundle(conn, patient_id)
    bundle["readiness"] = clinical_svc.readiness(conn, patient_id)
    return bundle


@router.get("/patients/{patient_id}/readiness")
def readiness(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return clinical_svc.readiness(conn, patient_id)


@router.get("/patients/{patient_id}/assessments")
def list_assessments(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    svc.get_visible_patient(conn, patient_id)
    rows = clinical_svc.list_assessments(conn, patient_id)
    return {"assessments": rows, "total": len(rows), "current_count": sum(1 for a in rows if a["is_current"])}


@router.post("/patients/{patient_id}/assessments", status_code=201)
def create_assessment(
    patient_id: int,
    payload: AssessmentCreateRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = svc.get_visible_patient(conn, patient_id)
    assessment = clinical_svc.create_assessment(conn, account, patient, payload, request=request)
    return {"message": "评估已保存", "assessment": assessment}


@router.post("/assessments/{assessment_id}/correct")
def correct_assessment(
    assessment_id: int,
    payload: AssessmentCorrectRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    assessment = clinical_svc.correct_assessment(conn, account, assessment_id, payload, request=request)
    return {"message": "评估更正已保存；原版本保留为历史", "assessment": assessment}


@router.get("/patients/{patient_id}/reference-plans")
def list_reference_plans(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    svc.get_visible_patient(conn, patient_id)
    rows = clinical_svc.list_reference_plans(conn, patient_id)
    return {"reference_plans": rows, "total": len(rows), "current_count": sum(1 for r in rows if r["is_current"])}


@router.post("/patients/{patient_id}/reference-plans", status_code=201)
def create_reference_plan(
    patient_id: int,
    payload: ReferencePlanCreateRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = svc.get_visible_patient(conn, patient_id)
    plan = clinical_svc.create_reference_plan(conn, account, patient, payload, request=request)
    return {"message": "参考方案已保存", "reference_plan": plan}


@router.post("/reference-plans/{reference_id}/correct")
def correct_reference_plan(
    reference_id: int,
    payload: ReferencePlanCorrectRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    plan = clinical_svc.correct_reference_plan(conn, account, reference_id, payload, request=request)
    return {"message": "参考方案更正已保存；原版本保留为历史", "reference_plan": plan}
