import { apiRequest } from './http';
import type {
  PatientPlanResponse,
  PlanContentPayload,
  PlanDetail,
  PlanListResponse,
  PlanReviewPayload,
} from '../types/plans';
import type {
  FeedbackBackfillPayload,
  FeedbackCorrectPayload,
  FeedbackCreatePayload,
  FeedbackHistoryResponse,
  FeedbackMutationResponse,
  FollowupListResponse,
  FollowupDetail,
} from '../types/feedback';
import type { AdminConfigResponse, MessagesResponse, RuleConfig } from '../types/rules';
import type { SnapshotDetail, SnapshotListResponse } from '../types/stage';
import type {
  Account,
  AdminAccount,
  AdminOverview,
  Assessment,
  AssessmentPayload,
  AuditItem,
  ClinicalBundle,
  LlmHealth,
  MedicalHomeResponse,
  MedicalPatientSummary,
  PatientClinicalResponse,
  PatientDetail,
  PatientHomeResponse,
  PatientProfileResponse,
  Preference,
  PreferencesPayload,
  ProfilePayload,
  ReferencePlan,
  ReferencePlanPayload,
  RegisterPayload,
  RegisterResponse,
  SessionPayload,
} from '../types/auth';

export const authApi = {
  register: (payload: RegisterPayload) => apiRequest<RegisterResponse>('/auth/register', { method: 'POST', body: payload }),
  login: (username: string, password: string) =>
    apiRequest<SessionPayload>('/auth/login', { method: 'POST', body: { username, password } }),
  logout: () => apiRequest<{ message: string }>('/auth/logout', { method: 'POST' }),
  me: () => apiRequest<SessionPayload>('/auth/me'),
  changePassword: (current_password: string, new_password: string) =>
    apiRequest<{ message: string }>('/auth/change-password', { method: 'POST', body: { current_password, new_password } }),
};

export const patientApi = {
  home: () => apiRequest<PatientHomeResponse>('/patient/home'),
  getProfile: () => apiRequest<PatientProfileResponse>('/patient/profile'),
  updateProfile: (payload: ProfilePayload) =>
    apiRequest<PatientProfileResponse>('/patient/profile', { method: 'PUT', body: payload }),
  getPreferences: () =>
    apiRequest<{ current: Preference | null; history: Preference[] }>('/patient/preferences'),
  updatePreferences: (payload: PreferencesPayload) =>
    apiRequest<{ message: string; preference: Preference; history: Preference[] }>('/patient/preferences', {
      method: 'PUT',
      body: payload,
    }),
  clinical: () => apiRequest<PatientClinicalResponse>('/patient/clinical'),
  plan: () => apiRequest<PatientPlanResponse>('/patient/plan'),
  createFeedback: (instanceId: number, payload: FeedbackCreatePayload) =>
    apiRequest<FeedbackMutationResponse>(`/patient/task-instances/${instanceId}/feedback`, {
      method: 'POST',
      body: payload,
    }),
  correctFeedback: (feedbackId: number, payload: FeedbackCorrectPayload & { reporter: 'self' | 'family' }) =>
    apiRequest<FeedbackMutationResponse>(`/patient/feedback/${feedbackId}`, {
      method: 'PUT',
      body: payload,
    }),
  history: (days = 14) => apiRequest<FeedbackHistoryResponse>(`/patient/history?days=${days}`),
  messages: () => apiRequest<MessagesResponse>('/patient/messages'),
  readMessage: (id: number) => apiRequest<{ message: string }>(`/patient/messages/${id}/read`, { method: 'POST' }),
  readAllMessages: () => apiRequest<{ message: string }>('/patient/messages/read-all', { method: 'POST' }),
};

