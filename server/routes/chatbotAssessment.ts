/**
 * chatbotAssessment — Assessment data routes.
 *
 * Both endpoints proxy to Rehab Python (:8000) since Phase 5 migrated
 * all CRUD data to the Python backend's SQLite.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { getRehabApiBase } from '../env';
import { sendJSON, matchPath } from './utils';

/** 代理到 Rehab Python 的超时（毫秒）：后端未启动时快速降级，避免前端挂起。 */
const REHAB_FETCH_TIMEOUT_MS = 8000;

/** Rehab Python `/api/integration/assessment/search` 返回的记录（字段可能缺失）。 */
interface RehabAssessmentRow {
  summary_id?: string | number;
  session_id?: string;
  created_at?: string;
  summary_text?: string;
  patient_name?: string;
  risk_level?: string;
  risk_label?: string;
}

/**
 * Rehab Python 数据后端的 assessment search 地址。
 * base 读取 server/.env 的 REHAB_API_BASE（默认 http://127.0.0.1:8000），
 * 每次调用时读取并规范化尾部斜杠，便于测试/热更新；不把 base 写死。
 */
function assessmentSearchUrl(name: string): string {
  return `${getRehabApiBase()}/api/integration/assessment/search?name=${encodeURIComponent(name)}`;
}

/** GET /api/chatbot/assessment-history/:name */
export async function handleAssessmentHistory(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  const match = matchPath('api/chatbot/assessment-history/:name', pathname);
  if (!match || req.method !== 'GET') return false;

  const name = decodeURIComponent(match.name);
  try {
    const pyResp = await fetch(assessmentSearchUrl(name), {
      signal: AbortSignal.timeout(REHAB_FETCH_TIMEOUT_MS),
    });
    if (!pyResp.ok) {
      sendJSON(res, 200, { assessments: [] });
      return true;
    }
    const history = (await pyResp.json()) as RehabAssessmentRow[];
    const assessments = history.map((a) => ({
      id: a.summary_id,
      sessionId: a.session_id,
      toolId: 'risk_assessment',
      status: 'completed',
      startedAt: a.created_at,
      completedAt: a.created_at,
      summary: a.summary_text,
      patientName: a.patient_name,
      patientAge: null,
    }));
    sendJSON(res, 200, { assessments });
  } catch (err) {
    console.error('[Assessment] history fetch error:', err);
    sendJSON(res, 200, { assessments: [] });
  }
  return true;
}

/** GET /api/chatbot/assessment-trend/:name/:tool */
export async function handleAssessmentTrend(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  const match = matchPath('api/chatbot/assessment-trend/:name/:tool', pathname);
  if (!match || req.method !== 'GET') return false;

  const name = decodeURIComponent(match.name);
  try {
    const pyResp = await fetch(assessmentSearchUrl(name), {
      signal: AbortSignal.timeout(REHAB_FETCH_TIMEOUT_MS),
    });
    if (!pyResp.ok) {
      sendJSON(res, 200, { patientName: name, toolId: match.tool, dataPoints: [] });
      return true;
    }
    const history = (await pyResp.json()) as RehabAssessmentRow[];
    history.sort(
      (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime(),
    );
    sendJSON(res, 200, {
      patientName: name,
      toolId: match.tool,
      dataPoints: history.map((a) => ({
        date: (a.created_at || '').split('T')[0],
        riskLevel: a.risk_level,
        riskLabel: a.risk_label,
        summary: (a.summary_text || '').slice(0, 100),
      })),
    });
  } catch (err) {
    console.error('[Assessment] trend fetch error:', err);
    sendJSON(res, 200, { patientName: name, toolId: match.tool, dataPoints: [] });
  }
  return true;
}
