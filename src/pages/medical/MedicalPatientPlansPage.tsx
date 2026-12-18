import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Bot, CheckCircle2, Clock, FilePlus2, FileText, Info, ListChecks, RefreshCw, Sparkles, Stethoscope } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { PlanStatusBadge } from '../../components/plans/PlanView';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import { PLAN_SOURCE_LABELS, summaryText } from '../../lib/plans';
import type { PlanListResponse } from '../../types/plans';

export function MedicalPatientPlansPage() {
  const params = useParams();
  const navigate = useNavigate();
  const patientId = Number(params.patientId);
  const [data, setData] = useState<PlanListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await medicalApi.plans(patientId));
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
        const result = await medicalApi.plans(patientId);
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
  }, [patientId]);

  const handleAiDraft = async () => {
    setAiLoading(true);
    setAiError('');
    try {
      const result = await medicalApi.aiDraft(patientId, {});
      navigate(`/workbench/plans/${result.plan.id}`, { state: { notice: result.message } });
    } catch (err) {
      setAiError(errorMessage(err, 'AI 生成草案失败，请稍后重试或改由人工起草'));
    } finally {
      setAiLoading(false);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="康复计划" subtitle="计划草案、审核与生效" />
        <div className="space-y-4">
          <div className="h-36 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-56 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="康复计划" subtitle="计划草案、审核与生效" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到患者'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const { patient, readiness, versions, active_plan_id } = data;
  const aiBlockedReason = !readiness.ready
    ? `资料不完整（缺：${readiness.missing.join('、')}），请先补齐临床资料或改由人工起草。`
    : !readiness.ai_allowed
      ? '患者/家属尚未允许 AI 辅助，不能生成 AI 草案；可改由人工起草或请患者开启同意。'
      : '';
  const aiDisabled = Boolean(aiBlockedReason) || aiLoading;

  return (
    <AppShell>
      <div className="mb-3">
        <Link to={`/workbench/patients/${patientId}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={14} />
          返回患者详情
        </Link>
      </div>
      <PageHeader
        title="康复计划"
        subtitle={`${patient.name} · ${patient.patient_code} · 计划须审核通过后才生效并生成任务；未提交的草案不会影响患者。`}
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void load()}>
            刷新
          </Button>
        }
      />

      {aiError && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{aiError}</span>
        </div>
      )}

      <Card variant="default" padding="md" className={`mb-4 ${readiness.ready && readiness.ai_allowed ? 'border-[var(--color-success-border)] bg-[var(--ink-green-50)]' : 'border-[var(--status-amber-200)] bg-[var(--status-amber-50)]'}`}>
        <div className="flex flex-col lg:flex-row lg:items-center gap-3 lg:justify-between">
          <div className="flex items-start gap-2.5">
            {readiness.ready && readiness.ai_allowed ? <CheckCircle2 size={18} className="text-[var(--color-success)] mt-0.5 shrink-0" /> : <AlertCircle size={18} className="text-[var(--status-amber-700)] mt-0.5 shrink-0" />}
            <div>
              <div className="text-sm font-bold text-[var(--text-primary)]">计划草案前置条件</div>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                {readiness.ready ? '资料完整性已通过（档案、有效评估、参考方案、禁忌/注意事项）。' : `资料不完整：尚缺 ${readiness.missing.join('、')}。AI 草案不可用，但仍可人工起草。`}
                AI 使用同意：{readiness.ai_allowed ? '允许' : '不允许'}。
              </p>
            </div>
          </div>
          <Link to={`/workbench/patients/${patientId}`} className="text-xs font-semibold text-[var(--color-primary)] hover:underline shrink-0">
            查看患者临床资料 →
          </Link>
        </div>
      </Card>

      <Card variant="default" padding="lg" className="mb-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:justify-between">
          <div>
            <h2 className="text-base font-bold text-[var(--text-primary)]">创建计划草案</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              人工起草适合从零填写；AI 生成会基于当前评估与参考方案，由模型给出草案，仍须医护核对、编辑、提交并审核。数据不完整或患者未同意时不会调用模型。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Link
              to={`/workbench/patients/${patientId}/plans/new`}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl border border-[var(--border-default)] bg-white text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <FilePlus2 size={16} />
              人工新建草案
            </Link>
            <button
              type="button"
              onClick={() => void handleAiDraft()}
              disabled={aiDisabled}
              title={aiBlockedReason || '由 AI 生成首版草案，保存为草稿后由医护核对'}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {aiLoading ? <RefreshCw size={16} className="animate-spin" /> : <Sparkles size={16} />}
              {aiLoading ? 'AI 正在生成草案…' : 'AI 生成草案'}
            </button>
          </div>
        </div>
        {aiBlockedReason && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3 py-2.5 text-xs leading-relaxed text-[var(--status-amber-700)]">
            <Info size={14} className="mt-0.5 shrink-0" />
            <span>{aiBlockedReason}</span>
          </div>
        )}
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
          <Bot size={14} className="mt-0.5 shrink-0 text-[var(--color-primary)]" />
          <span>AI 仅生成草案：不诊断、不处方、不调整药物剂量；失败（超时/不可用/输出或证据校验失败）不会生成任何计划，会留下调用审计，可改由人工起草。</span>
        </div>
      </Card>

      {active_plan_id != null && (
        <Card variant="elevated" padding="lg" className="mb-5 border-[var(--color-success-border)] bg-gradient-to-r from-[var(--ink-green-50)] to-white">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary)] text-white flex items-center justify-center shrink-0">
                <Stethoscope size={20} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">当前生效计划</h2>
                  {(() => {
                    const active = versions.find((v) => v.id === active_plan_id);
                    return active ? <span className="text-xs font-semibold text-[var(--color-success)]">v{active.version_no} · {PLAN_SOURCE_LABELS[active.source] || active.source}</span> : null;
                  })()}
                </div>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
                  {summaryText(versions.find((v) => v.id === active_plan_id)?.overall_goal || '', 110)}
                </p>
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">当前生效计划已生成任务实例；旧版会被归档并取消未执行实例。查看详情可比较版本差异。</p>
              </div>
            </div>
            <Link to={`/workbench/plans/${active_plan_id}`} className="inline-flex items-center justify-center h-9 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 shrink-0">
              查看生效计划
            </Link>
          </div>
        </Card>
      )}

      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[var(--text-primary)]">版本历史</h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">共 {versions.length} 个版本；草稿可编辑，提交后冻结，审核通过才生效；驳回与历史版本均保留。</p>
        </div>
      </div>

      {versions.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <ListChecks size={26} />
          </div>
          <h3 className="mt-3 text-base font-bold text-[var(--text-primary)]">尚未创建计划草案</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            可以先补齐临床评估与参考方案，再用「AI 生成草案」或「人工新建草案」开始；提交后须经审核通过才会生成任务。
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {versions.map((v) => (
            <Card key={v.id} variant="default" padding="md" className={v.status === 'active' ? 'border-[var(--color-success-border)]' : ''}>
              <div className="flex flex-col lg:flex-row gap-4 lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-[var(--text-primary)]">v{v.version_no}</span>
                    <PlanStatusBadge status={v.status} />
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
                      {v.source === 'ai' ? <Sparkles size={11} /> : <FileText size={11} />}
                      {PLAN_SOURCE_LABELS[v.source] || v.source}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]"><ListChecks size={12} /> {v.task_count ?? 0} 项任务</span>
                    {v.ai_invocation_id != null && <span className="text-[10px] text-[var(--text-muted)]">AI 调用 #{v.ai_invocation_id}</span>}
                  </div>
                  <p className="mt-1.5 text-sm font-semibold leading-snug text-[var(--text-primary)] break-words">{v.overall_goal}</p>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                    <span>{v.start_date} → {v.end_date}</span>
                    <span>复评 {v.review_date}</span>
                    <span>创建：{v.creator_name || '—'} · {formatDateTime(v.created_at)}</span>
                    {v.submitted_at && <span>提交：{v.submitter_name || '—'} · {formatDateTime(v.submitted_at)}</span>}
                    {v.reviewed_at && <span>审核：{v.reviewer_name || '—'} · {formatDateTime(v.reviewed_at)}</span>}
                  </div>
                  {v.review_comment && (
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">审核意见：</span>{v.review_comment}</p>
                  )}
                  {v.status === 'superseded' && v.superseded_by_version_id != null && (
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">已被 v{versions.find((x) => x.id === v.superseded_by_version_id)?.version_no ?? '?'} 取代；未执行实例已取消。</p>
                  )}
                </div>
                <div className="shrink-0">
                  <Link
                    to={`/workbench/plans/${v.id}`}
                    className={`inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl text-xs font-semibold ${
                      v.status === 'draft' || v.status === 'pending_review'
                        ? 'bg-[var(--color-primary)] text-white hover:opacity-95'
                        : v.status === 'active'
                          ? 'bg-[var(--color-success-light)] text-[var(--color-success)] hover:opacity-90'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {v.status === 'draft' && (<><FileText size={14} /> 编辑 / 提交</>)}
                    {v.status === 'pending_review' && (<><Clock size={14} /> 查看并审核</>)}
                    {v.status === 'active' && (<><CheckCircle2 size={14} /> 查看生效计划</>)}
                    {v.status === 'rejected' && '查看驳回详情'}
                    {v.status === 'superseded' && '查看历史版本'}
                  </Link>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}

export default MedicalPatientPlansPage;
