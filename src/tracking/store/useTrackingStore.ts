/**
 * 患者日常追踪状态管理
 *
 * 管理每日/每周追踪数据、趋势分析、预警生成。
 * 患者绑定：登录 / 恢复会话时由 App 与 useChatbotStore 协调调用 setPatient + loadHistory；
 * 服务端历史记录在合并时保留本地新提交（同一天只保留一条，本地优先）。
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { nanoid } from 'nanoid';
// Phase D: 结构化上下文同步
import { useChildContextStore } from '../../context';
import { submit as submitTracking, getHistory } from '../../services/trackingService';
import type { TrackingHistoryRecord } from '../../services/types';
import type {
  DailyTracking,
  WeeklyTracking,
  TrackingAlert,
  TrackingSummary,
} from '../types';

// ── Store 状态 ──

interface TrackingState {
  // 当前患者
  patientId: string | null;
  patientName: string | null;

  // 追踪数据
  dailyRecords: DailyTracking[];
  weeklyRecords: WeeklyTracking[];
  alerts: TrackingAlert[];

  // UI 状态
  isSubmitting: boolean;
  lastSubmitted: string | null; // ISO date
  isLoadingHistory: boolean;
  historyError: string | null;

  // Actions
  setPatient: (id: string, name: string) => void;
  resetPatient: () => void;
  loadHistory: (patientId?: string) => Promise<void>;
  submitDaily: (data: Omit<DailyTracking, 'id' | 'patientId' | 'createdAt'>) => boolean;
  submitWeekly: (data: Omit<WeeklyTracking, 'id' | 'patientId' | 'createdAt'>) => void;
  resolveAlert: (alertId: string) => void;
  getTodayRecord: () => DailyTracking | undefined;
  getThisWeekRecord: () => WeeklyTracking | undefined;
  getSummary: (days?: number) => TrackingSummary;
  getWeekCompletion: () => Array<{ day: string; label: string; completed: boolean; isToday: boolean }>;
  getAlerts: (unresolvedOnly?: boolean) => TrackingAlert[];
  clearData: () => void;
}

// ── 日期辅助（全部按本地时区计算，避免东八区凌晨被算到前一天） ──

export function toLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getToday(): string {
  return toLocalDateString(new Date());
}

function getWeekStart(date: string): string {
  const [year, month, day] = date.split('-').map((part) => Number(part));
  const local = new Date(year || 1970, (month || 1) - 1, day || 1);
  const dayOfWeek = local.getDay();
  const diff = local.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
  local.setDate(diff);
  return toLocalDateString(local);
}

// ── 服务端记录 → 本地 DailyTracking 映射 ──

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTextList(value: unknown): string[] {
  const parsed = parseMaybeJson(value);
  if (Array.isArray(parsed)) {
    return parsed
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0);
  }
  if (typeof parsed === 'string') {
    return parsed
      .split(/[、,，;；/\s]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function normalizeServerDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const isoDate = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoDate) return isoDate[1];
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return toLocalDateString(parsed);
}

function parseTimestamp(...candidates: unknown[]): number {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      // 兼容秒级时间戳
      return candidate < 1e12 ? candidate * 1000 : candidate;
    }
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      const parsed = Date.parse(candidate);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return Date.now();
}

/**
 * 将服务端打卡记录映射为前端 DailyTracking。
 * 服务端字段：tracking_date / exercises_completed / total_duration_min /
 * symptoms.{pain_level,pain_location,abnormal_symptoms,mood,brace_worn,brace_hours,brace_skin_issue,sleep} /
 * notes / submitted_at。旧记录缺少 brace/sleep 字段时使用中性默认值（本地同一天的记录优先保留）。
 */
