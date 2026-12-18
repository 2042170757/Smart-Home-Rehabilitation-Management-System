"""Rehab Python data backend (:8000) — FastAPI + SQLite.

Single source of truth for the parent app's ``/api/integration/*`` calls:
family-code login, assessment summaries, treatment plans, daily tracking,
scale tasks/results and rehabilitation prescriptions.

Run from the ``backend/`` directory::

    python -m uvicorn main:app --port 8000
    python main.py

or from the repository root::

    python -m uvicorn main:app --app-dir backend --port 8000

The SQLite file defaults to ``backend/data/rehab.db`` (created and seeded on
first start).  ``REHAB_DB_PATH`` overrides it (used by ``smoke_test.py``).
"""

from __future__ import annotations

import json
import logging
import math
import os
import time
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import unquote

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

try:  # imported as ``backend.main`` (python -m backend.main / uvicorn backend.main:app)
    from . import db as database
    from .common import epoch_now, hash_family_code, iso_now, new_id
except ImportError:  # top-level module (uvicorn main:app --app-dir backend, python main.py)
    import db as database  # type: ignore[no-redef]
    from common import epoch_now, hash_family_code, iso_now, new_id  # type: ignore[no-redef]


logging.basicConfig(
    level=os.environ.get("REHAB_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("rehab.api")

RISK_LABELS = {
    "high": "高风险",
    "medium": "中风险",
    "low": "低风险",
    "none": "暂无风险",
}
FEEDBACK_TYPES = ("ack", "progress", "completed", "question")
CORS_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
CORS_HEADERS = "Content-Type, Authorization, X-Requested-With, Accept, Origin"


# ── Errors / request parsing ───────────────────────────────────────────

class BodyError(Exception):
    """Raised for malformed or incomplete JSON request bodies (mapped to 400)."""


def error_response(status_code: int, message: str) -> JSONResponse:
    """Error payload compatible with the old Node backend (error/status) and
    FastAPI conventions (detail)."""
    return JSONResponse(
        status_code=status_code,
        content={"error": message, "status": "error", "detail": message},
    )


async def json_body(request: Request) -> dict:
    raw = await request.body()
    if not raw or not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        raise BodyError("请求体不是合法的 JSON")
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise BodyError("请求体必须是 JSON 对象")
    return data


def _as_text(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, (int, float)):
        return str(value)
    return ""


def _optional_text(value: Any) -> str | None:
    text = _as_text(value)
    return text or None


def required_text(body: dict, key: str) -> str:
    value = _as_text(body.get(key))
    if not value:
        raise BodyError(f"缺少必填字段: {key}")
    return value


def _to_number(value: Any, default: Any = 0) -> Any:
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, (int, float)):
        num: Any = value
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return default
        try:
            num = float(text)
        except ValueError:
            return default
    else:
        return default
    try:
        if not math.isfinite(float(num)):
            return default
    except (TypeError, ValueError, OverflowError):
        return default
    if isinstance(num, float) and num.is_integer():
        return int(num)
    return num


def _optional_number(value: Any) -> Any:
    if value is None:
        return None
    return _to_number(value, None)


_TRUTHY_STRINGS = {"true", "1", "yes", "y", "on", "是", "佩戴", "已佩戴", "worn"}
_FALSY_STRINGS = {
    "false",
    "0",
    "no",
    "n",
    "off",
    "否",
    "未佩戴",
    "not worn",
    "none",
    "null",
    "",
}


def _normalize_bool(value: Any, default: bool = False) -> bool:
    """Best-effort boolean coercion for JSON / form values."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        try:
            if not math.isfinite(float(value)):
                return default
        except (TypeError, ValueError, OverflowError):
            return default
        return value != 0
    if isinstance(value, str):
        text = value.strip().lower()
        if text in _TRUTHY_STRINGS:
            return True
        if text in _FALSY_STRINGS:
            return False
    return default


def _clamp_number(value: Any, low: float, high: float, default: Any) -> Any:
    """Coerce to a finite number clamped to ``[low, high]`` (fallback default)."""
    num = _to_number(value, None)
    if num is None:
        num = default
    if num is None:
        return None
    num = max(low, min(high, num))
    if isinstance(num, float):
        num = round(num, 2)
        if num.is_integer():
            num = int(num)
    return num


def _normalize_str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        try:
            value = json.loads(text)
        except (ValueError, TypeError):
            return [text]
    if not isinstance(value, (list, tuple)):
        return []
    result: list[str] = []
    for item in value:
        if item is None:
            continue
        text = str(item).strip()
        if text:
            result.append(text)
    return result


def _normalize_translated(value: Any) -> str | None:
    """Persist translated content as a JSON string (frontend parses it)."""
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return None


def _normalize_exercises(value: Any) -> list[dict]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return []
    if not isinstance(value, list):
        return []
    result: list[dict] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        result.append(
            {
                "name": _as_text(item.get("name")),
                "duration": _to_number(item.get("duration"), 0),
                "completed": bool(item.get("completed", False)),
            }
        )
    return result


def _normalize_symptoms(value: Any) -> dict:
    """Normalize the tracking ``symptoms`` JSON.

    The four legacy keys are always present, keeping existing clients and
    responses compatible.  Optional brace / sleep fields are preserved only
    when the caller supplies them (old payloads keep their original shape;
    absent optional keys are omitted rather than invented):

      brace_worn: bool
      brace_hours: number clamped to 0..24
      brace_skin_issue: str (empty -> "无")
      sleep: number clamped to 1..5
    """
    defaults = {
        "pain_level": 0,
        "pain_location": "",
        "abnormal_symptoms": [],
        "mood": 0,
    }
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return defaults
    if not isinstance(value, dict):
        return defaults

    symptoms: dict[str, Any] = {
        "pain_level": _to_number(value.get("pain_level"), 0),
        "pain_location": _as_text(value.get("pain_location")),
        "abnormal_symptoms": _normalize_str_list(value.get("abnormal_symptoms")),
        "mood": _to_number(value.get("mood"), 0),
    }
    # Optional fields: include when present (False / 0 are valid values).
    if value.get("brace_worn") is not None:
        symptoms["brace_worn"] = _normalize_bool(value.get("brace_worn"))
    if value.get("brace_hours") is not None:
        symptoms["brace_hours"] = _clamp_number(value.get("brace_hours"), 0, 24, 0)
    if value.get("brace_skin_issue") is not None:
        symptoms["brace_skin_issue"] = _as_text(value.get("brace_skin_issue")) or "无"
    if value.get("sleep") is not None:
        symptoms["sleep"] = _clamp_number(value.get("sleep"), 1, 5, 3)
    return symptoms


def _loads(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


def _loads_list(raw: Any) -> list:
    value = _loads(raw, [])
    return value if isinstance(value, list) else []


def _loads_dict(raw: Any) -> dict:
    value = _loads(raw, {})
    return value if isinstance(value, dict) else {}


# ── Row serializers (field names match src/services/types.ts) ──────────

ASSESSMENT_SELECT = """
SELECT a.summary_id, a.patient_id,
       COALESCE(f.display_name, a.patient_name) AS patient_name,
       a.patient_name AS stored_patient_name,
       a.session_id, a.risk_level, a.risk_label, a.summary_text,
       a.concerns, a.recommendations, a.translated_summary_text, a.created_at
FROM assessments a
LEFT JOIN family_links f ON f.patient_id = a.patient_id
"""


def assessment_payload(row: Any) -> dict:
    return {
        "summary_id": row["summary_id"],
        "patient_id": row["patient_id"],
        "patient_name": row["patient_name"],
        "session_id": row["session_id"],
        "risk_level": row["risk_level"],
        "risk_label": row["risk_label"],
        "summary_text": row["summary_text"],
        "concerns": _loads_list(row["concerns"]),
        "recommendations": _loads_list(row["recommendations"]),
        "translated_summary_text": row["translated_summary_text"],
        "created_at": row["created_at"],
    }


def plan_payload(row: Any) -> dict:
    return {
        "plan_id": row["plan_id"],
        "patient_id": row["patient_id"],
        "patient_name": row["patient_name"],
        "therapist_name": row["therapist_name"],
        "plan_content": row["plan_content"],
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "translated_plan_content": row["translated_plan_content"],
    }


def tracking_payload(row: Any) -> dict:
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "patient_name": row["patient_name"],
        "tracking_date": row["tracking_date"],
        "exercises_completed": _loads_list(row["exercises_completed"]),
        "total_duration_min": row["total_duration_min"],
        "symptoms": _loads_dict(row["symptoms"]),
        "notes": row["notes"],
        "submitted_at": row["submitted_at"],
    }


def scale_result_payload(row: Any) -> dict:
    return {
        "task_id": row["task_id"],
        "patient_id": row["patient_id"],
        "session_id": row["session_id"],
        "scale_id": row["scale_id"],
        "status": row["status"],
        "scale_data": _loads(row["scale_data"], None) if row["scale_data"] is not None else None,
        "created_at": row["created_at"],
        "submitted_at": row["submitted_at"],
    }


def prescription_payload(row: Any) -> dict:
    return {
        "id": row["id"],
        "patient_id": row["patient_id"],
        "session_id": row["session_id"],
        "title": row["title"],
        "content": row["content"],
        "status": row["status"],
        "created_by": row["created_by"],
        "created_at": int(row["created_at"]),
        "updated_at": int(row["updated_at"]),
    }


def _profile_for(conn: Any, patient_id: str) -> Any:
    return conn.execute(
        "SELECT * FROM family_links WHERE patient_id = ?", (patient_id,)
    ).fetchone()


# ── Assessment search helpers ──────────────────────────────────────────

def _search_candidates(raw: str) -> list[str]:
    """Candidate spellings for a search term.

    FastAPI already URL-decodes query parameters; this additionally tolerates
    double-encoded names and trims surrounding whitespace.
    """
    candidates: list[str] = []
    current = raw or ""
    for _ in range(3):
        current = current.strip()
        if current and current not in candidates:
            candidates.append(current)
        if "%" not in current:
            break
        decoded = unquote(current).strip()
        if not decoded or decoded == current:
            break
        current = decoded
    return candidates


def _row_matches_name(row: Any, candidates: list[str], *, partial: bool) -> bool:
    names = [
        name.strip()
        for name in (row["patient_name"], row["stored_patient_name"])
        if isinstance(name, str) and name.strip()
    ]
    if not names:
        return False
    for candidate in candidates:
        needle = candidate.casefold()
        for name in names:
            haystack = name.casefold()
            if needle in haystack if partial else haystack == needle:
                return True
    return False


# ── Application ────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(_app: FastAPI):
    database.init_db()
    logger.info("Rehab data backend ready (db=%s)", database.get_db_path())
    yield


app = FastAPI(
    title="Smart Home Rehab Data Backend",
    description=(
        "FastAPI + SQLite data backend for the Smart Home Rehabilitation "
        "Management System (family login, assessments, plans, tracking, "
        "scales and prescriptions)."
    ),
    version="1.0.0",
    lifespan=lifespan,
)


@app.middleware("http")
async def cors_middleware(request: Request, call_next):
    """Wildcard CORS for every route, including 204 preflight responses."""
    if request.method == "OPTIONS":
        requested_headers = request.headers.get("access-control-request-headers")
        return Response(
            status_code=204,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": CORS_METHODS,
                "Access-Control-Allow-Headers": requested_headers or CORS_HEADERS,
                "Access-Control-Max-Age": "86400",
            },
        )
    response = await call_next(request)
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = CORS_METHODS
    response.headers["Access-Control-Allow-Headers"] = CORS_HEADERS
    response.headers["Access-Control-Expose-Headers"] = "*"
    return response


@app.exception_handler(BodyError)
async def _body_error_handler(_request: Request, exc: BodyError):
    return error_response(400, str(exc))


@app.exception_handler(RequestValidationError)
async def _validation_error_handler(_request: Request, exc: RequestValidationError):
    logger.info("Request validation failed: %s", exc.errors())
    return error_response(400, "请求参数不合法")


# ── Health / root ──────────────────────────────────────────────────────

@app.get("/health")
@app.get("/api/integration/health")
def health():
    try:
        with database.connection() as conn:
            conn.execute("SELECT 1").fetchone()
            marker = conn.execute(
                "SELECT value FROM meta WHERE key = 'seeded'"
            ).fetchone()
    except Exception:  # pragma: no cover - defensive
        logger.exception("Health check failed: database unavailable")
        return JSONResponse(
            status_code=503,
            content={"status": "error", "service": "rehab-backend", "database": "unavailable"},
        )
    return {
        "status": "ok",
        "service": "rehab-backend",
        "database": "ok",
        "seeded": bool(marker and marker["value"] == "1"),
        "time": iso_now(),
    }


@app.get("/")
def root():
    return {
        "service": "rehab-data-backend",
        "status": "ok",
        "api_prefix": "/api/integration",
        "health": "/api/integration/health",
        "docs": "/docs",
    }


# ── 1) Family login ────────────────────────────────────────────────────

@app.post("/api/integration/family/login")
async def family_login(request: Request):
    body = await json_body(request)
    code = _as_text(body.get("family_code"))
    if not code:
        return error_response(400, "请输入家庭码")

    code_hash = hash_family_code(code)
    with database.connection() as conn:
        row = conn.execute(
            "SELECT * FROM family_links WHERE family_code_hash = ?", (code_hash,)
        ).fetchone()
    if row is None:
        return error_response(404, "未找到该家庭码对应的档案，请核对后重试")

    return {
        "patient_id": row["patient_id"],
        "display_name": row["display_name"],
        "sex": row["sex"],
        "age": row["age"],
        "height_cm": row["height_cm"],
        "session_id": f"session_{row['patient_id']}_{int(time.time() * 1000)}",
    }


# ── 2–5) Assessments ───────────────────────────────────────────────────

@app.get("/api/integration/assessment/summary/{patient_id}")
def assessment_summary(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        row = conn.execute(
            ASSESSMENT_SELECT
            + " WHERE a.patient_id = ? ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1",
            (pid,),
        ).fetchone()
    if row is None:
        # The frontend treats 404 as "no assessment yet"; the body is JSON null.
        return JSONResponse(status_code=404, content=None)
    return assessment_payload(row)


@app.get("/api/integration/assessment/history/{patient_id}")
def assessment_history(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            ASSESSMENT_SELECT
            + " WHERE a.patient_id = ? ORDER BY a.created_at DESC, a.rowid DESC",
            (pid,),
        ).fetchall()
    return [assessment_payload(row) for row in rows]


@app.get("/api/integration/assessment/search")
def assessment_search(name: str = ""):
    candidates = _search_candidates(name)
    if not candidates:
        return []
    with database.connection() as conn:
        rows = conn.execute(
            ASSESSMENT_SELECT + " ORDER BY a.created_at DESC, a.rowid DESC"
        ).fetchall()

    # Exact (case-insensitive) name match first; fall back to a substring
    # search so partial names from the chatbot layer still resolve.
    matched = [row for row in rows if _row_matches_name(row, candidates, partial=False)]
    if not matched:
        matched = [row for row in rows if _row_matches_name(row, candidates, partial=True)]
    return [assessment_payload(row) for row in matched]


@app.post("/api/integration/assessment/push", status_code=201)
async def assessment_push(request: Request):
    body = await json_body(request)
    patient_id = required_text(body, "patient_id")
    with database.connection() as conn:
        profile = _profile_for(conn, patient_id)
        patient_name = _optional_text(body.get("patient_name")) or (
            profile["display_name"] if profile else None
        )
        risk_level = (_optional_text(body.get("risk_level")) or "none").lower()
        risk_label = _optional_text(body.get("risk_label")) or RISK_LABELS.get(
            risk_level, "评估完成"
        )
        session_id = _optional_text(body.get("session_id")) or (
            f"session_{patient_id}_eval_{int(time.time() * 1000)}"
        )
        summary_id = new_id("asm_")
        concerns = _normalize_str_list(body.get("concerns"))
        recommendations = _normalize_str_list(body.get("recommendations"))
        translated = _normalize_translated(body.get("translated_summary_text"))
        created_at = iso_now()
        conn.execute(
            "INSERT INTO assessments "
            "(summary_id, patient_id, patient_name, session_id, risk_level, risk_label, "
            " summary_text, concerns, recommendations, translated_summary_text, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                summary_id,
                patient_id,
                patient_name,
                session_id,
                risk_level,
                risk_label,
                _as_text(body.get("summary_text")),
                json.dumps(concerns, ensure_ascii=False),
                json.dumps(recommendations, ensure_ascii=False),
                translated,
                created_at,
            ),
        )
        row = conn.execute(
            ASSESSMENT_SELECT + " WHERE a.summary_id = ?", (summary_id,)
        ).fetchone()
    return assessment_payload(row)


# ── 6–7) Treatment plans ───────────────────────────────────────────────

@app.get("/api/integration/plan/pending/{patient_id}")
def plan_pending(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM plans WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC",
            (pid,),
        ).fetchall()
    return [plan_payload(row) for row in rows]


@app.post("/api/integration/plan/push", status_code=201)
async def plan_push(request: Request):
    body = await json_body(request)
    patient_id = required_text(body, "patient_id")
    plan_content = required_text(body, "plan_content")
    with database.connection() as conn:
        profile = _profile_for(conn, patient_id)
        patient_name = _optional_text(body.get("patient_name")) or (
            profile["display_name"] if profile else None
        )
        plan_id = new_id("plan_")
        conn.execute(
            "INSERT INTO plans "
            "(plan_id, patient_id, patient_name, therapist_name, plan_content, status, "
            " translated_plan_content, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                plan_id,
                patient_id,
                patient_name,
                _optional_text(body.get("therapist_name")),
                plan_content,
                _optional_text(body.get("status")) or "pending",
                _normalize_translated(body.get("translated_plan_content")),
                iso_now(),
                None,
            ),
        )
        row = conn.execute("SELECT * FROM plans WHERE plan_id = ?", (plan_id,)).fetchone()
    return plan_payload(row)


@app.patch("/api/integration/plan/{plan_id}/status")
async def plan_status(plan_id: str, request: Request):
    body = await json_body(request)
    status = required_text(body, "status")
    pid = plan_id.strip()
    with database.connection() as conn:
        cur = conn.execute(
            "UPDATE plans SET status = ?, updated_at = ? WHERE plan_id = ?",
            (status, iso_now(), pid),
        )
        if cur.rowcount == 0:
            return error_response(404, "未找到该处方")
        row = conn.execute("SELECT * FROM plans WHERE plan_id = ?", (pid,)).fetchone()
    return plan_payload(row)


# ── 8) Daily tracking ──────────────────────────────────────────────────

@app.post("/api/integration/tracking/submit", status_code=201)
async def tracking_submit(request: Request):
    body = await json_body(request)
    patient_id = required_text(body, "patient_id")
    tracking_date = required_text(body, "tracking_date")
    with database.connection() as conn:
        profile = _profile_for(conn, patient_id)
        patient_name = _optional_text(body.get("patient_name")) or (
            profile["display_name"] if profile else None
        )
        exercises = _normalize_exercises(body.get("exercises_completed"))
        total_duration = _to_number(body.get("total_duration_min"), 0)
        if total_duration < 0:
            total_duration = 0
        symptoms = _normalize_symptoms(body.get("symptoms"))
        notes = _optional_text(body.get("notes")) or ""
        submitted_at = iso_now()
        # Same patient + tracking_date = upsert.  The existing row id is kept
        # so repeated submissions on one day update a single record.
        conn.execute(
            "INSERT INTO tracking "
            "(id, patient_id, patient_name, tracking_date, exercises_completed, "
            " total_duration_min, symptoms, notes, submitted_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(patient_id, tracking_date) DO UPDATE SET "
            " patient_name = excluded.patient_name, "
            " exercises_completed = excluded.exercises_completed, "
            " total_duration_min = excluded.total_duration_min, "
            " symptoms = excluded.symptoms, "
            " notes = excluded.notes, "
            " submitted_at = excluded.submitted_at",
            (
                new_id("trk_"),
                patient_id,
                patient_name,
                tracking_date,
                json.dumps(exercises, ensure_ascii=False),
                total_duration,
                json.dumps(symptoms, ensure_ascii=False),
                notes,
                submitted_at,
            ),
        )
        row = conn.execute(
            "SELECT id FROM tracking WHERE patient_id = ? AND tracking_date = ?",
            (patient_id, tracking_date),
        ).fetchone()
    return {"status": "ok", "id": row["id"]}


@app.get("/api/integration/tracking/{patient_id}")
def tracking_list(patient_id: str, request: Request):
    pid = patient_id.strip()
    params = request.query_params
    date_from = _optional_text(params.get("from"))
    date_to = _optional_text(params.get("to"))

    sql = "SELECT * FROM tracking WHERE patient_id = ?"
    args: list[Any] = [pid]
    if date_from:
        sql += " AND tracking_date >= ?"
        args.append(date_from)
    if date_to:
        sql += " AND tracking_date <= ?"
        args.append(date_to)
    sql += " ORDER BY tracking_date DESC, submitted_at DESC, rowid DESC"

    with database.connection() as conn:
        rows = conn.execute(sql, args).fetchall()
    return [tracking_payload(row) for row in rows]


# ── 9–13) Scales ───────────────────────────────────────────────────────

@app.get("/api/integration/scale/pending/{patient_id}")
def scale_pending(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            "SELECT task_id, patient_id, patient_name, session_id, scale_id, status, created_at "
            "FROM scale_tasks WHERE patient_id = ? AND status = 'pending' "
            "ORDER BY created_at DESC, rowid DESC",
            (pid,),
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/integration/scale/push", status_code=201)
async def scale_push(request: Request):
    body = await json_body(request)
    patient_id = required_text(body, "patient_id")
    scale_id = required_text(body, "scale_id")
    with database.connection() as conn:
        profile = _profile_for(conn, patient_id)
        patient_name = _optional_text(body.get("patient_name")) or (
            profile["display_name"] if profile else None
        )
        session_id = _optional_text(body.get("session_id")) or f"scale_session_{new_id('')}"
        task_id = new_id("task_")
        conn.execute(
            "INSERT INTO scale_tasks "
            "(task_id, patient_id, patient_name, session_id, scale_id, status, scale_data, created_at, submitted_at) "
            "VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)",
            (task_id, patient_id, patient_name, session_id, scale_id, iso_now()),
        )
    return {"task_id": task_id, "status": "pending", "scale_id": scale_id}


@app.post("/api/integration/scale/submit")
async def scale_submit(request: Request):
    body = await json_body(request)
    task_id = required_text(body, "task_id")
    if body.get("scale_data") is None:
        raise BodyError("缺少必填字段: scale_data")
    scale_data = json.dumps(body.get("scale_data"), ensure_ascii=False)
    submitted_at = iso_now()

    with database.connection() as conn:
        # Conditional update makes a concurrent double-submit safe: only one
        # request can flip pending -> completed.
        cur = conn.execute(
            "UPDATE scale_tasks SET status = 'completed', scale_data = ?, submitted_at = ? "
            "WHERE task_id = ? AND status = 'pending'",
            (scale_data, submitted_at, task_id),
        )
        if cur.rowcount == 0:
            row = conn.execute(
                "SELECT status FROM scale_tasks WHERE task_id = ?", (task_id,)
            ).fetchone()
            if row is None:
                return error_response(404, "未找到该量表任务")
            return error_response(409, "该量表已提交")
    return {"status": "completed", "task_id": task_id}


# NOTE: ``by-patient`` is registered before the ``{session_id}`` route so the
# two result lookups can never shadow each other.
@app.get("/api/integration/scale/results/by-patient/{patient_id}")
def scale_results_by_patient(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            "SELECT task_id, patient_id, session_id, scale_id, status, scale_data, created_at, submitted_at "
            "FROM scale_tasks WHERE patient_id = ? AND status = 'completed' "
            "ORDER BY COALESCE(submitted_at, created_at) DESC, created_at DESC, rowid DESC",
            (pid,),
        ).fetchall()
    return [scale_result_payload(row) for row in rows]


@app.get("/api/integration/scale/results/{session_id}")
def scale_results_by_session(session_id: str):
    sid = session_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            "SELECT task_id, patient_id, session_id, scale_id, status, scale_data, created_at, submitted_at "
            "FROM scale_tasks WHERE session_id = ? "
            "ORDER BY created_at DESC, rowid DESC",
            (sid,),
        ).fetchall()
    return [scale_result_payload(row) for row in rows]


# ── 14–15) Prescriptions ───────────────────────────────────────────────

@app.get("/api/integration/patient/{patient_id}/prescriptions")
def patient_prescriptions(patient_id: str):
    pid = patient_id.strip()
    with database.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC",
            (pid,),
        ).fetchall()
    prescriptions = [prescription_payload(row) for row in rows]
    return {"patient_id": pid, "prescriptions": prescriptions, "total": len(prescriptions)}


@app.post("/api/integration/patient/prescriptions/feedback")
async def prescription_feedback(request: Request):
    body = await json_body(request)
    prescription_id = required_text(body, "prescription_id")
    patient_id = required_text(body, "patient_id")
    feedback_type = required_text(body, "feedback_type").lower()
    if feedback_type not in FEEDBACK_TYPES:
        return error_response(400, "feedback_type 必须是 ack|progress|completed|question 之一")
    content = _optional_text(body.get("content"))
    rating = _optional_number(body.get("rating"))
    feedback_id = new_id("fb_")
    created_at = iso_now()

    with database.connection() as conn:
        exists = conn.execute(
            "SELECT id FROM prescriptions WHERE id = ?", (prescription_id,)
        ).fetchone()
        if exists is None:
            return error_response(404, "未找到该处方")
        with database.immediate_transaction(conn):
            conn.execute(
                "INSERT INTO prescription_feedback "
                "(id, prescription_id, patient_id, feedback_type, content, rating, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (feedback_id, prescription_id, patient_id, feedback_type, content, rating, created_at),
            )
            if feedback_type == "completed":
                # Parent confirmed completion -> mark the prescription completed.
                conn.execute(
                    "UPDATE prescriptions SET status = 'completed', updated_at = ? WHERE id = ?",
                    (epoch_now(), prescription_id),
                )
    return {"id": feedback_id}


# ── Startup ────────────────────────────────────────────────────────────

# Eagerly create/seed the database at import time too, so the app is ready
# even when imported without running the ASGI lifespan (e.g. unit tests).
database.init_db()


if __name__ == "__main__":
    host = _optional_text(os.environ.get("HOST")) or "127.0.0.1"
    try:
        port = int(os.environ.get("PORT") or "8000")
    except ValueError:
        port = 8000
    uvicorn.run(app, host=host, port=port)
