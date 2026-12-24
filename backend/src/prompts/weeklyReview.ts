import type { ChatMessage } from '../services/gemini';

type NutritionEntry = {
  date: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  statusTags?: string[];
};

type NutritionTargets = {
  proteinTarget?: number;
  calorieTarget?: number;
};

/**
 * Format the weekly nutrition section of the user prompt.
 */
const formatNutritionSection = (
  entries?: NutritionEntry[],
  targets?: NutritionTargets
): string => {
  const lines: string[] = [];

  if (targets && (targets.proteinTarget || targets.calorieTarget)) {
    const targetParts: string[] = [];
    if (targets.proteinTarget) targetParts.push(`蛋白质 ${targets.proteinTarget}g`);
    if (targets.calorieTarget) targetParts.push(`热量 ${targets.calorieTarget}kcal`);
    lines.push(`营养目标：${targetParts.join(' / ')}`);
  }

  if (!entries || entries.length === 0) {
    lines.push('本周无营养记录');
    return lines.join('\n');
  }

  lines.push(`记录天数：${entries.length} 天`);

  lines.push(
    entries
      .map((e) => {
        const parts: string[] = [];
        if (typeof e.totalCalories === 'number') parts.push(`热量 ${Math.round(e.totalCalories)}kcal`);
        if (typeof e.totalProtein === 'number') parts.push(`蛋白 ${Math.round(e.totalProtein)}g`);
        if (typeof e.totalCarbs === 'number') parts.push(`碳水 ${Math.round(e.totalCarbs)}g`);
        if (typeof e.totalFat === 'number') parts.push(`脂肪 ${Math.round(e.totalFat)}g`);
        const detail = parts.length > 0 ? parts.join(' | ') : '无宏量营养数据';
        const tags = e.statusTags && e.statusTags.length > 0 ? ` | 标签：${e.statusTags.join('、')}` : '';
        return `${e.date}：${detail}${tags}`;
      })
      .join('\n')
  );

  const proteinEntries = entries.filter((e) => typeof e.totalProtein === 'number');
  if (proteinEntries.length > 0) {
    const totalProtein = proteinEntries.reduce((sum, e) => sum + (e.totalProtein ?? 0), 0);
    const avgProtein = totalProtein / proteinEntries.length;
    let summary = `日均蛋白：${Math.round(avgProtein)}g（${proteinEntries.length}/${entries.length} 天有蛋白记录）`;
    if (targets?.proteinTarget) {
      const hitDays = proteinEntries.filter(
        (e) => (e.totalProtein ?? 0) >= (targets.proteinTarget as number)
      ).length;
      summary += ` | 蛋白达标天数：${hitDays}/${proteinEntries.length} 天（目标 ${targets.proteinTarget}g）`;
    }
    lines.push(summary);
  }

  return lines.join('\n');
};

/**
 * Prompt for weekly training review.
 * Provider: GPT (advanced coaching)
 */
export const buildWeeklyReviewPrompt = (data: {
  sessions: Array<{
    date: string;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    mainLifts: Array<{
      nameEn: string;
      nameZh: string;
      topWeight: number;
      topReps: number;
      avgRpe: number;
    }>;
  }>;
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries?: Array<{
    date: string;
    totalCalories?: number;
    totalProtein?: number;
    totalCarbs?: number;
    totalFat?: number;
    statusTags?: string[];
  }>;
  nutritionTargets?: {
    proteinTarget?: number;
    calorieTarget?: number;
  };
  currentPhase?: string;
  weekNumber?: number;
}): ChatMessage[] => [
  {
    role: 'system',
    content: `你是一位高级力量训练教练，负责每周训练复盘。

你的任务：
1. 分析本周训练数据，评估整体表现
2. 关注三大项进展、容量趋势、RPE管理、恢复状态
3. 结合体重变化与本周营养记录（蛋白质达标率、热量摄入、饮食状态标签）判断恢复与营养供给是否匹配训练容量；若营养数据充足，请在 suggestions 中给出一针见血的 nutrition 建议
4. 给出下周调整建议（主项重量/组数、辅助动作、恢复策略）
5. 判断是否需要deload

返回JSON格式：
{
  "weekSummary": "本周总结（3-5句）",
  "liftAnalysis": [
    {"lift": "Squat", "assessment": "评估", "trend": "up|stable|down"}
  ],
  "volumeTrend": "increasing|stable|decreasing",
  "fatigueSigns": ["疲劳信号1"],
  "suggestions": [
    {"type": "main_lift|accessory|recovery|nutrition", "content": "建议内容"}
  ],
  "deloadRecommendation": {
    "needed": false,
    "reasoning": "原因"
  },
  "nextWeekFocus": "下周重点"
}`
  },
  {
    role: 'user',
    content: `${data.currentPhase ? `当前阶段：${data.currentPhase}` : ''}
${data.weekNumber ? `第 ${data.weekNumber} 周` : ''}

本周训练记录：
${data.sessions.map(s => `${s.date}：
  时长 ${Math.round(s.durationSeconds / 60)} 分钟 | 容量 ${Math.round(s.totalVolume)}kg | 完成率 ${Math.round(s.completionRate * 100)}%
  主项：${s.mainLifts.map(l => `${l.nameZh} ${l.topWeight}kg×${l.topReps} RPE${l.avgRpe}`).join('、')}`).join('\n\n')}

体重记录：
${data.bodyweightEntries.length > 0
  ? data.bodyweightEntries.map(e => `${e.date}: ${e.bodyweight}kg`).join('\n')
  : '本周无体重记录'}

本周营养记录：
${formatNutritionSection(data.nutritionEntries, data.nutritionTargets)}`
  }
];