export function mapServerRecordToDaily(
  record: TrackingHistoryRecord,
  fallbackPatientId: string,
): DailyTracking | null {
  if (!isPlainRecord(record)) return null;
  const date = normalizeServerDate(
    (record as Record<string, unknown>).tracking_date ??
      (record as Record<string, unknown>).submitted_at ??
      (record as Record<string, unknown>).created_at,
  );
  if (!date) return null;

  const rawSymptoms = parseMaybeJson((record as Record<string, unknown>).symptoms);
  const symptoms = isPlainRecord(rawSymptoms) ? rawSymptoms : {};

  const rawExercises = parseMaybeJson((record as Record<string, unknown>).exercises_completed);
  const exerciseEntries = Array.isArray(rawExercises) ? rawExercises : [];
  const exercises = exerciseEntries
    .map((entry) => (isPlainRecord(entry) ? entry : null))
    .filter((entry): entry is Record<string, unknown> => entry !== null);

  const exerciseNames = toTextList(
    exercises.map((entry) => entry.name).filter((name): name is string => typeof name === 'string'),
  );
  const summedDuration = exercises.reduce((sum, entry) => {
    const duration = Number(entry.duration);
    return sum + (Number.isFinite(duration) && duration > 0 ? duration : 0);
  }, 0);
  const duration = clampNumber(
    (record as Record<string, unknown>).total_duration_min,
    0,
    24 * 60,
    summedDuration,
  );

  const hasCompletedEntry = exercises.some((entry) => entry.completed !== false);
  const completed = exerciseNames.length > 0 || hasCompletedEntry || duration > 0;

  const painLevel = clampNumber(symptoms.pain_level, 0, 10, 0);
  // 服务端缺省/未填 mood 会存为 0：视为“未知”回退 3，不误判为情绪低落
  const rawMood = clampNumber(symptoms.mood, 0, 5, 0);
  const mood = rawMood > 0 ? rawMood : 3;
  const abnormalSymptoms = toTextList(symptoms.abnormal_symptoms);

  // 支具与睡眠（后端新增的可选字段；旧数据/缺省保持中性默认值）
  const rawBraceWorn: unknown = parseMaybeJson(symptoms.brace_worn);
  const braceWorn = rawBraceWorn === true || rawBraceWorn === 1 || rawBraceWorn === 'true';
  const braceHours = clampNumber(symptoms.brace_hours, 0, 24, 0);
  const rawBraceSkin = parseMaybeJson(symptoms.brace_skin_issue);
  const braceSkinIssue =
    typeof rawBraceSkin === 'string' && rawBraceSkin.trim().length > 0
      ? rawBraceSkin.trim()
      : '无';
  const rawSleep = clampNumber(symptoms.sleep, 0, 5, 0);
  const sleep = rawSleep > 0 ? rawSleep : 3;

  const rawId = (record as Record<string, unknown>).id;
  const rawPatientId = (record as Record<string, unknown>).patient_id;
  const rawNotes = (record as Record<string, unknown>).notes;

  return {
    id: `server-${rawId != null ? String(rawId) : date}`,
    patientId: typeof rawPatientId === 'string' && rawPatientId ? rawPatientId : fallbackPatientId,
    date,
    pain: {
      id: '',
      date,
      hasPain: painLevel > 0,
      level: painLevel,
      location: toTextList(symptoms.pain_location),
      trigger: '',
      description: '',
    },
    exercise: {
      id: '',
      date,
      completed,
      exercises: exerciseNames,
      duration,
      difficulty: 3,
      notes: '',
    },
    brace: {
      id: '',
      date,
      worn: braceWorn,
      hours: braceHours,
      comfort: 3,
      skinIssue: braceSkinIssue,
      adjustment: '',
    },
    abnormalSymptoms,
    abnormalNotes: '',
    mood,
    sleep,
    notes: typeof rawNotes === 'string' ? rawNotes : '',
    createdAt: parseTimestamp(
      (record as Record<string, unknown>).submitted_at,
      (record as Record<string, unknown>).created_at,
      `${date}T00:00:00`,
    ),
  };
}

// ── 辅助函数 ──

