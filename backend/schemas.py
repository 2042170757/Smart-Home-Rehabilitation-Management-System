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


class AssessmentCreateRequest(StrictModel):
    assessed_at: str
    source: str
    health_summary: str
    functional_status: str
    rehab_goals: str
    precautions: str
    notes: str = ""


class AssessmentCorrectRequest(AssessmentCreateRequest):
    correction_reason: str


class ReferencePlanCreateRequest(StrictModel):
    title: str
    source: str
    target_goals: str
    activities: str
    frequency: str
    duration: str
    intensity: str
    precautions: str
    attachment_name: str | None = None


class ReferencePlanCorrectRequest(ReferencePlanCreateRequest):
    correction_reason: str


class PlanTaskInput(StrictModel):
    task_code: str | None = None
    name: str
    instructions: str
    frequency_per_day: int
    schedule_times: list[str]
    duration_minutes: int
    precautions: str
    completion_criteria: str
    rationale: str = ""
    evidence_refs: list[str] = []
    needs_professional_supplement: bool = False


class PlanContentRequest(StrictModel):
    overall_goal: str
    start_date: str
    end_date: str
    review_date: str
    precautions: str
    change_summary: str = ""
    tasks: list[PlanTaskInput]
    open_questions: list[str] = []


class PlanReviewRequest(StrictModel):
    comment: str = ""
    confirm_self_review: bool = False


class PlanAiDraftRequest(StrictModel):
    start_date: str | None = None
    end_date: str | None = None
    review_date: str | None = None


class FeedbackCreateRequest(StrictModel):
    feedback_state: str
    tags: list[str] = []
    note: str = ""
    reporter: str = "self"


class FeedbackCorrectRequest(StrictModel):
    feedback_state: str
    tags: list[str] = []
    note: str = ""
    reporter: str | None = None
    reason: str


class FeedbackBackfillRequest(StrictModel):
    feedback_state: str
    tags: list[str] = []
    note: str = ""
    reason: str


class FollowupReasonRequest(StrictModel):
    reason: str


class FollowupResolveRequest(StrictModel):
    note: str
    manual_confirmed: bool = False


class ConfigUpdateRequest(StrictModel):
    config: dict
    note: str = ""


class SnapshotCreateRequest(StrictModel):
    period_start: str | None = None
    period_end: str | None = None
    refresh: bool = False
    correction_reason: str | None = None
