# -*- coding: utf-8 -*-
"""uvicorn 入口：backend.main:app（scripts 使用 --app-dir .）。"""
from backend.app import create_app

app = create_app()
