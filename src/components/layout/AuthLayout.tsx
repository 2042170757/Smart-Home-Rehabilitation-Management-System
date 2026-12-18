import type { ReactNode } from 'react';
import { CheckCircle2, ShieldCheck, Users } from 'lucide-react';
import { BrandMark } from '../BrandMark';

interface AuthLayoutProps {
  children: ReactNode;
  eyebrow?: string;
  title: string;
  subtitle?: string;
}

const POINTS = [
  { icon: ShieldCheck, title: '先审核，再使用', text: '患者/家属与医护注册后，须管理员审核通过才能登录。' },
  { icon: Users, title: '一个账号，一位患者', text: '患者与家属共用一个账号；医护共享全部患者与待办。' },
  { icon: CheckCircle2, title: '计划必须经审核才生效', text: '草稿不生成任务；同一医护账号审核也须显式确认并留审计。' },
];

export function AuthLayout({ children, eyebrow, title, subtitle }: AuthLayoutProps) {
  return (
    <div className="min-h-[100dvh] w-full relative overflow-hidden bg-[var(--bg-page)]">
      <div className="pointer-events-none absolute -top-32 -left-24 w-[420px] h-[420px] rounded-full bg-emerald-200/35 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-40 -right-24 w-[480px] h-[480px] rounded-full bg-teal-200/30 blur-3xl" />
      <div className="pointer-events-none absolute top-1/3 right-1/4 w-64 h-64 rounded-full bg-amber-100/40 blur-3xl" />
      <div className="relative z-10 max-w-6xl mx-auto min-h-[100dvh] px-4 sm:px-6 py-6 lg:py-10 grid lg:grid-cols-[1.05fr_0.95fr] gap-8 lg:gap-12 items-center">
        <section className="hidden lg:flex flex-col justify-center">
          <BrandMark size="lg" />
          <h1 className="mt-8 text-4xl xl:text-[2.7rem] font-extrabold tracking-tight text-[var(--text-primary)] leading-[1.2]">
            家庭康复，
            <br />
            从一份<span className="text-[var(--color-primary)]">可信的计划</span>开始。
          </h1>
          <p className="mt-4 text-[var(--text-base)] leading-relaxed text-[var(--text-secondary)] max-w-xl">
            家康把康复计划、执行反馈、障碍驱动跟进与阶段画像连成可追溯的闭环；让模型负责草案与表达，让规则与专业人员掌握触发、审核与生效。
          </p>
          <div className="mt-8 space-y-3 max-w-xl">
            {POINTS.map(({ icon: Icon, title: itemTitle, text }) => (
              <div key={itemTitle} className="flex items-start gap-3 rounded-2xl border border-white/80 bg-white/70 backdrop-blur px-4 py-3">
                <div className="w-8 h-8 rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
                  <Icon size={17} />
                </div>
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">{itemTitle}</div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">{text}</div>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-6 text-xs text-[var(--text-muted)]">
            本系统用于家庭康复管理辅助，不构成诊断、处方或急救承诺；演示环境仅使用合成数据。
          </p>
        </section>

        <section className="flex flex-col justify-center">
          <div className="lg:hidden mb-6 flex justify-center">
            <BrandMark size="md" />
          </div>
          <div className="w-full max-w-[520px] mx-auto rounded-3xl border border-white/80 bg-white/95 shadow-2xl shadow-emerald-950/5 p-6 sm:p-8 backdrop-blur-md">
            {eyebrow && (
              <div className="text-[11px] font-bold tracking-[0.16em] uppercase text-[var(--color-primary)]">{eyebrow}</div>
            )}
            <h2 className="mt-1.5 text-2xl font-extrabold tracking-tight text-[var(--text-primary)]">{title}</h2>
            {subtitle && <p className="mt-2 text-sm text-[var(--text-secondary)] leading-relaxed">{subtitle}</p>}
            <div className="mt-6">{children}</div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default AuthLayout;
