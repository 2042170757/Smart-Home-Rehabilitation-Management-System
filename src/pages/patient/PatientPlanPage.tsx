import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CalendarDays, CheckCircle2, ClipboardList, Clock, History, Info, ListChecks, Pencil, RefreshCw, ShieldAlert, Sparkles, Stethoscope } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/Modal';
import { FeedbackForm } from '../../components/feedback/FeedbackForm';
import { PlanStatusBadge } from '../../components/plans/PlanView';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDate } from '../../lib/display';
import { PLAN_SOURCE_LABELS } from '../../lib/plans';
import type { PatientPlanResponse } from '../../types/plans';
import type { Feedback, FeedbackState, FeedbackTag } from '../../types/feedback';

export function PatientPlanPage() {
  const [data, setData] = useState<PatientPlanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [feedbackTarget, setFeedbackTarget] = useState<PatientPlanResponse['today_instances'][number] | null>(null);
  const [feedbackMode, setFeedbackMode] = useState<'create' | 'correct'>('create');

  const refresh = async () => {
    setData(await patientApi.plan());
  };

  const submitFeedback = async (payload: { feedback_state: FeedbackState; tags: FeedbackTag[]; note: string; reporter?: 'self' | 'family'; reason?: string }) => {
    if (!feedbackTarget) return;
    let result;
    if (feedbackMode === 'correct') {
      const existing = feedbackTarget.feedback as Feedback;
      result = await patientApi.correctFeedback(existing.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reporter: payload.reporter || 'self',
        reason: payload.reason || '',
      });
    } else {
      result = await patientApi.createFeedback(feedbackTarget.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reporter: payload.reporter || 'self',
      });
    }
    setFeedbackTarget(null);
    setNotice(result.message + (result.followup_id ? ' 身体不适已进入医护高优共享待办，请留意医护联系；如症状加重请及时就医。' : ''));
    await refresh();
  };

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await patientApi.plan());
    } catch (err) {
      setError(errorMessage(err, '加载康复计划失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await patientApi.plan();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载康复计划失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="我的康复计划" subtitle="当前生效计划与今日任务" />
        <div className="space-y-4">
          <div className="h-40 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-56 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="我的康复计划" subtitle="当前生效计划与今日任务" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '暂时无法加载计划'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const { plan, today_instances: todayInstances, history, today } = data;

  return (
    <AppShell>
      <PageHeader
        title="我的康复计划"
        subtitle="这里显示医护审核通过、当前生效的康复计划与今日任务；未审核的草案不会显示。"
        actions={
          <Link to="/app/home" className="inline-flex items-center h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]">
            返回首页
          </Link>
        }
      />

      <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Info size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>计划由医护根据你的评估与参考方案制定并审核生效；如训练中出现不适，请立即停止并联系医护。请为每次任务填写执行反馈（已完成/部分完成/未完成）；提交后 24 小时内可更正，更正历史会保留。身体不适会立即进入医护高优跟进，但不会自动修改计划或给出诊断。</span>
      </div>
      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {!plan ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <ClipboardList size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">当前暂无生效的康复计划</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            医护会根据你的档案、评估与参考方案制定计划；计划须经审核通过后才会出现在这里，并生成每日任务。可以先去查看评估与参考方案。
          </p>
          <Link to="/app/clinical" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-[var(--color-primary)] hover:underline">
            查看评估与方案 →
          </Link>
        </Card>
      ) : (
        <div className="space-y-5">
          <Card variant="elevated" padding="lg" className="border-[var(--color-success-border)] bg-gradient-to-br from-[var(--ink-green-50)] via-white to-[var(--teal-50)]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--color-success-light)] text-[var(--color-success)]">
                <CheckCircle2 size={13} /> 当前生效计划
              </span>
              <PlanStatusBadge status={plan.status} />
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
                {plan.source === 'ai' ? <Sparkles size={12} /> : <Stethoscope size={12} />}
                {PLAN_SOURCE_LABELS[plan.source] || plan.source} · 已由医护审核
              </span>
              <span className="text-xs font-semibold text-[var(--text-muted)]">v{plan.version_no}</span>
            </div>
            <h2 className="mt-3 text-xl font-extrabold leading-snug text-[var(--text-primary)]">{plan.overall_goal}</h2>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1"><CalendarDays size={13} /> {plan.start_date} → {plan.end_date}</span>
              <span>复评日期：{plan.review_date}</span>
              {plan.effective_from && <span>生效日：{plan.effective_from}</span>}
            </div>
            {plan.change_summary && (
              <p className="mt-3 rounded-xl bg-white/70 px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">本版说明：</span>{plan.change_summary}
              </p>
            )}
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3.5 py-2.5">
              <ShieldAlert size={15} className="text-[var(--status-amber-700)] mt-0.5 shrink-0" />
              <div>
                <div className="text-[11px] font-semibold text-[var(--status-amber-700)]">通用注意事项 / 停止条件</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">{plan.precautions}</p>
              </div>
            </div>
            {plan.review_comment && (
              <p className="mt-2.5 text-[11px] text-[var(--text-muted)]">审核意见：{plan.review_comment}</p>
            )}
          </Card>

          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center">
                  <Clock size={16} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[var(--text-primary)]">今日任务</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">{formatDate(today)} · 共 {todayInstances.length} 项安排</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <Link to="/app/history" className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-primary)] hover:underline">
                  <History size={13} /> 查看执行记录与更正历史
                </Link>
              </div>
            </div>
            {todayInstances.length === 0 ? (
              <Card variant="subtle" padding="md">
                <p className="text-sm text-[var(--text-secondary)]">今天没有待执行的任务。请按计划休息或查看下一天的安排，如有疑问可联系医护。</p>
              </Card>
            ) : (
              <div className="space-y-3">
                {todayInstances.map((task) => (
                  <Card key={task.id} variant="default" padding="md">
                    <div className="flex flex-col sm:flex-row gap-3 sm:items-start sm:justify-between">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-16 shrink-0 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] px-2 py-2 text-center">
                          <div className="text-lg font-extrabold leading-none">{task.scheduled_time}</div>
                          <div className={`mt-1 text-[10px] font-semibold ${task.feedback ? '' : ''}`}>{task.feedback ? task.feedback.state_label : '待执行'}</div>
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-[var(--bg-subtle)] text-[var(--text-secondary)]">{task.task_code}</span>
                            <h3 className="text-sm font-bold text-[var(--text-primary)]">{task.task_name}</h3>
                            <span className="text-[11px] text-[var(--text-muted)]">约 {task.duration_minutes} 分钟</span>
                          </div>
                          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">{task.instructions}</p>
                          <div className="mt-2 grid sm:grid-cols-2 gap-2 text-[11px]">
                            <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2"><span className="text-[var(--text-muted)]">完成标准：</span>{task.completion_criteria}</div>
                            <div className="rounded-lg bg-[var(--status-amber-50)] px-2.5 py-2 text-[var(--status-amber-700)]"><span className="font-semibold">注意事项：</span>{task.precautions}</div>
                          </div>
                          {task.feedback ? (
                            <div className="mt-2.5 rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[11px]">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${task.feedback.feedback_state === 'completed' ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : task.feedback.feedback_state === 'partial' ? 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]' : 'bg-[var(--color-danger-light)] text-[var(--color-danger)]'}`}>
                                  {task.feedback.state_label}
                                </span>
                                <span className="text-[var(--text-muted)]">反馈人：{task.feedback.reporter_label}</span>
                                {task.feedback.tag_labels.length > 0 && <span className="text-[var(--text-secondary)]">原因：{task.feedback.tag_labels.join('、')}</span>}
                                <span className="text-[var(--text-muted)]">第 {task.feedback.revision_no} 版</span>
                                {task.feedback.can_correct && <span className="text-[var(--color-primary)]">24 小时内可更正</span>}
                              </div>
                              {task.feedback.note && <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">说明：{task.feedback.note}</p>}
                              {task.discomfort_followup_id != null && (
                                <p className="mt-1 font-semibold text-[var(--color-danger)]">身体不适已进入医护高优跟进（跟进 #{task.discomfort_followup_id}）；如症状加重请及时就医。</p>
                              )}
                            </div>
                          ) : null}
                          <div className="mt-2.5 flex flex-wrap items-center gap-2">
                            {!task.feedback && task.can_feedback && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFeedbackMode('create');
                                  setFeedbackTarget(task);
                                  setNotice('');
                                }}
                                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold hover:opacity-95"
                              >
                                <Pencil size={13} />
                                填写反馈
                              </button>
                            )}
                            {task.feedback && task.can_correct && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFeedbackMode('correct');
                                  setFeedbackTarget(task);
                                  setNotice('');
                                }}
                                aria-label={`更正反馈 ${task.task_code} ${task.scheduled_time}`}
                                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-xs font-semibold hover:bg-[var(--ink-green-100)]"
                              >
                                <Pencil size={13} />
                                更正反馈
                              </button>
                            )}
                            {!task.feedback && !task.can_feedback && <span className="text-[11px] text-[var(--text-muted)]">该任务当前不可填写反馈</span>}
                            {task.feedback && !task.can_correct && <span className="text-[11px] text-[var(--text-muted)]">已超过 24 小时更正时限；如需修改请联系医护更正。</span>}
                          </div>
                        </div>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-3 flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center">
                <ListChecks size={16} />
              </div>
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">本计划全部任务</h2>
                <p className="text-[11px] text-[var(--text-muted)]">共 {plan.tasks.length} 项 · 按每日频次与时间点执行</p>
              </div>
            </div>
            <div className="space-y-2.5">
              {plan.tasks.map((task, index) => (
                <Card key={task.task_code || index} variant="default" padding="md">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center justify-center min-w-9 h-7 px-2 rounded-lg bg-[var(--color-primary-light)] text-[var(--color-primary)] text-[11px] font-bold">{task.task_code || `T${String(index + 1).padStart(2, '0')}`}</span>
                    <span className="text-sm font-bold text-[var(--text-primary)]">{task.name}</span>
                    <span className="text-[11px] text-[var(--text-muted)]">每日 {task.frequency_per_day} 次 · {task.schedule_times.join(' / ')} · 每次 {task.duration_minutes} 分钟</span>
                  </div>
                  <div className="mt-2 grid sm:grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2"><span className="text-[var(--text-muted)]">动作说明：</span>{task.instructions}</div>
                    <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2"><span className="text-[var(--text-muted)]">完成标准：</span>{task.completion_criteria}</div>
                    <div className="rounded-lg bg-[var(--status-amber-50)] px-2.5 py-2 text-[var(--status-amber-700)]"><span className="font-semibold">注意事项：</span>{task.precautions}</div>
                    <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">安排依据：</span>{task.rationale || '—'}</div>
                  </div>
                </Card>
              ))}
            </div>
          </section>

          {history.length > 0 && (
            <section>
              <h2 className="mb-2 text-sm font-bold text-[var(--text-primary)]">历史计划版本</h2>
              <div className="space-y-2">
                {history.map((h) => (
                  <Card key={h.id} variant="subtle" padding="md">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-[var(--text-primary)]">v{h.version_no} · {h.overall_goal}</div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{h.start_date} → {h.end_date} · {h.task_count} 项任务 · 已被新版本取代</div>
                      </div>
                      <span className="text-[10px] text-[var(--text-muted)]">历史版本（只读，不执行）</span>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      <Modal
        open={feedbackTarget !== null}
        title={feedbackMode === 'correct' ? '更正任务反馈' : '填写任务反馈'}
        description={feedbackTarget ? `${feedbackTarget.task_name} · ${feedbackTarget.scheduled_date} ${feedbackTarget.scheduled_time}。请如实记录本次执行情况；没有填写反馈的任务不会被判定为“未完成”。` : ''}
        onClose={() => setFeedbackTarget(null)}
        widthClass="max-w-xl"
      >
        {feedbackTarget && (
          <FeedbackForm
            key={`${feedbackMode}-${feedbackTarget.id}-${feedbackTarget.feedback?.revision_no || 0}`}
            mode={feedbackMode}
            audience="patient"
            initial={feedbackTarget.feedback || null}
            onSubmit={submitFeedback}
            onCancel={() => setFeedbackTarget(null)}
          />
        )}
      </Modal>
    </AppShell>
  );
}

export default PatientPlanPage;
