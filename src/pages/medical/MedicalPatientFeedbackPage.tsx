import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Clock, HeartPulse, Pencil, RefreshCw, ShieldAlert } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/Modal';
import { FeedbackForm } from '../../components/feedback/FeedbackForm';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { Feedback, FeedbackHistoryItem, FeedbackHistoryResponse, FeedbackState, FeedbackTag, Followup } from '../../types/feedback';
import type { Patient } from '../../types/auth';

const STATE_STYLE: Record<string, string> = {
  completed: 'bg-[var(--color-success-light)] text-[var(--color-success)]',
  partial: 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]',
  not_completed: 'bg-[var(--color-danger-light)] text-[var(--color-danger)]',
};
const FOLLOWUP_STATUS: Record<string, string> = { open: '待处理', in_progress: '跟进中', resolved: '已解决' };

export function MedicalPatientFeedbackPage() {
  const params = useParams();
  const patientId = Number(params.patientId);
  const [history, setHistory] = useState<FeedbackHistoryResponse | null>(null);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState<FeedbackHistoryItem | null>(null);
  const [mode, setMode] = useState<'backfill' | 'correct'>('backfill');

  const loadAll = async () => {
    const [h, f] = await Promise.all([medicalApi.feedbackHistory(patientId, 14), medicalApi.followups({ patient_id: patientId, status: 'all', limit: 100 })]);
    setHistory(h);
    setFollowups(f.followups);
    if (h.patient) setPatient(h.patient);
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const [h, f, p] = await Promise.all([
          medicalApi.feedbackHistory(patientId, 14),
          medicalApi.followups({ patient_id: patientId, status: 'all', limit: 100 }),
          medicalApi.patient(patientId),
        ]);
        if (cancelled) return;
        setHistory(h);
        setFollowups(f.followups);
        setPatient(p.patient);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载执行反馈失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  const submit = async (payload: { feedback_state: FeedbackState; tags: FeedbackTag[]; note: string; reason?: string }) => {
    if (!target) return;
    let result;
    if (mode === 'correct') {
      const existing = target.feedback as Feedback;
      result = await medicalApi.correctFeedbackMedical(existing.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reason: payload.reason || '',
      });
    } else {
      result = await medicalApi.backfillFeedback(target.id, {
        feedback_state: payload.feedback_state,
        tags: payload.tags,
        note: payload.note,
        reason: payload.reason || '',
      });
    }
    setTarget(null);
    setNotice(result.message + (result.followup_id ? ` 已触发/关联不适高优跟进 #${result.followup_id}；不会自动修改训练计划。` : ''));
    await loadAll();
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="执行反馈与不适跟进" subtitle="查看患者任务反馈、更正历史与高优不适跟进" />
        <div className="space-y-4">
          <div className="h-32 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-64 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !history || !patient) {
    return (
      <AppShell>
        <PageHeader title="执行反馈与不适跟进" subtitle="查看患者任务反馈、更正历史与高优不适跟进" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '无法加载'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void loadAll()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const highFollowups = followups.filter((f) => f.priority === 'high' && (f.status === 'open' || f.status === 'in_progress'));
  const grouped = new Map<string, FeedbackHistoryItem[]>();
  for (const item of history.items) {
    const arr = grouped.get(item.scheduled_date) || [];
    arr.push(item);
    grouped.set(item.scheduled_date, arr);
  }

  return (
    <AppShell>
      <div className="mb-3">
        <Link to={`/workbench/patients/${patientId}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={14} /> 返回患者详情
        </Link>
      </div>
      <PageHeader
        title="执行反馈与不适跟进"
        subtitle={`${patient.name} · ${patient.patient_code} · 最近 14 天任务反馈、医护更正/补录与身体不适高优跟进；未填写反馈不判“未完成”。`}
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void loadAll()}>
            刷新
          </Button>
        }
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* 高优不适跟进 */}
      <Card variant="default" padding="lg" className={`mb-5 ${highFollowups.length > 0 ? 'border-[var(--color-danger-border)] bg-gradient-to-r from-[var(--color-danger-light)]/50 to-white' : ''}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
            <HeartPulse size={17} className={highFollowups.length > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--text-muted)]'} />
            身体不适高优跟进
            {highFollowups.length > 0 && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--color-danger-light)] text-[var(--color-danger)]">{highFollowups.length} 条待处理</span>}
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">T-01 · 立即进入共享待办，不受冷却抑制，不自动改计划</span>
        </div>
        {highFollowups.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--text-secondary)]">当前没有待处理的身体不适高优跟进。填写反馈时选择“身体不适”会立即在此出现。</p>
        ) : (
          <div className="mt-3 space-y-2.5">
            {highFollowups.map((f) => (
              <div key={f.id} className="rounded-2xl border border-[var(--color-danger-border)] bg-white/85 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--color-danger)] text-white">高优</span>
                  <span className="text-sm font-bold text-[var(--text-primary)]">{f.title}</span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--status-amber-100)] text-[var(--status-amber-700)]">{FOLLOWUP_STATUS[f.status] || f.status}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">跟进 #{f.id} · {f.trigger_code} · {formatDateTime(f.created_at)}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">{f.reason}</p>
                <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-[var(--text-muted)]">
                  {typeof f.evidence?.task_name === 'string' && <span>任务：{f.evidence.task_name}（{String(f.evidence.scheduled_date || '')} {String(f.evidence.scheduled_time || '')}）</span>}
                  {typeof f.evidence?.feedback_state === 'string' && <span>反馈：{f.evidence.feedback_state}</span>}
                  {f.adjust_count === 0 && <span>尚未做提醒调整（同一跟进最多 1 次）</span>}
                </div>
                <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--status-amber-700)]">
                  <ShieldAlert size={13} className="mt-0.5 shrink-0" />
                  高优不适不自动修改训练计划或给出诊断；请人工优先查看反馈与备注，必要时联系患者并决定后续处理。跟进状态机与消息将在后续切片完善。
                </p>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* 执行记录 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[var(--text-primary)]">任务反馈记录</h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">最近 14 天 · 医护可补录缺失反馈，或更正已有反馈（必须填写原因）；每次操作保留历史版本并写审计。</p>
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">当前患者反馈 {history.items.filter((i) => i.feedback).length} / {history.items.length} 条任务</span>
      </div>

      {history.items.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <Clock size={26} />
          </div>
          <h3 className="mt-3 text-base font-bold text-[var(--text-primary)]">最近 14 天暂无任务记录</h3>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">计划生效并生成任务实例后，可在这里查看患者反馈与进行补录/更正。</p>
        </Card>
      ) : (
        <div className="space-y-5">
          {Array.from(grouped.entries()).map(([date, items]) => (
            <section key={date}>
              <h3 className="mb-2 text-sm font-bold text-[var(--text-primary)]">{date}{date === history.today ? ' · 今天' : ''}</h3>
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
                            {fb?.source === 'medical_backfill' && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">医护补录</span>}
                            {item.discomfort_followup_id != null && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-danger-light)] text-[var(--color-danger)]">不适高优跟进 #{item.discomfort_followup_id}</span>}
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
                              {fb.last_correction_reason && <p className="mt-1 text-[11px] text-[var(--text-muted)]">最近更正原因：{fb.last_correction_reason}</p>}
                              {fb.revisions && fb.revisions.length > 1 && (
                                <details className="mt-2 rounded-lg border border-[var(--border-light)] bg-white/70 px-3 py-2">
                                  <summary className="cursor-pointer text-[11px] font-semibold text-[var(--text-secondary)]">查看反馈修订历史（{fb.revisions.length} 版）</summary>
                                  <div className="mt-2 space-y-1.5">
                                    {fb.revisions.map((r) => (
                                      <div key={r.id} className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                        <span className="font-semibold text-[var(--text-primary)]">第 {r.revision_no} 版 · {r.state_label}</span>
                                        <span className="text-[var(--text-muted)]"> · {r.change_type === 'correct' ? '更正' : r.change_type === 'backfill' ? '医护补录' : '首次提交'} · {r.changed_by_name} · {formatDateTime(r.created_at)}</span>
                                        {r.note && <div>说明：{r.note}</div>}
                                        {r.reason && <div className="text-[var(--text-muted)]">原因：{r.reason}</div>}
                                      </div>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </div>
                          ) : (
                            <p className="mt-1.5 text-xs text-[var(--text-muted)]">患者未填写反馈；未填写不会自动判为未完成。医护可电话/当面随访后补录，并填写补录原因。</p>
                          )}
                        </div>
                        <div className="shrink-0">
                          {!fb && item.can_feedback && (
                            <button
                              type="button"
                              onClick={() => {
                                setMode('backfill');
                                setTarget(item);
                                setNotice('');
                              }}
                              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold hover:opacity-95"
                            >
                              <Pencil size={13} /> 医护补录
                            </button>
                          )}
                          {fb && (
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
        title={mode === 'correct' ? '更正任务反馈' : '医护补录反馈'}
        description={target ? `${target.task_name} · ${target.scheduled_date} ${target.scheduled_time}。补录/更正必须填原因；原反馈版本保留；不会自动修改训练计划。` : ''}
        onClose={() => setTarget(null)}
        widthClass="max-w-xl"
      >
        {target && (
          <FeedbackForm
            key={`${mode}-${target.id}-${target.feedback?.revision_no || 0}`}
            mode={mode}
            audience="medical"
            initial={target.feedback || null}
            onSubmit={submit}
            onCancel={() => setTarget(null)}
          />
        )}
      </Modal>
    </AppShell>
  );
}

export default MedicalPatientFeedbackPage;
