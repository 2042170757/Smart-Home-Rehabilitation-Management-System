# -*- coding: utf-8 -*-
"""统一错误响应：{ "error": { "code", "message", "details"? } }。"""
from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("jiakang")


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Any = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def error_body(code: str, message: str, details: Any = None) -> dict:
    body: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details is not None:
        body["error"]["details"] = details
    return body


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status_code, content=error_body(exc.code, exc.message, exc.details))

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, exc: RequestValidationError):
        details = []
        for err in exc.errors():
            details.append({
                "loc": [str(p) for p in err.get("loc", [])],
                "msg": err.get("msg", "参数不合法"),
                "type": err.get("type", "validation_error"),
            })
        return JSONResponse(status_code=422, content=error_body("VALIDATION_ERROR", "请求参数不合法，请检查后重试", details))

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_request: Request, exc: StarletteHTTPException):
        code = "NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR"
        message = "请求的资源不存在" if exc.status_code == 404 else str(exc.detail or "请求失败")
        return JSONResponse(status_code=exc.status_code, content=error_body(code, message))

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        request_id = getattr(request.state, "request_id", None)
        logger.exception("unhandled error request_id=%s path=%s", request_id, request.url.path)
        return JSONResponse(status_code=500, content=error_body("INTERNAL_ERROR", "服务器内部错误，请稍后重试"))