export const adminApi = {
  overview: () => apiRequest<AdminOverview>('/admin/overview'),
  listAccounts: (params: { role?: string; status?: string; q?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.role) search.set('role', params.role);
    if (params.status) search.set('status', params.status);
    if (params.q) search.set('q', params.q);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return apiRequest<{ accounts: AdminAccount[]; total: number }>(`/admin/accounts${suffix}`);
  },
  approve: (id: number) => apiRequest<{ account: Account; message: string }>(`/admin/accounts/${id}/approve`, { method: 'POST' }),
  reject: (id: number, reason: string) =>
    apiRequest<{ account: Account; message: string }>(`/admin/accounts/${id}/reject`, { method: 'POST', body: { reason } }),
  disable: (id: number) => apiRequest<{ account: Account; message: string }>(`/admin/accounts/${id}/disable`, { method: 'POST' }),
  enable: (id: number) => apiRequest<{ account: Account; message: string }>(`/admin/accounts/${id}/enable`, { method: 'POST' }),
  resetPassword: (id: number) =>
    apiRequest<{ account_id: number; username: string; temporary_password: string; message: string }>(
      `/admin/accounts/${id}/reset-password`,
      { method: 'POST' },
    ),
  audit: (limit = 50) => apiRequest<{ items: AuditItem[] }>(`/admin/audit?limit=${limit}`),
};

