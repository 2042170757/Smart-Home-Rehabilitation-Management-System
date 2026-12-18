# -*- coding: utf-8 -*-
"""内部结构化 LLM 网关调用、审计（llm_invocations）与错误映射（P0 切片 3）。"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from typing import Any

import httpx

from .. import config, timeutil
from ..db import transaction
from ..errors import ApiError

LLM_PURPOSES = ("plan-draft", "stage-analysis", "adjustment-draft")
_PURPOSE_LABELS = {
    "plan-draft": "首版计划草案",
    "stage-analysis": "阶段分析",
    "adjustment-draft": "调整草案",
}


def _canonical(payload: Any) -> str:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def _input_hash(payload: Any) -> str:
    return hashlib.sha256(_canonical(payload).encode("utf-8")).hexdigest()


def _input_summary(payload: Any) -> dict:
    """只存结构摘要，绝不把整段患者文本塞进摘要；完整输入哈希用于追溯。"""
    summary: dict[str, Any] = {}
    if not isinstance(payload, dict):
        return summary
    summary["keys"] = sorted(str(k) for k in payload.keys())
    snapshot = payload.get("snapshot")
    if isinstance(snapshot, dict):
        summary["snapshot_id"] = snapshot.get("id")
        facts = snapshot.get("facts")
        summary["fact_count"] = len(facts) if isinstance(facts, list) else 0
    assessment = payload.get("assessment")
    if isinstance(assessment, dict):
        summary["assessment_id"] = assessment.get("id")
    refs = payload.get("reference_plans")
    if isinstance(refs, list):
        summary["reference_plan_ids"] = [r.get("id") for r in refs if isinstance(r, dict)]
    base = payload.get("base_plan")
    if isinstance(base, dict):
        summary["base_version_id"] = base.get("version_id")
    constraints = payload.get("constraints")
    if isinstance(constraints, dict):
        summary["constraints"] = {k: constraints[k] for k in ("start_date", "end_date", "review_date", "next_review_date") if k in constraints}
    return summary


def _post_gateway(path: str, payload: dict, timeout: int) -> tuple[int, Any]:
    with httpx.Client(timeout=timeout) as client:
        response = client.post(
            f"{config.llm_gateway_url()}{path}",
            headers={"x-internal-token": config.llm_internal_token(), "Content-Type": "application/json"},
            json=payload,
        )
    try:
        body = response.json()
    except ValueError:
        body = None
    return response.status_code, body


def _get_gateway_health() -> tuple[int, Any]:
    with httpx.Client(timeout=config.llm_health_timeout_seconds()) as client:
        response = client.get(f"{config.llm_gateway_url()}/health")
    try:
        body = response.json()
    except ValueError:
        body = None
    return response.status_code, body


def gateway_health() -> dict:
    """返回给前端/运维的非敏感摘要；网关不可达时不抛错，标记 reachable=false。"""
    try:
        status_code, body = _get_gateway_health()
    except Exception:
        return {"reachable": False, "llm": False, "mode": "unknown", "error": "LLM 网关不可达，请确认网关服务已启动"}
    if status_code != 200 or not isinstance(body, dict):
        return {"reachable": False, "llm": False, "mode": "unknown", "error": f"LLM 网关健康检查失败（HTTP {status_code}）"}
    data = dict(body)
    data["reachable"] = True
    return data


def _finish_invocation(
    conn: sqlite3.Connection,
    invocation_id: int,
    *,
    status: str,
    latency_ms: int,
    model: str | None = None,
    prompt_version: str | None = None,
    output: Any = None,
    error_code: str | None = None,
    error_message: str | None = None,
    retry_count: int = 0,
) -> None:
    with transaction(conn, immediate=True):
        conn.execute(
            """
            UPDATE llm_invocations
            SET status = ?, latency_ms = ?, model = COALESCE(?, model), prompt_version = COALESCE(?, prompt_version),
                output_json = ?, error_code = ?, error_message = ?, retry_count = ?, finished_at = ?
            WHERE id = ?
            """,
            (
                status,
                latency_ms,
                model,
                prompt_version,
                json.dumps(output, ensure_ascii=False) if output is not None else None,
                error_code,
                error_message[:500] if error_message else None,
                max(0, int(retry_count)),
                timeutil.now_iso(),
                invocation_id,
            ),
        )


def call_llm(
    conn: sqlite3.Connection,
    purpose: str,
    payload: dict,
    *,
    patient_id: int | None = None,
    related_type: str | None = None,
    related_id: str | int | None = None,
    created_by_account_id: int | None = None,
) -> dict:
    """调用内部 LLM 网关并写入调用审计。

    成功返回 {"data": 结构化输出, "meta": 模型/提示版本/重试信息, "invocation_id": 调用ID}。
    失败时写入失败审计并抛 ApiError；调用方应提供人工/模板降级路径，不得让业务数据停留在半成品。
    """
    if purpose not in LLM_PURPOSES:
        raise ApiError(400, "INVALID_LLM_PURPOSE", "未知的 LLM 用途")
    if not isinstance(payload, dict):
        raise ApiError(400, "INVALID_LLM_PAYLOAD", "LLM 输入必须为 JSON 对象")

    payload_hash = _input_hash(payload)
    summary = _input_summary(payload)
    with transaction(conn, immediate=True):
        cur = conn.execute(
            """
            INSERT INTO llm_invocations(purpose, patient_id, input_hash, input_summary_json, status,
                                         related_type, related_id, created_by_account_id, created_at)
            VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
            """,
            (
                purpose,
                patient_id,
                payload_hash,
                json.dumps(summary, ensure_ascii=False),
                related_type,
                str(related_id) if related_id is not None else None,
                created_by_account_id,
                timeutil.now_iso(),
            ),
        )
        invocation_id = int(cur.lastrowid)

    started = time.monotonic()
    try:
        status_code, body = _post_gateway(f"/internal/llm/{purpose}", payload, config.llm_timeout_seconds())
    except httpx.TimeoutException:
        latency = int((time.monotonic() - started) * 1000)
        _finish_invocation(conn, invocation_id, status="timeout", latency_ms=latency, error_code="LLM_TIMEOUT", error_message="AI 网关响应超时")
        raise ApiError(504, "LLM_TIMEOUT", "AI 服务响应超时，请稍后重试，或改由医护人工编写；未生成任何计划。", {"invocation_id": invocation_id})
    except Exception as exc:  # 网络/配置/意外错误统一记为不可用，不泄露内部细节
        latency = int((time.monotonic() - started) * 1000)
        _finish_invocation(conn, invocation_id, status="error", latency_ms=latency, error_code="LLM_UNAVAILABLE", error_message=str(exc))
        raise ApiError(503, "LLM_UNAVAILABLE", "AI 服务暂时不可用，请稍后重试，或改由医护人工编写；未生成任何计划。", {"invocation_id": invocation_id})

    latency = int((time.monotonic() - started) * 1000)
    if status_code == 200 and isinstance(body, dict) and "data" in body:
        meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
        attempts = meta.get("attempts") if isinstance(meta.get("attempts"), int) else 1
        _finish_invocation(
            conn,
            invocation_id,
            status="success",
            latency_ms=latency,
            model=meta.get("model"),
            prompt_version=meta.get("prompt_version"),
            output=body.get("data"),
            retry_count=max(0, attempts - 1),
        )
        return {"data": body.get("data"), "meta": meta, "invocation_id": invocation_id}

    error = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    upstream_code = str(error.get("code") or "LLM_UPSTREAM_ERROR")
    upstream_message = str(error.get("message") or f"AI 网关返回 HTTP {status_code}")
    details = error.get("details")

    if upstream_code == "LLM_INVALID_OUTPUT":
        inv_status, api_status, api_code = "invalid_output", 422, "LLM_INVALID_OUTPUT"
        friendly = "模型输出未通过结构/证据校验，已自动重试仍不合格；请改由医护人工编写或稍后重试，未生成任何计划。"
    elif upstream_code in ("LLM_TIMEOUT", "LLM_ABORTED"):
        inv_status, api_status, api_code = "timeout", 504, "LLM_TIMEOUT"
        friendly = "AI 服务响应超时，请稍后重试，或改由医护人工编写；未生成任何计划。"
    elif upstream_code == "LLM_NOT_CONFIGURED":
        inv_status, api_status, api_code = "error", 503, "LLM_NOT_CONFIGURED"
        friendly = "AI 模型尚未配置；请联系管理员配置模型，或改由医护人工编写；未生成任何计划。"
    elif upstream_code == "UNAUTHORIZED":
        inv_status, api_status, api_code = "error", 503, "LLM_GATEWAY_UNAUTHORIZED"
        friendly = "AI 网关内部凭证不一致，请联系管理员检查配置；当前可改由医护人工编写，未生成任何计划。"
    else:
        inv_status, api_status, api_code = "error", 502, "LLM_UPSTREAM_ERROR"
        friendly = "AI 服务调用失败，请稍后重试，或改由医护人工编写；未生成任何计划。"

    _finish_invocation(
        conn,
        invocation_id,
        status=inv_status,
        latency_ms=latency,
        model=None,
        prompt_version=None,
        error_code=api_code,
        error_message=upstream_message,
    )
    raise ApiError(
        api_status,
        api_code,
        friendly,
        {"invocation_id": invocation_id, "upstream_code": upstream_code, "upstream_message": upstream_message[:300], "details": details},
    )


def list_invocations(conn: sqlite3.Connection, *, patient_id: int | None = None, limit: int = 50) -> list[dict]:
    """内部/测试查询调用审计；当前不通过公开 API 暴露（后续可做管理员/运维只读页）。"""
    limit = max(1, min(int(limit), 200))
    if patient_id is None:
        rows = conn.execute("SELECT * FROM llm_invocations ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM llm_invocations WHERE patient_id = ? ORDER BY id DESC LIMIT ?", (patient_id, limit)).fetchall()
    items = []
    for row in rows:
        item = dict(row)
        for key in ("input_summary_json", "output_json"):
            if item.get(key):
                try:
                    item[key] = json.loads(item[key])
                except (TypeError, ValueError):
                    pass
        items.append(item)
    return items


def mark_invocation_invalid(conn: sqlite3.Connection, invocation_id: int, message: str) -> None:
    """Python 二次校验（证据归属/日期/任务结构）失败时，把已返回的调用改记为 invalid_output。"""
    with transaction(conn, immediate=True):
        conn.execute(
            """
            UPDATE llm_invocations
            SET status = 'invalid_output', error_code = 'LLM_INVALID_OUTPUT', error_message = ?, finished_at = ?
            WHERE id = ? AND status = 'success'
            """,
            ((message or "Python 二次校验失败")[:500], timeutil.now_iso(), invocation_id),
        )


def link_invocation_related(conn: sqlite3.Connection, invocation_id: int, related_type: str, related_id: str | int) -> None:
    """把已完成的调用关联到实际生成的业务对象（如 plan_version）。"""
    with transaction(conn, immediate=True):
        conn.execute(
            "UPDATE llm_invocations SET related_type = ?, related_id = ? WHERE id = ?",
            (related_type, str(related_id), invocation_id),
        )
