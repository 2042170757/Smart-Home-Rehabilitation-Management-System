import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, BarChart3, Brain, CheckCircle2, ClipboardList, RefreshCw, Sparkles } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { SnapshotListResponse } from '../../types/stage';

export function MedicalPatientStagePage() {
  const params = useParams();
  const navigate = useNavigate();
  const patientId = Number(params.patientId);
  const [data, setData] = useState<SnapshotListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await medicalApi.snapshots(patientId));
    } catch (err) {
      setError(errorMessage(err, '加载阶段评估失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.snapshots(patientId);
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载阶段评估失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  const generate = async () => {
    setCreating(true);
    setError('');
    try {
      const created = await medicalApi.createSnapshot(patientId, {});
      navigate(`/workbench/snapshots/${created.id}`, { state: { notice: created.message || '阶段快照已生成' } });
    } catch (err) {
      setError(errorMessage(err, '生成阶段快照失败，请重试'));
    } finally {
      setCreating(false);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="阶段评估与 AI 分析" subtitle="确定性聚合快照、充分性检查与调整草案" />
        <div className="space-y-4"><div className="h-32 rounded-2xl bg-white/70 animate-pulse" /><div className="h-56 rounded-2xl bg-white/70 animate-pulse" /></div>
      </AppShell>
    );
  }
  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="阶段评估与 AI 分析" subtitle="确定性聚合快照、充分性检查与调整草案" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '加载失败'}</p>
          <div className="mt-4 flex justify-center"><Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>重新加载</Button></div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Link to={`/workbench/patients/${patientId}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]"><ArrowLeft size={14} /> 返回患者详情</Link>
        <Link to={`/workbench/patients/${patientId}/plans`} className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">康复计划 →</Link>
      </div>
      <PageHeader
        title="阶段评估与 AI 分析"
        subtitle={`${data.patient.name} · ${data.patient.patient_code} · 快照由原始反馈/跟进确定性聚合、生成后不可修改；AI 仅基于快照事实分析，输出须人工审核，不自动生效。`}
        actions={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void load()}>刷新</Button>}
      />
      <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Brain size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>默认观察窗为最近 {data.period_days} 天；至少需要 {data.min_feedback} 条有效反馈才会调用 LLM 做阶段分析，不足时只生成“需要更多信息”，不生成调整草案。当前生效计划：{data.active_plan_id != null ? `v${data.active_plan_version_no}` : '无'}。快照绑定生成时的计划版本，后续计划调整不会改写旧快照。</span>
      </div>
      {error && <div role="alert" className="mb-4 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">{error}</div>}

      <Card variant="default" padding="lg" className="mb-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <div>
            <h2 className="text-base font-bold text-[var(--text-primary)]">生成阶段快照</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">聚合观察窗内应执行/已反馈/完成/部分完成/未完成/无反馈数量、障碍分布、跟进与自动提醒调整次数、证据索引；同一窗口重复请求幂等返回既有快照；后续可用 API 以 refresh 和原因生成新版本并保留旧版。</p>
          </div>
          <button type="button" onClick={() => void generate()} disabled={creating} className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 disabled:opacity-40 shrink-0">
            {creating ? <RefreshCw size={16} className="animate-spin" /> : <BarChart3 size={16} />}
            {creating ? '正在聚合…' : '生成阶段快照'}
          </button>
        </div>
        {data.active_plan_id == null && <p className="mt-2 text-xs text-[var(--status-amber-700)]">当前没有生效计划，需先有审核生效的康复计划；没有反馈时也会被拒绝生成快照。</p>}
      </Card>

      <div className="mb-3 flex items-center justify-between">
        <div><h2 className="text-base font-bold text-[var(--text-primary)]">历史快照</h2><p className="mt-0.5 text-xs text-[var(--text-muted)]">共 {data.snapshots.length} 份；不可修改、不可删除，刷新生成新版本并关联 supersedes。</p></div>
      </div>
      {data.snapshots.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto"><ClipboardList size={26} /></div>
          <h3 className="mt-3 text-base font-bold text-[var(--text-primary)]">尚未生成阶段快照</h3>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">先积累任务反馈，再点击“生成阶段快照”；在同一观察窗内可重复查看既有快照。</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {data.snapshots.map((snap) => (
            <Card key={snap.id} variant="default" padding="md">
              <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-[var(--text-primary)]">快照 v{snap.version_no}</span>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[10px] font-semibold text-[var(--text-secondary)]">绑定计划 v{snap.plan_version_no ?? '—'}</span>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${snap.sufficiency.sufficient ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'}`}>
                      {snap.sufficiency.sufficient ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
                      {snap.sufficiency.sufficient ? '证据充分' : `反馈不足（${snap.sufficiency.feedback_count}/${snap.sufficiency.min_feedback}）`}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">{snap.period_start} → {snap.period_end}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-secondary)]">
                    <span>应执行 {snap.aggregate.expected_occurrences}</span>
                    <span>已反馈 {snap.aggregate.feedback_count}</span>
                    <span>完成 {snap.aggregate.completed} · 部分 {snap.aggregate.partial} · 未完成 {snap.aggregate.not_completed} · 无反馈 {snap.aggregate.no_feedback_count}</span>
                    <span>跟进 {snap.aggregate.followup_count} · 自动调提醒 {snap.aggregate.auto_adjust_count}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">{formatDateTime(snap.created_at)} · 哈希 <span className="font-mono">{snap.content_hash.slice(0, 12)}…</span>{snap.supersedes_id ? ` · 取代快照 #${snap.supersedes_id}` : ''}{snap.correction_reason ? ` · ${snap.correction_reason}` : ''}</div>
                </div>
                <Link to={`/workbench/snapshots/${snap.id}`} className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-xs font-semibold hover:bg-[var(--ink-green-100)] shrink-0">
                  <Sparkles size={14} /> 查看快照与分析
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}

export default MedicalPatientStagePage;
