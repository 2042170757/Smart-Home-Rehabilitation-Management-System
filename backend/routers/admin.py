# -*- coding: utf-8 -*-
"""管理员：账号审核/启停/重置密码、账号与配置审计。不访问临床业务数据。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Query, Request

from ..db import get_db
from ..deps import require_admin
from ..schemas import RejectRequest
from ..services import accounts as svc

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _row_for_admin(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    return svc.account_public(row)


@router.get("/overview")
def overview(_admin: sqlite3.Row = Depends(require_admin), conn: sqlite3.Connection = Depends(get_db)):
    return svc.admin_overview(conn)


@router.get("/accounts")
def accounts(
    role: str | None = Query(default=None),
    status: str | None = Query(default=None),
    q: str | None = Query(default=None),
    _admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    if role is not None and role not in ("patient", "medical", "admin"):
        return {"accounts": [], "total": 0}
    if status is not None and status not in ("pending", "active", "disabled", "rejected"):
        return {"accounts": [], "total": 0}
    rows = svc.list_accounts(conn, role=role, status=status, q=q)
    return {"accounts": rows, "total": len(rows)}


@router.get("/audit")
def audit(
    limit: int = Query(default=100, ge=1, le=300),
    _admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    return {"items": svc.admin_audit(conn, limit=limit)}


@router.post("/accounts/{account_id}/approve")
def approve(
    account_id: int,
    request: Request,
    admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = svc.approve_account(conn, admin, account_id, request=request)
    return {"account": _row_for_admin(conn, row), "message": f"已通过 {row['username']} 的注册申请，账号现在可以登录"}


@router.post("/accounts/{account_id}/reject")
def reject(
    account_id: int,
    payload: RejectRequest,
    request: Request,
    admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = svc.reject_account(conn, admin, account_id, payload.reason, request=request)
    return {"account": _row_for_admin(conn, row), "message": f"已拒绝 {row['username']} 的注册申请"}


@router.post("/accounts/{account_id}/disable")
def disable(
    account_id: int,
    request: Request,
    admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = svc.disable_account(conn, admin, account_id, request=request)
    return {"account": _row_for_admin(conn, row), "message": f"已停用 {row['username']}，现有会话已失效"}


@router.post("/accounts/{account_id}/enable")
def enable(
    account_id: int,
    request: Request,
    admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    row = svc.enable_account(conn, admin, account_id, request=request)
    return {"account": _row_for_admin(conn, row), "message": f"已启用 {row['username']}"}


@router.post("/accounts/{account_id}/reset-password")
def reset_password(
    account_id: int,
    request: Request,
    admin: sqlite3.Row = Depends(require_admin),
    conn: sqlite3.Connection = Depends(get_db),
):
    return svc.reset_password(conn, admin, account_id, request=request)
