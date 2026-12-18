/**
 * 结构化 LLM 输入上下文提取与输出校验。Python 端会再次校验（尤其是证据归属/快照/版本血缘），
 * 这里先挡掉模型最常见的结构错误，并支持一次“校验失败→纠正重试”。
 */
export class OutputValidationError extends Error {
  errors: string[];
  constructor(errors: string[]) {
    super(errors.join('；'));
    this.name = 'OutputValidationError';
    this.errors = errors;
  }
}

export class InputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputValidationError';
  }
}

type Dict = Record<string, unknown>;

function isObj(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function obj(v: unknown, label: string): Dict {
  if (!isObj(v)) throw new InputValidationError(`${label} 必须为对象`);
  return v;
}

function arr(v: unknown, label: string): unknown[] {
  if (!Array.isArray(v)) throw new InputValidationError(`${label} 必须为数组`);
  return v;
}

function dateStr(v: unknown, label: string): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new InputValidationError(`${label} 必须为 YYYY-MM-DD`);
  }
  return v;
}

export interface DateConstraints {
  start_date: string;
  end_date: string;
  review_date: string;
}

export interface PlanDraftContext {
  allowedRefs: Set<string>;
  constraints: DateConstraints;
}

export function preparePlanDraft(payload: unknown): PlanDraftContext {
  const p = obj(payload, '请求体');
  const assessment = obj(p.assessment, 'assessment');
  if (typeof assessment.id !== 'number' || !Number.isInteger(assessment.id)) {
    throw new InputValidationError('assessment.id 必须为整数');
  }
  const refs = arr(p.reference_plans, 'reference_plans');
  if (refs.length === 0) throw new InputValidationError('reference_plans 至少一份');
  const allowedRefs = new Set<string>([`assessment:${assessment.id}`]);
  for (const r of refs) {
    const item = obj(r, 'reference_plans[]');
    if (typeof item.id !== 'number' || !Number.isInteger(item.id)) throw new InputValidationError('reference_plan.id 必须为整数');
    allowedRefs.add(`reference_plan:${item.id}`);
  }
  const c = obj(p.constraints, 'constraints');
  const constraints: DateConstraints = {
    start_date: dateStr(c.start_date, 'constraints.start_date'),
    end_date: dateStr(c.end_date, 'constraints.end_date'),
    review_date: dateStr(c.review_date, 'constraints.review_date'),
  };
  if (!(constraints.start_date <= constraints.review_date && constraints.review_date <= constraints.end_date)) {
    throw new InputValidationError('constraints 日期需满足 start_date ≤ review_date ≤ end_date');
  }
  return { allowedRefs, constraints };
}

export interface StageAnalysisContext {
  allowedEvidence: Set<string>;
  constraints: { next_review_date: string };
}

export interface SnapshotInput {
  facts: Array<{ id: string; text: string }>;
  allowedEvidenceFromFacts: Set<string>;
  snapshot: Dict;
  analysis: Dict;
  basePlan: Dict;
  baseTaskCodes: Set<string>;
  baseTaskRefs: Map<string, Set<string>>;
  constraints: DateConstraints;
}

function readFacts(payload: Dict): { facts: Array<{ id: string; text: string }>; allowed: Set<string> } {
  const snapshot = obj(payload.snapshot, 'snapshot');
  const rawFacts = arr(snapshot.facts, 'snapshot.facts');
  if (rawFacts.length === 0) throw new InputValidationError('snapshot.facts 不能为空（无证据时不调用模型）');
  const facts: Array<{ id: string; text: string }> = [];
  const allowed = new Set<string>();
  for (const f of rawFacts) {
    const item = obj(f, 'snapshot.facts[]');
    if (typeof item.id !== 'string' || !item.id.trim()) throw new InputValidationError('fact.id 必须为非空字符串');
    if (typeof item.text !== 'string') throw new InputValidationError('fact.text 必须为字符串');
    if (allowed.has(item.id)) throw new InputValidationError(`fact.id 重复：${item.id}`);
    allowed.add(item.id);
    facts.push({ id: item.id, text: item.text });
  }
  return { facts, allowed };
}

