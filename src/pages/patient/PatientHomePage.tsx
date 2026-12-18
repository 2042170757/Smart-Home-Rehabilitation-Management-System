import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, BellRing, CalendarCheck, CheckCircle2, ClipboardList, HeartPulse, RefreshCw, ShieldCheck } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { useAuthStore } from '../../stores/authStore';
import type { PatientHomeResponse } from '../../types/auth';

export function PatientHomePage() {
  const storePatient = useAuthStore((s) => s.patient);
  const [data, setData] = useState<PatientHomeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await patientApi.home();
      setData(result);
    } catch (err) {
      setError(errorMessage(err, '加载首页失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await patientApi.home();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载首页失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!loading && !error && data && !data.patient.profile_complete) {
    return <Navigate to="/app/profile" replace />;
  }

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="首页" subtitle="你的康复管理入口" />
        <div className="space-y-4">
          <div className="h-48 rounded-3xl bg-white/70 animate-pulse" />
          <div className="grid sm:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-28 rounded-2xl bg-white/70 animate-pulse" />
            ))}
          </div>
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="首页" subtitle="你的康复管理入口" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '暂时无法加载首页'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const { account, patient, preference } = data;
  const clinicalDone = (data.summary.assessments ?? 0) > 0 && (data.summary.reference_plans ?? 0) > 0;
  const planDone = data.summary.active_plan_id != null;
  const todayTasks = data.summary.today_tasks ?? 0;
  const unreadMessages = data.summary.unread_messages ?? 0;
  const steps = [
    { key: 'account', title: '账号审核通过', desc: '管理员已通过患者/家属账号注册审核', state: 'done' as const },
    { key: 'profile', title: '完善患者档案', desc: '补全档案并设置提醒偏好，档案状态为“完整”', state: 'done' as const },
    {
      key: 'clinical',
      title: '医护录入评估与参考方案',
      desc: clinicalDone ? '已录入，可在「评估与方案」查看当前有效内容（只读）' : '等待医护录入评估与参考方案；录入后可在「评估与方案」查看',
      state: clinicalDone ? ('done' as const) : ('next' as const),
    },
    {
      key: 'plan',
      title: '计划草案审核生效',
      desc: planDone ? `当前生效计划 v${data.summary.active_plan_version_no ?? '—'}，可在「康复计划」查看全部任务与今日安排` : '人工或 AI 草案经医护审核通过后，才会生成任务',
      state: planDone ? ('done' as const) : clinicalDone ? ('next' as const) : ('todo' as const),
    },
    { key: 'feedback', title: '执行任务与反馈', desc: planDone ? '在「康复计划」填写已完成/部分完成/未完成反馈；24 小时内可更正，身体不适立即进入医护高优跟进' : '在手机上完成三态反馈、查看消息与跟进', state: planDone ? ('next' as const) : ('todo' as const) },
  ];

  return (
    <AppShell>
      <PageHeader
        title={`你好，${account.display_name}`}
        subtitle="欢迎使用家康。当前已开放账号、档案、评估/方案与康复计划（含今日任务）；下面是你接下来会经历的康复管理流程。"
        actions={
          <>
            <Link
              to="/app/plan"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]"
            >
              <CalendarCheck size={16} />
              康复计划
            </Link>
            <Link
              to="/app/profile"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-sm font-semibold hover:bg-[var(--bg-hover)]"
            >
              我的档案
            </Link>
          </>
        }
      />

      <Card variant="elevated" padding="lg" className="mb-5 bg-gradient-to-br from-[var(--ink-green-50)] via-white to-[var(--teal-50)] border-[var(--ink-green-100)]">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5 justify-between">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[var(--ink-green-600)] to-[var(--teal-600)] text-white flex items-center justify-center shrink-0 shadow-sm">
              <HeartPulse size={26} />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-success-light)] text-[var(--color-success)] px-2.5 py-1 text-xs font-semibold">
                <ShieldCheck size={13} />
                账号已审核 · 档案已完整
              </div>
              <h2 className="mt-2 text-xl font-extrabold tracking-tight text-[var(--text-primary)]">
                {patient.name}，欢迎开始家庭康复管理
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)] max-w-xl">
                {data.notice}
              </p>
            </div>
          </div>
          <div className="rounded-2xl bg-white/80 border border-white px-4 py-3 min-w-[170px]">
            <div className="text-[11px] text-[var(--text-muted)]">患者编号</div>
            <div className="text-base font-mono font-bold text-[var(--text-primary)]">{patient.patient_code}</div>
            <div className="mt-1 text-[11px] text-[var(--text-muted)]">
              {patient.sex_label} · {patient.age != null ? `${patient.age} 岁` : '年龄未填'}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid sm:grid-cols-3 gap-4 mb-5">
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-muted)]">档案完整度</span>
            <CheckCircle2 size={17} className="text-[var(--color-success)]" />
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-primary)]">已完整</div>
          <Link to="/app/profile" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
            查看或修改档案 <ArrowRight size={13} />
          </Link>
        </Card>
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-muted)]">今日任务</span>
            <ClipboardList size={17} className="text-[var(--text-muted)]" />
          </div>
          {planDone ? (
            <>
              <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-primary)]">{todayTasks} <span className="text-sm font-semibold text-[var(--text-secondary)]">项待执行</span></div>
              <Link to="/app/plan" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
                查看今日任务 <ArrowRight size={13} />
              </Link>
            </>
          ) : (
            <>
              <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-tertiary)]">待开放</div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">计划审核生效后，这里会出现今日任务与执行入口。</p>
            </>
          )}
        </Card>
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-muted)]">站内消息</span>
            <BellRing size={17} className="text-[var(--text-muted)]" />
          </div>
          <div className={`mt-1.5 text-2xl font-extrabold ${unreadMessages > 0 ? 'text-[var(--color-primary)]' : 'text-[var(--text-primary)]'}`}>
            {unreadMessages} <span className="text-sm font-semibold text-[var(--text-secondary)]">条未读</span>
          </div>
          <Link to="/app/messages" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
            查看消息中心 <ArrowRight size={13} />
          </Link>
        </Card>
      </div>

      <div className="grid lg:grid-cols-[1fr_0.72fr] gap-5 items-start">
        <Card variant="default" padding="lg">
          <h2 className="text-base font-bold text-[var(--text-primary)]">接下来会发生什么</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">当前已开放账号、档案、评估/方案与康复计划；后续切片会让任务反馈与消息跟进逐步可用。</p>
          <ol className="mt-4 space-y-3">
            {steps.map((step, index) => (
              <li key={step.key} className="flex items-start gap-3">
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                    step.state === 'done'
                      ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                      : step.state === 'next'
                        ? 'bg-[var(--color-primary-light)] text-[var(--color-primary)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {step.state === 'done' ? <CheckCircle2 size={15} /> : index + 1}
                </div>
                <div className="min-w-0">
                  <div className={`text-sm font-semibold ${step.state === 'done' ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                    {step.title}
                    {step.state === 'done' && <span className="ml-2 text-[11px] font-medium text-[var(--color-success)]">已完成</span>}
                    {step.state === 'next' && <span className="ml-2 text-[11px] font-medium text-[var(--color-primary)]">下一步（后续切片）</span>}
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">{step.desc}</div>
                </div>
              </li>
            ))}
          </ol>
        </Card>

        <div className="space-y-5">
          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">我的提醒偏好</h2>
            {preference ? (
              <>
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5">
                    <div className="text-[var(--text-muted)]">站内提醒</div>
                    <div className="mt-1 font-semibold text-[var(--text-primary)]">{preference.allow_reminders ? '已同意接收' : '已关闭'}</div>
                  </div>
                  <div className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5">
                    <div className="text-[var(--text-muted)]">允许时段</div>
                    <div className="mt-1 font-semibold text-[var(--text-primary)]">{preference.allowed_start}–{preference.allowed_end}</div>
                  </div>
                  <div className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5">
                    <div className="text-[var(--text-muted)]">每日上限 / 间隔</div>
                    <div className="mt-1 font-semibold text-[var(--text-primary)]">{preference.daily_limit} 条 / {preference.min_interval_minutes} 分钟</div>
                  </div>
                  <div className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5">
                    <div className="text-[var(--text-muted)]">当前版本</div>
                    <div className="mt-1 font-semibold text-[var(--text-primary)]">v{preference.version}</div>
                  </div>
                </div>
                <Link to="/app/profile" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
                  调整提醒偏好 <ArrowRight size={13} />
                </Link>
              </>
            ) : (
              <p className="mt-2 text-xs text-[var(--text-muted)]">暂无偏好记录。</p>
            )}
          </Card>

          <Card variant="default" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">我的资料</h2>
            <dl className="mt-3 space-y-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)] shrink-0">患者姓名</dt>
                <dd className="font-medium text-[var(--text-primary)] text-right">{patient.name}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)] shrink-0">性别 / 年龄</dt>
                <dd className="font-medium text-[var(--text-primary)] text-right">
                  {patient.sex_label} · {patient.age != null ? `${patient.age} 岁` : '未填'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--text-muted)] shrink-0">联系方式</dt>
                <dd className="font-medium text-[var(--text-primary)] text-right break-all">{patient.contact || '未填'}</dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">健康概况</dt>
                <dd className="mt-1 leading-relaxed text-[var(--text-secondary)] line-clamp-3">{patient.health_summary || '—'}</dd>
              </div>
            </dl>
            <Link to="/app/profile" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline">
              查看完整档案 <ArrowRight size={13} />
            </Link>
          </Card>
        </div>
      </div>

      {storePatient && storePatient.id !== patient.id && (
        <p className="mt-4 text-[11px] text-[var(--text-danger)]">账号与档案状态不一致，请刷新页面。</p>
      )}
    </AppShell>
  );
}

export default PatientHomePage;
