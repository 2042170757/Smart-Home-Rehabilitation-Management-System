import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Edit3,
  FileText,
  HeartPulse,
  Plus,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/Modal';
import { ProfileForm } from '../../components/ProfileForm';
import { AssessmentForm, ReferencePlanForm } from '../../components/clinical/ClinicalForms';
import { medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDate, formatDateTime } from '../../lib/display';
import type {
  Assessment,
  AssessmentPayload,
  ClinicalBundle,
  PatientDetail,
  ProfilePayload,
  ReferencePlan,
  ReferencePlanPayload,
} from '../../types/auth';

type AssessmentModal = { mode: 'create' } | { mode: 'correct'; initial: Assessment } | null;
type ReferenceModal = { mode: 'create' } | { mode: 'correct'; initial: ReferencePlan } | null;

export function MedicalPatientDetailPage() {
  const params = useParams();
  const patientId = Number(params.patientId);
  const [detail, setDetail] = useState<PatientDetail | null>(null);
  const [clinical, setClinical] = useState<ClinicalBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [assessmentModal, setAssessmentModal] = useState<AssessmentModal>(null);
  const [referenceModal, setReferenceModal] = useState<ReferenceModal>(null);

  const refreshClinical = async () => {
    const bundle = await medicalApi.clinical(patientId);
    setClinical(bundle);
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const [d, c] = await Promise.all([medicalApi.patient(patientId), medicalApi.clinical(patientId)]);
        if (cancelled) return;
        setDetail(d);
        setClinical(c);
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

  const reload = async () => {
    setLoading(true);
    setError('');
    try {
      const [d, c] = await Promise.all([medicalApi.patient(patientId), medicalApi.clinical(patientId)]);
      setDetail(d);
      setClinical(c);
    } catch (err) {
      setError(errorMessage(err, '加载患者档案失败，请重试'));
    } finally {
      setLoading(false);
    }
  };

  const handleSaveProfile = async (payload: ProfilePayload) => {
    setNotice('');
    const result = await medicalApi.updatePatientProfile(patientId, payload);
    setDetail({ patient: result.patient, account: result.account, profile_complete: result.profile_complete });
    setEditing(false);
    setNotice(result.profile_complete ? '患者档案已保存，档案完整。' : '患者档案已保存，仍有缺项待补全。');
    try {
      await refreshClinical();
    } catch {
      // 档案保存成功即可；资料完整性刷新失败时保留旧值，下一次操作会重新拉取
    }
  };

  const submitAssessment = async (payload: AssessmentPayload & { correction_reason?: string }) => {
    if (!assessmentModal) return;
    const result =
      assessmentModal.mode === 'correct'
        ? await medicalApi.correctAssessment(assessmentModal.initial.id, payload as AssessmentPayload & { correction_reason: string })
        : await medicalApi.createAssessment(patientId, payload);
    setAssessmentModal(null);
    await refreshClinical();
    setNotice(result.message || '评估已保存');
  };

  const submitReference = async (payload: ReferencePlanPayload & { correction_reason?: string }) => {
    if (!referenceModal) return;
    const result =
      referenceModal.mode === 'correct'
        ? await medicalApi.correctReferencePlan(referenceModal.initial.id, payload as ReferencePlanPayload & { correction_reason: string })
        : await medicalApi.createReferencePlan(patientId, payload);
    setReferenceModal(null);
    await refreshClinical();
    setNotice(result.message || '参考方案已保存');
  };

  if (loading) {
    return (
      <AppShell>
        <PageHeader title="患者档案" subtitle="查看与协助完善患者资料" />
        <div className="space-y-4">
          <div className="h-40 rounded-2xl bg-white/70 animate-pulse" />
          <div className="h-64 rounded-2xl bg-white/70 animate-pulse" />
        </div>
      </AppShell>
    );
  }

  if (error || !detail || !clinical) {
    return (
      <AppShell>
        <PageHeader title="患者档案" subtitle="查看与协助完善患者资料" />
        <Card variant="default" padding="lg" className="text-center">
          <AlertCircle className="mx-auto text-[var(--color-danger)]" size={28} />
          <p className="mt-3 text-sm text-[var(--text-secondary)]">{error || '未找到患者档案'}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={() => void reload()}>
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
  const { readiness, assessments, reference_plans: referencePlans } = clinical;
  const currentAssessments = assessments.filter((a) => a.is_current);
  const historyAssessments = assessments.filter((a) => !a.is_current);
  const currentReferences = referencePlans.filter((r) => r.is_current);
  const historyReferences = referencePlans.filter((r) => !r.is_current);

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

      {/* 资料完整性 */}
      <Card
        variant="default"
        padding="lg"
        className={`mb-5 ${readiness.ready ? 'border-[var(--color-success-border)] bg-gradient-to-r from-[var(--ink-green-50)] to-white' : 'border-[var(--status-amber-200)]'}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[var(--text-primary)]">资料完整性检查</h2>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                  readiness.ready
                    ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                    : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
                }`}
              >
                {readiness.ready ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                {readiness.ready ? '资料完整' : `资料不完整（缺 ${readiness.missing.length} 项）`}
              </span>
              {!readiness.ai_allowed && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  患者未允许 AI 辅助
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              {readiness.ready
                ? '资料已满足生成首版计划草案的前置条件；可在「康复计划」中人工或 AI 起草，提交并审核通过后才生成任务。'
                : `尚缺：${readiness.missing.join('、')}。缺件时不能调用模型生成 AI 草案；可先补齐评估/参考方案，或改由医护人工起草。`}
            </p>
          </div>
          <div className="text-right text-[11px] text-[var(--text-muted)]">
            有效评估 {readiness.assessment_count} 份 · 有效参考方案 {readiness.reference_plan_count} 份
            <div className="mt-0.5">AI 使用同意：{readiness.ai_allowed ? '允许' : '不允许'}</div>
          </div>
        </div>
        <div className="mt-3.5 grid sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {readiness.items.map((item) => (
            <div
              key={item.key}
              className={`rounded-xl border px-3 py-2.5 ${
                item.ok ? 'border-[var(--color-success-border)] bg-[var(--color-success-light)]/50' : 'border-[var(--status-amber-200)] bg-[var(--status-amber-50)]'
              }`}
            >
              <div className={`flex items-center gap-1.5 text-xs font-semibold ${item.ok ? 'text-[var(--color-success)]' : 'text-[var(--status-amber-700)]'}`}>
                {item.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                {item.label}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">{item.detail}</p>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid lg:grid-cols-[1fr_0.6fr] gap-5 items-start">
        <div className="space-y-5">
          {editing ? (
            <Card variant="default" padding="lg">
              <h2 className="text-base font-bold text-[var(--text-primary)]">编辑患者档案</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">医护可协助修改档案；修改前后值会写入审计。性别、出生日期、联系方式、健康概况与康复注意事项均为档案完整所必需。</p>
              <div className="mt-4">
                <ProfileForm key={`edit-${patient.updated_at || patient.id}`} initial={patient} onSave={handleSaveProfile} submitLabel="保存修改" />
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
              <p className="mt-4 text-[11px] text-[var(--text-muted)]">最近更新：{formatDateTime(patient.updated_at)}</p>
            </Card>
          )}

          {/* 临床评估 */}
          <Card variant="default" padding="lg">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">临床评估</h2>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">评估只追加；更正会生成新版本并保留历史，患者端仅显示当前有效版本。</p>
              </div>
              <button
                type="button"
                onClick={() => setAssessmentModal({ mode: 'create' })}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 shrink-0"
              >
                <Plus size={15} />
                新增评估
              </button>
            </div>

            {currentAssessments.length === 0 && historyAssessments.length === 0 ? (
              <div className="mt-4 rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-7 text-center">
                <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
                  <FileText size={20} />
                </div>
                <p className="mt-2.5 text-sm font-semibold text-[var(--text-primary)]">尚未录入临床评估</p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">新增评估后，资料完整性检查的“有效评估”和“禁忌/注意事项”项才会通过。</p>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {currentAssessments.map((item) => (
                  <AssessmentCard key={item.id} item={item} onCorrect={() => setAssessmentModal({ mode: 'correct', initial: item })} />
                ))}
                {historyAssessments.length > 0 && (
                  <details className="rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
                    <summary className="cursor-pointer text-xs font-semibold text-[var(--text-secondary)]">
                      历史版本（{historyAssessments.length} 份，已保留供追溯）
                    </summary>
                    <div className="mt-3 space-y-3">
                      {historyAssessments.map((item) => (
                        <AssessmentCard key={item.id} item={item} history />
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </Card>

          {/* 参考方案 */}
          <Card variant="default" padding="lg">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">参考方案</h2>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">参考方案是计划草案的输入依据，本身不是执行计划；同样只追加、可更正、保留历史。</p>
              </div>
              <button
                type="button"
                onClick={() => setReferenceModal({ mode: 'create' })}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)] shrink-0"
              >
                <Plus size={15} />
                新增参考方案
              </button>
            </div>

            {currentReferences.length === 0 && historyReferences.length === 0 ? (
              <div className="mt-4 rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-7 text-center">
                <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
                  <ClipboardList size={20} />
                </div>
                <p className="mt-2.5 text-sm font-semibold text-[var(--text-primary)]">尚未登记参考方案</p>
                <p className="mt-1 text-xs text-[var(--text-secondary)]">登记来源、目标、活动、频次/时长/强度与注意事项；缺参考方案时不能调用模型生成草案。</p>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {currentReferences.map((item) => (
                  <ReferenceCard key={item.id} item={item} onCorrect={() => setReferenceModal({ mode: 'correct', initial: item })} />
                ))}
                {historyReferences.length > 0 && (
                  <details className="rounded-xl border border-[var(--border-light)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
                    <summary className="cursor-pointer text-xs font-semibold text-[var(--text-secondary)]">
                      历史版本（{historyReferences.length} 份，已保留供追溯）
                    </summary>
                    <div className="mt-3 space-y-3">
                      {historyReferences.map((item) => (
                        <ReferenceCard key={item.id} item={item} history />
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </Card>

          <Card variant="subtle" padding="lg">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-white text-[var(--color-primary)] flex items-center justify-center shrink-0 border border-[var(--border-light)]">
                  <ClipboardList size={19} />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">康复计划、审核与任务实例</h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    人工/AI 首版草案、提交冻结、审核生效与任务实例已开放。进入康复计划管理可创建草案、审核（同账号需显式确认）并查看版本差异；未审核不生效。
                  </p>
                </div>
              </div>
              <Link
                to={`/workbench/patients/${patientId}/plans`}
                className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 shrink-0"
              >
                进入康复计划管理
              </Link>
            </div>
          </Card>

          <Card variant="subtle" padding="lg">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-white text-[var(--color-primary)] flex items-center justify-center shrink-0 border border-[var(--border-light)]">
                  <HeartPulse size={19} />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">执行反馈与不适高优跟进</h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    查看患者最近 14 天的三态反馈、更正历史与身体不适高优待办；可医护补录/更正反馈。不适不会自动修改训练计划或给出诊断。
                  </p>
                </div>
              </div>
              <Link
                to={`/workbench/patients/${patientId}/feedback`}
                className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] text-sm font-semibold hover:bg-[var(--ink-green-100)] shrink-0"
              >
                进入执行反馈与跟进
              </Link>
            </div>
          </Card>

          <Card variant="subtle" padding="lg">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-white text-[var(--color-primary)] flex items-center justify-center shrink-0 border border-[var(--border-light)]">
                  <CalendarDays size={19} />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">阶段评估与 AI 分析</h2>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    确定性聚合阶段快照（不可变）、检查反馈充分性、基于快照证据调用 LLM 做阶段分析；建议调整时可生成调整草案，仍需医护编辑、提交并显式审核后才生效。
                  </p>
                </div>
              </div>
              <Link
                to={`/workbench/patients/${patientId}/stage`}
                className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95 shrink-0"
              >
                进入阶段评估
              </Link>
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
              <span>患者与家属共用一个账号；医护可查看全部患者，不设个人分管。修改档案、新增/更正临床资料均写入审计。</span>
            </div>
          </Card>

          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">已确认的边界</h2>
            <ul className="mt-2.5 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              <li>· 评估与参考方案只追加，不原地改；更正必须写原因并保留旧版。</li>
              <li>· 医护不能修改患者提醒偏好或 AI 使用同意。</li>
              <li>· 参考方案本身不生效；后续计划必须经审核，未审核不生成任务。</li>
              <li>· 管理员仅账号/配置，不访问本页临床资料。</li>
              <li>· 身体不适不会自动修改训练计划或给出诊断。</li>
            </ul>
          </Card>
        </div>
      </div>

      <Modal
        open={assessmentModal !== null}
        title={assessmentModal?.mode === 'correct' ? '更正临床评估' : '新增临床评估'}
        description={assessmentModal?.mode === 'correct' ? '更正会生成新的当前版本；原评估继续保留为历史，患者端只显示新版本。' : '记录健康概况、功能状态、康复目标与禁忌/注意事项；这些是后续计划草案与资料完整性的依据。'}
        onClose={() => setAssessmentModal(null)}
        widthClass="max-w-2xl"
      >
        {assessmentModal && (
          <AssessmentForm
            key={assessmentModal.mode === 'correct' ? `correct-${assessmentModal.initial.id}` : 'create-assessment'}
            initial={assessmentModal.mode === 'correct' ? assessmentModal.initial : null}
            onSubmit={submitAssessment}
            onCancel={() => setAssessmentModal(null)}
          />
        )}
      </Modal>

      <Modal
        open={referenceModal !== null}
        title={referenceModal?.mode === 'correct' ? '更正参考方案' : '新增参考方案'}
        description={referenceModal?.mode === 'correct' ? '更正会生成新的当前版本；原参考方案继续保留为历史。' : '登记专业参考方案（来源、适用目标、活动、频次/时长/强度、注意事项）。参考方案不会直接成为执行计划。'}
        onClose={() => setReferenceModal(null)}
        widthClass="max-w-2xl"
      >
        {referenceModal && (
          <ReferencePlanForm
            key={referenceModal.mode === 'correct' ? `correct-${referenceModal.initial.id}` : 'create-reference'}
            initial={referenceModal.mode === 'correct' ? referenceModal.initial : null}
            onSubmit={submitReference}
            onCancel={() => setReferenceModal(null)}
          />
        )}
      </Modal>
    </AppShell>
  );
}

function AssessmentCard({ item, onCorrect, history = false }: { item: Assessment; onCorrect?: () => void; history?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${history ? 'border-[var(--border-light)] bg-white/70' : 'border-[var(--border-default)] bg-[var(--bg-card)]'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-[var(--text-primary)]">{formatDateTime(item.assessed_at)}</span>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">{item.source}</span>
            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${history ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)]' : 'bg-[var(--color-success-light)] text-[var(--color-success)]'}`}>
              {history ? `历史版本 → 已由 #${item.superseded_by_id} 取代` : '当前有效'}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">评估人：{item.assessor_name || '—'} · 记录 #{item.id}</div>
        </div>
        {!history && onCorrect && (
          <button
            type="button"
            onClick={onCorrect}
            aria-label={`更正评估 #${item.id}`}
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] shrink-0"
          >
            <Edit3 size={13} />
            更正评估
          </button>
        )}
      </div>
      <div className="mt-3 grid sm:grid-cols-2 gap-2.5 text-xs">
        <FieldBlock label="健康概况" value={item.health_summary} />
        <FieldBlock label="功能与活动情况" value={item.functional_status} />
        <FieldBlock label="康复目标" value={item.rehab_goals} />
        <FieldBlock label="禁忌 / 注意事项" value={item.precautions} />
      </div>
      {item.notes && <div className="mt-2.5 text-xs text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">补充备注：</span>{item.notes}</div>}
      {item.supersedes_id && (
        <div className="mt-2 text-[11px] text-[var(--text-muted)]">取代 #{item.supersedes_id} · 更正原因：{item.correction_reason || '—'}</div>
      )}
    </div>
  );
}

function ReferenceCard({ item, onCorrect, history = false }: { item: ReferencePlan; onCorrect?: () => void; history?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3.5 ${history ? 'border-[var(--border-light)] bg-white/70' : 'border-[var(--border-default)] bg-[var(--bg-card)]'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-[var(--text-primary)]">{item.title}</span>
            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${history ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)]' : 'bg-[var(--color-success-light)] text-[var(--color-success)]'}`}>
              {history ? `历史版本 → 已由 #${item.superseded_by_id} 取代` : '当前有效'}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">来源：{item.source} · 登记人：{item.recorder_name || '—'} · {formatDateTime(item.created_at)} · 记录 #{item.id}</div>
        </div>
        {!history && onCorrect && (
          <button
            type="button"
            onClick={onCorrect}
            aria-label={`更正参考方案 #${item.id}`}
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] shrink-0"
          >
            <Edit3 size={13} />
            更正参考方案
          </button>
        )}
      </div>
      <div className="mt-3 grid sm:grid-cols-2 gap-2.5 text-xs">
        <FieldBlock label="适用目标" value={item.target_goals} />
        <FieldBlock label="建议活动" value={item.activities} />
        <FieldBlock label="频次 / 时长 / 强度" value={`${item.frequency}；${item.duration}；${item.intensity}`} />
        <FieldBlock label="注意事项" value={item.precautions} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
        {item.attachment_name && <span>附件（仅登记名称）：{item.attachment_name}</span>}
        {item.supersedes_id && <span>取代 #{item.supersedes_id} · 更正原因：{item.correction_reason || '—'}</span>}
      </div>
    </div>
  );
}

function FieldBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[var(--bg-subtle)] px-3 py-2.5">
      <div className="text-[10px] font-semibold text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">{value}</div>
    </div>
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
