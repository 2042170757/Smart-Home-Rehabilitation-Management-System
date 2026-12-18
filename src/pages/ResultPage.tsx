/**
 * ResultPage — 康复师评估报告中心
 *
 * 集中展示康复师推送的各类报告：
 * 1. 评估摘要（assessment summary）
 * 2. 已完成量表结果（scale results）
 * 3. 康复师制定的训练计划/运动处方（treatment plans）
 *
 * 数据来源：
 * - GET /api/integration/assessment/summary/{patientId}
 * - GET /api/integration/scale/results/by-patient/{patientId}
 * - GET /api/integration/plan/pending/{patientId}
 */

import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FileText,
  ClipboardCheck,
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Heart,
  HeartPulse,
  MessageCircle,
  Calendar,
  Stethoscope,
} from 'lucide-react';
import { useChatbotStore } from '../chatbot/store/useChatbotStore';
import { useAssessmentSummary } from './hooks/useAssessmentSummary';
import { useScaleResultsByPatient } from './hooks/useScaleResultsByPatient';
import { useTreatmentPlan, parseTranslatedPlan } from './hooks/useTreatmentPlan';
import { useScaleStore } from '../chatbot/store/useScaleStore';
import { AppLayout } from '../chatbot/components/AppLayout';
import { formatScaleScore } from '../api/scaleCalculations';
import type { ScaleResultRecord } from '../services/scaleService';
import type { AssessmentSummary, TreatmentPlan } from '../services/types';

// ── Helpers ──

/** Risk level → Tailwind border + bg classes for the card left border */
function riskBorderColor(level: string): string {
  switch (level) {
    case 'high':
      return 'border-l-red-500 bg-red-50/40';
    case 'medium':
      return 'border-l-amber-400 bg-amber-50/40';
    case 'low':
      return 'border-l-emerald-500 bg-emerald-50/30';
    default:
      return 'border-l-slate-300 bg-slate-50/30';
  }
}

/** Risk level → badge classes */
function riskBadgeColors(level: string): string {
  switch (level) {
    case 'high':
      return 'bg-red-100 text-red-700 border-red-200';
    case 'medium':
      return 'bg-amber-100 text-amber-700 border-amber-200';
    case 'low':
      return 'bg-emerald-100 text-emerald-700 border-emerald-200';
    default:
      return 'bg-slate-100 text-slate-500 border-slate-200';
  }
}

function riskLabel(level: string): string {
  switch (level) {
    case 'high':
      return '高风险';
    case 'medium':
      return '中风险';
    case 'low':
      return '低风险';
    default:
      return '未知';
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return dateStr;
  }
}

// ── Sub-components ──

/**
 * 评估摘要卡片
 * 左侧彩色边框指示风险等级：绿色=低，黄色=中，红色=高
 */
