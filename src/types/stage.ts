import type { Patient } from './auth';

export interface SnapshotFact {
  id: string;
  type: string;
  date: string;
  text: string;
}

export interface SnapshotAggregate {
  plan_version_id: number;
  plan_version_no: number;
  period_start: string;
  period_end: string;
  expected_occurrences: number;
  feedback_count: number;
  completed: number;
  partial: number;
  not_completed: number;
  no_feedback_count: number;
  completion_rate: number;
  feedback_coverage: number;
  barrier_distribution: Record<string, number>;
  followup_count: number;
  followup_open: number;
  followup_resolved: number;
  auto_adjust_count: number;
  reconciliation: { expected_equals_reported_plus_no_feedback: boolean; expected: number; reported: number; no_feedback: number };
}

export interface SnapshotSufficiency {
  min_feedback: number;
  feedback_count: number;
  sufficient: boolean;
}

export interface StageAnalysis {
  id: number;
  snapshot_id: number;
  patient_id: number;
  source: 'llm' | 'rule_fallback' | 'sufficiency_rule';
  conclusion: 'continue' | 'need_more_info' | 'adjust_draft';
  summary: string;
  reasons: Array<{ text: string; evidence_ids: string[] }>;
  next_review_date: string;
  missing_info: string[];
  model?: string | null;
  prompt_version?: string | null;
  degraded: boolean;
  llm_invocation_id?: number | null;
  created_by_account_id: number;
  created_at: string;
}

export interface AdjustmentPlanRef {
  id: number;
  version_no: number;
  status: string;
  change_type: string;
  source_analysis_id: number;
  overall_goal: string;
  created_at: string;
}

export interface SnapshotDetail {
  id: number;
  patient_id: number;
  patient_name?: string;
  patient_code?: string;
  plan_version_id: number;
  plan_version_no?: number;
  plan_overall_goal?: string;
  version_no: number;
  period_start: string;
  period_end: string;
  supersedes_id?: number | null;
  correction_reason?: string | null;
  content_hash: string;
  created_at: string;
  aggregate: SnapshotAggregate;
  facts: SnapshotFact[];
  evidence_index: Record<string, string[]>;
  sufficiency: SnapshotSufficiency;
  analyses: StageAnalysis[];
  adjustment_plans: AdjustmentPlanRef[];
  allowed?: { analyze: boolean; adjust_draft: boolean };
  active_plan?: { id: number; version_no: number; status: string } | null;
  idempotent_replay?: boolean;
  message?: string;
}

export interface SnapshotSummary {
  id: number;
  plan_version_id: number;
  plan_version_no?: number;
  version_no: number;
  period_start: string;
  period_end: string;
  supersedes_id?: number | null;
  correction_reason?: string | null;
  content_hash: string;
  aggregate: SnapshotAggregate;
  sufficiency: SnapshotSufficiency;
  created_at: string;
}

export interface SnapshotListResponse {
  patient: Patient;
  active_plan_id: number | null;
  active_plan_version_no: number | null;
  period_days: number;
  min_feedback: number;
  snapshots: SnapshotSummary[];
}