export function prepareStageAnalysis(payload: unknown): StageAnalysisContext {
  const p = obj(payload, '请求体');
  const { allowed } = readFacts(p);
  const c = obj(p.constraints, 'constraints');
  return { allowedEvidence: allowed, constraints: { next_review_date: dateStr(c.next_review_date, 'constraints.next_review_date') } };
}

export function prepareAdjustmentDraft(payload: unknown): SnapshotInput {
  const p = obj(payload, '请求体');
  const { facts, allowed } = readFacts(p);
  const snapshot = obj(p.snapshot, 'snapshot');
  const analysis = obj(p.analysis, 'analysis');
  const basePlan = obj(p.base_plan, 'base_plan');
  const baseTasks = arr(basePlan.tasks, 'base_plan.tasks');
  const baseTaskCodes = new Set<string>();
  const baseTaskRefs = new Map<string, Set<string>>();
  for (const t of baseTasks) {
    const item = obj(t, 'base_plan.tasks[]');
    if (typeof item.task_code !== 'string' || !item.task_code) throw new InputValidationError('base_plan.tasks[].task_code 必填');
    baseTaskCodes.add(item.task_code);
    const refs = Array.isArray(item.evidence_refs) ? item.evidence_refs.filter((r): r is string => typeof r === 'string') : [];
    baseTaskRefs.set(item.task_code, new Set(refs));
  }
  if (baseTaskCodes.size === 0) throw new InputValidationError('base_plan.tasks 不能为空');
  const c = obj(p.constraints, 'constraints');
  const constraints: DateConstraints = {
    start_date: dateStr(c.start_date, 'constraints.start_date'),
    end_date: dateStr(c.end_date, 'constraints.end_date'),
    review_date: dateStr(c.review_date, 'constraints.review_date'),
  };
  if (!(constraints.start_date <= constraints.review_date && constraints.review_date <= constraints.end_date)) {
    throw new InputValidationError('constraints 日期需满足 start_date ≤ review_date ≤ end_date');
  }
  return { facts, allowedEvidenceFromFacts: allowed, snapshot, analysis, basePlan, baseTaskCodes, baseTaskRefs, constraints };
}

// ============================================================
// 输出校验工具
// ============================================================

function isDate(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}

function isTime(v: unknown): v is string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

function text(errors: string[], v: unknown, label: string, min: number, max: number): string {
  if (typeof v !== 'string') {
    errors.push(`${label} 必须为字符串`);
    return '';
  }
  const s = v.trim();
  if (s.length < min || s.length > max) errors.push(`${label} 长度需在 ${min}–${max} 字之间（当前 ${s.length}）`);
  return s;
}

function intIn(errors: string[], v: unknown, label: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    errors.push(`${label} 必须为 ${min}–${max} 的整数`);
    return min;
  }
  return v;
}

function booleans(errors: string[], v: unknown, label: string): boolean {
  if (typeof v !== 'boolean') {
    errors.push(`${label} 必须为布尔值`);
    return false;
  }
  return v;
}

function checkDateEquals(errors: string[], actual: unknown, expected: string, label: string) {
  if (!isDate(actual)) {
    errors.push(`${label} 必须为 YYYY-MM-DD`);
  } else if (actual !== expected) {
    errors.push(`${label} 必须等于 ${expected}（模型实际输出 ${actual}）`);
  }
}

function checkOpenQuestions(errors: string[], v: unknown) {
  if (v === undefined) return;
  if (!Array.isArray(v)) {
    errors.push('open_questions 必须为数组');
    return;
  }
  if (v.length > 5) errors.push('open_questions 最多 5 条');
  v.forEach((item, i) => text(errors, item, `open_questions[${i}]`, 1, 200));
}

