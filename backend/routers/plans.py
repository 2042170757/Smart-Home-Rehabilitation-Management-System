# -*- coding: utf-8 -*-
"""计划版本与审核路由（P0 切片 4）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request

from ..db import get_db
from ..deps import get_current_patient, require_medical
from ..schemas import PlanAiDraftRequest, PlanContentRequest, PlanReviewRequest
from ..services import clinical as clinical_svc
from ..services import patients as patient_svc
from ..services import plans as plan_svc

medical_router = APIRouter(prefix="/api/medical", tags=["plans"])
patient_router = APIRouter(prefix="/api/patient", tags=["patient-plan"])


@medical_router.get("/patients/{patient_id}/plans")
def list_plans(
    patient_id: int,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = patient_svc.get_visible_patient(conn, patient_id)
    readiness = clinical_svc.readiness(conn, patient_id)
    versions = plan_svc.list_versions(conn, patient_id)
    active = next((v for v in versions if v["status"] == "active"), None)
    latest = versions[0] if versions else None
    return {
        "patient": patient_svc.patient_public(patient),
        "readiness": readiness,
        "versions": versions,
        "active_plan_id": active["id"] if active else None,
        "latest_plan_id": latest["id"] if latest else None,
    }


@medical_router.post("/patients/{patient_id}/plans", status_code=201)
def create_manual_plan(
    patient_id: int,
    payload: PlanContentRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = patient_svc.get_visible_patient(conn, patient_id)
    plan = plan_svc.create_manual_draft(conn, account, patient, payload, request=request)
    return {"message": "人工草案已保存为草稿；请核对并提交审核，未审核不生效。", "plan": plan}


@medical_router.post("/patients/{patient_id}/plans/ai-draft", status_code=201)
def generate_ai_plan(
    patient_id: int,
    payload: PlanAiDraftRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = patient_svc.get_visible_patient(conn, patient_id)
    plan = plan_svc.generate_ai_draft(conn, account, patient, payload, request=request)
    return {"message": plan.pop("message", "AI 草案已生成并保存为草稿；请医护核对后提交审核，未审核不生效。"), "plan": plan}


@medical_router.get("/plans/{plan_id}")
def plan_detail(
    plan_id: int,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return {"plan": plan_svc.get_plan_detail(conn, plan_id, account)}


@medical_router.put("/plans/{plan_id}")
def update_plan_draft(
    plan_id: int,
    payload: PlanContentRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    plan = plan_svc.update_draft(conn, account, plan_id, payload, request=request)
    return {"message": "草稿已保存；提交前仍可继续修改。", "plan": plan}


@medical_router.post("/plans/{plan_id}/submit")
def submit_plan(
    plan_id: int,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    plan = plan_svc.submit_plan(conn, account, plan_id, request=request)
    return {"message": plan.pop("message", "已提交审核"), "plan": plan}


@medical_router.post("/plans/{plan_id}/approve")
def approve_plan(
    plan_id: int,
    payload: PlanReviewRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    plan = plan_svc.review_plan(conn, account, plan_id, "approve", payload, request=request)
    return {"message": plan.pop("message", "计划已审核通过并生效"), "plan": plan}


@medical_router.post("/plans/{plan_id}/reject")
def reject_plan(
    plan_id: int,
    payload: PlanReviewRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    plan = plan_svc.review_plan(conn, account, plan_id, "reject", payload, request=request)
    return {"message": plan.pop("message", "计划已驳回"), "plan": plan}


@patient_router.get("/plan")
def my_plan(
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return plan_svc.patient_plan(conn, int(patient["id"]))
