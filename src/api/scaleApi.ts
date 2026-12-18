/**
 * scaleApi — Unified entry point for scale API.
 *
 * Re-exports types, definitions, and calculations from sub-modules.
 * API functions (getPendingScales, submitScale, getScaleResults) live here.
 */

// ── API functions ──

const API_BASE = '/api/integration';

import type { PendingScale, ScaleSubmitPayload, ScaleResult } from './scaleApiTypes';

export async function getPendingScales(patientId: string): Promise<PendingScale[]> {
  const res = await fetch(`${API_BASE}/scale/pending/${encodeURIComponent(patientId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function submitScale(payload: ScaleSubmitPayload): Promise<{ status: string; task_id: string }> {
  const res = await fetch(`${API_BASE}/scale/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function getScaleResults(sessionId: string): Promise<ScaleResult[]> {
  const res = await fetch(`${API_BASE}/scale/results/${encodeURIComponent(sessionId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

// ── Re-exports (backward-compatible with existing consumers) ──

export type {
  PendingScale,
  ScaleAnswer,
  StandardScaleData,
  CustomScaleData,
  ScaleData,
  ScaleSubmitPayload,
  ScaleResult,
} from './scaleApiTypes';

export {
  SRS22_SCALE,
  HOME_WEEKLY_FEEDBACK_SCALE,
  MBI_SCALE,
  BERG_SCALE,
  MMT_SCALE,
  MAS_SCALE,
  SCALE_DEFINITIONS,
  getScaleDefinition,
} from './scaleDefinitions';

export type { ScaleDefinition, ScaleQuestion } from './scaleDefinitions';

export { calculateSRS22Score, calculateDefinitionScore, formatScaleScore } from './scaleCalculations';
export type {
  ScaleDimensions,
  ScaleScoreResult,
  GenericScaleScoreResult,
  ScaleScoreLike,
  ScaleScoreDisplay,
} from './scaleCalculations';
