import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Activity, BellRing, CalendarCheck, ChevronRight, ClipboardList, FileText, History, LayoutDashboard, LogOut, Settings, ShieldCheck, Stethoscope, User } from 'lucide-react';
import { BrandMark } from '../BrandMark';
import { useAuthStore } from '../../stores/authStore';
import { ROLE_LABELS, roleHome } from '../../lib/display';
import type { Role } from '../../types/auth';

interface NavItem {
  path: string;
  label: string;
  hint: string;
  icon: typeof Activity;
  exact?: boolean;
}

const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  patient: [
    { path: '/app/home', label: '首页', hint: '今日概览与下一步', icon: Activity, exact: true },
    { path: '/app/clinical', label: '评估与方案', hint: '当前评估与参考方案（只读）', icon: FileText, exact: true },
    { path: '/app/plan', label: '康复计划', hint: '当前生效计划与今日任务', icon: CalendarCheck, exact: true },
    { path: '/app/history', label: '执行记录', hint: '任务反馈与更正历史', icon: History, exact: true },
    { path: '/app/messages', label: '消息中心', hint: '站内提醒、核实与调整通知', icon: BellRing, exact: true },
    { path: '/app/profile', label: '我的档案', hint: '患者资料与提醒偏好', icon: User, exact: true },
  ],
  medical: [
    { path: '/workbench', label: '工作台', hint: '待办与整体概况', icon: LayoutDashboard, exact: true },
    { path: '/workbench/patients', label: '患者', hint: '全部患者与档案', icon: Stethoscope },
    { path: '/workbench/followups', label: '跟进待办', hint: '不适高优与规则跟进', icon: ClipboardList },
  ],
  admin: [
    { path: '/admin/accounts', label: '账号管理', hint: '审核、启停与重置密码', icon: ShieldCheck, exact: true },
    { path: '/admin/config', label: '系统配置', hint: '规则阈值、冷却与消息模板', icon: Settings, exact: true },
  ],
};

interface AppShellProps {
  children: ReactNode;
  /** 页面标题，用于移动端顶栏；不改变导航激活逻辑。 */
  title?: string;
}

export function AppShell({ children }: AppShellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const account = useAuthStore((s) => s.account);
  const logout = useAuthStore((s) => s.logout);

  if (!account) return <>{children}</>;
  const items = NAV_BY_ROLE[account.role];
  const isActive = (item: NavItem) =>
    item.exact ? location.pathname === item.path : location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const navLinks = (mobile = false) =>
    items.map((item) => {
      const Icon = item.icon;
      const active = isActive(item);
      return (
        <button
          key={item.path}
          type="button"
          onClick={() => navigate(item.path)}
          aria-current={active ? 'page' : undefined}
          className={
            mobile
              ? `flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-[var(--color-primary-light)] text-[var(--color-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`
              : `w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                  active
                    ? 'bg-[var(--color-primary-light)] text-[var(--color-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`
          }
        >
          <Icon size={17} className={active ? 'stroke-[2.4]' : ''} />
          {mobile ? (
            <span>{item.label}</span>
          ) : (
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-medium">{item.label}</span>
              <span className="block text-[10px] text-[var(--text-muted)] truncate">{item.hint}</span>
            </span>
          )}
          {!mobile && active && <ChevronRight size={14} className="text-[var(--color-primary)] shrink-0" />}
        </button>
      );
    });

  return (
    <div className="min-h-screen flex bg-[var(--bg-page)]">
      <aside className="hidden md:flex w-64 shrink-0 flex-col sticky top-0 h-screen bg-[var(--bg-card)] border-r border-[var(--border-light)]">
        <div className="px-5 py-5 border-b border-[var(--border-light)]">
          <button type="button" onClick={() => navigate(roleHome(account))} className="text-left" aria-label="返回首页">
            <BrandMark size="md" />
          </button>
        </div>

        <div className="px-5 pt-4 pb-1 text-[10px] font-bold tracking-[0.14em] uppercase text-[var(--text-muted)]">
          {account.role === 'patient' ? '患者 / 家属端' : account.role === 'medical' ? '医护工作区' : '系统管理'}
        </div>
        <nav className="flex-1 px-3 py-2 space-y-1" aria-label="主导航">
          {navLinks(false)}
        </nav>

        <div className="px-4 pb-4 space-y-3">
          <div className="rounded-2xl bg-[var(--bg-subtle)] px-3 py-3">
            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--color-primary)]" />
              当前阶段：P0 闭环（账号→临床→计划→反馈→规则→阶段分析）
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              P1 将开放：统计报告、关怀建议、预约/上门、WebRTC 视频与 CV 受控试点。
            </p>
          </div>
          <div className="flex items-center gap-3 px-1">
            <div className="w-9 h-9 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center text-sm font-bold shrink-0">
              {(account.display_name || account.username).slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[var(--text-primary)] truncate">{account.display_name}</div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">
                {ROLE_LABELS[account.role]} · {account.username}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <LogOut size={16} />
            退出登录
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="md:hidden sticky top-0 z-20 bg-white/90 backdrop-blur border-b border-[var(--border-light)]">
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <BrandMark size="sm" subtitle={false} />
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-[var(--text-secondary)] max-w-[110px] truncate">{account.display_name}</span>
              <button
                type="button"
                onClick={handleLogout}
                className="flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs text-[var(--text-secondary)] bg-[var(--bg-subtle)]"
                aria-label="退出登录"
              >
                <LogOut size={14} />
                退出
              </button>
            </div>
          </div>
          <nav className="flex gap-1 px-3 pb-2 overflow-x-auto" aria-label="移动端主导航">
            {navLinks(true)}
          </nav>
        </header>

        <main className="flex-1 min-h-0 overflow-y-auto">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7">{children}</div>
        </main>
      </div>
    </div>
  );
}

export default AppShell;
