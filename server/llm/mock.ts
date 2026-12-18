/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 本地 mock 模式的确定性结构化输出：仅用于自动化测试/离线演示，不代表真实模型能力。
 * 开启方式：启动网关时设置 LLM_MOCK=1。默认不开启，生产/真实评审使用 DeepSeek。
 */
import type { LlmPurpose } from './prompts';

type Dict = Record<string, any>;

function pick<T>(value: T, fallback: T): T {
  return value === undefined || value === null || value === '' ? fallback : value;
}

function todayPlus(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildPlanDraft(req: Dict) {
  const assessment = req.assessment || {};
  const refs = Array.isArray(req.reference_plans) ? req.reference_plans : [];
  const ref = refs[0] || {};
  const c = req.constraints || {};
  const aRef = `assessment:${assessment.id}`;
  const rRef = `reference_plan:${ref.id}`;
  const precautions = pick(assessment.precautions, '训练需家属陪同；出现头晕、胸闷、明显乏力或疼痛加重时立即停止并联系医护。');
  return {
    overall_goal: pick(assessment.rehab_goals, '按参考方案循序渐进恢复日常活动能力，降低训练风险。').slice(0, 200),
    start_date: c.start_date || todayPlus(0),
    end_date: c.end_date || todayPlus(27),
    review_date: c.review_date || todayPlus(14),
    precautions,
    tasks: [
      {
        task_code: 'T01',
        name: '关节活动与肌力训练',
        instructions: pick(ref.activities, '按参考方案进行低强度关节活动与肌力练习；动作缓慢，组间充分休息。').slice(0, 500),
        frequency_per_day: 1,
        schedule_times: ['09:00'],
        duration_minutes: 15,
        precautions,
        completion_criteria: '按动作要点完成计划组数，过程中无明显疼痛、头晕或胸闷。',
        rationale: '依据当前评估的康复目标与参考方案建议活动安排，作为首版基础训练。',
        evidence_refs: [aRef, rRef],
        needs_professional_supplement: false,
      },
      {
        task_code: 'T02',
        name: '坐站转移与短距离步行',
        instructions: '在安全环境与家属陪同下进行辅助下坐站转移和短距离步行；如感不适立即坐下休息并联系医护。',
        frequency_per_day: 2,
        schedule_times: ['10:00', '16:00'],
        duration_minutes: 10,
        precautions,
        completion_criteria: '完成当日两次练习，转移过程安全、无跌倒或明显不适。',
        rationale: '围绕评估中的功能与活动目标，安排低强度转移与步行练习，促进日常活动参与。',
        evidence_refs: [aRef, rRef],
        needs_professional_supplement: false,
      },
    ],
    open_questions: ['首版草案仅依据当前评估与参考方案生成，请医护审核训练强度与频次是否适合患者。'],
  };
}

function buildStageAnalysis(req: Dict) {
  const snapshot = req.snapshot || {};
  const facts: Array<{ id: string; text: string }> = Array.isArray(snapshot.facts) ? snapshot.facts : [];
  const c = req.constraints || {};
  const first = facts[0]?.id || 'feedback:1';
  const second = facts[1]?.id || first;
  const nextReview = c.next_review_date || todayPlus(14);
  if (facts.length < 3) {
    return {
      conclusion: 'need_more_info',
      summary: '当前阶段可引用的反馈与事件记录较少，暂时不足以判断是否需要调整训练计划。',
      reasons: [{ text: `当前仅有 ${facts.length} 条可用记录，证据不足以支持继续或调整。`, evidence_ids: [first] }],
      next_review_date: nextReview,
      missing_info: ['建议继续收集不少于 3 条任务反馈后再进行阶段复评。'],
    };
  }
  return {
    conclusion: 'adjust_draft',
    summary: '本阶段有反馈提示训练安排可能需要更保守地调整，建议形成调整草案并交医护审核。',
    reasons: [
      { text: '阶段记录中出现需要关注的训练反馈，提示当前任务安排可能需要降低单次负荷或调整节奏。', evidence_ids: [first] },
      { text: '另有记录显示需要继续关注不适或执行困难，因此应在新版本中纳入更保守的安排与提醒。', evidence_ids: [second] },
    ],
    next_review_date: nextReview,
    missing_info: [],
  };
}

function buildAdjustmentDraft(req: Dict) {
  const base = req.base_plan || {};
  const facts: Array<{ id: string; text: string }> = Array.isArray(req.snapshot?.facts) ? req.snapshot.facts : [];
  const c = req.constraints || {};
  const first = facts[0]?.id || 'feedback:1';
  const second = facts[1]?.id || first;
  const allowedEvidence = new Set(facts.map((f) => f.id));
  const baseTasks: Dict[] = Array.isArray(base.tasks) ? base.tasks : [];
  const tasks = baseTasks.map((t) => JSON.parse(JSON.stringify(t)));
  const changes: Dict[] = [];
  if (tasks.length > 0) {
    const firstTask = tasks[0];
    const code = firstTask.task_code || 'T01';
    const oldDuration = Number.isInteger(firstTask.duration_minutes) ? firstTask.duration_minutes : 15;
    firstTask.duration_minutes = Math.max(5, Math.min(120, oldDuration - 5));
    firstTask.rationale = `${pick(firstTask.rationale, '依据阶段反馈调整。')}；根据阶段反馈适当降低单次训练量，避免疲劳累积。`.slice(0, 300);
    // 被修改的任务只能引用快照内证据；原评估/参考方案引用仅未修改的保留任务可沿用。
    firstTask.evidence_refs = (Array.isArray(firstTask.evidence_refs) ? firstTask.evidence_refs : []).filter((r: string) => allowedEvidence.has(r));
    if (!firstTask.evidence_refs.includes(first)) firstTask.evidence_refs.push(first);
    changes.push({
      task_code: code,
      action: 'changed',
      summary: '缩短首项任务的单次训练时长，降低疲劳累积风险。',
      rationale: '阶段反馈提示需要更保守地控制单次负荷，因此在保留任务的基础上缩短时长并强调不适即停。',
      evidence_ids: [first],
    });
  }
  // 新增任务：编码避开已有任务
  const used = new Set(tasks.map((t) => String(t.task_code || '')));
  let maxNum = 0;
  for (const code of used) {
    const m = /^T(\d{2,3})$/.exec(code);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  if (tasks.length < 8) {
    const code = `T${String(maxNum + 1).padStart(2, '0')}`;
    const precautions = pick(base.precautions, '出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。');
    tasks.push({
      task_code: code,
      name: '放松与呼吸练习',
      instructions: '坐位或舒适体位下进行缓慢腹式呼吸与全身放松练习，保持自然呼吸，不憋气；如有不适立即停止。',
      frequency_per_day: 1,
      schedule_times: ['20:00'],
      duration_minutes: 8,
      precautions,
      completion_criteria: '完成约 8 分钟放松呼吸练习，过程中无头晕、胸闷或明显不适。',
      rationale: '依据阶段反馈新增低负荷放松练习，帮助缓解训练后的紧张与疲劳，并作为保守调整的一部分。',
      evidence_refs: [second],
      needs_professional_supplement: false,
    });
    changes.push({
      task_code: code,
      action: 'added',
      summary: '新增低负荷的放松与呼吸练习。',
      rationale: '阶段反馈提示需要关注恢复与疲劳，新增低负荷任务；不替代原训练，也不含任何用药建议。',
      evidence_ids: [second],
    });
  }
  if (changes.length === 0) {
    // 极端情况：base 任务为空（网关输入校验通常已拦截）；保证输出合法
    tasks.push({
      task_code: 'T01',
      name: '安全范围内的低强度活动',
      instructions: '在安全环境与家属陪同下进行低强度活动，如有不适立即停止并联系医护。',
      frequency_per_day: 1,
      schedule_times: ['09:00'],
      duration_minutes: 10,
      precautions: '出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。',
      completion_criteria: '安全完成 10 分钟低强度活动，无不适。',
      rationale: '在信息有限时仅提供保守活动建议，供医护审核补充。',
      evidence_refs: [first],
      needs_professional_supplement: true,
    });
    changes.push({ task_code: 'T01', action: 'added', summary: '新增低强度活动。', rationale: '缺基础任务时提供保守草案，需医护补充。', evidence_ids: [first] });
  }
  const goal = `${pick(base.overall_goal, '维持并逐步改善日常活动能力')}（调整草案）`.slice(0, 200);
  return {
    overall_goal: goal,
    start_date: c.start_date || todayPlus(0),
    end_date: c.end_date || todayPlus(27),
    review_date: c.review_date || todayPlus(14),
    precautions: pick(base.precautions, '出现头晕、胸闷、明显疼痛或乏力加重时立即停止并联系医护。'),
    change_summary: `根据本阶段反馈，调整 ${changes.length} 项任务：在保留原计划主体的基础上缩短首项任务时长并新增放松呼吸练习，待医护审核。`,
    tasks,
    changes,
    open_questions: ['请医护审核调整后的任务强度、频次及是否需要在下次复评前调整。'],
  };
}

export function buildMockOutput(purpose: LlmPurpose, payload: unknown): unknown {
  const req = (payload || {}) as Dict;
  if (purpose === 'plan-draft') return buildPlanDraft(req);
  if (purpose === 'stage-analysis') return buildStageAnalysis(req);
  return buildAdjustmentDraft(req);
}
