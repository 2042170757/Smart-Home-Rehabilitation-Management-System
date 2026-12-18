import { useId, useState, type FormEvent } from 'react';
import { AlertCircle, Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { errorMessage } from '../../services/http';
import type { PlanContentPayload, PlanDetail, PlanTaskPayload } from '../../types/plans';

const inputClass =
  'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';
const textareaClass =
  'w-full min-h-[76px] rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors leading-relaxed';

interface EditableTask {
  task_code?: string;
  name: string;
  instructions: string;
  frequency_per_day: number;
  schedule_text: string;
  duration_minutes: number;
  precautions: string;
  completion_criteria: string;
  rationale: string;
  evidence_text: string;
  needs_professional_supplement: boolean;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dateInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function blankTask(): EditableTask {
  return {
    name: '',
    instructions: '',
    frequency_per_day: 1,
    schedule_text: '09:00',
    duration_minutes: 10,
    precautions: '',
    completion_criteria: '',
    rationale: '',
    evidence_text: '',
    needs_professional_supplement: false,
  };
}

function taskFromInitial(task: PlanDetail['tasks'][number]): EditableTask {
  return {
    task_code: task.task_code,
    name: task.name,
    instructions: task.instructions,
    frequency_per_day: task.frequency_per_day,
    schedule_text: task.schedule_times.join(', '),
    duration_minutes: task.duration_minutes,
    precautions: task.precautions,
    completion_criteria: task.completion_criteria,
    rationale: task.rationale,
    evidence_text: task.evidence_refs.join(', '),
    needs_professional_supplement: task.needs_professional_supplement,
  };
}

function splitList(value: string): string[] {
  return value
    .split(/[,，\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

interface PlanFormProps {
  initial?: PlanDetail | null;
  submitLabel?: string;
  onSubmit: (payload: PlanContentPayload) => Promise<void>;
  onCancel?: () => void;
}

export function PlanForm({ initial, submitLabel = '保存草稿', onSubmit, onCancel }: PlanFormProps) {
  const uid = useId();
  const today = new Date();
  const reviewDefault = new Date(today.getTime() + 13 * 86400000);
  const endDefault = new Date(today.getTime() + 27 * 86400000);
  const [overallGoal, setOverallGoal] = useState(initial?.overall_goal || '');
  const [startDate, setStartDate] = useState(initial?.start_date || dateInput(today));
  const [reviewDate, setReviewDate] = useState(initial?.review_date || dateInput(reviewDefault));
  const [endDate, setEndDate] = useState(initial?.end_date || dateInput(endDefault));
  const [precautions, setPrecautions] = useState(initial?.precautions || '');
  const [changeSummary, setChangeSummary] = useState(initial?.change_summary || '');
  const [openQuestions, setOpenQuestions] = useState((initial?.open_questions || []).join('\n'));
  const [tasks, setTasks] = useState<EditableTask[]>(initial && initial.tasks.length > 0 ? initial.tasks.map(taskFromInitial) : [blankTask()]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const updateTask = (index: number, patch: Partial<EditableTask>) => {
    setTasks((prev) => prev.map((t, i) => (i === index ? { ...t, ...patch } : t)));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (overallGoal.trim().length < 5) return setError('总体康复目标至少 5 个字符');
    if (!startDate || !reviewDate || !endDate) return setError('请填写开始日期、复评日期与结束日期');
    if (!precautions.trim()) return setError('请填写通用注意事项/停止条件');
    if (tasks.length === 0) return setError('至少需要 1 项任务');
    const built: PlanTaskPayload[] = [];
    for (let i = 0; i < tasks.length; i += 1) {
      const t = tasks[i];
      if (!t.name.trim()) return setError(`任务 ${i + 1}：请填写名称`);
      if (!t.instructions.trim()) return setError(`任务 ${i + 1}：请填写动作说明`);
      const times = splitList(t.schedule_text);
      if (times.length !== Number(t.frequency_per_day)) return setError(`任务 ${i + 1}：提醒时间点数量必须等于每日频次（${t.frequency_per_day}）`);
      if (times.some((time) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return setError(`任务 ${i + 1}：提醒时间点格式需为 HH:MM，如 09:00, 16:00`);
      if (!Number.isFinite(Number(t.duration_minutes)) || Number(t.duration_minutes) < 1 || Number(t.duration_minutes) > 120) return setError(`任务 ${i + 1}：单次时长需为 1–120 分钟`);
      if (!t.precautions.trim()) return setError(`任务 ${i + 1}：请填写注意事项`);
      if (!t.completion_criteria.trim()) return setError(`任务 ${i + 1}：请填写完成标准`);
      const payload: PlanTaskPayload = {
        name: t.name.trim(),
        instructions: t.instructions.trim(),
        frequency_per_day: Number(t.frequency_per_day),
        schedule_times: times,
        duration_minutes: Number(t.duration_minutes),
        precautions: t.precautions.trim(),
        completion_criteria: t.completion_criteria.trim(),
        rationale: t.rationale.trim(),
        evidence_refs: splitList(t.evidence_text),
        needs_professional_supplement: t.needs_professional_supplement,
      };
      if (t.task_code) payload.task_code = t.task_code;
      built.push(payload);
    }
    setSaving(true);
    try {
      await onSubmit({
        overall_goal: overallGoal.trim(),
        start_date: startDate,
        end_date: endDate,
        review_date: reviewDate,
        precautions: precautions.trim(),
        change_summary: changeSummary.trim(),
        tasks: built,
        open_questions: openQuestions.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      });
    } catch (err) {
      setError(errorMessage(err, '保存草稿失败，请检查填写内容'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <div className="rounded-2xl border border-[var(--border-light)] bg-[var(--bg-card)] p-4 sm:p-5">
        <h3 className="text-sm font-bold text-[var(--text-primary)]">计划基本信息</h3>
        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">计划周期 1–56 天；提交后内容冻结、不能修改；通过前不会生成任务实例。</p>
        <div className="mt-4">
          <label htmlFor={`${uid}-goal`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            总体康复目标 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <textarea id={`${uid}-goal`} value={overallGoal} onChange={(e) => setOverallGoal(e.target.value)} className={textareaClass} placeholder="本阶段可评估、可执行的总体目标（5–200字）" maxLength={200} />
        </div>
        <div className="mt-3.5 grid sm:grid-cols-3 gap-3.5">
          <div>
            <label htmlFor={`${uid}-start`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">开始日期 <span className="text-[var(--color-danger)]">*</span></label>
            <input id={`${uid}-start`} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label htmlFor={`${uid}-review`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">复评日期 <span className="text-[var(--color-danger)]">*</span></label>
            <input id={`${uid}-review`} type="date" value={reviewDate} onChange={(e) => setReviewDate(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label htmlFor={`${uid}-end`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">结束日期 <span className="text-[var(--color-danger)]">*</span></label>
            <input id={`${uid}-end`} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={inputClass} />
          </div>
        </div>
        <div className="mt-3.5">
          <label htmlFor={`${uid}-precautions`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            通用注意事项 / 停止条件 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <textarea id={`${uid}-precautions`} value={precautions} onChange={(e) => setPrecautions(e.target.value)} className={textareaClass} placeholder="本阶段所有任务通用的风险、禁忌与停止条件" maxLength={500} />
        </div>
        <div className="mt-3.5 grid sm:grid-cols-2 gap-3.5">
          <div>
            <label htmlFor={`${uid}-summary`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">本版说明（选填）</label>
            <textarea id={`${uid}-summary`} value={changeSummary} onChange={(e) => setChangeSummary(e.target.value)} className={textareaClass} placeholder="如：首版计划 / 调整说明；会显示在版本历史与审核页" maxLength={500} />
          </div>
          <div>
            <label htmlFor={`${uid}-questions`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">待确认问题（每行一条，选填）</label>
            <textarea id={`${uid}-questions`} value={openQuestions} onChange={(e) => setOpenQuestions(e.target.value)} className={textareaClass} placeholder="最多 5 条；会随计划保存供审核参考" />
          </div>
        </div>
      </div>

      <div className="space-y-3.5">
        {tasks.map((task, index) => {
          const prefix = `task-${index}`;
          return (
            <div key={prefix} className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-card)] p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">任务 {index + 1}</h3>
                  {task.task_code && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">{task.task_code}</span>}
                  {!task.task_code && <span className="text-[10px] text-[var(--text-muted)]">保存时自动分配编号</span>}
                </div>
                <button
                  type="button"
                  disabled={tasks.length <= 1 || saving}
                  onClick={() => setTasks((prev) => prev.filter((_, i) => i !== index))}
                  aria-label={`删除任务 ${index + 1}`}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-[11px] font-semibold text-[var(--color-danger)] bg-[var(--color-danger-light)] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 size={13} />
                  删除任务
                </button>
              </div>
              <div className="grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor={`${uid}-${prefix}-name`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 名称 <span className="text-[var(--color-danger)]">*</span></label>
                  <input id={`${uid}-${prefix}-name`} value={task.name} onChange={(e) => updateTask(index, { name: e.target.value })} className={inputClass} placeholder="如：关节活动与肌力训练" maxLength={40} />
                </div>
                <div>
                  <label htmlFor={`${uid}-${prefix}-times`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 提醒时间点（逗号分隔，数量需等于每日频次） <span className="text-[var(--color-danger)]">*</span></label>
                  <input id={`${uid}-${prefix}-times`} value={task.schedule_text} onChange={(e) => updateTask(index, { schedule_text: e.target.value })} className={inputClass} placeholder="09:00 或 10:00, 16:00" />
                </div>
              </div>
              <div className="mt-3.5">
                <label htmlFor={`${uid}-${prefix}-instructions`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 动作说明 <span className="text-[var(--color-danger)]">*</span></label>
                <textarea id={`${uid}-${prefix}-instructions`} value={task.instructions} onChange={(e) => updateTask(index, { instructions: e.target.value })} className={textareaClass} placeholder="具体动作与做法（1–500字）" maxLength={500} />
              </div>
              <div className="mt-3.5 grid sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div>
                  <label htmlFor={`${uid}-${prefix}-freq`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 每日频次 <span className="text-[var(--color-danger)]">*</span></label>
                  <select id={`${uid}-${prefix}-freq`} value={task.frequency_per_day} onChange={(e) => updateTask(index, { frequency_per_day: Number(e.target.value) })} className={inputClass}>
                    <option value={1}>1 次 / 日</option>
                    <option value={2}>2 次 / 日</option>
                    <option value={3}>3 次 / 日</option>
                  </select>
                </div>
                <div>
                  <label htmlFor={`${uid}-${prefix}-duration`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 单次时长（分钟） <span className="text-[var(--color-danger)]">*</span></label>
                  <input id={`${uid}-${prefix}-duration`} type="number" min={1} max={120} value={task.duration_minutes} onChange={(e) => updateTask(index, { duration_minutes: Number(e.target.value) })} className={inputClass} />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={`${uid}-${prefix}-completion`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 完成标准 <span className="text-[var(--color-danger)]">*</span></label>
                  <input id={`${uid}-${prefix}-completion`} value={task.completion_criteria} onChange={(e) => updateTask(index, { completion_criteria: e.target.value })} className={inputClass} placeholder="如何算完成（1–200字）" maxLength={200} />
                </div>
              </div>
              <div className="mt-3.5 grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor={`${uid}-${prefix}-precautions`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 注意事项 <span className="text-[var(--color-danger)]">*</span></label>
                  <textarea id={`${uid}-${prefix}-precautions`} value={task.precautions} onChange={(e) => updateTask(index, { precautions: e.target.value })} className={textareaClass} placeholder="该任务的风险、禁忌与停止条件（1–300字）" maxLength={300} />
                </div>
                <div>
                  <label htmlFor={`${uid}-${prefix}-rationale`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 安排依据（人工草案可留空，保存时补默认）</label>
                  <textarea id={`${uid}-${prefix}-rationale`} value={task.rationale} onChange={(e) => updateTask(index, { rationale: e.target.value })} className={textareaClass} placeholder="为何安排此项；AI 草案会带出证据依据" maxLength={300} />
                </div>
              </div>
              <div className="mt-3.5 grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor={`${uid}-${prefix}-evidence`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">任务 {index + 1} 证据引用（逗号分隔，选填）</label>
                  <input id={`${uid}-${prefix}-evidence`} value={task.evidence_text} onChange={(e) => updateTask(index, { evidence_text: e.target.value })} className={inputClass} placeholder="如 assessment:1, reference_plan:2；人工草案可不填" />
                  <p className="mt-1 text-[10px] text-[var(--text-muted)]">AI 草案会引用当前评估/参考方案 ID；请勿手工编造引用，否则保存会被拒绝。</p>
                </div>
                <label className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3 cursor-pointer self-start mt-5">
                  <input type="checkbox" checked={task.needs_professional_supplement} onChange={(e) => updateTask(index, { needs_professional_supplement: e.target.checked })} className="mt-0.5 accent-[var(--color-primary)]" />
                  <span className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-primary)]">任务 {index + 1} 需医护补充</span>
                    <br />证据不足时勾选；提交与审核时仍由医护人工确认。
                  </span>
                </label>
              </div>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => setTasks((prev) => [...prev, blankTask()])}
          disabled={tasks.length >= 8 || saving}
          className="w-full h-11 rounded-2xl border border-dashed border-[var(--border-strong)] text-sm font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-light)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-1.5"
        >
          <Plus size={16} />
          添加任务（最多 8 项）
        </button>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="flex items-center justify-end gap-2.5">
        {onCancel && (
          <Button type="button" variant="ghost" size="md" onClick={onCancel} disabled={saving}>
            取消
          </Button>
        )}
        <Button type="submit" size="md" loading={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export default PlanForm;
