/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { createGatewayServer, type GatewayOptions } from '../llm/gateway';
import { buildMockOutput } from '../llm/mock';
import { PROMPT_VERSIONS } from '../llm/prompts';
import { LLMError } from '../llmClient';

const TOKEN = 'test-internal-token';
const servers: http.Server[] = [];

async function start(opts: GatewayOptions = {}): Promise<string> {
  const server = createGatewayServer({ token: TOKEN, ...opts });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

const CONSTRAINTS = { start_date: '2026-12-19', end_date: '2027-01-15', review_date: '2027-01-02' };

function planPayload() {
  return {
    patient: { patient_code: 'P00001', sex: 'female', age: 38, health_summary: '膝关节术后', rehab_precautions: '疼痛加重时停止' },
    assessment: {
      id: 11,
      assessed_at: '2026-12-18T08:00:00+00:00',
      source: '门诊评估',
      health_summary: '膝关节术后居家康复',
      functional_status: '可独立行走，下肢肌力待恢复',
      rehab_goals: '提高下肢肌力与关节活动度',
      precautions: '训练需家属陪同；疼痛加重立即停止',
      notes: '',
    },
    reference_plans: [
      {
        id: 22,
        title: '膝关节术后参考方案',
        source: '康复医学科',
        target_goals: '恢复关节活动度与肌力',
        activities: '直腿抬高、坐站转移、短距离步行',
        frequency: '每日 1 次',
        duration: '每次 20 分钟',
        intensity: '低至中等',
        precautions: '疼痛加重立即停止',
      },
    ],
    preference: { allowed_start: '08:30', allowed_end: '21:00', daily_limit: 2, min_interval_minutes: 60 },
    constraints: CONSTRAINTS,
  };
}

function factsPayload() {
  return [
    { id: 'feedback:1', text: '2026-12-16 任务T01 反馈：已完成，但训练后疲劳明显' },
    { id: 'feedback:2', text: '2026-12-17 任务T02 反馈：部分完成，训练中出现轻微不适' },
    { id: 'feedback:3', text: '2026-12-18 任务T01 反馈：已完成，希望降低单次时长' },
    { id: 'discomfort:1', text: '2026-12-17 不适上报：训练后膝部酸胀，已休息缓解' },
  ];
}

function stagePayload() {
  return {
    snapshot: { id: 5, period_start: '2026-12-01', period_end: '2026-12-18', facts: factsPayload(), summary: {} },
    current_plan: { version_id: 3, overall_goal: '提高下肢肌力', tasks: [{ task_code: 'T01', name: '直腿抬高' }] },
    patient: { patient_code: 'P00001', age: 38 },
    constraints: { next_review_date: '2027-01-02' },
  };
}

function adjustmentPayload() {
  const base_plan = {
    overall_goal: '提高下肢肌力与关节活动度',
    start_date: '2026-12-19',
    end_date: '2027-01-15',
    review_date: '2027-01-02',
    precautions: '训练需家属陪同；疼痛加重立即停止',
    tasks: [
      {
        task_code: 'T01',
        name: '直腿抬高',
        instructions: '仰卧位缓慢抬腿，保持 5 秒后放下，重复 10 次。',
        frequency_per_day: 1,
        schedule_times: ['09:00'],
        duration_minutes: 15,
        precautions: '疼痛加重立即停止',
        completion_criteria: '完成 2 组，每组 10 次。',
        rationale: '依据评估与参考方案安排。',
        evidence_refs: ['assessment:11', 'reference_plan:22'],
        needs_professional_supplement: false,
      },
      {
        task_code: 'T02',
        name: '短距离步行',
        instructions: '家属陪同下室内步行 5 分钟。',
        frequency_per_day: 1,
        schedule_times: ['16:00'],
        duration_minutes: 10,
        precautions: '头晕或明显不适立即停止',
        completion_criteria: '安全完成步行。',
        rationale: '恢复日常活动参与。',
        evidence_refs: ['assessment:11', 'reference_plan:22'],
        needs_professional_supplement: false,
      },
    ],
  };
  return {
    snapshot: { id: 5, period_start: '2026-12-01', period_end: '2026-12-18', facts: factsPayload(), summary: {} },
    analysis: {
      conclusion: 'adjust_draft',
      summary: '反馈提示需降低单次负荷。',
      reasons: [{ text: '训练后疲劳', evidence_ids: ['feedback:1'] }],
      next_review_date: '2027-01-02',
    },
    base_plan,
    patient: { patient_code: 'P00001', age: 38 },
    constraints: { start_date: '2026-12-19', end_date: '2027-01-15', review_date: '2027-01-02' },
  };
}

async function post(base: string, route: string, body: unknown, token = TOKEN) {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-internal-token': token } : {}) },
    body: JSON.stringify(body),
  });
}

