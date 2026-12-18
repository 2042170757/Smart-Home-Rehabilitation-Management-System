/**
 * scaleService — 量表任务
 *
 * GET  /api/integration/scale/pending/{patientId}
 * GET  /api/integration/scale/results/by-patient/{patientId}
 * POST /api/integration/scale/submit
 *
 * 服务端返回会做归一化：兼容直接数组 / { results: [...] } 包装、
 * scale_data 为 JSON 字符串、字段缺失等情况，避免已完成列表或报告页渲染崩溃。
 */

import { apiGet, apiPost, ApiError } from './apiClient';
import type { PendingScale, ScaleSubmitPayload, ScaleSubmitResponse } from './types';

/**
 * 量表结果（来自服务端返回的已完成量表记录）
 */
export interface ScaleResultRecord {
  task_id: string;
  patient_id: string;
  session_id: string;
  scale_id: string;
  status: string;
  scale_data: {
    scaleId: string;
    scaleName: string;
    filledBy: string;
    totalScore?: number;
    maxScore?: number;
    percentageScore?: number;
    dimensions?: Record<string, number>;
    answers?: Array<{
      questionId: string | number;
      questionText: string;
      category?: string;
      score?: number;
      answerText: string;
    }>;
  } | null;
  created_at: string;
  submitted_at: string | null;
}

type ScaleResultData = NonNullable<ScaleResultRecord['scale_data']>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractList(raw: unknown, keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) {
    for (const key of keys) {
      const value = raw[key];
      if (Array.isArray(value)) return value;
    }
  }
  return [];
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

function toFiniteNumber(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function normalizePendingScale(raw: unknown): PendingScale | null {
  if (!isRecord(raw)) return null;
  const taskId = raw.task_id ?? raw.id;
  const scaleId = raw.scale_id ?? raw.scaleId;
  if (taskId == null || scaleId == null) return null;
  return {
    task_id: String(taskId),
    patient_id: String(raw.patient_id ?? raw.patientId ?? ''),
    patient_name: typeof raw.patient_name === 'string' ? raw.patient_name : null,
    session_id: String(raw.session_id ?? raw.sessionId ?? ''),
    scale_id: String(scaleId),
    status: raw.status === 'completed' ? 'completed' : 'pending',
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    ...(typeof raw.translated_scale_content === 'string'
      ? { translated_scale_content: raw.translated_scale_content }
      : {}),
  };
}

function normalizeScaleData(raw: unknown, fallbackScaleId: string): ScaleResultData | null {
  const value = parseMaybeJson(raw);
  if (!isRecord(value)) return null;

  let dimensions: Record<string, number> | undefined;
  if (isRecord(value.dimensions)) {
    dimensions = {};
    for (const [key, dimensionValue] of Object.entries(value.dimensions)) {
      const num = toFiniteNumber(dimensionValue);
      if (num !== undefined) dimensions[key] = num;
    }
  }

  const answers: NonNullable<ScaleResultData['answers']> = [];
  if (Array.isArray(value.answers)) {
    for (const item of value.answers) {
      if (!isRecord(item)) continue;
      const answer: NonNullable<ScaleResultData['answers']>[number] = {
        questionId:
          typeof item.questionId === 'string' || typeof item.questionId === 'number'
            ? item.questionId
            : '',
        questionText: typeof item.questionText === 'string' ? item.questionText : '',
        answerText: typeof item.answerText === 'string' ? item.answerText : String(item.answerText ?? ''),
      };
      if (typeof item.category === 'string') answer.category = item.category;
      const score = toFiniteNumber(item.score);
      if (score !== undefined) answer.score = score;
      answers.push(answer);
    }
  }

  const totalScore = toFiniteNumber(value.totalScore);
  const maxScore = toFiniteNumber(value.maxScore);
  const percentageScore = toFiniteNumber(value.percentageScore);

  return {
    scaleId: typeof value.scaleId === 'string' && value.scaleId ? value.scaleId : fallbackScaleId,
    scaleName:
      typeof value.scaleName === 'string' && value.scaleName ? value.scaleName : fallbackScaleId,
    filledBy: typeof value.filledBy === 'string' ? value.filledBy : 'parent',
    ...(totalScore !== undefined ? { totalScore } : {}),
    ...(maxScore !== undefined ? { maxScore } : {}),
    ...(percentageScore !== undefined ? { percentageScore } : {}),
    ...(dimensions && Object.keys(dimensions).length > 0 ? { dimensions } : {}),
    ...(answers.length > 0 ? { answers } : {}),
  };
}

function normalizeScaleResultRecord(raw: unknown): ScaleResultRecord | null {
  if (!isRecord(raw)) return null;
  const scaleId = String(raw.scale_id ?? raw.scaleId ?? '');
  const taskId = raw.task_id ?? raw.id ?? '';
  return {
    task_id: String(taskId),
    patient_id: String(raw.patient_id ?? raw.patientId ?? ''),
    session_id: String(raw.session_id ?? raw.sessionId ?? ''),
    scale_id: scaleId,
    status: typeof raw.status === 'string' ? raw.status : 'completed',
    scale_data: normalizeScaleData(raw.scale_data, scaleId),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    submitted_at: typeof raw.submitted_at === 'string' ? raw.submitted_at : null,
  };
}

/**
 * 获取患者待处理的量表任务列表。
 * @returns 量表任务数组；404 或无数据时返回空数组
 */
export async function getPending(
  patientId: string,
  signal?: AbortSignal,
): Promise<PendingScale[]> {
  try {
    const raw = await apiGet<unknown>(
      `/api/integration/scale/pending/${encodeURIComponent(patientId)}`,
      signal,
    );
    return extractList(raw, ['scales', 'pending', 'items', 'data'])
      .map(normalizePendingScale)
      .filter((item): item is PendingScale => item !== null);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return [];
    throw err;
  }
}

/**
 * 获取患者已完成的所有量表结果列表。
 * @returns 量表结果数组，404 或患者不存在时返回空数组
 */
export async function getResultsByPatient(
  patientId: string,
  signal?: AbortSignal,
): Promise<ScaleResultRecord[]> {
  try {
    const raw = await apiGet<unknown>(
      `/api/integration/scale/results/by-patient/${encodeURIComponent(patientId)}`,
      signal,
    );
    return extractList(raw, ['results', 'scales', 'items', 'data'])
      .map(normalizeScaleResultRecord)
      .filter((item): item is ScaleResultRecord => item !== null);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return [];
    }
    throw err;
  }
}

/**
 * 提交量表填写结果。
 * 服务端返回 { status, task_id }，不要依赖已不存在的其它字段。
 */
export async function submitScale<T = unknown>(
  payload: ScaleSubmitPayload<T>,
): Promise<ScaleSubmitResponse> {
  return apiPost<ScaleSubmitResponse>('/api/integration/scale/submit', payload);
}
