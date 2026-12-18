/**
 * trackingService — 打卡数据上传 / 历史读取
 *
 * POST /api/integration/tracking/submit
 * GET  /api/integration/tracking/{patientId}
 */

import { apiGet, apiPost, ApiError } from './apiClient';
import type { TrackingHistoryRecord, TrackingSubmitPayload } from './types';

/**
 * 提交每日打卡数据到后端。
 * 静默降级：失败时只打印 warning，不抛出异常。
 */
export async function submit(payload: TrackingSubmitPayload): Promise<void> {
  try {
    await apiPost('/api/integration/tracking/submit', payload);
  } catch (err) {
    console.warn('[trackingService] Sync to backend failed (non-blocking):', err);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 兼容后端可能的包装结构：直接数组，或 { records | data | items | trackings | history: [...] }。
 */
function extractRecords(raw: unknown): TrackingHistoryRecord[] {
  if (Array.isArray(raw)) {
    return raw.filter(isRecord) as unknown as TrackingHistoryRecord[];
  }
  if (isRecord(raw)) {
    for (const key of ['records', 'data', 'items', 'trackings', 'history']) {
      const value = raw[key];
      if (Array.isArray(value)) {
        return value.filter(isRecord) as unknown as TrackingHistoryRecord[];
      }
    }
  }
  return [];
}

/**
 * 读取患者的打卡历史。
 * @returns 记录数组；404 或患者不存在时返回空数组
 */
export async function getHistory(
  patientId: string,
  signal?: AbortSignal,
): Promise<TrackingHistoryRecord[]> {
  try {
    const raw = await apiGet<unknown>(
      `/api/integration/tracking/${encodeURIComponent(patientId)}`,
      signal,
    );
    return extractRecords(raw);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return [];
    }
    throw err;
  }
}
