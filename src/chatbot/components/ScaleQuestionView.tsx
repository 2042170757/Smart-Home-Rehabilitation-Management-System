/** Questionnaire filling mode — one question at a time. */

import React from 'react';
import { ClipboardList, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ScaleQuestion, ScaleFriendlyMeta } from './ScaleInteractionCard.types';
import { ScaleCardShell } from './ScaleCardShell';

interface Props {
  templateName: string;
  currentStep: number;
  questionsCount: number;
  progressPercent: number;
  question: ScaleQuestion;
  selectedScore: number | undefined;
  answeredCurrent: boolean;
  isLastQuestion: boolean;
  meta: ScaleFriendlyMeta;
  onSelectOption: (score: number, text: string) => void;
  onPrev: () => void;
  onNext: () => void;
}

export const ScaleQuestionView: React.FC<Props> = ({
  templateName,
  currentStep,
  questionsCount,
  progressPercent,
  question,
  selectedScore,
  answeredCurrent,
  isLastQuestion,
  meta,
  onSelectOption,
  onPrev,
  onNext,
}) => (
  <ScaleCardShell>
    {/* Header */}
    <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
      <div className="flex items-center gap-2">
        <div className={`w-7 h-7 rounded-xl bg-gradient-to-tr ${meta.themeGradient} flex items-center justify-center text-white shadow-md`}>
          <ClipboardList size={14} />
        </div>
        <div>
          <span className="text-[10px] text-slate-400 font-bold block leading-none">正在答题</span>
          <span className="text-xs font-black text-slate-800 mt-0.5 block">{templateName}</span>
        </div>
      </div>
      <span className="text-[10px] font-black text-slate-400 bg-slate-50 border border-slate-100 px-2.5 py-0.5 rounded-full">
        {currentStep + 1} / {questionsCount} 题
      </span>
    </div>

    {/* Progress bar */}
    <div className="w-full bg-slate-100 h-1.5 rounded-full overflow-hidden">
      <div
        className="bg-gradient-to-r from-emerald-500 to-teal-600 h-full transition-all duration-300 rounded-full"
        style={{ width: `${progressPercent}%` }}
      />
    </div>

    {/* Question text */}
    <div className="space-y-3 min-h-[90px] flex flex-col justify-center py-2.5 bg-slate-50/40 rounded-2xl border border-slate-100 p-3.5">
      <div className="flex gap-2 items-start">
        <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg leading-none shrink-0 border border-emerald-100/50">
          Q{currentStep + 1}
        </span>
        <p className="text-xs font-black text-slate-700 leading-normal">{question.text}</p>
      </div>
    </div>

    {/* Options */}
    <div className="space-y-2">
      {question.options.map(opt => {
        const selected = selectedScore === opt.score;
        return (
          <button
            key={opt.score}
            type="button"
            onClick={() => onSelectOption(opt.score, opt.text)}
            className={`w-full text-left px-4 py-3.5 rounded-2xl text-xs font-semibold flex justify-between items-center transition-all duration-200 border ${
              selected
                ? 'border-emerald-400 bg-emerald-500/10 text-emerald-800 shadow-sm font-bold'
                : 'border-slate-100 bg-slate-50/70 text-slate-600 hover:bg-slate-100 hover:border-slate-200 active:scale-[0.99]'
            }`}
          >
            <span>{opt.text}</span>
            {selected && (
              <div className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center border-2 border-white shadow-sm shrink-0">
                <div className="w-1.5 h-1.5 rounded-full bg-white" />
              </div>
            )}
          </button>
        );
      })}
    </div>

    {/* Footer navigation */}
    <div className="flex justify-between items-center pt-2.5 border-t border-slate-100">
      <button
        onClick={onPrev}
        className="p-2.5 rounded-xl border border-slate-200 text-slate-400 hover:text-slate-600 hover:bg-slate-50 hover:border-slate-400 transition-colors active:scale-[0.97]"
        title="上一题"
      >
        <ChevronLeft size={16} />
      </button>

      <button
        onClick={onNext}
        disabled={!answeredCurrent}
        className={`flex items-center gap-1.5 px-5 py-2.5 rounded-2xl text-xs font-black text-white bg-gradient-to-r from-emerald-500 to-teal-600 shadow-md shadow-emerald-500/10 active:scale-[0.98] transition-all disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        {isLastQuestion ? '查看答卷并确认' : '下一题'}
        <ChevronRight size={13} />
      </button>
    </div>
  </ScaleCardShell>
);