function validateTask(
  errors: string[],
  raw: unknown,
  index: number,
  allowedRefs: Set<string>,
  opts: { unchanged?: boolean } = {},
): { code: string; evidenceCount: number } {
  const label = `tasks[${index}]`;
  if (!isObj(raw)) {
    errors.push(`${label} 必须为对象`);
    return { code: '', evidenceCount: 0 };
  }
  if (typeof raw.task_code !== 'string' || !/^T\d{2,3}$/.test(raw.task_code)) {
    errors.push(`${label}.task_code 必须形如 T01`);
  }
  text(errors, raw.name, `${label}.name`, 1, 40);
  text(errors, raw.instructions, `${label}.instructions`, 1, 500);
  const freq = intIn(errors, raw.frequency_per_day, `${label}.frequency_per_day`, 1, 3);
  if (!Array.isArray(raw.schedule_times) || raw.schedule_times.length !== freq) {
    errors.push(`${label}.schedule_times 长度必须等于 frequency_per_day（${freq}）`);
  } else {
    const seen = new Set<string>();
    raw.schedule_times.forEach((t, ti) => {
      if (!isTime(t)) errors.push(`${label}.schedule_times[${ti}] 必须为 HH:MM`);
      else if (seen.has(t)) errors.push(`${label}.schedule_times 时间点不能重复`);
      else seen.add(t);
    });
  }
  intIn(errors, raw.duration_minutes, `${label}.duration_minutes`, 1, 120);
  text(errors, raw.precautions, `${label}.precautions`, 1, 300);
  text(errors, raw.completion_criteria, `${label}.completion_criteria`, 1, 200);
  text(errors, raw.rationale, `${label}.rationale`, 1, 300);
  booleans(errors, raw.needs_professional_supplement, `${label}.needs_professional_supplement`);
  let evidenceCount = 0;
  if (!Array.isArray(raw.evidence_refs)) {
    errors.push(`${label}.evidence_refs 必须为数组`);
  } else {
    for (const ref of raw.evidence_refs) {
      if (typeof ref !== 'string' || !allowedRefs.has(ref)) {
        errors.push(`${label}.evidence_refs 含非法或编造的引用：${String(ref)}`);
      } else {
        evidenceCount += 1;
      }
    }
    if (evidenceCount === 0 && raw.needs_professional_supplement !== true && !opts.unchanged) {
      errors.push(`${label} 缺少合法 evidence_refs，且未标记 needs_professional_supplement=true`);
    }
  }
  return { code: typeof raw.task_code === 'string' ? raw.task_code : '', evidenceCount };
}

function validateTaskList(
  errors: string[],
  rawTasks: unknown,
  allowedRefs: Set<string>,
  opts: { baseCodes?: Set<string>; changedCodes?: Set<string> } = {},
  baseRefsByCode?: Map<string, Set<string>>,
): { codes: Set<string>; withEvidence: number } {
  const codes = new Set<string>();
  let withEvidence = 0;
  if (!Array.isArray(rawTasks) || rawTasks.length < 1 || rawTasks.length > 8) {
    errors.push('tasks 必须为 1–8 项数组');
    return { codes, withEvidence };
  }
  rawTasks.forEach((task, i) => {
    const code = isObj(task) && typeof task.task_code === 'string' ? task.task_code : '';
    const unchanged = Boolean(opts.baseCodes?.has(code) && !opts.changedCodes?.has(code));
    const taskRefs = unchanged
      ? new Set<string>([...allowedRefs, ...(baseRefsByCode?.get(code) || [])])
      : allowedRefs;
    const result = validateTask(errors, task, i, taskRefs, { unchanged });
    if (result.code) {
      if (codes.has(result.code)) errors.push(`tasks 中 task_code 重复：${result.code}`);
      codes.add(result.code);
    }
    if (result.evidenceCount > 0) withEvidence += 1;
  });
  return { codes, withEvidence };
}

export interface PlanDraftOutput {
  overall_goal: string;
  start_date: string;
  end_date: string;
  review_date: string;
  precautions: string;
  tasks: Array<Record<string, unknown>>;
  open_questions?: string[];
  [key: string]: unknown;
}