function generateAlerts(record: DailyTracking): TrackingAlert[] {
  const alerts: TrackingAlert[] = [];

  // 疼痛预警
  if (record.pain.hasPain && record.pain.level >= 7) {
    alerts.push({
      id: nanoid(8),
      type: 'pain_increase',
      severity: 'high',
      message: `今日疼痛程度较高（${record.pain.level}/10），建议联系康复师`,
      date: record.date,
      resolved: false,
    });
  }

  // 训练缺失预警
  if (!record.exercise.completed) {
    alerts.push({
      id: nanoid(8),
      type: 'exercise_missed',
      severity: 'medium',
      message: '今日未完成康复训练',
      date: record.date,
      resolved: false,
    });
  }

  // 支具佩戴预警
  if (record.brace.worn && record.brace.hours < 12) {
    alerts.push({
      id: nanoid(8),
      type: 'brace_missed',
      severity: 'medium',
      message: `今日支具佩戴时间不足（${record.brace.hours}小时，建议16小时）`,
      date: record.date,
      resolved: false,
    });
  }

  // 皮肤问题预警
  if (record.brace.skinIssue && record.brace.skinIssue !== '无') {
    alerts.push({
      id: nanoid(8),
      type: 'skin_issue',
      severity: record.brace.skinIssue === '破皮' ? 'high' : 'medium',
      message: `支具相关皮肤问题：${record.brace.skinIssue}`,
      date: record.date,
      resolved: false,
    });
  }

  // 异常症状预警
  if (record.abnormalSymptoms.length > 0) {
    alerts.push({
      id: nanoid(8),
      type: 'abnormal_symptom',
      severity: 'high',
      message: `出现异常症状：${record.abnormalSymptoms.join('、')}`,
      date: record.date,
      resolved: false,
    });
  }

  // 情绪预警
  if (record.mood <= 2) {
    alerts.push({
      id: nanoid(8),
      type: 'mood_low',
      severity: 'low',
      message: '今日情绪状态较低，建议关注心理状态',
      date: record.date,
      resolved: false,
    });
  }

  return alerts;
}

function alertKey(alert: TrackingAlert): string {
  return `${alert.type}|${alert.date}|${alert.message}`;
}

// ── 纯派生计算：供组件在 useMemo 中调用 ──
// ⚠️ 不要把这些函数直接放进 zustand selector（如 useTrackingStore((s) => s.getSummary(7))）：
// 它们每次都会返回新对象/新数组，Zustand v5 的 useSyncExternalStore 要求快照引用稳定，
// 否则会触发 "The result of getSnapshot should be cached" / "Maximum update depth exceeded"。

export interface TrackingSummarySource {
  patientId: string | null;
  patientName: string | null;
  dailyRecords: DailyTracking[];
  alerts: TrackingAlert[];
}

/** 找到今天的打卡记录（返回 state.dailyRecords 中的原始对象引用，不会新建对象） */
export function findTodayRecord(
  dailyRecords: DailyTracking[] | undefined | null,
): DailyTracking | undefined {
  const today = getToday();
  return (dailyRecords || []).find((record) => record && record.date === today);
}

/** 过滤预警：unresolvedOnly=true 时只返回未解决项 */
export function selectAlerts(
  alerts: TrackingAlert[] | undefined | null,
  unresolvedOnly = true,
): TrackingAlert[] {
  const safeAlerts = alerts || [];
  return unresolvedOnly ? safeAlerts.filter((alert) => alert && !alert.resolved) : safeAlerts;
}

