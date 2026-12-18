/** Scoring algorithms for standard scales. */

import type { ScaleAnswer } from './scaleApiTypes';
import type { ScaleDefinition } from './scaleDefinitions';

/** SRS-22 维度得分（与聊天量表卡片的 ScaleAssessmentData.dimensions 对齐） */
export interface ScaleDimensions {
  functionActive: number;
  pain: number;
  selfImage: number;
  mentalHealth: number;
  satisfaction?: number;
}

export interface ScaleScoreResult {
  totalScore: number;
  maxScore: number;
  percentageScore: number;
  dimensions: ScaleDimensions;
}

export interface GenericScaleScoreResult {
  totalScore: number;
  maxScore: number;
  percentageScore: number;
  dimensions: Record<string, number>;
}

function readScore(answer: ScaleAnswer): number | null {
  return typeof answer.score === 'number' && Number.isFinite(answer.score) ? answer.score : null;
}

function toPercentage(totalScore: number, maxScore: number): number {
  if (!Number.isFinite(maxScore) || maxScore <= 0) return 0;
  return Math.round((totalScore / maxScore) * 10000) / 100;
}

/**
 * Generic scale scoring — works with any answer array that has category + score.
 * Used by both chatbot ScaleInteractionCard and Rehab-main ScaleAssessmentPanel.
 */
export function computeScaleScore(answers: ScaleAnswer[], maxScore: number): ScaleScoreResult {
  // 答案的 score 在类型上是可选的（自定义量表没有分值），未作答/无分值按 0 计，
  // 避免 reduce 中拿到 undefined 产生 NaN。
  const totalScore = answers.reduce((sum, a) => sum + (readScore(a) ?? 0), 0);
  const percentageScore = toPercentage(totalScore, maxScore);

  const getCatAvg = (cat: string): number => {
    const catScores = answers
      .filter((a) => a.category === cat)
      .map(readScore)
      .filter((s): s is number => s !== null);
    if (catScores.length === 0) return 5.0;
    return Math.round((catScores.reduce((s, score) => s + score, 0) / catScores.length) * 10) / 10;
  };

  return {
    totalScore, maxScore, percentageScore,
    dimensions: {
      functionActive: getCatAvg('function'),
      pain: getCatAvg('pain'),
      selfImage: getCatAvg('self_image'),
      mentalHealth: getCatAvg('mental_health'),
      satisfaction: getCatAvg('satisfaction'),
    },
  };
}

/**
 * Calculate SRS-22 total and dimension scores using its specific question IDs.
 */
export function calculateSRS22Score(answers: Record<string, number>): ScaleScoreResult {
  const dimensionMap: Record<keyof ScaleDimensions, string[]> = {
    functionActive: ['f1', 'f2', 'f3', 'f4'],
    pain: ['p1', 'p2'],
    selfImage: ['s1', 's2'],
    mentalHealth: ['m1', 'm2'],
    satisfaction: ['sat1', 'sat2'],
  };

  const dimensions: Record<keyof ScaleDimensions, number> = {
    functionActive: 0,
    pain: 0,
    selfImage: 0,
    mentalHealth: 0,
    satisfaction: 0,
  };
  let totalScore = 0;
  let totalQuestions = 0;

  for (const dim of Object.keys(dimensionMap) as Array<keyof ScaleDimensions>) {
    const qids = dimensionMap[dim];
    let dimScore = 0;
    let dimCount = 0;
    for (const qid of qids) {
      const score = answers[qid];
      if (score !== undefined && Number.isFinite(score)) {
        dimScore += score;
        dimCount++;
      }
    }
    dimensions[dim] = dimCount > 0 ? parseFloat((dimScore / dimCount).toFixed(2)) : 0;
    totalScore += dimScore;
    totalQuestions += dimCount;
  }

  const maxScore = totalQuestions * 5;
  const percentageScore = maxScore > 0 ? parseFloat(((totalScore / maxScore) * 100).toFixed(2)) : 0;

  return { totalScore, maxScore, percentageScore, dimensions };
}

/**
 * 通用标准量表计分：按题目选项上限计算满分，并可按任意 category 分维度求平均。
 * SRS-22 用它计算与 calculateSRS22Score 等价；MBI/Berg/MMT/MAS 等量表也不再被错算成 0 分。
 */
export function calculateDefinitionScore(
  definition: Pick<ScaleDefinition, 'questions'>,
  answers: Record<string, number>,
): GenericScaleScoreResult {
  let totalScore = 0;
  let maxScore = 0;
  const buckets = new Map<string, { sum: number; count: number }>();

  for (const question of definition.questions) {
    const optionValues = (question.options ?? [])
      .map((option) => (typeof option.value === 'number' ? option.value : Number(option.value)))
      .filter((value) => Number.isFinite(value));
    const questionMax =
      typeof question.max === 'number'
        ? question.max
        : optionValues.length > 0
          ? Math.max(...optionValues)
          : 0;
    maxScore += Math.max(questionMax, 0);

    const score = answers[question.id];
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    totalScore += score;

    const category = question.category || '其他';
    const bucket = buckets.get(category) ?? { sum: 0, count: 0 };
    bucket.sum += score;
    bucket.count += 1;
    buckets.set(category, bucket);
  }

  const dimensions: Record<string, number> = {};
  for (const [category, bucket] of buckets) {
    dimensions[category] = bucket.count > 0 ? parseFloat((bucket.sum / bucket.count).toFixed(2)) : 0;
  }

  return {
    totalScore,
    maxScore,
    percentageScore: toPercentage(totalScore, maxScore),
    dimensions,
  };
}

// ── 分数展示格式化（报告页 / 量表中心共用） ──

export interface ScaleScoreLike {
  totalScore?: number;
  maxScore?: number;
  percentageScore?: number;
}

export interface ScaleScoreDisplay {
  /** 进度条宽度百分比（0–100，优先取 percentageScore） */
  percent: number;
  /** 主展示文本：有总分/满分时为 "36/60"；否则回退为 "60%" */
  text: string;
  /** 是否使用了 totalScore/maxScore */
  usesTotal: boolean;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatScoreNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

/**
 * 量表得分展示：
 * - 优先显示真实得分 "totalScore/maxScore"（如 SRS-22 36/60），进度条仍按 percentageScore；
 * - totalScore（或 maxScore）缺失时回退显示 "percentageScore%"；
 * - 没有任何分值时返回 null（自定义文本量表不显示分数条）。
 */
export function formatScaleScore(
  score: ScaleScoreLike | null | undefined,
): ScaleScoreDisplay | null {
  if (!score) return null;

  const total = finiteNumber(score.totalScore);
  const max = finiteNumber(score.maxScore);
  const percentage = finiteNumber(score.percentageScore);

  const hasTotal = total !== null && max !== null && max > 0;
  const computedPercent = hasTotal ? ((total as number) / (max as number)) * 100 : null;
  const rawPercent = percentage ?? computedPercent;
  const percent =
    rawPercent === null ? 0 : Math.round(Math.min(100, Math.max(0, rawPercent)) * 10) / 10;

  if (hasTotal) {
    return {
      percent,
      text: `${formatScoreNumber(total as number)}/${formatScoreNumber(max as number)}`,
      usesTotal: true,
    };
  }
  if (percentage !== null) {
    return {
      percent,
      text: `${formatScoreNumber(percentage)}%`,
      usesTotal: false,
    };
  }
  if (total !== null) {
    return {
      percent: 0,
      text: `${formatScoreNumber(total)}分`,
      usesTotal: false,
    };
  }
  return null;
}
