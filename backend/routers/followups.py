# -*- coding: utf-8 -*-
"""跟进状态机、巡检、站内消息与配置路由（P0 切片 6）。"""
from __future__ import annotations

import sqlite3

from fastapi import APIRouter, Depends, Request

from ..db import get_db
from ..deps import get_current_account, require_admin, require_medical
from ..schemas import ConfigUpdateRequest, FollowupReasonRequest, FollowupResolveRequest
from ..services import messages as messages_svc
from ..services import rules as rules_svc
from ..services import rules_config as config_svc

medical_router = APIRouter(prefix="/api/medical", tags=["followups"])
patient_router = APIRouter(prefix="/api/patient", tags=["messages"])
admin_router = APIRouter(prefix="/api/admin", tags=["config"])


@medical_router.get("/followups/{followup_id}")
def followup_detail(followup_id: int, _account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    return {"followup": rules_svc.get_followup_detail(conn, followup_id)}


@medical_router.post("/followups/{followup_id}/start")
def followup_start(followup_id: int, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    f = rules_svc.start_followup(conn, account, followup_id, request=request)
    return {"message": "已开始处理该跟进", "followup": f}


@medical_router.post("/followups/{followup_id}/pending-confirmation")
def followup_pending(followup_id: int, payload: FollowupReasonRequest, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    f = rules_svc.pending_confirmation_followup(conn, account, followup_id, payload, request=request)
    return {"message": "已转人工确认", "followup": f}


@medical_router.post("/followups/{followup_id}/resolve")
def followup_resolve(followup_id: int, payload: FollowupResolveRequest, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    f = rules_svc.resolve_followup(conn, account, followup_id, payload, request=request)
    return {"message": "跟进已解决，处理说明与人工确认已记录", "followup": f}


@medical_router.post("/followups/{followup_id}/cancel")
def followup_cancel(followup_id: int, payload: FollowupReasonRequest, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    f = rules_svc.cancel_followup(conn, account, followup_id, payload, request=request)
    return {"message": "跟进已取消，原因已记录", "followup": f}


@medical_router.post("/followups/{followup_id}/reopen")
def followup_reopen(followup_id: int, payload: FollowupReasonRequest, request: Request, account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    f = rules_svc.reopen_followup(conn, account, followup_id, payload, request=request)
    return {"message": "已重开跟进，原因已记录", "followup": f}


@medical_router.post("/patrol")
def run_patrol(request: Request, _account: sqlite3.Row = Depends(require_medical), conn: sqlite3.Connection = Depends(get_db)):
    result = rules_svc.run_patrol(conn, request=request)
    return {"message": f"巡检完成：检查 {result['checked']} 条到期未反馈任务，新建 {result['created']} 条核实跟进", **result}


@medical_router.get("/messages")
def medical_messages(account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "medical":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅医护可访问医护消息")
    return messages_svc.list_messages(conn, account)


@medical_router.post("/messages/{message_id}/read")
def medical_message_read(message_id: int, account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "medical":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅医护可访问医护消息")
    return messages_svc.mark_read(conn, account, message_id)


@medical_router.post("/messages/read-all")
def medical_messages_read_all(account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "medical":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅医护可访问医护消息")
    return messages_svc.mark_all_read(conn, account)


@patient_router.get("/messages")
def patient_messages(account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "patient":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅患者/家属可访问患者消息")
    return messages_svc.list_messages(conn, account)


@patient_router.post("/messages/{message_id}/read")
def patient_message_read(message_id: int, account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "patient":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅患者/家属可访问患者消息")
    return messages_svc.mark_read(conn, account, message_id)


@patient_router.post("/messages/read-all")
def patient_messages_read_all(account: sqlite3.Row = Depends(get_current_account), conn: sqlite3.Connection = Depends(get_db)):
    if account["role"] != "patient":
        from ..errors import ApiError

        raise ApiError(403, "FORBIDDEN", "仅患者/家属可访问患者消息")
    return messages_svc.mark_all_read(conn, account)


@admin_router.get("/config")
def admin_config(_admin: sqlite3.Row = Depends(require_admin), conn: sqlite3.Connection = Depends(get_db)):
    current = config_svc.get_current_config(conn)
    return {"current": current, "history": config_svc.list_config_versions(conn)}


@admin_router.put("/config")
def admin_config_update(payload: ConfigUpdateRequest, request: Request, admin: sqlite3.Row = Depends(require_admin), conn: sqlite3.Connection = Depends(get_db)):
    current = config_svc.update_config(conn, admin, payload.config, payload.note, request=request)
    return {"message": f"配置已保存为 v{current['version_no']}；历史版本保留，旧触发与消息继续引用当时版本。", "current": current, "history": config_svc.list_config_versions(conn)}
