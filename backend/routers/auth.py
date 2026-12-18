# -*- coding: utf-8 -*-
"""认证：注册、登录、退出、me、修改密码。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request, Response, status

from .. import config, security
from ..db import get_db
from ..deps import current_token, get_current_account
from ..errors import ApiError
from ..schemas import ChangePasswordRequest, LoginRequest, RegisterRequest
from ..services import accounts as svc
from ..services.patients import get_patient_for_account, patient_public

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=config.session_cookie_name(),
        value=token,
        httponly=True,
        samesite="lax",
        secure=config.cookie_secure(),
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=config.session_cookie_name(), path="/")


def _session_payload(conn: sqlite3.Connection, account: sqlite3.Row) -> dict:
    patient = None
    redirect = "/"
    if account["role"] == "patient":
        prow = get_patient_for_account(conn, int(account["id"]))
        patient = patient_public(prow)
        redirect = "/app/home" if patient["profile_complete"] else "/app/profile"
    elif account["role"] == "medical":
        redirect = "/workbench"
    elif account["role"] == "admin":
        redirect = "/admin/accounts"
    return {"account": svc.account_public(account), "patient": patient, "redirect": redirect}


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest, request: Request, conn: sqlite3.Connection = Depends(get_db)):
    result = svc.register(conn, payload, request=request)
    result["account"] = svc.account_public(result["account"])
    return result


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response, conn: sqlite3.Connection = Depends(get_db)):
    limiter = request.app.state.login_limiter
    result = svc.authenticate(conn, limiter, payload.username, payload.password, request=request)
    _set_session_cookie(response, result["token"])
    account = result["account"]
    payload_out = _session_payload(conn, account)
    return payload_out


@router.post("/logout")
def logout(request: Request, response: Response, conn: sqlite3.Connection = Depends(get_db)):
    token = current_token(request)
    account = None
    try:
        account = svc.session_account(conn, token) if token else None
    except sqlite3.Error:
        account = None
    if account is not None:
        svc.logout(conn, token, request=request)
    else:
        # 即使会话已过期也撤销对应令牌（如有）
        if token:
            from .. import timeutil
            conn.execute(
                "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
                (timeutil.now_iso(), security.hash_token(token)),
            )
    _clear_session_cookie(response)
    return {"message": "已退出登录"}


@router.get("/me")
def me(account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    return _session_payload(conn, account)


@router.post("/change-password")
def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    response: Response,
    account: sqlite3.Row = Depends(get_current_account),
    conn: sqlite3.Connection = Depends(get_db),
):
    new_token = svc.change_password(conn, account, payload.current_password, payload.new_password, request=request)
    _set_session_cookie(response, new_token)
    return {"message": "密码已修改，其他设备的登录已失效"}
