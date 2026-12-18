import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, BellRing, CheckCheck, ClipboardList, Info, RefreshCw } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { MessagesResponse } from '../../types/rules';

export function PatientMessagesPage() {
  const [data, setData] = useState<MessagesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setData(await patientApi.messages());
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await patientApi.messages();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载消息失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  const markOne = async (id: number) => {
    try {
      await patientApi.readMessage(id);
      await load();
    } catch (err) {
      setError(errorMessage(err, '标记已读失败'));
    }
  };

  const markAll = async () => {
    try {
      const res = await patientApi.readAllMessages();
      setNotice(res.message);
      await load();
    } catch (err) {
      setError(errorMessage(err, '全部已读失败'));
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="消息中心" subtitle="站内提醒、核实与跟进通知" />
        <div className="space-y-4">
          <div className="h-24 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-56 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="消息中心" subtitle="站内提醒、核实与跟进通知" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '无法加载消息'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <PageHeader
        title="消息中心"
        subtitle="唯一的站内消息渠道：任务提醒（受提醒偏好约束）、无反馈核实、提醒调整通知与不适回执；不承诺即时触达或急救。"
        actions={
          data.unread_count > 0 ? (
            <Button variant="secondary" size="sm" icon={<CheckCheck size={14} />} onClick={() => void markAll()}>
              全部已读
            </Button>
          ) : undefined
        }
      />
      <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Info size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>自动提醒仅在你当前允许的时段发送，并遵守免打扰、每日上限与最小间隔；关闭提醒后不会再发送自动提醒，但待办与人工跟进仍会保留。交易性通知（如不适回执、提醒调整）不占自动提醒配额。当前未读 <b>{data.unread_count}</b> 条。</span>
      </div>
      {notice && <div role="status" className="mb-4 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">{notice}</div>}
      {data.messages.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <BellRing size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">暂无站内消息</h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">计划生效、提醒调整、无反馈核实或身体不适回执会显示在这里。</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {data.messages.map((m) => {
            const inner = (
              <div className="flex items-start gap-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${m.auto_reminder ? 'bg-[var(--color-primary-light)] text-[var(--color-primary)]' : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'}`}>
                  {m.template === 'followup_assigned' ? <ClipboardList size={18} /> : <BellRing size={18} />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[var(--text-primary)]">{m.title}</span>
                    {!m.is_read && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-danger-light)] text-[var(--color-danger)]">未读</span>}
                    {m.auto_reminder && <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">自动提醒</span>}
                    <span className="text-[11px] text-[var(--text-muted)]">{formatDateTime(m.created_at)}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">{m.body}</p>
                  {m.link && <span className="mt-1 inline-block text-[11px] font-semibold text-[var(--color-primary)]">查看相关记录 →</span>}
                </div>
              </div>
            );
            return (
              <Card key={m.id} variant="default" padding="md" className={m.is_read ? '' : 'border-[var(--color-primary-border,var(--teal-200))] bg-[var(--ink-green-50)]/40'}>
                {m.link ? (
                  <Link to={m.link} onClick={() => { if (!m.is_read) void markOne(m.id); }} className="block">
                    {inner}
                  </Link>
                ) : (
                  inner
                )}
                {!m.is_read && !m.link && (
                  <button type="button" onClick={() => void markOne(m.id)} className="mt-2 text-[11px] font-semibold text-[var(--color-primary)] hover:underline">
                    标记已读
                  </button>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}

export default PatientMessagesPage;
