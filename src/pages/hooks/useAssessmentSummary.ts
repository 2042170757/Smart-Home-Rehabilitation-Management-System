/**
 * useAssessmentSummary — 拉取康复师推送的评估摘要
 *
 * GET /api/integration/assessment/summary/{patientId}
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { getLatest } from '../../services/assessmentService';
import { isAbortError } from '../../services/apiClient';
import type { AssessmentSummary, TranslatedAssessment } from '../../services/types';

export type { AssessmentSummary, TranslatedAssessment };

/** 安全解析 translated_summary_text JSON */
function parseTranslatedAssessment(summary: AssessmentSummary): TranslatedAssessment | null {
  if (!summary.translated_summary_text) return null;
  try {
    return JSON.parse(summary.translated_summary_text) as TranslatedAssessment;
  } catch {
    return null;
  }
}

interface UseAssessmentSummaryResult {
  assessment: AssessmentSummary | null;
  /** Phase 6: 翻译后的家长友好版评估摘要（parsed JSON） */
  translatedAssessment: TranslatedAssessment | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

interface AssessmentState {
  patientId: string | null;
  assessment: AssessmentSummary | null;
  loading: boolean;
  error: string | null;
}

export function useAssessmentSummary(patientId: string | null): UseAssessmentSummaryResult {
  const [state, setState] = useState<AssessmentState>({
    patientId: null,
    assessment: null,
    loading: false,
    error: null,
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const run = async () => {
      if (!patientId) {
        setState({ patientId: null, assessment: null, loading: false, error: null });
        return;
      }

      // 切换患者时先丢弃旧患者摘要，避免短暂显示上一个孩子的数据
      setState((prev) => ({
        patientId,
        assessment: prev.patientId === patientId ? prev.assessment : null,
        loading: true,
        error: null,
      }));

      try {
        const data = await getLatest(patientId, controller.signal);
        if (cancelled) return;
        setState({ patientId, assessment: data, loading: false, error: null });
      } catch (err: unknown) {
        if (cancelled || isAbortError(err)) return;
        console.warn('[useAssessmentSummary] Fetch failed:', err);
        setState((prev) => ({
          patientId,
          assessment: prev.patientId === patientId ? prev.assessment : null,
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

  // 仅暴露属于当前患者的结果；患者刚切换、请求尚未返回时视为 loading
  const isCurrent = state.patientId === patientId;
  const assessment = isCurrent ? state.assessment : null;
  const loading = isCurrent ? state.loading : !!patientId;
  const error = isCurrent ? state.error : null;

  const translatedAssessment = useMemo(
    () => (assessment ? parseTranslatedAssessment(assessment) : null),
    [assessment],
  );

  return {
    assessment,
    translatedAssessment,
    loading,
    error,
    refetch,
  };
}