export function validatePlanDraftOutput(data: unknown, ctx: PlanDraftContext): PlanDraftOutput {
  const errors: string[] = [];
  if (!isObj(data)) throw new OutputValidationError(['输出必须为 JSON 对象']);
  text(errors, data.overall_goal, 'overall_goal', 5, 200);
  checkDateEquals(errors, data.start_date, ctx.constraints.start_date, 'start_date');
  checkDateEquals(errors, data.end_date, ctx.constraints.end_date, 'end_date');
  checkDateEquals(errors, data.review_date, ctx.constraints.review_date, 'review_date');
  text(errors, data.precautions, 'precautions', 1, 500);
  const taskInfo = validateTaskList(errors, data.tasks, ctx.allowedRefs);
  if (taskInfo.withEvidence === 0) errors.push('至少一个任务必须引用真实 evidence_refs');
  checkOpenQuestions(errors, data.open_questions);
  if (errors.length > 0) throw new OutputValidationError(errors);
  return data as PlanDraftOutput;
}

export interface StageAnalysisOutput {
  conclusion: 'continue' | 'need_more_info' | 'adjust_draft';
  summary: string;
  reasons: Array<{ text: string; evidence_ids: string[] }>;
  next_review_date: string;
  missing_info?: string[];
  [key: string]: unknown;
}

export function validateStageAnalysisOutput(data: unknown, ctx: StageAnalysisContext): StageAnalysisOutput {
  const errors: string[] = [];
  if (!isObj(data)) throw new OutputValidationError(['输出必须为 JSON 对象']);
  if (!['continue', 'need_more_info', 'adjust_draft'].includes(String(data.conclusion))) {
    errors.push('conclusion 必须为 continue、need_more_info 或 adjust_draft');
  }
  text(errors, data.summary, 'summary', 1, 600);
  if (!Array.isArray(data.reasons) || data.reasons.length < 1 || data.reasons.length > 5) {
    errors.push('reasons 必须为 1–5 项数组');
  } else {
    data.reasons.forEach((r, i) => {
      if (!isObj(r)) {
        errors.push(`reasons[${i}] 必须为对象`);
        return;
      }
      text(errors, r.text, `reasons[${i}].text`, 1, 300);
      if (!Array.isArray(r.evidence_ids) || r.evidence_ids.length === 0) {
        errors.push(`reasons[${i}].evidence_ids 至少 1 个`);
      } else {
        for (const id of r.evidence_ids) {
          if (typeof id !== 'string' || !ctx.allowedEvidence.has(id)) {
            errors.push(`reasons[${i}].evidence_ids 含非法或编造的引用：${String(id)}`);
          }
        }
      }
    });
  }
  checkDateEquals(errors, data.next_review_date, ctx.constraints.next_review_date, 'next_review_date');
  if (data.missing_info !== undefined) {
    if (!Array.isArray(data.missing_info)) errors.push('missing_info 必须为数组');
    else {
      if (data.missing_info.length > 5) errors.push('missing_info 最多 5 条');
      data.missing_info.forEach((m, i) => text(errors, m, `missing_info[${i}]`, 1, 200));
    }
  }
  if (errors.length > 0) throw new OutputValidationError(errors);
  return data as StageAnalysisOutput;
}

export interface AdjustmentDraftOutput {
  overall_goal: string;
  start_date: string;
  end_date: string;
  review_date: string;
  precautions: string;
  change_summary: string;
  tasks: Array<Record<string, unknown>>;
  changes: Array<{ task_code: string; action: 'added' | 'changed' | 'removed'; summary: string; rationale: string; evidence_ids: string[] }>;
  open_questions?: string[];
  [key: string]: unknown;
}

