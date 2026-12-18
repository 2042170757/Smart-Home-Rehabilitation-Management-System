# -*- coding: utf-8 -*-
"""运行配置：全部从环境变量读取，便于测试/演示隔离；密钥不写入代码或仓库。"""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def db_path() -> Path:
    value = os.getenv("REHAB_DB_PATH", "").strip()
    if value:
        return Path(value).expanduser().resolve()
    return BASE_DIR / "data" / "rehab.db"


def admin_username() -> str:
    return os.getenv("ADMIN_USERNAME", "admin").strip() or "admin"


def admin_initial_password() -> str:
    return os.getenv("ADMIN_INITIAL_PASSWORD", "Admin@123456")


def auto_seed() -> bool:
    return os.getenv("REHAB_AUTO_SEED", "1").strip() != "0"


def session_idle_minutes() -> int:
    return max(1, _int_env("SESSION_IDLE_MINUTES", 30))


def session_absolute_hours() -> int:
    return max(1, _int_env("SESSION_ABSOLUTE_HOURS", 12))


def cookie_secure() -> bool:
    return os.getenv("COOKIE_SECURE", "0").strip() == "1"


def session_cookie_name() -> str:
    return os.getenv("SESSION_COOKIE_NAME", "jiakang_session")


def app_env() -> str:
    return os.getenv("APP_ENV", "development").strip() or "development"


def llm_gateway_url() -> str:
    return os.getenv("LLM_GATEWAY_URL", "http://127.0.0.1:8002").rstrip("/")


def llm_internal_token() -> str:
    return os.getenv("LLM_INTERNAL_TOKEN", "jiakang-local-internal-token")


def llm_timeout_seconds() -> int:
    return max(5, _int_env("LLM_TIMEOUT_SECONDS", 120))


def llm_health_timeout_seconds() -> int:
    return max(1, _int_env("LLM_HEALTH_TIMEOUT_SECONDS", 3))


def patrol_enabled() -> bool:
    return os.getenv("PATROL_ENABLED", "1").strip() != "0"


def patrol_interval_seconds() -> int:
    return max(15, _int_env("PATROL_INTERVAL_SECONDS", 120))
