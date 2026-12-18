import { ArrowRight, CalendarDays, CheckCircle2, FileText, Info, Layers, ShieldAlert, Sparkles } from 'lucide-react';
import { formatPlanValue, PLAN_STATUS_LABELS, PLAN_SOURCE_LABELS } from '../../lib/plans';
import type { PlanDetail, PlanDiff, PlanStatus } from '../../types/plans';

export function PlanStatusBadge({ status, className = '' }: { status: PlanStatus; className?: string }) {
  const cls =
    status === 'draft'
      ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
      : status === 'pending_review'
        ? 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
        : status === 'active'
          ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
          : status === 'rejected'
            ? 'bg-[var(--color-danger-light)] text-[var(--color-danger)]'
            : 'bg-[var(--color-info-light)] text-[var(--color-info)]';
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${cls} ${className}`}>{PLAN_STATUS_LABELS[status] || status}</span>;
}

export function PlanContentCard({ plan }: { plan: PlanDetail }) {
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-card)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
            {plan.source === 'ai' ? <Sparkles size={12} /> : <FileText size={12} />}
            {PLAN_SOURCE_LABELS[plan.source] || plan.source}
          </span>
          <PlanStatusBadge status={plan.status} />
          {plan.status === 'active' && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--color-success-light)] text-[var(--color-success)]">
              <CheckCircle2 size={12} /> 当前生效版本
            </span>
          )}
          <span className="text-[11px] text-[var(--text-muted)]">v{plan.version_no}</span>
        </div>
        <h3 className="mt-3 text-lg font-extrabold leading-snug text-[var(--text-primary)]">{plan.overall_goal}</h3>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1"><CalendarDays size={13} /> {plan.start_date} → {plan.end_date}</span>
          <span>复评日期：{plan.review_date}</span>
          {plan.effective_from && <span>实际生效日：{plan.effective_from}</span>}
        </div>
        {plan.change_summary && (
          <div className="mt-3 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)]">本版说明：</span>
            {plan.change_summary}
          </div>
        )}
        <div className="mt-3 rounded-xl border border-[var(--border-light)] bg-[var(--status-amber-50)] px-3.5 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--status-amber-700)]">
            <ShieldAlert size={13} /> 通用注意事项 / 停止条件
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">{plan.precautions}</p>
        </div>
        {plan.open_questions && plan.open_questions.length > 0 && (
          <div className="mt-3">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">待确认问题</div>
            <ul className="mt-1 space-y-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {plan.open_questions.map((q, i) => <li key={i}>· {q}</li>)}
            </ul>
          </div>
        )}
      </div>

      <div className="space-y-3">
        {plan.tasks.map((task, index) => (
          <div key={task.task_code || index} className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-card)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center justify-center min-w-9 h-7 px-2 rounded-lg bg-[var(--color-primary-light)] text-[var(--color-primary)] text-[11px] font-bold">{task.task_code || `T${String(index + 1).padStart(2, '0')}`}</span>
              <span className="text-sm font-bold text-[var(--text-primary)]">{task.name}</span>
              <span className="text-[11px] text-[var(--text-muted)]">每日 {task.frequency_per_day} 次 · {task.schedule_times.join(' / ')} · 每次 {task.duration_minutes} 分钟</span>
              {task.needs_professional_supplement && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--status-amber-100)] text-[var(--status-amber-700)]">需医护补充</span>
              )}
            </div>
            <div className="mt-2.5 grid sm:grid-cols-2 gap-2.5 text-xs">
              <Block label="动作说明" value={task.instructions} />
              <Block label="完成标准" value={task.completion_criteria} />
              <Block label="注意事项" value={task.precautions} />
              <Block label="安排依据" value={task.rationale || '—'} />
            </div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[var(--text-muted)]">
              <span>证据引用：{task.evidence_refs.length > 0 ? task.evidence_refs.join('、') : '无'}</span>
              {task.needs_professional_supplement && <span>已标记需医护补充依据</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlanDiffCard({ diff }: { diff: PlanDiff | null }) {
  if (!diff) {
    return (
      <div className="rounded-2xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-3 text-xs text-[var(--text-muted)]">
        <Info size={13} className="inline mr-1 align-[-1px]" />
        这是该患者的第一版，暂无上一版本可对比。
      </div>
    );
  }
  const hasTaskDiff = diff.added_tasks.length + diff.removed_tasks.length + diff.changed_tasks.length > 0;
  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-card)] p-4">
      <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]">
        <Layers size={15} className="text-[var(--color-primary)]" />
        与上一版本（v{diff.from.version_no}）的差异
        <ArrowRight size={13} className="text-[var(--text-muted)]" />
        <span className="text-xs font-semibold text-[var(--text-muted)]">v{diff.to.version_no}</span>
      </div>
      {diff.meta_changes.length === 0 && !hasTaskDiff ? (
        <p className="mt-2 text-xs text-[var(--text-muted)]">内容与上一版本一致（可能仅状态/审核信息变化）。</p>
      ) : (
        <div className="mt-3 space-y-3 text-xs">
          {diff.meta_changes.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">计划信息</div>
              <div className="mt-1.5 space-y-2">
                {diff.meta_changes.map((m) => (
                  <div key={m.field} className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2">
                    <div className="font-semibold text-[var(--text-primary)]">{m.label}</div>
                    <div className="mt-0.5 leading-relaxed text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">原：</span>{formatPlanValue(m.before)}</div>
                    <div className="leading-relaxed text-[var(--color-success)]"><span className="text-[var(--text-muted)]">新：</span>{formatPlanValue(m.after)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {hasTaskDiff && (
            <div>
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">任务变化</div>
              <div className="mt-1.5 space-y-1.5">
                {diff.added_tasks.map((t) => (
                  <div key={`a-${t.task_code}`} className="rounded-xl bg-[var(--color-success-light)] px-3 py-2 text-[var(--color-success)]">
                    ＋ 新增 {t.task_code} · {t.name}
                  </div>
                ))}
                {diff.removed_tasks.map((t) => (
                  <div key={`r-${t.task_code}`} className="rounded-xl bg-[var(--color-danger-light)] px-3 py-2 text-[var(--color-danger)]">
                    － 移除 {t.task_code} · {t.name}
                  </div>
                ))}
                {diff.changed_tasks.map((t) => (
                  <div key={`c-${t.task_code}`} className="rounded-xl bg-[var(--status-amber-50)] px-3 py-2">
                    <div className="font-semibold text-[var(--status-amber-700)]">✎ 修改 {t.task_code} · {t.name}</div>
                    <div className="mt-1 space-y-1">
                      {t.changes.map((c) => (
                        <div key={c.field} className="leading-relaxed text-[var(--text-secondary)]">
                          <span className="font-medium text-[var(--text-primary)]">{c.label}：</span>
                          <span className="text-[var(--text-muted)]">{formatPlanValue(c.before)}</span> → <span className="text-[var(--color-primary)]">{formatPlanValue(c.after)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {diff.unchanged_task_codes.length > 0 && (
            <div className="text-[11px] text-[var(--text-muted)]">未变更任务：{diff.unchanged_task_codes.join('、')}</div>
          )}
        </div>
      )}
    </div>
  );
}

function Block({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
      <div className="text-[10px] font-semibold text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{value}</div>
    </div>
  );
}
