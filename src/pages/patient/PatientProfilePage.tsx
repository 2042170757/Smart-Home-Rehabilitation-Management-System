import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Clock, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { ProfileForm } from '../../components/ProfileForm';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { useAuthStore } from '../../stores/authStore';
import { formatDateTime } from '../../lib/display';
import type { PatientProfileResponse, Preference, PreferencesPayload, ProfilePayload } from '../../types/auth';

const inputClass =
  'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';

function PreferenceForm({
  initial,
  onSaved,
}: {
  initial: Preference;
  onSaved: (pref: Preference, history: Preference[]) => void;
}) {
  const [allowReminders, setAllowReminders] = useState(initial.allow_reminders);
  const [allowedStart, setAllowedStart] = useState(initial.allowed_start);
  const [allowedEnd, setAllowedEnd] = useState(initial.allowed_end);
  const [dailyLimit, setDailyLimit] = useState<number | ''>(initial.daily_limit);
  const [minInterval, setMinInterval] = useState<number | ''>(initial.min_interval_minutes);
  const [quietStart, setQuietStart] = useState(initial.quiet_start);
  const [quietEnd, setQuietEnd] = useState(initial.quiet_end);
  const [allowAi, setAllowAi] = useState(initial.allow_ai);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!allowedStart || !allowedEnd || !quietStart || !quietEnd) return setError('请完整填写提醒时段与免打扰时段');
    if (allowedStart >= allowedEnd) return setError('允许提醒的开始时间必须早于结束时间');
    if (dailyLimit === '' || dailyLimit < 1 || dailyLimit > 10) return setError('每日自动提醒上限需为 1–10 条');
    if (minInterval === '' || minInterval < 15 || minInterval > 720) return setError('最小提醒间隔需为 15–720 分钟');
    const payload: PreferencesPayload = {
      allow_reminders: allowReminders,
      allowed_start: allowedStart,
      allowed_end: allowedEnd,
      daily_limit: Number(dailyLimit),
      min_interval_minutes: Number(minInterval),
      quiet_start: quietStart,
      quiet_end: quietEnd,
      allow_ai: allowAi,
    };
    setSaving(true);
    try {
      const result = await patientApi.updatePreferences(payload);
      onSaved(result.preference, result.history);
    } catch (err) {
      setError(errorMessage(err, '保存提醒偏好失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <div className="space-y-3">
        <label className="flex items-start gap-3 rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-3 cursor-pointer">
          <input type="checkbox" checked={allowReminders} onChange={(e) => setAllowReminders(e.target.checked)} className="mt-1 accent-[var(--color-primary)]" />
          <span>
            <span className="block text-sm font-semibold text-[var(--text-primary)]">同意接收站内提醒</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-secondary)]">
              关闭后将不发送任务提醒与无反馈核实等自动消息；人工待办不受影响。
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3 rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-3 cursor-pointer">
          <input type="checkbox" checked={allowAi} onChange={(e) => setAllowAi(e.target.checked)} className="mt-1 accent-[var(--color-primary)]" />
          <span>
            <span className="block text-sm font-semibold text-[var(--text-primary)]">允许 AI 辅助计划草案与阶段分析</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-secondary)]">
              关闭后，不将你的健康数据用于 AI 生成草案/分析；医护仍可人工编写计划。
            </span>
          </span>
        </label>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="pref-allowed-start" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            允许提醒开始时间
          </label>
          <input id="pref-allowed-start" type="time" value={allowedStart} onChange={(e) => setAllowedStart(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="pref-allowed-end" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            允许提醒结束时间
          </label>
          <input id="pref-allowed-end" type="time" value={allowedEnd} onChange={(e) => setAllowedEnd(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="pref-daily" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            每日自动提醒上限（1–10 条）
          </label>
          <input id="pref-daily" type="number" min={1} max={10} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value === '' ? '' : Number(e.target.value))} className={inputClass} />
        </div>
        <div>
          <label htmlFor="pref-interval" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            最小提醒间隔（15–720 分钟）
          </label>
          <input id="pref-interval" type="number" min={15} max={720} value={minInterval} onChange={(e) => setMinInterval(e.target.value === '' ? '' : Number(e.target.value))} className={inputClass} />
        </div>
        <div>
          <label htmlFor="pref-quiet-start" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            免打扰开始时间
          </label>
          <input id="pref-quiet-start" type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="pref-quiet-end" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            免打扰结束时间
          </label>
          <input id="pref-quiet-end" type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} className={inputClass} />
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-xl bg-[var(--color-info-light)] border border-[var(--teal-200)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Info size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>
          自动调整提醒只会在当前偏好范围内<strong className="text-[var(--text-primary)]">移动未来提醒时间</strong>，不会自动增加提醒次数；同一跟进最多自动调整 1 次，超出范围或无可行时段时转人工确认。
        </span>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-[var(--text-muted)]">当前版本 v{initial.version}</span>
        <Button type="submit" loading={saving} size="md">
          保存提醒偏好
        </Button>
      </div>
    </form>
  );
}

