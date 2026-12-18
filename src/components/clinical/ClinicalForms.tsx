import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from '../ui/Button';
import { errorMessage } from '../../services/http';
import type { Assessment, AssessmentPayload, ReferencePlan, ReferencePlanPayload } from '../../types/auth';

const inputClass =
  'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';
const textareaClass =
  'w-full min-h-[84px] rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors leading-relaxed';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function toLocalDateTimeInput(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  const valid = Number.isNaN(date.getTime()) ? new Date() : date;
  return `${valid.getFullYear()}-${pad(valid.getMonth() + 1)}-${pad(valid.getDate())}T${pad(valid.getHours())}:${pad(valid.getMinutes())}`;
}

function RequiredLabel({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
      {children} <span className="text-[var(--color-danger)]">*</span>
    </label>
  );
}

interface AssessmentFormProps {
  initial?: Assessment | null;
  onSubmit: (payload: AssessmentPayload & { correction_reason?: string }) => Promise<void>;
  onCancel: () => void;
}

export function AssessmentForm({ initial, onSubmit, onCancel }: AssessmentFormProps) {
  const uid = useId();
  const [assessedAt, setAssessedAt] = useState(toLocalDateTimeInput(initial?.assessed_at));
  const [source, setSource] = useState(initial?.source || '门诊评估');
  const [healthSummary, setHealthSummary] = useState(initial?.health_summary || '');
  const [functionalStatus, setFunctionalStatus] = useState(initial?.functional_status || '');
  const [rehabGoals, setRehabGoals] = useState(initial?.rehab_goals || '');
  const [precautions, setPrecautions] = useState(initial?.precautions || '');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const correcting = Boolean(initial);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!assessedAt) return setError('请填写评估时间');
    if (!source.trim()) return setError('请填写评估来源');
    if (!healthSummary.trim()) return setError('请填写健康概况');
    if (!functionalStatus.trim()) return setError('请填写功能与活动情况');
    if (!rehabGoals.trim()) return setError('请填写康复目标');
    if (!precautions.trim()) return setError('请填写禁忌/注意事项；没有请填写“无”');
    if (correcting && !reason.trim()) return setError('更正必须填写原因');
    setSaving(true);
    try {
      const payload: AssessmentPayload & { correction_reason?: string } = {
        assessed_at: new Date(assessedAt).toISOString(),
        source: source.trim(),
        health_summary: healthSummary.trim(),
        functional_status: functionalStatus.trim(),
        rehab_goals: rehabGoals.trim(),
        precautions: precautions.trim(),
        notes: notes.trim(),
      };
      if (correcting) payload.correction_reason = reason.trim();
      await onSubmit(payload);
    } catch (err) {
      setError(errorMessage(err, '保存评估失败，请检查填写内容'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <RequiredLabel htmlFor={`${uid}-time`}>评估时间</RequiredLabel>
          <input id={`${uid}-time`} type="datetime-local" value={assessedAt} onChange={(e) => setAssessedAt(e.target.value)} className={inputClass} />
        </div>
        <div>
          <RequiredLabel htmlFor={`${uid}-source`}>评估来源</RequiredLabel>
          <input id={`${uid}-source`} value={source} onChange={(e) => setSource(e.target.value)} className={inputClass} placeholder="如：门诊评估 / 居家复评" maxLength={50} />
        </div>
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-health`}>健康概况</RequiredLabel>
        <textarea id={`${uid}-health`} value={healthSummary} onChange={(e) => setHealthSummary(e.target.value)} className={textareaClass} placeholder="当前健康情况、主要问题与背景（合成演示请用虚构信息）" maxLength={1000} />
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-function`}>功能与活动情况</RequiredLabel>
        <textarea id={`${uid}-function`} value={functionalStatus} onChange={(e) => setFunctionalStatus(e.target.value)} className={textareaClass} placeholder="活动能力、功能受限、日常生活表现等" maxLength={1000} />
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-goals`}>康复目标</RequiredLabel>
        <textarea id={`${uid}-goals`} value={rehabGoals} onChange={(e) => setRehabGoals(e.target.value)} className={textareaClass} placeholder="本阶段可评估、可执行的康复目标" maxLength={1000} />
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-precautions`}>禁忌 / 注意事项</RequiredLabel>
        <textarea id={`${uid}-precautions`} value={precautions} onChange={(e) => setPrecautions(e.target.value)} className={textareaClass} placeholder="训练时的风险、禁忌与停止条件；没有请填写“无”" maxLength={500} />
      </div>
      <div>
        <label htmlFor={`${uid}-notes`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          补充备注（选填）
        </label>
        <textarea id={`${uid}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className={textareaClass} placeholder="供后续计划参考的补充说明" maxLength={1000} />
      </div>
      {correcting && (
        <div>
          <RequiredLabel htmlFor={`${uid}-reason`}>更正原因</RequiredLabel>
          <textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} className={textareaClass} placeholder="说明为什么需要更正；原评估版本会保留为历史" maxLength={200} />
        </div>
      )}
      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3 py-2.5 text-sm text-[var(--color-danger)]">
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="flex items-center justify-end gap-2.5 pt-1">
        <Button type="button" variant="ghost" size="md" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button type="submit" size="md" loading={saving}>
          {correcting ? '保存更正' : '保存评估'}
        </Button>
      </div>
    </form>
  );
}

interface ReferencePlanFormProps {
  initial?: ReferencePlan | null;
  onSubmit: (payload: ReferencePlanPayload & { correction_reason?: string }) => Promise<void>;
  onCancel: () => void;
}

export function ReferencePlanForm({ initial, onSubmit, onCancel }: ReferencePlanFormProps) {
  const uid = useId();
  const [title, setTitle] = useState(initial?.title || '');
  const [source, setSource] = useState(initial?.source || '');
  const [targetGoals, setTargetGoals] = useState(initial?.target_goals || '');
  const [activities, setActivities] = useState(initial?.activities || '');
  const [frequency, setFrequency] = useState(initial?.frequency || '');
  const [duration, setDuration] = useState(initial?.duration || '');
  const [intensity, setIntensity] = useState(initial?.intensity || '');
  const [precautions, setPrecautions] = useState(initial?.precautions || '');
  const [attachmentName, setAttachmentName] = useState(initial?.attachment_name || '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const correcting = Boolean(initial);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const checks: Array<[string, string, string]> = [
      [title, '请填写参考方案标题', '参考方案标题'],
      [source, '请填写方案来源', '方案来源'],
      [targetGoals, '请填写适用目标', '适用目标'],
      [activities, '请填写建议活动', '建议活动'],
      [frequency, '请填写建议频次', '建议频次'],
      [duration, '请填写建议时长', '建议时长'],
      [intensity, '请填写建议强度', '建议强度'],
      [precautions, '请填写注意事项', '注意事项'],
    ];
    for (const [value, message] of checks) {
      if (!value.trim()) return setError(message);
    }
    if (correcting && !reason.trim()) return setError('更正必须填写原因');
    setSaving(true);
    try {
      const payload: ReferencePlanPayload & { correction_reason?: string } = {
        title: title.trim(),
        source: source.trim(),
        target_goals: targetGoals.trim(),
        activities: activities.trim(),
        frequency: frequency.trim(),
        duration: duration.trim(),
        intensity: intensity.trim(),
        precautions: precautions.trim(),
        attachment_name: attachmentName.trim() || null,
      };
      if (correcting) payload.correction_reason = reason.trim();
      await onSubmit(payload);
    } catch (err) {
      setError(errorMessage(err, '保存参考方案失败，请检查填写内容'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <RequiredLabel htmlFor={`${uid}-title`}>参考方案标题</RequiredLabel>
          <input id={`${uid}-title`} value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} placeholder="如：脑卒中后居家功能训练参考方案" maxLength={80} />
        </div>
        <div>
          <RequiredLabel htmlFor={`${uid}-source`}>方案来源</RequiredLabel>
          <input id={`${uid}-source`} value={source} onChange={(e) => setSource(e.target.value)} className={inputClass} placeholder="如：康复医学科参考方案 / 专业协会指南" maxLength={80} />
        </div>
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-goals`}>适用目标</RequiredLabel>
        <textarea id={`${uid}-goals`} value={targetGoals} onChange={(e) => setTargetGoals(e.target.value)} className={textareaClass} placeholder="参考方案希望支持的目标" maxLength={1000} />
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-activities`}>建议活动</RequiredLabel>
        <textarea id={`${uid}-activities`} value={activities} onChange={(e) => setActivities(e.target.value)} className={textareaClass} placeholder="参考的活动内容；参考方案不直接成为执行计划" maxLength={2000} />
      </div>
      <div className="grid sm:grid-cols-3 gap-4">
        <div>
          <RequiredLabel htmlFor={`${uid}-frequency`}>建议频次</RequiredLabel>
          <input id={`${uid}-frequency`} value={frequency} onChange={(e) => setFrequency(e.target.value)} className={inputClass} placeholder="如：每日 1 次，每周 5 天" maxLength={100} />
        </div>
        <div>
          <RequiredLabel htmlFor={`${uid}-duration`}>建议时长</RequiredLabel>
          <input id={`${uid}-duration`} value={duration} onChange={(e) => setDuration(e.target.value)} className={inputClass} placeholder="如：每次 20 分钟" maxLength={100} />
        </div>
        <div>
          <RequiredLabel htmlFor={`${uid}-intensity`}>建议强度</RequiredLabel>
          <input id={`${uid}-intensity`} value={intensity} onChange={(e) => setIntensity(e.target.value)} className={inputClass} placeholder="如：低至中等强度" maxLength={100} />
        </div>
      </div>
      <div>
        <RequiredLabel htmlFor={`${uid}-precautions`}>注意事项</RequiredLabel>
        <textarea id={`${uid}-precautions`} value={precautions} onChange={(e) => setPrecautions(e.target.value)} className={textareaClass} placeholder="参考方案中的风险、禁忌与停止条件" maxLength={500} />
      </div>
      <div>
        <label htmlFor={`${uid}-attachment`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          附件名称（选填，仅登记名称，不上传文件）
        </label>
        <input id={`${uid}-attachment`} value={attachmentName} onChange={(e) => setAttachmentName(e.target.value)} className={inputClass} placeholder="如：参考方案摘要.pdf" maxLength={120} />
      </div>
      {correcting && (
        <div>
          <RequiredLabel htmlFor={`${uid}-reason`}>更正原因</RequiredLabel>
          <textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} className={textareaClass} placeholder="说明为什么需要更正；原版本会保留为历史" maxLength={200} />
        </div>
      )}
      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3 py-2.5 text-sm text-[var(--color-danger)]">
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="flex items-center justify-end gap-2.5 pt-1">
        <Button type="button" variant="ghost" size="md" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button type="submit" size="md" loading={saving}>
          {correcting ? '保存更正' : '保存参考方案'}
        </Button>
      </div>
    </form>
  );
}
