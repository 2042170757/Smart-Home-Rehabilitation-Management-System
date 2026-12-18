import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CalendarDays, CheckCircle2, ClipboardList, Edit3, RefreshCw, ShieldCheck, Stethoscope } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { ProfileForm } from '../../components/ProfileForm';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDate, formatDateTime } from '../../lib/display';
import type { PatientDetail, ProfilePayload } from '../../types/auth';

export function MedicalPatientDetailPage() {
  const params = useParams();
  const patientId = Number(params.patientId);
  const [detail, setDetail] = useState<PatientDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');

  const load = async () => {
    if (!Number.isFinite(patientId) || patientId <= 0) {
      setError('患者编号不合法');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      setDetail(await medicalApi.patient(patientId));
    } catch (err) {
      setError(errorMessage(err, '加载患者档案失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const result = await medicalApi.patient(patientId);
        if (!cancelled) setDetail(result);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载患者档案失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  const handleSave = async (payload: ProfilePayload) => {
    setNotice('');
    const result = await medicalApi.updatePatientProfile(patientId, payload);
    setDetail({ patient: result.patient, account: result.account, profile_complete: result.profile_complete });
    setEditing(false);
    setNotice(result.profile_complete ? '患者档案已保存，档案完整。' : '患者档案已保存，仍有缺项待补全。');
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="患者档案" subtitle="查看与协助完善患者资料" />
        <div className="space-y-4">
          <div className="h-48 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-64 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !detail) {
    return (
      <AppShell>
        <PageHeader title="患者档案" subtitle="查看与协助完善患者资料" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到患者档案'}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void load()}>
              重新加载
            </Button>
            <Link to="/workbench/patients" className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl border border-[var(--border-default)] text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
              返回患者列表
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const { patient, account, profile_complete } = detail;

  return (
    <AppShell>
      <div className="mb-3">
        <Link to="/workbench/patients" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={14} />
          返回患者列表
        </Link>
      </div>
      <PageHeader
        title={patient.name}
        subtitle={`患者编号 ${patient.patient_code} · 账号 ${account.username} · 建档 ${formatDateTime(patient.created_at).slice(0, 10)}`}
        actions={
          <button
            type="button"
            onClick={() => {
              setEditing((v) => !v);
              setNotice('');
            }}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)]"
          >
            <Edit3 size={15} />
            {editing ? '取消编辑' : '编辑档案'}
          </button>
        }
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="grid lg:grid-cols-[1fr_0.62fr] gap-5 items-start">
        <div className="space-y-5">
          {editing ? (
            <Card variant="default" padding="lg">
              <h2 className="text-base font-bold text-[var(--text-primary)]">编辑患者档案</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">医护可协助修改档案；修改前后值会写入审计。性别、出生日期、联系方式、健康概况与康复注意事项均为档案完整所必需。</p>
              <div className="mt-4">
                <ProfileForm key={`edit-${patient.updated_at || patient.id}`} initial={patient} onSave={handleSave} submitLabel="保存修改" />
              </div>
            </Card>
          ) : (
            <Card variant="default" padding="lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-[var(--text-primary)]">患者档案</h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                    profile_complete
                      ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                      : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
                  }`}
                >
                  {profile_complete ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                  {profile_complete ? '档案完整' : '档案待补全'}
                </span>
              </div>
              {!profile_complete && (
                <p className="mt-2 text-xs text-[var(--status-amber-700)]">
                  尚缺：{patient.missing_fields.map((m) => m.label).join('、')}。可提醒患者/家属补全，或由医护协助编辑。
                </p>
              )}
              <div className="mt-4 grid sm:grid-cols-2 gap-3">
                <InfoItem icon={<Stethoscope size={15} />} label="患者姓名" value={patient.name} />
                <InfoItem icon={<CalendarDays size={15} />} label="性别 / 年龄" value={`${patient.sex_label} · ${patient.age != null ? `${patient.age} 岁` : '未填'}`} />
                <InfoItem label="出生日期" value={formatDate(patient.birth_date)} />
                <InfoItem label="联系方式" value={patient.contact || '未填'} />
                <InfoItem label="居住地址" value={patient.address || '未填'} />
                <InfoItem label="紧急联系人" value={patient.emergency_contact || '未填'} />
              </div>
              <div className="mt-4 space-y-3">
                <div>
                  <div className="text-[11px] font-semibold text-[var(--text-muted)]">健康概况</div>
                  <p className="mt-1 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3 text-sm leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                    {patient.health_summary || '未填写'}
                  </p>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-[var(--text-muted)]">康复注意事项</div>
                  <p className="mt-1 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3 text-sm leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                    {patient.rehab_precautions || '未填写'}
                  </p>
                </div>
              </div>
              <p className="mt-4 text-[11px] text-[var(--text-muted)]">
                最近更新：{formatDateTime(patient.updated_at)}
              </p>
            </Card>
          )}

          <Card variant="subtle" padding="lg">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-white text-[var(--color-primary)] flex items-center justify-center shrink-0 border border-[var(--border-light)]">
                <ClipboardList size={19} />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[var(--text-primary)]">临床资料与计划（后续切片）</h2>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  评估、参考方案、资料完整性检查、人工/AI 计划草案与审核将在后续切片接入本页。当前只读/编辑患者档案，不会生成计划或任务。
                </p>
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-5 lg:sticky lg:top-5">
          <Card variant="default" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">账号信息</h2>
            <dl className="mt-3 space-y-2.5 text-xs">
              <Row label="账号用户名" value={account.username} mono />
              <Row label="账号姓名/昵称" value={account.display_name} />
              <Row label="账号角色" value="患者 / 家属（共享账号）" />
              <Row label="账号状态" value={account.status === 'active' ? '正常' : account.status === 'disabled' ? '已停用' : account.status} />
              <Row label="患者档案" value="账号与患者一对一" />
            </dl>
            <div className="mt-4 flex items-start gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
              <ShieldCheck size={14} className="mt-0.5 text-[var(--color-primary)] shrink-0" />
              <span>患者与家属共用一个账号；医护可查看全部患者，不设个人分管。修改档案会写入审计，管理员不可访问本页。</span>
            </div>
          </Card>

          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">已确认的边界</h2>
            <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              <li>· 账号审核、停用、重置密码只能由管理员操作。</li>
              <li>· 医护不能修改患者提醒偏好或 AI 使用同意。</li>
              <li>· 后续计划必须经审核才生效；同账号审核须显式确认并留审计。</li>
              <li>· 身体不适不会自动修改训练计划或给出诊断。</li>
            </ul>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function InfoItem({ icon, label, value }: { icon?: ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
        {icon}
        {label}
      </div>
      <div className="mt-1 text-sm font-medium text-[var(--text-primary)] break-words">{value}</div>
    </div>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-[var(--text-muted)] shrink-0">{label}</dt>
      <dd className={`font-medium text-[var(--text-primary)] text-right break-all ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}

export default MedicalPatientDetailPage;
