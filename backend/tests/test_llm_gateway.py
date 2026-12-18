# -*- coding: utf-8 -*-
from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend import config, db
from backend.errors import ApiError
from backend.services import llm_gateway


def _payload():
    return {
        "patient": {"patient_code": "P00001", "age": 38},
        "assessment": {"id": 11, "health_summary": "不应进入摘要的患者正文-敏感标记"},
        "reference_plans": [{"id": 22, "title": "参考方案"}],
        "constraints": {"start_date": "2026-12-19", "end_date": "2027-01-15", "review_date": "2027-01-02"},
    }


def _rows():
    conn = db.connect(config.db_path())
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM llm_invocations ORDER BY id").fetchall()]
    finally:
        conn.close()


def test_call_llm_success_records_audit_and_returns_meta(app, monkeypatch):
    def fake_post(path, payload, timeout):
        assert path == "/internal/llm/plan-draft"
        assert timeout == config.llm_timeout_seconds()
        return 200, {
            "data": {"overall_goal": "测试目标", "tasks": []},
            "meta": {"model": "deepseek-chat", "prompt_version": "plan_draft_v1", "attempts": 2, "purpose": "plan-draft"},
        }

    monkeypatch.setattr(llm_gateway, "_post_gateway", fake_post)
    conn = db.connect(config.db_path())
    try:
        result = llm_gateway.call_llm(
            conn,
            "plan-draft",
            _payload(),
            patient_id=None,
            related_type="plan_draft",
            related_id=7,
            created_by_account_id=None,
        )
    finally:
        conn.close()
    assert result["data"]["overall_goal"] == "测试目标"
    assert result["meta"]["attempts"] == 2
    assert isinstance(result["invocation_id"], int)
    rows = _rows()
    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == result["invocation_id"]
    assert row["purpose"] == "plan-draft"
    assert row["status"] == "success"
    assert row["model"] == "deepseek-chat" and row["prompt_version"] == "plan_draft_v1"
    assert row["retry_count"] == 1  # attempts 2 → 自动重试 1 次
    assert row["latency_ms"] is not None and row["latency_ms"] >= 0
    assert row["finished_at"] is not None and row["created_at"] is not None
    assert row["input_hash"] == llm_gateway._input_hash(_payload())
    assert len(row["input_hash"]) == 64
    assert json.loads(row["output_json"]) == {"overall_goal": "测试目标", "tasks": []}
    summary = json.loads(row["input_summary_json"])
    assert "敏感标记" not in json.dumps(summary, ensure_ascii=False)
    assert summary["assessment_id"] == 11 and summary["reference_plan_ids"] == [22]
    assert summary["constraints"]["review_date"] == "2027-01-02"


@pytest.mark.parametrize(
    "status_code,body,api_status,api_code,row_status",
    [
        (422, {"error": {"code": "LLM_INVALID_OUTPUT", "message": "bad", "details": {"attempts": 2, "errors": ["x"]}}}, 422, "LLM_INVALID_OUTPUT", "invalid_output"),
        (503, {"error": {"code": "LLM_NOT_CONFIGURED", "message": "no key"}}, 503, "LLM_NOT_CONFIGURED", "error"),
        (401, {"error": {"code": "UNAUTHORIZED", "message": "bad token"}}, 503, "LLM_GATEWAY_UNAUTHORIZED", "error"),
        (502, {"error": {"code": "LLM_UPSTREAM_ERROR", "message": "boom"}}, 502, "LLM_UPSTREAM_ERROR", "error"),
        (502, None, 502, "LLM_UPSTREAM_ERROR", "error"),
    ],
)
def test_call_llm_maps_gateway_errors_and_records_failure(app, monkeypatch, status_code, body, api_status, api_code, row_status):
    monkeypatch.setattr(llm_gateway, "_post_gateway", lambda path, payload, timeout: (status_code, body))
    conn = db.connect(config.db_path())
    try:
        with pytest.raises(ApiError) as excinfo:
            llm_gateway.call_llm(conn, "stage-analysis", {"snapshot": {"facts": [{"id": "feedback:1", "text": "x"}]}}, related_type="stage_snapshot", related_id=3)
    finally:
        conn.close()
    err = excinfo.value
    assert err.status_code == api_status and err.code == api_code
    assert "未生成任何计划" in err.message
    rows = _rows()
    assert len(rows) == 1
    row = rows[0]
    assert row["status"] == row_status
    assert row["error_code"] == api_code
    assert row["output_json"] is None
    assert row["finished_at"] is not None
    assert row["related_type"] == "stage_snapshot" and row["related_id"] == "3"
    if api_code == "LLM_INVALID_OUTPUT":
        assert err.details["details"]["errors"] == ["x"]
        assert row["error_code"] == "LLM_INVALID_OUTPUT"


