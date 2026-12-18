# -*- coding: utf-8 -*-
"""患者/家属端（仅本人；患者 ID 一律从会话推导）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request

from ..db import get_db
from ..deps import get_current_account, get_current_patient, require_patient
from ..schemas import PreferencesUpdateRequest, ProfileUpdateRequest
from ..services import patients as svc
from ..services import clinical as clinical_svc
from ..services.accounts import account_public

router = APIRouter(prefix="/api/patient", tags=["patient"])


def _profile_payload(conn: sqlite3.Connection, account: sqlite3.Row, patient: sqlite3.Row) -> dict:
    public = svc.patient_public(patient)
    return {
        "account": account_public(account),
        "patient": public,
        "profile_complete": public["profile_complete"],
        "missing_fields": public["missing_fields"],
    }


@router.get("/home")
def home(account: sqlite3.Row = Depends(require_patient), conn: sqlite3.Connection = Depends(get_db)):
    return svc.patient_home(conn, account)


@router.get("/clinical")
def clinical(
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return clinical_svc.patient_clinical(conn, int(patient["id"]))


@router.get("/profile")
def get_profile(
    account: sqlite3.Row = Depends(get_current_account),
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return _profile_payload(conn, account, patient)


@router.put("/profile")
def put_profile(
    payload: ProfileUpdateRequest,
    request: Request,
    account: sqlite3.Row = Depends(get_current_account),
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    updated = svc.update_profile(conn, account, patient, payload, request=request)
    patient_row = svc.get_patient_by_id(conn, int(updated["id"]))
    return {"message": "患者档案已保存", **_profile_payload(conn, account, patient_row)}


@router.get("/preferences")
def get_preferences(
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    return {
        "current": svc.preference_public(svc.current_preference(conn, int(patient["id"]))),
        "history": svc.preference_history(conn, int(patient["id"])),
    }


@router.put("/preferences")
def put_preferences(
    payload: PreferencesUpdateRequest,
    request: Request,
    account: sqlite3.Row = Depends(get_current_account),
    patient: sqlite3.Row = Depends(get_current_patient),
    conn: sqlite3.Connection = Depends(get_db),
):
    current = svc.update_preferences(conn, account, patient, payload, request=request)
    return {
        "message": "提醒偏好已保存（新版本已生成）",
        "preference": current,
        "history": svc.preference_history(conn, int(patient["id"])),
    }
