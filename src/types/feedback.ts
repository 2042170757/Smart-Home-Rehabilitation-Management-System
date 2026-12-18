export type FeedbackState = 'completed' | 'partial' | 'not_completed';
export type FeedbackTag = 'forgot' | 'unclear' | 'time_unsuitable' | 'discomfort' | 'other';
export type FeedbackReporter = 'self' | 'family' | 'medical';

export const FEEDBACK_STATE_LABELS: Record<FeedbackState, string> = {
  completed: '已完成',
  partial: '部分完成',
  not_completed: '未完成',
};

export const FEEDBACK_TAG_LABELS: Record<FeedbackTag, string> = {
  forgot: '忘记了',
  unclear: '动作不理解',
  time_unsuitable: '时间不合适',
  discomfort: '身体不适',
  other: '其他',
};

export const FEEDBACK_REPORTER_LABELS: Record<string, string> = {
  self: '患者本人',
  family: '家属代填',
  medical: '医护补录/更正',
};

export interface FeedbackRevision {
  id: number;
  feedback_id: number;
  revision_no: number;
  feedback_state: FeedbackState;
  state_label: string;
  tags: FeedbackTag[];
  tag_labels: string[];
  note: string;
  reporter: FeedbackReporter;
  reporter_label: string;
  source: string;
  changed_by_account_id: number;
  changed_by_name: string;
  change_type: 'create' | 'correct' | 'backfill';
  reason?: string | null;
  created_at: string;
}

export interface Feedback {
  id: number;
  patient_id: number;
  task_instance_id: number;
  plan_version_id: number;
  plan_task_id: number;
  feedback_state: FeedbackState;
  state_label: string;
  tags: FeedbackTag[];
  tag_labels: string[];
  note: string;
  reporter: FeedbackReporter;
  reporter_label: string;
  reporter_name?: string | null;
  source: 'patient' | 'medical_backfill';
  reported_by_account_id: number;
  created_at: string;
  updated_at: string;
  revision_no: number;
  last_corrected_by_account_id?: number | null;
  last_correction_reason?: string | null;
  corrected_at?: string | null;
  can_correct: boolean;
  revisions?: FeedbackRevision[];
}

export interface FeedbackHistoryItem {
  id: number;
  plan_version_id: number;
  plan_version_no?: number | null;
  task_code: string;
  task_name: string;
  scheduled_date: string;
  scheduled_time: string;
  scheduled_at: string;
  status: string;
  instructions?: string | null;
  duration_minutes?: number | null;
  precautions?: string | null;
  completion_criteria?: string | null;
  feedback: Feedback | null;
  can_feedback: boolean;
  can_correct: boolean;
  discomfort_followup_id?: number | null;
}

export interface FeedbackHistoryResponse {
  today: string;
  from_date: string;
  to_date: string;
  days: number;
  items: FeedbackHistoryItem[];
  notice: string;
  patient?: import('./auth').Patient;
}

export interface FeedbackCreatePayload {
  feedback_state: FeedbackState;
  tags: FeedbackTag[];
  note: string;
  reporter: 'self' | 'family';
}

export interface FeedbackCorrectPayload {
  feedback_state: FeedbackState;
  tags: FeedbackTag[];
  note: string;
  reporter?: 'self' | 'family';
  reason: string;
}

export interface FeedbackBackfillPayload {
  feedback_state: FeedbackState;
  tags: FeedbackTag[];
  note: string;
  reason: string;
}

export interface FeedbackMutationResponse {
  message: string;
  feedback: Feedback;
  followup_id: number | null;
  idempotent_replay: boolean;
}

export interface Followup {
  id: number;
  patient_id: number;
  patient_name?: string | null;
  patient_code?: string | null;
  plan_version_id?: number | null;
  task_instance_id?: number | null;
  feedback_id?: number | null;
  trigger_code: string;
  problem_key?: string;
  priority: 'high' | 'normal';
  title: string;
  reason: string;
  evidence: Record<string, unknown>;
  status: 'open' | 'in_progress' | 'pending_confirmation' | 'resolved' | 'cancelled';
  status_label?: string;
  resolution_note?: string | null;
  resolved_by_account_id?: number | null;
  resolved_at?: string | null;
  dedupe_key: string;
  adjust_count: number;
  config_version?: number;
  handled_by_account_id?: number | null;
  reopens_followup_id?: number | null;
  last_adjusted_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FollowupEvent {
  id: number;
  followup_id: number;
  event_type: string;
  actor_account_id?: number | null;
  actor_role?: string | null;
  from_status?: string | null;
  to_status?: string | null;
  summary: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface ReminderAdjustment {
  id: number;
  followup_id: number;
  task_instance_id: number;
  plan_task_id: number;
  rule_code: string;
  before_reminder_at: string;
  after_reminder_at: string;
  before_time?: string | null;
  after_time?: string | null;
  consent_version?: number | null;
  config_version?: number | null;
  created_at: string;
}

export interface FollowupDetail extends Followup {
  status_label: string;
  events: FollowupEvent[];
  reminder_adjustments: ReminderAdjustment[];
  messages: Array<{ id: number; recipient_role: string; template: string; title: string; body: string; is_read: boolean; created_at: string }>;
  allowed_actions: { start: boolean; pending_confirmation: boolean; resolve: boolean; cancel: boolean; reopen: boolean };
}

export interface FollowupListResponse {
  followups: Followup[];
  counts: { open_total: number; high_open: number };
}
