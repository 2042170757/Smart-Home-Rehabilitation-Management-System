import { describe, expect, it } from 'vitest';
import {
  calculateDefinitionScore,
  calculateSRS22Score,
  computeScaleScore,
  formatScaleScore,
} from '../scaleCalculations';
import { BERG_SCALE, MBI_SCALE, SRS22_SCALE } from '../scaleDefinitions';
import type { ScaleAnswer } from '../scaleApiTypes';

function answer(partial: Partial<ScaleAnswer> & { questionId: number }): ScaleAnswer {
  return {
    questionText: '题目',
    answerText: '选项',
    ...partial,
  };
}

describe('computeScaleScore — 可选 score 的安全计分', () => {
  it('score 缺失的答案不会被当成 undefined 参与 reduce（不产生 NaN）', () => {
    const answers: ScaleAnswer[] = [
      answer({ questionId: 1, category: 'pain', score: 4, answerText: '轻度' }),
      answer({ questionId: 2, category: 'function' }), // 无 score
      answer({ questionId: 3, category: 'self_image', score: undefined }),
      answer({ questionId: 4, category: 'mental_health', score: 2 }),
    ];

    const result = computeScaleScore(answers, 25);

    expect(Number.isNaN(result.totalScore)).toBe(false);
    expect(result.totalScore).toBe(6);
    expect(result.percentageScore).toBe(24);
    expect(Number.isNaN(result.dimensions.functionActive)).toBe(false);
    expect(result.dimensions).toMatchObject({
      pain: 4,
      selfImage: 5, // 无有效 score 的维度回退为默认 5
      mentalHealth: 2,
    });
  });

  it('按 category 映射维度：function→functionActive、self_image→selfImage 等', () => {
    const answers: ScaleAnswer[] = [
      answer({ questionId: 1, category: 'function', score: 5 }),
      answer({ questionId: 2, category: 'function', score: 3 }),
      answer({ questionId: 3, category: 'pain', score: 4 }),
      answer({ questionId: 4, category: 'self_image', score: 2 }),
      answer({ questionId: 5, category: 'mental_health', score: 3 }),
      answer({ questionId: 6, category: 'satisfaction', score: 4 }),
    ];

    const result = computeScaleScore(answers, 30);

    expect(result.totalScore).toBe(21);
    expect(result.maxScore).toBe(30);
    expect(result.percentageScore).toBe(70);
    expect(result.dimensions).toEqual({
      functionActive: 4,
      pain: 4,
      selfImage: 2,
      mentalHealth: 3,
      satisfaction: 4,
    });
  });

  it('maxScore 为 0 或非法时百分比为 0（不出现 Infinity/NaN）', () => {
    const answers: ScaleAnswer[] = [answer({ questionId: 1, category: 'pain', score: 3 })];
    expect(computeScaleScore(answers, 0).percentageScore).toBe(0);
    expect(computeScaleScore(answers, -5).percentageScore).toBe(0);
    expect(computeScaleScore([], 0)).toMatchObject({ totalScore: 0, percentageScore: 0 });
  });
});

describe('calculateSRS22Score — 与通用计分保持一致', () => {
  const allThree: Record<string, number> = {
    f1: 3, f2: 3, f3: 3, f4: 3,
    p1: 3, p2: 3,
    s1: 3, s2: 3,
    m1: 3, m2: 3,
    sat1: 3, sat2: 3,
  };

  it('12 题全选 3：总分 36 / 满分 60 / 60%，五个维度均为 3', () => {
    const result = calculateSRS22Score(allThree);
    expect(result).toMatchObject({
      totalScore: 36,
      maxScore: 60,
      percentageScore: 60,
      dimensions: {
        functionActive: 3,
        pain: 3,
        selfImage: 3,
        mentalHealth: 3,
        satisfaction: 3,
      },
    });
  });

  it('部分作答不会除以 0，未作答维度为 0', () => {
    const result = calculateSRS22Score({ f1: 4, f2: 2, p1: 5 });
    expect(result.dimensions.functionActive).toBe(3);
    expect(result.dimensions.pain).toBe(5);
    expect(result.dimensions.selfImage).toBe(0);
    expect(result.maxScore).toBe(15);
    expect(result.percentageScore).toBe(73.33);
    expect(Number.isFinite(result.percentageScore)).toBe(true);
  });
});

