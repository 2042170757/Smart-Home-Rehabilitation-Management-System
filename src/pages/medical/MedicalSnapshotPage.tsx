import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, BarChart3, Brain, CheckCircle2, FileText, Info, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import { PLAN_STATUS_LABELS } from '../../lib/plans';
import type { SnapshotDetail, StageAnalysis } from '../../types/stage';

const CONCLUSION: Record<string, { label: string; cls: string; desc: string }> = {
  continue: { label: '建议继续当前计划', cls: 'bg-[var(--color-success-light)] text-[var(--color-success)]', desc: '继续当前生效计划；不新增版本、不生成任务。' },
  need_more_info: { label: '需要更多信息', cls: 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]', desc: '补资料/人工复核；不调用或降级时不生成调整草案。' },
  adjust_draft: { label: '建议调整计划', cls: 'bg-[var(--color-info-light)] text-[var(--color-info)]', desc: '可生成调整草案；草案须医护编辑、提交并审核通过后才生效。' },
};
const SOURCE: Record<string, string> = { llm: 'DeepSeek 结构化分析', rule_fallback: '规则降级（人工复核）', sufficiency_rule: '充分性规则（未调用模型）' };

export function MedicalSnapshotPage() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const snapshotId = Number(params.snapshotId);
  const [snapshot, setSnapshot] = useState<SnapshotDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState((location.state as { notice?: string } | null)?.notice || '');
  const [actionError, setActionError] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [drafting, setDrafting] = useState<number | null>(null);

  const load = async () => {
    const res = await medicalApi.snapshot(snapshotId);
    setSnapshot(res.snapshot);
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const res = await medicalApi.snapshot(snapshotId);
        if (!cancelled) setSnapshot(res.snapshot);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载阶段快照失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [snapshotId]);

  const analyze = async () => {
    setAnalyzing(true);
    setActionError('');
    setNotice('');
    try {
      const res = await medicalApi.analyzeSnapshot(snapshotId);
      setNotice(res.message);
      await load();
    } catch (err) {
      setActionError(errorMessage(err, '阶段分析失败，请重试'));
    } finally {
      setAnalyzing(false);
    }
  };

  const draft = async (analysis: StageAnalysis) => {
    setDrafting(analysis.id);
    setActionError('');
    try {
      const res = await medicalApi.adjustmentDraft(analysis.id);
      navigate(`/workbench/plans/${res.plan.id}`, { state: { notice: res.message } });
    } catch (err) {
      setActionError(errorMessage(err, '生成调整草案失败，请重试或由医护人工起草'));
    } finally {
      setDrafting(null);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="阶段快照" subtitle="聚合、证据与 AI 阶段分析" />
        <div className="space-y-4"><div className="h-36 rounded-2xl bg-white/70 animate-pulse" /><div className="h-72 rounded-2xl bg-white/70 animate-pulse" /></div>
      </AppShell>
    );
  }
  if (error || !snapshot) {
    return (
      <AppShell>
        <PageHeader title="阶段快照" subtitle="聚合、证据与 AI 阶段分析" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到阶段快照'}</p>
          <div className="mt-4 flex justify-center"><Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>重新加载</Button></div>
        </Card>
      </AppShell>
    );
  }
  const agg = snapshot.aggregate;
  const draftByAnalysis = new Map(snapshot.adjustment_plans.map((p) => [p.source_analysis_id, p]));

  return (
    <AppShell>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Link to={`/workbench/patients/${snapshot.patient_id}/stage`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]"><ArrowLeft size={14} /> 返回阶段评估</Link>
        <div className="flex items-center gap-3 text-xs font-semibold">
          <Link to={`/workbench/patients/${snapshot.patient_id}`} className="text-[var(--text-secondary)] hover:text-[var(--color-primary)]">患者详情 →</Link>
          {snapshot.active_plan && <Link to={`/workbench/plans/${snapshot.active_plan.id}`} className="text-[var(--text-secondary)] hover:text-[var(--color-primary)]">当前计划 v{snapshot.active_plan.version_no} →</Link>}
        </div>
      </div>
      <PageHeader
        title={`阶段快照 v${snapshot.version_no}`}
        subtitle={`${snapshot.patient_name || '—'} · ${snapshot.patient_code || '—'} · ${snapshot.period_start} → ${snapshot.period_end} · 绑定计划 v${snapshot.plan_version_no ?? '—'} · 生成于 ${formatDateTime(snapshot.created_at)}`}
        actions={
          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold ${snapshot.sufficiency.sufficient ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'}`}>
            {snapshot.sufficiency.sufficient ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
            {snapshot.sufficiency.sufficient ? '充分性通过' : `反馈不足 ${snapshot.sufficiency.feedback_count}/${snapshot.sufficiency.min_feedback}`}
          </span>
        }
      />
      {notice && <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]"><CheckCircle2 size={16} className="mt-0.5 shrink-0" /><span>{notice}</span></div>}
      {actionError && <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{actionError}</span></div>}

      <Card variant="default" padding="lg" className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--text-primary)]"><BarChart3 size={17} className="text-[var(--color-primary)]" /> 确定性聚合（不依赖模型）</h2>
          <span className="text-[11px] text-[var(--text-muted)]">快照只读不可变 · 哈希 <span className="font-mono">{snapshot.content_hash.slice(0, 16)}…</span>{snapshot.supersedes_id ? ` · 取代 #${snapshot.supersedes_id}` : ''}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          <Stat label="应执行任务" value={agg.expected_occurrences} />
          <Stat label="已反馈" value={agg.feedback_count} highlight />
          <Stat label="已完成" value={agg.completed} tone="text-[var(--color-success)]" />
          <Stat label="部分完成" value={agg.partial} tone="text-[var(--status-amber-700)]" />
          <Stat label="未完成" value={agg.not_completed} tone="text-[var(--color-danger)]" />
          <Stat label="无反馈" value={agg.no_feedback_count} hint="不判未完成" />
          <Stat label="完成率（有反馈口径）" value={`${Math.round(agg.completion_rate * 100)}%`} />
          <Stat label="反馈覆盖率" value={`${Math.round(agg.feedback_coverage * 100)}%`} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--text-secondary)]">
          <span>跟进 {agg.followup_count}（活动 {agg.followup_open} · 已解决 {agg.followup_resolved}）</span>
          <span>自动调整提醒 {agg.auto_adjust_count} 次</span>
          <span>障碍分布：{Object.keys(agg.barrier_distribution).length === 0 ? '无标签' : Object.entries(agg.barrier_distribution).map(([k, v]) => `${({ forgot: '忘记', unclear: '不理解', time_unsuitable: '时间不合适', discomfort: '身体不适', other: '其他' } as Record<string, string>)[k] || k} ${v}`).join('、')}</span>
          <span className={agg.reconciliation.expected_equals_reported_plus_no_feedback ? 'text-[var(--color-success)]' : 'text-[var(--status-amber-700)]'}>对账：应执行 {agg.reconciliation.expected} = 已反馈 {agg.reconciliation.reported} + 无反馈 {agg.reconciliation.no_feedback} {agg.reconciliation.expected_equals_reported_plus_no_feedback ? '✓' : '（含未到期任务，属正常）'}</span>
        </div>
        {snapshot.correction_reason && <p className="mt-2 text-[11px] text-[var(--text-muted)]">刷新/更正原因：{snapshot.correction_reason}</p>}
      </Card>

      <div className="grid lg:grid-cols-[1fr_0.78fr] gap-5 items-start">
        <div className="space-y-5">
          <Card variant="default" padding="lg">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--text-primary)]"><Brain size={17} className="text-[var(--color-primary)]" /> AI 阶段分析</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">只基于本快照事实；结论仅三选一，所有理由必须引用快照内真实证据 ID（跨患者/不存在/日期不符 → 校验失败；失败自动重试一次，仍失败则规则降级为人工复核，不生成草案）。</p>
              </div>
              <button type="button" onClick={() => void analyze()} disabled={analyzing} className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 disabled:opacity-40 shrink-0">
                {analyzing ? <RefreshCw size={16} className="animate-spin" /> : <Sparkles size={16} />}
                {analyzing ? '分析中…' : 'AI 阶段分析'}
              </button>
            </div>
            {snapshot.sufficiency.sufficient ? null : (
              <div className="mt-3 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--status-amber-700)]">
                当前有效反馈 {agg.feedback_count} 条，少于 {snapshot.sufficiency.min_feedback} 条：点击分析只会生成“需要更多信息”，不会调用模型、不会生成调整草案。
              </div>
            )}

            {snapshot.analyses.length === 0 ? (
              <div className="mt-3 rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-6 text-center">
                <div className="w-11 h-11 rounded-2xl bg-white text-[var(--color-primary)] flex items-center justify-center mx-auto border border-[var(--border-light)]"><Brain size={20} /></div>
                <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">尚未发起阶段分析</p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">点击“AI 阶段分析”后，结论、理由与证据引用会显示在这里；分析不会自动修改计划。</p>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {snapshot.analyses.map((a, idx) => {
                  const concl = CONCLUSION[a.conclusion] || { label: a.conclusion, cls: 'bg-[var(--bg-subtle)]', desc: '' };
                  const p = draftByAnalysis.get(a.id);
                  return (
                    <div key={a.id} className={`rounded-2xl border px-4 py-3.5 ${idx === 0 ? 'border-[var(--border-default)] bg-[var(--bg-card)]' : 'border-[var(--border-light)] bg-white/70'}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        {idx === 0 && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--color-primary)] text-white">最新分析</span>}
                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${concl.cls}`}>{concl.label}</span>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${a.degraded || a.source !== 'llm' ? 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]' : 'bg-[var(--color-info-light)] text-[var(--color-info)]'}`}>{SOURCE[a.source] || a.source}{a.degraded ? ' · 已降级' : ''}</span>
                        <span className="text-[11px] text-[var(--text-muted)]">分析 #{a.id} · {formatDateTime(a.created_at)}</span>
                      </div>
                      <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-primary)]">{a.summary}</p>
                      <div className="mt-2.5 space-y-1.5">
                        {a.reasons.map((r, ri) => (
                          <div key={ri} className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                            <span className="text-[var(--text-muted)]">{ri + 1}. </span>{r.text}
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {r.evidence_ids.map((id) => <span key={id} className="inline-flex items-center px-1.5 py-0.5 rounded bg-white border border-[var(--border-light)] font-mono text-[10px] text-[var(--color-primary)]">{id}</span>)}
                            </div>
                          </div>
                        ))}
                      </div>
                      {a.missing_info.length > 0 && <div className="mt-2 rounded-xl bg-[var(--status-amber-50)] px-3 py-2 text-[11px] leading-relaxed text-[var(--status-amber-700)]"><b>缺少/需补充：</b>{a.missing_info.join('；')}</div>}
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
                        <span>下次复评日期：{a.next_review_date}</span>
                        {a.model && <span>模型：{a.model}</span>}
                        {a.prompt_version && <span>提示版本：{a.prompt_version}</span>}
                        {a.llm_invocation_id != null && <span>调用审计：#{a.llm_invocation_id}</span>}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2.5">
                        {p ? (
                          <Link to={`/workbench/plans/${p.id}`} className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-success-light)] text-[var(--color-success)] text-xs font-semibold hover:opacity-90">
                            <FileText size={14} /> 查看调整草案 v{p.version_no}（{PLAN_STATUS_LABELS[p.status as keyof typeof PLAN_STATUS_LABELS] || p.status}）
                          </Link>
                        ) : a.conclusion === 'adjust_draft' ? (
                          <Button size="sm" icon={<Wand2 size={14} />} loading={drafting === a.id} onClick={() => void draft(a)}>生成调整草案</Button>
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">{concl.desc}</span>
                        )}
                        {a.conclusion === 'adjust_draft' && !p && <span className="text-[11px] text-[var(--text-muted)]">生成的是草稿 v{snapshot.active_plan ? snapshot.active_plan.version_no + 1 : '?'}；须提交并审核通过后才生效，不自动生成任务。</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {snapshot.adjustment_plans.length > 0 && (
            <Card variant="subtle" padding="lg">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">由本快照派生的调整草案</h2>
              <div className="mt-2 space-y-2">
                {snapshot.adjustment_plans.map((p) => (
                  <Link key={p.id} to={`/workbench/plans/${p.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--color-primary)]">
                    <span>v{p.version_no} · {p.overall_goal}</span>
                    <span className="text-[var(--color-primary)]">{PLAN_STATUS_LABELS[p.status as keyof typeof PLAN_STATUS_LABELS] || p.status} →</span>
                  </Link>
                ))}
              </div>
            </Card>
          )}
        </div>

        <div className="space-y-5">
          <Card variant="default" padding="lg">
            <h2 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]"><FileText size={15} className="text-[var(--color-primary)]" /> 证据事实（{snapshot.facts.length}）</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">模型只能引用这些 ID；证据索引与原始反馈/跟进一一对应。无反馈任务只记“尚未记录”，不记未完成。</p>
            <div className="mt-3 space-y-2">
              {snapshot.facts.map((f) => (
                <div key={f.id} className="rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-white border border-[var(--border-light)] font-mono text-[10px] font-bold text-[var(--color-primary)]">{f.id}</span>
                    <span className="text-[10px] text-[var(--text-muted)]">{f.type} · {f.date}</span>
                  </div>
                  <p className="mt-1">{f.text}</p>
                </div>
              ))}
            </div>
          </Card>
          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">边界与血缘</h2>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              <li>· 快照只读不可变；事实更正后需 refresh + 原因生成新版本，旧快照保留。</li>
              <li>· AI 分析只是建议；adjust_draft 不直接改计划、不生成任务。调整草案须走与人工草案相同的提交冻结、显式确认审核流程。</li>
              <li>· 版本 ← 审核 ← 来源分析 ← 来源快照 ← 原始证据；生效后旧版本归档、旧未执行任务取消，旧反馈/快照不被改写。</li>
              <li>· AI 失败/输出或证据校验失败：降级为人工复核，不生成任何草案；调用审计保留。</li>
              <li>· 管理员不访问快照/分析/临床数据；配置文件与阈值不影响历史快照。</li>
            </ul>
            {snapshot.sufficiency.sufficient === false && <div className="mt-2 flex items-start gap-1.5 rounded-xl bg-[var(--status-amber-50)] px-3 py-2 text-[11px] text-[var(--status-amber-700)]"><Info size={13} className="mt-0.5 shrink-0" />当前快照证据不足，仅生成需要更多信息。</div>}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function Stat({ label, value, hint, tone = 'text-[var(--text-primary)]', highlight = false }: { label: string; value: string | number; hint?: string; tone?: string; highlight?: boolean }) {
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${highlight ? 'border-[var(--color-primary)] bg-[var(--color-primary-light)]' : 'border-[var(--border-light)] bg-[var(--bg-subtle)]'}`}>
      <div className="text-[10px] font-semibold text-[var(--text-muted)] leading-tight">{label}</div>
      <div className={`mt-1 text-xl font-extrabold ${tone}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">{hint}</div>}
    </div>
  );
}

export default MedicalSnapshotPage;
