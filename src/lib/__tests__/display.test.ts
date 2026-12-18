import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, roleHome, ROLE_LABELS, STATUS_LABELS } from '../display';
import type { Account, Patient } from '../../types/auth';

const account = (role: Account['role']): Account => ({
  id: 1,
  username: 'u_test',
  role,
  display_name: '测试',
  status: 'active',
});

const patient = (complete: boolean): Patient => ({
  id: 1,
  patient_code: 'P00001',
  account_id: 1,
  name: '测试患者',
  sex: 'female',
  sex_label: '女',
  birth_date: '1988-06-15',
  age: 38,
  contact: '13900000000',
  health_summary: '',
  rehab_precautions: '',
  tags: [],
  profile_complete: complete,
  missing_fields: complete ? [] : [{ field: 'contact', label: '联系方式' }],
});

describe('roleHome', () => {
  it('未登录回到登录页', () => {
    expect(roleHome(null)).toBe('/login');
  });

  it('患者档案不完整时先去档案页', () => {
    expect(roleHome(account('patient'), patient(false))).toBe('/app/profile');
  });

  it('患者档案完整时进入首页', () => {
    expect(roleHome(account('patient'), patient(true))).toBe('/app/home');
  });

  it('医护与管理员进入各自入口', () => {
    expect(roleHome(account('medical'))).toBe('/workbench');
    expect(roleHome(account('admin'))).toBe('/admin/accounts');
  });
});

describe('展示文案', () => {
  it('角色与状态有中文标签', () => {
    expect(ROLE_LABELS.patient).toBe('患者 / 家属');
    expect(ROLE_LABELS.medical).toBe('医护');
    expect(ROLE_LABELS.admin).toBe('管理员');
    expect(STATUS_LABELS.pending).toBe('待审核');
    expect(STATUS_LABELS.disabled).toBe('已停用');
  });

  it('日期与时间按 Asia/Shanghai 展示', () => {
    expect(formatDate('2026-12-19T01:30:00+08:00')).toBe('2026-12-19');
    expect(formatDateTime(null)).toBe('—');
    const text = formatDateTime('2026-12-18T17:30:00Z');
    expect(text).toContain('2026');
    expect(text).toContain('01:30');
  });
});
