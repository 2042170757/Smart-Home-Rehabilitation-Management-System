export type Role = 'patient' | 'medical' | 'admin';
export type AccountStatus = 'pending' | 'active' | 'disabled' | 'rejected';
export type Sex = 'male' | 'female' | 'other';

export interface Account {
  id: number;
  username: string;
  role: Role;
  display_name: string;
  title?: string | null;
  status: AccountStatus;
  rejection_reason?: string | null;
  created_at?: string;
  reviewed_by?: number | null;
  reviewed_at?: string | null;
  patient_id?: number | null;
  patient_code?: string | null;
  patient_name?: string | null;
  profile_complete?: boolean | null;
  missing_fields?: string[] | null;
}

export interface MissingField {
  field: string;
  label: string;
}

export interface Patient {
  id: number;
  patient_code: string;
  account_id: number;
  name: string;
  sex: Sex | null;
  sex_label: string;
  birth_date: string | null;
  age: number | null;
  contact: string | null;
  address?: string | null;
  emergency_contact?: string | null;
  health_summary: string;
  rehab_precautions: string;
  tags: string[];
  created_at?: string;
  updated_at?: string;
  profile_complete: boolean;
  missing_fields: MissingField[];
}

export interface Preference {
  version: number;
  allow_reminders: boolean;
  allowed_start: string;
  allowed_end: string;
  daily_limit: number;
  min_interval_minutes: number;
  quiet_start: string;
  quiet_end: string;
  allow_ai: boolean;
  created_at?: string;
}

export interface SessionPayload {
  account: Account;
  patient: Patient | null;
  redirect: string;
}

export interface RegisterPayload {
  role: 'patient' | 'medical';
  username: string;
  password: string;
  display_name: string;
  patient_name?: string;
  title?: string;
}

export interface RegisterResponse {
  account: Account;
  patient_id?: number | null;
  patient_code?: string | null;
  message: string;
}

export interface ProfilePayload {
  name: string;
  sex: Sex;
  birth_date: string;
  contact: string;
  address?: string | null;
  emergency_contact?: string | null;
  health_summary: string;
  rehab_precautions: string;
}

export interface PreferencesPayload {
  allow_reminders: boolean;
  allowed_start: string;
  allowed_end: string;
  daily_limit: number;
  min_interval_minutes: number;
  quiet_start: string;
  quiet_end: string;
  allow_ai: boolean;
}

export interface AdminOverview {
  counts: Record<string, Record<string, number>>;
  pending_total: number;
  patient_total: number;
  medical_total: number;
  admin_total: number;
}

export interface AdminAccount extends Account {
  patient_id?: number | null;
  patient_code?: string | null;
  patient_name?: string | null;
  profile_complete?: boolean | null;
  missing_fields?: string[] | null;
}

export interface AuditItem {
  id: number;
  actor_account_id?: number | null;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  reason?: string | null;
  created_at: string;
  before?: unknown;
  after?: unknown;
}

export interface MedicalPatientSummary {
  patient_id: number;
  patient_code: string;
  name: string;
  sex: Sex | null;
  sex_label: string;
  age: number | null;
  birth_date: string | null;
  contact: string | null;
  account_status: string;
  username: string;
  profile_complete: boolean;
  created_at: string;
  updated_at: string;
}

export interface PatientDetail {
  patient: Patient;
  account: Account;
  profile_complete: boolean;
}

export interface PatientProfileResponse {
  account: Account;
  patient: Patient;
  profile_complete: boolean;
  missing_fields: MissingField[];
  message?: string;
}

export interface PatientHomeResponse {
  account: Account;
  patient: Patient;
  preference: Preference | null;
  summary: {
    today_tasks: number;
    unread_messages: number;
    assessments?: number;
    reference_plans?: number;
    active_plan_id?: number | null;
    active_plan_version_no?: number | null;
  };
  notice: string;
}

export interface MedicalHomeResponse {
  account: Account;
  patient_count: number;
  todo: { pending_reviews: number; pending_followups: number; high_priority_followups: number };
  notice: string;
}

export interface Assessment {
  id: number;
  patient_id: number;
  assessed_at: string;
  assessor_account_id: number;
  assessor_name?: string | null;
  source: string;
  health_summary: string;
  functional_status: string;
  rehab_goals: string;
  precautions: string;
  notes: string;
  supersedes_id?: number | null;
  correction_reason?: string | null;
  created_at?: string;
  is_current: boolean;
  superseded_by_id?: number | null;
}

export interface AssessmentPayload {
  assessed_at: string;
  source: string;
  health_summary: string;
  functional_status: string;
  rehab_goals: string;
  precautions: string;
  notes?: string;
}

export interface ReferencePlan {
  id: number;
  patient_id: number;
  title: string;
  source: string;
  target_goals: string;
  activities: string;
  frequency: string;
  duration: string;
  intensity: string;
  precautions: string;
  attachment_name?: string | null;
  recorded_by_account_id: number;
  recorder_name?: string | null;
  supersedes_id?: number | null;
  correction_reason?: string | null;
  created_at?: string;
  is_current: boolean;
  superseded_by_id?: number | null;
}

export interface ReferencePlanPayload {
  title: string;
  source: string;
  target_goals: string;
  activities: string;
  frequency: string;
  duration: string;
  intensity: string;
  precautions: string;
  attachment_name?: string | null;
}

export interface ReadinessItem {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface ReadinessResponse {
  patient_id: number;
  ready: boolean;
  items: ReadinessItem[];
  missing: string[];
  ai_allowed: boolean;
  assessment_count: number;
  reference_plan_count: number;
  latest_assessment: Assessment | null;
  patient: Patient;
}

export interface ClinicalBundle {
  assessments: Assessment[];
  reference_plans: ReferencePlan[];
  readiness: ReadinessResponse;
}

export interface PatientClinicalResponse {
  assessments: Assessment[];
  reference_plans: ReferencePlan[];
  notice: string;
}

export interface LlmHealth {
  reachable: boolean;
  llm: boolean;
  mode?: 'mock' | 'deepseek' | 'unknown' | string;
  model?: string;
  fallback_model?: string;
  prompt_versions?: Record<string, string>;
  purposes?: string[];
  error?: string;
  status?: string;
  service?: string;
}
