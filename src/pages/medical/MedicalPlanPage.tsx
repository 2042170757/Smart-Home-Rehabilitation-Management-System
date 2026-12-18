import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Clock, FilePlus2, RefreshCw, Send, ShieldCheck, ThumbsDown, ThumbsUp } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { PlanForm } from '../../components/plans/PlanForm';
import { PlanContentCard, PlanDiffCard, PlanStatusBadge } from '../../components/plans/PlanView';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { Patient } from '../../types/auth';
import type { PlanContentPayload, PlanDetail } from '../../types/plans';

const sectionHint =
  'rounded-2xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]';

export function MedicalPlanPage() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const planIdParam = params.planId;
  const patientIdParam = params.patientId;
  const planId = planIdParam ? Number(planIdParam) : null;
  const isNew = planId === null;
  const initialNotice = (location.state as { notice?: string } | null)?.notice || '';

  const [plan, setPlan] = useState<PlanDetail | null>(null);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [patientId, setPatientId] = useState<number | null>(patientIdParam ? Number(patientIdParam) : null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(initialNotice);
  const [editing, setEditing] = useState(isNew);
  const [busy, setBusy] = useState<'submit' | 'approve' | 'reject' | null>(null);
  const [actionError, setActionError] = useState('');
  const [comment, setComment] = useState('');
  const [confirmSelf, setConfirmSelf] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      if (planId !== null) {
        const result = await medicalApi.plan(planId);
        setPlan(result.plan);
        setPatientId(result.plan.patient_id);
        setPatient((await medicalApi.patient(result.plan.patient_id)).patient);
      } else if (patientIdParam) {
        setPatient((await medicalApi.patient(Number(patientIdParam))).patient);
      }
    } catch (err) {
      setError(errorMessage(err, '加载计划失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        if (planId !== null) {
          const result = await medicalApi.plan(planId);
          const p = (await medicalApi.patient(result.plan.patient_id)).patient;
          if (cancelled) return;
          setPlan(result.plan);
          setPatientId(result.plan.patient_id);
          setPatient(p);
        } else if (patientIdParam) {
          const p = (await medicalApi.patient(Number(patientIdParam))).patient;
          if (!cancelled) setPatient(p);
        } else {
          if (!cancelled) setError('缺少患者或计划编号');
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载计划失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [planId, patientIdParam]);

  const handleCreate = async (payload: PlanContentPayload) => {
    if (patientId == null) throw new Error('缺少患者编号');
    const result = await medicalApi.createPlan(patientId, payload);
    navigate(`/workbench/plans/${result.plan.id}`, { state: { notice: result.message } });
  };

  const handleUpdate = async (payload: PlanContentPayload) => {
    if (!plan) return;
    setNotice('');
    const result = await medicalApi.updatePlan(plan.id, payload);
    setPlan(result.plan);
    setEditing(false);
    setNotice(result.message || '草稿已保存');
  };

  const handleSubmit = async () => {
    if (!plan) return;
    setBusy('submit');
    setActionError('');
    try {
      const result = await medicalApi.submitPlan(plan.id);
      setPlan(result.plan);
      setEditing(false);
      setNotice(result.message || '已提交审核');
    } catch (err) {
      setActionError(errorMessage(err, '提交审核失败，请重试'));
    } finally {
      setBusy(null);
    }
  };

  const handleReview = async (action: 'approve' | 'reject') => {
    if (!plan) return;
    setActionError('');
    if (action === 'reject' && !comment.trim()) {
      setActionError('驳回计划必须填写原因');
      return;
    }
    if (plan.is_self_review && !confirmSelf) {
      setActionError('该计划由当前账号提交；同一医护账号审核必须显式勾选确认');
      return;
    }
    setBusy(action);
    try {
      const payload = { comment: comment.trim(), confirm_self_review: confirmSelf };
      const result = action === 'approve' ? await medicalApi.approvePlan(plan.id, payload) : await medicalApi.rejectPlan(plan.id, payload);
      setPlan(result.plan);
      setNotice(result.message || (action === 'approve' ? '计划已审核通过并生效' : '计划已驳回'));
      setComment('');
      setConfirmSelf(false);
    } catch (err) {
      setActionError(errorMessage(err, action === 'approve' ? '审核通过失败，请重试' : '驳回失败，请重试'));
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title={isNew ? '新建人工计划草案' : '康复计划'} subtitle="计划草案、审核与生效" />
        <div className="space-y-4">
          <div className="h-32 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-72 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || (!isNew && !plan) || (!isNew && patientId == null) || (isNew && patient == null)) {
    return (
      <AppShell>
        <PageHeader title={isNew ? '新建人工计划草案' : '康复计划'} subtitle="计划草案、审核与生效" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到计划或患者'}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
            {patientId != null && (
              <Link to={`/workbench/patients/${patientId}/plans`} className="inline-flex items-center h-10 px-4 rounded-xl border border-[var(--border-default)] text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                返回康复计划
              </Link>
            )}
          </div>
        </Card>
      </AppShell>
    );
  }

  if (isNew) {
    return (
      <AppShell>
        <div className="mb-3">
          <Link to={`/workbench/patients/${patientId}/plans`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
            <ArrowLeft size={14} />
            返回康复计划列表
          </Link>
        </div>
        <PageHeader
          title="新建人工计划草案"
          subtitle={`${patient?.name || ''} · ${patient?.patient_code || ''} · 人工起草；保存为草稿后可继续编辑，提交后冻结并进入审核。`}
        />
        <div className={`${sectionHint} mb-4`}>
          <ShieldCheck size={14} className="inline mr-1 align-[-2px] text-[var(--color-primary)]" />
          人工草案可不填证据引用（安排依据留空时保存为“由医护人工制定”）；AI 草案由评估/参考方案生成证据引用，须由医护核对、修改、提交并审核。任务编号保存时自动分配（T01、T02…），提醒时间点数量需与每日频次一致。
        </div>
        <Card variant="default" padding="lg">
          <PlanForm key="new-plan" onSubmit={handleCreate} submitLabel="保存草稿" onCancel={() => navigate(`/workbench/patients/${patientId}/plans`)} />
        </Card>
      </AppShell>
    );
  }

  if (!plan) return null;
  const instancePending = plan.instance_counts?.pending ?? 0;
  const instanceCancelled = plan.instance_counts?.cancelled ?? 0;

  return (
    <AppShell>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Link to={`/workbench/patients/${plan.patient_id}/plans`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={14} />
          返回康复计划列表
        </Link>
        <Link to={`/workbench/patients/${plan.patient_id}`} className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          患者详情 →
        </Link>
      </div>
      <PageHeader
        title={`v${plan.version_no} · 康复计划`}
        subtitle={`${patient?.name || ''} · ${patient?.patient_code || ''} · 创建：${plan.creator_name || '—'} · ${formatDateTime(plan.created_at)}`}
        actions={<PlanStatusBadge status={plan.status} />}
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {actionError && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {plan.status === 'draft' && (
        <Card variant="default" padding="md" className="mb-4 border-[var(--status-amber-200)] bg-[var(--status-amber-50)]">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                <Clock size={16} className="text-[var(--status-amber-700)]" />
                草稿尚未提交审核
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                草稿可继续修改；提交后内容冻结、不能编辑，进入待审核。审核通过前不会生成任务实例。{plan.source === 'ai' && plan.ai_invocation_id != null ? ` 本草案由 AI 生成（调用 #${plan.ai_invocation_id}），必须经医护核对与审核。` : ''}
              </p>
            </div>
            {!editing && (
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(true);
                    setNotice('');
                    setActionError('');
                  }}
                  className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl border border-[var(--border-default)] bg-white text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  编辑草稿
                </button>
                <Button size="md" icon={<Send size={15} />} loading={busy === 'submit'} onClick={() => void handleSubmit()}>
                  提交审核
                </Button>
              </div>
            )}
          </div>
        </Card>
      )}

      {plan.status === 'pending_review' && (
        <Card variant="default" padding="lg" className="mb-4 border-[var(--status-amber-200)]">
          <div className="flex items-start gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[var(--status-amber-100)] text-[var(--status-amber-700)] flex items-center justify-center shrink-0">
              <ShieldCheck size={19} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-bold text-[var(--text-primary)]">审核计划</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                提交人：{plan.submitter_name || '—'} · {formatDateTime(plan.submitted_at)}。内容已冻结；审核通过后旧版归档并生成本版任务实例。{plan.is_self_review ? ' 本计划由当前账号提交，同一医护账号审核必须显式确认，并写入审计。' : ' 当前账号不是提交人，可直接审核。'}
              </p>
              {plan.source === 'ai' && (
                <p className="mt-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  AI 只生成草案，未自动生效。请对照上方任务证据引用、参考方案与患者实际情况审核；可修改后重新提交，或驳回。
                </p>
              )}
              <div className="mt-3.5">
                <label htmlFor="plan-review-comment" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
                  审核意见（驳回时必填，通过时选填）
                </label>
                <textarea
                  id="plan-review-comment"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={2}
                  maxLength={500}
                  placeholder="例如：已核对训练强度与注意事项，可执行；或说明驳回原因"
                  className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]"
                />
              </div>
              {plan.is_self_review && (
                <label className="mt-3 flex items-start gap-2.5 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3.5 py-3 cursor-pointer">
                  <input id="confirm-self-review" type="checkbox" checked={confirmSelf} onChange={(e) => setConfirmSelf(e.target.checked)} className="mt-0.5 accent-[var(--color-primary)]" />
                  <span className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-primary)]">我确认：本计划由当前账号提交，本人已核对内容并同意以同一医护账号审核。</span>
                    <br />勾选后才能通过或驳回；审核账号、显式确认与时间会写入审计。
                  </span>
                </label>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <Button size="md" icon={<ThumbsUp size={15} />} loading={busy === 'approve'} onClick={() => void handleReview('approve')}>
                  通过并生效
                </Button>
                <Button variant="danger" size="md" icon={<ThumbsDown size={15} />} loading={busy === 'reject'} onClick={() => void handleReview('reject')}>
                  驳回计划
                </Button>
                <span className="text-[11px] text-[var(--text-muted)]">通过后立即生效并生成任务实例；驳回不生成实例、不影响当前已生效版本。</span>
              </div>
            </div>
          </div>
        </Card>
      )}

      {plan.status === 'active' && (
        <Card variant="default" padding="md" className="mb-4 border-[var(--color-success-border)] bg-[var(--ink-green-50)]">
          <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
            <CheckCircle2 size={17} className="text-[var(--color-success)]" />
            当前生效计划
            <span className="text-xs font-semibold text-[var(--color-success)]">v{plan.version_no}</span>
            <span className="text-[11px] font-normal text-[var(--text-muted)]">生效日 {plan.effective_from || plan.start_date} · 审核：{plan.reviewer_name || '—'} · {formatDateTime(plan.reviewed_at)}</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            已生成任务实例 {instancePending} 条（待执行）{instanceCancelled > 0 ? `；旧版已取消 ${instanceCancelled} 条` : ''}。患者端「康复计划」可查看当前计划和今日任务。任务反馈、更正与不适上报将在后续切片接入。
          </p>
          {plan.review_comment && <p className="mt-1.5 text-xs text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">审核意见：</span>{plan.review_comment}</p>}
        </Card>
      )}

      {plan.status === 'rejected' && (
        <Card variant="default" padding="md" className="mb-4 border-[var(--color-danger-border)] bg-[var(--color-danger-light)]/50">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={17} className="text-[var(--color-danger)] mt-0.5 shrink-0" />
            <div>
              <div className="text-sm font-bold text-[var(--text-primary)]">本版已被驳回，未生效、未生成任务</div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                审核人：{plan.reviewer_name || '—'} · {formatDateTime(plan.reviewed_at)} · 原因：{plan.review_comment || '—'}
              </p>
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">驳回内容保留为历史；当前已生效版本（如有）不受影响。可在康复计划列表新建下一版本。</p>
              <Link to={`/workbench/patients/${plan.patient_id}/plans/new`} className="mt-2.5 inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold hover:opacity-95">
                <FilePlus2 size={14} />
                新建下一版草案
              </Link>
            </div>
          </div>
        </Card>
      )}

      {plan.status === 'superseded' && (
        <Card variant="default" padding="md" className="mb-4 border-[var(--color-info-light)] bg-[var(--color-info-light)]/50">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={17} className="text-[var(--color-info)] mt-0.5 shrink-0" />
            <div>
              <div className="text-sm font-bold text-[var(--text-primary)]">历史版本，已被新版本取代</div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                本版内容保留只读；未执行的任务实例已取消。{plan.superseded_by_version_id != null ? ' 已被新版本取代，旧版不会删除。' : ''}
              </p>
              {plan.superseded_by_version_id != null && (
                <Link to={`/workbench/plans/${plan.superseded_by_version_id}`} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
                  查看取代它的版本 →
                </Link>
              )}
            </div>
          </div>
        </Card>
      )}

      {plan.status === 'draft' && editing ? (
        <Card variant="default" padding="lg">
          <h2 className="mb-4 text-base font-bold text-[var(--text-primary)]">编辑草稿</h2>
          <PlanForm
            key={`edit-${plan.id}-${plan.updated_at || ''}`}
            initial={plan}
            onSubmit={handleUpdate}
            submitLabel="保存草稿"
            onCancel={() => {
              setEditing(false);
              setActionError('');
            }}
          />
        </Card>
      ) : (
        <>
          <div className="grid lg:grid-cols-[1fr_0.6fr] gap-5 items-start">
            <div className="space-y-4">
              <PlanContentCard plan={plan} />
            </div>
            <div className="space-y-4 lg:sticky lg:top-5">
              <PlanDiffCard diff={plan.diff_from_previous} />
              <Card variant="subtle" padding="md">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">版本与审核信息</h2>
                <dl className="mt-2.5 space-y-2 text-[11px]">
                  <Row label="版本" value={`v${plan.version_no} · ${plan.source === 'ai' ? 'AI 草案（人工可编辑）' : '人工起草'}`} />
                  <Row label="当前状态" value={<PlanStatusBadge status={plan.status} />} />
                  <Row label="创建" value={`${plan.creator_name || '—'} · ${formatDateTime(plan.created_at)}`} />
                  <Row label="提交" value={plan.submitted_at ? `${plan.submitter_name || '—'} · ${formatDateTime(plan.submitted_at)}` : '—'} />
                  <Row label="审核" value={plan.reviewed_at ? `${plan.reviewer_name || '—'} · ${formatDateTime(plan.reviewed_at)}` : '—'} />
                  {plan.review_comment && <Row label="审核意见" value={plan.review_comment} />}
                  {plan.ai_invocation_id != null && <Row label="AI 调用" value={`#${plan.ai_invocation_id}（审计可追溯）`} />}
                  {plan.content_hash && <Row label="冻结哈希" value={<span className="font-mono text-[10px] break-all">{plan.content_hash.slice(0, 16)}…</span>} />}
                  {plan.status === 'active' && <Row label="任务实例" value={`待执行 ${instancePending} 条${instanceCancelled > 0 ? ` · 已取消 ${instanceCancelled} 条` : ''}`} />}
                </dl>
                {plan.based_on_version_id != null && <p className="mt-2 text-[11px] text-[var(--text-muted)]">基于版本 #{plan.based_on_version_id}</p>}
                <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  计划内容在提交时冻结并生成内容哈希；无法原地修改。改变计划须新建版本并再次审核生效，旧版保留供追溯。
                </p>
              </Card>
            </div>
          </div>
        </>
      )}

      {plan.status !== 'draft' && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <Link to={`/workbench/patients/${plan.patient_id}/plans`} className="inline-flex items-center h-10 px-4 rounded-xl border border-[var(--border-default)] bg-white text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
            返回康复计划列表
          </Link>
          {(plan.status === 'rejected' || plan.status === 'superseded') && (
            <Link to={`/workbench/patients/${plan.patient_id}/plans/new`} className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]">
              <FilePlus2 size={15} />
              新建下一版草案
            </Link>
          )}
        </div>
      )}
    </AppShell>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-[var(--text-muted)] shrink-0">{label}</dt>
      <dd className="text-right font-medium text-[var(--text-primary)] break-words">{value}</dd>
    </div>
  );
}

export default MedicalPlanPage;
