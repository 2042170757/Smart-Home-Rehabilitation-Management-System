#!/usr/bin/env python3
"""End-to-end smoke test for the Rehab FastAPI data backend (:8000).

Standard library only (urllib + sqlite3 + subprocess).  By default the script
starts its own uvicorn process on 127.0.0.1:8000 backed by a throw-away SQLite
file (``REHAB_DB_PATH``), exercises every endpoint listed in the backend
contract, inspects the SQLite file directly, restarts the server on the same
database to prove persistence / no duplicate seed rows, then shuts everything
down and removes the temporary data.  The default ``backend/data/rehab.db`` is
never touched.

Usage (from the repository root or from backend/)::

    python backend/smoke_test.py
    python backend/smoke_test.py --port 8010     # if 8000 is busy
    python backend/smoke_test.py --keep-db       # keep temp DB + server log

Exit code 0 = all checks passed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

try:  # make Chinese check labels render correctly on Windows consoles/pipes
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
except Exception:  # pragma: no cover
    pass

BACKEND_DIR = Path(__file__).resolve().parent
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
BASE_URL = ""
PASSED = 0

LOGIN_KEYS = {"patient_id", "display_name", "sex", "age", "height_cm", "session_id"}
ASSESSMENT_FIELDS = {
    "summary_id",
    "patient_id",
    "patient_name",
    "session_id",
    "risk_level",
    "risk_label",
    "summary_text",
    "concerns",
    "recommendations",
    "created_at",
}
PLAN_FIELDS = {
    "plan_id",
    "patient_id",
    "patient_name",
    "therapist_name",
    "plan_content",
    "status",
    "created_at",
    "updated_at",
}
TRACKING_FIELDS = {
    "id",
    "patient_id",
    "patient_name",
    "tracking_date",
    "exercises_completed",
    "total_duration_min",
    "symptoms",
    "notes",
    "submitted_at",
}
# Optional brace / sleep keys carried inside tracking.symptoms (v2).
OPTIONAL_SYMPTOM_FIELDS = ("brace_worn", "brace_hours", "brace_skin_issue", "sleep")
PENDING_SCALE_FIELDS = {
    "task_id",
    "patient_id",
    "patient_name",
    "session_id",
    "scale_id",
    "status",
    "created_at",
}
SCALE_RESULT_FIELDS = {
    "task_id",
    "patient_id",
    "session_id",
    "scale_id",
    "status",
    "scale_data",
    "created_at",
    "submitted_at",
}
PRESCRIPTION_FIELDS = {
    "id",
    "patient_id",
    "session_id",
    "title",
    "content",
    "status",
    "created_by",
    "created_at",
    "updated_at",
}


# ── Tiny test harness ──────────────────────────────────────────────────

class CheckFailure(Exception):
    pass


@dataclass
class Resp:
    status: int
    headers: dict[str, str]
    raw: bytes
    data: Any

    @property
    def text(self) -> str:
        return self.raw.decode("utf-8", errors="replace")


def check(condition: Any, label: str, detail: Any = "") -> None:
    global PASSED
    if condition:
        PASSED += 1
        print(f"  [PASS] {label}")
    else:
        message = f"{label} — {detail}" if detail != "" else label
        raise CheckFailure(message)


def section(title: str) -> None:
    print(f"\n--- {title} ---")


def http(
    method: str,
    path: str,
    json_body: Any = None,
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> Resp:
    """Tiny HTTP client returning status/headers/raw bytes/parsed JSON."""
    data = None
    req_headers = dict(headers or {})
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(
        BASE_URL + path, data=data, headers=req_headers, method=method
    )
    try:
        with OPENER.open(req, timeout=timeout) as resp:
            raw = resp.read()
            status = resp.status
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        status = exc.code
        hdrs = {k.lower(): v for k, v in exc.headers.items()}
    try:
        parsed = json.loads(raw.decode("utf-8")) if raw.strip() else None
    except (ValueError, UnicodeDecodeError):
        parsed = None
    return Resp(status, hdrs, raw, parsed)


def is_iso(value: Any) -> bool:
    if not isinstance(value, str) or not value:
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def tail_log(path: Path, lines: int = 40) -> str:
    try:
        content = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return "(no server log available)"
    return "\n".join(content[-lines:])


def port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex(("127.0.0.1", port)) == 0


class ServerProcess:
    """Own a uvicorn child process bound to a throw-away SQLite database."""

    def __init__(self, port: int, db_path: Path, log_path: Path, env: dict[str, str]):
        self.port = port
        self.db_path = db_path
        self.log_path = log_path
        self.env = env
        self.proc: subprocess.Popen | None = None
        self._log_handle: Any = None

    def start(self) -> None:
        self._log_handle = open(self.log_path, "ab")
        cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(BACKEND_DIR),
            env=self.env,
            stdout=self._log_handle,
            stderr=subprocess.STDOUT,
        )

    def wait_healthy(self, timeout: float = 25.0) -> None:
        deadline = time.time() + timeout
        last_error = ""
        while time.time() < deadline:
            assert self.proc is not None
            if self.proc.poll() is not None:
                raise RuntimeError(
                    f"uvicorn exited early (code={self.proc.returncode}); log:\n"
                    + tail_log(self.log_path)
                )
            try:
                resp = http("GET", "/health", timeout=2.0)
                if resp.status == 200:
                    return
                last_error = f"HTTP {resp.status}"
            except Exception as exc:  # connection refused while booting
                last_error = repr(exc)
            time.sleep(0.15)
        raise RuntimeError(
            f"server did not become healthy within {timeout}s ({last_error}); log:\n"
            + tail_log(self.log_path)
        )

    def stop(self) -> None:
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
        if self._log_handle is not None:
            try:
                self._log_handle.close()
            finally:
                self._log_handle = None


# ── API test sections ──────────────────────────────────────────────────

def test_health_and_cors() -> None:
    section("0. 健康检查与 CORS")
    r = http("GET", "/health")
    check(r.status == 200, "GET /health -> 200", f"status={r.status}")
    check(
        isinstance(r.data, dict) and r.data.get("status") == "ok",
        "GET /health 返回 status=ok",
        r.text[:200],
    )
    check(
        r.headers.get("access-control-allow-origin") == "*",
        "health 响应带 Access-Control-Allow-Origin: *",
    )

    r = http("GET", "/api/integration/health")
    check(r.status == 200 and r.data.get("status") == "ok", "GET /api/integration/health -> 200 ok")

    pre = http(
        "OPTIONS",
        "/api/integration/scale/push",
        headers={
            "Origin": "http://localhost:5175",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    check(pre.status == 204, "OPTIONS 预检 /api/integration/scale/push -> 204", f"status={pre.status}")
    check(
        pre.headers.get("access-control-allow-origin") == "*",
        "预检响应 Allow-Origin: *",
    )
    allow_methods = pre.headers.get("access-control-allow-methods", "")
    check(
        all(m in allow_methods for m in ("GET", "POST", "PATCH", "OPTIONS")),
        "预检 Allow-Methods 含 GET/POST/PATCH/OPTIONS",
        allow_methods,
    )
    check(
        "content-type" in pre.headers.get("access-control-allow-headers", "").lower(),
        "预检 Allow-Headers 含请求的 content-type",
        pre.headers.get("access-control-allow-headers", ""),
    )

    pre2 = http(
        "OPTIONS",
        "/api/integration/patient/prescriptions/feedback",
        headers={
            "Origin": "http://localhost:5175",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, authorization",
        },
    )
    check(pre2.status == 204, "OPTIONS 预检处方反馈接口 -> 204", f"status={pre2.status}")
    check(
        "authorization" in pre2.headers.get("access-control-allow-headers", "").lower(),
        "预检按请求回显 authorization 头",
        pre2.headers.get("access-control-allow-headers", ""),
    )

    r = http(
        "GET",
        "/api/integration/assessment/summary/P00001",
        headers={"Origin": "http://localhost:5175"},
    )
    check(
        r.headers.get("access-control-allow-origin") == "*",
        "普通跨域 GET 响应带 Allow-Origin: *",
    )


def test_login() -> None:
    section("1. 家庭码登录")
    r = http("POST", "/api/integration/family/login", {"family_code": "ABC123"})
    check(r.status == 200, "ABC123 登录 -> 200", f"status={r.status} body={r.text[:160]}")
    check(
        isinstance(r.data, dict) and set(r.data.keys()) == LOGIN_KEYS,
        "登录响应字段严格为 patient_id/display_name/sex/age/height_cm/session_id",
        sorted(r.data.keys()) if isinstance(r.data, dict) else r.text[:160],
    )
    d = r.data
    check(
        d["patient_id"] == "P00001"
        and d["display_name"] == "小明"
        and d["sex"] == "male"
        and d["age"] == 9
        and d["height_cm"] == 135,
        "ABC123 -> P00001 小明（男 9 岁 135cm）",
        d,
    )
    check(
        isinstance(d["session_id"], str)
        and d["session_id"].startswith("session_P00001_")
        and d["session_id"].split("_")[-1].isdigit(),
        "session_id 格式为 session_{patient_id}_{毫秒时间戳}",
        d["session_id"],
    )

    r = http("POST", "/api/integration/family/login", {"family_code": "XYZ789"})
    check(r.status == 200, "XYZ789 登录 -> 200", f"status={r.status}")
    d2 = r.data
    check(
        d2["patient_id"] == "P00002"
        and d2["display_name"] == "小红"
        and d2["sex"] == "female"
        and d2["age"] == 12
        and d2["height_cm"] == 152,
        "XYZ789 -> P00002 小红（女 12 岁 152cm）",
        d2,
    )
    check(d2["session_id"].startswith("session_P00002_"), "小红 session_id 前缀正确")

    r = http("POST", "/api/integration/family/login", {"family_code": "abc123"})
    check(r.status == 200 and r.data.get("patient_id") == "P00001", "家庭码大小写不敏感：abc123 -> 小明")
    r = http("POST", "/api/integration/family/login", {"family_code": "XyZ789"})
    check(r.status == 200 and r.data.get("patient_id") == "P00002", "家庭码大小写不敏感：XyZ789 -> 小红")
    r = http("POST", "/api/integration/family/login", {"family_code": "  abc123  "})
    check(r.status == 200 and r.data.get("patient_id") == "P00001", "家庭码忽略首尾空格")

    r = http("POST", "/api/integration/family/login", {"family_code": "ZZZ999"})
    check(r.status == 404, "无效家庭码 ZZZ999 -> 404", f"status={r.status}")
    check(
        isinstance(r.data, dict) and r.data.get("status") == "error",
        "404 错误体为 {status:'error', error:...}",
        r.text[:160],
    )
    for label, body in (
        ("空字符串家庭码", {"family_code": ""}),
        ("纯空格家庭码", {"family_code": "   "}),
        ("缺少 family_code", {}),
    ):
        r = http("POST", "/api/integration/family/login", body)
        check(r.status == 400, f"{label} -> 400", f"status={r.status} body={r.text[:120]}")


def test_assessments(smoke_patient: str) -> dict:
    section("2-5. 评估摘要 / 历史 / 推送 / 姓名检索")
    r = http("GET", "/api/integration/assessment/summary/P00001")
    check(r.status == 200, "GET assessment/summary/P00001 -> 200", f"status={r.status}")
    a = r.data
    check(
        isinstance(a, dict) and ASSESSMENT_FIELDS.issubset(a.keys()),
        "summary 含 AssessmentSummary 全部必需字段 + translated_summary_text",
        sorted(a.keys()) if isinstance(a, dict) else r.text[:160],
    )
    check(
        a["patient_id"] == "P00001"
        and a["patient_name"] == "小明"
        and a["risk_level"] == "medium"
        and a["risk_label"] == "中度脊柱侧弯风险",
        "小明最新评估：medium / 中度脊柱侧弯风险",
        {k: a.get(k) for k in ("patient_id", "patient_name", "risk_level", "risk_label")},
    )
    check(
        a["summary_id"] == "seed_asm_P00001_002"
        and a["session_id"] == "session_P00001_eval_002"
        and a["created_at"],
        "小明最新评估来自种子记录 seed_asm_P00001_002",
        a["summary_id"],
    )
    check(
        isinstance(a["summary_text"], str) and len(a["summary_text"]) > 20,
        "summary_text 为非空中文摘要",
    )
    check(
        isinstance(a["concerns"], list) and len(a["concerns"]) >= 3
        and isinstance(a["recommendations"], list) and len(a["recommendations"]) >= 3,
        "concerns / recommendations 为非空字符串数组",
    )
    check(is_iso(a["created_at"]), "summary created_at 为 ISO 时间戳", a.get("created_at"))
    try:
        ta = json.loads(a["translated_summary_text"])
    except Exception:
        ta = None
    check(
        isinstance(ta, dict)
        and bool(ta.get("parent_summary"))
        and isinstance(ta.get("key_concerns"), list)
        and isinstance(ta.get("next_steps"), list),
        "translated_summary_text 为可解析的家长友好版 JSON",
        str(a.get("translated_summary_text"))[:120],
    )

    r = http("GET", "/api/integration/assessment/summary/P00002")
    b = r.data
    check(
        r.status == 200 and b["patient_name"] == "小红" and b["risk_level"] == "low",
        "小红最新评估：low 低风险",
        f"status={r.status} risk={b.get('risk_level') if isinstance(b, dict) else r.text[:100]}",
    )
    check(
        b["summary_id"] == "seed_asm_P00002_001"
        and b["risk_label"] == "轻度姿态异常"
        and isinstance(b["concerns"], list)
        and isinstance(b["recommendations"], list),
        "小红种子评估字段完整",
        b["summary_id"],
    )

    r = http("GET", "/api/integration/assessment/summary/P99999")
    check(r.status == 404, "不存在的患者 summary -> 404", f"status={r.status}")
    check(r.raw.strip() == b"null", "summary 404 响应体为 JSON null", repr(r.raw[:60]))
    check(r.headers.get("access-control-allow-origin") == "*", "404 响应同样带 CORS 头")

    r = http("GET", "/api/integration/assessment/history/P00001")
    hist = r.data
    check(r.status == 200 and isinstance(hist, list), "GET assessment/history/P00001 -> 数组")
    check(
        len(hist) == 2
        and [x["summary_id"] for x in hist] == ["seed_asm_P00001_002", "seed_asm_P00001_001"]
        and [x["risk_level"] for x in hist] == ["medium", "low"],
        "小明历史评估按时间倒序（medium -> low）",
        [x.get("summary_id") for x in hist] if isinstance(hist, list) else hist,
    )
    check(
        all(x["patient_id"] == "P00001" and x["patient_name"] == "小明" for x in hist)
        and hist[0]["created_at"] >= hist[1]["created_at"],
        "历史记录患者归属正确且时间戳倒序",
    )

    r = http("GET", "/api/integration/assessment/history/P00002")
    check(
        r.status == 200 and isinstance(r.data, list) and len(r.data) == 1
        and r.data[0]["patient_name"] == "小红",
        "小红历史评估 1 条",
    )
    r = http("GET", "/api/integration/assessment/history/P99999")
    check(r.status == 200 and r.data == [], "不存在患者 history -> 200 []")

    # URL-encoded Chinese name (as sent by Node chatbotAssessment)
    xm_encoded = urllib.parse.quote("小明")
    r = http("GET", f"/api/integration/assessment/search?name={xm_encoded}")
    check(
        r.status == 200 and isinstance(r.data, list) and len(r.data) == 2,
        "assessment/search?name=<URL 编码 小明> -> 2 条",
        f"status={r.status} len={len(r.data) if isinstance(r.data, list) else r.data}",
    )
    check(
        [x["summary_id"] for x in r.data] == ["seed_asm_P00001_002", "seed_asm_P00001_001"]
        and all(x["patient_name"] == "小明" for x in r.data),
        "search 结果与 history 一致（倒序、patient_name=小明）",
    )
    search_fields = {"summary_id", "session_id", "created_at", "summary_text", "patient_name", "risk_level", "risk_label"}
    check(
        all(search_fields.issubset(x.keys()) for x in r.data),
        "search 每条记录含 summary_id/session_id/created_at/summary_text/patient_name/risk_level/risk_label",
    )
    xh_encoded = urllib.parse.quote("小红")
    r = http("GET", f"/api/integration/assessment/search?name={xh_encoded}")
    check(
        r.status == 200 and len(r.data) == 1 and r.data[0]["patient_name"] == "小红",
        "assessment/search?name=<小红> -> 1 条",
    )
    r = http("GET", "/api/integration/assessment/search?name=%E4%B8%8D%E5%AD%98%E5%9C%A8%E7%9A%84%E4%BA%BA")
    check(r.status == 200 and r.data == [], "search 不存在的姓名 -> 200 []")
    r = http("GET", "/api/integration/assessment/search")
    check(r.status == 200 and r.data == [], "search 缺少 name -> 200 []")
    r = http("GET", "/api/integration/assessment/search?name=%20%20")
    check(r.status == 200 and r.data == [], "search 空白 name -> 200 []")

    # Extra compatibility: a double-encoded name also resolves (defensive URL decoding)
    double_encoded = urllib.parse.quote(xm_encoded)
    r = http("GET", f"/api/integration/assessment/search?name={double_encoded}")
    check(
        r.status == 200 and isinstance(r.data, list) and len(r.data) == 2,
        "search 双重 URL 编码姓名也可解码检索（兼容增强）",
    )

    # push validation
    for label, body in (
        ("push 空 body", {}),
        ("push patient_id 为空", {"patient_id": ""}),
        ("push patient_id 为空白", {"patient_id": "   "}),
    ):
        r = http("POST", "/api/integration/assessment/push", body)
        check(r.status == 400, f"assessment/push {label} -> 400", f"status={r.status} body={r.text[:120]}")
    check(
        http("POST", "/api/integration/assessment/push", {}).data.get("status") == "error",
        "assessment/push 400 错误体含 status:error",
    )

    smoke_name = "Alice Tester"
    r = http(
        "POST",
        "/api/integration/assessment/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "session_id": "session_smoke_assess_1",
            "risk_level": "low",
            "risk_label": "低风险",
            "summary_text": "第一次筛查摘要（冒烟测试）",
            "concerns": ["关注点 A", "关注点 B"],
            "recommendations": ["建议 A"],
        },
    )
    check(r.status == 201, "assessment/push 有效 payload -> 201", f"status={r.status} body={r.text[:200]}")
    a1 = r.data
    check(
        isinstance(a1, dict)
        and isinstance(a1.get("summary_id"), str)
        and a1["summary_id"].startswith("asm_")
        and a1["patient_id"] == smoke_patient
        and a1["patient_name"] == smoke_name
        and a1["session_id"] == "session_smoke_assess_1",
        "push 返回带新 summary_id 的完整记录",
        a1,
    )
    check(
        a1["risk_level"] == "low"
        and a1["risk_label"] == "低风险"
        and a1["summary_text"] == "第一次筛查摘要（冒烟测试）"
        and a1["concerns"] == ["关注点 A", "关注点 B"]
        and a1["recommendations"] == ["建议 A"]
        and a1["translated_summary_text"] is None
        and is_iso(a1["created_at"]),
        "push 字段落库并原样返回（concerns 数组、translated 为空）",
    )
    id1 = a1["summary_id"]

    r = http("GET", f"/api/integration/assessment/summary/{smoke_patient}")
    check(r.status == 200 and r.data["summary_id"] == id1, "push 后 summary 返回新记录")
    r = http("GET", f"/api/integration/assessment/history/{smoke_patient}")
    check(
        r.status == 200 and [x["summary_id"] for x in r.data] == [id1],
        "push 后 history 含新记录",
    )

    for term in ("alice tester", "ALICE TESTER", "Alice Tester"):
        r = http("GET", f"/api/integration/assessment/search?name={urllib.parse.quote(term)}")
        check(
            r.status == 200 and any(x["summary_id"] == id1 for x in r.data),
            f"search 姓名大小写不敏感：{term!r} 命中新记录",
        )

    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/assessment/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "risk_level": "medium",
            "summary_text": "第二次筛查摘要（冒烟测试）",
            "concerns": None,
            "recommendations": [],
            "translated_summary_text": {
                "parent_summary": "家长版摘要（冒烟测试）",
                "key_concerns": [],
                "next_steps": [],
            },
        },
    )
    check(r.status == 201, "第二次 assessment/push -> 201", f"status={r.status}")
    a2 = r.data
    id2 = a2["summary_id"]
    check(
        id2 != id1
        and a2["risk_level"] == "medium"
        and a2["risk_label"] == "中风险"
        and a2["concerns"] == []
        and a2["recommendations"] == []
        and a2["session_id"].startswith(f"session_{smoke_patient}_eval_")
        and isinstance(a2["translated_summary_text"], str)
        and json.loads(a2["translated_summary_text"]).get("parent_summary") == "家长版摘要（冒烟测试）",
        "push 缺省处理：risk_label 自动中风险、concerns 归一为空数组、session 自动生成、dict 翻译转 JSON 字符串",
        a2,
    )
    check(a2["created_at"] >= a1["created_at"], "第二次 push 的 created_at 不早于第一次")
    r = http("GET", f"/api/integration/assessment/summary/{smoke_patient}")
    check(r.data["summary_id"] == id2, "summary 取最新：第二次 push 覆盖为最新")
    r = http("GET", f"/api/integration/assessment/history/{smoke_patient}")
    check(
        [x["summary_id"] for x in r.data] == [id2, id1],
        "history/push 后按时间倒序 [id2, id1]",
        [x["summary_id"] for x in r.data],
    )
    r = http("GET", f"/api/integration/assessment/search?name={urllib.parse.quote('alice tester')}")
    check(
        [x["summary_id"] for x in r.data] == [id2, id1],
        "search 结果按时间倒序 [id2, id1]",
    )

    # Pushing for a registered patient resolves patient_name from family_links
    # display_name (used by the chatbot search).
    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/assessment/push",
        {
            "patient_id": "P00001",
            "patient_name": "小明别名",
            "session_id": "session_P00001_eval_003",
            "risk_level": "low",
            "risk_label": "低风险",
            "summary_text": "别名推送摘要（冒烟测试）",
            "concerns": [],
            "recommendations": [],
        },
    )
    check(r.status == 201, "为 P00001 push 评估 -> 201", f"status={r.status}")
    alias = r.data
    id_alias = alias["summary_id"]
    check(
        alias["patient_name"] == "小明",
        "已注册患者 push 时 patient_name 以 family_links.display_name 为准（别名不覆盖展示名）",
        alias["patient_name"],
    )
    r = http("GET", "/api/integration/assessment/summary/P00001")
    check(
        r.data["summary_id"] == id_alias and r.data["patient_name"] == "小明",
        "push 后 P00001 summary 变为最新记录且 patient_name=小明",
    )
    r = http("GET", "/api/integration/assessment/history/P00001")
    check(
        [x["summary_id"] for x in r.data] == [id_alias, "seed_asm_P00001_002", "seed_asm_P00001_001"],
        "push 后 P00001 history 倒序追加新记录",
        [x["summary_id"] for x in r.data],
    )
    r = http("GET", f"/api/integration/assessment/search?name={xm_encoded}")
    check(
        [x["summary_id"] for x in r.data] == [id_alias, "seed_asm_P00001_002", "seed_asm_P00001_001"]
        and all(x["patient_name"] == "小明" for x in r.data),
        "search 小明 命中新 push 记录且 patient_name=小明",
    )
    return {"smoke_name": smoke_name, "id1": id1, "id2": id2, "id_alias": id_alias}


def test_plans(smoke_patient: str, smoke_name: str) -> dict:
    section("6-7. 训练处方：查询 / 推送 / 状态更新")
    r = http("GET", "/api/integration/plan/pending/P00001")
    check(r.status == 200 and isinstance(r.data, list) and len(r.data) == 1, "GET plan/pending/P00001 -> 1 条种子处方")
    p = r.data[0]
    check(
        PLAN_FIELDS.issubset(p.keys()) and "translated_plan_content" in p,
        "plan 含 TreatmentPlan 全部字段 + translated_plan_content",
        sorted(p.keys()),
    )
    check(
        p["plan_id"] == "seed_plan_P00001_001"
        and p["patient_id"] == "P00001"
        and p["patient_name"] == "小明"
        and p["therapist_name"] == "李康复师"
        and p["status"] == "pending"
        and p["updated_at"] is None
        and isinstance(p["plan_content"], str)
        and "# 小明个人化脊柱侧弯康复训练方案" in p["plan_content"],
        "小明种子训练处方内容/治疗师/状态正确",
        {k: p.get(k) for k in ("plan_id", "patient_name", "therapist_name", "status", "updated_at")},
    )
    check(is_iso(p["created_at"]), "plan created_at 为 ISO 时间戳")
    try:
        tp = json.loads(p["translated_plan_content"])
    except Exception:
        tp = None
    ex_ok = (
        isinstance(tp, dict)
        and bool(tp.get("parent_title"))
        and bool(tp.get("today_focus"))
        and isinstance(tp.get("estimated_minutes"), int)
        and tp["estimated_minutes"] > 0
        and isinstance(tp.get("exercises"), list)
        and len(tp["exercises"]) >= 5
        and all(
            isinstance(e.get("name"), str)
            and isinstance(e.get("purpose"), str)
            and isinstance(e.get("how_to_do"), list)
            and isinstance(e.get("dosage"), dict)
            and isinstance(e.get("cautions"), list)
            and isinstance(e.get("child_tips"), list)
            for e in tp["exercises"]
        )
        and isinstance(tp.get("stop_conditions"), list)
        and isinstance(tp.get("contact_therapist_when"), list)
    )
    check(ex_ok, "translated_plan_content 为完整 TranslatedPlan JSON（含 exercises/stop_conditions 等）")

    r = http("GET", "/api/integration/plan/pending/P00002")
    check(
        r.status == 200 and isinstance(r.data, list) and len(r.data) == 1
        and r.data[0]["patient_id"] == "P00002"
        and r.data[0]["patient_name"] == "小红"
        and r.data[0]["plan_id"] == "seed_plan_P00002_001",
        "小红也有训练处方 seed_plan_P00002_001",
    )
    try:
        tp2 = json.loads(r.data[0]["translated_plan_content"])
    except Exception:
        tp2 = None
    check(
        isinstance(tp2, dict) and isinstance(tp2.get("exercises"), list) and len(tp2["exercises"]) >= 2,
        "小红处方 translated_plan_content 可解析",
    )

    r = http("GET", "/api/integration/plan/pending/P99999")
    check(r.status == 200 and r.data == [], "不存在患者 plan/pending -> 200 []")

    for label, body in (
        ("空 body", {}),
        ("缺 patient_id", {"plan_content": "# x"}),
        ("缺 plan_content", {"patient_id": "P00001"}),
        ("plan_content 为空", {"patient_id": "P00001", "plan_content": "   "}),
    ):
        r = http("POST", "/api/integration/plan/push", body)
        check(r.status == 400, f"plan/push {label} -> 400", f"status={r.status}")

    r = http(
        "POST",
        "/api/integration/plan/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "therapist_name": "王康复师",
            "plan_content": "# 冒烟测试计划一\n- 动作一\n- 动作二",
            "translated_plan_content": {
                "parent_title": "测试家长版标题",
                "today_focus": "测试重点",
                "estimated_minutes": 10,
                "exercises": [],
                "stop_conditions": [],
                "contact_therapist_when": [],
            },
        },
    )
    check(r.status == 201, "plan/push 第一条 -> 201", f"status={r.status} body={r.text[:160]}")
    p1 = r.data
    check(
        isinstance(p1.get("plan_id"), str)
        and p1["plan_id"].startswith("plan_")
        and p1["patient_id"] == smoke_patient
        and p1["patient_name"] == smoke_name
        and p1["therapist_name"] == "王康复师"
        and p1["status"] == "pending"
        and p1["created_at"]
        and p1["updated_at"] is None,
        "plan/push 默认 status=pending、updated_at=null、带 plan_id/created_at",
        p1,
    )
    check(
        isinstance(p1["translated_plan_content"], str)
        and json.loads(p1["translated_plan_content"]).get("parent_title") == "测试家长版标题",
        "plan/push 的 dict 翻译内容以 JSON 字符串落库",
    )
    plan1 = p1["plan_id"]

    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/plan/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "plan_content": "# 冒烟测试计划二\n- 动作三",
            "status": "acknowledged",
        },
    )
    check(r.status == 201, "plan/push 第二条 -> 201", f"status={r.status}")
    p2 = r.data
    plan2 = p2["plan_id"]
    check(
        plan2 != plan1
        and p2["status"] == "acknowledged"
        and p2["therapist_name"] is None
        and p2["translated_plan_content"] is None,
        "plan/push 第二条：可指定 status=acknowledged，可选字段为空",
        p2,
    )

    r = http("GET", f"/api/integration/plan/pending/{smoke_patient}")
    check(
        r.status == 200
        and [x["plan_id"] for x in r.data] == [plan2, plan1],
        "plan/pending 返回该患者全部处方并按 created_at 倒序",
        [x.get("plan_id") for x in r.data] if isinstance(r.data, list) else r.data,
    )

    r = http("PATCH", f"/api/integration/plan/{plan1}/status", {"status": "in_progress"})
    check(r.status == 200, "PATCH plan/{id}/status -> 200", f"status={r.status} body={r.text[:160]}")
    updated = r.data
    check(
        updated["plan_id"] == plan1
        and updated["status"] == "in_progress"
        and is_iso(updated.get("updated_at"))
        and updated["created_at"] == p1["created_at"],
        "PATCH 后 status=in_progress、updated_at 写入 ISO 时间、created_at 不变",
        {k: updated.get(k) for k in ("plan_id", "status", "created_at", "updated_at")},
    )
    r = http("GET", f"/api/integration/plan/pending/{smoke_patient}")
    by_id = {x["plan_id"]: x for x in r.data}
    check(
        [x["plan_id"] for x in r.data] == [plan2, plan1]
        and by_id[plan1]["status"] == "in_progress"
        and by_id[plan2]["status"] == "acknowledged",
        "PATCH 后查询列表反映最新状态且顺序不变",
    )

    r = http("PATCH", "/api/integration/plan/plan_does_not_exist/status", {"status": "completed"})
    check(r.status == 404, "PATCH 不存在的 plan -> 404", f"status={r.status}")
    r = http("PATCH", f"/api/integration/plan/{plan1}/status", {})
    check(r.status == 400, "PATCH 缺 status -> 400", f"status={r.status}")
    r = http("PATCH", f"/api/integration/plan/{plan1}/status", {"status": "  "})
    check(r.status == 400, "PATCH status 为空白 -> 400", f"status={r.status}")

    r = http("GET", "/api/integration/plan/pending/P00001")
    check(
        len(r.data) == 1 and r.data[0]["plan_id"] == "seed_plan_P00001_001" and r.data[0]["status"] == "pending",
        "种子患者 P00001 的计划未被测试污染（仍 1 条 pending）",
    )
    return {"plan1": plan1, "plan2": plan2}


def test_tracking(smoke_patient: str, smoke_name: str) -> dict:
    section("8. 每日打卡：动态种子 / 支具·睡眠字段 / 范围查询 / upsert")
    r = http("GET", "/api/integration/tracking/P00001")
    check(r.status == 200 and isinstance(r.data, list), "GET tracking/P00001 -> 数组", f"status={r.status}")
    recs = r.data
    check(len(recs) == 7, "小明种子打卡记录 7 条", f"len={len(recs)}")
    check(
        all(TRACKING_FIELDS.issubset(x.keys()) for x in recs),
        "tracking 记录字段与 TrackingSubmitPayload/DailyTrackingRecord 一致",
    )
    dates = [x["tracking_date"] for x in recs]
    check(
        dates == sorted(dates, reverse=True) and len(set(dates)) == 7,
        "打卡记录按 tracking_date 倒序且 7 天不重复",
        dates,
    )
    try:
        parsed_dates = [date.fromisoformat(d) for d in dates]
        today = date.today()
        newest = parsed_dates[0]
        consecutive = all(
            parsed_dates[i - 1] - parsed_dates[i] == timedelta(days=1)
            for i in range(1, len(parsed_dates))
        )
        week_start = today - timedelta(days=today.weekday())
        in_week = sum(1 for d in parsed_dates if week_start <= d <= today)
    except Exception:
        parsed_dates, newest, consecutive, in_week = [], None, False, 0
    check(
        newest in {today, today - timedelta(days=1)} and consecutive,
        f"种子打卡为基于启动当天的连续 7 天（最新 {dates[0]}，今天 {today.isoformat()}）",
        dates,
    )
    check(in_week >= 1, "本周（周一起）至少 1 条打卡，保证本周打卡有内容", f"in_week={in_week}")
    check(
        all(x["patient_id"] == "P00001" and x["patient_name"] == "小明" for x in recs),
        "种子打卡患者归属正确",
    )
    check(
        all(isinstance(x["exercises_completed"], list) and isinstance(x["symptoms"], dict) for x in recs)
        and all(
            {"pain_level", "pain_location", "abnormal_symptoms", "mood"}.issubset(x["symptoms"].keys())
            for x in recs
        )
        and all(isinstance(x["notes"], str) and is_iso(x["submitted_at"]) for x in recs),
        "每条打卡含 exercises_completed 列表、完整 symptoms 四字段、notes、submitted_at",
    )
    check(
        all(
            sum(
                (e.get("duration", 0) if e.get("completed") else 0)
                for e in x["exercises_completed"]
            )
            == x["total_duration_min"]
            for x in recs
        ),
        "每条打卡 total_duration_min 与已完成动作时长一致",
    )
    training_days = sum(1 for x in recs if x["total_duration_min"] > 0)
    check(training_days >= 6, "最近 7 天中至少 6 天有训练时长（周趋势有内容）", f"training_days={training_days}")

    # ── v2 optional brace / sleep fields on the 7-day seed ──
    seed_symptoms = [x["symptoms"] for x in recs]
    check(
        all(
            all(k in s for k in OPTIONAL_SYMPTOM_FIELDS)
            and isinstance(s["brace_worn"], bool)
            and isinstance(s["brace_hours"], (int, float))
            and not isinstance(s["brace_hours"], bool)
            and 0 <= s["brace_hours"] <= 24
            and isinstance(s["brace_skin_issue"], str)
            and isinstance(s["sleep"], (int, float))
            and not isinstance(s["sleep"], bool)
            and 1 <= s["sleep"] <= 5
            for s in seed_symptoms
        ),
        "种子 symptoms 含支具/睡眠可选字段：brace_worn(bool) / brace_hours(0-24) / brace_skin_issue(str) / sleep(1-5)",
        seed_symptoms,
    )
    brace_hours = [s["brace_hours"] for s in seed_symptoms]
    check(
        all(s["brace_worn"] is True for s in seed_symptoms)
        and all(10 <= h <= 17 for h in brace_hours)
        and any(h >= 15 for h in brace_hours)
        and any(h < 12 for h in brace_hours)
        and sum(brace_hours) > 0
        and all(3 <= s["sleep"] <= 5 for s in seed_symptoms)
        and len({s["sleep"] for s in seed_symptoms}) >= 2,
        "种子支具/睡眠值合理：7 天均佩戴(10-17h，漏训练日 10h)、睡眠 3-5 且非单一值（支具趋势/依从率非 0）",
        {"brace_hours": brace_hours, "sleep": [s["sleep"] for s in seed_symptoms]},
    )
    check(
        any(s["brace_skin_issue"] != "无" for s in seed_symptoms)
        and any(s["brace_skin_issue"] == "无" for s in seed_symptoms),
        "种子含皮肤“轻微发红”示例与默认“无”（brace_skin_issue 非全默认）",
        [s["brace_skin_issue"] for s in seed_symptoms],
    )

    newest_date = date.fromisoformat(dates[0])
    start3 = (newest_date - timedelta(days=2)).isoformat()
    end3 = dates[0]
    r = http("GET", f"/api/integration/tracking/P00001?from={start3}&to={end3}")
    check(
        r.status == 200 and [x["tracking_date"] for x in r.data] == dates[:3],
        "tracking?from&to 闭区间过滤（最近 3 天）且保持倒序",
        [x.get("tracking_date") for x in r.data] if isinstance(r.data, list) else r.data,
    )
    r = http("GET", f"/api/integration/tracking/P00001?from={start3}")
    check(
        r.status == 200 and [x["tracking_date"] for x in r.data] == dates[:3],
        "仅传 from 时按 >= from 过滤（兼容增强）",
    )
    r = http("GET", f"/api/integration/tracking/P00001?to={start3}")
    check(
        r.status == 200 and [x["tracking_date"] for x in r.data] == dates[2:],
        "仅传 to 时按 <= to 过滤（兼容增强）",
    )
    r = http("GET", f"/api/integration/tracking/P00001?from=2099-01-01&to=2099-01-02")
    check(r.status == 200 and r.data == [], "tracking 范围无数据 -> 200 []")
    r = http("GET", "/api/integration/tracking/P99999")
    check(r.status == 200 and r.data == [], "不存在患者 tracking -> 200 []")

    for label, body in (
        ("空 body", {}),
        ("缺 patient_id", {"tracking_date": "2026-01-01"}),
        ("缺 tracking_date", {"patient_id": smoke_patient}),
        ("tracking_date 为空", {"patient_id": smoke_patient, "tracking_date": "  "}),
    ):
        r = http("POST", "/api/integration/tracking/submit", body)
        check(r.status == 400, f"tracking/submit {label} -> 400", f"status={r.status}")

    today_str = date.today().isoformat()

    def tracking_payload(notes: str, symptoms: dict, **overrides: Any) -> dict:
        payload: dict[str, Any] = {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "tracking_date": today_str,
            "exercises_completed": [
                {"name": "猫牛式伸展", "duration": 5, "completed": True},
                {"name": "死虫式", "duration": 8, "completed": True},
                {"name": "儿童式放松", "duration": 2, "completed": False},
            ],
            "total_duration_min": 13,
            "symptoms": symptoms,
            "notes": notes,
        }
        payload.update(overrides)
        return payload

    def get_smoke_record(label: str = "测试患者当日打卡恰好 1 条") -> dict:
        resp = http("GET", f"/api/integration/tracking/{smoke_patient}")
        check(
            resp.status == 200 and isinstance(resp.data, list) and len(resp.data) == 1,
            label,
            f"status={resp.status} body={resp.text[:200]}",
        )
        return resp.data[0]

    # ── (a) Legacy payload: only the original 4 symptoms keys ──────────
    legacy_symptoms = {
        "pain_level": 2,
        "pain_location": "背部右侧",
        "abnormal_symptoms": ["训练后轻微酸痛"],
        "mood": 4,
    }
    legacy_payload = tracking_payload("第一次打卡（旧版 payload，冒烟测试）", legacy_symptoms)
    r = http("POST", "/api/integration/tracking/submit", legacy_payload)
    check(r.status == 201, "tracking/submit 旧版 payload（仅 4 个 symptoms 字段）-> 201", f"status={r.status} body={r.text[:200]}")
    check(
        isinstance(r.data, dict)
        and set(r.data.keys()) == {"status", "id"}
        and r.data["status"] == "ok"
        and isinstance(r.data["id"], str)
        and r.data["id"],
        "tracking/submit 返回 {status:'ok', id}",
        r.text[:160],
    )
    track_id = r.data["id"]
    rec = get_smoke_record("提交后查询到 1 条打卡")
    check(
        rec["id"] == track_id
        and rec["patient_id"] == smoke_patient
        and rec["patient_name"] == smoke_name
        and rec["tracking_date"] == today_str
        and rec["total_duration_min"] == 13
        and rec["exercises_completed"] == legacy_payload["exercises_completed"]
        and rec["symptoms"] == legacy_symptoms
        and rec["notes"] == "第一次打卡（旧版 payload，冒烟测试）"
        and is_iso(rec["submitted_at"]),
        "旧版 payload 完整落库并回读一致（原有 symptoms 四字段不变）",
        rec,
    )
    check(
        set(rec["symptoms"].keys()) == {"pain_level", "pain_location", "abnormal_symptoms", "mood"},
        "旧版 payload 未提供支具/睡眠时，响应 symptoms 仍为原四字段（不虚构可选值，保持兼容）",
        sorted(rec["symptoms"].keys()),
    )
    first_submitted_at = rec["submitted_at"]

    # ── (b) Explicit false / zero optional values must be preserved ──
    time.sleep(0.03)
    off_symptoms = {
        "pain_level": 1,
        "pain_location": "背部右侧",
        "abnormal_symptoms": [],
        "mood": 5,
        "brace_worn": False,
        "brace_hours": 0,
        "brace_skin_issue": "无",
        "sleep": 3,
    }
    off_payload = tracking_payload(
        "第二次打卡（未佩戴支具，冒烟测试）",
        off_symptoms,
        exercises_completed=[],
        total_duration_min=0,
    )
    r = http("POST", "/api/integration/tracking/submit", off_payload)
    check(
        r.status == 201 and r.data.get("status") == "ok" and r.data.get("id") == track_id,
        "同 patient_id + tracking_date 再次提交 -> 201 且保留同一记录 id（upsert）",
        f"status={r.status} body={r.text[:160]}",
    )
    rec2 = get_smoke_record("upsert 后仍只有 1 条当日记录（未新增重复行）")
    check(
        rec2["id"] == track_id
        and rec2["notes"] == "第二次打卡（未佩戴支具，冒烟测试）"
        and rec2["total_duration_min"] == 0
        and rec2["exercises_completed"] == []
        and rec2["symptoms"] == off_symptoms
        and rec2["symptoms"]["brace_worn"] is False
        and rec2["symptoms"]["brace_hours"] == 0
        and rec2["symptoms"]["brace_skin_issue"] == "无"
        and rec2["symptoms"]["sleep"] == 3
        and rec2["submitted_at"] >= first_submitted_at,
        "upsert 保留显式 False/0 可选值：brace_worn=false、brace_hours=0、brace_skin_issue=无、sleep=3",
        rec2,
    )

    # ── (c) Out-of-range optional values are clamped / trimmed ────────
    time.sleep(0.03)
    raw_clamp_symptoms = {
        "pain_level": 2,
        "pain_location": "背部右侧",
        "abnormal_symptoms": ["训练后轻微酸痛"],
        "mood": 4,
        "brace_worn": True,
        "brace_hours": 30,
        "brace_skin_issue": "  轻微发红  ",
        "sleep": 9,
    }
    r = http(
        "POST",
        "/api/integration/tracking/submit",
        tracking_payload("第三次打卡（越界值规范化，冒烟测试）", raw_clamp_symptoms),
    )
    check(r.status == 201 and r.data.get("id") == track_id, "tracking/submit 含越界可选值 -> 201 且仍为同一记录")
    rec3 = get_smoke_record("越界值 upsert 后仍只有 1 条当日记录")
    expected_clamped = {
        **raw_clamp_symptoms,
        "brace_hours": 24,
        "brace_skin_issue": "轻微发红",
        "sleep": 5,
    }
    check(
        rec3["symptoms"] == expected_clamped
        and rec3["symptoms"]["brace_worn"] is True
        and rec3["symptoms"]["brace_hours"] == 24
        and rec3["symptoms"]["brace_skin_issue"] == "轻微发红"
        and rec3["symptoms"]["sleep"] == 5,
        "可选字段规范化：brace_hours 30→24（clamp 0-24）、sleep 9→5（clamp 1-5）、brace_skin_issue 去首尾空格",
        rec3["symptoms"],
    )

    # ── (d) Final valid upsert: brace/sleep values round-trip unchanged ──
    time.sleep(0.03)
    final_symptoms = {
        "pain_level": 1,
        "pain_location": "背部右侧",
        "abnormal_symptoms": [],
        "mood": 5,
        "brace_worn": True,
        "brace_hours": 18,
        "brace_skin_issue": "轻微发红",
        "sleep": 5,
    }
    final_payload = tracking_payload(
        "更新后的打卡（冒烟测试）",
        final_symptoms,
        exercises_completed=[{"name": "Schroth 旋转呼吸", "duration": 20, "completed": True}],
        total_duration_min=20,
    )
    r = http("POST", "/api/integration/tracking/submit", final_payload)
    check(
        r.status == 201 and r.data.get("status") == "ok" and r.data.get("id") == track_id,
        "最终 upsert（完整支具/睡眠字段）-> 201 且 id 不变",
        f"status={r.status} body={r.text[:160]}",
    )
    rec4 = get_smoke_record("最终 upsert 后仍只有 1 条当日记录（未新增重复行）")
    check(
        rec4["id"] == track_id
        and rec4["notes"] == "更新后的打卡（冒烟测试）"
        and rec4["total_duration_min"] == 20
        and rec4["exercises_completed"] == final_payload["exercises_completed"]
        and rec4["symptoms"] == final_symptoms
        and rec4["symptoms"]["brace_worn"] is True
        and rec4["symptoms"]["brace_hours"] == 18
        and rec4["symptoms"]["brace_skin_issue"] == "轻微发红"
        and rec4["symptoms"]["sleep"] == 5
        and rec4["submitted_at"] >= first_submitted_at,
        "upsert 后全部字段更新；支具/睡眠值原样回读（worn=true、hours=18、skin=轻微发红、sleep=5）",
        rec4,
    )
    r = http("GET", f"/api/integration/tracking/{smoke_patient}?from={today_str}&to={today_str}")
    check(
        r.status == 200 and len(r.data) == 1 and r.data[0]["id"] == track_id
        and r.data[0]["symptoms"] == final_symptoms,
        "upsert 记录可按 from/to 查询到，且 symptoms（含支具/睡眠）与最终提交一致",
    )
    r = http("GET", "/api/integration/tracking/P00001")
    check(len(r.data) == 7, "测试患者打卡不影响小明种子记录（仍 7 条）")
    return {
        "track_id": track_id,
        "tracking_date": today_str,
        "tracking_notes": rec4["notes"],
        "final_symptoms": final_symptoms,
        "legacy_symptoms": legacy_symptoms,
        "seed_old_symptoms": [
            {
                k: x["symptoms"][k]
                for k in ("pain_level", "pain_location", "abnormal_symptoms", "mood")
            }
            for x in recs
        ],
    }


def _srs22_answers() -> list[dict]:
    categories = [
        ("f1", "functionActive", "您在进行日常活动时是否感到受限？"),
        ("f2", "functionActive", "您在弯腰或提重物时是否感到困难？"),
        ("f3", "functionActive", "您在长时间站立或坐着时是否感到不适？"),
        ("f4", "functionActive", "您的身体状况是否影响了工作或学习？"),
        ("p1", "pain", "过去一周是否经历过背部疼痛？"),
        ("p2", "pain", "您的疼痛程度如何？"),
        ("s1", "selfImage", "您对自己身体外观的满意度如何？"),
        ("s2", "selfImage", "您是否因脊柱侧弯感到自卑或回避社交？"),
        ("m1", "mentalHealth", "您是否感到焦虑或担心病情？"),
        ("m2", "mentalHealth", "您对未来康复是否充满信心？"),
        ("sat1", "satisfaction", "您对目前康复治疗效果是否满意？"),
        ("sat2", "satisfaction", "您是否愿意推荐当前治疗方案？"),
    ]
    return [
        {
            "questionId": qid,
            "questionText": text,
            "category": category,
            "score": 3,
            "answerText": "一般",
        }
        for qid, category, text in categories
    ]


def test_scales(smoke_patient: str, smoke_name: str) -> dict:
    section("9-13. 量表：待填 / 下发 / 提交 / 会话结果 / 患者已完成结果")
    r = http("GET", "/api/integration/scale/pending/P00001")
    check(r.status == 200 and isinstance(r.data, list) and len(r.data) == 1, "小明的待填量表恰好 1 条（种子 SRS-22）", f"status={r.status} body={r.text[:200]}")
    seed_task = r.data[0]
    check(
        set(seed_task.keys()) == PENDING_SCALE_FIELDS,
        "pending 项字段严格为 task_id/patient_id/patient_name/session_id/scale_id/status/created_at，且不含 scale_data",
        sorted(seed_task.keys()),
    )
    check(
        seed_task["task_id"] == "seed_task_P00001_srs22_001"
        and seed_task["patient_id"] == "P00001"
        and seed_task["patient_name"] == "小明"
        and seed_task["session_id"] == "session_P00001_scale_001"
        and seed_task["scale_id"] == "SRS-22"
        and seed_task["status"] == "pending"
        and is_iso(seed_task["created_at"]),
        "种子 SRS-22 待填任务字段值正确",
        seed_task,
    )
    seed_task_id = seed_task["task_id"]
    r = http("GET", "/api/integration/scale/pending/P00002")
    check(r.status == 200 and r.data == [], "小红初始无待填量表 -> []")
    r = http("GET", "/api/integration/scale/pending/P99999")
    check(r.status == 200 and r.data == [], "不存在患者 scale/pending -> []")

    for label, body in (
        ("空 body", {}),
        ("缺 patient_id", {"scale_id": "SRS-22"}),
        ("缺 scale_id", {"patient_id": smoke_patient}),
    ):
        r = http("POST", "/api/integration/scale/push", body)
        check(r.status == 400, f"scale/push {label} -> 400 (非 422)", f"status={r.status} body={r.text[:120]}")

    session = f"session_{smoke_patient}_smoke"
    session_other = session + "_other"

    # 与 src/tracking/__tests__/scaleIntegrationTest.mjs 相同的额外字段：
    # therapist_name / patient_name 必须被接受（不得 422）。
    r = http(
        "POST",
        "/api/integration/scale/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "session_id": session,
            "scale_id": "SRS-22",
            "therapist_name": "王康复师",
        },
    )
    check(r.status == 201, "scale/push（含额外 therapist_name/patient_name）-> 201，不返回 422", f"status={r.status} body={r.text[:200]}")
    check(
        isinstance(r.data, dict)
        and set(r.data.keys()) == {"task_id", "status", "scale_id"}
        and isinstance(r.data["task_id"], str)
        and r.data["task_id"].startswith("task_")
        and r.data["status"] == "pending"
        and r.data["scale_id"] == "SRS-22",
        "scale/push 返回 {task_id, status:'pending', scale_id}",
        r.text[:160],
    )
    task_a = r.data["task_id"]

    r = http(
        "POST",
        "/api/integration/scale/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "session_id": session,
            "scale_id": "HOME_WEEKLY_FEEDBACK_V1",
        },
    )
    check(r.status == 201 and r.data["scale_id"] == "HOME_WEEKLY_FEEDBACK_V1", "scale/push 第二条（同会话，其他量表）-> 201")
    task_b = r.data["task_id"]
    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/scale/push",
        {
            "patient_id": smoke_patient,
            "patient_name": smoke_name,
            "session_id": session_other,
            "scale_id": "SRS-22",
        },
    )
    check(r.status == 201, "scale/push 第三条（另一会话）-> 201")
    task_c = r.data["task_id"]
    check(len({task_a, task_b, task_c}) == 3, "三次 push 生成不同 task_id")

    r = http("GET", f"/api/integration/scale/pending/{smoke_patient}")
    pending = r.data
    check(
        r.status == 200 and isinstance(pending, list) and len(pending) == 3,
        "测试患者 pending 返回 3 条新增待填",
        f"len={len(pending) if isinstance(pending, list) else pending}",
    )
    check(
        all(set(x.keys()) == PENDING_SCALE_FIELDS for x in pending)
        and all(x["status"] == "pending" and x["patient_name"] == smoke_name for x in pending)
        and all(x["patient_id"] == smoke_patient for x in pending),
        "pending 仅 pending 状态、字段集合正确、额外 patient_name 被接受",
    )
    check(
        [x["task_id"] for x in pending] == [task_c, task_b, task_a],
        "pending 按 created_at 倒序（最新在前，供 agentCoreSlice[0] 取最新）",
        [x["task_id"] for x in pending],
    )

    r = http("GET", f"/api/integration/scale/results/{session}")
    check(r.status == 200 and isinstance(r.data, list) and len(r.data) == 2, "results/{session} 含该会话全部 2 条记录", f"len={len(r.data) if isinstance(r.data, list) else r.data}")
    check(
        {x["task_id"] for x in r.data} == {task_a, task_b}
        and all(set(x.keys()) == SCALE_RESULT_FIELDS for x in r.data)
        and all(x["status"] == "pending" and x["scale_data"] is None and x["submitted_at"] is None for x in r.data),
        "results/{session} 含 pending 记录且字段为 task_id/patient_id/session_id/scale_id/status/scale_data/created_at/submitted_at",
        [x.get("task_id") for x in r.data] if isinstance(r.data, list) else r.data,
    )
    r = http("GET", f"/api/integration/scale/results/{session_other}")
    check(r.status == 200 and len(r.data) == 1 and r.data[0]["task_id"] == task_c, "results/{session_other} 按 session 隔离 -> 仅 task_c")
    r = http("GET", "/api/integration/scale/results/session_does_not_exist")
    check(r.status == 200 and r.data == [], "不存在 session 的 results -> []")
    r = http("GET", f"/api/integration/scale/results/by-patient/{smoke_patient}")
    check(r.status == 200 and r.data == [], "提交前 by-patient 不包含 pending 任务 -> []")
    r = http("GET", "/api/integration/scale/results/by-patient/P00001")
    check(r.status == 200 and r.data == [], "P00001 初始无已完成量表结果 -> []")
    r = http("GET", "/api/integration/scale/results/by-patient/P99999")
    check(r.status == 200 and r.data == [], "不存在患者 by-patient -> []")

    for label, body in (
        ("空 body", {}),
        ("缺 task_id", {"scale_data": {"answers": []}}),
        ("缺 scale_data", {"task_id": task_a}),
        ("scale_data 为 null", {"task_id": task_a, "scale_data": None}),
    ):
        r = http("POST", "/api/integration/scale/submit", body)
        check(r.status == 400, f"scale/submit {label} -> 400", f"status={r.status} body={r.text[:120]}")
    r = http(
        "POST",
        "/api/integration/scale/submit",
        {"task_id": "task_does_not_exist", "session_id": session, "scale_data": {"answers": []}},
    )
    check(r.status == 404, "scale/submit 不存在的 task_id -> 404", f"status={r.status}")

    scale_data_a = {
        "scaleId": "SRS-22",
        "scaleName": "SRS-22 脊柱侧弯生活质量问卷",
        "filledBy": "parent",
        "totalScore": 36,
        "maxScore": 60,
        "percentageScore": 60.0,
        "dimensions": {
            "functionActive": 3.0,
            "pain": 3.0,
            "selfImage": 3.0,
            "mentalHealth": 3.0,
            "satisfaction": 3.0,
        },
        "answers": _srs22_answers(),
        "aiInterpretation": "冒烟测试：各维度评分均为中等水平，建议继续观察。",
        "createdAt": 1797600000000,
    }
    r = http(
        "POST",
        "/api/integration/scale/submit",
        {"task_id": task_a, "session_id": session, "patient_id": smoke_patient, "scale_data": scale_data_a},
    )
    check(r.status == 200, "scale/submit 首次提交 -> 200", f"status={r.status} body={r.text[:200]}")
    check(
        isinstance(r.data, dict)
        and set(r.data.keys()) == {"status", "task_id"}
        and r.data["status"] == "completed"
        and r.data["task_id"] == task_a,
        "scale/submit 返回 {status:'completed', task_id}",
        r.text[:160],
    )

    r = http("GET", f"/api/integration/scale/pending/{smoke_patient}")
    check(
        r.status == 200 and [x["task_id"] for x in r.data] == [task_c, task_b] and task_a not in [x["task_id"] for x in r.data],
        "提交后该任务从 pending 消失（剩余 task_c/task_b）",
        [x["task_id"] for x in r.data],
    )

    r = http("GET", f"/api/integration/scale/results/{session}")
    by_id = {x["task_id"]: x for x in r.data}
    rec_a = by_id.get(task_a, {})
    rec_b = by_id.get(task_b, {})
    check(
        r.status == 200
        and len(r.data) == 2
        and rec_a.get("status") == "completed"
        and rec_b.get("status") == "pending",
        "results/{session} 同时反映 completed(task_a) 与仍 pending(task_b)",
    )
    check(
        rec_a.get("scale_data") == scale_data_a
        and rec_a.get("submitted_at") is not None
        and is_iso(rec_a.get("submitted_at"))
        and rec_a.get("patient_id") == smoke_patient
        and rec_a.get("scale_id") == "SRS-22",
        "提交后 scale_data 完整持久化（总分 36、12 题答案、dimensions、createdAt 等）且写入 submitted_at",
        {k: rec_a.get(k) for k in ("status", "submitted_at", "scale_id")},
    )
    check(
        rec_b.get("scale_data") is None and rec_b.get("submitted_at") is None,
        "同会话未提交的 task_b 在 results 中 scale_data/submitted_at 为 null",
    )

    r = http("GET", f"/api/integration/scale/results/by-patient/{smoke_patient}")
    check(
        r.status == 200 and len(r.data) == 1 and r.data[0]["task_id"] == task_a
        and all(set(x.keys()) == SCALE_RESULT_FIELDS for x in r.data),
        "by-patient 仅返回已完成结果（此时仅 task_a），不含 pending",
        [x.get("task_id") for x in r.data] if isinstance(r.data, list) else r.data,
    )
    check(
        r.data[0]["scale_data"] == scale_data_a and r.data[0]["submitted_at"] is not None,
        "by-patient 返回的已完成结果保留完整 scale_data 与 submitted_at",
    )

    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/scale/submit",
        {"task_id": task_a, "session_id": session, "scale_data": {"hacked": True}},
    )
    check(r.status == 409, "重复提交已完成任务 -> 409", f"status={r.status} body={r.text[:160]}")
    check(
        isinstance(r.data, dict) and r.data.get("status") == "error",
        "409 错误体含 status:error",
    )
    r = http("GET", f"/api/integration/scale/results/{session}")
    rec_a2 = {x["task_id"]: x for x in r.data}[task_a]
    check(
        rec_a2["scale_data"] == scale_data_a and rec_a2["status"] == "completed",
        "409 后原始 scale_data 未被覆盖",
    )

    r = http(
        "POST",
        "/api/integration/scale/submit",
        {
            "task_id": task_b,
            "session_id": session,
            "scale_data": {
                "scaleId": "HOME_WEEKLY_FEEDBACK_V1",
                "scaleName": "家庭每周反馈",
                "filledBy": "parent",
                "answers": [
                    {"questionId": "w1", "questionText": "本周训练完成情况", "answerText": "基本完成"},
                ],
            },
        },
    )
    check(r.status == 200 and r.data.get("task_id") == task_b and r.data.get("status") == "completed", "提交 task_b -> 200 completed")
    time.sleep(0.03)
    r = http(
        "POST",
        "/api/integration/scale/submit",
        {
            "task_id": task_c,
            "session_id": session_other,
            "scale_data": {"scaleId": "SRS-22", "scaleName": "SRS-22", "filledBy": "parent", "answers": []},
        },
    )
    check(r.status == 200 and r.data.get("task_id") == task_c, "提交 task_c -> 200 completed")

    r = http("GET", f"/api/integration/scale/pending/{smoke_patient}")
    check(r.status == 200 and r.data == [], "全部提交后测试患者 pending 清空 -> []", f"body={r.text[:160]}")
    r = http("GET", f"/api/integration/scale/results/{session}")
    check(
        r.status == 200 and len(r.data) == 2 and {x["task_id"] for x in r.data} == {task_a, task_b}
        and all(x["status"] == "completed" and x["scale_data"] is not None and x["submitted_at"] is not None for x in r.data),
        "全部提交后 results/{session} 两条均 completed",
    )
    r = http("GET", f"/api/integration/scale/results/{session_other}")
    check(
        r.status == 200 and len(r.data) == 1 and r.data[0]["status"] == "completed"
        and r.data[0]["scale_data"]["scaleId"] == "SRS-22",
        "results/{session_other} task_c completed 且 scale_data 持久化",
    )
    r = http("GET", f"/api/integration/scale/results/by-patient/{smoke_patient}")
    byp = r.data
    check(
        r.status == 200 and isinstance(byp, list) and len(byp) == 3,
        "by-patient 返回该患者全部 3 条已完成结果",
        f"len={len(byp) if isinstance(byp, list) else byp}",
    )
    check(
        [x["task_id"] for x in byp] == [task_c, task_b, task_a],
        "by-patient 按 submitted_at/created_at 倒序（C -> B -> A）",
        [x.get("task_id") for x in byp],
    )
    check(
        all(x["status"] == "completed" and x["scale_data"] is not None and x["submitted_at"] is not None for x in byp)
        and all(set(x.keys()) == SCALE_RESULT_FIELDS for x in byp),
        "by-patient 结果全部 completed 且字段完整",
    )
    sub_times = [x["submitted_at"] for x in byp]
    check(sub_times == sorted(sub_times, reverse=True), "by-patient submitted_at 倒序", sub_times)
    check(
        {x["task_id"]: x for x in byp}[task_a]["scale_data"] == scale_data_a,
        "by-patient 中 task_a 的 scale_data 与提交内容完全一致",
    )
    r = http("GET", "/api/integration/scale/results/by-patient/P00001")
    check(r.status == 200 and r.data == [], "P00001 仍无已完成结果（种子 pending 未被测试消耗）")

    r = http("GET", "/api/integration/scale/pending/P00001")
    check(
        r.status == 200 and len(r.data) == 1 and r.data[0]["task_id"] == seed_task_id
        and r.data[0]["status"] == "pending",
        "种子 pending SRS-22 任务仍保留给演示使用",
    )
    return {
        "task_a": task_a,
        "task_b": task_b,
        "task_c": task_c,
        "session": session,
        "session_other": session_other,
        "seed_task_id": seed_task_id,
        "scale_total_a": 36,
    }


def test_prescriptions() -> dict:
    section("14-15. 康复处方：查询 / 反馈 / 状态联动")
    r = http("GET", "/api/integration/patient/P00001/prescriptions")
    check(r.status == 200, "GET patient/P00001/prescriptions -> 200", f"status={r.status}")
    body = r.data
    check(
        isinstance(body, dict) and set(body.keys()) == {"patient_id", "prescriptions", "total"}
        and body["patient_id"] == "P00001"
        and isinstance(body["prescriptions"], list)
        and body["total"] == len(body["prescriptions"])
        and body["total"] >= 1,
        "处方响应结构 {patient_id, prescriptions, total} 且 total 一致",
        body if not isinstance(body, dict) else {k: body[k] for k in ("patient_id", "total")},
    )
    rx1 = body["prescriptions"][0]
    check(
        set(rx1.keys()) == PRESCRIPTION_FIELDS,
        "处方字段为 id/patient_id/session_id/title/content/status/created_by/created_at/updated_at",
        sorted(rx1.keys()),
    )
    now_epoch = int(time.time())
    check(
        rx1["id"] == "seed_rx_P00001_001"
        and rx1["patient_id"] == "P00001"
        and rx1["status"] == "active"
        and isinstance(rx1["content"], str)
        and len(rx1["content"]) > 50
        and "每日训练" in rx1["content"]
        and rx1["created_by"] == "李康复师"
        and isinstance(rx1["title"], str)
        and bool(rx1["title"]),
        "小明种子处方 active、含可展示的完整 content/title/康复师",
        {k: rx1.get(k) for k in ("id", "status", "title", "created_by")},
    )
    check(
        is_int(rx1["created_at"]) and is_int(rx1["updated_at"])
        and 1_500_000_000 <= rx1["created_at"] <= now_epoch + 60
        and rx1["created_at"] <= rx1["updated_at"] <= now_epoch + 60,
        "处方 created_at / updated_at 为 epoch 秒整数且时间合理（非毫秒/非 ISO）",
        {"created_at": rx1["created_at"], "updated_at": rx1["updated_at"]},
    )
    rx1_created_at = rx1["created_at"]
    rx1_updated_at = rx1["updated_at"]

    r = http("GET", "/api/integration/patient/P00002/prescriptions")
    check(
        r.status == 200 and r.data["patient_id"] == "P00002" and r.data["total"] == 1
        and r.data["prescriptions"][0]["id"] == "seed_rx_P00002_001"
        and r.data["prescriptions"][0]["status"] == "active",
        "小红也有 1 条 active 处方 seed_rx_P00002_001",
    )
    rx2 = r.data["prescriptions"][0]
    rx2_old_updated_at = rx2["updated_at"]
    rx2_created_at = rx2["created_at"]

    r = http("GET", "/api/integration/patient/P99999/prescriptions")
    check(
        r.status == 200 and r.data == {"patient_id": "P99999", "prescriptions": [], "total": 0},
        "不存在患者处方 -> 200 {patient_id, prescriptions:[], total:0}",
        r.text[:160],
    )

    for label, payload in (
        ("空 body", {}),
        ("缺 prescription_id", {"patient_id": "P00001", "feedback_type": "ack"}),
        ("缺 patient_id", {"prescription_id": rx1["id"], "feedback_type": "ack"}),
        ("缺 feedback_type", {"prescription_id": rx1["id"], "patient_id": "P00001"}),
        ("非法 feedback_type", {"prescription_id": rx1["id"], "patient_id": "P00001", "feedback_type": "like"}),
    ):
        r = http("POST", "/api/integration/patient/prescriptions/feedback", payload)
        check(r.status == 400, f"处方反馈 {label} -> 400", f"status={r.status} body={r.text[:140]}")
    r = http(
        "POST",
        "/api/integration/patient/prescriptions/feedback",
        {"prescription_id": "rx_does_not_exist", "patient_id": "P00001", "feedback_type": "ack"},
    )
    check(r.status == 404, "处方反馈不存在处方 -> 404", f"status={r.status}")

    feedback_ids: list[str] = []
    r = http(
        "POST",
        "/api/integration/patient/prescriptions/feedback",
        {"prescription_id": rx1["id"], "patient_id": "P00001", "feedback_type": "ack"},
    )
    check(
        r.status == 200 and isinstance(r.data, dict) and set(r.data.keys()) == {"id"}
        and isinstance(r.data["id"], str) and r.data["id"],
        "处方反馈 ack -> 200 {id}",
        f"status={r.status} body={r.text[:160]}",
    )
    feedback_ids.append(r.data["id"])
    r = http("GET", "/api/integration/patient/P00001/prescriptions")
    check(
        r.data["prescriptions"][0]["status"] == "active"
        and r.data["prescriptions"][0]["updated_at"] == rx1_updated_at,
        "ack 不改变处方 active 状态与 updated_at",
    )

    r = http(
        "POST",
        "/api/integration/patient/prescriptions/feedback",
        {
            "prescription_id": rx1["id"],
            "patient_id": "P00001",
            "feedback_type": "question",
            "content": "训练时膝盖有点不舒服，需要调整吗？",
            "rating": 5,
        },
    )
    check(r.status == 200 and r.data.get("id"), "处方反馈 question（含 content/rating）-> 200 {id}")
    feedback_ids.append(r.data["id"])
    r = http(
        "POST",
        "/api/integration/patient/prescriptions/feedback",
        {
            "prescription_id": rx1["id"],
            "patient_id": "P00001",
            "feedback_type": "progress",
            "content": "已经坚持 3 天啦",
        },
    )
    check(r.status == 200 and r.data.get("id"), "处方反馈 progress -> 200 {id}")
    feedback_ids.append(r.data["id"])
    r = http("GET", "/api/integration/patient/P00001/prescriptions")
    check(
        r.data["prescriptions"][0]["status"] == "active"
        and r.data["prescriptions"][0]["updated_at"] == rx1_updated_at,
        "progress/question 不改变处方 active 状态（仅 completed 联动）",
    )

    r = http(
        "POST",
        "/api/integration/patient/prescriptions/feedback",
        {
            "prescription_id": rx2["id"],
            "patient_id": "P00002",
            "feedback_type": "completed",
            "content": "全部完成啦",
            "rating": 4,
        },
    )
    check(r.status == 200 and r.data.get("id"), "处方反馈 completed -> 200 {id}")
    feedback_ids.append(r.data["id"])
    r = http("GET", "/api/integration/patient/P00002/prescriptions")
    rx2_after = r.data["prescriptions"][0]
    check(
        rx2_after["status"] == "completed"
        and is_int(rx2_after["updated_at"])
        and rx2_after["updated_at"] > rx2_old_updated_at
        and rx2_after["updated_at"] >= rx2_created_at,
        "feedback_type=completed 后处方 status=completed 且 updated_at 更新",
        {k: rx2_after.get(k) for k in ("status", "created_at", "updated_at")},
    )
    rx2_new_updated_at = rx2_after["updated_at"]
    r = http("GET", "/api/integration/patient/P00001/prescriptions")
    check(
        r.data["prescriptions"][0]["status"] == "active"
        and r.data["prescriptions"][0]["updated_at"] == rx1_updated_at
        and r.data["prescriptions"][0]["created_at"] == rx1_created_at,
        "小红反馈不影响小明处方（仍 active、时间戳不变）",
    )
    return {
        "rx1": rx1["id"],
        "rx2": rx2["id"],
        "rx1_updated_at": rx1_updated_at,
        "rx2_updated_at": rx2_new_updated_at,
        "feedback_ids": feedback_ids,
    }


# ── Snapshot / persistence helpers ─────────────────────────────────────

def collect_snapshot(ctx: dict) -> dict:
    """Collect API-visible state that must survive a restart unchanged."""
    p = ctx["smoke_patient"]
    snap: dict[str, Any] = {}
    r = http("GET", "/api/integration/assessment/summary/P00001")
    snap["p1_summary_id"] = r.data["summary_id"]
    r = http("GET", "/api/integration/assessment/history/P00001")
    snap["p1_history"] = [(x["summary_id"], x["created_at"]) for x in r.data]
    r = http("GET", f"/api/integration/assessment/search?name={urllib.parse.quote('小明')}")
    snap["p1_search"] = [x["summary_id"] for x in r.data]
    r = http("GET", f"/api/integration/assessment/summary/{p}")
    snap["smoke_summary"] = r.data["summary_id"]
    r = http("GET", f"/api/integration/assessment/history/{p}")
    snap["smoke_history"] = [x["summary_id"] for x in r.data]
    r = http("GET", "/api/integration/plan/pending/P00001")
    snap["p1_plans"] = [(x["plan_id"], x["status"], x["updated_at"]) for x in r.data]
    r = http("GET", f"/api/integration/plan/pending/{p}")
    snap["smoke_plans"] = [(x["plan_id"], x["status"], x["updated_at"]) for x in r.data]
    r = http("GET", "/api/integration/tracking/P00001")
    snap["p1_tracking"] = [
        (x["id"], x["tracking_date"], x["submitted_at"], x["symptoms"]) for x in r.data
    ]
    r = http("GET", f"/api/integration/tracking/{p}")
    snap["smoke_tracking"] = [
        (x["id"], x["tracking_date"], x["total_duration_min"], x["notes"], x["submitted_at"], x["symptoms"])
        for x in r.data
    ]
    r = http("GET", "/api/integration/scale/pending/P00001")
    snap["p1_pending_scales"] = [(x["task_id"], x["status"]) for x in r.data]
    r = http("GET", f"/api/integration/scale/pending/{p}")
    snap["smoke_pending_scales"] = [x["task_id"] for x in r.data]
    r = http("GET", f"/api/integration/scale/results/{ctx['session']}")
    snap["smoke_session_results"] = [(x["task_id"], x["status"], x["submitted_at"]) for x in r.data]
    r = http("GET", f"/api/integration/scale/results/{ctx['session_other']}")
    snap["smoke_session_other"] = [(x["task_id"], x["status"], x["submitted_at"]) for x in r.data]
    r = http("GET", f"/api/integration/scale/results/by-patient/{p}")
    snap["smoke_by_patient"] = [(x["task_id"], x["status"], x["submitted_at"]) for x in r.data]
    r = http("GET", "/api/integration/patient/P00001/prescriptions")
    snap["p1_rx"] = [(x["id"], x["status"], x["updated_at"]) for x in r.data["prescriptions"]]
    r = http("GET", "/api/integration/patient/P00002/prescriptions")
    snap["p2_rx"] = [(x["id"], x["status"], x["updated_at"]) for x in r.data["prescriptions"]]
    return snap


EXPECTED_TABLE_COUNTS = {
    "family_links": 2,
    "assessments": 6,  # 3 seed + 2 smoke-patient pushes + 1 alias push for P00001
    "plans": 4,  # 2 seed + 2 smoke-patient pushes
    "tracking": 8,  # 7 seed + 1 upserted smoke-patient row
    "scale_tasks": 4,  # 1 seed + 3 smoke-patient pushed tasks
    "prescriptions": 2,  # 1 seed per patient
    "prescription_feedback": 4,  # ack + question + progress (rx1) + completed (rx2)
    "meta": 2,  # seeded + schema_version
}

SEED_IDS = {
    "assessments": ["seed_asm_P00001_001", "seed_asm_P00001_002", "seed_asm_P00002_001"],
    "plans": ["seed_plan_P00001_001", "seed_plan_P00002_001"],
    "scale_tasks": ["seed_task_P00001_srs22_001"],
    "prescriptions": ["seed_rx_P00001_001", "seed_rx_P00002_001"],
}


def table_counts(db_path: Path) -> dict[str, int]:
    with closing(sqlite3.connect(str(db_path))) as conn:
        return {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in EXPECTED_TABLE_COUNTS
        }


def inspect_database(db_path: Path, ctx: dict) -> None:
    """Direct SQLite assertions: hashes, idempotent seed rows, feedback data."""
    with closing(sqlite3.connect(str(db_path))) as conn:
        counts = {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in EXPECTED_TABLE_COUNTS
        }
        check(
            counts == EXPECTED_TABLE_COUNTS,
            "各表行数与预期完全一致（无重复种子/无丢失）",
            f"actual={counts} expected={EXPECTED_TABLE_COUNTS}",
        )

        marker = conn.execute("SELECT value FROM meta WHERE key = 'seeded'").fetchone()
        check(marker is not None and marker[0] == "1", "meta.seeded = 1")

        # Family codes: SHA-256 digest only, no plaintext column / bytes.
        columns = [row[1] for row in conn.execute("PRAGMA table_info(family_links)").fetchall()]
        check("family_code" not in columns and "family_code_hash" in columns, "family_links 仅存 family_code_hash 列，无明文列", columns)
        rows = conn.execute(
            "SELECT patient_id, family_code_hash, display_name, sex, age, height_cm FROM family_links ORDER BY patient_id"
        ).fetchall()
        check(len(rows) == 2, "family_links 恰好 2 条种子账号", len(rows))
        expected_hashes = {
            "P00001": hashlib.sha256("ABC123".encode("utf-8")).hexdigest(),
            "P00002": hashlib.sha256("XYZ789".encode("utf-8")).hexdigest(),
        }
        check(
            all(
                row[1] == expected_hashes[row[0]]
                and len(row[1]) == 64
                and all(c in "0123456789abcdef" for c in row[1])
                for row in rows
            ),
            "家庭码以 SHA-256 十六进制摘要存储（与 sha256('ABC123'/'XYZ789') 一致）",
            [(r[0], r[1][:16] + "...") for r in rows],
        )
        check(
            dict((r[0], (r[2], r[3], r[4], r[5])) for r in rows)
            == {"P00001": ("小明", "male", 9, 135), "P00002": ("小红", "female", 12, 152)},
            "种子账号资料：小明（男 9 岁 135cm）/ 小红（女 12 岁 152cm）",
        )

        raw_plaintext_found = False
        for fname in sorted(os.listdir(db_path.parent)):
            if fname.startswith(db_path.name):
                blob = (db_path.parent / fname).read_bytes()
                if b"ABC123" in blob or b"XYZ789" in blob:
                    raw_plaintext_found = True
        check(not raw_plaintext_found, "SQLite 文件（含 -wal/-shm）中不含家庭码明文 ABC123/XYZ789")

        # Seed identifiers occur exactly once.
        id_checks_ok = True
        id_detail: dict[str, int] = {}
        for table, ids in SEED_IDS.items():
            for seed_id in ids:
                n = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {'task_id' if table == 'scale_tasks' else ('plan_id' if table == 'plans' else ('summary_id' if table == 'assessments' else 'id'))} = ?", (seed_id,)).fetchone()[0]
                id_detail[f"{table}:{seed_id}"] = n
                id_checks_ok = id_checks_ok and n == 1
        seed_tracking = conn.execute("SELECT COUNT(*) FROM tracking WHERE id LIKE 'seed_trk_P00001_%'").fetchone()[0]
        id_detail["tracking:seed_trk_P00001_%"] = seed_tracking
        check(id_checks_ok and seed_tracking == 7, "全部种子记录 ID 各出现一次（含 7 条动态日期打卡），无重复种子", id_detail)

        pending = conn.execute(
            "SELECT status, scale_data, submitted_at FROM scale_tasks WHERE task_id = 'seed_task_P00001_srs22_001'"
        ).fetchone()
        check(
            pending is not None and pending[0] == "pending" and pending[1] is None and pending[2] is None,
            "种子 SRS-22 任务保持 pending、scale_data 为 NULL（未被冒烟测试消耗）",
        )

        rx1 = conn.execute("SELECT status, created_at, updated_at FROM prescriptions WHERE id = 'seed_rx_P00001_001'").fetchone()
        rx2 = conn.execute("SELECT status, created_at, updated_at FROM prescriptions WHERE id = 'seed_rx_P00002_001'").fetchone()
        check(
            rx1 is not None and rx1[0] == "active" and rx1[1] == rx1[2],
            "小明种子处方仍为 active 且 updated_at 未变",
            rx1,
        )
        check(
            rx2 is not None and rx2[0] == "completed" and rx2[2] > rx2[1],
            "小红处方在 completed 反馈后落库为 completed，updated_at > created_at",
            rx2,
        )

        fb = conn.execute(
            "SELECT prescription_id, patient_id, feedback_type, content, rating FROM prescription_feedback ORDER BY rowid"
        ).fetchall()
        feedback_ids_expected = set(ctx["feedback_ids"])
        stored_ids = {
            row[0] for row in conn.execute("SELECT id FROM prescription_feedback").fetchall()
        }
        check(
            stored_ids == feedback_ids_expected and len(fb) == 4,
            "4 条处方反馈全部持久化（ID 与接口返回一致）",
            {"stored": len(stored_ids), "expected": len(feedback_ids_expected)},
        )
        by_type = {row[2]: (row[0], row[1], row[3], row[4]) for row in fb}
        check(
            by_type.get("ack") == (ctx["rx1"], "P00001", None, None)
            and by_type.get("progress", (None, None, None))[2] == "已经坚持 3 天啦"
            and by_type.get("question", (None, None, None))[3] == 5.0
            and by_type.get("question", (None, None, None))[2] == "训练时膝盖有点不舒服，需要调整吗？"
            and by_type.get("completed", (None, None, None))[0] == ctx["rx2"]
            and by_type.get("completed", (None, None, None))[1] == "P00002"
            and by_type.get("completed", (None, None, None))[3] == 4.0,
            "反馈内容/评分/类型/处方关联正确（含 question rating=5、completed rating=4）",
            by_type,
        )

        # Finalised scale result A: completed row holds full scale_data JSON.
        row = conn.execute(
            "SELECT status, scale_data, submitted_at FROM scale_tasks WHERE task_id = ?", (ctx["task_a"],)
        ).fetchone()
        scale_data = json.loads(row[1]) if row and row[1] else None
        check(
            row is not None and row[0] == "completed" and isinstance(scale_data, dict)
            and scale_data.get("totalScore") == 36
            and len(scale_data.get("answers", [])) == 12
            and row[2],
            "task_a 在 SQLite 中为 completed，scale_data 含 totalScore=36/12 题答案/submitted_at",
        )

        # 7-day dynamic tracking dates (relative to first launch day).
        dates = [r[0] for r in conn.execute(
            "SELECT tracking_date FROM tracking WHERE patient_id = 'P00001' ORDER BY tracking_date DESC"
        ).fetchall()]
        today = date.today()
        try:
            parsed = [date.fromisoformat(d) for d in dates]
            newest_ok = parsed[0] in {today, today - timedelta(days=1)}
            consecutive = all(parsed[i - 1] - parsed[i] == timedelta(days=1) for i in range(1, len(parsed)))
            week_start = today - timedelta(days=today.weekday())
            in_week = sum(1 for d in parsed if week_start <= d <= today)
        except Exception:
            newest_ok, consecutive, in_week = False, False, 0
        check(
            len(dates) == 7 and len(set(dates)) == 7 and newest_ok and consecutive and in_week >= 1,
            "SQLite 中 7 条种子打卡为相对启动日的连续 7 天且覆盖本周",
            {"dates": dates, "in_week": in_week},
        )

        # v2: brace / sleep optional fields stored inside tracking.symptoms JSON.
        seed_symptom_rows = conn.execute(
            "SELECT symptoms FROM tracking WHERE patient_id = 'P00001' ORDER BY tracking_date DESC"
        ).fetchall()
        seed_symptoms_db = [json.loads(r[0] or "{}") for r in seed_symptom_rows]
        check(
            len(seed_symptoms_db) == 7
            and all(all(k in s for k in OPTIONAL_SYMPTOM_FIELDS) for s in seed_symptoms_db)
            and all(
                s.get("brace_worn") is True and 10 <= s.get("brace_hours", 0) <= 17
                for s in seed_symptoms_db
            )
            and all(3 <= s.get("sleep", 0) <= 5 for s in seed_symptoms_db)
            and any(s.get("brace_skin_issue") == "轻微发红" for s in seed_symptoms_db),
            "SQLite 种子 symptoms 含支具/睡眠字段且合理（brace_worn=true、brace_hours 10-17、sleep 3-5、含皮肤发红示例）",
            [{k: s.get(k) for k in OPTIONAL_SYMPTOM_FIELDS} for s in seed_symptoms_db],
        )
        smoke_row = conn.execute(
            "SELECT symptoms FROM tracking WHERE patient_id = ?", (ctx["smoke_patient"],)
        ).fetchone()
        smoke_symptoms_db = json.loads(smoke_row[0]) if smoke_row and smoke_row[0] else {}
        check(
            smoke_symptoms_db == ctx["final_symptoms"]
            and smoke_symptoms_db.get("brace_worn") is True
            and smoke_symptoms_db.get("brace_hours") == 18
            and smoke_symptoms_db.get("brace_skin_issue") == "轻微发红"
            and smoke_symptoms_db.get("sleep") == 5,
            "SQLite 中测试患者 symptoms（brace_worn/brace_hours=18/brace_skin_issue/sleep=5）与最终提交完全一致",
            smoke_symptoms_db,
        )


# ── Main suite ─────────────────────────────────────────────────────────

def run_suite(manager: ServerProcess, db_path: Path, log_path: Path, port: int) -> None:
    global BASE_URL
    BASE_URL = f"http://127.0.0.1:{port}"

    manager.start()
    manager.wait_healthy()
    health = http("GET", "/health")
    check(health.data.get("seeded") is True, "空库首启已自动种子（health.seeded=true）", health.text[:160])

    test_health_and_cors()
    test_login()

    smoke_patient = "SMOKE" + str(int(time.time()))
    ctx: dict[str, Any] = {"smoke_patient": smoke_patient}
    ctx.update(test_assessments(smoke_patient))
    smoke_name = ctx["smoke_name"]
    ctx.update(test_plans(smoke_patient, smoke_name))
    ctx.update(test_tracking(smoke_patient, smoke_name))
    ctx.update(test_scales(smoke_patient, smoke_name))
    ctx.update(test_prescriptions())
    ctx["smoke_name"] = smoke_name

    section("重启前快照与服务器日志")
    snapshot_before = collect_snapshot(ctx)
    check(
        len(ctx["feedback_ids"]) == 4, "4 次成功处方反馈均返回 id"
    )
    manager.stop()
    log_first = log_path.read_text(encoding="utf-8", errors="replace")
    check("Traceback" not in log_first, "首次 uvicorn 启动/运行日志无 Traceback")
    check("Application startup complete." in log_first, "首次 uvicorn 启动完成（Application startup complete）")
    check("ERROR" not in log_first, "首次 uvicorn 日志无 ERROR 级别记录")
    check("Uvicorn running on http://127.0.0.1:" + str(port) in log_first, "uvicorn 监听 127.0.0.1:" + str(port))

    section("数据库文件校验（种子哈希 / 种子幂等 / 反馈持久化）")
    counts_first = table_counts(db_path)
    inspect_database(db_path, ctx)

    section("重启持久化与种子幂等（同一 SQLite 再次启动）")
    manager.start()
    manager.wait_healthy()
    r = http("POST", "/api/integration/family/login", {"family_code": "ABC123"})
    check(r.status == 200 and r.data.get("patient_id") == "P00001", "重启后 ABC123 仍可登录")
    r = http("POST", "/api/integration/family/login", {"family_code": "xyz789"})
    check(r.status == 200 and r.data.get("patient_id") == "P00002", "重启后大小写不敏感登录仍生效")
    check(
        http("GET", "/health").data.get("seeded") is True,
        "重启后 health.seeded 仍为 true（不再种子，也不清空）",
    )
    snapshot_after = collect_snapshot(ctx)
    check(
        snapshot_after == snapshot_before,
        "重启后全部 API 数据快照与重启前完全一致（评估/处方/打卡/量表/处方反馈状态）",
        {"before": snapshot_before, "after": snapshot_after},
    )
    check(
        snapshot_after["p1_summary_id"] == ctx["id_alias"]
        and snapshot_after["smoke_summary"] == ctx["id2"],
        "重启后评估最新记录仍是 push 写入的评估",
    )
    check(
        [x[0] for x in snapshot_after["p1_pending_scales"]] == ["seed_task_P00001_srs22_001"],
        "重启后种子待填 SRS-22 仍在且未重复",
    )
    check(
        [x[0] for x in snapshot_after["smoke_by_patient"]] == [ctx["task_c"], ctx["task_b"], ctx["task_a"]],
        "重启后已完成量表结果仍为 3 条且顺序不变",
    )
    check(
        snapshot_after["p1_rx"][0][1] == "active" and snapshot_after["p2_rx"][0][1] == "completed",
        "重启后处方状态保持（小明 active / 小红 completed）",
    )

    manager.stop()
    log_all = log_path.read_text(encoding="utf-8", errors="replace")
    check("Traceback" not in log_all, "重启过程日志无 Traceback")
    check(log_all.count("Application startup complete.") >= 2, "两次启动均完成（Application startup complete. x2）")
    check("ERROR" not in log_all, "重启日志无 ERROR 级别记录")

    section("重启后数据库校验")
    counts_second = table_counts(db_path)
    check(
        counts_second == counts_first,
        "重启前后各表行数一致（种子未重复插入、数据未丢失）",
        {"before": counts_first, "after": counts_second},
    )
    inspect_database(db_path, ctx)

    # ── Legacy DB (schema_version 1) auto-upgrade on startup ───────────
    section("旧版数据库升级（schema_version 1 -> 2：种子支具/睡眠字段自动回填）")
    legacy_path = db_path.parent / "legacy-v1.db"
    legacy_log = db_path.parent / "legacy-server.log"
    with closing(sqlite3.connect(str(db_path))) as src_conn, closing(
        sqlite3.connect(str(legacy_path))
    ) as dst_conn:
        src_conn.backup(dst_conn)  # consistent snapshot even if WAL files exist
    with closing(sqlite3.connect(str(legacy_path))) as conn:
        for rowid, raw in conn.execute(
            "SELECT rowid, symptoms FROM tracking WHERE id LIKE 'seed_trk_P00001_%'"
        ).fetchall():
            legacy_s = json.loads(raw or "{}")
            for key in OPTIONAL_SYMPTOM_FIELDS:
                legacy_s.pop(key, None)
            conn.execute(
                "UPDATE tracking SET symptoms = ? WHERE rowid = ?",
                (json.dumps(legacy_s, ensure_ascii=False), rowid),
            )
        conn.execute("UPDATE meta SET value = '1' WHERE key = 'schema_version'")
        conn.commit()
        legacy_missing = conn.execute(
            "SELECT COUNT(*) FROM tracking WHERE patient_id = 'P00001' AND symptoms NOT LIKE '%brace_worn%'"
        ).fetchone()[0]
        old_fields_kept = conn.execute(
            "SELECT COUNT(*) FROM tracking WHERE id LIKE 'seed_trk_P00001_%' AND symptoms LIKE '%pain_level%' AND symptoms LIKE '%mood%'"
        ).fetchone()[0]
        check(
            legacy_missing == 7 and old_fields_kept == 7,
            "构造旧版 v1 库：7 条种子 symptoms 仅保留旧四字段（已移除支具/睡眠），schema_version=1",
            {"missing_optional": legacy_missing, "old_fields_kept": old_fields_kept},
        )

    legacy_env = dict(manager.env)
    legacy_env["REHAB_DB_PATH"] = str(legacy_path)
    legacy_manager = ServerProcess(port, legacy_path, legacy_log, legacy_env)
    try:
        legacy_manager.start()
        legacy_manager.wait_healthy()
        r = http("GET", "/api/integration/tracking/P00001")
        upgraded_symptoms = [x["symptoms"] for x in r.data] if isinstance(r.data, list) else []
        check(r.status == 200 and len(upgraded_symptoms) == 7, "旧版库升级启动后 GET tracking/P00001 仍为 7 条")
        check(
            all(all(k in s for k in OPTIONAL_SYMPTOM_FIELDS) for s in upgraded_symptoms)
            and all(
                isinstance(s.get("brace_worn"), bool)
                and isinstance(s.get("brace_hours"), (int, float))
                and not isinstance(s.get("brace_hours"), bool)
                and 0 <= s["brace_hours"] <= 24
                and isinstance(s.get("brace_skin_issue"), str)
                and isinstance(s.get("sleep"), (int, float))
                and not isinstance(s.get("sleep"), bool)
                and 1 <= s["sleep"] <= 5
                for s in upgraded_symptoms
            )
            and all(s.get("brace_worn") is True and s.get("brace_hours", 0) > 0 for s in upgraded_symptoms)
            and all(3 <= s.get("sleep", 0) <= 5 for s in upgraded_symptoms),
            "旧版种子行自动回填支具/睡眠字段（brace_worn=true、brace_hours>0、sleep 3-5），GET 可回读",
            upgraded_symptoms,
        )
        check(
            len(upgraded_symptoms) == len(ctx["seed_old_symptoms"])
            and all(
                {k: s.get(k) for k in ("pain_level", "pain_location", "abnormal_symptoms", "mood")}
                == old
                for s, old in zip(upgraded_symptoms, ctx["seed_old_symptoms"])
            ),
            "升级只补可选字段；旧版 pain_level/pain_location/abnormal_symptoms/mood 原值保持不变",
        )
        r = http("GET", f"/api/integration/tracking/{smoke_patient}")
        check(
            r.status == 200 and len(r.data) == 1 and r.data[0]["symptoms"] == ctx["final_symptoms"],
            "升级不改动用户提交的记录（测试患者最终 symptoms 保持，含显式支具/睡眠值）",
        )
        check(
            table_counts(legacy_path) == EXPECTED_TABLE_COUNTS,
            "升级后各表行数不变（无重复种子/无丢失）",
            table_counts(legacy_path),
        )
    finally:
        legacy_manager.stop()

    with closing(sqlite3.connect(str(legacy_path))) as conn:
        version = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        check(
            version is not None and version[0] == "2",
            "升级后 meta.schema_version = 2",
            version[0] if version else None,
        )
    legacy_log_text = legacy_log.read_text(encoding="utf-8", errors="replace")
    check("Traceback" not in legacy_log_text and "ERROR" not in legacy_log_text, "旧版升级启动日志无 Traceback/ERROR")
    check(
        "Upgraded legacy seed tracking rows" in legacy_log_text,
        "升级日志记录回填了旧版种子行",
    )

    # Second start on the upgraded DB must be a no-op for the migration.
    legacy_manager = ServerProcess(port, legacy_path, legacy_log, legacy_env)
    try:
        legacy_manager.start()
        legacy_manager.wait_healthy()
        r = http("GET", "/api/integration/tracking/P00001")
        check(
            r.status == 200 and len(r.data) == 7
            and all(all(k in x["symptoms"] for k in OPTIONAL_SYMPTOM_FIELDS) for x in r.data),
            "升级后的库再次启动：数据与支具/睡眠字段保持（不重复迁移）",
        )
    finally:
        legacy_manager.stop()
    legacy_log_final = legacy_log.read_text(encoding="utf-8", errors="replace")
    check(
        legacy_log_final.count("Upgraded legacy seed tracking rows") == 1,
        "旧版升级只执行一次（第二次启动 schema_version=2 不再回填）",
        legacy_log_final.count("Upgraded legacy seed tracking rows"),
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Smoke test for the Rehab FastAPI backend (:8000), stdlib only."
    )
    parser.add_argument("--port", type=int, default=8000, help="port for the temporary backend (default 8000)")
    parser.add_argument("--keep-db", action="store_true", help="keep the temporary DB and server log after success")
    args = parser.parse_args()

    if port_in_use(args.port):
        print(
            f"[ERROR] 端口 {args.port} 已被占用。请先停止占用进程，或使用 "
            f"`python backend/smoke_test.py --port {args.port + 1}`。",
            file=sys.stderr,
        )
        return 2

    tmpdir = Path(tempfile.mkdtemp(prefix="rehab-smoke-"))
    db_path = tmpdir / "rehab.db"
    log_path = tmpdir / "server.log"
    env = os.environ.copy()
    env["REHAB_DB_PATH"] = str(db_path)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["REHAB_LOG_LEVEL"] = "INFO"

    manager = ServerProcess(args.port, db_path, log_path, env)
    started = time.time()
    print("=" * 70)
    print(f"Rehab backend smoke test  ->  http://127.0.0.1:{args.port}")
    print(f"temporary DB: {db_path}")
    print("=" * 70)
    try:
        run_suite(manager, db_path, log_path, args.port)
    except CheckFailure as exc:
        try:
            manager.stop()
        except Exception:
            pass
        print("\n" + "=" * 70)
        print(f"SMOKE TEST FAILED after {PASSED} passed checks: {exc}")
        print("=" * 70)
        print("--- server log tail ---")
        print(tail_log(log_path, 50))
        print(f"临时数据保留在: {tmpdir}")
        return 1
    except Exception:
        try:
            manager.stop()
        except Exception:
            pass
        print("\n" + "=" * 70)
        print(f"SMOKE TEST ERROR after {PASSED} passed checks")
        print("=" * 70)
        traceback.print_exc()
        print("--- server log tail ---")
        print(tail_log(log_path, 60))
        print(f"临时数据保留在: {tmpdir}")
        return 1

    elapsed = time.time() - started
    print("\n" + "=" * 70)
    print(f"SMOKE TEST PASSED — {PASSED} checks, all green ({elapsed:.1f}s)")
    print("=" * 70)
    print("覆盖: 健康/CORS · 两家庭码登录+大小写+空/无效 · 评估 summary/history/search/push/404 null")
    print("      · 训练处方 pending/push/PATCH · 打卡 7 天动态种子/支具·睡眠字段/from-to/upsert · 量表")
    print("      push->pending->submit->清空->results(session/by-patient)->409 · 处方查询/反馈/状态联动")
    print("      · 家庭码 SHA-256 落库（无明文）· SQLite 行数/种子幂等 · 重启持久化")
    print("      · 旧版库 schema_version 1->2 自动回填支具/睡眠字段（幂等，不重复迁移）")
    if args.keep_db:
        print(f"临时数据保留在: {tmpdir}")
    else:
        shutil.rmtree(tmpdir, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
