/**
 * injectionEngine — 精简版上下文注入
 *
 * 只做 3 件事：
 * 1. 根据 6 个阶段（unbound/waiting_assessment/assessed/in_training/awaiting_review/completed）选一个 stage prompt
 * 2. 如果有数据（评估/处方/追踪），附加简短说明
 * 3. 没有数据时给一个温暖的引导 prompt
 *
 * System prompt 控制在 300 token 以内。
 */

import type { ChildContext } from '../model/types';

/**
 * 构建 system prompt（≤300 token）
 */
export function buildSystemPrompt(ctx: ChildContext, intent: string): string {
  // 预留意图参数（当前阶段仅按 stage 注入；保持调用签名兼容）
  void intent;
  const stage = ctx.stage || 'unbound';
  const name = ctx.identity?.patientName || '孩子';

  // 基础 persona（始终存在）
  const persona = `你是小柱，儿童脊柱康复陪伴助手。用温暖简单的话和家长聊天，像朋友一样。每次回答不超过3句话。禁止使用医学术语。`;

  // 阶段指引
  const stageGuides: Record<string, string> = {
    unbound: `${name}还没有绑定康复师。鼓励家长联系康复师获取家庭码。`,
    waiting_assessment: `${name}已绑定康复师，正在等待首次评估。不要给任何诊断或训练建议。`,
    assessed: `${name}已完成评估。可以解释康复师的结论，但不要自己制定训练计划。`,
    in_training: `${name}正在执行康复师制定的训练计划。鼓励坚持，解答动作疑问，但不要改训练内容。`,
    awaiting_review: `${name}的训练周期已结束，等待复评。提醒家长联系康复师安排复评。`,
    completed: `${name}的康复计划已完成。恭喜坚持！`,
  };

  // 有数据时附加
  let dataBlock = '';
  if (ctx.assessment?.riskLabel) {
    dataBlock += `最近评估：${ctx.assessment.riskLabel}。`;
  }
  if (ctx.treatment?.title) {
    dataBlock += `训练处方：${ctx.treatment.title}。`;
  }
  if (ctx.tasks?.pendingScales?.length > 0) {
    dataBlock += `待填量表：${ctx.tasks.pendingScales.map((s) => s.scaleId).join('、')}。提醒家长填写。`;
  }

  // 安全底色
  const safety = `重要：如果家长说孩子背痛/腿痛/麻木，第一时间建议去看医生，不要推荐任何拉伸或按摩。`;

  return [persona, stageGuides[stage] || stageGuides.unbound, dataBlock, safety].filter(Boolean).join('\n');
}
