/** Daily tracking form — 2-minute, 4-step form. */

import React, { useState, useMemo } from 'react';
import { Activity, Heart, Shield, AlertTriangle, Send, Flame } from 'lucide-react';
import {
  useTrackingStore,
  toLocalDateString,
  findTodayRecord,
} from '../store/useTrackingStore';
import { TrackPainStep } from './TrackPainStep';
import { TrackExerciseStep } from './TrackExerciseStep';
import { TrackBraceStep } from './TrackBraceStep';
import { TrackOtherStep } from './TrackOtherStep';

const STEPS = [
  { title: '疼痛情况', icon: Heart },
  { title: '康复训练', icon: Activity },
  { title: '支具佩戴', icon: Shield },
  { title: '其他情况', icon: AlertTriangle },
];

export const DailyTrackingForm: React.FC = () => {
  const submitDaily = useTrackingStore((s) => s.submitDaily);
  const patientId = useTrackingStore((s) => s.patientId);
  const isLoadingHistory = useTrackingStore((s) => s.isLoadingHistory);
  const historyError = useTrackingStore((s) => s.historyError);
  const loadHistory = useTrackingStore((s) => s.loadHistory);
  const dailyRecords = useTrackingStore((s) => s.dailyRecords);
  // 只订阅原始 dailyRecords，派生 todayRecord 在 useMemo 中计算（避免 selector 返回派生对象）
  const todayRecord = useMemo(() => findTodayRecord(dailyRecords), [dailyRecords]);

  // P2-4: 计算连续打卡天数
  const streakDays = useMemo(() => {
    const safeRecords = dailyRecords || [];
    if (safeRecords.length === 0) return 0;
    const dates = safeRecords
      .map((r) => r.date)
      .filter(Boolean)
      .sort()
      .reverse();
    let count = 0;
    const today = new Date();
    for (let i = 0; i < dates.length; i++) {
      const expected = new Date(today);
      expected.setDate(expected.getDate() - i);
      const expectedStr = expected.toISOString().split('T')[0];
      if (dates[i] === expectedStr) {
        count++;
      } else {
        break;
      }
    }
    return count;
  }, [dailyRecords]);

  const [step, setStep] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const [pain, setPain] = useState({ hasPain: false, level: 0, location: [] as string[], trigger: '', description: '' });
  const [exercise, setExercise] = useState({ completed: false, exercises: [] as string[], duration: 0, difficulty: 3, notes: '' });
  const [brace, setBrace] = useState({ worn: false, hours: 0, comfort: 3, skinIssue: '无', adjustment: '' });
  const [abnormalSymptoms, setAbnormalSymptoms] = useState<string[]>([]);
  const [mood, setMood] = useState(3);
  const [sleep, setSleep] = useState(3);

  const handleSubmit = () => {
    if (!patientId) {
      setSubmitError('尚未绑定孩子档案，请返回登录页重新绑定后再打卡。');
      return;
    }
    setSubmitError('');
    setIsSubmitting(true);
    const today = toLocalDateString(new Date());
    const ok = submitDaily({
      date: today,
      pain: { id: '', date: today, hasPain: pain.hasPain, level: pain.level, location: pain.location, trigger: pain.trigger, description: pain.description },
      exercise: { id: '', date: today, completed: exercise.completed, exercises: exercise.exercises, duration: exercise.duration, difficulty: exercise.difficulty, notes: exercise.notes },
      brace: { id: '', date: today, worn: brace.worn, hours: brace.hours, comfort: brace.comfort, skinIssue: brace.skinIssue, adjustment: brace.adjustment },
      abnormalSymptoms, abnormalNotes: '', mood, sleep,
    });
    if (!ok) {
      setSubmitError('打卡提交失败，请返回登录页重新绑定后再试。');
    }
    setIsSubmitting(false);
  };

  // ── Already submitted today — celebration view ──
  if (todayRecord) {
    return (
      <div className="bg-gradient-to-br from-emerald-50 to-teal-50 rounded-2xl p-6 text-center border border-emerald-200 celebration-bounce">
        {/* 🎉 庆祝表情 */}
        <div className="text-5xl mb-3 celebration-emoji">🎉</div>
        <h3 className="text-lg font-extrabold text-emerald-800 mb-1">
          太棒了！今天的打卡完成啦
        </h3>
        <p className="text-sm text-emerald-600 font-medium">
          感谢您的记录，康复师会查看您的数据
        </p>

        {/* 连续打卡天数 */}
        {streakDays > 0 && (
          <div className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-100 rounded-full text-sm font-bold text-emerald-700">
            <Flame className="w-4 h-4 text-orange-500" />
            已连续打卡 {streakDays} 天
          </div>
        )}

        <div className="mt-4 text-xs text-emerald-500">
          提交时间：{new Date(todayRecord.createdAt).toLocaleString('zh-CN')}
        </div>
      </div>
    );
  }

  // ── Active form ──
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden">
      {/* 历史打卡同步状态（非阻塞） */}
      {isLoadingHistory && (
        <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-100 text-xs text-slate-500">
          正在同步历史打卡记录...
        </div>
      )}
      {historyError && (
        <div
          role="status"
          className="px-6 py-2.5 bg-amber-50 border-b border-amber-100 text-xs text-amber-700 flex items-center justify-between gap-3"
        >
          <span>历史打卡记录暂时加载失败，不影响今日打卡。</span>
          <button
            type="button"
            onClick={() => { if (patientId) void loadHistory(patientId); }}
            className="font-bold text-amber-800 underline underline-offset-2"
          >
            重试
          </button>
        </div>
      )}
      {/* Progress bar */}
      <div className="bg-slate-50 px-6 py-4 border-b border-slate-100">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-semibold text-slate-800">每日追踪</h2>
          <span className="text-sm text-slate-500">{step + 1} / {STEPS.length}</span>
        </div>
        <div className="flex gap-2">
          {STEPS.map((s, i) => {
            const Icon = s.icon;
            return (
              <div key={i} className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                i === step ? 'bg-emerald-100 text-emerald-700' : i < step ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'
              }`}>
                <Icon size={14} />{s.title}
              </div>
            );
          })}
        </div>
      </div>

      {/* Step content */}
      <div className="p-6">
        {step === 0 && <TrackPainStep pain={pain} setPain={setPain} />}
        {step === 1 && <TrackExerciseStep exercise={exercise} setExercise={setExercise} />}
        {step === 2 && <TrackBraceStep brace={brace} setBrace={setBrace} />}
        {step === 3 && (
          <TrackOtherStep
            abnormalSymptoms={abnormalSymptoms} setAbnormalSymptoms={setAbnormalSymptoms}
            mood={mood} setMood={setMood} sleep={sleep} setSleep={setSleep}
          />
        )}
      </div>

      {/* Footer */}
      <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-between">
        <button onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}
          className="px-4 py-2 text-sm text-slate-600 hover:text-slate-800 disabled:opacity-30 disabled:cursor-not-allowed">
          上一步
        </button>
        <div className="flex items-center gap-2">
          {/* P1-3: 支具步骤支持跳过 */}
          {step === 2 && (
            <button onClick={() => {
              setBrace({ worn: false, hours: 0, comfort: 3, skinIssue: '无', adjustment: '' });
              setStep(step + 1);
            }}
              className="px-4 py-2 text-sm text-slate-500 hover:text-slate-700 transition-colors rounded-xl border border-slate-200">
              跳过
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button onClick={() => setStep(step + 1)}
              className="px-6 py-2 bg-emerald-500 text-white rounded-xl text-sm font-medium hover:bg-emerald-600 transition-colors">
              下一步
            </button>
          ) : (
            <button onClick={handleSubmit} disabled={isSubmitting}
              className="px-6 py-2 bg-emerald-500 text-white rounded-xl text-sm font-medium hover:bg-emerald-600 transition-colors flex items-center gap-2 disabled:opacity-50">
              <Send size={14} />{isSubmitting ? '提交中...' : '完成打卡 ✅'}
            </button>
          )}
        </div>
      </div>
      {submitError && (
        <div
          role="alert"
          aria-live="polite"
          className="px-6 py-3 bg-red-50 border-t border-red-100 text-xs font-medium text-red-700"
        >
          {submitError}
        </div>
      )}
    </div>
  );
};

export default DailyTrackingForm;
