# -*- coding: utf-8 -*-
"""FastAPI 应用工厂：初始化数据库/内置管理员/演示种子、统一错误、请求 ID 与路由。"""
from __future__ import annotations

import logging
import threading
import uuid

from fastapi import FastAPI, Request

from . import config, db, timeutil
from .db import get_db  # noqa: F401  (re-export for tests)
from .errors import install_error_handlers
from .routers import admin, auth, feedback, followups, medical, patient, plans, stage
from .services.accounts import LoginRateLimiter, ensure_admin
from .services import llm_gateway as llm_gateway_svc
from .services import rules as rules_svc
from .services import rules_config as rules_config_svc

logger = logging.getLogger("jiakang")


def create_app() -> FastAPI:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    db.prepare_database()
    conn = db.connect()
    try:
        ensure_admin(conn)
        rules_config_svc.ensure_default_config(conn)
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
        description="基于 LLM 的家庭康复智能管理系统后端（P0 全流程：账号与权限、临床资料、计划审核、反馈与规则跟进、站内消息、阶段快照/分析/调整草案、配置版本与 LLM 网关审计）",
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
    app.include_router(followups.medical_router)
    app.include_router(followups.patient_router)
    app.include_router(followups.admin_router)
    app.include_router(stage.router)

    @app.get("/api/health", tags=["system"])
    def health():
        return {
            "status": "ok",
            "service": "jiakang-backend",
            "version": "1.1.0",
            "slice": "P0-7",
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
            "note": "P0 切片 1–7：账号、临床、计划审核、任务反馈与规则跟进、站内消息、同意范围内提醒调整、阶段快照/LLM 阶段分析与调整草案审核生效；P1 为统计报告、关怀建议、预约/上门、WebRTC 视频与 CV 受控试点。",
        }

    # 轻量内置巡检线程：到期 + 宽限仍无反馈 → T-05 核实跟进；可用 PATROL_ENABLED=0 关闭，间隔由 PATROL_INTERVAL_SECONDS 控制。
    if config.patrol_enabled():
        stop_event = threading.Event()

        def _patrol_loop() -> None:
            while not stop_event.wait(config.patrol_interval_seconds()):
                patrol_conn = db.connect()
                try:
                    result = rules_svc.run_patrol(patrol_conn)
                    if result.get("created"):
                        logger.info("patrol created followups: %s", result.get("created"))
                except Exception:  # 巡检失败不影响 API；下一轮继续
                    logger.exception("patrol failed")
                finally:
                    patrol_conn.close()

        threading.Thread(target=_patrol_loop, name="jiakang-patrol", daemon=True).start()
        app.state.patrol_stop = stop_event

    return app