describe('家康内部结构化 LLM 网关', () => {
  it('健康检查暴露模式/版本且无需令牌；内部接口必须带正确令牌', async () => {
    const base = await start({ mock: true });
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    const h = await health.json();
    expect(h).toMatchObject({ status: 'ok', service: 'jiakang-llm-gateway', mode: 'mock', llm: true });
    expect(h.prompt_versions).toEqual(PROMPT_VERSIONS);

    expect((await post(base, '/internal/llm/plan-draft', planPayload(), '')).status).toBe(401);
    expect((await post(base, '/internal/llm/plan-draft', planPayload(), 'wrong')).status).toBe(401);
    expect((await post(base, '/internal/llm/unknown', {})).status).toBe(404);
    expect((await post(base, '/internal/llm/plan-draft', {})).status).toBe(400);
    const noFacts = stagePayload();
    noFacts.snapshot.facts = [];
    expect((await post(base, '/internal/llm/stage-analysis', noFacts)).status).toBe(400);
  });

  it('mock 模式：plan-draft 输出结构合法、日期受约束、证据引用仅限输入 ID', async () => {
    const base = await start({ mock: true });
    const res = await post(base, '/internal/llm/plan-draft', planPayload());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta).toMatchObject({ purpose: 'plan-draft', prompt_version: PROMPT_VERSIONS['plan-draft'], mode: 'mock', attempts: 1 });
    expect(body.data.start_date).toBe(CONSTRAINTS.start_date);
    expect(body.data.review_date).toBe(CONSTRAINTS.review_date);
    expect(body.data.tasks.length).toBeGreaterThanOrEqual(1);
    for (const task of body.data.tasks) {
      expect(task.evidence_refs.every((r: string) => ['assessment:11', 'reference_plan:22'].includes(r))).toBe(true);
      expect(task.schedule_times).toHaveLength(task.frequency_per_day);
    }
  });

  it('mock 模式：stage-analysis 在证据不足时 need_more_info，证据充分时可建议 adjust_draft', async () => {
    const base = await start({ mock: true });
    const few = stagePayload();
    few.snapshot.facts = [{ id: 'feedback:9', text: '仅一条反馈' }];
    const low = await (await post(base, '/internal/llm/stage-analysis', few)).json();
    expect(low.data.conclusion).toBe('need_more_info');
    expect(low.data.reasons[0].evidence_ids).toEqual(['feedback:9']);
    expect(low.data.next_review_date).toBe('2027-01-02');

    const full = await (await post(base, '/internal/llm/stage-analysis', stagePayload())).json();
    expect(full.data.conclusion).toBe('adjust_draft');
    const allowed = new Set(factsPayload().map((f) => f.id));
    expect(full.data.reasons.flatMap((r: any) => r.evidence_ids).every((id: string) => allowed.has(id))).toBe(true);
  });

  it('mock 模式：adjustment-draft 返回完整任务与合法 changes；保留任务可沿用旧证据', async () => {
    const base = await start({ mock: true });
    const res = await post(base, '/internal/llm/adjustment-draft', adjustmentPayload());
    const rawText = await res.text();
    expect(res.status, rawText).toBe(200);
    const body = JSON.parse(rawText);
    expect(body.meta.purpose).toBe('adjustment-draft');
    expect(body.data.tasks.length).toBe(3);
    expect(body.data.changes.map((c: any) => c.action).sort()).toEqual(['added', 'changed']);
    expect(body.data.tasks.map((t: any) => t.task_code)).toEqual(['T01', 'T02', 'T03']);
    // 原未修改任务可沿用 assessment:/reference_plan: 证据
    expect(body.data.tasks[1].evidence_refs).toContain('assessment:11');
    // 新增/变更仅可引用 snapshot facts
    for (const change of body.data.changes) {
      for (const id of change.evidence_ids) expect(new Set(factsPayload().map((f) => f.id)).has(id)).toBe(true);
    }
    expect(body.data.start_date).toBe(CONSTRAINTS.start_date);
  });

  it('模型首次输出非法引用/缺字段时，带校验错误自动重试一次并成功', async () => {
    const calls: any[][] = [];
    const good = buildMockOutput('plan-draft', planPayload());
    const chat = async (messages: any[]) => {
      calls.push(messages);
      if (calls.length === 1) {
        return { content: JSON.stringify({ overall_goal: '太短', tasks: [{ task_code: 'T01', evidence_refs: ['assessment:999'] }] }), model: 'test-model' };
      }
      return { content: JSON.stringify(good), model: 'test-model' };
    };
    const base = await start({ mock: true, chat });
    const res = await post(base, '/internal/llm/plan-draft', planPayload());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta).toMatchObject({ attempts: 2, model: 'test-model' });
    expect(calls).toHaveLength(2);
    const repair = calls[1].at(-1).content;
    expect(repair).toContain('未通过结构化校验');
    expect(repair).toContain('assessment:999');
  });

  it('两次输出都不合格返回 422 LLM_INVALID_OUTPUT，并只重试一次', async () => {
    let count = 0;
    const chat = async () => {
      count += 1;
      return { content: '{"overall_goal":"不够详细","tasks":[]}', model: 'test-model' };
    };
    const base = await start({ mock: true, chat });
    const res = await post(base, '/internal/llm/plan-draft', planPayload());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe('LLM_INVALID_OUTPUT');
    expect(body.error.details.attempts).toBe(2);
    expect(count).toBe(2);
  });

  it('模型不可用/超时映射为 503/504，且不把上游错误当成功', async () => {
    const base1 = await start({ chat: async () => { throw new LLMError('LLM_NOT_CONFIGURED', '未配置模型'); } });
    const r1 = await post(base1, '/internal/llm/plan-draft', planPayload());
    expect(r1.status).toBe(503);
    expect((await r1.json()).error.code).toBe('LLM_NOT_CONFIGURED');

    const base2 = await start({ chat: async () => { throw new LLMError('LLM_TIMEOUT', '模型超时'); } });
    const r2 = await post(base2, '/internal/llm/stage-analysis', stagePayload());
    expect(r2.status).toBe(504);
    expect((await r2.json()).error.code).toBe('LLM_TIMEOUT');
  });

  it('拒绝编造证据的 stage-analysis 与非法变更的 adjustment-draft', async () => {
    const fakeStage = buildMockOutput('stage-analysis', stagePayload()) as any;
    fakeStage.reasons[0].evidence_ids = ['feedback:999'];
    const chatStage = async () => ({ content: JSON.stringify(fakeStage), model: 'test-model' });
    const base = await start({ chat: chatStage });
    const r = await post(base, '/internal/llm/stage-analysis', stagePayload());
    expect(r.status).toBe(422);
    expect((await r.json()).error.details.errors.join(' ')).toContain('feedback:999');

    const fakeAdj = buildMockOutput('adjustment-draft', adjustmentPayload()) as any;
    fakeAdj.changes[0].action = 'removed'; // T01 仍在 tasks → 非法
    const chatAdj = async () => ({ content: JSON.stringify(fakeAdj), model: 'test-model' });
    const base2 = await start({ chat: chatAdj });
    const r2 = await post(base2, '/internal/llm/adjustment-draft', adjustmentPayload());
    expect(r2.status).toBe(422);
    expect((await r2.json()).error.details.errors.join(' ')).toContain('removed');
  });
});