const AssessmentCard: React.FC<{
  assessment: AssessmentSummary;
}> = ({ assessment }) => {
  const [expanded, setExpanded] = useState(true);
  const level = assessment.risk_level;
  const borderColor = riskBorderColor(level);
  const badgeColor = riskBadgeColors(level);
  const concerns = Array.isArray(assessment.concerns) ? assessment.concerns : [];
  const recommendations = Array.isArray(assessment.recommendations) ? assessment.recommendations : [];

  return (
    <div
      className={`rounded-2xl border-l-4 bg-white border border-slate-100 ${borderColor} shadow-sm overflow-hidden transition-all`}
    >
      <div className="p-4">
        {/* Header */}
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center">
              <FileText className="w-4 h-4 text-emerald-600" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">
                综合评估报告
              </h3>
              <p className="text-[11px] text-slate-400 font-medium flex items-center gap-1 mt-0.5">
                <Calendar className="w-3 h-3" />
                {formatDate(assessment.created_at)}
              </p>
            </div>
          </div>
          <span
            className={`text-[11px] font-extrabold px-2.5 py-1 rounded-full border ${badgeColor}`}
          >
            {riskLabel(level)}
          </span>
        </div>

        {/* Summary text */}
        <p className="text-xs text-slate-600 leading-relaxed mt-2 line-clamp-2">
          {assessment.summary_text || '暂无摘要'}
        </p>

        {/* Expandable details */}
        {expanded && (
          <div className="mt-3 pt-3 border-t border-slate-100 space-y-3">
            {/* Translated summary (Phase 6: 家长友好版) */}
            {assessment.translated_summary_text && (
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-600">
                  {(() => {
                    try {
                      const parsed = JSON.parse(assessment.translated_summary_text);
                      return parsed.parent_summary || assessment.summary_text;
                    } catch {
                      return assessment.summary_text;
                    }
                  })()}
                </p>
              </div>
            )}

            {/* Concerns */}
            {concerns.length > 0 && (
              <div>
                <p className="text-[10px] font-extrabold text-amber-600 mb-1.5 uppercase tracking-wider">
                  需要关注的方面
                </p>
                <ul className="space-y-1">
                  {concerns.map((c, i) => (
                    <li
                      key={i}
                      className="text-[11px] text-slate-600 flex items-start gap-1.5"
                    >
                      <span className="text-amber-500 flex-shrink-0">•</span>
                      {c}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Recommendations */}
            {recommendations.length > 0 && (
              <div>
                <p className="text-[10px] font-extrabold text-emerald-600 mb-1.5 uppercase tracking-wider">
                  康复师建议
                </p>
                <ul className="space-y-1">
                  {recommendations.map((r, i) => (
                    <li
                      key={i}
                      className="text-[11px] text-slate-600 flex items-start gap-1.5"
                    >
                      <span className="text-emerald-500 flex-shrink-0">•</span>
                      {r}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Expand/collapse toggle */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-2 flex items-center gap-1 text-[11px] font-bold text-emerald-600 hover:text-emerald-700 transition-colors cursor-pointer"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              收起详情
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              查看详情
            </>
          )}
        </button>
      </div>
    </div>
  );
};

/**
 * 量表结果卡片
 * 显示量表名称、得分、日期，可展开查看各维度评分详情
 */
const ScaleResultCard: React.FC<{
  result: ScaleResultRecord;
}> = ({ result }) => {
  const [expanded, setExpanded] = useState(false);
  const scaleData = result.scale_data;

  // 优先展示真实得分 "36/60"，进度条仍按 percentageScore；缺 totalScore 时回退 "60%"
  const scoreDisplay = formatScaleScore(scaleData);

  return (
    <div className="rounded-2xl bg-white border border-slate-100 shadow-sm overflow-hidden transition-all">
      <div className="p-4">
        {/* Header */}
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-blue-50 flex items-center justify-center">
              <ClipboardCheck className="w-4 h-4 text-blue-600" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">
                {scaleData?.scaleName || result.scale_id || '量表评估'}
              </h3>
              <p className="text-[11px] text-slate-400 font-medium flex items-center gap-1 mt-0.5">
                <Calendar className="w-3 h-3" />
                {result.submitted_at
                  ? formatDate(result.submitted_at)
                  : formatDate(result.created_at)}
              </p>
            </div>
          </div>
          <span className="text-[11px] font-extrabold px-2.5 py-1 rounded-full border bg-emerald-100 text-emerald-700 border-emerald-200">
            已完成
          </span>
        </div>

        {/* Score bar */}
        {scoreDisplay && (
          <div className="mt-2 flex items-center gap-2">
            <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full transition-all"
                style={{ width: `${scoreDisplay.percent}%` }}
              />
            </div>
            <span className="text-sm font-bold text-emerald-600">
              {scoreDisplay.text}
            </span>
          </div>
        )}

        {/* Expandable dimension details */}
        {expanded &&
          scaleData &&
          'dimensions' in scaleData &&
          scaleData.dimensions &&
          Object.keys(scaleData.dimensions).length > 0 && (
            <div className="mt-3 pt-3 border-t border-slate-100">
              <p className="text-[10px] font-extrabold text-slate-500 mb-2 uppercase tracking-wider">
                各维度得分
              </p>
              <div className="space-y-1.5">
                {Object.entries(scaleData.dimensions).map(([key, value]) => (
                  <div key={key} className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-600 w-20 flex-shrink-0 font-medium truncate">
                      {key}
                    </span>
                    <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-500 rounded-full"
                        style={{
                          width: `${Math.min(Math.max(Number(value) || 0, 0), 100)}%`,
                        }}
                      />
                    </div>
                    <span className="text-[11px] text-slate-500 font-medium w-8 text-right">
                      {value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

        {/* Expand/collapse toggle */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-2 flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-700 transition-colors cursor-pointer"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              收起详情
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              查看评分详情
            </>
          )}
        </button>
      </div>
    </div>
  );
};

/**
 * 运动处方卡片
 * 显示康复师制定的训练计划内容
 */
const PlanCard: React.FC<{
  plan: TreatmentPlan;
}> = ({ plan }) => {
  const [expanded, setExpanded] = useState(false);

  const statusLabel = (() => {
    switch (plan.status) {
      case 'pending':
        return '待确认';
      case 'acknowledged':
        return '已确认';
      case 'in_progress':
        return '进行中';
      case 'completed':
        return '已完成';
      default:
        return plan.status;
    }
  })();

  const statusBadge = (() => {
    switch (plan.status) {
      case 'pending':
        return 'bg-amber-100 text-amber-700 border-amber-200';
      case 'acknowledged':
        return 'bg-blue-100 text-blue-700 border-blue-200';
      case 'in_progress':
        return 'bg-emerald-100 text-emerald-700 border-emerald-200';
      case 'completed':
        return 'bg-slate-100 text-slate-500 border-slate-200';
      default:
        return 'bg-slate-100 text-slate-500 border-slate-200';
    }
  })();

  // Phase 6: Parse translated_plan_content for parent-friendly version（字段归一化，缺字段不崩）
  const translatedPlan = useMemo(() => parseTranslatedPlan(plan), [plan]);

  return (
    <div className="rounded-2xl bg-white border border-slate-100 shadow-sm overflow-hidden transition-all">
      <div className="p-4">
        {/* Header */}
        <div className="flex items-start justify-between mb-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-violet-50 flex items-center justify-center">
              <Activity className="w-4 h-4 text-violet-600" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">
                康复师训练计划
              </h3>
              <p className="text-[11px] text-slate-400 font-medium flex items-center gap-1 mt-0.5">
                <Calendar className="w-3 h-3" />
                {formatDate(plan.created_at)}
                {plan.therapist_name && <> · {plan.therapist_name}</>}
              </p>
            </div>
          </div>
          <span
            className={`text-[11px] font-extrabold px-2.5 py-1 rounded-full border ${statusBadge}`}
          >
            {statusLabel}
          </span>
        </div>

        {/* Plan content preview — Phase 6: show translated title when available */}
        <p className="text-xs text-slate-600 leading-relaxed mt-2 line-clamp-2">
          {translatedPlan
            ? `${translatedPlan.parent_title} — ${translatedPlan.today_focus}`
            : plan.plan_content
              ? plan.plan_content.replace(/[#*_`>-]/g, '').trim().slice(0, 120) +
                (plan.plan_content.length > 120 ? '...' : '')
              : '暂无内容'}
        </p>

        {/* Expandable full plan — Phase 6: translated version when available */}
        {expanded && (
          <div className="mt-3 pt-3 border-t border-slate-100">
            {translatedPlan ? (
              <div className="space-y-4">
                {/* Title & focus */}
                <div className="rounded-xl bg-violet-50 p-3">
                  <h4 className="text-sm font-extrabold text-slate-800">{translatedPlan.parent_title}</h4>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">{translatedPlan.today_focus}</p>
                  {translatedPlan.estimated_minutes > 0 && (
                    <p className="text-xs text-slate-500 mt-1 font-medium">预计 {translatedPlan.estimated_minutes} 分钟</p>
                  )}
                </div>

                {/* Exercise cards */}
                {translatedPlan.exercises.map((exercise, i) => (
                  <div key={i} className="rounded-xl bg-slate-50 p-3">
                    <h5 className="text-sm font-extrabold text-slate-800">{i + 1}. {exercise.name}</h5>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{exercise.purpose}</p>

                    {exercise.how_to_do.length > 0 && (
                      <div className="mt-2">
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">怎么做</p>
                        <ol className="mt-1 space-y-0.5">
                          {exercise.how_to_do.map((step, j) => (
                            <li key={j} className="text-xs text-slate-700 flex items-start gap-1.5">
                              <span className="font-extrabold text-violet-600 flex-shrink-0">{j + 1}.</span>
                              <span className="leading-relaxed">{step}</span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {/* Dosage badges */}
                    {exercise.dosage && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {exercise.dosage.sets && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-violet-100 text-violet-700">
                            {exercise.dosage.sets}
                          </span>
                        )}
                        {exercise.dosage.reps && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                            {exercise.dosage.reps}
                          </span>
                        )}
                        {exercise.dosage.frequency && (
                          <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                            {exercise.dosage.frequency}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Cautions */}
                    {exercise.cautions.length > 0 && (
                      <div className="mt-2 p-2.5 bg-amber-50 rounded-lg border border-amber-100">
                        <p className="text-[10px] font-extrabold text-amber-700 flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          注意事项
                        </p>
                        <ul className="mt-1 space-y-0.5">
                          {exercise.cautions.map((caution, j) => (
                            <li key={j} className="text-[11px] text-amber-800 flex items-start gap-1.5">
                              <span className="flex-shrink-0 mt-0.5">•</span>
                              <span>{caution}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ))}

                {/* Stop conditions */}
                {translatedPlan.stop_conditions.length > 0 && (
                  <div className="rounded-xl bg-red-50 p-3 border border-red-100">
                    <p className="text-[10px] font-extrabold text-red-700 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      什么情况下要停止训练？
                    </p>
                    <ul className="mt-1.5 space-y-0.5">
                      {translatedPlan.stop_conditions.map((cond, i) => (
                        <li key={i} className="text-[11px] text-red-800 flex items-start gap-1.5">
                          <span className="flex-shrink-0 mt-0.5">•</span>
                          <span>{cond}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Contact therapist */}
                {translatedPlan.contact_therapist_when.length > 0 && (
                  <div className="rounded-xl bg-blue-50 p-3 border border-blue-100">
                    <p className="text-[10px] font-extrabold text-blue-700 flex items-center gap-1">
                      <Heart className="w-3 h-3" />
                      什么时候要联系康复师？
                    </p>
                    <ul className="mt-1.5 space-y-0.5">
                      {translatedPlan.contact_therapist_when.map((item, i) => (
                        <li key={i} className="text-[11px] text-blue-800 flex items-start gap-1.5">
                          <span className="flex-shrink-0 mt-0.5">•</span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl bg-slate-50 p-3">
                <pre className="text-xs text-slate-600 whitespace-pre-wrap font-sans leading-relaxed">
                  {plan.plan_content || '暂无内容'}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* Expand/collapse toggle */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-2 flex items-center gap-1 text-[11px] font-bold text-violet-600 hover:text-violet-700 transition-colors cursor-pointer"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              收起详情
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              查看完整计划
            </>
          )}
        </button>
      </div>
    </div>
  );
};

// ── Collapsible section wrapper ──
/**
 * 可折叠的分组容器，用于将次要内容默认收起。
 * - count > 0 ⇒ 点击展开后显示子内容
 * - count === 0 ⇒ 展开后显示 emptyMessage 温暖的引导文案
 */
const CollapsibleSection: React.FC<{
  title: string;
  accentColor: string;
  count: number;
  defaultOpen?: boolean;
  emptyMessage?: string;
  children: React.ReactNode;
}> = ({ title, accentColor, count, defaultOpen = false, emptyMessage, children }) => {
  const [open, setOpen] = useState(count > 0 ? defaultOpen : false);
  const accentColors: Record<string, string> = {
    blue: 'bg-blue-500',
    violet: 'bg-violet-500',
    emerald: 'bg-emerald-500',
  };
  const dotColor = accentColors[accentColor] || 'bg-slate-500';

  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 w-full mb-3 select-none cursor-pointer group"
      >
        <span className={`w-1 h-4 rounded-full ${dotColor} inline-block`} />
        <h2 className="text-sm font-extrabold text-slate-700">{title}</h2>
        {count > 0 && (
          <span className="text-[11px] text-slate-400 font-medium">({count})</span>
        )}
        <span className="ml-auto flex items-center gap-1 text-xs text-slate-400 group-hover:text-slate-600 transition-colors">
          {open ? (
            <>
              收起 <ChevronUp size={14} />
            </>
          ) : (
            <>
              展开查看 <ChevronDown size={14} />
            </>
          )}
        </span>
      </button>
      {open && (
        count > 0 ? children : (
          emptyMessage ? (
            <div className="text-center py-8 bg-slate-50/60 rounded-2xl border border-slate-100/80">
              <p className="text-sm text-slate-400 leading-relaxed">{emptyMessage}</p>
            </div>
          ) : null
        )
      )}
    </section>
  );
};

// ── Main component ──

export const ResultPage: React.FC = () => {
  const navigate = useNavigate();
  const patientId = useChatbotStore((s) => s.patientId);
  const patientName = useChatbotStore((s) => s.patientName);

  // Fetch all report data sources
  const { assessment, loading: assessmentLoading } = useAssessmentSummary(patientId);
  const { results: scaleResults, loading: scaleLoading } = useScaleResultsByPatient(patientId);
  const { plans, loading: planLoading } = useTreatmentPlan(patientId);

  const pendingScales = useScaleStore((s) => s.pendingScales);

  const loading = assessmentLoading || scaleLoading || planLoading;
  const hasData = assessment || scaleResults.length > 0 || plans.length > 0;

  return (
    <AppLayout title="报告处方" backPath="/chat">
      {/* Loading state */}
      {loading && (
        <div className="flex flex-col items-center justify-center py-20">
          <div className="w-8 h-8 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin" />
          <span className="text-xs text-slate-400 mt-3">加载评估报告...</span>
        </div>
      )}

      {/* Empty state */}
      {!loading && !hasData && (
        <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
          <div className="w-16 h-16 rounded-full bg-emerald-50 text-emerald-500 flex items-center justify-center mb-5">
            <Stethoscope className="w-8 h-8" />
          </div>
          <h2 className="text-base font-extrabold text-slate-700 mb-2">
            {patientName ? `${patientName}的报告处方` : '还没有报告与处方'}
          </h2>
          <p className="text-sm text-slate-400 mb-6 max-w-xs leading-relaxed">
            {patientName
              ? `${patientName} 还没有收到康复师的评估报告哦，完成评估后这里就会有结果啦`
              : '康复师还没有发来评估报告哦，完成评估后这里就会有结果啦'
            }{' '}
            <span role="img" aria-label="sparkles">✨</span>
          </p>
          <button
            onClick={() => navigate('/chat')}
            className="flex items-center gap-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 via-emerald-600 to-teal-600 text-white font-bold text-sm transition-all hover:shadow-lg hover:shadow-emerald-500/15 active:scale-[0.98] cursor-pointer"
          >
            <MessageCircle size={16} />
            返回首页咨询小柱
          </button>
        </div>
      )}

      {/* Data sections */}
      {!loading && hasData && (
        <div className="space-y-5">
          {/* ── Section: 最新评估摘要（Hero） ── */}
          {assessment && (
            <section className="relative">
              {/* 高亮装饰线 */}
              <div className="absolute -left-1 top-0 bottom-0 w-1 bg-gradient-to-b from-emerald-400 via-emerald-500 to-teal-500 rounded-full opacity-60" />
              <div className="flex items-center gap-2 mb-3 ml-2 select-none">
                <span className="w-1 h-4 rounded-full bg-emerald-500 inline-block" />
                <h2 className="text-sm font-extrabold text-slate-800">
                  最新评估摘要
                </h2>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 border border-emerald-200">
                  最重要
                </span>
              </div>
              <div className="ml-1">
                <AssessmentCard assessment={assessment} />
              </div>
            </section>
          )}

          {/* ── Section: 最近量表结果（默认收起） ── */}
          <CollapsibleSection
            title="最近量表结果"
            accentColor="blue"
            count={scaleResults.length}
            defaultOpen={false}
            emptyMessage="还没有完成过量表评估哦，康复师分配量表后在这里查看结果 ✨"
          >
            <div className="space-y-3">
              {scaleResults.map((result) => (
                <ScaleResultCard key={result.task_id} result={result} />
              ))}
            </div>
          </CollapsibleSection>

          {/* ── Section: 康复师处方（默认收起） ── */}
          <CollapsibleSection
            title="康复师处方"
            accentColor="violet"
            count={plans.length}
            defaultOpen={false}
            emptyMessage="康复师正在为您制定个性化的训练计划，完成后将自动推送到这里"
          >
            <div className="space-y-3">
              {plans.map((plan) => (
                <PlanCard key={plan.plan_id} plan={plan} />
              ))}
            </div>
          </CollapsibleSection>

          {/* P2-7: 待填量表入口 */}
          {pendingScales.length > 0 && (
            <button
              type="button"
              onClick={() => navigate('/scales')}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-2xl border border-amber-200 bg-amber-50 text-amber-700 font-bold text-sm transition-all hover:bg-amber-100 active:scale-[0.98] cursor-pointer shadow-sm"
            >
              <ClipboardCheck size={16} />
              去填写量表（{pendingScales.length} 份待填）→
            </button>
          )}

          {/* ── Bottom action buttons ── */}
          <div className="flex flex-col gap-2 pt-2 pb-4">
            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 via-emerald-600 to-teal-600 text-white font-bold text-sm transition-all hover:shadow-lg hover:shadow-emerald-500/15 active:scale-[0.98] cursor-pointer"
            >
              <MessageCircle size={16} />
              返回首页咨询小柱
            </button>
            <button
              type="button"
              onClick={() => navigate('/tracking')}
              className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl border border-slate-200 bg-white text-slate-600 font-bold text-sm transition-all hover:bg-slate-50 active:scale-[0.98] cursor-pointer shadow-sm"
            >
              <HeartPulse size={16} />
              查看训练打卡
            </button>
          </div>
        </div>
      )}
    </AppLayout>
  );
};

export default ResultPage;
