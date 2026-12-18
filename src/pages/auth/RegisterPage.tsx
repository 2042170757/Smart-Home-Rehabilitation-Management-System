import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Loader2, Stethoscope, UserRound } from 'lucide-react';
import { AuthLayout } from '../../components/layout/AuthLayout';
import { authApi } from '../../services/authApi';
import { errorMessage } from '../../services/http';
import type { Role } from '../../types/auth';

const inputClass =
  'w-full h-11 rounded-xl border border-[var(--border-default)] bg-white px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/20 focus:border-[var(--color-primary)] transition-colors';

function validateUsername(value: string): string {
  if (!/^[A-Za-z0-9_]{4,32}$/.test(value.trim())) return '用户名需为 4–32 位字母、数字或下划线';
  return '';
}

function validatePassword(value: string): string {
  if (value.length < 8 || value.length > 64) return '密码长度需为 8–64 位';
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return '密码需同时包含字母和数字';
  if (/\s/.test(value)) return '密码不能包含空格';
  return '';
}

export function RegisterPage() {
  const navigate = useNavigate();
  const [role, setRole] = useState<Role>('patient');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [patientName, setPatientName] = useState('');
  const [title, setTitle] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (validateUsername(username)) return setError(validateUsername(username));
    if (!displayName.trim()) return setError('请填写姓名/昵称');
    if (role === 'patient' && !patientName.trim()) return setError('请填写患者姓名');
    if (role === 'medical' && title.trim().length > 20) return setError('职称/岗位说明不能超过 20 个字符');
    const passwordError = validatePassword(password);
    if (passwordError) return setError(passwordError);
    if (password !== confirmPassword) return setError('两次输入的密码不一致');

    setLoading(true);
    try {
      const payload =
        role === 'patient'
          ? { role: 'patient' as const, username: username.trim(), password, display_name: displayName.trim(), patient_name: patientName.trim() }
          : { role: 'medical' as const, username: username.trim(), password, display_name: displayName.trim(), ...(title.trim() ? { title: title.trim() } : {}) };
      const result = await authApi.register(payload);
      navigate(`/pending?username=${encodeURIComponent(result.account.username)}&role=${role}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err, '注册失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      eyebrow="首次使用家康"
      title="注册账号"
      subtitle="患者/家属与医护都可自助注册。提交后进入待审核状态，由管理员审核通过后才能登录。"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <fieldset>
          <legend className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">选择账号类型</legend>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              role="radio"
              aria-checked={role === 'patient'}
              onClick={() => setRole('patient')}
              className={`rounded-2xl border p-3 text-left transition-all ${
                role === 'patient'
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary-light)] shadow-sm'
                  : 'border-[var(--border-light)] bg-white hover:border-[var(--border-default)]'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <UserRound size={16} className="text-[var(--color-primary)]" />
                患者 / 家属
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                患者和家属共用一个账号；一个账号对应一位患者。
              </p>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={role === 'medical'}
              onClick={() => setRole('medical')}
              className={`rounded-2xl border p-3 text-left transition-all ${
                role === 'medical'
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary-light)] shadow-sm'
                  : 'border-[var(--border-light)] bg-white hover:border-[var(--border-default)]'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Stethoscope size={16} className="text-[var(--color-primary)]" />
                医护
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                医生与护理人员共用「医护」角色，各自注册账号、权限相同。
              </p>
            </button>
          </div>
        </fieldset>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="reg-username" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              用户名 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <input
              id="reg-username"
              name="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="4–32 位字母、数字或下划线"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="reg-display" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              姓名 / 昵称 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <input
              id="reg-display"
              name="display_name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={role === 'patient' ? '如：陈女士（家属）' : '如：张医生'}
              autoComplete="name"
              maxLength={30}
              className={inputClass}
            />
          </div>
        </div>

        {role === 'patient' ? (
          <div>
            <label htmlFor="reg-patient-name" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              患者姓名 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <input
              id="reg-patient-name"
              name="patient_name"
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="接受康复管理的患者姓名（演示请用合成姓名）"
              maxLength={30}
              className={inputClass}
            />
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              其他档案信息（性别、出生日期、联系方式、健康概况等）在审核通过后登录补全。
            </p>
          </div>
        ) : (
          <div>
            <label htmlFor="reg-title" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              职称 / 岗位说明（选填）
            </label>
            <input
              id="reg-title"
              name="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：医生、护理人员；仅用于展示，不影响权限"
              maxLength={20}
              className={inputClass}
            />
          </div>
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="reg-password" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              密码 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <input
              id="reg-password"
              name="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="8–64 位，需含字母和数字"
              autoComplete="new-password"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="reg-confirm" className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
              确认密码 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <input
              id="reg-confirm"
              name="confirm_password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入密码"
              autoComplete="new-password"
              className={inputClass}
            />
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
          {loading && <Loader2 size={17} className="animate-spin" />}
          {loading ? '正在提交注册…' : '提交注册，等待管理员审核'}
        </button>
      </form>

      <div className="mt-5 flex items-center justify-between text-sm">
        <Link to="/login" className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={15} />
          返回登录
        </Link>
        <span className="text-[11px] text-[var(--text-muted)]">注册后须管理员审核通过</span>
      </div>
    </AuthLayout>
  );
}

export default RegisterPage;
