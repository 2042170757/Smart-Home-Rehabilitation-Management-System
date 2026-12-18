# -*- coding: utf-8 -*-
"""密码哈希、会话令牌与输入校验。仅使用 Python 标准库，避免额外依赖。"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import string

PBKDF2_ITERATIONS = 240_000
USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{4,32}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iterations, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations))
        return hmac.compare_digest(dk.hex(), hash_hex)
    except (ValueError, TypeError):
        return False


def password_problem(password: str) -> str | None:
    """返回错误提示；合法返回 None。"""
    if not isinstance(password, str):
        return "密码必须是字符串"
    if len(password) < 8 or len(password) > 64:
        return "密码长度需为 8–64 位"
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        return "密码需同时包含字母和数字"
    if any(ch.isspace() for ch in password):
        return "密码不能包含空格"
    return None


def normalize_username(username: str) -> str:
    return (username or "").strip().lower()


def username_problem(username: str) -> str | None:
    if not isinstance(username, str) or not USERNAME_RE.match(username.strip()):
        return "用户名需为 4–32 位字母、数字或下划线"
    return None


def time_problem(value: str, label: str = "时间") -> str | None:
    if not isinstance(value, str) or not TIME_RE.match(value):
        return f"{label}格式应为 HH:MM（24 小时制）"
    return None


def hhmm_to_minutes(value: str) -> int:
    hour, minute = value.split(":")
    return int(hour) * 60 + int(minute)


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_temp_password(length: int = 10) -> str:
    """管理员重置用临时密码：确保同时含字母与数字，且易读。"""
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    digits = "23456789"
    alphabet = letters + digits
    while True:
        body = "".join(secrets.choice(alphabet) for _ in range(max(8, length - 2)))
        candidate = "Jk" + body
        if any(c.isalpha() for c in candidate) and any(c.isdigit() for c in candidate):
            return candidate
    # pragma: no cover
    return "Jk" + "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(8))
