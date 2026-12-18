/**
 * TodayActions — 今天可以做什么
 *
 * 聚焦康复师处方的训练执行。训练卡片数据来源：GET /api/integration/plan/pending
 */

import React from 'react';
import { ClipboardCheck, TrendingUp, Dumbbell, Clock } from 'lucide-react';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import type { TreatmentPlan, TranslatedPlan } from '../../pages/hooks/useTreatmentPlan';

export interface TodayActionsProps {
  childName?: string;
  treatmentPlan?: TreatmentPlan | null;
  /** Phase 6: 翻译后的家长友好版处方（优先使用） */
  translatedPlan?: TranslatedPlan | null;
  onViewTraining?: () => void;
  onRecordChange?: () => void;
}

export const TodayActions: React.FC<TodayActionsProps> = ({
  treatmentPlan,
  translatedPlan,
  onViewTraining,
  onRecordChange,
}) => {
  // 训练卡片动态内容 — Phase 6: 优先使用翻译后的内容
  const hasPlan = !!treatmentPlan;
  const trainingTitle = translatedPlan
    ? translatedPlan.parent_title
    : hasPlan
      ? '今日训练计划'
      : '等待训练处方';
  const trainingDesc = translatedPlan
    ? translatedPlan.today_focus
    : hasPlan
      ? `康复师 ${treatmentPlan!.therapist_name || ''} 已为孩子制定训练计划`
      : '康复师正在为孩子制定个性化训练计划';
  const trainingBtn = '去看看 👀';

  // 翻译后的时长信息
  const translatedMinutes = translatedPlan?.estimated_minutes;

  const actions = [
    {
      id: 'training',
      icon: hasPlan ? ClipboardCheck : Dumbbell,
      title: trainingTitle,
      desc: trainingDesc,
      buttonText: trainingBtn,
      btnVariant: 'primary' as const,
      bgColor: 'bg-gradient-to-br from-[var(--color-primary-light)] to-white',
      iconColor: 'text-[var(--color-primary)] bg-[var(--color-primary-light)] border border-[var(--color-primary-border)]',
      onClick: onViewTraining,
      extra: translatedMinutes ? (
        <span className="inline-flex items-center gap-1 text-[10px] font-extrabold mt-1 px-2 py-0.5 rounded-full bg-[var(--color-primary-light)] text-[var(--color-primary)]">
          <Clock className="w-3 h-3" />
          约{translatedMinutes}分钟
        </span>
      ) : null,
    },
    {
      id: 'record',
      icon: TrendingUp,
      title: '记录孩子的变化',
      desc: '打卡训练 · 记录感受 · 追踪进展',
      buttonText: '去记录',
      btnVariant: 'secondary' as const,
      bgColor: 'bg-gradient-to-br from-[var(--color-secondary-light)] to-white',
      iconColor: 'text-[var(--color-secondary)] bg-[var(--color-secondary-light)] border border-[var(--color-primary-border)]',
      onClick: onRecordChange,
    },
  ];

  return (
    <div className="w-full">
      <h2 className="text-base font-extrabold text-[var(--text-primary)] mb-4 flex items-center gap-2 select-none">
        <span className="w-1.5 h-4.5 rounded-full bg-[var(--color-primary)] inline-block" />
        今天可以做什么
      </h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <Card
              key={action.id}
              variant="interactive"
              padding="lg"
              radius="3xl"
              onClick={action.onClick}
              className={`${action.bgColor} flex flex-col justify-between items-start min-h-[170px] transition-all duration-300 hover:translate-y-[-2px]`}
            >
              <div className="w-full">
                {/* 图标 */}
                <div className={`w-9 h-9 rounded-[var(--radius-lg)] ${action.iconColor} flex items-center justify-center shadow-inner mb-3`}>
                  <Icon className="w-4.5 h-4.5" />
                </div>
                {/* 标题 & 说明 */}
                <h3 className="text-xs font-extrabold text-[var(--text-primary)] tracking-wide mb-1.5 leading-tight">
                  {action.title}
                </h3>
                <p className="text-[10px] text-[var(--text-secondary)] font-medium leading-relaxed mb-1">
                  {action.desc}
                </p>
                {'extra' in action && action.extra && (
                  <div className="mb-3">{action.extra}</div>
                )}
                {!('extra' in action && action.extra) && <div className="mb-3" />}
              </div>

              <div className="w-full">
                <Button
                  variant={action.btnVariant}
                  size="sm"
                  radius="full"
                  shadow
                  fullWidth
                  onClick={action.onClick}
                >
                  {action.buttonText}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
};

export default TodayActions;