describe('calculateDefinitionScore — 通用标准量表计分（SRS-22 之外不再恒为 0）', () => {
  it('SRS-22 全选 3：与 calculateSRS22Score 结果一致', () => {
    const answers: Record<string, number> = {};
    for (const question of SRS22_SCALE.questions) answers[question.id] = 3;

    const generic = calculateDefinitionScore(SRS22_SCALE, answers);
    const legacy = calculateSRS22Score(answers);

    expect(generic.totalScore).toBe(legacy.totalScore);
    expect(generic.maxScore).toBe(legacy.maxScore);
    expect(generic.percentageScore).toBe(legacy.percentageScore);
    expect(generic.dimensions).toEqual(legacy.dimensions);
  });

  it('MBI 全选满分：总分 100、百分比 100（旧实现在此会得 0 分）', () => {
    const answers: Record<string, number> = {};
    for (const question of MBI_SCALE.questions) {
      const values = (question.options ?? [])
        .map((option) => Number(option.value))
        .filter((value) => Number.isFinite(value));
      answers[question.id] = Math.max(...values);
    }

    const result = calculateDefinitionScore(MBI_SCALE, answers);
    expect(result.totalScore).toBe(100);
    expect(result.maxScore).toBe(100);
    expect(result.percentageScore).toBe(100);
    expect(result.dimensions.selfCare).toBeGreaterThan(0);
  });

  it('Berg 全选 0：总分 0、满分 56、百分比 0，不出现 NaN', () => {
    const answers: Record<string, number> = {};
    for (const question of BERG_SCALE.questions) answers[question.id] = 0;

    const result = calculateDefinitionScore(BERG_SCALE, answers);
    expect(result.totalScore).toBe(0);
    expect(result.maxScore).toBe(56);
    expect(result.percentageScore).toBe(0);
    expect(Number.isNaN(result.percentageScore)).toBe(false);
  });

  it('未作答的题目不计入总分但计入满分', () => {
    const result = calculateDefinitionScore(SRS22_SCALE, { f1: 5, f2: 5 });
    expect(result.totalScore).toBe(10);
    expect(result.maxScore).toBe(60);
    expect(result.percentageScore).toBe(16.67);
    expect(result.dimensions.functionActive).toBe(5);
    expect(result.dimensions.pain).toBeUndefined();
  });
});

describe('formatScaleScore — 量表得分展示（总得分/满分，而非百分比当分子）', () => {
  it('SRS-22 36/60（60%）：显示真实 36/60，进度条仍用 percentageScore=60', () => {
    expect(
      formatScaleScore({ totalScore: 36, maxScore: 60, percentageScore: 60 }),
    ).toEqual({ percent: 60, text: '36/60', usesTotal: true });
  });

  it('totalScore 缺失时回退显示 percentageScore%（不再拼成 60/60 或 60分）', () => {
    expect(formatScaleScore({ percentageScore: 60 })).toEqual({
      percent: 60,
      text: '60%',
      usesTotal: false,
    });
    expect(formatScaleScore({ maxScore: 60, percentageScore: 60 })).toEqual({
      percent: 60,
      text: '60%',
      usesTotal: false,
    });
  });

  it('percentageScore 缺失但 totalScore/maxScore 完整时，用 total/max 文本并按比例计算进度条', () => {
    expect(formatScaleScore({ totalScore: 36, maxScore: 60 })).toEqual({
      percent: 60,
      text: '36/60',
      usesTotal: true,
    });
  });

  it('进度条优先使用 percentageScore（即使与 total/max 比例不同）并限制在 0–100', () => {
    expect(formatScaleScore({ totalScore: 36, maxScore: 60, percentageScore: 72 })).toEqual({
      percent: 72,
      text: '36/60',
      usesTotal: true,
    });
    expect(formatScaleScore({ totalScore: 30, maxScore: 30, percentageScore: 150 })?.percent).toBe(100);
  });

  it('小数分值/百分比正常格式化', () => {
    expect(formatScaleScore({ totalScore: 21.5, maxScore: 30, percentageScore: 71.67 })).toEqual({
      percent: 71.7,
      text: '21.5/30',
      usesTotal: true,
    });
    expect(formatScaleScore({ percentageScore: 71.67 })).toEqual({
      percent: 71.7,
      text: '71.67%',
      usesTotal: false,
    });
  });

  it('0 分与满分边界：0/0 + 0% 回退为 0%，0/60 显示 0/60', () => {
    expect(formatScaleScore({ totalScore: 0, maxScore: 0, percentageScore: 0 })).toEqual({
      percent: 0,
      text: '0%',
      usesTotal: false,
    });
    expect(formatScaleScore({ totalScore: 0, maxScore: 60, percentageScore: 0 })).toEqual({
      percent: 0,
      text: '0/60',
      usesTotal: true,
    });
  });

  it('无任何分值（自定义文本量表）或空数据返回 null，不显示分数条', () => {
    expect(formatScaleScore({})).toBeNull();
    expect(formatScaleScore(null)).toBeNull();
    expect(formatScaleScore(undefined)).toBeNull();
  });
});