def test_call_llm_timeout_and_network_errors_recorded(app, monkeypatch):
    def timeout(*_a, **_k):
        raise httpx.ReadTimeout("read timed out")

    monkeypatch.setattr(llm_gateway, "_post_gateway", timeout)
    conn = db.connect(config.db_path())
    try:
        with pytest.raises(ApiError) as e1:
            llm_gateway.call_llm(conn, "plan-draft", _payload())
    finally:
        conn.close()
    assert e1.value.status_code == 504 and e1.value.code == "LLM_TIMEOUT"
    assert _rows()[-1]["status"] == "timeout" and _rows()[-1]["error_code"] == "LLM_TIMEOUT"

    def offline(*_a, **_k):
        raise httpx.ConnectError("connection refused")

    monkeypatch.setattr(llm_gateway, "_post_gateway", offline)
    conn = db.connect(config.db_path())
    try:
        with pytest.raises(ApiError) as e2:
            llm_gateway.call_llm(conn, "plan-draft", _payload())
    finally:
        conn.close()
    assert e2.value.status_code == 503 and e2.value.code == "LLM_UNAVAILABLE"
    row = _rows()[-1]
    assert row["status"] == "error" and row["error_code"] == "LLM_UNAVAILABLE"


def test_unknown_purpose_rejected_without_invocation(app, monkeypatch):
    monkeypatch.setattr(llm_gateway, "_post_gateway", lambda *a, **k: (_ for _ in ()).throw(AssertionError("should not call")))
    conn = db.connect(config.db_path())
    try:
        with pytest.raises(ApiError) as excinfo:
            llm_gateway.call_llm(conn, "free-chat", {})
    finally:
        conn.close()
    assert excinfo.value.status_code == 400 and excinfo.value.code == "INVALID_LLM_PURPOSE"
    assert _rows() == []


def test_health_endpoint_reports_reachable_and_offline(app, monkeypatch):
    client = TestClient(app)
    monkeypatch.setattr(
        llm_gateway,
        "_get_gateway_health",
        lambda: (200, {"status": "ok", "mode": "mock", "llm": True, "model": "mock-deepseek", "prompt_versions": {"plan-draft": "plan_draft_v1"}}),
    )
    r = client.get("/api/health/llm")
    assert r.status_code == 200
    data = r.json()
    assert data["reachable"] is True and data["mode"] == "mock" and data["llm"] is True
    assert data["prompt_versions"]["plan-draft"] == "plan_draft_v1"

    def down():
        raise httpx.ConnectError("down")

    monkeypatch.setattr(llm_gateway, "_get_gateway_health", down)
    r2 = client.get("/api/health/llm")
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["reachable"] is False and d2["llm"] is False
    assert "不可达" in d2["error"]


def test_invocation_input_hash_is_stable_and_order_independent():
    a = {"b": 1, "a": {"y": 2, "x": 1}}
    b = {"a": {"x": 1, "y": 2}, "b": 1}
    assert llm_gateway._input_hash(a) == llm_gateway._input_hash(b)
    assert llm_gateway._input_hash(a) != llm_gateway._input_hash({"b": 2, "a": {"y": 2, "x": 1}})
