# -*- coding: utf-8 -*-
"""SQLite 版本化迁移。新系统从 v3 开始；旧儿童业务数据库整体备份后重建。"""

MIGRATIONS = [
    (
        3,
        "accounts_sessions_patients_preferences_audit",
        """
        CREATE TABLE accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL COLLATE NOCASE UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('patient', 'medical', 'admin')),
            display_name TEXT NOT NULL,
            title TEXT,
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled', 'rejected')),
            rejection_reason TEXT,
            created_at TEXT NOT NULL,
            reviewed_by INTEGER REFERENCES accounts(id),
            reviewed_at TEXT,
            disabled_at TEXT
        );
        CREATE INDEX idx_accounts_role_status ON accounts(role, status);

        CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY,
            account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            created_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            ip TEXT,
            user_agent TEXT
        );
        CREATE INDEX idx_sessions_account ON sessions(account_id);

        CREATE TABLE patients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_code TEXT NOT NULL UNIQUE,
            account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            sex TEXT CHECK (sex IS NULL OR sex IN ('male', 'female', 'other')),
            birth_date TEXT,
            contact TEXT,
            address TEXT,
            emergency_contact TEXT,
            health_summary TEXT NOT NULL DEFAULT '',
            rehab_precautions TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_patients_name ON patients(name);

        CREATE TABLE patient_preference_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
            version INTEGER NOT NULL,
            allow_reminders INTEGER NOT NULL DEFAULT 1 CHECK (allow_reminders IN (0, 1)),
            allowed_start TEXT NOT NULL,
            allowed_end TEXT NOT NULL,
            daily_limit INTEGER NOT NULL,
            min_interval_minutes INTEGER NOT NULL,
            quiet_start TEXT NOT NULL,
            quiet_end TEXT NOT NULL,
            allow_ai INTEGER NOT NULL DEFAULT 1 CHECK (allow_ai IN (0, 1)),
            created_by_account_id INTEGER REFERENCES accounts(id),
            created_at TEXT NOT NULL,
            UNIQUE (patient_id, version)
        );
        CREATE INDEX idx_pref_patient ON patient_preference_versions(patient_id, version DESC);

        CREATE TABLE audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_account_id INTEGER,
            actor_role TEXT NOT NULL,
            action TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT,
            patient_id INTEGER,
            before_json TEXT,
            after_json TEXT,
            reason TEXT,
            request_id TEXT,
            ip TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_audit_action_time ON audit_logs(action, created_at);
        CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);

        CREATE TRIGGER trg_audit_no_update
        BEFORE UPDATE ON audit_logs
        BEGIN
            SELECT RAISE(ABORT, 'audit_logs is append-only');
        END;
        CREATE TRIGGER trg_audit_no_delete
        BEFORE DELETE ON audit_logs
        BEGIN
            SELECT RAISE(ABORT, 'audit_logs is append-only');
        END;
        """,
    ),
    (
        4,
        "assessments_and_reference_plans",
        """
        CREATE TABLE assessments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            assessed_at TEXT NOT NULL,
            assessor_account_id INTEGER NOT NULL REFERENCES accounts(id),
            source TEXT NOT NULL,
            health_summary TEXT NOT NULL,
            functional_status TEXT NOT NULL,
            rehab_goals TEXT NOT NULL,
            precautions TEXT NOT NULL,
            notes TEXT NOT NULL DEFAULT '',
            supersedes_id INTEGER UNIQUE REFERENCES assessments(id),
            correction_reason TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_assessments_patient ON assessments(patient_id, assessed_at DESC, id DESC);

        CREATE TABLE reference_plans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            title TEXT NOT NULL,
            source TEXT NOT NULL,
            target_goals TEXT NOT NULL,
            activities TEXT NOT NULL,
            frequency TEXT NOT NULL,
            duration TEXT NOT NULL,
            intensity TEXT NOT NULL,
            precautions TEXT NOT NULL,
            attachment_name TEXT,
            recorded_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            supersedes_id INTEGER UNIQUE REFERENCES reference_plans(id),
            correction_reason TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_reference_plans_patient ON reference_plans(patient_id, created_at DESC, id DESC);

        CREATE TRIGGER trg_assessments_no_update
        BEFORE UPDATE ON assessments
        BEGIN
            SELECT RAISE(ABORT, 'assessments are append-only');
        END;
        CREATE TRIGGER trg_assessments_no_delete
        BEFORE DELETE ON assessments
        BEGIN
            SELECT RAISE(ABORT, 'assessments are append-only');
        END;
        CREATE TRIGGER trg_reference_plans_no_update
        BEFORE UPDATE ON reference_plans
        BEGIN
            SELECT RAISE(ABORT, 'reference_plans are append-only');
        END;
        CREATE TRIGGER trg_reference_plans_no_delete
        BEFORE DELETE ON reference_plans
        BEGIN
            SELECT RAISE(ABORT, 'reference_plans are append-only');
        END;
        """,
    ),
    (
        5,
        "llm_invocations",
        """
        CREATE TABLE llm_invocations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            purpose TEXT NOT NULL,
            patient_id INTEGER REFERENCES patients(id),
            model TEXT,
            prompt_version TEXT,
            input_hash TEXT NOT NULL,
            input_summary_json TEXT,
            output_json TEXT,
            status TEXT NOT NULL CHECK (status IN ('pending', 'success', 'invalid_output', 'timeout', 'error')),
            error_code TEXT,
            error_message TEXT,
            latency_ms INTEGER,
            retry_count INTEGER NOT NULL DEFAULT 0,
            related_type TEXT,
            related_id TEXT,
            created_by_account_id INTEGER REFERENCES accounts(id),
            created_at TEXT NOT NULL,
            finished_at TEXT
        );
        CREATE INDEX idx_llm_invocations_patient ON llm_invocations(patient_id, created_at DESC, id DESC);
        CREATE INDEX idx_llm_invocations_purpose ON llm_invocations(purpose, created_at DESC);
        CREATE INDEX idx_llm_invocations_related ON llm_invocations(related_type, related_id);
        """,
    ),
]
