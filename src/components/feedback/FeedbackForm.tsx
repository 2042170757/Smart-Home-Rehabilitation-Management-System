import { useId, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, CircleDashed, CircleX } from 'lucide-react';
import { Button } from '../ui/Button';
import { errorMessage } from '../../services/http';
import type { Feedback } from '../../types/feedback';
import { FEEDBACK_STATE_LABELS, FEEDBACK_TAG_LABELS, type FeedbackState, type FeedbackTag } from '../../types/feedback';

const inputClass =
  'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]';
const textareaClass =
  'w-full min-h-[84px] rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] leading-relaxed';

const STATES: Array<{ value: FeedbackState; desc: string; icon: typeof CheckCircle2; tone: string }> = [
  { value: 'completed', desc: '按计划完成全部动作', icon: CheckCircle2, tone: 'text-[var(--color-success)]' },
  { value: 'partial', desc: '完成了一部分，或中途停止', icon: CircleDashed, tone: 'text-[var(--status-amber-700)]' },
  { value: 'not_completed', desc: '本次没有完成，原因可多选', icon: CircleX, tone: 'text-[var(--color-danger)]' },
];
const TAGS: FeedbackTag[] = ['forgot', 'unclear', 'time_unsuitable', 'discomfort', 'other'];

export type FeedbackFormMode = 'create' | 'correct' | 'backfill';

interface FeedbackFormProps {
  mode: FeedbackFormMode;
  audience: 'patient' | 'medical';
  initial?: Feedback | null;
  onSubmit: (payload: {
    feedback_state: FeedbackState;
    tags: FeedbackTag[];
    note: string;
    reporter?: 'self' | 'family';
    reason?: string;
  }) => Promise<void>;
  onCancel: () => void;
}

export function FeedbackForm({ mode, audience, initial, onSubmit, onCancel }: FeedbackFormProps) {
  const uid = useId();
  const [state, setState] = useState<FeedbackState>(initial?.feedback_state || 'completed');
  const [tags, setTags] = useState<FeedbackTag[]>(initial?.tags || []);
  const [note, setNote] = useState(initial?.note || '');
  const [reporter, setReporter] = useState<'self' | 'family'>(initial?.reporter === 'family' ? 'family' : 'self');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const needsReason = mode !== 'create';
  const reasonLabel = mode === 'backfill' ? '补录原因' : '更正原因';

  const toggleTag = (tag: FeedbackTag) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (tags.includes('discomfort') && !note.trim()) {
      setError('选择“身体不适”时必须填写具体不适情况，便于医护优先跟进');
      return;
    }
    if (needsReason && !reason.trim()) {
      setError(`${reasonLabel}不能为空`);
      return;
    }
    setSaving(true);
    try {
      const payload: {
        feedback_state: FeedbackState;
        tags: FeedbackTag[];
        note: string;
        reporter?: 'self' | 'family';
        reason?: string;
      } = { feedback_state: state, tags, note: note.trim() };
      if (audience === 'patient') payload.reporter = reporter;
      if (needsReason) payload.reason = reason.trim();
      await onSubmit(payload);
    } catch (err) {
      setError(errorMessage(err, '保存反馈失败，请重试'));
    } finally {
      setSaving(false);
    }
  };

  const submitLabel = mode === 'create' ? '提交反馈' : mode === 'backfill' ? '保存补录' : '保存更正';

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div>
        <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">本次执行情况 <span className="text-[var(--color-danger)]">*</span></div>
        <div className="grid sm:grid-cols-3 gap-2.5" role="radiogroup" aria-label="本次执行情况">
          {STATES.map(({ value, desc, icon: Icon, tone }) => {
            const active = state === value;
            return (
              <label
                key={value}
                className={`flex items-start gap-2.5 rounded-xl border px-3 py-3 cursor-pointer transition-colors ${
                  active ? 'border-[var(--color-primary)] bg-[var(--color-primary-light)]' : 'border-[var(--border-default)] bg-white hover:bg-[var(--bg-hover)]'
                }`}
              >
                <input type="radio" name={`${uid}-state`} value={value} checked={active} onChange={() => setState(value)} className="mt-0.5 accent-[var(--color-primary)]" />
                <span>
                  <span className={`flex items-center gap-1.5 text-sm font-bold ${active ? 'text-[var(--color-primary)]' : 'text-[var(--text-primary)]'}`}>
                    <Icon size={15} className={tone} />
                    {FEEDBACK_STATE_LABELS[value]}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--text-muted)]">{desc}</span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">如需说明，可多选原因（选填；选择“身体不适”会立即进入医护高优跟进）</div>
        <div className="flex flex-wrap gap-2">
          {TAGS.map((tag) => {
            const active = tags.includes(tag);
            return (
              <label
                key={tag}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                  active
                    ? tag === 'discomfort'
                      ? 'border-[var(--color-danger)] bg-[var(--color-danger-light)] text-[var(--color-danger)]'
                      : 'border-[var(--color-primary)] bg-[var(--color-primary-light)] text-[var(--color-primary)]'
                    : 'border-[var(--border-default)] bg-white text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <input type="checkbox" checked={active} onChange={() => toggleTag(tag)} className="accent-[var(--color-primary)]" />
                {FEEDBACK_TAG_LABELS[tag]}
              </label>
            );
          })}
        </div>
        {tags.includes('discomfort') && (
          <p className="mt-2 rounded-xl bg-[var(--status-amber-50)] px-3 py-2 text-[11px] leading-relaxed text-[var(--status-amber-700)]">
            如出现明显胸痛、呼吸困难、晕厥、剧烈疼痛或跌倒等情况，请立即停止活动并联系医护或拨打急救电话；本页面不会自动修改训练计划或给出诊断。
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${uid}-note`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          补充说明（选择“身体不适”时必填；最多 500 字）
        </label>
        <textarea id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} className={textareaClass} placeholder="例如：完成了哪些动作、哪里不适、持续多久、是否已停止并联系医护；或忘记/不理解的具体环节" maxLength={500} />
        <div className="mt-1 text-right text-[10px] text-[var(--text-muted)]">{note.length}/500</div>
      </div>

      {audience === 'patient' && (
        <div>
          <label htmlFor={`${uid}-reporter`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">反馈人</label>
          <select id={`${uid}-reporter`} value={reporter} onChange={(e) => setReporter(e.target.value as 'self' | 'family')} className={inputClass}>
            <option value="self">患者本人</option>
            <option value="family">家属代填</option>
          </select>
        </div>
      )}

      {needsReason && (
        <div>
          <label htmlFor={`${uid}-reason`} className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            {reasonLabel} <span className="text-[var(--color-danger)]">*</span>
          </label>
          <textarea id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} className={textareaClass} placeholder={mode === 'backfill' ? '例如：电话随访补录、家属口头反馈后由医护代录' : '说明为什么需要更正；更正前后的内容与原因都会写入记录'} maxLength={200} />
          <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)]">
            {audience === 'patient' ? '患者端仅可在提交后 24 小时内更正；超时请联系医护。' : '医护更正不受 24 小时限制，但必须填写原因。'} 历史版本会保留，不会覆盖删除。
          </p>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2.5 pt-1">
        <Button type="button" variant="ghost" size="md" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button type="submit" size="md" loading={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export default FeedbackForm;
