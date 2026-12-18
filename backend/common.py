"""Small shared helpers for the Rehab data backend (time, ids, hashing)."""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone


def utc_now() -> datetime:
    """Current time as a timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    """Format a datetime as UTC ISO-8601 with millisecond precision and a Z suffix."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def iso_now() -> str:
    return iso(utc_now())


def epoch_now() -> int:
    """Current Unix time in whole seconds (used by the prescriptions API)."""
    return int(utc_now().timestamp())


def new_id(prefix: str = "") -> str:
    """Short, URL-safe, unique identifier with an optional readable prefix."""
    return f"{prefix}{uuid.uuid4().hex[:12]}"


def hash_family_code(code: str) -> str:
    """SHA-256 of the normalized (trimmed, upper-cased) family code.

    Only this digest is persisted; plaintext family codes never reach SQLite.
    Normalizing before hashing makes login case-insensitive.
    """
    normalized = (code or "").strip().upper()
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()
