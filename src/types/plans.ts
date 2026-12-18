import type { Patient, ReadinessResponse } from './auth';
import type { Feedback } from './feedback';

export type PlanStatus = 'draft' | 'pending_review' | 'active' | 'rejected' | 'superseded';
export type PlanSource = 'manual' | 'ai';

export interface PlanTask {
  id?: number;
  task_code?: string;
  name: string;
  instructions: string;
  frequency_per_day: number;
  schedule_times: string[];
  duration_minutes: number;
  precautions: string;
  completion_criteria: string;
  rationale: string;
  evidence_refs: string[];
  needs_professional_supplement: boolean;
}

export interface PlanTaskPayload {
  task_code?: string;
  name: string;
  instructions: string;
  frequency_per_day: number;
  schedule_times: string[];
  duration_minutes: number;
  precautions: string;
  completion_criteria: string;
  rationale?: string;
  evidence_refs?: string[];
  needs_professional_supplement?: boolean;
}

export interface PlanContentPayload {
  overall_goal: string;
  start_date: string;
  end_date: string;
  review_date: string;
  precautions: string;
  change_summary?: string;
  tasks: PlanTaskPayload[];
  open_questions?: string[];
}

export interface PlanSummary {
  id: number;
  patient_id: number;
  version_no: number;
  status: PlanStatus;
  source: PlanSource;
  overall_goal: string;
  start_date: string;
  end_date: string;
  review_date: string;
  precautions: string;
  change_summary: string;
  created_by_account_id: number;
  creator_name?: string | null;
  created_at: string;
  updated_at?: string | null;
  submitted_by_account_id?: number | null;
  submitter_name?: string | null;
  submitted_at?: string | null;
  reviewed_by_account_id?: number | null;
  reviewer_name?: string | null;
  reviewed_at?: string | null;
  review_comment?: string | null;
  effective_from?: string | null;
  ai_invocation_id?: number | null;
  based_on_version_id?: number | null;
  superseded_by_version_id?: number | null;
  task_count: number | null;
}

export interface DiffField {
  field: string;
  label: string;
  before: unknown;
  after: unknown;
}

export interface PlanDiff {
  from: { id: number; version_no: number; status: PlanStatus };
  to: { id: number; version_no: number; status: PlanStatus };
  meta_changes: DiffField[];
  added_tasks: Array<{ task_code: string; name: string }>;
  removed_tasks: Array<{ task_code: string; name: string }>;
  changed_tasks: Array<{ task_code: string; name: string; changes: DiffField[] }>;
  unchanged_task_codes: string[];
}

export interface PlanDetail extends PlanSummary {
  tasks: PlanTask[];
  open_questions: string[];
  diff_from_previous: PlanDiff | null;
  frozen: boolean;
  content_hash: string | null;
  can_edit?: boolean;
  can_submit?: boolean;
  can_review?: boolean;
  is_self_review?: boolean;
  instance_counts: Record<string, number>;
}

export interface PlanListResponse {
  patient: Patient;
  readiness: ReadinessResponse;
  versions: PlanSummary[];
  active_plan_id: number | null;
  latest_plan_id: number | null;
}

export interface PlanReviewPayload {
  comment?: string;
  confirm_self_review?: boolean;
}

export interface PatientPlanTaskInstance {
  id: number;
  plan_version_id: number;
  task_code: string;
  task_name: string;
  scheduled_date: string;
  scheduled_time: string;
  scheduled_at: string;
  status: string;
  instructions: string;
  duration_minutes: number;
  precautions: string;
  completion_criteria: string;
  feedback?: Feedback | null;
  can_feedback?: boolean;
  can_correct?: boolean;
  discomfort_followup_id?: number | null;
}

export interface PatientPlanHistoryItem {
  id: number;
  version_no: number;
  overall_goal: string;
  start_date: string;
  end_date: string;
  task_count: number;
  superseded_by_version_id?: number | null;
}

export interface PatientPlanResponse {
  today: string;
  plan: (PlanSummary & { tasks: PlanTask[]; open_questions: string[] }) | null;
  today_instances: PatientPlanTaskInstance[];
  history: PatientPlanHistoryItem[];
}
