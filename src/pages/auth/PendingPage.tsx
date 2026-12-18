import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ClipboardCheck, Clock, ShieldCheck } from 'lucide-react';
import { AuthLayout } from '../../components/layout/AuthLayout';

export function PendingPage() {
  const [params] = useSearchParams();
  const username = params.get('username');
  const role = params.get('role');
  const isMedical = role === 'medical';

  return (
    <AuthLayout
      eyebrow="注册已提交"
      title="等待管理员审核"
      subtitle="你的账号已进入待审核队列。管理员审核通过后，即可使用刚才注册的用户名和密码登录。"
    >
      <div className="rounded-2xl border border-[var(--color-primary-border)] bg-[var(--color-primary-light)] p-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-white text-[var(--color-primary)] flex items-center justify-center shrink-0 shadow-sm">
            <Clock size={20} />
          </div>
          <div>
            <div className="text-sm font-bold text-[var(--text-primary)]">账号状态：待审核</div>
            {username && (
              <div className="mt-1 text-xs text-[var(--text-secondary)]">
                用户名：<span className="font-mono font-semibold text-[var(--text-primary)]">{username}</span>
                {role ? ` · ${isMedical ? '医护' : '患者/家属'}` : ''}
              </div>
            )}
            <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {isMedical
                ? '审核通过后，你将进入医护工作台，可查看全部患者档案；临床资料与计划审核将在后续切片开放。'
                : '审核通过后，请先补全患者档案与提醒偏好，再进入首页。患者与家属共用此账号。'}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-5 space-y-2.5">
        {[
          { icon: ShieldCheck, text: '管理员是系统内置账号，不开放注册；仅管理员可审核、停用或重置账号。' },
          { icon: ClipboardCheck, text: '如果长时间未通过，请联系管理员确认；审核未通过时登录会看到明确提示。' },
          { icon: CheckCircle2, text: '审核通过后，请使用用户名 + 密码登录；无需家庭码或邀请码。' },
        ].map(({ icon: Icon, text }, index) => (
          <div key={index} className="flex items-start gap-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            <Icon size={15} className="mt-0.5 text-[var(--color-primary)] shrink-0" />
            <span>{text}</span>
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-col sm:flex-row gap-2.5">
        <Link
          to="/login"
          className="flex-1 h-11 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
        >
          前往登录
          <ArrowRight size={16} />
        </Link>
        <Link
          to="/register"
          className="flex-1 h-11 rounded-xl border border-[var(--border-default)] bg-white text-sm font-semibold text-[var(--text-secondary)] flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
        >
          再注册一个账号
        </Link>
      </div>
    </AuthLayout>
  );
}

export default PendingPage;
