import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Clock, HeartPulse, History, PlayCircle, RefreshCw, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { FollowupDetail } from '../../types/feedback';

const EVENT_LABELS: Record<string, string> = {
  created: '创建跟进',
  evidence_appended: '追加证据',
  status_changed: '状态变更',
  reminder_adjusted: '自动调整提醒',
  message_sent: '消息发送',
  message_suppressed: '消息未发送（偏好约束）',
  reopened: '重开跟进',
};

export function MedicalFollowupDetailPage() {
  const params = useParams();
  const followupId = Number(params.followupId);
  const [f, setF] = useState<FollowupDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [manualConfirmed, setManualConfirmed] = useState(false);
  const [reason, setReason] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setF((await medicalApi.followup(followupId)).followup);
    } catch (err) {
      setError(errorMessage(err, '加载跟进详情失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.followup(followupId);
        if (!cancelled) setF(result.followup);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载跟进详情失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [followupId]);

  const run = async (kind: string, fn: () => Promise<{ message: string; followup: FollowupDetail }>) => {
    setBusy(kind);
    setActionError('');
    setNotice('');
    try {
      const result = await fn();
      setF(result.followup);
      setNotice(result.message);
      setNote('');
      setReason('');
      setManualConfirmed(false);
    } catch (err) {
      setActionError(errorMessage(err, '操作失败，请重试'));
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="跟进详情" subtitle="状态机、全链路时间线与处理" />
        <div className="space-y-4"><div className="h-40 rounded-2xl bg-white/70 animate-pulse" /><div className="h-64 rounded-2xl bg-white/70 animate-pulse" /></div>
      </AppShell>
    );
  }
  if (error || !f) {
    return (
      <AppShell>
        <PageHeader title="跟进详情" subtitle="状态机、全链路时间线与处理" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到跟进'}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>重新加载</Button>
            <Link to="/workbench/followups" className="inline-flex items-center h-10 px-4 rounded-xl border border-[var(--border-default)] text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">返回跟进待办</Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const ev = f.evidence || {};
  const actions = f.allowed_actions;

  return (
    <AppShell>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Link to="/workbench/followups" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]"><ArrowLeft size={14} /> 返回跟进待办</Link>
        <div className="flex items-center gap-3 text-xs font-semibold">
          <Link to={`/workbench/patients/${f.patient_id}`} className="text-[var(--text-secondary)] hover:text-[var(--color-primary)]">患者详情 →</Link>
          <Link to={`/workbench/patients/${f.patient_id}/feedback`} className="text-[var(--text-secondary)] hover:text-[var(--color-primary)]">反馈记录 →</Link>
        </div>
      </div>
      <PageHeader
        title={f.title}
        subtitle={`${f.patient_name || '—'} · ${f.patient_code || '—'} · 跟进 #${f.id} · ${f.trigger_code} · 配置 v${f.config_version ?? '—'}`}
        actions={
          <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${f.status === 'resolved' ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : f.status === 'cancelled' ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]' : f.status === 'pending_confirmation' ? 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]' : 'bg-[var(--color-primary-light)] text-[var(--color-primary)]'}`}>{f.status_label}</span>
        }
      />
      {notice && <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]"><CheckCircle2 size={16} className="mt-0.5 shrink-0" /><span>{notice}</span></div>}
      {actionError && <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{actionError}</span></div>}

      <div className="grid lg:grid-cols-[1fr_0.62fr] gap-5 items-start">
        <div className="space-y-5">
          <Card variant="default" padding="lg" className={f.priority === 'high' && actions.resolve ? 'border-[var(--color-danger-border)]' : ''}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${f.priority === 'high' ? 'bg-[var(--color-danger)] text-white' : 'bg-[var(--color-info-light)] text-[var(--color-info)]'}`}>{f.priority === 'high' ? <><HeartPulse size={12} /> 高优不适</> : '普通跟进'}</span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[10px] font-bold text-[var(--text-secondary)]">{f.trigger_code}</span>
              <span className="text-[11px] text-[var(--text-muted)]">创建 {formatDateTime(f.created_at)}{f.last_adjusted_at ? ` · 最近调整 ${formatDateTime(f.last_adjusted_at)}` : ''}</span>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[var(--text-primary)]">{f.reason}</p>
            {f.priority === 'high' && (
              <p className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--status-amber-700)]">
                <ShieldAlert size={14} className="mt-0.5 shrink-0" />
                身体不适不会自动修改训练计划或给出诊断；请人工优先查看原始反馈与备注并联系患者。高优跟进不受冷却抑制。
              </p>
            )}
            <div className="mt-3 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">关联证据摘要</div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                {typeof ev.task_name === 'string' && <span>任务：{ev.task_name}（{String(ev.task_code || '')} · {String(ev.scheduled_date || '')} {String(ev.scheduled_time || '')}）</span>}
                {typeof ev.feedback_state === 'string' && <span>反馈：{String(ev.feedback_state)}</span>}
                {Array.isArray(ev.tags) && ev.tags.length > 0 && <span>标签：{(ev.tags as string[]).join('、')}</span>}
                {typeof ev.count === 'number' && <span>计数：{String(ev.count)}（阈值 {String(ev.threshold ?? '—')}，窗 {String(ev.window_days ?? '—')} 天）</span>}
                {typeof ev.note === 'string' && ev.note && <span>说明：{ev.note}</span>}
              </div>
              {f.feedback_id != null && <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">反馈 #{f.feedback_id} · 任务实例 #{f.task_instance_id} · 问题键 <span className="font-mono break-all">{f.problem_key}</span></div>}
              {f.reopens_followup_id != null && <div className="mt-1 text-[11px] text-[var(--color-info)]">关联前序已解决跟进：<Link to={`/workbench/followups/${f.reopens_followup_id}`} className="font-semibold hover:underline">#{f.reopens_followup_id}</Link></div>}
            </div>
            {f.resolution_note && <div className="mt-3 rounded-xl border border-[var(--border-light)] bg-white px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"><span className="font-semibold text-[var(--text-primary)]">最近处理/解决记录：</span>{f.resolution_note}{f.resolved_at ? ` · ${formatDateTime(f.resolved_at)}` : ''}</div>}
          </Card>

          {/* 处理操作 */}
          {(actions.start || actions.pending_confirmation || actions.resolve || actions.cancel || actions.reopen) && (
            <Card variant="default" padding="lg">
              <h2 className="text-base font-bold text-[var(--text-primary)]">处理与状态流转</h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">状态机：待处理 → 跟进中 → 待人工确认 → 已解决；活动跟进可取消（必填原因）；已解决可重开（必填原因）。解决必须人工确认；医护不设个人分管，任意正常医护可处理。</p>
              {actions.start && (
                <div className="mt-4"><Button icon={<PlayCircle size={15} />} loading={busy === 'start'} onClick={() => void run('start', () => medicalApi.startFollowup(f.id))}>开始处理</Button></div>
              )}
              {actions.resolve && (
                <div className="mt-4 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-subtle)] p-4">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">解决跟进</h3>
                  <label htmlFor="followup-resolve-note" className="mt-2 block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">处理说明（必填）</label>
                  <textarea id="followup-resolve-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} placeholder="如：已电话讲解并让患者复述，确认理解；或已与患者协商新的提醒安排。" className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20" />
                  <label className="mt-2.5 flex items-start gap-2.5 cursor-pointer">
                    <input type="checkbox" checked={manualConfirmed} onChange={(e) => setManualConfirmed(e.target.checked)} className="mt-0.5 accent-[var(--color-primary)]" />
                    <span className="text-xs leading-relaxed text-[var(--text-secondary)]">我已人工核实/处理，并确认以上说明真实；系统不会仅凭模型或自动动作判定“已解决”。</span>
                  </label>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button icon={<CheckCircle2 size={15} />} loading={busy === 'resolve'} onClick={() => {
                      setActionError('');
                      if (!note.trim()) { setActionError('处理说明不能为空'); return; }
                      if (!manualConfirmed) { setActionError('解决跟进必须勾选人工确认'); return; }
                      void run('resolve', () => medicalApi.resolveFollowup(f.id, note.trim(), true));
                    }}>解决跟进</Button>
                    <span className="text-[11px] text-[var(--text-muted)]">解决后 24h 内同一问题再次触发会被冷却抑制（T-01 除外）。</span>
                  </div>
                </div>
              )}
              {actions.pending_confirmation && (
                <details className="mt-4 rounded-xl border border-[var(--border-light)] bg-white px-3.5 py-3">
                  <summary className="cursor-pointer text-xs font-semibold text-[var(--text-secondary)]">转人工确认（例如无法在同意范围内自动调整提醒）</summary>
                  <label htmlFor="followup-pending-reason" className="mt-3 block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">转人工确认原因（必填）</label>
                  <textarea id="followup-pending-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2 text-sm" />
                  <Button className="mt-2" variant="secondary" loading={busy === 'pending'} onClick={() => { setActionError(''); if (!reason.trim()) { setActionError('转人工确认原因不能为空'); return; } void run('pending', () => medicalApi.pendingFollowup(f.id, reason.trim())); }}>确认转人工</Button>
                </details>
              )}
              {actions.cancel && (
                <details className="mt-3 rounded-xl border border-[var(--border-light)] bg-white px-3.5 py-3">
                  <summary className="cursor-pointer text-xs font-semibold text-[var(--color-danger)]">取消跟进（必填原因）</summary>
                  <label htmlFor="followup-cancel-reason" className="mt-3 block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">取消原因（必填）</label>
                  <textarea id="followup-cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2 text-sm" />
                  <Button className="mt-2" variant="danger" icon={<XCircle size={15} />} loading={busy === 'cancel'} onClick={() => { setActionError(''); if (!reason.trim()) { setActionError('取消原因不能为空'); return; } void run('cancel', () => medicalApi.cancelFollowup(f.id, reason.trim())); }}>取消跟进</Button>
                </details>
              )}
              {actions.reopen && (
                <div className="mt-4 rounded-xl border border-[var(--border-light)] bg-white px-3.5 py-3">
                  <label htmlFor="followup-reopen-reason" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">重开原因（必填）</label>
                  <textarea id="followup-reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2 text-sm" />
                  <Button className="mt-2" variant="secondary" icon={<RotateCcw size={15} />} loading={busy === 'reopen'} onClick={() => { setActionError(''); if (!reason.trim()) { setActionError('重开原因不能为空'); return; } void run('reopen', () => medicalApi.reopenFollowup(f.id, reason.trim())); }}>重开跟进</Button>
                </div>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-5">
          {f.reminder_adjustments.length > 0 && (
            <Card variant="default" padding="lg">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">自动提醒调整记录</h2>
              {f.reminder_adjustments.map((a) => (
                <div key={a.id} className="mt-2.5 rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  <div className="font-semibold text-[var(--text-primary)]">提醒 {a.before_time} → {a.after_time}（仅移动提醒，不改任务执行时间、不加频）</div>
                  <div className="mt-1">规则 {a.rule_code} · 同意版本 v{a.consent_version} · 配置版本 v{a.config_version} · 任务实例 #{a.task_instance_id}</div>
                  <div className="mt-0.5 text-[var(--text-muted)]">{formatDateTime(a.created_at)}</div>
                </div>
              ))}
            </Card>
          )}
          <Card variant="default" padding="lg">
            <h2 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]"><History size={15} className="text-[var(--color-primary)]" /> 全链路时间线</h2>
            <div className="mt-3 space-y-3">
              {f.events.map((e) => (
                <div key={e.id} className="flex items-start gap-2.5">
                  <div className="w-7 h-7 rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] flex items-center justify-center shrink-0"><Clock size={13} /></div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">{EVENT_LABELS[e.event_type] || e.event_type}</span>
                      {e.from_status && e.to_status && e.from_status !== e.to_status && <span className="text-[10px] text-[var(--text-muted)]">{e.from_status} → {e.to_status}</span>}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">{e.summary}</p>
                    <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">{formatDateTime(e.created_at)} · {e.actor_role === 'medical' ? '医护' : e.actor_role === 'patient' ? '患者端' : '系统'}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">相关消息（{f.messages.length}）</h2>
            {f.messages.length === 0 ? <p className="mt-2 text-xs text-[var(--text-muted)]">暂无关联消息。</p> : (
              <div className="mt-2 space-y-2">
                {f.messages.map((m) => (
                  <div key={m.id} className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    <div className="font-semibold text-[var(--text-primary)]">{m.title} <span className="text-[10px] font-normal text-[var(--text-muted)]">· {m.recipient_role === 'patient' ? '患者' : '医护'} · {formatDateTime(m.created_at)}</span></div>
                    <div className="mt-0.5">{m.body}</div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

export default MedicalFollowupDetailPage;
