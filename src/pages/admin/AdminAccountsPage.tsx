import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, Ban, CheckCircle2, Clock, Copy, KeyRound, RefreshCw, Search, ShieldCheck, UserCheck, UsersRound, XCircle } from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { PageHeader } from '../../components/layout/PageHeader';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/Modal';
import { adminApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import { formatDateTime, ROLE_LABELS, STATUS_LABELS } from '../../lib/display';
import type { AdminAccount, AdminOverview, AuditItem } from '../../types/auth';

const AUDIT_LABELS: Record<string, string> = {
  'admin.account.approved': '通过账号',
  'admin.account.rejected': '拒绝账号',
  'admin.account.disabled': '停用账号',
  'admin.account.enabled': '启用账号',
  'admin.account.password_reset': '重置密码',
  'auth.register': '账号注册',
  'auth.login': '登录',
  'auth.login_failed': '登录失败',
  'auth.logout': '退出登录',
  'auth.password_changed': '修改密码',
  'admin.bootstrap': '内置管理员初始化',
};

const statusStyle: Record<string, string> = {
  pending: 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]',
  active: 'bg-[var(--color-success-light)] text-[var(--color-success)]',
  disabled: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  rejected: 'bg-[var(--color-danger-light)] text-[var(--color-danger)]',
};

const btnBase = 'inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const btnPrimary = `${btnBase} bg-[var(--color-primary)] text-white hover:opacity-95`;
const btnSecondary = `${btnBase} bg-[var(--color-primary-light)] text-[var(--color-primary)] hover:bg-[var(--ink-green-100)]`;
const btnGhost = `${btnBase} bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]`;
const btnDanger = `${btnBase} bg-[var(--color-danger-light)] text-[var(--color-danger)] hover:bg-[var(--status-red-100)]`;

