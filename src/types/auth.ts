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
  summary: { today_tasks: number; unread_messages: number };
  notice: string;
}

export interface MedicalHomeResponse {
  account: Account;
  patient_count: number;
  todo: { pending_reviews: number; pending_followups: number; high_priority_followups: number };
  notice: string;
}
