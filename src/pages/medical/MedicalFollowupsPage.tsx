import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, ClipboardList, HeartPulse, PlayCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { Followup, FollowupListResponse } from '../../types/feedback';

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '待处理' },
  { key: 'in_progress', label: '跟进中' },
  { key: 'pending_confirmation', label: '待人工确认' },
  { key: 'resolved', label: '已解决' },
  { key: 'cancelled', label: '已取消' },
];

export function MedicalFollowupsPage() {
  const [data, setData] = useState<FollowupListResponse | null>(null);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [patrolling, setPatrolling] = useState(false);

  const load = async (st = status) => {
    setLoading(true);
    setError('');
    try {
      setData(await medicalApi.followups({ status: st, limit: 100 }));
    } catch (err) {
      setError(errorMessage(err, '加载跟进待办失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.followups({ status, limit: 100 });
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载跟进待办失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [status]);

  const patrol = async () => {
    setPatrolling(true);
    setNotice('');
    try {
      const result = await medicalApi.patrol();
      setNotice(result.message);
      await load();
    } catch (err) {
      setError(errorMessage(err, '执行巡检失败，请重试'));
    } finally {
      setPatrolling(false);
    }
  };

  const counts = data?.counts;

  return (
    <AppShell>
      <PageHeader
        title="跟进待办"
        subtitle="所有正常医护账号共享跟进池，不设个人分管；优先处理高优不适。T-02/T-04 已在同意范围内自动移动提醒，其余需人工处理。"
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void load()}>刷新</Button>
            <button type="button" onClick={() => void patrol()} disabled={patrolling} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--color-primary)] text-white text-xs font-semibold hover:opacity-95 disabled:opacity-50">
              <PlayCircle size={14} /> {patrolling ? '巡检中…' : '执行无反馈巡检'}
            </button>
          </div>
        }
      />
      <div className="grid sm:grid-cols-3 gap-3 mb-4">
        <Card variant="default" padding="md" className={counts && counts.high_open > 0 ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-light)]/40' : ''}>
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]"><span>高优不适待处理</span><HeartPulse size={16} className={counts && counts.high_open > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--text-muted)]'} /></div>
          <div className={`mt-1 text-2xl font-extrabold ${counts && counts.high_open > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--text-primary)]'}`}>{counts?.high_open ?? '—'}</div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">T-01 立即进入，不受冷却抑制</div>
        </Card>
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]"><span>全部活动跟进</span><ClipboardList size={16} className="text-[var(--text-muted)]" /></div>
          <div className="mt-1 text-2xl font-extrabold text-[var(--text-primary)]">{counts?.open_total ?? '—'}</div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">含待处理、跟进中、待人工确认</div>
        </Card>
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]"><span>自动提醒调整</span><ShieldCheck size={16} className="text-[var(--text-muted)]" /></div>
          <div className="mt-1 text-2xl font-extrabold text-[var(--text-primary)]">{data?.followups.reduce((sum, f) => sum + (f.adjust_count || 0), 0) ?? '—'}</div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">当前筛选范围内 · 同一跟进最多 1 次 · 只移动提醒时间</div>
        </Card>
      </div>
      {notice && <div role="status" className="mb-4 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">{notice}</div>}
      {error && <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error}</span></div>}

      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" onClick={() => setStatus(f.key)} className={`h-8 px-3 rounded-full text-xs font-semibold transition-colors ${status === f.key ? 'bg-[var(--color-primary)] text-white' : 'bg-white border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-28 rounded-2xl bg-white/70 animate-pulse" />)}</div>
      ) : !data || data.followups.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto"><ClipboardList size={26} /></div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">当前筛选下暂无跟进</h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">患者提交含“忘记/不理解/时间不合适/身体不适”或原因不明的反馈后，会按规则进入共享待办；无反馈到期由巡检生成核实跟进。</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {data.followups.map((f: Followup) => (
            <Card key={f.id} variant="default" padding="md" className={f.priority === 'high' && (f.status === 'open' || f.status === 'in_progress' || f.status === 'pending_confirmation') ? 'border-[var(--color-danger-border)]' : ''}>
              <div className="flex flex-col sm:flex-row gap-3 sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${f.priority === 'high' ? 'bg-[var(--color-danger)] text-white' : 'bg-[var(--color-info-light)] text-[var(--color-info)]'}`}>{f.priority === 'high' ? '高优' : '普通'}</span>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[10px] font-bold text-[var(--text-secondary)]">{f.trigger_code}</span>
                    <span className="text-sm font-bold text-[var(--text-primary)]">{f.title}</span>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${f.status === 'resolved' ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : f.status === 'cancelled' ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)]' : f.status === 'pending_confirmation' ? 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]' : 'bg-[var(--color-primary-light)] text-[var(--color-primary)]'}`}>{f.status_label || f.status}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">患者：{f.patient_name || '—'}（{f.patient_code || '—'}） · 跟进 #{f.id} · {formatDateTime(f.created_at)}{f.config_version ? ` · 配置 v${f.config_version}` : ''}{f.adjust_count > 0 ? ` · 已自动调整提醒 ${f.adjust_count} 次` : ''}</div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">{f.reason}</p>
                  {f.resolution_note && <p className="mt-1 text-[11px] text-[var(--text-muted)]">处理记录：{f.resolution_note}</p>}
                </div>
                <div className="shrink-0">
                  <Link to={`/workbench/followups/${f.id}`} className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-xs font-semibold hover:bg-[var(--ink-green-100)]">
                    查看详情与处理 <ArrowRight size={13} />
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

export default MedicalFollowupsPage;
