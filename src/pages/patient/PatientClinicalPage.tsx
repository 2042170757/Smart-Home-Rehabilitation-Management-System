import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, ClipboardList, FileText, Info, RefreshCw, Stethoscope } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { patientApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { PatientClinicalResponse } from '../../types/auth';

export function PatientClinicalPage() {
  const [data, setData] = useState<PatientClinicalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await patientApi.clinical());
    } catch (err) {
      setError(errorMessage(err, '加载评估与参考方案失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await patientApi.clinical();
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载评估与参考方案失败，请重试'));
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
        <PageHeader title="评估与方案" subtitle="医护录入的当前有效临床资料（只读）" />
        <div className="space-y-4">
          <div className="h-32 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-48 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !data) {
    return (
      <AppShell>
        <PageHeader title="评估与方案" subtitle="医护录入的当前有效临床资料（只读）" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '暂时无法加载'}</p>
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
        title="评估与方案"
        subtitle="这里只读展示医护录入的当前有效评估与参考方案；参考方案不是执行计划，计划须经医护审核通过后才生效。"
        actions={
          <Link to="/app/home" className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]">
            返回首页
          </Link>
        }
      />

      <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-[var(--teal-200)] bg-[var(--color-info-light)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Info size={15} className="text-[var(--color-info)] mt-0.5 shrink-0" />
        <span>{data.notice}</span>
      </div>

      {data.assessments.length === 0 && data.reference_plans.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <Stethoscope size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">医护尚未录入评估与参考方案</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            完成档案后，医护会根据你的情况录入评估与参考方案；录入后会显示在这里，供你了解当前康复依据与注意事项。
          </p>
          <Link to="/app/profile" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-[var(--color-primary)] hover:underline">
            先检查我的档案 <ArrowRight size={14} />
          </Link>
        </Card>
      ) : (
        <div className="space-y-5">
          <section>
            <div className="mb-3 flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center">
                <FileText size={16} />
              </div>
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">临床评估</h2>
                <p className="text-[11px] text-[var(--text-muted)]">当前有效版本 {data.assessments.length} 份</p>
              </div>
            </div>
            {data.assessments.length === 0 ? (
              <Card variant="subtle" padding="md">
                <p className="text-sm text-[var(--text-secondary)]">暂无当前有效评估。</p>
              </Card>
            ) : (
              <div className="space-y-3">
                {data.assessments.map((a) => (
                  <Card key={a.id} variant="default" padding="lg">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[var(--text-primary)]">{formatDateTime(a.assessed_at)}</span>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">{a.source}</span>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-success-light)] text-[var(--color-success)]">当前有效</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--text-muted)]">评估人：{a.assessor_name || '医护团队'}</div>
                    <div className="mt-3 grid sm:grid-cols-2 gap-2.5 text-xs">
                      <Block label="健康概况" value={a.health_summary} />
                      <Block label="功能与活动情况" value={a.functional_status} />
                      <Block label="康复目标" value={a.rehab_goals} />
                      <Block label="禁忌 / 注意事项" value={a.precautions} />
                    </div>
                    {a.notes && <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">补充备注：</span>{a.notes}</p>}
                    {a.correction_reason && <p className="mt-2 text-[11px] text-[var(--text-muted)]">版本说明：{a.correction_reason}</p>}
                  </Card>
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-3 flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center">
                <ClipboardList size={16} />
              </div>
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">参考方案</h2>
                <p className="text-[11px] text-[var(--text-muted)]">当前有效版本 {data.reference_plans.length} 份 · 不直接成为执行计划</p>
              </div>
            </div>
            {data.reference_plans.length === 0 ? (
              <Card variant="subtle" padding="md">
                <p className="text-sm text-[var(--text-secondary)]">暂无当前有效参考方案。</p>
              </Card>
            ) : (
              <div className="space-y-3">
                {data.reference_plans.map((r) => (
                  <Card key={r.id} variant="default" padding="lg">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[var(--text-primary)]">{r.title}</span>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-success-light)] text-[var(--color-success)]">当前有效</span>
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--text-muted)]">来源：{r.source} · 登记人：{r.recorder_name || '医护团队'} · {formatDateTime(r.created_at)}</div>
                    <div className="mt-3 grid sm:grid-cols-2 gap-2.5 text-xs">
                      <Block label="适用目标" value={r.target_goals} />
                      <Block label="建议活动" value={r.activities} />
                      <Block label="频次 / 时长 / 强度" value={`${r.frequency}；${r.duration}；${r.intensity}`} />
                      <Block label="注意事项" value={r.precautions} />
                    </div>
                    {r.attachment_name && <p className="mt-2 text-[11px] text-[var(--text-muted)]">附件（仅登记名称）：{r.attachment_name}</p>}
                  </Card>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}

function Block({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
      <div className="text-[10px] font-semibold text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{value}</div>
    </div>
  );
}

export default PatientClinicalPage;
