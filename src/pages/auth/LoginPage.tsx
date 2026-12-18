import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { AuthLayout } from '../../components/layout/AuthLayout';
import { useAuthStore } from '../../stores/authStore';
import { errorMessage } from '../../services/http';

interface DemoAccount {
  label: string;
  role: string;
  username: string;
  password: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { label: '管理员', role: '账号审核 / 配置', username: 'admin', password: 'Admin@123456' },
  { label: '医护', role: '张医生', username: 'medical_zhang', password: 'Medical@123' },
  { label: '患者 / 家属', role: '陈建国', username: 'patient_chen', password: 'Patient@123' },
];

const inputClass =
  'w-full h-11 rounded-xl border border-[var(--border-default)] bg-white px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';

export function LoginPage() {
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setLoading(true);
    try {
      const payload = await login(username.trim(), password);
      navigate(payload.redirect || '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err, '登录失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      eyebrow="欢迎回到家康"
      title="登录家庭康复工作台"
      subtitle="输入账号密码进入患者/家属端、医护工作区或管理员后台。账号须经管理员审核通过后才能登录。"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <label htmlFor="login-username" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            用户名
          </label>
          <input
            id="login-username"
            name="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入用户名"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="login-password" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
            密码
          </label>
          <div className="relative">
            <input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入密码"
              autoComplete="current-password"
              className={`${inputClass} pr-11`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1"
            >
              {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-light)] px-3.5 py-3 text-sm text-[var(--color-danger)]">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span className="leading-relaxed">{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full h-11 rounded-xl bg-gradient-to-r from-[var(--ink-green-600)] to-[var(--teal-600)] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.99] transition-all disabled:opacity-50 shadow-sm"
        >
          {loading ? <Loader2 size={17} className="animate-spin" /> : <ShieldCheck size={17} />}
          {loading ? '正在登录…' : '登录'}
          {!loading && <ArrowRight size={16} />}
        </button>
      </form>

      <div className="mt-5 text-center text-sm text-[var(--text-secondary)]">
        还没有账号？{' '}
        <Link to="/register" className="font-semibold text-[var(--color-primary)] hover:underline">
          注册新账号
        </Link>
      </div>

      {import.meta.env.DEV && (
        <div className="mt-6 rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">本地演示账号（仅开发环境显示）</div>
            <span className="text-[10px] text-[var(--text-muted)]">点击填入</span>
          </div>
          <div className="mt-2 grid gap-1.5">
            {DEMO_ACCOUNTS.map((item) => (
              <button
                key={item.username}
                type="button"
                onClick={() => {
                  setUsername(item.username);
                  setPassword(item.password);
                  setError('');
                }}
                className="flex items-center justify-between gap-3 rounded-xl bg-white/80 border border-[var(--border-light)] px-3 py-2 text-left hover:border-[var(--color-primary-border)] transition-colors"
              >
                <span className="text-xs">
                  <span className="font-semibold text-[var(--text-primary)]">{item.label}</span>
                  <span className="text-[var(--text-muted)]"> · {item.role}</span>
                </span>
                <span className="text-[11px] font-mono text-[var(--text-tertiary)]">{item.username}</span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[10px] text-[var(--text-muted)] leading-relaxed">
            演示账号仅用于本地评审；管理员密码可用环境变量 ADMIN_INITIAL_PASSWORD 覆盖。
          </p>
        </div>
      )}
    </AuthLayout>
  );
}

export default LoginPage;
