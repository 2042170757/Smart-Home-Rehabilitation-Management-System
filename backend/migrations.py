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
    (
        6,
        "plan_versions_tasks_and_instances",
        """
        CREATE TABLE plan_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            version_no INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'active', 'rejected', 'superseded')),
            source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai')),
            overall_goal TEXT NOT NULL,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            review_date TEXT NOT NULL,
            precautions TEXT NOT NULL,
            change_summary TEXT NOT NULL DEFAULT '',
            open_questions_json TEXT NOT NULL DEFAULT '[]',
            created_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            created_at TEXT NOT NULL,
            updated_by_account_id INTEGER REFERENCES accounts(id),
            updated_at TEXT,
            submitted_by_account_id INTEGER REFERENCES accounts(id),
            submitted_at TEXT,
            reviewed_by_account_id INTEGER REFERENCES accounts(id),
            reviewed_at TEXT,
            review_comment TEXT,
            effective_from TEXT,
            content_hash TEXT,
            frozen_json TEXT,
            ai_invocation_id INTEGER REFERENCES llm_invocations(id),
            based_on_version_id INTEGER REFERENCES plan_versions(id),
            superseded_by_version_id INTEGER REFERENCES plan_versions(id),
            UNIQUE (patient_id, version_no)
        );
        CREATE UNIQUE INDEX idx_plan_versions_one_active ON plan_versions(patient_id) WHERE status = 'active';
        CREATE INDEX idx_plan_versions_patient ON plan_versions(patient_id, version_no DESC);

        CREATE TABLE plan_tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            plan_version_id INTEGER NOT NULL REFERENCES plan_versions(id),
            task_code TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL,
            instructions TEXT NOT NULL,
            frequency_per_day INTEGER NOT NULL,
            schedule_times_json TEXT NOT NULL,
            duration_minutes INTEGER NOT NULL,
            precautions TEXT NOT NULL,
            completion_criteria TEXT NOT NULL,
            rationale TEXT NOT NULL DEFAULT '',
            evidence_refs_json TEXT NOT NULL DEFAULT '[]',
            needs_professional_supplement INTEGER NOT NULL DEFAULT 0,
            UNIQUE (plan_version_id, task_code)
        );
        CREATE INDEX idx_plan_tasks_plan ON plan_tasks(plan_version_id, sort_order, id);

        CREATE TABLE task_instances (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            plan_version_id INTEGER NOT NULL REFERENCES plan_versions(id),
            plan_task_id INTEGER NOT NULL REFERENCES plan_tasks(id),
            task_code TEXT NOT NULL,
            task_name TEXT NOT NULL,
            scheduled_date TEXT NOT NULL,
            scheduled_time TEXT NOT NULL,
            scheduled_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            UNIQUE (plan_task_id, scheduled_date, scheduled_time)
        );
        CREATE INDEX idx_task_instances_patient_date ON task_instances(patient_id, scheduled_date, scheduled_time);
        CREATE INDEX idx_task_instances_plan ON task_instances(plan_version_id, status);

        CREATE TRIGGER trg_plan_versions_frozen
        BEFORE UPDATE ON plan_versions
        WHEN OLD.status != 'draft' AND (
            NEW.patient_id IS NOT OLD.patient_id OR NEW.version_no IS NOT OLD.version_no OR
            NEW.source IS NOT OLD.source OR NEW.overall_goal IS NOT OLD.overall_goal OR
            NEW.start_date IS NOT OLD.start_date OR NEW.end_date IS NOT OLD.end_date OR
            NEW.review_date IS NOT OLD.review_date OR NEW.precautions IS NOT OLD.precautions OR
            NEW.change_summary IS NOT OLD.change_summary OR NEW.open_questions_json IS NOT OLD.open_questions_json OR
            NEW.content_hash IS NOT OLD.content_hash OR NEW.frozen_json IS NOT OLD.frozen_json OR
            NEW.ai_invocation_id IS NOT OLD.ai_invocation_id OR NEW.based_on_version_id IS NOT OLD.based_on_version_id OR
            NEW.created_by_account_id IS NOT OLD.created_by_account_id OR NEW.created_at IS NOT OLD.created_at
        )
        BEGIN
            SELECT RAISE(ABORT, 'submitted plan versions are immutable');
        END;

        CREATE TRIGGER trg_plan_versions_no_delete
        BEFORE DELETE ON plan_versions
        BEGIN
            SELECT RAISE(ABORT, 'plan versions cannot be deleted');
        END;

        CREATE TRIGGER trg_plan_tasks_insert_frozen
        BEFORE INSERT ON plan_tasks
        WHEN (SELECT status FROM plan_versions WHERE id = NEW.plan_version_id) != 'draft'
        BEGIN
            SELECT RAISE(ABORT, 'plan tasks are frozen after submit');
        END;

        CREATE TRIGGER trg_plan_tasks_update_frozen
        BEFORE UPDATE ON plan_tasks
        WHEN (SELECT status FROM plan_versions WHERE id = OLD.plan_version_id) != 'draft'
        BEGIN
            SELECT RAISE(ABORT, 'plan tasks are frozen after submit');
        END;

        CREATE TRIGGER trg_plan_tasks_delete_frozen
        BEFORE DELETE ON plan_tasks
        WHEN (SELECT status FROM plan_versions WHERE id = OLD.plan_version_id) != 'draft'
        BEGIN
            SELECT RAISE(ABORT, 'plan tasks are frozen after submit');
        END;
        """,
    ),
    (
        7,
        "task_feedback_revisions_and_followups",
        """
        CREATE TABLE task_feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            task_instance_id INTEGER NOT NULL UNIQUE REFERENCES task_instances(id),
            plan_version_id INTEGER NOT NULL REFERENCES plan_versions(id),
            plan_task_id INTEGER NOT NULL REFERENCES plan_tasks(id),
            feedback_state TEXT NOT NULL CHECK (feedback_state IN ('completed', 'partial', 'not_completed')),
            tags_json TEXT NOT NULL DEFAULT '[]',
            note TEXT NOT NULL DEFAULT '',
            reporter TEXT NOT NULL CHECK (reporter IN ('self', 'family', 'medical')),
            source TEXT NOT NULL CHECK (source IN ('patient', 'medical_backfill')),
            reported_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            revision_no INTEGER NOT NULL DEFAULT 1,
            last_corrected_by_account_id INTEGER REFERENCES accounts(id),
            last_correction_reason TEXT,
            corrected_at TEXT
        );
        CREATE INDEX idx_task_feedback_patient ON task_feedback(patient_id, created_at DESC);

        CREATE TABLE task_feedback_revisions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            feedback_id INTEGER NOT NULL REFERENCES task_feedback(id),
            revision_no INTEGER NOT NULL,
            feedback_state TEXT NOT NULL,
            tags_json TEXT NOT NULL DEFAULT '[]',
            note TEXT NOT NULL DEFAULT '',
            reporter TEXT NOT NULL,
            source TEXT NOT NULL,
            changed_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            change_type TEXT NOT NULL CHECK (change_type IN ('create', 'correct', 'backfill')),
            reason TEXT,
            created_at TEXT NOT NULL,
            UNIQUE (feedback_id, revision_no)
        );
        CREATE INDEX idx_task_feedback_revisions_feedback ON task_feedback_revisions(feedback_id, revision_no);

        CREATE TRIGGER trg_feedback_revisions_no_update
        BEFORE UPDATE ON task_feedback_revisions
        BEGIN SELECT RAISE(ABORT, 'feedback revisions are append-only'); END;
        CREATE TRIGGER trg_feedback_revisions_no_delete
        BEFORE DELETE ON task_feedback_revisions
        BEGIN SELECT RAISE(ABORT, 'feedback revisions are append-only'); END;

        CREATE TABLE followups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            plan_version_id INTEGER REFERENCES plan_versions(id),
            task_instance_id INTEGER REFERENCES task_instances(id),
            feedback_id INTEGER REFERENCES task_feedback(id),
            trigger_code TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal')),
            title TEXT NOT NULL,
            reason TEXT NOT NULL,
            evidence_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
            resolution_note TEXT,
            resolved_by_account_id INTEGER REFERENCES accounts(id),
            resolved_at TEXT,
            dedupe_key TEXT NOT NULL UNIQUE,
            adjust_count INTEGER NOT NULL DEFAULT 0,
            last_adjusted_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_followups_patient_status ON followups(patient_id, status, created_at DESC);
        CREATE INDEX idx_followups_status_priority ON followups(status, priority, created_at DESC);
        """,
    ),
    (
        8,
        "rules_config_messages_and_followup_workflow",
        """
        ALTER TABLE task_instances ADD COLUMN reminder_at TEXT;
        UPDATE task_instances SET reminder_at = scheduled_at WHERE reminder_at IS NULL;

        CREATE TABLE config_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            version_no INTEGER NOT NULL UNIQUE,
            config_json TEXT NOT NULL,
            note TEXT,
            created_by_account_id INTEGER REFERENCES accounts(id),
            created_at TEXT NOT NULL
        );

        CREATE TABLE followups_v8 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            plan_version_id INTEGER REFERENCES plan_versions(id),
            task_instance_id INTEGER REFERENCES task_instances(id),
            feedback_id INTEGER REFERENCES task_feedback(id),
            trigger_code TEXT NOT NULL,
            problem_key TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal')),
            title TEXT NOT NULL,
            reason TEXT NOT NULL,
            evidence_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'pending_confirmation', 'resolved', 'cancelled')),
            resolution_note TEXT,
            resolved_by_account_id INTEGER REFERENCES accounts(id),
            resolved_at TEXT,
            dedupe_key TEXT UNIQUE,
            config_version INTEGER NOT NULL DEFAULT 1,
            handled_by_account_id INTEGER REFERENCES accounts(id),
            reopens_followup_id INTEGER,
            adjust_count INTEGER NOT NULL DEFAULT 0,
            last_adjusted_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO followups_v8(id, patient_id, plan_version_id, task_instance_id, feedback_id, trigger_code, problem_key,
                                 priority, title, reason, evidence_json, status, resolution_note, resolved_by_account_id,
                                 resolved_at, dedupe_key, config_version, handled_by_account_id, reopens_followup_id,
                                 adjust_count, last_adjusted_at, created_at, updated_at)
        SELECT id, patient_id, plan_version_id, task_instance_id, feedback_id, trigger_code,
               CASE WHEN dedupe_key LIKE 'T-01:%' THEN dedupe_key ELSE 'legacy:followup:' || id END,
               priority, title, reason, evidence_json, status, resolution_note, resolved_by_account_id,
               resolved_at, dedupe_key, 1, NULL, NULL, adjust_count, last_adjusted_at, created_at, updated_at
        FROM followups;
        DROP TABLE followups;
        ALTER TABLE followups_v8 RENAME TO followups;
        CREATE UNIQUE INDEX idx_followups_active_problem ON followups(problem_key) WHERE status IN ('open', 'in_progress', 'pending_confirmation');
        CREATE INDEX idx_followups_patient_status ON followups(patient_id, status, created_at DESC);
        CREATE INDEX idx_followups_status_priority ON followups(status, priority, created_at DESC);

        CREATE TABLE followup_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            followup_id INTEGER NOT NULL REFERENCES followups(id),
            event_type TEXT NOT NULL,
            actor_account_id INTEGER REFERENCES accounts(id),
            actor_role TEXT,
            from_status TEXT,
            to_status TEXT,
            summary TEXT NOT NULL,
            detail_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_followup_events_followup ON followup_events(followup_id, created_at, id);
        INSERT INTO followup_events(followup_id, event_type, actor_account_id, actor_role, from_status, to_status, summary, detail_json, created_at)
        SELECT id, 'created', NULL, 'system', NULL, status, '历史跟进记录（迁移导入）', '{}', created_at FROM followups;
        CREATE TRIGGER trg_followup_events_no_update BEFORE UPDATE ON followup_events BEGIN SELECT RAISE(ABORT, 'followup events are append-only'); END;
        CREATE TRIGGER trg_followup_events_no_delete BEFORE DELETE ON followup_events BEGIN SELECT RAISE(ABORT, 'followup events are append-only'); END;

        CREATE TABLE trigger_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            rule_code TEXT NOT NULL,
            problem_key TEXT,
            outcome TEXT NOT NULL,
            followup_id INTEGER REFERENCES followups(id),
            config_version INTEGER,
            detail_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_trigger_logs_patient ON trigger_logs(patient_id, created_at DESC);

        CREATE TABLE reminder_adjustments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            followup_id INTEGER NOT NULL UNIQUE REFERENCES followups(id),
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            task_instance_id INTEGER NOT NULL REFERENCES task_instances(id),
            plan_task_id INTEGER NOT NULL REFERENCES plan_tasks(id),
            rule_code TEXT NOT NULL,
            before_reminder_at TEXT NOT NULL,
            after_reminder_at TEXT NOT NULL,
            before_time TEXT,
            after_time TEXT,
            consent_version INTEGER,
            config_version INTEGER,
            created_at TEXT NOT NULL
        );

        CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipient_account_id INTEGER NOT NULL REFERENCES accounts(id),
            recipient_role TEXT NOT NULL,
            template TEXT NOT NULL,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            link TEXT,
            related_type TEXT,
            related_id TEXT,
            dedupe_key TEXT UNIQUE,
            is_read INTEGER NOT NULL DEFAULT 0,
            read_at TEXT,
            auto_reminder INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_messages_recipient ON messages(recipient_account_id, is_read, created_at DESC);
        """,
    ),
    (
        9,
        "stage_snapshots_analyses_and_adjustment_lineage",
        """
        ALTER TABLE plan_versions ADD COLUMN change_type TEXT NOT NULL DEFAULT 'initial';
        ALTER TABLE plan_versions ADD COLUMN source_snapshot_id INTEGER;
        ALTER TABLE plan_versions ADD COLUMN source_analysis_id INTEGER;

        CREATE TABLE stage_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            plan_version_id INTEGER NOT NULL REFERENCES plan_versions(id),
            version_no INTEGER NOT NULL,
            period_start TEXT NOT NULL,
            period_end TEXT NOT NULL,
            supersedes_id INTEGER REFERENCES stage_snapshots(id),
            correction_reason TEXT,
            data_json TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            created_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            created_at TEXT NOT NULL,
            UNIQUE (patient_id, plan_version_id, period_start, period_end, version_no)
        );
        CREATE INDEX idx_stage_snapshots_patient ON stage_snapshots(patient_id, created_at DESC, id DESC);
        CREATE TRIGGER trg_stage_snapshots_no_update BEFORE UPDATE ON stage_snapshots BEGIN SELECT RAISE(ABORT, 'stage snapshots are immutable'); END;
        CREATE TRIGGER trg_stage_snapshots_no_delete BEFORE DELETE ON stage_snapshots BEGIN SELECT RAISE(ABORT, 'stage snapshots are immutable'); END;

        CREATE TABLE stage_analyses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            snapshot_id INTEGER NOT NULL REFERENCES stage_snapshots(id),
            patient_id INTEGER NOT NULL REFERENCES patients(id),
            source TEXT NOT NULL CHECK (source IN ('llm', 'rule_fallback', 'sufficiency_rule')),
            conclusion TEXT NOT NULL CHECK (conclusion IN ('continue', 'need_more_info', 'adjust_draft')),
            summary TEXT NOT NULL,
            reasons_json TEXT NOT NULL DEFAULT '[]',
            next_review_date TEXT NOT NULL,
            missing_info_json TEXT NOT NULL DEFAULT '[]',
            model TEXT,
            prompt_version TEXT,
            degraded INTEGER NOT NULL DEFAULT 0,
            llm_invocation_id INTEGER REFERENCES llm_invocations(id),
            created_by_account_id INTEGER NOT NULL REFERENCES accounts(id),
            created_at TEXT NOT NULL
        );
        CREATE INDEX idx_stage_analyses_snapshot ON stage_analyses(snapshot_id, created_at DESC, id DESC);
        CREATE TRIGGER trg_stage_analyses_no_update BEFORE UPDATE ON stage_analyses BEGIN SELECT RAISE(ABORT, 'stage analyses are immutable'); END;
        CREATE TRIGGER trg_stage_analyses_no_delete BEFORE DELETE ON stage_analyses BEGIN SELECT RAISE(ABORT, 'stage analyses are immutable'); END;
        """,
    ),
]
