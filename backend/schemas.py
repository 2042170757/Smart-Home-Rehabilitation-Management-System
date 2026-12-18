# -*- coding: utf-8 -*-
"""请求体模型：Pydantic 负责类型/必填，业务规则在服务层统一校验并返回中文错误。"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RegisterRequest(StrictModel):
    role: Literal["patient", "medical"]
    username: str
    password: str
    display_name: str
    patient_name: str | None = None
    title: str | None = None


class LoginRequest(StrictModel):
    username: str
    password: str


class ChangePasswordRequest(StrictModel):
    current_password: str
    new_password: str


class RejectRequest(StrictModel):
    reason: str


class ProfileUpdateRequest(StrictModel):
    name: str
    sex: Literal["male", "female", "other"]
    birth_date: str
    contact: str
    address: str | None = None
    emergency_contact: str | None = None
    health_summary: str = ""
    rehab_precautions: str = ""


class PreferencesUpdateRequest(StrictModel):
    allow_reminders: bool
    allowed_start: str
    allowed_end: str
    daily_limit: int
    min_interval_minutes: int
    quiet_start: str
    quiet_end: str
    allow_ai: bool
