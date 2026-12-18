# -*- coding: utf-8 -*-
"""FastAPI 依赖：会话、三类角色与患者对象级守卫。"""
from __future__ import annotations

import sqlite3
from typing import Callable

from fastapi import Depends, Request

from . import config
from .db import get_db
from .errors import ApiError
from .services.accounts import session_account
from .services.patients import get_patient_for_account


def current_token(request: Request) -> str | None:
    return request.cookies.get(config.session_cookie_name())


def get_current_account(request: Request, conn: sqlite3.Connection = Depends(get_db)) -> sqlite3.Row:
    account = session_account(conn, current_token(request))
    if account is None:
        raise ApiError(401, "UNAUTHENTICATED", "登录已失效或未登录，请重新登录")
    return account


def require_roles(*roles: str) -> Callable:
    def _dependency(account: sqlite3.Row = Depends(get_current_account)) -> sqlite3.Row:
        if account["role"] not in roles:
            raise ApiError(403, "FORBIDDEN", "当前账号无权执行该操作")
        return account

    return _dependency


require_patient = require_roles("patient")
require_medical = require_roles("medical")
require_admin = require_roles("admin")


def get_current_patient(
    account: sqlite3.Row = Depends(require_patient),
    conn: sqlite3.Connection = Depends(get_db),
) -> sqlite3.Row:
    return get_patient_for_account(conn, int(account["id"]))