/** 近 N 天汇总（纯函数，基于传入的原始 state 计算，仅在 useMemo 中调用） */
export function computeTrackingSummary(source: TrackingSummarySource, days = 7): TrackingSummary {
  const state = source;
  const endDate = new Date();
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  startDate.setDate(startDate.getDate() - days);
  const startStr = toLocalDateString(startDate);
  const endStr = toLocalDateString(endDate);

  const safeDays = Math.max(days, 1);
  const records = (state.dailyRecords || [])
    .filter((r) => r && r.date && r.date >= startStr && r.date <= endStr)
    .sort((a, b) => a.date.localeCompare(b.date));

  const dates = records.map((r) => r.date);
  const painLevels = records.map((r) => {
    if (!r || !r.pain) return 0;
    return r.pain.hasPain ? r.pain.level || 0 : 0;
  });
  const exerciseCompleted = records.map((r) => {
    if (!r || !r.exercise) return false;
    return !!r.exercise.completed;
  });
  const exerciseDurations = records.map((r) => {
    if (!r || !r.exercise) return 0;
    return r.exercise.duration || 0;
  });
  const braceHours = records.map((r) => {
    if (!r || !r.brace) return 0;
    return r.brace.worn ? r.brace.hours || 0 : 0;
  });

  const exerciseDays = exerciseCompleted.filter(Boolean).length;
  const braceDays = braceHours.filter((h) => h > 0).length;

  return {
    patientId: state.patientId || '',
    patientName: state.patientName || '',
    period: {
      start: startStr,
      end: endStr,
    },
    painTrend: { dates, levels: painLevels },
    exerciseTrend: {
      dates,
      completed: exerciseCompleted,
      durations: exerciseDurations,
    },
    braceTrend: { dates, hours: braceHours },
    adherence: {
      exercise: Math.round((exerciseDays / safeDays) * 100),
      brace: Math.round((braceDays / safeDays) * 100),
    },
    abnormalCount: records.filter((r) => {
      if (!r || !r.abnormalSymptoms) return false;
      return r.abnormalSymptoms.length > 0;
    }).length,
    alerts: (state.alerts || []).filter((a) => a && !a.resolved),
  };
}

/** 本周 7 天完成状态（按本地日期计算，避免 UTC 偏移导致周一对不上） */
export function computeWeekCompletion(
  dailyRecords: DailyTracking[] | undefined | null,
  patientId: string | null | undefined,
): Array<{ day: string; label: string; completed: boolean; isToday: boolean }> {
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dayOfWeek = startOfToday.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(startOfToday);
  monday.setDate(startOfToday.getDate() + mondayOffset);

  const dayLabels = ['一', '二', '三', '四', '五', '六', '日'];
  const todayStr = toLocalDateString(today);
  const safeRecords = (dailyRecords || []).filter(
    (record) => record && (!patientId || record.patientId === patientId),
  );

  return dayLabels.map((label, i) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const dateStr = toLocalDateString(date);
    const hasRecord = safeRecords.some((r) => r.date === dateStr);

    return {
      day: label,
      label,
      completed: hasRecord,
      isToday: dateStr === todayStr,
    };
  });
}

// ── 历史加载去重（同一患者并发调用共享同一个请求） ──

// 值为请求令牌对象（仅用于判断 in-flight 归属，避免把 Promise 自身写进闭包）
const inFlightHistory = new Map<string, object>();
let historyRequestSeq = 0;

// ── Store 实现 ──

