# -*- coding: utf-8 -*-
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("REHAB_DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("REHAB_AUTO_SEED", "0")
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_INITIAL_PASSWORD", "Admin@123456")
    monkeypatch.setenv("SESSION_IDLE_MINUTES", "30")
    monkeypatch.setenv("SESSION_ABSOLUTE_HOURS", "12")
    monkeypatch.setenv("PATROL_ENABLED", "0")
    from backend.app import create_app

    return create_app()


@pytest.fixture
def client(app):
    return TestClient(app)


ADMIN = ("admin", "Admin@123456")


def register_account(app, *, role="patient", username="patient_a", password="Patient@123", display_name="测试用户", patient_name="测试患者", title=None):
    c = TestClient(app)
    body = {
        "role": role,
        "username": username,
        "password": password,
        "display_name": display_name,
    }
    if role == "patient":
        body["patient_name"] = patient_name
    if title:
        body["title"] = title
    r = c.post("/api/auth/register", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def login_client(app, username, password):
    c = TestClient(app)
    r = c.post("/api/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return c, r.json()


def admin_client(app):
    return login_client(app, *ADMIN)


def get_account_id(app, admin, username):
    r = admin.get("/api/admin/accounts", params={"q": username})
    assert r.status_code == 200, r.text
    items = [a for a in r.json()["accounts"] if a["username"].lower() == username.lower()]
    assert items, f"account {username} not found"
    return items[0]["id"]


def approve_new_account(app, admin, *, role="patient", username="patient_a", password="Patient@123", display_name="测试用户", patient_name="测试患者", title=None):
    reg = register_account(app, role=role, username=username, password=password, display_name=display_name, patient_name=patient_name, title=title)
    aid = reg["account"]["id"]
    r = admin.post(f"/api/admin/accounts/{aid}/approve")
    assert r.status_code == 200, r.text
    return reg, aid
