/** ScaleInteractionCard — questionnaire state machine. Delegates rendering to sub-views. */

import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useChatbotStore } from '../store/useChatbotStore';
import { submitScale } from '../../services/scaleService';
import { computeScaleScore } from '../../api/scaleCalculations';
import { SCALE_TEMPLATES, getScaleFriendlyMeta } from './ScaleInteractionCard.data';
import { ScaleIntroView } from './ScaleIntroView';
import { ScaleQuestionView } from './ScaleQuestionView';
import { ScaleConfirmView } from './ScaleConfirmView';
import { ScaleSuccessView, ScaleSubmittingView, ScaleErrorView } from './ScaleStatusViews';
import type {
  ScaleAnswer,
  ScaleAssessmentData,
  ScaleInteractionCardProps,
} from './ScaleInteractionCard.types';

export type { ScaleAnswer, ScaleAssessmentData } from './ScaleInteractionCard.types';

type Mode = 'intro' | 'filling' | 'confirm';
type Status = 'filling' | 'submitting' | 'success' | 'error';

export const ScaleInteractionCard: React.FC<ScaleInteractionCardProps> = ({
  taskId,
  sessionId,
  scaleId,
  onSubmitted,
}) => {
  const template = SCALE_TEMPLATES[scaleId] || SCALE_TEMPLATES['SRS-22'];
  const patientId = useChatbotStore((s) => s.patientId);
  const meta = getScaleFriendlyMeta(scaleId);

  const [mode, setMode] = useState<Mode>('intro');
  const [currentStep, setCurrentStep] = useState(0);
  const [answers, setAnswers] = useState<Record<number, { score: number; text: string }>>({});
  const [status, setStatus] = useState<Status>('filling');
  const [errorMsg, setErrorMsg] = useState('');
  const [submittedData, setSubmittedData] = useState<ScaleAssessmentData | null>(null);

  const questionsCount = template.questions.length;
  const currentQuestion = template.questions[currentStep];
  const progressPercent = Math.round(((currentStep + 1) / questionsCount) * 100);
  const answeredCurrent = answers[currentQuestion.id] !== undefined;

  const mountedRef = useRef(true);
  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // StrictMode 下 effect 会 mount → cleanup → mount：每次 setup 都要恢复 true，
    // 否则开发模式下 mountedRef 永远是 false，选完选项后不会自动进入下一题。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (advanceTimerRef.current) {
        clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };
  }, []);

  // ── Handlers ──

  const clearAdvanceTimer = useCallback(() => {
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  const handleSelectOption = useCallback((score: number, text: string) => {
    setAnswers(prev => ({ ...prev, [currentQuestion.id]: { score, text } }));
    // 取消上一次待执行的自动跳转：连续点击/双击同一题时不会连跳两题
    clearAdvanceTimer();
    if (currentStep < questionsCount - 1) {
      advanceTimerRef.current = setTimeout(() => {
        advanceTimerRef.current = null;
        if (mountedRef.current) setCurrentStep(prev => prev + 1);
      }, 200);
    } else {
      advanceTimerRef.current = setTimeout(() => {
        advanceTimerRef.current = null;
        if (mountedRef.current) setMode('confirm');
      }, 300);
    }
  }, [clearAdvanceTimer, currentStep, currentQuestion.id, questionsCount]);

  const handlePrev = useCallback(() => {
    clearAdvanceTimer();
    if (currentStep > 0) setCurrentStep(prev => prev - 1);
    else setMode('intro');
  }, [clearAdvanceTimer, currentStep]);

  const handleNext = useCallback(() => {
    clearAdvanceTimer();
    if (answeredCurrent && currentStep < questionsCount - 1) setCurrentStep(prev => prev + 1);
    else if (answeredCurrent) setMode('confirm');
  }, [clearAdvanceTimer, answeredCurrent, currentStep, questionsCount]);

  const handleEditQuestion = useCallback((qIndex: number) => {
    clearAdvanceTimer();
    setCurrentStep(qIndex);
    setMode('filling');
  }, [clearAdvanceTimer]);

  const handleReset = useCallback(() => {
    clearAdvanceTimer();
    setAnswers({});
    setCurrentStep(0);
    setMode('intro');
    setStatus('filling');
    setErrorMsg('');
  }, [clearAdvanceTimer]);

  const handleSubmit = useCallback(async () => {
    const unanswered = template.questions.filter(q => !answers[q.id]);
    if (unanswered.length > 0) {
      setErrorMsg(`还有 ${unanswered.length} 道题未填写，请点击返回补填`);
      setStatus('error');
      return;
    }

    setStatus('submitting');
    setErrorMsg('');

    try {
      const answersList: ScaleAnswer[] = template.questions.map(q => ({
        questionId: q.id, questionText: q.text, category: q.category,
        score: answers[q.id].score, answerText: answers[q.id].text,
      }));

      const { totalScore, maxScore, percentageScore, dimensions } = computeScaleScore(answersList, template.maxScore);

      const scaleData: ScaleAssessmentData = {
        scaleId: template.id,
        scaleName: template.name,
        filledBy: 'parent',
        totalScore, maxScore, percentageScore, dimensions,
        answers: answersList,
        aiInterpretation: `患者居家远程自主评定。患者评定总得分 ${totalScore}/${maxScore} (${percentageScore}%)。各子维度情况如下：功能活动平均 ${dimensions.functionActive}分，主观疼痛耐受 ${dimensions.pain}分，体态形象评定 ${dimensions.selfImage}分，精神情绪状态 ${dimensions.mentalHealth}分。该问卷由小柱助手自动回传工作台，已成功入档患者病历库。`,
        createdAt: Date.now(),
      };

      await submitScale({ task_id: taskId, session_id: sessionId, patient_id: patientId || undefined, scale_data: scaleData });
      setSubmittedData(scaleData);
      setStatus('success');
      if (onSubmitted) onSubmitted(scaleData);
    } catch (err) {
      console.error('[ScaleInteractionCard] Submit failed:', err);
      setErrorMsg(err instanceof Error ? err.message : '同步回传失败，请检查网络！');
      setStatus('error');
    }
  }, [answers, template, taskId, sessionId, patientId, onSubmitted]);

  // ── Render: dispatch to sub-view based on status/mode ──

  if (status === 'success' && submittedData) return <ScaleSuccessView data={submittedData} />;
  if (status === 'submitting') return <ScaleSubmittingView />;
  if (status === 'error') return <ScaleErrorView errorMsg={errorMsg} onRetry={() => setStatus('filling')} />;

  if (mode === 'intro') {
    return <ScaleIntroView template={template} meta={meta} onStart={() => setMode('filling')} />;
  }

  if (mode === 'confirm') {
    return (
      <ScaleConfirmView
        questions={template.questions}
        answers={answers}
        questionsCount={questionsCount}
        onEdit={handleEditQuestion}
        onSubmit={handleSubmit}
        onReset={handleReset}
      />
    );
  }

  return (
    <ScaleQuestionView
      templateName={template.name}
      currentStep={currentStep}
      questionsCount={questionsCount}
      progressPercent={progressPercent}
      question={currentQuestion}
      selectedScore={answers[currentQuestion.id]?.score}
      answeredCurrent={!!answeredCurrent}
      isLastQuestion={currentStep === questionsCount - 1}
      meta={meta}
      onSelectOption={handleSelectOption}
      onPrev={handlePrev}
      onNext={handleNext}
    />
  );
};

export default ScaleInteractionCard;
