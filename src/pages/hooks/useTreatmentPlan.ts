/**
 * useTreatmentPlan — 拉取康复师推送的训练处方
 *
 * GET /api/integration/plan/pending/{patientId}
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { getPending } from '../../services/planService';
import { isAbortError } from '../../services/apiClient';
import type { TreatmentPlan, TranslatedPlan, TranslatedExercise } from '../../services/types';

export type { TreatmentPlan, TranslatedPlan, TranslatedExercise };

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function normalizeExercise(raw: unknown): TranslatedExercise | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const exercise = raw as Record<string, unknown>;
  const dosageRaw =
    exercise.dosage && typeof exercise.dosage === 'object' && !Array.isArray(exercise.dosage)
      ? (exercise.dosage as Record<string, unknown>)
      : {};
  return {
    name: typeof exercise.name === 'string' && exercise.name ? exercise.name : '训练动作',
    purpose: typeof exercise.purpose === 'string' ? exercise.purpose : '',
    how_to_do: toStringArray(exercise.how_to_do),
    dosage: {
      ...(typeof dosageRaw.sets === 'string' ? { sets: dosageRaw.sets } : {}),
      ...(typeof dosageRaw.reps === 'string' ? { reps: dosageRaw.reps } : {}),
      ...(typeof dosageRaw.frequency === 'string' ? { frequency: dosageRaw.frequency } : {}),
    },
    cautions: toStringArray(exercise.cautions),
    child_tips: toStringArray(exercise.child_tips),
  };
}

/**
 * 安全解析 translated_plan_content JSON，并对字段做归一化：
 * 后端翻译结果若缺少数组字段（exercises/stop_conditions/...）也不会让报告页/处方页渲染崩溃。
 */
export function parseTranslatedPlan(plan: TreatmentPlan): TranslatedPlan | null {
  if (!plan.translated_plan_content) return null;
  try {
    const parsed: unknown = JSON.parse(plan.translated_plan_content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = parsed as Record<string, unknown>;
    return {
      parent_title:
        typeof raw.parent_title === 'string' && raw.parent_title ? raw.parent_title : '今日训练计划',
      today_focus: typeof raw.today_focus === 'string' ? raw.today_focus : '',
      estimated_minutes:
        typeof raw.estimated_minutes === 'number' && Number.isFinite(raw.estimated_minutes)
          ? raw.estimated_minutes
          : 0,
      exercises: Array.isArray(raw.exercises)
        ? raw.exercises
            .map(normalizeExercise)
            .filter((exercise): exercise is TranslatedExercise => exercise !== null)
        : [],
      stop_conditions: toStringArray(raw.stop_conditions),
      contact_therapist_when: toStringArray(raw.contact_therapist_when),
    };
  } catch {
    return null;
  }
}

interface UseTreatmentPlanResult {
  plans: TreatmentPlan[];
  latestPlan: TreatmentPlan | null;
  /** Phase 6: 翻译后的家长友好版处方（parsed JSON） */
  translatedPlan: TranslatedPlan | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

interface PlanState {
  patientId: string | null;
  plans: TreatmentPlan[];
  loading: boolean;
  error: string | null;
}

const EMPTY_PLANS: TreatmentPlan[] = [];

export function useTreatmentPlan(patientId: string | null): UseTreatmentPlanResult {
  const [state, setState] = useState<PlanState>({
    patientId: null,
    plans: EMPTY_PLANS,
    loading: false,
    error: null,
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const run = async () => {
      if (!patientId) {
        setState({ patientId: null, plans: EMPTY_PLANS, loading: false, error: null });
        return;
      }

      // 切换患者时先丢弃旧患者处方，避免短暂串号
      setState((prev) => ({
        patientId,
        plans: prev.patientId === patientId ? prev.plans : EMPTY_PLANS,
        loading: true,
        error: null,
      }));

      try {
        const data = await getPending(patientId, controller.signal);
        if (cancelled) return;
        setState({
          patientId,
          plans: Array.isArray(data) ? data : EMPTY_PLANS,
          loading: false,
          error: null,
        });
      } catch (err: unknown) {
        if (cancelled || isAbortError(err)) return;
        console.warn('[useTreatmentPlan] Fetch failed:', err);
        setState((prev) => ({
          patientId,
          plans: prev.patientId === patientId ? prev.plans : EMPTY_PLANS,
          loading: false,
          error: err instanceof Error ? err.message : '加载失败',
        }));
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [patientId, reloadToken]);

  const refetch = useCallback(() => setReloadToken((token) => token + 1), []);

  const isCurrent = state.patientId === patientId;
  const plans = isCurrent ? state.plans : EMPTY_PLANS;
  const loading = isCurrent ? state.loading : !!patientId;
  const error = isCurrent ? state.error : null;

  const latestPlan = plans.length > 0 ? plans[0] : null;
  const translatedPlan = useMemo(
    () => (latestPlan ? parseTranslatedPlan(latestPlan) : null),
    [latestPlan],
  );

  return {
    plans,
    latestPlan,
    translatedPlan,
    loading,
    error,
    refetch,
  };
}
