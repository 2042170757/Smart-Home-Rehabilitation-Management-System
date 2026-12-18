import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, RefreshCw, Search, Stethoscope, UserRound } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime } from '../../lib/display';
import type { MedicalPatientSummary } from '../../types/auth';

export function MedicalPatientsPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [patients, setPatients] = useState<MedicalPatientSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (q: string) => {
    setLoading(true);
    setError('');
    try {
      const result = await medicalApi.patients(q);
      setPatients(result.patients);
    } catch (err) {
      setError(errorMessage(err, '加载患者列表失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.patients('');
        if (!cancelled) setPatients(result.patients);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载患者列表失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setSubmittedQuery(query.trim());
    void load(query);
  };

  return (
    <AppShell>
      <PageHeader
        title="患者列表"
        subtitle="所有审核通过的医护账号均可查看全部患者；待审核/已拒绝账号的患者不在此列。"
      />

      <Card variant="default" padding="md" className="mb-4">
        <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
          <label htmlFor="patient-search" className="sr-only">
            搜索患者
          </label>
          <div className="relative flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              id="patient-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索患者姓名、患者编号、账号或姓名"
              className="w-full h-10 rounded-xl border border-[var(--border-default)] bg-white pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]"
            />
          </div>
          <Button type="submit" variant="secondary" size="md" icon={<Search size={15} />}>
            搜索
          </Button>
          {submittedQuery && (
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={() => {
                setQuery('');
                setSubmittedQuery('');
                void load('');
              }}
            >
              清除
            </Button>
          )}
        </form>
      </Card>

      {loading ? (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-44 rounded-2xl bg-white/70 animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error}</p>
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load(submittedQuery)}>
              重新加载
            </Button>
          </div>
        </Card>
      ) : patients.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <Stethoscope size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">
            {submittedQuery ? '没有找到匹配的患者' : '暂无已审核的患者'}
          </h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            {submittedQuery ? '可以尝试换一个关键词，或清除搜索查看全部患者。' : '患者/家属注册并通过管理员审核后，会出现在这里。'}
          </p>
          {submittedQuery && (
            <div className="mt-4 flex justify-center">
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery('');
                  setSubmittedQuery('');
                  void load('');
                }}
              >
                查看全部患者
              </Button>
            </div>
          )}
        </Card>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>
              共 <strong className="text-[var(--text-primary)]">{patients.length}</strong> 位患者
              {submittedQuery ? `（关键词：${submittedQuery}）` : ''}
            </span>
            <span>点击卡片查看档案；可协助修改患者档案</span>
          </div>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {patients.map((patient) => (
              <Card
                key={patient.patient_id}
                variant="interactive"
                padding="md"
                className="flex flex-col"
                onClick={() => navigate(`/workbench/patients/${patient.patient_id}`)}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center font-bold text-base shrink-0">
                      {(patient.name || '患').slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-bold text-[var(--text-primary)] truncate">{patient.name}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-muted)] font-mono">{patient.patient_code}</div>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
                      patient.profile_complete
                        ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                        : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
                    }`}
                  >
                    {patient.profile_complete ? '档案完整' : '档案待补全'}
                  </span>
                </div>

                <div className="mt-3.5 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">性别 / 年龄</div>
                    <div className="mt-0.5 font-medium text-[var(--text-primary)]">
                      {patient.sex_label} · {patient.age != null ? `${patient.age} 岁` : '未填'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">账号</div>
                    <div className="mt-0.5 font-medium text-[var(--text-primary)] truncate">{patient.username}</div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">联系方式</div>
                    <div className="mt-0.5 font-medium text-[var(--text-primary)] truncate">{patient.contact || '未填'}</div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">建档时间</div>
                    <div className="mt-0.5 font-medium text-[var(--text-primary)]">{formatDateTime(patient.created_at).slice(0, 10)}</div>
                  </div>
                </div>

                <div className="mt-3.5 pt-3 border-t border-[var(--border-light)] flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                    <UserRound size={13} />
                    患者/家属共享账号
                  </span>
                  <Link
                    to={`/workbench/patients/${patient.patient_id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1 font-semibold text-[var(--color-primary)] hover:underline"
                  >
                    查看档案 <ArrowRight size={13} />
                  </Link>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </AppShell>
  );
}

export default MedicalPatientsPage;
