import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, ClipboardCheck, ClipboardList, HeartPulse, RefreshCw, Stethoscope, UsersRound } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import type { MedicalHomeResponse } from '../../types/auth';

const UPCOMING = [
  { title: '待审核计划 / 调整草案', desc: '人工/AI 草案提交后进入审核队列；未审核不生效。', icon: ClipboardCheck },
  { title: '待处理跟进', desc: '规则触发的忘记、不理解、时间不合适、不适与无反馈核实任务。', icon: ClipboardList },
  { title: '高优先级不适跟进', desc: '身体不适立即进入共享待办，不受冷却抑制。', icon: HeartPulse },
];

export function MedicalHomePage() {
  const [data, setData] = useState<MedicalHomeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await medicalApi.home());
    } catch (err) {
      setError(errorMessage(err, '加载工作台失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.home();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载工作台失败，请重试'));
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
        <PageHeader title="医护工作台" subtitle="查看全部患者、处理临床与随访工作" />
        <div className="space-y-4">
          <div className="h-40 rounded-3xl bg-white/70 animate-pulse" />
          <div className="grid sm:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-32 rounded-2xl bg-white/70 animate-pulse" />
            ))}
          </div>
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="医护工作台" subtitle="查看全部患者、处理临床与随访工作" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '暂时无法加载工作台'}</p>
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
        title="医护工作台"
        subtitle="所有审核通过的医护账号共享全部患者与待办池，不设个人分管；操作会记录到具体账号。"
        actions={
          <Link
            to="/workbench/patients"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95"
          >
            <Stethoscope size={16} />
            查看患者
          </Link>
        }
      />

      <Card variant="elevated" padding="lg" className="mb-5 bg-gradient-to-br from-[var(--ink-green-50)] via-white to-[var(--teal-50)] border-[var(--ink-green-100)]">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5 justify-between">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[var(--ink-green-600)] to-[var(--teal-600)] text-white flex items-center justify-center shrink-0 shadow-sm">
              <Stethoscope size={26} />
            </div>
            <div>
              <div className="text-xs font-semibold text-[var(--color-primary)]">医护工作区 · 共享患者池</div>
              <h2 className="mt-1.5 text-xl font-extrabold tracking-tight text-[var(--text-primary)]">
                {data.account.display_name}
                {data.account.title ? `（${data.account.title}）` : ''}，欢迎回来
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)] max-w-2xl">{data.notice}</p>
            </div>
          </div>
          <Link to="/workbench/patients" className="rounded-2xl bg-white/85 border border-white px-5 py-4 min-w-[170px] hover:shadow-sm transition-shadow block">
            <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
              可见患者
              <UsersRound size={16} className="text-[var(--color-primary)]" />
            </div>
            <div className="mt-1 text-3xl font-extrabold text-[var(--text-primary)]">{data.patient_count}</div>
            <div className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)]">
              进入患者列表 <ArrowRight size={13} />
            </div>
          </Link>
        </div>
      </Card>

      <div className="grid sm:grid-cols-3 gap-4 mb-5">
        {UPCOMING.map(({ title, desc, icon: Icon }) => (
          <Card key={title} variant="default" padding="md">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">{title}</span>
              <Icon size={17} className="text-[var(--text-muted)]" />
            </div>
            <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-tertiary)]">待开放</div>
            <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">{desc}</p>
          </Card>
        ))}
      </div>

      <div className="grid lg:grid-cols-[1fr_0.72fr] gap-5 items-start">
        <Card variant="default" padding="lg">
          <h2 className="text-base font-bold text-[var(--text-primary)]">当前已开放的能力</h2>
          <div className="mt-3 space-y-2.5">
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3">
              <UsersRound size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">查看全部患者档案</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  可查看所有审核通过的患者的档案与完整度；可协助修改档案。待审核与已拒绝账号的患者不可见。
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3">
              <ShieldCheckIcon />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">账号权限与操作留痕</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  医护不能进入管理员后台、不能修改患者提醒偏好；所有账号与档案修改写入审计。
                </p>
              </div>
            </div>
          </div>
        </Card>

        <Card variant="subtle" padding="lg">
          <h2 className="text-sm font-bold text-[var(--text-primary)]">后续切片将开放</h2>
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
            <li>· 临床评估、参考方案与资料完整性检查</li>
            <li>· 康复计划草案（人工/AI）、审核与生效</li>
            <li>· 患者三态反馈、规则跟进与站内消息</li>
            <li>· 阶段画像、证据校验与计划调整审核</li>
          </ul>
          <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
            这些模块将依赖同一套权限、审计与患者档案；不会改变当前已确认的账号与共享患者池口径。
          </p>
        </Card>
      </div>
    </AppShell>
  );
}

function ShieldCheckIcon() {
  return <ClipboardCheck size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />;
}

export default MedicalHomePage;
