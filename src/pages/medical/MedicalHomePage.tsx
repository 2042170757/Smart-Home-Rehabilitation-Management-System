import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, Bot, ClipboardCheck, ClipboardList, FileText, HeartPulse, RefreshCw, Stethoscope, UsersRound } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { healthApi, medicalApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import type { LlmHealth, MedicalHomeResponse } from '../../types/auth';

export function MedicalHomePage() {
  const [data, setData] = useState<MedicalHomeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [llm, setLlm] = useState<LlmHealth | null>(null);
  const [llmError, setLlmError] = useState('');
  const [llmLoading, setLlmLoading] = useState(true);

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

  const loadLlm = async () => {
    setLlmLoading(true);
    setLlmError('');
    try {
      setLlm(await healthApi.llm());
    } catch (err) {
      setLlmError(errorMessage(err, '检查 AI 网关状态失败'));
    } finally {
      setLlmLoading(false);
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
      }
      try {
        const result = await healthApi.llm();
        if (!cancelled) setLlm(result);
      } catch (err) {
        if (!cancelled) setLlmError(errorMessage(err, '检查 AI 网关状态失败'));
      } finally {
        if (!cancelled) {
          setLoading(false);
          setLlmLoading(false);
        }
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
        <Card variant="default" padding="md" className={data.todo.pending_reviews > 0 ? 'border-[var(--status-amber-200)]' : ''}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">待审核计划</span>
            <ClipboardCheck size={17} className={data.todo.pending_reviews > 0 ? 'text-[var(--status-amber-700)]' : 'text-[var(--text-muted)]'} />
          </div>
          <div className={`mt-1.5 text-2xl font-extrabold ${data.todo.pending_reviews > 0 ? 'text-[var(--status-amber-700)]' : 'text-[var(--text-primary)]'}`}>{data.todo.pending_reviews} <span className="text-xs font-semibold text-[var(--text-muted)]">项</span></div>
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">人工/AI 草案提交后进入共享审核队列；未审核不生效。请到患者列表进入对应患者计划审核。</p>
        </Card>
        <Card variant="default" padding="md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">待处理跟进</span>
            <ClipboardList size={17} className={data.todo.pending_followups > 0 ? 'text-[var(--color-primary)]' : 'text-[var(--text-muted)]'} />
          </div>
          <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-primary)]">{data.todo.pending_followups} <span className="text-xs font-semibold text-[var(--text-muted)]">条</span></div>
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">当前包含身体不适触发的高优共享待办；忘记、不理解、时间不合适与无反馈核实等规则将在后续切片接入。</p>
        </Card>
        <Card variant="default" padding="md" className={data.todo.high_priority_followups > 0 ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-light)]/40' : ''}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">高优先级不适跟进</span>
            <HeartPulse size={17} className={data.todo.high_priority_followups > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--text-muted)]'} />
          </div>
          <div className={`mt-1.5 text-2xl font-extrabold ${data.todo.high_priority_followups > 0 ? 'text-[var(--color-danger)]' : 'text-[var(--text-primary)]'}`}>{data.todo.high_priority_followups} <span className="text-xs font-semibold text-[var(--text-muted)]">条</span></div>
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">身体不适立即进入共享待办，不受冷却抑制，不自动修改计划或给出诊断；请优先人工查看与联系。</p>
        </Card>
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
              <FileText size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">临床评估、参考方案与资料完整性</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  在患者详情新增/更正评估与参考方案（只追加、旧版保留），查看四项资料完整性；患者端只读查看当前有效内容。
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3">
              <HeartPulse size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">任务反馈、更正补录与不适高优跟进</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  患者填写三态反馈并在 24 小时内更正；医护可补录/更正并查看修订历史。身体不适立即进入共享高优待办，不自动改计划、不给出诊断。
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3">
              <ClipboardList size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">规则驱动跟进、提醒调整与站内消息</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  T-02 多次忘记/T-04 时间不合适在同意范围内自动移动提醒（同一跟进仅 1 次、不自动加频），T-03 讲解、T-06 人工复核、T-05 无反馈核实（不判未完成）；共享跟进池状态机 + 全链路时间线；患者消息中心与管理员配置版本。
                </p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-3">
              <FileText size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">阶段快照、证据校验与 AI 阶段分析</div>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  确定性聚合不可变快照与充分性检查；仅基于快照事实调用 LLM 做阶段分析（continue / need_more_info / adjust_draft），失败降级人工复核；建议调整时生成调整草案，须医护编辑、提交并显式审核生效，前后版本血缘与差异可追溯。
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

        <div className="space-y-5">
          <Card variant="default" padding="lg">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]">
                <Bot size={16} className="text-[var(--color-primary)]" />
                AI 网关状态
              </h2>
              <button
                type="button"
                onClick={() => void loadLlm()}
                disabled={llmLoading}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                <RefreshCw size={12} className={llmLoading ? 'animate-spin' : ''} />
                刷新状态
              </button>
            </div>
            {llmLoading ? (
              <p className="mt-3 text-xs text-[var(--text-muted)]">正在检查内部 LLM 网关…</p>
            ) : llmError ? (
              <div role="alert" className="mt-3 rounded-xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-3 py-2.5 text-xs text-[var(--status-amber-700)]">
                无法检查 AI 网关：{llmError}
              </div>
            ) : llm ? (
              <div className="mt-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${llm.reachable ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : 'bg-[var(--color-danger-light)] text-[var(--color-danger)]'}`}>
                    {llm.reachable ? '已连接' : '不可达'}
                  </span>
                  {llm.reachable && (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
                      {llm.mode === 'mock' ? '离线 mock（仅测试/演示）' : llm.mode === 'deepseek' ? 'DeepSeek' : llm.mode || '未知模式'}
                    </span>
                  )}
                  {llm.reachable && (
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${llm.llm ? 'bg-[var(--color-success-light)] text-[var(--color-success)]' : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'}`}>
                      {llm.llm ? '模型已配置' : '模型未配置'}
                    </span>
                  )}
                </div>
                {llm.reachable ? (
                  <dl className="space-y-1.5 text-[11px]">
                    <div className="flex justify-between gap-2"><dt className="text-[var(--text-muted)]">模型</dt><dd className="font-medium text-[var(--text-secondary)] text-right break-all">{llm.model || '—'}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-[var(--text-muted)]">提示版本</dt><dd className="font-medium text-[var(--text-secondary)] text-right">{(llm.prompt_versions && Object.values(llm.prompt_versions).join(' / ')) || '—'}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-[var(--text-muted)]">用途</dt><dd className="font-medium text-[var(--text-secondary)] text-right">计划草案 / 阶段分析 / 调整草案</dd></div>
                  </dl>
                ) : (
                  <p className="text-xs text-[var(--text-secondary)]">{llm.error || '网关不可达；仍可由医护人工编写（后续切片）。'}</p>
                )}
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  浏览器不直接访问模型；仅后端通过内部令牌调用。AI 输出只是供医护审核的草案/分析，未审核不生效。模型超时、不可用或结构/证据校验失败时不会生成任何计划，可改由人工编写。
                </p>
              </div>
            ) : null}
          </Card>

          <Card variant="subtle" padding="lg">
            <h2 className="text-sm font-bold text-[var(--text-primary)]">P1 将开放</h2>
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              <li>· 工作台统计、阶段报告与关怀建议（需人工确认后发送）</li>
              <li>· 预约、上门服务与真实随访记录</li>
              <li>· 真实 WebRTC 视频与 CV 1–2 个动作受控试点</li>
              <li>· 数据导出/更正/注销与备份、安全、评测加固</li>
            </ul>
            <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
              这些模块将依赖同一套权限、审计与患者档案；不会改变当前已确认的账号与共享患者池口径。
            </p>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function ShieldCheckIcon() {
  return <ClipboardCheck size={17} className="text-[var(--color-primary)] mt-0.5 shrink-0" />;
}

export default MedicalHomePage;
