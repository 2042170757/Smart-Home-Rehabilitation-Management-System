/**
 * useScaleResultsByPatient — 拉取患者已完成的所有量表结果
 *
 * GET /api/integration/scale/results/by-patient/{patientId}
 */

import { useState, useEffect, useCallback } from 'react';
import { getResultsByPatient } from '../../services/scaleService';
import { isAbortError } from '../../services/apiClient';
import type { ScaleResultRecord } from '../../services/scaleService';

interface UseScaleResultsByPatientResult {
  results: ScaleResultRecord[];
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

interface ScaleResultsState {
  patientId: string | null;
  results: ScaleResultRecord[];
  loading: boolean;
  error: string | null;
}

const EMPTY_RESULTS: ScaleResultRecord[] = [];

export function useScaleResultsByPatient(
  patientId: string | null,
): UseScaleResultsByPatientResult {
  const [state, setState] = useState<ScaleResultsState>({
    patientId: null,
    results: EMPTY_RESULTS,
    loading: false,
    error: null,
  });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const run = async () => {
      if (!patientId) {
        setState({ patientId: null, results: EMPTY_RESULTS, loading: false, error: null });
        return;
      }

      // 切换患者时先丢弃旧患者结果，避免短暂串号
      setState((prev) => ({
        patientId,
        results: prev.patientId === patientId ? prev.results : EMPTY_RESULTS,
        loading: true,
        error: null,
      }));

      try {
        const data = await getResultsByPatient(patientId, controller.signal);
        if (cancelled) return;
        setState({
          patientId,
          results: Array.isArray(data) ? data : EMPTY_RESULTS,
          loading: false,
          error: null,
        });
      } catch (err: unknown) {
        if (cancelled || isAbortError(err)) return;
        console.warn('[useScaleResultsByPatient] Fetch failed:', err);
        setState((prev) => ({
          patientId,
          results: prev.patientId === patientId ? prev.results : EMPTY_RESULTS,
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
  return {
    results: isCurrent ? state.results : EMPTY_RESULTS,
    loading: isCurrent ? state.loading : !!patientId,
    error: isCurrent ? state.error : null,
    refetch,
  };
}
