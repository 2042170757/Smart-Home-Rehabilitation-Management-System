import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw, Save, Settings } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { adminApiExtra } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { AdminConfigResponse, RuleConfig } from '../../types/rules';

const NUM = 'w-full h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]';

export function AdminConfigPage() {
  const [data, setData] = useState<AdminConfigResponse | null>(null);
  const [config, setConfig] = useState<RuleConfig | null>(null);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await adminApiExtra.config();
      setData(result);
      setConfig(JSON.parse(JSON.stringify(result.current.config)) as RuleConfig);
    } catch (err) {
      setError(errorMessage(err, '加载配置失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await adminApiExtra.config();
        if (cancelled) return;
        setData(result);
        setConfig(JSON.parse(JSON.stringify(result.current.config)) as RuleConfig);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载配置失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  const setRuleNum = (path: string, value: number) => {
    setConfig((prev) => {
      if (!prev) return prev;
      const next = JSON.parse(JSON.stringify(prev)) as RuleConfig;
      const rules = next.rules as unknown as Record<string, Record<string, unknown>>;
      if (path.startsWith('T-')) {
        const [code, field] = path.split('.');
        rules[code][field] = value;
      } else {
        (next.rules as unknown as Record<string, unknown>)[path] = value;
      }
      return next;
    });
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!config) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await adminApiExtra.updateConfig(config, note.trim() || '管理员更新规则配置');
      setData(result);
      setConfig(JSON.parse(JSON.stringify(result.current.config)) as RuleConfig);
      setNote('');
      setNotice(result.message);
    } catch (err) {
      setError(errorMessage(err, '保存配置失败，请检查取值'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="系统配置" subtitle="规则阈值、冷却与消息模板的版本化管理" />
        <div className="h-72 rounded-2xl bg-white/70 animate-pulse" />
      </AppShell>
    );
  }

  if (error && !data) {
    return (
      <AppShell>
        <PageHeader title="系统配置" subtitle="规则阈值、冷却与消息模板的版本化管理" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error}</p>
          <div className="mt-4 flex justify-center"><Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>重新加载</Button></div>
        </Card>
      </AppShell>
    );
  }

  if (!data || !config) return null;

  return (
    <AppShell>
      <PageHeader
        title="系统配置"
        subtitle="仅管理员可修改规则阈值/冷却/提醒前移与消息模板；每次保存新增版本，旧版本保留并继续被历史触发/消息引用。管理员不访问临床数据。"
        actions={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void load()}>刷新</Button>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Settings size={15} className="text-[var(--color-info)]" />
        <span>当前生效配置：<b>v{data.current.version_no}</b>（{data.current.note || '—'}）。以下阈值为演示初值、非临床标准；修改只影响之后的新触发，不改写历史跟进/消息所引用的版本。</span>
      </div>
      {notice && <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]"><CheckCircle2 size={16} className="mt-0.5 shrink-0" /><span>{notice}</span></div>}
      {error && <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error}</span></div>}

      <form onSubmit={handleSave} className="grid lg:grid-cols-[1fr_0.58fr] gap-5 items-start">
        <div className="space-y-5">
          <Card variant="default" padding="lg">
            <h2 className="text-base font-bold text-[var(--text-primary)]">规则阈值与观察窗</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">T-01 不适高优不受冷却限制、不做阈值；T-05 无反馈只核实、不判未完成。所有数值会被后端再次校验。</p>
            <div className="mt-4 grid sm:grid-cols-2 gap-4">
              <RuleBox code="T-02" title="多次忘记 → 同意范围内调整提醒 / 人工确认">
                <Field label="T-02 忘记触发阈值（次）" value={config.rules['T-02'].threshold} onChange={(v) => setRuleNum('T-02.threshold', v)} />
                <Field label="T-02 观察窗（天）" value={config.rules['T-02'].window_days} onChange={(v) => setRuleNum('T-02.window_days', v)} />
              </RuleBox>
              <RuleBox code="T-03" title="不理解动作 → 护理讲解 / 示范确认">
                <Field label="T-03 不理解触发阈值（次）" value={config.rules['T-03'].threshold} onChange={(v) => setRuleNum('T-03.threshold', v)} />
                <Field label="T-03 观察窗（天）" value={config.rules['T-03'].window_days} onChange={(v) => setRuleNum('T-03.window_days', v)} />
              </RuleBox>
              <RuleBox code="T-04" title="时间不合适 → 协商安排（可先自动调提醒）">
                <Field label="T-04 时间不合适触发阈值（次）" value={config.rules['T-04'].threshold} onChange={(v) => setRuleNum('T-04.threshold', v)} />
                <Field label="T-04 观察窗（天）" value={config.rules['T-04'].window_days} onChange={(v) => setRuleNum('T-04.window_days', v)} />
              </RuleBox>
              <RuleBox code="T-06" title="其他/原因不明 → 人工复核（不贴不依从标签）">
                <Field label="T-06 原因不明触发阈值（次）" value={config.rules['T-06'].threshold} onChange={(v) => setRuleNum('T-06.threshold', v)} />
                <Field label="T-06 观察窗（天）" value={config.rules['T-06'].window_days} onChange={(v) => setRuleNum('T-06.window_days', v)} />
              </RuleBox>
            </div>
          </Card>

          <Card variant="default" padding="lg">
            <h2 className="text-base font-bold text-[var(--text-primary)]">T-05 核实、冷却与自动提醒</h2>
            <div className="mt-4 grid sm:grid-cols-2 gap-4">
              <Field label="T-05 无反馈宽限（小时）" value={config.rules['T-05'].grace_hours} onChange={(v) => setRuleNum('T-05.grace_hours', v)} />
              <Field label="跟进解决后冷却（小时）" value={config.rules.cooldown_hours} onChange={(v) => setRuleNum('cooldown_hours', v)} />
              <Field label="每次自动提醒前移（分钟）" value={config.rules.reminder_shift_minutes} onChange={(v) => setRuleNum('reminder_shift_minutes', v)} />
              <div className="flex flex-col justify-end gap-2">
                <label className="flex items-start gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input type="checkbox" checked={config.rules.auto_adjust} onChange={(e) => setConfig({ ...config, rules: { ...config.rules, auto_adjust: e.target.checked } })} className="mt-0.5 accent-[var(--color-primary)]" />
                  <span><b className="text-[var(--text-primary)]">允许同意范围内自动调整提醒</b><br />仅移动提醒时间，不改变任务执行时间、不自动加频；同一跟进最多 1 次。</span>
                </label>
                <label className="flex items-start gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <input type="checkbox" checked={config.rules.verify_once} onChange={(e) => setConfig({ ...config, rules: { ...config.rules, verify_once: e.target.checked } })} className="mt-0.5 accent-[var(--color-primary)]" />
                  <span><b className="text-[var(--text-primary)]">T-05 每个任务仅核实一次</b><br />不重复发核实消息；补录成功后仍需人工处理/关闭。</span>
                </label>
              </div>
            </div>
            <div className="mt-4">
              <label htmlFor="config-note" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">本版配置说明（写入版本历史与审计）</label>
              <input id="config-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className={NUM} placeholder="例如：调整 T-02 阈值用于演示" />
            </div>
            <div className="mt-4 flex justify-end">
              <Button type="submit" size="md" icon={<Save size={15} />} loading={saving}>保存为新配置版本</Button>
            </div>
          </Card>

          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">消息模板（只读预览）</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">模板变量由后端校验替换；当前页面仅预览。自动提醒模板遵守患者偏好、免打扰、每日上限与最小间隔。</p>
            <div className="mt-3 grid sm:grid-cols-2 gap-2.5">
              {Object.entries(config.message_templates).map(([key, tpl]) => (
                <div key={key} className="rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  <div className="font-semibold text-[var(--text-primary)]">{tpl.title} <span className="font-mono text-[10px] text-[var(--text-muted)]">{key}</span></div>
                  <div className="mt-1">{tpl.body}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-5">
          <Card variant="default" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">配置版本历史</h2>
            <div className="mt-3 space-y-2">
              {data.history.map((h) => (
                <div key={h.version_no} className={`rounded-xl border px-3 py-2.5 text-[11px] ${h.version_no === data.current.version_no ? 'border-[var(--color-success-border)] bg-[var(--color-success-light)]/50' : 'border-[var(--border-light)] bg-[var(--bg-subtle)]'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[var(--text-primary)]">v{h.version_no}</span>
                    {h.version_no === data.current.version_no && <span className="text-[10px] font-semibold text-[var(--color-success)]">当前生效</span>}
                  </div>
                  <div className="mt-0.5 text-[var(--text-muted)]">{formatDateTime(h.created_at)}</div>
                  <div className="mt-1 leading-relaxed text-[var(--text-secondary)]">{h.note || '—'}</div>
                  <div className="mt-1 text-[var(--text-muted)]">T-02 阈值 {h.config.rules['T-02'].threshold} · 冷却 {h.config.rules.cooldown_hours}h · 前移 {h.config.rules.reminder_shift_minutes}min</div>
                </div>
              ))}
            </div>
          </Card>
          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">边界</h2>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              <li>· 修改配置只影响之后的新触发；历史跟进保留当时配置版本。</li>
              <li>· 阈值仅演示基线，不是临床标准；不可用配置放宽不适高优保护（T-01 不走阈值/冷却）。</li>
              <li>· 自动提醒只移动提醒时间，不自动加频、不自动修改计划内容。</li>
              <li>· 管理员不查看患者、反馈、计划或跟进正文；审计只显示配置版本变化。</li>
            </ul>
          </Card>
        </div>
      </form>
    </AppShell>
  );
}

function RuleBox({ code, title, children }: { code: string; title: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-[var(--border-light)] bg-[var(--bg-subtle)] p-3.5">
      <div className="flex items-center gap-2"><span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--color-primary-light)] text-[var(--color-primary)] text-[10px] font-bold">{code}</span><span className="text-xs font-semibold text-[var(--text-primary)]">{title}</span></div>
      <div className="mt-2.5 grid grid-cols-2 gap-2.5">{children}</div>
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
      {label}
      <input type="number" value={value} onChange={(e) => onChange(Number(e.target.value))} className={`${NUM} mt-1`} />
    </label>
  );
}

export default AdminConfigPage;
