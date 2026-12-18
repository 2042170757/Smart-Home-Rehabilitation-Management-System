# -*- coding: utf-8 -*-
"""执行反馈与不适跟进路由（P0 切片 5）。"""
from __future__ import annotations

import sqlite3
from typing import Optional

from fastapi import APIRouter, Depends, Request

from ..db import get_db
from ..deps import get_current_patient, require_medical
from ..schemas import FeedbackBackfillRequest, FeedbackCorrectRequest, FeedbackCreateRequest
from ..services import feedback as feedback_svc
from ..services import patients as patient_svc

patient_router = APIRouter(prefix="/api/patient", tags=["feedback"])
medical_router = APIRouter(prefix="/api/medical", tags=["feedback"])


@patient_router.post("/task-instances/{instance_id}/feedback", status_code=201)
def create_feedback(
    instance_id: int,
    payload: FeedbackCreateRequest,
    request: Request,
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.create_patient_feedback(conn, patient, instance_id, payload, request=request)


@patient_router.put("/feedback/{feedback_id}")
def correct_feedback(
    feedback_id: int,
    payload: FeedbackCorrectRequest,
    request: Request,
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.correct_patient_feedback(conn, patient, feedback_id, payload, request=request)


@patient_router.get("/history")
def history(
    days: int = 14,
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.feedback_history(conn, int(patient["id"]), days=days, for_medical=False)


@medical_router.get("/followups")
def followups(
    status: str = "all",
    priority: Optional[str] = None,
    patient_id: Optional[int] = None,
    limit: int = 100,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.list_followups(conn, status=status, priority=priority, patient_id=patient_id, limit=limit)


@medical_router.get("/patients/{patient_id}/feedback-history")
def patient_history(
    patient_id: int,
    days: int = 14,
    _account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    patient = patient_svc.get_visible_patient(conn, patient_id)
    data = feedback_svc.feedback_history(conn, patient_id, days=days, for_medical=True)
    data["patient"] = patient_svc.patient_public(patient)
    return data


@medical_router.post("/task-instances/{instance_id}/feedback", status_code=201)
def backfill_feedback(
    instance_id: int,
    payload: FeedbackBackfillRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.backfill_feedback(conn, account, instance_id, payload, request=request)


@medical_router.put("/feedback/{feedback_id}")
def correct_feedback_medical(
    feedback_id: int,
    payload: FeedbackCorrectRequest,
    request: Request,
    account: sqlite3.Row = Depends(require_medical),
    conn: sqlite3.Connection = Depends(get_db),
):
    return feedback_svc.correct_medical_feedback(conn, account, feedback_id, payload, request=request)