export const medicalApi = {
  home: () => apiRequest<MedicalHomeResponse>('/medical/home'),
  patients: (q = '') => {
    const suffix = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return apiRequest<{ patients: MedicalPatientSummary[]; total: number }>(`/medical/patients${suffix}`);
  },
  patient: (id: number) => apiRequest<PatientDetail>(`/medical/patients/${id}`),
  updatePatientProfile: (id: number, payload: ProfilePayload) =>
    apiRequest<PatientDetail & { message: string; patient: PatientDetail['patient'] }>(`/medical/patients/${id}/profile`, {
      method: 'PUT',
      body: payload,
    }),
  clinical: (id: number) => apiRequest<ClinicalBundle>(`/medical/patients/${id}/clinical`),
  createAssessment: (patientId: number, payload: AssessmentPayload) =>
    apiRequest<{ message: string; assessment: Assessment }>(`/medical/patients/${patientId}/assessments`, {
      method: 'POST',
      body: payload,
    }),
  correctAssessment: (assessmentId: number, payload: AssessmentPayload & { correction_reason: string }) =>
    apiRequest<{ message: string; assessment: Assessment }>(`/medical/assessments/${assessmentId}/correct`, {
      method: 'POST',
      body: payload,
    }),
  createReferencePlan: (patientId: number, payload: ReferencePlanPayload) =>
    apiRequest<{ message: string; reference_plan: ReferencePlan }>(`/medical/patients/${patientId}/reference-plans`, {
      method: 'POST',
      body: payload,
    }),
  correctReferencePlan: (referenceId: number, payload: ReferencePlanPayload & { correction_reason: string }) =>
    apiRequest<{ message: string; reference_plan: ReferencePlan }>(`/medical/reference-plans/${referenceId}/correct`, {
      method: 'POST',
      body: payload,
    }),
  plans: (patientId: number) => apiRequest<PlanListResponse>(`/medical/patients/${patientId}/plans`),
  plan: (planId: number) => apiRequest<{ plan: PlanDetail }>(`/medical/plans/${planId}`),
  createPlan: (patientId: number, payload: PlanContentPayload) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/patients/${patientId}/plans`, {
      method: 'POST',
      body: payload,
    }),
  aiDraft: (patientId: number, dates: { start_date?: string; end_date?: string; review_date?: string } = {}) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/patients/${patientId}/plans/ai-draft`, {
      method: 'POST',
      body: dates,
    }),
  updatePlan: (planId: number, payload: PlanContentPayload) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/plans/${planId}`, {
      method: 'PUT',
      body: payload,
    }),
  submitPlan: (planId: number) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/plans/${planId}/submit`, { method: 'POST' }),
  approvePlan: (planId: number, payload: PlanReviewPayload) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/plans/${planId}/approve`, {
      method: 'POST',
      body: payload,
    }),
  rejectPlan: (planId: number, payload: PlanReviewPayload) =>
    apiRequest<{ message: string; plan: PlanDetail }>(`/medical/plans/${planId}/reject`, {
      method: 'POST',
      body: payload,
    }),
  feedbackHistory: (patientId: number, days = 14) =>
    apiRequest<FeedbackHistoryResponse>(`/medical/patients/${patientId}/feedback-history?days=${days}`),
  followups: (params: { status?: string; priority?: string; patient_id?: number; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.priority) query.set('priority', params.priority);
    if (params.patient_id != null) query.set('patient_id', String(params.patient_id));
    if (params.limit != null) query.set('limit', String(params.limit));
    const qs = query.toString();
    return apiRequest<FollowupListResponse>(`/medical/followups${qs ? `?${qs}` : ''}`);
  },
  backfillFeedback: (instanceId: number, payload: FeedbackBackfillPayload) =>
    apiRequest<FeedbackMutationResponse>(`/medical/task-instances/${instanceId}/feedback`, {
      method: 'POST',
      body: payload,
    }),
  correctFeedbackMedical: (feedbackId: number, payload: FeedbackCorrectPayload) =>
    apiRequest<FeedbackMutationResponse>(`/medical/feedback/${feedbackId}`, {
      method: 'PUT',
      body: payload,
    }),
  followup: (id: number) => apiRequest<{ followup: FollowupDetail }>(`/medical/followups/${id}`),
  startFollowup: (id: number) => apiRequest<{ message: string; followup: FollowupDetail }>(`/medical/followups/${id}/start`, { method: 'POST' }),
  pendingFollowup: (id: number, reason: string) =>
    apiRequest<{ message: string; followup: FollowupDetail }>(`/medical/followups/${id}/pending-confirmation`, {
      method: 'POST',
      body: { reason },
    }),
  resolveFollowup: (id: number, note: string, manualConfirmed: boolean) =>
    apiRequest<{ message: string; followup: FollowupDetail }>(`/medical/followups/${id}/resolve`, {
      method: 'POST',
      body: { note, manual_confirmed: manualConfirmed },
    }),
  cancelFollowup: (id: number, reason: string) =>
    apiRequest<{ message: string; followup: FollowupDetail }>(`/medical/followups/${id}/cancel`, {
      method: 'POST',
      body: { reason },
    }),
  reopenFollowup: (id: number, reason: string) =>
    apiRequest<{ message: string; followup: FollowupDetail }>(`/medical/followups/${id}/reopen`, {
      method: 'POST',
      body: { reason },
    }),
  patrol: () => apiRequest<{ message: string; checked: number; created: number; skipped: number }>('/medical/patrol', { method: 'POST' }),
  messages: () => apiRequest<MessagesResponse>('/medical/messages'),
  readMedicalMessage: (id: number) => apiRequest<{ message: string }>(`/medical/messages/${id}/read`, { method: 'POST' }),
  readAllMedicalMessages: () => apiRequest<{ message: string }>('/medical/messages/read-all', { method: 'POST' }),
  snapshots: (patientId: number) => apiRequest<SnapshotListResponse>(`/medical/patients/${patientId}/snapshots`),
  createSnapshot: (patientId: number, body: { period_start?: string; period_end?: string; refresh?: boolean; correction_reason?: string } = {}) =>
    apiRequest<SnapshotDetail & { idempotent_replay?: boolean; message?: string }>(`/medical/patients/${patientId}/snapshots`, {
      method: 'POST',
      body,
    }),
  snapshot: (snapshotId: number) => apiRequest<{ snapshot: SnapshotDetail }>(`/medical/snapshots/${snapshotId}`),
  analyzeSnapshot: (snapshotId: number) =>
    apiRequest<{ message: string; analysis: import('../types/stage').StageAnalysis }>(`/medical/snapshots/${snapshotId}/analyze`, { method: 'POST' }),
  adjustmentDraft: (analysisId: number) =>
    apiRequest<{ message: string; plan: import('../types/plans').PlanDetail }>(`/medical/analyses/${analysisId}/adjustment-draft`, { method: 'POST' }),
};

export const adminApiExtra = {
  config: () => apiRequest<AdminConfigResponse>('/admin/config'),
  updateConfig: (config: RuleConfig, note: string) =>
    apiRequest<{ message: string } & AdminConfigResponse>('/admin/config', {
      method: 'PUT',
      body: { config, note },
    }),
};

export const healthApi = {
  llm: () => apiRequest<LlmHealth>('/health/llm'),
};
