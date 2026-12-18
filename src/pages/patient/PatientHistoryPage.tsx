import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Clock, History, Pencil, RefreshCw } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/Modal';
import { FeedbackForm } from '../../components/feedback/FeedbackForm';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { Feedback, FeedbackHistoryItem, FeedbackHistoryResponse, FeedbackState, FeedbackTag } from '../../types/feedback';

const STATE_STYLE: Record<string, string> = {
  completed: 'bg-[var(--color-success-light)] text-[var(--color-success)]',
  partial: 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]',
  not_completed: 'bg-[var(--color-danger-light)] text-[var(--color-danger)]',
};

export function PatientHistoryPage() {
  const [data, setData] = useState<FeedbackHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<FeedbackHistoryItem | null>(null);
  const [mode, setMode] = useState<'create' | 'correct'>('create');

  const load = async () => {
    setData(await patientApi.history(14));
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await patientApi.history(14);
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载执行记录失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (payload: { feedback_state: FeedbackState; tags: FeedbackTag[]; note: string; reporter?: 'self' | 'family'; reason?: string }) => {
    if (!target) return;
    let result;
    if (mode === 'correct') {
      const existing = target.feedback as Feedback;
      result = await patientApi.correctFeedback(existing.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reporter: payload.reporter || 'self',
        reason: payload.reason || '',
      });
    } else {
      result = await patientApi.createFeedback(target.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reporter: payload.reporter || 'self',
      });
    }
    setTarget(null);
    setNotice(result.message + (result.followup_id ? ' 身体不适已进入医护高优共享待办，请留意医护联系；如症状加重请及时就医。' : ''));
    await load();
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="执行记录" subtitle="最近 14 天的任务与反馈回放" />
        <div className="space-y-4">
          <div className="h-28 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-56 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="执行记录" subtitle="最近 14 天的任务与反馈回放" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '暂时无法加载'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const grouped = new Map<string, FeedbackHistoryItem[]>();
  for (const item of data.items) {
    const arr = grouped.get(item.scheduled_date) || [];
    arr.push(item);
    grouped.set(item.scheduled_date, arr);
  }

  return (
    <AppShell>
      <PageHeader
        title="执行记录"
        subtitle={`最近 14 天（${data.from_date} → ${data.to_date}）任务与反馈回放；保留更正记录，未填写反馈不判为未完成。`}
        actions={
          <Link to="/app/plan" className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]">
            <ArrowLeft size={14} />
            返回康复计划
          </Link>
        }
      />
      <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <History size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>{data.notice} 患者端可在提交后 24 小时内更正自己的反馈；超时或医护补录的记录请联系医护更正。</span>
      </div>
      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {data.items.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <Clock size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">最近 14 天暂无可回放的任务</h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">计划审核生效并生成任务后，可在这里查看任务与反馈记录。</p>
        </Card>
      ) : (
        <div className="space-y-5">
          {Array.from(grouped.entries()).map(([date, items]) => (
            <section key={date}>
              <h2 className="mb-2 text-sm font-bold text-[var(--text-primary)]">{date}{date === data.today ? ' · 今天' : ''}</h2>
              <div className="space-y-2.5">
                {items.map((item) => {
                  const fb = item.feedback;
                  return (
                    <Card key={item.id} variant="default" padding="md" className={item.discomfort_followup_id != null ? 'border-[var(--color-danger-border)]' : ''}>
                      <div className="flex flex-col sm:flex-row gap-3 sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-[var(--bg-subtle)] text-[var(--text-secondary)]">{item.scheduled_time}</span>
                            <span className="inline-flex items-center justify-center min-w-8 h-6 px-1.5 rounded-md text-[10px] font-bold bg-[var(--color-primary-light)] text-[var(--color-primary)]">{item.task_code}</span>
                            <span className="text-sm font-bold text-[var(--text-primary)]">{item.task_name}</span>
                            {fb ? (
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${STATE_STYLE[fb.feedback_state] || ''}`}>{fb.state_label}</span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-muted)]">未填写反馈</span>
                            )}
                            <span className="text-[10px] text-[var(--text-muted)]">计划 v{item.plan_version_no ?? '—'}</span>
                          </div>
                          {fb ? (
                            <div className="mt-2 text-xs leading-relaxed">
                              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)]">
                                <span>反馈人：{fb.reporter_label}{fb.reporter_name ? `（${fb.reporter_name}）` : ''}</span>
                                <span>提交：{formatDateTime(fb.created_at)}</span>
                                <span>当前第 {fb.revision_no} 版</span>
                                {fb.corrected_at && <span>最近更正：{formatDateTime(fb.corrected_at)}</span>}
                              </div>
                              {fb.tag_labels.length > 0 && <div className="mt-1 text-[var(--text-secondary)]">原因标签：{fb.tag_labels.join('、')}</div>}
                              {fb.note && <p className="mt-1 rounded-lg bg-[var(--bg-subtle)] px-2.5 py-2 text-[var(--text-secondary)] whitespace-pre-wrap">说明：{fb.note}</p>}
                              {item.discomfort_followup_id != null && <p className="mt-1.5 text-[11px] font-semibold text-[var(--color-danger)]">身体不适已进入医护高优跟进（跟进 #{item.discomfort_followup_id}）；如症状加重请及时就医。</p>}
                              {fb.revisions && fb.revisions.length > 1 && (
                                <details className="mt-2 rounded-lg border border-[var(--border-light)] bg-white/70 px-3 py-2">
                                  <summary className="cursor-pointer text-[11px] font-semibold text-[var(--text-secondary)]">查看更正历史（{fb.revisions.length} 版）</summary>
                                  <div className="mt-2 space-y-1.5">
                                    {fb.revisions.map((r) => (
                                      <div key={r.id} className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        <span className="font-semibold text-[var(--text-primary)]">第 {r.revision_no} 版 · {r.state_label}</span>
                                        <span className="text-[var(--text-muted)]"> · {r.change_type === 'correct' ? '更正' : r.change_type === 'backfill' ? '医护补录' : '首次提交'} · {r.changed_by_name} · {formatDateTime(r.created_at)}</span>
                                        {r.note && <div>说明：{r.note}</div>}
                                        {r.tags.length > 0 && <div>标签：{r.tag_labels.join('、')}</div>}
                                        {r.reason && <div className="text-[var(--text-muted)]">原因：{r.reason}</div>}
                                      </div>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </div>
                          ) : (
                            <p className="mt-1.5 text-xs text-[var(--text-muted)]">没有填写反馈不代表未完成；如已执行可补填，或等待医护核实。</p>
                          )}
                        </div>
                        <div className="flex flex-row sm:flex-col items-start gap-2 shrink-0">
                          {!fb && item.can_feedback && (
                            <button
                              type="button"
                              onClick={() => {
                                setMode('create');
                                setTarget(item);
                                setNotice('');
                              }}
                              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold hover:opacity-95"
                            >
                              <Pencil size={13} /> 填写反馈
                            </button>
                          )}
                          {fb && item.can_correct && (
                            <button
                              type="button"
                              onClick={() => {
                                setMode('correct');
                                setTarget(item);
                                setNotice('');
                              }}
                              aria-label={`更正反馈 ${item.task_code} ${item.scheduled_time}`}
                              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-xs font-semibold hover:bg-[var(--ink-green-100)]"
                            >
                              <Pencil size={13} /> 更正反馈
                            </button>
                          )}
                          {fb && !item.can_correct && <span className="text-[10px] text-[var(--text-muted)]">{fb.source === 'medical_backfill' ? '医护补录，需联系医护更正' : '已超 24 小时更正时限'}</span>}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <Modal
        open={target !== null}
        title={mode === 'correct' ? '更正任务反馈' : '补填任务反馈'}
        description={target ? `${target.task_name} · ${target.scheduled_date} ${target.scheduled_time}` : ''}
        onClose={() => setTarget(null)}
        widthClass="max-w-xl"
      >
        {target && (
          <FeedbackForm
            key={`${mode}-${target.id}-${target.feedback?.revision_no || 0}`}
            mode={mode}
            audience="patient"
            initial={target.feedback || null}
            onSubmit={submit}
            onCancel={() => setTarget(null)}
          />
        )}
      </Modal>
    </AppShell>
  );
}

export default PatientHistoryPage;