export function PatientProfilePage() {
  const setPatient = useAuthStore((s) => s.setPatient);
  const storePatient = useAuthStore((s) => s.patient);
  const [data, setData] = useState<PatientProfileResponse | null>(null);
  const [pref, setPref] = useState<Preference | null>(null);
  const [history, setHistory] = useState<Preference[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [profile, preferences] = await Promise.all([patientApi.getProfile(), patientApi.getPreferences()]);
      setData(profile);
      setPref(preferences.current);
      setHistory(preferences.history);
      setPatient(profile.patient);
    } catch (err) {
      setLoadError(errorMessage(err, '加载档案失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const [profile, preferences] = await Promise.all([patientApi.getProfile(), patientApi.getPreferences()]);
        if (cancelled) return;
        setData(profile);
        setPref(preferences.current);
        setHistory(preferences.history);
        setPatient(profile.patient);
      } catch (err) {
        if (!cancelled) setLoadError(errorMessage(err, '加载档案失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [setPatient]);

  const handleSaveProfile = async (payload: ProfilePayload) => {
    setNotice('');
    const result = await patientApi.updateProfile(payload);
    setData(result);
    setPatient(result.patient);
    setNotice(result.profile_complete ? '患者档案已保存，档案已完整。' : '患者档案已保存，还有缺项需继续补全。');
  };

  const handlePreferencesSaved = (next: Preference, nextHistory: Preference[]) => {
    setPref(next);
    setHistory(nextHistory);
    setNotice(`提醒偏好已保存，当前版本 v${next.version}。`);
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="我的档案" subtitle="完善患者信息与提醒偏好" />
        <div className="grid gap-4">
          <div className="h-36 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-72 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (loadError || !data) {
    return (
      <AppShell>
        <PageHeader title="我的档案" subtitle="完善患者信息与提醒偏好" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{loadError || '未找到档案信息'}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  const { patient, missing_fields, profile_complete } = data;

  return (
    <AppShell>
      <PageHeader
        title="我的档案"
        subtitle="患者与家属共用一个账号；请确保档案真实、完整，便于医护制定与审核康复计划。"
        actions={
          profile_complete ? (
            <Link
              to="/app/home"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]"
            >
              返回首页
            </Link>
          ) : undefined
        }
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {!profile_complete && (
        <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-4 py-3.5 text-sm text-[var(--status-amber-700)]">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-semibold">档案尚未完整</div>
            <div className="mt-0.5 text-xs leading-relaxed">
              还缺：{missing_fields.map((m) => m.label).join('、')}。补全并保存后，档案完整度才会通过；医护端可见你的档案。
            </div>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-[1fr_0.62fr] gap-5 items-start">
        <div className="space-y-5">
          <Card variant="default" padding="lg">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">患者档案</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  患者编号 {patient.patient_code} · 最近更新 {formatDateTime(patient.updated_at)}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                  profile_complete
                    ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                    : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
                }`}
              >
                {profile_complete ? <CheckCircle2 size={13} /> : <Clock size={13} />}
                {profile_complete ? '档案完整' : '待补全'}
              </span>
            </div>
            <ProfileForm key={patient.updated_at || patient.id} initial={patient} onSave={handleSaveProfile} submitLabel="保存患者档案" />
          </Card>

          <Card variant="default" padding="lg">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">提醒偏好与 AI 使用同意</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  每次保存都会生成新版本，历史版本保留；自动动作以当前有效版本为准。
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
                <ShieldCheck size={13} />
                当前 v{pref?.version ?? '—'}
              </span>
            </div>
            {pref ? (
              <PreferenceForm key={pref.version} initial={pref} onSaved={handlePreferencesSaved} />
            ) : (
              <p className="text-sm text-[var(--text-muted)]">当前账号暂无偏好版本，请联系管理员。</p>
            )}
          </Card>
        </div>

        <div className="space-y-5 lg:sticky lg:top-5">
          <Card variant="subtle" padding="lg">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">为什么需要这些信息？</h3>
            <ul className="mt-3 space-y-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <li className="flex gap-2"><span className="text-[var(--color-primary)] font-bold">1</span><span>档案完整是有权限医护生成与审核康复计划的前提；缺项会阻塞 AI 草案。</span></li>
              <li className="flex gap-2"><span className="text-[var(--color-primary)] font-bold">2</span><span>提醒偏好决定站内提醒是否发送、何时发送、每天最多几条；超出范围的调整会被拒绝并转人工。</span></li>
              <li className="flex gap-2"><span className="text-[var(--color-primary)] font-bold">3</span><span>只有你允许 AI 时，系统才会将最小必要的健康信息用于生成草案/分析；医护仍可人工编写。</span></li>
            </ul>
          </Card>

          <Card variant="default" padding="lg">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">偏好版本记录</h3>
            <div className="mt-3 space-y-2">
              {history.slice(0, 5).map((item) => (
                <div key={item.version} className="flex items-start justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      v{item.version} {item.version === pref?.version && <span className="ml-1 text-[10px] text-[var(--color-primary)]">当前</span>}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                      提醒 {item.allow_reminders ? '开' : '关'} · {item.allowed_start}–{item.allowed_end} · 每日 {item.daily_limit} 条 · 间隔 {item.min_interval_minutes} 分钟
                      <br />
                      免打扰 {item.quiet_start}–{item.quiet_end} · AI {item.allow_ai ? '允许' : '不允许'}
                    </div>
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] text-right shrink-0">{formatDateTime(item.created_at)}</div>
                </div>
              ))}
            </div>
            {history.length > 5 && <p className="mt-2 text-[11px] text-[var(--text-muted)]">共 {history.length} 个版本，仅显示最近 5 个。</p>}
          </Card>

          {storePatient && (
            <p className="px-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
              当前账号：{data.account.display_name}（{data.account.username}）。患者与家属共用一个账号，提交反馈时可选本人/家属代填（后续切片开放）。
            </p>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export default PatientProfilePage;