export function validateAdjustmentDraftOutput(data: unknown, ctx: SnapshotInput): AdjustmentDraftOutput {
  const errors: string[] = [];
  if (!isObj(data)) throw new OutputValidationError(['输出必须为 JSON 对象']);
  text(errors, data.overall_goal, 'overall_goal', 5, 200);
  checkDateEquals(errors, data.start_date, ctx.constraints.start_date, 'start_date');
  checkDateEquals(errors, data.end_date, ctx.constraints.end_date, 'end_date');
  checkDateEquals(errors, data.review_date, ctx.constraints.review_date, 'review_date');
  text(errors, data.precautions, 'precautions', 1, 500);
  text(errors, data.change_summary, 'change_summary', 1, 500);

  const changes = Array.isArray(data.changes) ? data.changes : null;
  if (!changes || changes.length < 1 || changes.length > 8) errors.push('changes 必须为 1–8 项数组');
  const changedCodes = new Set<string>();
  const changedAction = new Map<string, 'added' | 'changed' | 'removed'>();
  if (changes) {
    changes.forEach((ch, i) => {
      if (!isObj(ch)) {
        errors.push(`changes[${i}] 必须为对象`);
        return;
      }
      if (typeof ch.task_code !== 'string' || !/^T\d{2,3}$/.test(ch.task_code)) errors.push(`changes[${i}].task_code 必须形如 T01`);
      else if (changedAction.has(ch.task_code)) errors.push(`changes 中 task_code 重复：${ch.task_code}`);
      else changedAction.set(ch.task_code, ch.action as 'added' | 'changed' | 'removed');
      if (!['added', 'changed', 'removed'].includes(String(ch.action))) errors.push(`changes[${i}].action 非法`);
      text(errors, ch.summary, `changes[${i}].summary`, 1, 200);
      text(errors, ch.rationale, `changes[${i}].rationale`, 1, 300);
      if (!Array.isArray(ch.evidence_ids) || ch.evidence_ids.length === 0) {
        errors.push(`changes[${i}].evidence_ids 至少 1 个`);
      } else {
        for (const id of ch.evidence_ids) {
          if (typeof id !== 'string' || !ctx.allowedEvidenceFromFacts.has(id)) {
            errors.push(`changes[${i}].evidence_ids 含非法或编造的引用：${String(id)}`);
          }
        }
      }
      if (typeof ch.task_code === 'string' && ['added', 'changed', 'removed'].includes(String(ch.action))) {
        changedCodes.add(ch.task_code);
      }
    });
  }

  const taskInfo = validateTaskList(errors, data.tasks, ctx.allowedEvidenceFromFacts, {
    baseCodes: ctx.baseTaskCodes,
    changedCodes,
  }, ctx.baseTaskRefs);
  if (changes) {
    for (const ch of changes) {
      if (!isObj(ch) || typeof ch.task_code !== 'string') continue;
      const inPlan = taskInfo.codes.has(ch.task_code);
      const inBase = ctx.baseTaskCodes.has(ch.task_code);
      if (ch.action === 'added' && (!inPlan || inBase)) errors.push(`changes: ${ch.task_code} 标为 added，但必须仅在 tasks 中`);
      if (ch.action === 'changed' && (!inPlan || !inBase)) errors.push(`changes: ${ch.task_code} 标为 changed，但必须同时存在于 base_plan 与 tasks`);
      if (ch.action === 'removed' && (!inBase || inPlan)) errors.push(`changes: ${ch.task_code} 标为 removed，但必须仅在 base_plan 中`);
    }
    // 每个新任务、每个 removed 的旧任务都必须有对应 change；每个 changed 必须对应存在两边
    for (const code of taskInfo.codes) {
      if (!ctx.baseTaskCodes.has(code) && changedAction.get(code) !== 'added') errors.push(`tasks 中新增任务 ${code} 缺少 added 变更记录`);
    }
    for (const code of ctx.baseTaskCodes) {
      if (!taskInfo.codes.has(code) && changedAction.get(code) !== 'removed') errors.push(`base_plan 中任务 ${code} 被移除但缺少 removed 变更记录`);
    }
    if (changes.length > 0 && ![...changedAction.values()].some((a) => ['added', 'changed', 'removed'].includes(a))) {
      errors.push('changes 无有效变更');
    }
    for (const [code, action] of changedAction) {
      if ((action === 'added' || action === 'changed') && !taskInfo.codes.has(code)) errors.push(`changes 引用了不存在于 tasks 的 ${code}`);
      if (action === 'removed' && taskInfo.codes.has(code)) errors.push(`changes 将 ${code} 标为 removed 但 tasks 中仍存在`);
    }
  }
  checkOpenQuestions(errors, data.open_questions);
  if (errors.length > 0) throw new OutputValidationError(errors);
  return data as AdjustmentDraftOutput;
}
