/**
 * 量表系统状态管理
 *
 * 管理：待填量表列表、已完成量表列表、提交状态。
 *
 * 数据策略：
 * - 服务端是唯一数据源：待填 = GET /api/integration/scale/pending/{patientId}；
 *   已完成 = GET /api/integration/scale/results/by-patient/{patientId}。
 * - 不做 localStorage 持久化，避免退出/切换患者后把上一个孩子的量表数据带出来。
 * - 提交成功后先本地乐观更新（从待填移除、加入已完成），再以服务端列表合并校准；
 *   合并时保留尚未出现在服务端响应中的本地新提交。
 */

import { create } from 'zustand';
import {
  getPending,
  getResultsByPatient,
  submitScale,
} from '../../services/scaleService';
import type { ScaleResultRecord } from '../../services/scaleService';
import type {
  PendingScale,
  ScaleData,
  ScaleSubmitPayload,
} from '../../api/scaleApi';

// ── 请求去重（同一患者并发拉取共享同一个 Promise；不依赖 persist） ──

// 值为请求令牌对象（仅用于判断 in-flight 归属，避免把 Promise 自身写进闭包）
const pendingInFlight = new Map<string, object>();
const completedInFlight = new Map<string, object>();

// ── Store 状态 ──

interface ScaleState {
  // 当前数据所属患者
  patientId: string | null;

  // 数据
  pendingScales: PendingScale[];
  completedScales: ScaleResultRecord[];

  // UI 状态
  isLoading: boolean;
  isLoadingCompleted: boolean;
  isSubmitting: boolean;
  error: string | null;
  completedError: string | null;
  lastFetched: number | null;

  // Actions
  setPatient: (patientId: string | null) => void;
  fetchPendingScales: (patientId: string) => Promise<void>;
  fetchCompletedScales: (patientId: string) => Promise<void>;
  submitScaleTask: (payload: ScaleSubmitPayload, scaleData: ScaleData) => Promise<void>;
  clearError: () => void;
  clearAll: () => void;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

// ── Store 实现 ──

export const useScaleStore = create<ScaleState>()((set, get) => ({
  // 初始状态
  patientId: null,
  pendingScales: [],
  completedScales: [],
  isLoading: false,
  isLoadingCompleted: false,
  isSubmitting: false,
  error: null,
  completedError: null,
  lastFetched: null,

  // 切换/绑定患者：仅在患者变化时清空旧数据，避免串号
  setPatient: (patientId) => {
    const state = get();
    if (state.patientId === patientId) return;
    pendingInFlight.clear();
    completedInFlight.clear();
    set({
      patientId,
      pendingScales: [],
      completedScales: [],
      isLoading: false,
      isLoadingCompleted: false,
      error: null,
      completedError: null,
      lastFetched: null,
    });
  },

  // 获取待填量表
  fetchPendingScales: async (patientId: string) => {
    if (!patientId) return;

    if (pendingInFlight.has(patientId)) return;

    // 首次为另一位患者拉取时，先清空旧患者数据
    if (get().patientId !== patientId) {
      get().setPatient(patientId);
    }

    set({ isLoading: true, error: null });

    const token = {};
    pendingInFlight.set(patientId, token);
    try {
      const scales = await getPending(patientId);
      // 请求返回时患者已切换 → 丢弃，避免旧患者数据串号
      if (get().patientId !== patientId) return;
      set({
        pendingScales: Array.isArray(scales) ? scales : [],
        isLoading: false,
        error: null,
        lastFetched: Date.now(),
      });
    } catch (err) {
      if (get().patientId !== patientId) return;
      const message = errorMessage(err, '获取量表失败');
      set({ error: message, isLoading: false });
      console.error('[ScaleStore] fetchPendingScales error:', err);
    } finally {
      if (pendingInFlight.get(patientId) === token) {
        pendingInFlight.delete(patientId);
      }
    }
  },

  // 获取已完成量表（服务端结果）
  fetchCompletedScales: async (patientId: string) => {
    if (!patientId) return;

    if (completedInFlight.has(patientId)) return;

    if (get().patientId !== patientId) {
      get().setPatient(patientId);
    }

    set({ isLoadingCompleted: true, completedError: null });

    const token = {};
    completedInFlight.set(patientId, token);
    try {
      const results = await getResultsByPatient(patientId);
      if (get().patientId !== patientId) return;
      const serverResults = Array.isArray(results) ? results : [];
      set((state) => {
        if (state.patientId !== patientId) return state;
        // 服务端结果为准；保留尚未出现在服务端响应里的本机刚提交记录（同 task_id 不重复）
        const serverTaskIds = new Set(serverResults.map((item) => item.task_id));
        const localOnly = state.completedScales.filter(
          (item) => item.patient_id === patientId && !serverTaskIds.has(item.task_id),
        );
        const merged = [...localOnly, ...serverResults].sort((a, b) => {
          const aTime = a.submitted_at || a.created_at || '';
          const bTime = b.submitted_at || b.created_at || '';
          return bTime.localeCompare(aTime);
        });
        return {
          completedScales: merged,
          isLoadingCompleted: false,
          completedError: null,
        };
      });
    } catch (err) {
      if (get().patientId !== patientId) {
        return;
      }
      const message = errorMessage(err, '获取已完成量表失败');
      set({ completedError: message, isLoadingCompleted: false });
      console.error('[ScaleStore] fetchCompletedScales error:', err);
    } finally {
      if (completedInFlight.get(patientId) === token) {
        completedInFlight.delete(patientId);
      }
    }
  },

  // 提交量表
  submitScaleTask: async (payload: ScaleSubmitPayload, scaleData: ScaleData) => {
    const activePatientId = get().patientId || payload.patient_id || null;
    set({ isSubmitting: true, error: null });
    try {
      const response = await submitScale(payload);
      const now = new Date().toISOString();

      // 本地乐观更新：从待填列表移除 + 加入已完成列表（task_id 去重）
      const completed: ScaleResultRecord = {
        task_id: response?.task_id || payload.task_id,
        patient_id: payload.patient_id || activePatientId || '',
        session_id: payload.session_id,
        scale_id: scaleData.scaleId,
        status: 'completed',
        scale_data: scaleData,
        created_at: now,
        submitted_at: now,
      };

      set((state) => {
        // 提交期间患者已切换：不把旧患者的量表写进新患者列表
        if (activePatientId && state.patientId && state.patientId !== activePatientId) {
          return { isSubmitting: false };
        }
        return {
          pendingScales: state.pendingScales.filter((item) => item.task_id !== payload.task_id),
          completedScales: [
            completed,
            ...state.completedScales.filter((item) => item.task_id !== payload.task_id),
          ],
          isSubmitting: false,
          error: null,
        };
      });
    } catch (err) {
      const message = errorMessage(err, '提交量表失败');
      set({ error: message, isSubmitting: false });
      console.error('[ScaleStore] submitScaleTask error:', err);
      throw err;
    }
  },

  // 清除错误
  clearError: () => set({ error: null, completedError: null }),

  // 清除所有数据（退出登录 / 回到登录页）
  clearAll: () => {
    pendingInFlight.clear();
    completedInFlight.clear();
    set({
      patientId: null,
      pendingScales: [],
      completedScales: [],
      isLoading: false,
      isLoadingCompleted: false,
      isSubmitting: false,
      error: null,
      completedError: null,
      lastFetched: null,
    });
  },
}));
