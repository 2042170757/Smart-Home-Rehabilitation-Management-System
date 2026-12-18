import type { Account, AccountStatus, Patient, Role } from '../types/auth';

export const ROLE_LABELS: Record<Role, string> = {
  patient: '患者 / 家属',
  medical: '医护',
  admin: '管理员',
};

export const STATUS_LABELS: Record<AccountStatus, string> = {
  pending: '待审核',
  active: '正常',
  disabled: '已停用',
  rejected: '已拒绝',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  patient: '查看自己的档案与后续康复计划；患者与家属共用此账号。',
  medical: '查看全部患者、处理临床资料、计划审核与跟进。',
  admin: '审核与启停账号、维护系统配置；不访问临床数据。',
};

export function roleHome(account: Account | null | undefined, patient?: Patient | null): string {
  if (!account) return '/login';
  if (account.role === 'patient') {
    return patient && !patient.profile_complete ? '/app/profile' : '/app/home';
  }
  if (account.role === 'medical') return '/workbench';
  return '/admin/accounts';
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return value;
  }
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  return value.slice(0, 10);
}
