import { apiRequest } from './http';
import type {
  Account,
  AdminAccount,
  AdminOverview,
  AuditItem,
  MedicalHomeResponse,
  MedicalPatientSummary,
  PatientDetail,
  PatientHomeResponse,
  PatientProfileResponse,
  Preference,
  PreferencesPayload,
  ProfilePayload,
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
};
