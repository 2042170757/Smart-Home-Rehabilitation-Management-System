import { create } from 'zustand';
import { authApi } from '../services/authApi';
import type { Account, Patient, SessionPayload } from '../types/auth';

type AuthStatus = 'idle' | 'loading' | 'anonymous' | 'authenticated';

interface AuthState {
  status: AuthStatus;
  account: Account | null;
  patient: Patient | null;
  bootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<SessionPayload>;
  logout: () => Promise<void>;
  applySession: (payload: SessionPayload) => void;
  setPatient: (patient: Patient | null) => void;
  clearSession: () => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'idle',
  account: null,
  patient: null,

  bootstrap: async () => {
    if (get().status === 'loading' || get().status === 'authenticated') return;
    set({ status: 'loading' });
    try {
      const payload = await authApi.me();
      set({ status: 'authenticated', account: payload.account, patient: payload.patient });
    } catch {
      set({ status: 'anonymous', account: null, patient: null });
    }
  },

  applySession: (payload) => {
    set({ status: 'authenticated', account: payload.account, patient: payload.patient });
  },

  setPatient: (patient) => set({ patient }),

  clearSession: () => set({ status: 'anonymous', account: null, patient: null }),

  login: async (username, password) => {
    const payload = await authApi.login(username, password);
    set({ status: 'authenticated', account: payload.account, patient: payload.patient });
    return payload;
  },

  logout: async () => {
    try {
      await authApi.logout();
    } catch {
      // 会话可能已过期；本地仍清理状态
    }
    set({ status: 'anonymous', account: null, patient: null });
  },
}));