export function AdminAccountsPage() {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [roleFilter, setRoleFilter] = useState('');
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [audit, setAudit] = useState<AuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminAccount | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [resetResult, setResetResult] = useState<{ username: string; password: string; message: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const [ov, list, aud] = await Promise.all([
          adminApi.overview(),
          adminApi.listAccounts({ status: statusFilter || undefined, role: roleFilter || undefined, q: submittedQuery || undefined }),
          adminApi.audit(30),
        ]);
        if (cancelled) return;
        setOverview(ov);
        setAccounts(list.accounts);
        setAudit(aud.items);
        setError('');
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, '加载账号数据失败，请重试'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [statusFilter, roleFilter, submittedQuery, reloadKey]);

  const handleSearch = (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setSubmittedQuery(query.trim());
    setReloadKey((k) => k + 1);
  };

  const runAction = async (account: AdminAccount, action: () => Promise<{ message?: string }>, fallback: string) => {
    setBusyId(account.id);
    setNotice('');
    setError('');
    try {
      const result = await action();
      setNotice(result.message || fallback);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err, '操作失败，请稍后重试'));
    } finally {
      setBusyId(null);
    }
  };

  const openReject = (account: AdminAccount) => {
    setRejectTarget(account);
    setRejectReason('');
    setRejectError('');
  };

  const handleReject = async () => {
    if (!rejectTarget) return;
    if (!rejectReason.trim()) {
      setRejectError('拒绝账号必须填写原因');
      return;
    }
    setRejecting(true);
    setRejectError('');
    try {
      const result = await adminApi.reject(rejectTarget.id, rejectReason.trim());
      setNotice(result.message || `已拒绝 ${rejectTarget.username} 的注册申请`);
      setRejectTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setRejectError(errorMessage(err, '拒绝失败，请稍后重试'));
    } finally {
      setRejecting(false);
    }
  };

  const handleReset = async (account: AdminAccount) => {
    setBusyId(account.id);
    setNotice('');
    setError('');
    try {
      const result = await adminApi.resetPassword(account.id);
      setResetResult({ username: result.username, password: result.temporary_password, message: result.message });
      setCopied(false);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err, '重置密码失败，请稍后重试'));
    } finally {
      setBusyId(null);
    }
  };

  const copyTemp = async () => {
    if (!resetResult) return;
    try {
      await navigator.clipboard.writeText(resetResult.password);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <AppShell>
      <PageHeader
        title="账号管理"
        subtitle="审核患者/家属与医护的注册申请，启停账号或重置密码。管理员不访问临床资料，也不审核计划或处理跟进。"
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => setReloadKey((k) => k + 1)}>
            刷新
          </Button>
        }
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-success-border)] bg-[var(--color-success-light)] px-3.5 py-3 text-sm text-[var(--color-success)]">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <StatCard label="待审核申请" value={overview?.pending_total ?? '—'} hint="需管理员通过或拒绝" icon={<Clock size={17} />} highlight={(overview?.pending_total ?? 0) > 0} />
        <StatCard label="患者 / 家属账号" value={overview?.patient_total ?? '—'} hint="一个账号对应一位患者" icon={<UsersRound size={17} />} />
        <StatCard label="医护账号" value={overview?.medical_total ?? '—'} hint="同角色多账号、权限相同" icon={<ShieldCheck size={17} />} />
        <StatCard label="管理员账号" value={overview?.admin_total ?? '—'} hint="系统内置，不开放注册" icon={<UserCheck size={17} />} />
      </div>

      <Card variant="default" padding="md" className="mb-4">
        <form onSubmit={handleSearch} className="flex flex-col lg:flex-row gap-2.5 lg:items-end">
          <div className="flex-1 min-w-0">
            <label htmlFor="admin-search" className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
              搜索账号、姓名、患者姓名或患者编号
            </label>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                id="admin-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="如 patient、陈建国、P00001"
                className="w-full h-10 rounded-xl border border-[var(--border-default)] bg-white pl-9 pr-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]"
              />
            </div>
          </div>
          <div>
            <label htmlFor="admin-role" className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
              账号类型
            </label>
            <select
              id="admin-role"
              value={roleFilter}
              onChange={(e) => {
                setLoading(true);
                setRoleFilter(e.target.value);
              }}
              className="h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20"
            >
              <option value="">全部类型</option>
              <option value="patient">患者 / 家属</option>
              <option value="medical">医护</option>
              <option value="admin">管理员</option>
            </select>
          </div>
          <div>
            <label htmlFor="admin-status" className="block text-[11px] font-semibold text-[var(--text-muted)] mb-1">
              账号状态
            </label>
            <select
              id="admin-status"
              value={statusFilter}
              onChange={(e) => {
                setLoading(true);
                setStatusFilter(e.target.value);
              }}
              className="h-10 rounded-xl border border-[var(--border-default)] bg-white px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20"
            >
              <option value="">全部状态</option>
              <option value="pending">待审核</option>
              <option value="active">正常</option>
              <option value="disabled">已停用</option>
              <option value="rejected">已拒绝</option>
            </select>
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="md" icon={<Search size={15} />}>
              查询
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={() => {
                setLoading(true);
                setQuery('');
                setSubmittedQuery('');
                setRoleFilter('');
                setStatusFilter('');
                setReloadKey((k) => k + 1);
              }}
            >
              重置筛选
            </Button>
          </div>
        </form>
        <div className="mt-2 text-[11px] text-[var(--text-muted)]">
          当前筛选：{statusFilter ? STATUS_LABELS[statusFilter as keyof typeof STATUS_LABELS] : '全部状态'} ·{' '}
          {roleFilter ? ROLE_LABELS[roleFilter as keyof typeof ROLE_LABELS] : '全部类型'}
          {submittedQuery ? ` · 关键词“${submittedQuery}”` : ''}
        </div>
      </Card>

      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-32 rounded-2xl bg-white/70 animate-pulse" />
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <Card variant="subtle" padding="lg" className="text-center">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center mx-auto">
            <CheckCircle2 size={26} />
          </div>
          <h2 className="mt-3 text-base font-bold text-[var(--text-primary)]">
            {statusFilter === 'pending' && !roleFilter && !submittedQuery ? '当前没有待审核账号' : '没有符合条件的账号'}
          </h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            {statusFilter === 'pending' && !roleFilter && !submittedQuery
              ? '患者/家属或医护提交注册申请后会出现在这里；审核通过前对方无法登录。'
              : '可以尝试调整状态/类型筛选、清空搜索词，或点击“重置筛选”查看全部账号。'}
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {accounts.map((account) => {
            const busy = busyId === account.id;
            const isAdmin = account.role === 'admin';
            return (
              <Card key={account.id} variant="default" padding="md">
                <div className="flex flex-col lg:flex-row lg:items-center gap-4 lg:justify-between">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center font-bold text-base shrink-0">
                      {(account.patient_name || account.display_name || account.username).slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-bold text-[var(--text-primary)] break-all">
                          {account.display_name}
                        </span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--color-info-light)] text-[var(--color-info)]">
                          {ROLE_LABELS[account.role]}
                        </span>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${statusStyle[account.status] || statusStyle.disabled}`}>
                          {STATUS_LABELS[account.status]}
                        </span>
                        {account.role === 'patient' && account.profile_complete != null && (
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              account.profile_complete
                                ? 'bg-[var(--color-success-light)] text-[var(--color-success)]'
                                : 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]'
                            }`}
                          >
                            {account.profile_complete ? '档案完整' : '档案待补全'}
                          </span>
                        )}
                        {isAdmin && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            系统内置
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-[var(--text-secondary)] break-all">
                        用户名：<span className="font-mono">{account.username}</span>
                        {account.role === 'medical' && account.title ? ` · ${account.title}` : ''}
                        {account.role === 'patient' && account.patient_name ? ` · 患者：${account.patient_name}` : ''}
                        {account.patient_code ? `（${account.patient_code}）` : ''}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                        注册：{formatDateTime(account.created_at)}
                        {account.reviewed_at ? ` · 审核：${formatDateTime(account.reviewed_at)}` : ''}
                        {account.rejection_reason ? ` · 拒绝原因：${account.rejection_reason}` : ''}
                      </div>
                      {account.role === 'patient' && account.missing_fields && account.missing_fields.length > 0 && (
                        <div className="mt-1 text-[11px] text-[var(--status-amber-700)]">待补全：{account.missing_fields.join('、')}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 lg:justify-end shrink-0">
                    {account.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`通过 ${account.username} 的注册申请`}
                          className={btnPrimary}
                          onClick={() => void runAction(account, () => adminApi.approve(account.id), `已通过 ${account.username} 的注册申请`)}
                        >
                          <CheckCircle2 size={14} />
                          通过
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`拒绝 ${account.username} 的注册申请`}
                          className={btnDanger}
                          onClick={() => openReject(account)}
                        >
                          <XCircle size={14} />
                          拒绝
                        </button>
                      </>
                    )}
                    {account.status === 'active' && !isAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`停用 ${account.username}`}
                          className={btnGhost}
                          onClick={() => void runAction(account, () => adminApi.disable(account.id), `已停用 ${account.username}`)}
                        >
                          <Ban size={14} />
                          停用
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`重置 ${account.username} 的密码`}
                          className={btnSecondary}
                          onClick={() => void handleReset(account)}
                        >
                          <KeyRound size={14} />
                          重置密码
                        </button>
                      </>
                    )}
                    {account.status === 'disabled' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`启用 ${account.username}`}
                          className={btnPrimary}
                          onClick={() => void runAction(account, () => adminApi.enable(account.id), `已启用 ${account.username}`)}
                        >
                          <CheckCircle2 size={14} />
                          启用
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`重置 ${account.username} 的密码`}
                          className={btnSecondary}
                          onClick={() => void handleReset(account)}
                        >
                          <KeyRound size={14} />
                          重置密码
                        </button>
                      </>
                    )}
                    {account.status === 'rejected' && (
                      <span className="text-[11px] text-[var(--text-muted)]">已拒绝；如需使用，请让对方更换用户名重新注册。</span>
                    )}
                    {isAdmin && account.status === 'active' && (
                      <span className="text-[11px] text-[var(--text-muted)]">内置管理员账号不可停用或重置；请使用“修改密码”。</span>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card variant="subtle" padding="lg" className="mt-6">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)]">最近账号与认证审计</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">仅显示账号/认证相关记录，不展示临床正文；审计只追加、不可改删。</p>
          </div>
        </div>
        {audit.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--text-muted)]">暂无审计记录。</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-[var(--text-muted)]">
                  <th className="font-semibold py-1.5 pr-3 whitespace-nowrap">时间</th>
                  <th className="font-semibold py-1.5 pr-3 whitespace-nowrap">操作者</th>
                  <th className="font-semibold py-1.5 pr-3 whitespace-nowrap">动作</th>
                  <th className="font-semibold py-1.5 pr-3 whitespace-nowrap">对象</th>
                  <th className="font-semibold py-1.5">说明</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((item) => (
                  <tr key={item.id} className="border-t border-[var(--border-light)] align-top">
                    <td className="py-2 pr-3 whitespace-nowrap text-[var(--text-muted)]">{formatDateTime(item.created_at)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{item.actor_role === 'system' ? '系统' : ROLE_LABELS[item.actor_role as keyof typeof ROLE_LABELS] || item.actor_role}</td>
                    <td className="py-2 pr-3 whitespace-nowrap font-medium text-[var(--text-primary)]">{AUDIT_LABELS[item.action] || item.action}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{item.entity_type} #{item.entity_id || '—'}</td>
                    <td className="py-2 text-[var(--text-secondary)]">{item.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={rejectTarget !== null}
        title={`拒绝 ${rejectTarget?.username || ''} 的注册申请`}
        description="拒绝后对方将无法登录，登录时会看到审核未通过提示。请填写拒绝原因，方便管理员后续查询与向对方说明。"
        onClose={() => {
          if (!rejecting) setRejectTarget(null);
        }}
        footer={
          <>
            <Button variant="ghost" size="md" onClick={() => setRejectTarget(null)} disabled={rejecting}>
              取消
            </Button>
            <Button variant="danger" size="md" loading={rejecting} onClick={() => void handleReject()}>
              确认拒绝
            </Button>
          </>
        }
      >
        <label htmlFor="reject-reason" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
          拒绝原因 <span className="text-[var(--color-danger)]">*</span>
        </label>
        <textarea
          id="reject-reason"
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder="例如：注册信息不完整，请补充后重新申请"
          maxLength={200}
          rows={3}
          className="w-full rounded-xl border border-[var(--border-default)] bg-white px-3 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)]"
        />
        <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>拒绝原因会记录到账号与审计中。</span>
          <span>{rejectReason.length}/200</span>
        </div>
        {rejectError && (
          <div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3 py-2.5 text-xs text-[var(--color-danger)]">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            {rejectError}
          </div>
        )}
      </Modal>

      <Modal
        open={resetResult !== null}
        title="临时密码（只显示一次）"
        description="请立即把临时密码转交账号本人。重置后该账号的现有会话全部失效；对方登录后可在“我的档案”中修改密码。"
        onClose={() => setResetResult(null)}
        footer={
          <Button variant="primary" size="md" onClick={() => setResetResult(null)}>
            我已记录，关闭
          </Button>
        }
      >
        {resetResult && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[var(--bg-subtle)] px-4 py-3">
              <div className="text-[11px] text-[var(--text-muted)]">账号用户名</div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--text-primary)]">{resetResult.username}</div>
            </div>
            <div className="rounded-2xl border border-[var(--status-amber-200)] bg-[var(--status-amber-50)] px-4 py-3.5">
              <div className="text-[11px] font-semibold text-[var(--status-amber-700)]">临时密码</div>
              <div className="mt-1.5 flex items-center justify-between gap-3">
                <code className="text-lg font-bold font-mono tracking-wider text-[var(--text-primary)] break-all">{resetResult.password}</code>
                <button
                  type="button"
                  onClick={() => void copyTemp()}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white border border-[var(--border-default)] text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] shrink-0"
                >
                  <Copy size={14} />
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{resetResult.message}</p>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              关闭本弹窗后无法再次查看该临时密码；如遗失，可再次重置。管理员也无法看到用户的正式密码。
            </p>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}

function StatCard({ label, value, hint, icon, highlight = false }: { label: string; value: number | string; hint: string; icon: ReactNode; highlight?: boolean }) {
  return (
    <Card variant="default" padding="md" className={highlight ? 'border-[var(--status-amber-200)] bg-[var(--status-amber-50)]' : ''}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--text-secondary)]">{label}</span>
        <span className={highlight ? 'text-[var(--status-amber-700)]' : 'text-[var(--text-muted)]'}>{icon}</span>
      </div>
      <div className="mt-1.5 text-2xl font-extrabold text-[var(--text-primary)]">{value}</div>
      <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{hint}</div>
    </Card>
  );
}

export default AdminAccountsPage;
