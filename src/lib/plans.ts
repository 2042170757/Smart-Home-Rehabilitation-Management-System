import type { PlanStatus } from '../types/plans';

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  draft: '草稿',
  pending_review: '待审核',
  active: '已生效',
  rejected: '已驳回',
  superseded: '已被取代',
};

export const PLAN_SOURCE_LABELS: Record<string, string> = {
  manual: '人工起草',
  ai: 'AI 草案',
};

export function planStatusClass(status: PlanStatus): string {
  switch (status) {
    case 'draft':
      return 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
    case 'pending_review':
      return 'bg-[var(--status-amber-100)] text-[var(--status-amber-700)]';
    case 'active':
      return 'bg-[var(--color-success-light)] text-[var(--color-success)]';
    case 'rejected':
      return 'bg-[var(--color-danger-light)] text-[var(--color-danger)]';
    case 'superseded':
      return 'bg-[var(--color-info-light)] text-[var(--color-info)]';
    default:
      return 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
  }
}

export function formatPlanValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.length > 0 ? value.join('、') : '无';
  return String(value);
}

export function summaryText(value: string, max = 90): string {
  const text = (value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