export const useTrackingStore = create<TrackingState>()(
  persist(
    (set, get) => ({
      // 初始状态
      patientId: null,
      patientName: null,
      dailyRecords: [],
      weeklyRecords: [],
      alerts: [],
      isSubmitting: false,
      lastSubmitted: null,
      isLoadingHistory: false,
      historyError: null,

      // 设置患者：切换患者时立刻清空旧患者数据，避免串号
      setPatient: (id, name) => {
        const state = get();
        if (state.patientId === id) {
          if (state.patientName !== name) set({ patientName: name });
          return;
        }
        historyRequestSeq += 1;
        inFlightHistory.clear();
        set({
          patientId: id,
          patientName: name,
          dailyRecords: [],
          weeklyRecords: [],
          alerts: [],
          lastSubmitted: null,
          isSubmitting: false,
          isLoadingHistory: false,
          historyError: null,
        });
      },

      // 退出登录 / 回到登录页：清空身份与数据
      resetPatient: () => {
        historyRequestSeq += 1;
        inFlightHistory.clear();
        set({
          patientId: null,
          patientName: null,
          dailyRecords: [],
          weeklyRecords: [],
          alerts: [],
          lastSubmitted: null,
          isSubmitting: false,
          isLoadingHistory: false,
          historyError: null,
        });
      },

      // 从服务端拉取打卡历史，并与本地记录合并（同一天去重，本地新提交优先）
      loadHistory: async (patientId) => {
        const targetId = patientId ?? get().patientId;
        if (!targetId || get().patientId !== targetId) return;

        if (inFlightHistory.has(targetId)) return;

        const seq = ++historyRequestSeq;
        set({ isLoadingHistory: true, historyError: null });

        const token = {};
        inFlightHistory.set(targetId, token);
        try {
          const records = await getHistory(targetId);
          const state = get();
          // 请求返回时患者已切换 / 已被重置 / 已有更新的请求 → 丢弃结果
          if (state.patientId !== targetId || seq !== historyRequestSeq) return;

          const localRecords = (state.dailyRecords || []).filter(
            (record) => record && record.patientId === targetId && record.date,
          );
          const localByDate = new Map(localRecords.map((record) => [record.date, record]));

          // 1) 服务端记录按日期去重；本地同一天已有记录时保留本地（本地新提交优先）
          const merged = new Map<string, DailyTracking>();
          for (const rawRecord of records) {
            const mapped = mapServerRecordToDaily(rawRecord, targetId);
            if (!mapped) continue;
            if (localByDate.has(mapped.date)) continue;
            const previous = merged.get(mapped.date);
            if (!previous || mapped.createdAt >= previous.createdAt) {
              merged.set(mapped.date, mapped);
            }
          }
          // 2) 本地有、服务端暂时没有的日期（离线提交 / 同步尚未落库）保留
          for (const [date, record] of localByDate) {
            if (!merged.has(date)) merged.set(date, record);
          }

          const dailyRecords = Array.from(merged.values()).sort((a, b) =>
            a.date.localeCompare(b.date),
          );

          // 3) 为仅来自服务端的历史记录补齐预警，并避免重复
          const existingAlertKeys = new Set((state.alerts || []).map(alertKey));
          const serverAlerts = dailyRecords
            .filter((record) => !localByDate.has(record.date))
            .flatMap(generateAlerts)
            .filter((alert) => !existingAlertKeys.has(alertKey(alert)));

          const lastSubmitted =
            dailyRecords.length > 0
              ? dailyRecords[dailyRecords.length - 1].date
              : state.lastSubmitted;

          set({
            dailyRecords,
            alerts: [...(state.alerts || []), ...serverAlerts],
            lastSubmitted,
            isLoadingHistory: false,
            historyError: null,
          });
        } catch (err) {
          if (get().patientId !== targetId || seq !== historyRequestSeq) return;
          console.warn('[TrackingStore] loadHistory failed (non-blocking):', err);
          set({
            isLoadingHistory: false,
            historyError: err instanceof Error ? err.message : '加载打卡记录失败',
          });
        } finally {
          if (inFlightHistory.get(targetId) === token) {
            inFlightHistory.delete(targetId);
          }
        }
      },

      // 提交每日追踪
      submitDaily: (data) => {
        const state = get();
        if (!state.patientId) return false;

        const record: DailyTracking = {
          ...data,
          id: nanoid(8),
          patientId: state.patientId,
          createdAt: Date.now(),
        };

        // 生成预警
        const newAlerts = generateAlerts(record);

        // 同一天只保留一条记录：重复提交（双击/改填）覆盖当天旧记录与旧预警，避免重复与串号
        set((s) => ({
          dailyRecords: [
            ...(s.dailyRecords || []).filter(
              (item) => item.date !== record.date && item.patientId === record.patientId,
            ),
            record,
          ].sort((a, b) => a.date.localeCompare(b.date)),
          alerts: [
            ...(s.alerts || []).filter((alert) => alert.date !== record.date),
            ...newAlerts,
          ],
          lastSubmitted: data.date,
          isSubmitting: false,
        }));

        // Phase D: 更新 ChildContext 进度
        try {
          const childCtxStore = useChildContextStore.getState();
          const ctx = childCtxStore.context;
          const now = getToday();

          // 计算连续打卡天数
          const lastDate = ctx.progress.lastCheckinDate;
          const yesterday = new Date();
          yesterday.setDate(yesterday.getDate() - 1);
          const yesterdayStr = toLocalDateString(yesterday);
          const isSameDay = lastDate === now;
          const isConsecutive = lastDate === yesterdayStr;
          const streakDays = isSameDay
            ? ctx.progress.streakDays
            : isConsecutive
              ? ctx.progress.streakDays + 1
              : 1;

          // 计算完成率（同一天重复提交不重复计数）
          const completedDays = isSameDay
            ? ctx.progress.completedDays
            : ctx.progress.completedDays + 1;
          const totalDays = Math.max(ctx.progress.totalPlanDays, completedDays);
          const complianceRate = totalDays > 0 ? Math.round((completedDays / totalDays) * 100) : 0;

          // 计算疼痛趋势（近7天）
          const painLevel = data.pain?.hasPain ? data.pain.level || 0 : 0;
          childCtxStore.updateProgress({
            completedDays,
            streakDays,
            lastCheckinDate: now,
            avgPainLevel: painLevel,
            painTrend:
              painLevel > ctx.progress.avgPainLevel
                ? 'worsening'
                : painLevel < ctx.progress.avgPainLevel
                  ? 'improving'
                  : 'stable',
            recentMood: data.mood != null ? [String(data.mood)] : [],
            complianceRate,
          });
        } catch (err) {
          console.warn('[TrackingStore] ChildContext update failed:', err);
        }

        // Phase 3: 静默同步到后端（失败不影响本地保存）
        void submitTracking({
          patient_id: state.patientId,
          patient_name: state.patientName,
          tracking_date: data.date,
          exercises_completed: data.exercise.completed
            ? [{ name: '康复训练', duration: data.exercise.duration, completed: true }]
            : [],
          total_duration_min: data.exercise.completed ? data.exercise.duration : 0,
          symptoms: {
            pain_level: data.pain.hasPain ? data.pain.level : 0,
            pain_location: data.pain.hasPain ? data.pain.location.join('、') : '',
            abnormal_symptoms: data.abnormalSymptoms,
            mood: data.mood,
            // 支具与睡眠随打卡一起落库（后端可选字段），刷新/换设备后不再永远“未佩戴 / 睡眠 3”
            brace_worn: data.brace.worn,
            brace_hours: data.brace.worn ? data.brace.hours || 0 : 0,
            brace_skin_issue: data.brace.skinIssue || '无',
            sleep: data.sleep,
          },
          notes: data.notes || '',
        });

        return true;
      },

      // 提交每周追踪
      submitWeekly: (data) => {
        const state = get();
        if (!state.patientId) return;

        const record: WeeklyTracking = {
          ...data,
          id: nanoid(8),
          patientId: state.patientId,
          createdAt: Date.now(),
        };

        set((s) => ({
          weeklyRecords: [...s.weeklyRecords, record],
          lastSubmitted: data.weekStart,
          isSubmitting: false,
        }));
      },

      // 解决预警
      resolveAlert: (alertId) => {
        set((s) => ({
          alerts: (s.alerts || []).map((a) =>
            a.id === alertId ? { ...a, resolved: true } : a,
          ),
        }));
      },

      // 获取今日记录
      getTodayRecord: () => findTodayRecord(get().dailyRecords),

      // 获取本周记录
      getThisWeekRecord: () => {
        const weekStart = getWeekStart(getToday());
        return (get().weeklyRecords || []).find((r) => r.weekStart === weekStart);
      },

      // 获取汇总数据
      getSummary: (days = 7) => computeTrackingSummary(get(), days),

      // 获取本周 7 天完成状态（按本地日期计算，避免 UTC 偏移导致周一对不上）
      getWeekCompletion: () => computeWeekCompletion(get().dailyRecords, get().patientId),

      // 获取预警
      getAlerts: (unresolvedOnly = true) => selectAlerts(get().alerts, unresolvedOnly),

      // 清除数据
      clearData: () => {
        set({
          dailyRecords: [],
          weeklyRecords: [],
          alerts: [],
          lastSubmitted: null,
          historyError: null,
        });
      },
    }),
    {
      name: 'tracking-storage',
      partialize: (state) => ({
        patientId: state.patientId,
        patientName: state.patientName,
        dailyRecords: state.dailyRecords,
        weeklyRecords: state.weeklyRecords,
        alerts: state.alerts,
        lastSubmitted: state.lastSubmitted,
      }),
    }
  )
);
