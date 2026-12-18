import { HeartPulse } from 'lucide-react';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  withText?: boolean;
  subtitle?: boolean;
  light?: boolean;
}

const sizeMap = {
  sm: { box: 'w-9 h-9 rounded-xl', icon: 18, title: 'text-base', sub: 'text-[10px]' },
  md: { box: 'w-11 h-11 rounded-2xl', icon: 22, title: 'text-lg', sub: 'text-[11px]' },
  lg: { box: 'w-14 h-14 rounded-2xl', icon: 28, title: 'text-2xl', sub: 'text-xs' },
};

export function BrandMark({ size = 'md', withText = true, subtitle = true, light = false }: BrandMarkProps) {
  const s = sizeMap[size];
  return (
    <div className="flex items-center gap-3">
      <div
        className={`${s.box} bg-gradient-to-br from-[var(--ink-green-600)] to-[var(--teal-600)] text-white flex items-center justify-center shadow-sm shrink-0`}
        aria-hidden="true"
      >
        <HeartPulse size={s.icon} strokeWidth={2.4} />
      </div>
      {withText && (
        <div className="min-w-0">
          <div
            className={`${s.title} font-extrabold tracking-tight leading-tight ${
              light ? 'text-white' : 'text-[var(--text-primary)]'
            }`}
          >
            家康
          </div>
          {subtitle && (
            <div className={`${s.sub} ${light ? 'text-white/75' : 'text-[var(--text-muted)]'} font-medium whitespace-nowrap`}>
              家庭康复智能管理系统
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default BrandMark;
