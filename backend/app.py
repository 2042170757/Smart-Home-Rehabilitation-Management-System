# -*- coding: utf-8 -*-
"""FastAPI 应用工厂：初始化数据库/内置管理员/演示种子、统一错误、请求 ID 与路由。"""
from __future__ import annotations

import logging
import uuid

from fastapi import FastAPI, Request

from . import config, db, timeutil
from .db import get_db  # noqa: F401  (re-export for tests)
from .errors import install_error_handlers
from .routers import admin, auth, feedback, medical, patient, plans
from .services.accounts import LoginRateLimiter, ensure_admin
from .services import llm_gateway as llm_gateway_svc

logger = logging.getLogger("jiakang")


def create_app() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    db.prepare_database()
    conn = db.connect()
    try:
        ensure_admin(conn)
        if config.auto_seed():
            from .seed import seed_demo

            try:
                result = seed_demo(conn)
                if result.get("seeded"):
                    logger.info("demo seed applied: %s", result)
            except Exception:  # 种子失败不阻断服务启动，但记录错误
                logger.exception("demo seed failed")
    finally:
        conn.close()

    app = FastAPI(
        title="家康 · 家庭康复智能管理系统",
        description="基于 LLM 的家庭康复智能管理系统后端（P0：账号审核、角色权限、患者档案、临床资料、计划版本与审核、任务反馈与不适高优跟进、结构化 LLM 网关调用审计）",
        version="1.1.0",
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    app.state.login_limiter = LoginRateLimiter()

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        return response

    install_error_handlers(app)
    app.include_router(auth.router)
    app.include_router(admin.router)
    app.include_router(patient.router)
    app.include_router(medical.router)
    app.include_router(plans.medical_router)
    app.include_router(plans.patient_router)
    app.include_router(feedback.patient_router)
    app.include_router(feedback.medical_router)

    @app.get("/api/health", tags=["system"])
    def health():
        return {
            "status": "ok",
            "service": "jiakang-backend",
            "version": "1.1.0",
            "slice": "P0-5",
            "time": timeutil.now_iso(),
        }

    @app.get("/api/health/llm", tags=["system"])
    def llm_health():
        """内部 LLM 网关健康检查：仅返回非敏感摘要（模式/模型/提示版本/是否配置）。"""
        return llm_gateway_svc.gateway_health()

    @app.get("/", include_in_schema=False)
    def root():
        return {
            "name": "家康 · 家庭康复智能管理系统",
            "status": "running",
            "health": "/api/health",
            "docs": "/api/docs",
            "note": "P0 切片 1–5：账号审核、患者档案、评估/参考方案、人工/AI 计划与审核、任务实例、三态反馈/更正/医护补录、不适高优跟进；规则跟进/消息/阶段分析等后续切片接入。",
        }

    return app
