import type { ChatMessage } from '../services/gemini';
import {
  COACH_TONE_RULE_ZH,
  JSON_ONLY_RULE_ZH,
  SSOT_PRIORITY_RULE_ZH,
  averageOf,
  capItems,
  escapePromptData,
  formatMetric,
  isFiniteNum as isNum,
} from './_shared';

type NutritionEntry = {
  date: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  statusTags?: string[];
  dayType?: 'rest' | 'training' | 'heavy';
  isPartialLog?: boolean;
};

type NutritionTargets = {
  proteinTarget?: number;
  calorieTarget?: number;
  fatTarget?: number;
  fatFloor?: number;
  carbTarget?: number;
  goal?: string;
  cyclingMode?: string;
  rolloverMode?: string;
  trainingDayCalories?: number;
  restDayCalories?: number;
  weeklyBudgetCalories?: number;
};

export type AdaptiveTdeeSummary = {
  confidence: string;
  estimatedTdee?: number | null;
  currentBaseCalorieTarget?: number;
  recommendedCalorieTarget?: number | null;
  recommendedDeltaKcal?: number;
  avgValidDailyCalories?: number | null;
  completeNutritionDays?: number;
  weightDaysCount?: number;
  weeklyWeightChangeKg?: number | null;
  weeklyWeightChangePct?: number | null;
  targetWeeklyWeightRatePct?: number | null;
  reasonCode?: string;
};

type FormAnalysisSummaryRow = {
  liftFamily: string;
  exerciseNameEn: string;
  exerciseNameZh: string;
  analyzedSets: number;
  totalReps: number;
  avgWeightKg: number | null;
  avgVelocityLossPct: number | null;
  avgLastRepMcvMs: number | null;
  firstHalfAvgVlPct: number | null;
  secondHalfAvgVlPct: number | null;
  depthPassRate: number | null;
  avgTorsoLeanDeg: number | null;
  avgRpeDelta: number | null;
  topFlags: Array<{ flag: string; count: number }>;
};

type MuscleGroupSetSummary = {
  muscle: string;
  sets: number;
};

type MainLiftEntry = {
  nameEn: string;
  nameZh: string;
  topWeight: number;
  topReps: number;
  avgRpe: number;
  role?: string;
  workingSets?: number;
  plannedRpe?: number;
};

export type WeeklyReviewInput = {
  sessions: Array<{
    date: string;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    mainLifts: Array<MainLiftEntry>;
  }>;
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries?: NutritionEntry[];
  nutritionTargets?: NutritionTargets;
  adaptiveTdeeSummary?: AdaptiveTdeeSummary;
  currentPhase?: string;
  weekNumber?: number;
  muscleGroupSets?: MuscleGroupSetSummary[];
  formAnalysisSummary?: Array<{
    liftFamily: string;
    exerciseNameEn: string;
    exerciseNameZh: string;
    analyzedSets: number;
    totalReps: number;
    avgWeightKg: number | null;
    avgVelocityLossPct: number | null;
    avgLastRepMcvMs: number | null;
    firstHalfAvgVlPct: number | null;
    secondHalfAvgVlPct: number | null;
    depthPassRate: number | null;
    avgTorsoLeanDeg: number | null;
    avgRpeDelta: number | null;
    topFlags: Array<{ flag: string; count: number }>;
  }>;
  unifiedWeeklyDecision?: {
    primaryCause:
      | 'fatigue'
      | 'fueling_deficit'
      | 'recovery_mismatch'
      | 'ready_to_progress'
      | 'insufficient_data';
    headline: string;
    rationale: string;
    nutritionAdherencePct?: number | null;
    avgMuscleReadinessPct?: number | null;
  };
  interventionOutcomes?: Array<{
    appliedAt: string;
    triggerType: string;
    summary: string;
    verdict?: 'improved' | 'unchanged' | 'worsened' | 'pending';
  }>;
};

const DAY_TYPE_LABEL: Record<string, string> = {
  rest: '休息日',
  training: '训练日',
  heavy: '大重量日'
};

/**
 * Format the [自适应 TDEE 与 EWMA 体重速率] block.
 * Returns an empty string when no summary is provided.
 */
const formatAdaptiveTdeeSection = (summary?: AdaptiveTdeeSummary): string => {
  if (!summary) return '';

  const lines: string[] = ['[自适应 TDEE 与 EWMA 体重速率]'];

  const headParts: string[] = [];
  if (summary.confidence) headParts.push(`置信度 ${summary.confidence}`);
  if (isNum(summary.estimatedTdee)) {
    headParts.push(`估算 TDEE ${Math.round(summary.estimatedTdee)}kcal`);
  }
  if (isNum(summary.currentBaseCalorieTarget)) {
    headParts.push(`当前基础热量目标 ${Math.round(summary.currentBaseCalorieTarget)}kcal`);
  }
  if (isNum(summary.recommendedCalorieTarget)) {
    headParts.push(`算法建议热量目标 ${Math.round(summary.recommendedCalorieTarget)}kcal`);
  }
  if (isNum(summary.recommendedDeltaKcal)) {
    const delta = Math.round(summary.recommendedDeltaKcal);
    headParts.push(`算法建议步长 ${delta > 0 ? '+' : ''}${delta}kcal`);
  }
  if (headParts.length > 0) lines.push(headParts.join(' | '));

  const coverageParts: string[] = [];
  if (isNum(summary.avgValidDailyCalories)) {
    coverageParts.push(`有效日均热量 ${Math.round(summary.avgValidDailyCalories)}kcal`);
  }
  if (isNum(summary.completeNutritionDays)) {
    coverageParts.push(`完整营养记录 ${Math.round(summary.completeNutritionDays)} 天`);
  }
  if (isNum(summary.weightDaysCount)) {
    coverageParts.push(`体重记录 ${Math.round(summary.weightDaysCount)} 天`);
  }
  if (coverageParts.length > 0) lines.push(`数据覆盖：${coverageParts.join(' | ')}`);

  const weightParts: string[] = [];
  if (isNum(summary.weeklyWeightChangeKg)) {
    const kg = Math.round(summary.weeklyWeightChangeKg * 100) / 100;
    weightParts.push(`本周体重变化 ${kg > 0 ? '+' : ''}${kg}kg`);
  }
  if (isNum(summary.weeklyWeightChangePct)) {
    const pct = Math.round(summary.weeklyWeightChangePct * 100) / 100;
    weightParts.push(`实际速率 ${pct > 0 ? '+' : ''}${pct} %BW/周`);
  }
  if (isNum(summary.targetWeeklyWeightRatePct)) {
    const target = Math.round(summary.targetWeeklyWeightRatePct * 100) / 100;
    weightParts.push(`目标速率 ${target > 0 ? '+' : ''}${target} %BW/周`);
    if (isNum(summary.weeklyWeightChangePct)) {
      const diff =
        Math.round((summary.weeklyWeightChangePct - summary.targetWeeklyWeightRatePct) * 100) / 100;
      weightParts.push(`速率偏差 ${diff > 0 ? '+' : ''}${diff} %BW/周`);
    }
  }
  if (weightParts.length > 0) lines.push(`EWMA 体重速率：${weightParts.join(' | ')}`);

  if (summary.reasonCode) lines.push(`算法判定代码：${escapePromptData(summary.reasonCode, 60)}`);

  return lines.join('\n');
};

/**
 * Format the weekly nutrition section of the user prompt.
 * Deterministic aggregation only: no inference, no fabrication.
 */
const formatNutritionSection = (
  entries?: NutritionEntry[],
  targets?: NutritionTargets,
  adaptiveTdeeSummary?: AdaptiveTdeeSummary
): string => {
  const lines: string[] = [];

  if (targets) {
    const targetParts: string[] = [];
    if (isNum(targets.proteinTarget)) targetParts.push(`蛋白质 ${targets.proteinTarget}g`);
    if (isNum(targets.fatTarget)) targetParts.push(`脂肪 ${targets.fatTarget}g`);
    if (isNum(targets.fatFloor)) targetParts.push(`脂肪底线 ${targets.fatFloor}g`);
    if (isNum(targets.carbTarget)) targetParts.push(`碳水 ${targets.carbTarget}g`);
    if (isNum(targets.calorieTarget)) targetParts.push(`热量 ${targets.calorieTarget}kcal`);
    if (targetParts.length > 0) lines.push(`营养目标：${targetParts.join(' / ')}`);

    const strategyParts: string[] = [];
    if (targets.goal) strategyParts.push(`目标 ${targets.goal}`);
    if (targets.cyclingMode) strategyParts.push(`热量循环模式 ${targets.cyclingMode}`);
    if (targets.rolloverMode) strategyParts.push(`结转模式 ${targets.rolloverMode}`);
    if (isNum(targets.trainingDayCalories)) {
      strategyParts.push(`训练日 ${Math.round(targets.trainingDayCalories)}kcal`);
    }
    if (isNum(targets.restDayCalories)) {
      strategyParts.push(`休息日 ${Math.round(targets.restDayCalories)}kcal`);
    }
    if (isNum(targets.weeklyBudgetCalories)) {
      strategyParts.push(`周预算 ${Math.round(targets.weeklyBudgetCalories)}kcal`);
    }
    if (strategyParts.length > 0) lines.push(`营养策略：${strategyParts.join(' | ')}`);
  }

  if (!entries || entries.length === 0) {
    lines.push('本周无营养记录');
    const adaptiveOnly = formatAdaptiveTdeeSection(adaptiveTdeeSummary);
    if (adaptiveOnly) lines.push(adaptiveOnly);
    return lines.join('\n');
  }

  const totalDays = entries.length;
  const partialEntries = entries.filter((e) => e.isPartialLog === true);
  const validEntries = entries.filter((e) => e.isPartialLog !== true);

  lines.push(
    partialEntries.length > 0
      ? `记录天数：${totalDays} 天（其中不完整记录 ${partialEntries.length} 天，已从均值计算中剔除）`
      : `记录天数：${totalDays} 天`
  );

  const { items: cappedEntries, truncatedCount: omittedEntries } = capItems(entries, 14);
  lines.push(
    cappedEntries
      .map((e) => {
        const parts: string[] = [];
        if (isNum(e.totalCalories)) parts.push(`热量 ${Math.round(e.totalCalories)}kcal`);
        if (isNum(e.totalProtein)) parts.push(`蛋白 ${Math.round(e.totalProtein)}g`);
        if (isNum(e.totalCarbs)) parts.push(`碳水 ${Math.round(e.totalCarbs)}g`);
        if (isNum(e.totalFat)) parts.push(`脂肪 ${Math.round(e.totalFat)}g`);
        const detail = parts.length > 0 ? parts.join(' | ') : '无宏量营养数据';
        const tags =
          e.statusTags && e.statusTags.length > 0
            ? ` | 标签：${e.statusTags.map((t) => escapePromptData(String(t), 50)).join('、')}`
            : '';
        const dayTypeLabel = e.dayType ? `（${DAY_TYPE_LABEL[e.dayType] ?? e.dayType}）` : '';
        const partialFlag = e.isPartialLog ? ' | 不完整记录' : '';
        return `${escapePromptData(e.date, 30)}${dayTypeLabel}：${detail}${tags}${partialFlag}`;
      })
      .join('\n')
    + (omittedEntries > 0 ? `\n（另有 ${omittedEntries} 天记录已计入汇总）` : '')
  );

  if (validEntries.length === 0) {
    lines.push('全部记录均标记为不完整记录，无法计算可靠日均值');
  } else {
    // ---- Deterministic daily averages (complete records only) ----
    const avgCalories = averageOf(validEntries, (e) => e.totalCalories);
    const avgProtein = averageOf(validEntries, (e) => e.totalProtein);
    const avgCarbs = averageOf(validEntries, (e) => e.totalCarbs);
    const avgFat = averageOf(validEntries, (e) => e.totalFat);

    const avgParts: string[] = [];
    if (avgCalories.avg !== null) avgParts.push(`热量 ${Math.round(avgCalories.avg)}kcal`);
    if (avgProtein.avg !== null) avgParts.push(`蛋白 ${Math.round(avgProtein.avg)}g`);
    if (avgCarbs.avg !== null) avgParts.push(`碳水 ${Math.round(avgCarbs.avg)}g`);
    if (avgFat.avg !== null) avgParts.push(`脂肪 ${Math.round(avgFat.avg)}g`);
    if (avgParts.length > 0) {
      lines.push(`日均摄入（基于 ${validEntries.length} 天完整记录）：${avgParts.join(' | ')}`);
    }

    // ---- Protein detail (kept compatible with the original summary line) ----
    const proteinEntries = validEntries.filter((e) => isNum(e.totalProtein));
    if (proteinEntries.length > 0 && avgProtein.avg !== null) {
      let summary = `日均蛋白：${Math.round(avgProtein.avg)}g（${proteinEntries.length}/${totalDays} 天有蛋白记录）`;
      if (isNum(targets?.proteinTarget)) {
        const proteinTarget = targets.proteinTarget;
        const hitDays = proteinEntries.filter(
          (e) => (e.totalProtein ?? 0) >= proteinTarget
        ).length;
        summary += ` | 蛋白达标天数：${hitDays}/${proteinEntries.length} 天（目标 ${proteinTarget}g）`;
      }
      lines.push(summary);
    }

    // ---- Calorie target adherence ----
    const calorieEntries = validEntries.filter((e) => isNum(e.totalCalories));
    if (calorieEntries.length > 0 && isNum(targets?.calorieTarget)) {
      const calorieTarget = targets.calorieTarget;
      const hitDays = calorieEntries.filter((e) => (e.totalCalories ?? 0) <= calorieTarget).length;
      lines.push(
        `热量不超标天数：${hitDays}/${calorieEntries.length} 天（目标 ${calorieTarget}kcal）`
      );
    }

    // ---- Fat floor violations ----
    const fatEntries = validEntries.filter((e) => isNum(e.totalFat));
    if (fatEntries.length > 0 && isNum(targets?.fatFloor)) {
      const fatFloor = targets.fatFloor;
      const belowFloorDays = fatEntries.filter((e) => (e.totalFat ?? 0) < fatFloor).length;
      lines.push(
        `脂肪低于底线天数：${belowFloorDays}/${fatEntries.length} 天（底线 ${fatFloor}g）`
      );
    }

    // ---- Training day vs rest day averages (only when dayType is present) ----
    const typedEntries = validEntries.filter(
      (e) => e.dayType === 'rest' || e.dayType === 'training' || e.dayType === 'heavy'
    );
    if (typedEntries.length > 0) {
      const trainingEntries = typedEntries.filter(
        (e) => e.dayType === 'training' || e.dayType === 'heavy'
      );
      const restEntries = typedEntries.filter((e) => e.dayType === 'rest');
      const heavyDays = typedEntries.filter((e) => e.dayType === 'heavy').length;

      const trainCal = averageOf(trainingEntries, (e) => e.totalCalories);
      const restCal = averageOf(restEntries, (e) => e.totalCalories);
      const trainPro = averageOf(trainingEntries, (e) => e.totalProtein);
      const restPro = averageOf(restEntries, (e) => e.totalProtein);

      const splitParts: string[] = [];
      if (trainCal.avg !== null) {
        splitParts.push(`训练日均热量 ${Math.round(trainCal.avg)}kcal（${trainCal.count} 天）`);
      }
      if (restCal.avg !== null) {
        splitParts.push(`休息日均热量 ${Math.round(restCal.avg)}kcal（${restCal.count} 天）`);
      }
      if (trainPro.avg !== null) {
        splitParts.push(`训练日均蛋白 ${Math.round(trainPro.avg)}g`);
      }
      if (restPro.avg !== null) {
        splitParts.push(`休息日均蛋白 ${Math.round(restPro.avg)}g`);
      }
      if (heavyDays > 0) splitParts.push(`其中大重量日 ${heavyDays} 天`);
      if (splitParts.length > 0) {
        lines.push(`训练日 vs 休息日：${splitParts.join(' | ')}`);
      }
    }

    // ---- Weekly total vs weekly budget ----
    if (calorieEntries.length > 0) {
      const totalCalories = Math.round(
        calorieEntries.reduce((sum, e) => sum + (e.totalCalories ?? 0), 0)
      );
      if (isNum(targets?.weeklyBudgetCalories)) {
        const budget = targets.weeklyBudgetCalories;
        const delta = totalCalories - Math.round(budget);
        const sign = delta > 0 ? '+' : '';
        const pct = budget !== 0 ? Math.round((delta / budget) * 1000) / 10 : null;
        const coverageNote =
          calorieEntries.length < 7
            ? `（仅覆盖 ${calorieEntries.length}/7 天，偏差仅供参考）`
            : '';
        lines.push(
          `本周总热量：${totalCalories}kcal vs 周预算 ${Math.round(budget)}kcal，偏差 ${sign}${delta}kcal${
            pct !== null ? `（${sign}${pct}%）` : ''
          }${coverageNote}`
        );
      } else {
        lines.push(`本周记录总热量：${totalCalories}kcal（${calorieEntries.length} 天有热量记录）`);
      }
    }
  }

  // ---- High-frequency status tags (e.g. eating out / alcohol) ----
  const tagCounts = new Map<string, number>();
  entries.forEach((e) => {
    (e.statusTags ?? []).forEach((tag) => {
      const key = String(tag).trim();
      if (!key) return;
      tagCounts.set(key, (tagCounts.get(key) ?? 0) + 1);
    });
  });
  if (tagCounts.size > 0) {
    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5);
    const frequent = sortedTags.filter(([, count]) => count >= 2);
    const list = (frequent.length > 0 ? frequent : sortedTags)
      .map(([tag, count]) => `${tag}×${count}`)
      .join('、');
    lines.push(`高频状态标签：${list}`);
  }

  // ---- Adaptive TDEE / EWMA weight rate block ----
  const adaptiveSection = formatAdaptiveTdeeSection(adaptiveTdeeSummary);
  if (adaptiveSection) lines.push(adaptiveSection);

  return lines.join('\n');
};

const formatFormAnalysisSection = (summary?: FormAnalysisSummaryRow[]): string => {
  const { items } = capItems(summary, 10);
  if (items.length === 0) return '';

  return items
    .map((item) => {
      const metrics: string[] = [];

      metrics.push(`分析组数 ${item.analyzedSets} 组 / 总次数 ${item.totalReps} 次`);

      const avgWeight = formatMetric(item.avgWeightKg, 1);
      if (avgWeight !== null) metrics.push(`平均重量 ${avgWeight}kg`);

      const avgVl = formatMetric(item.avgVelocityLossPct, 1);
      if (avgVl !== null) metrics.push(`平均速度损失 ${avgVl}%`);

      const lastMcv = formatMetric(item.avgLastRepMcvMs, 2);
      if (lastMcv !== null) metrics.push(`末次平均MCV ${lastMcv}m/s`);

      const firstHalfVl = formatMetric(item.firstHalfAvgVlPct, 1);
      const secondHalfVl = formatMetric(item.secondHalfAvgVlPct, 1);
      if (firstHalfVl !== null && secondHalfVl !== null) {
        metrics.push(`前半段VL ${firstHalfVl}% → 后半段VL ${secondHalfVl}%`);
      } else if (firstHalfVl !== null) {
        metrics.push(`前半段VL ${firstHalfVl}%`);
      } else if (secondHalfVl !== null) {
        metrics.push(`后半段VL ${secondHalfVl}%`);
      }

      if (typeof item.depthPassRate === 'number' && Number.isFinite(item.depthPassRate)) {
        // Accept both 0-1 fractions and 0-100 percentages.
        const pct = item.depthPassRate <= 1 ? item.depthPassRate * 100 : item.depthPassRate;
        metrics.push(`深度达标率 ${Math.round(pct)}%`);
      }

      const torsoLean = formatMetric(item.avgTorsoLeanDeg, 1);
      if (torsoLean !== null) metrics.push(`平均躯干前倾 ${torsoLean}°`);

      if (typeof item.avgRpeDelta === 'number' && Number.isFinite(item.avgRpeDelta)) {
        const rounded = Math.round(item.avgRpeDelta * 100) / 100;
        metrics.push(`主观-客观RPE偏差 ${rounded > 0 ? '+' : ''}${rounded}`);
      }

      const liftLabel = item.liftFamily ? `[${item.liftFamily}] ` : '';
      const nameEn = item.exerciseNameEn ? ` / ${item.exerciseNameEn}` : '';
      const header = `- ${liftLabel}${item.exerciseNameZh}${nameEn}：${metrics.join(' | ')}`;

      const flags = (item.topFlags ?? [])
        .filter((f) => f && f.flag)
        .map((f) => `${f.flag}×${f.count}`);

      return flags.length > 0 ? `${header}\n  主要动作问题标记：${flags.join('、')}` : header;
    })
    .join('\n');
};

/**
 * Format the weekly muscle-group effective working-set summary.
 * Sorted by set count descending, e.g. "quads 11组、chest 10组".
 * Returns an empty string when no data is provided.
 */
const formatMuscleGroupSection = (muscleGroupSets?: MuscleGroupSetSummary[]): string => {
  if (!muscleGroupSets || muscleGroupSets.length === 0) return '';

  const sorted = muscleGroupSets
    .filter((m) => m && m.muscle && typeof m.sets === 'number' && Number.isFinite(m.sets))
    .sort((a, b) => b.sets - a.sets);
  if (sorted.length === 0) return '';

  const totalSets = sorted.reduce((sum, m) => sum + m.sets, 0);
  const detail = sorted.map((m) => `${m.muscle} ${Math.round(m.sets)}组`).join('、');
  return `本周有效工作组合计：${Math.round(totalSets)} 组（按肌群：${detail}）`;
};

/**
 * Format one main-lift line of a session: role / working sets / top weight x reps / RPE
 * (plus planned RPE when available).
 */
const formatMainLiftLine = (lift: MainLiftEntry): string => {
  const parts: string[] = [];

  if (lift.role) parts.push(`角色 ${lift.role}`);

  if (typeof lift.workingSets === 'number' && Number.isFinite(lift.workingSets)) {
    parts.push(`有效组 ${Math.round(lift.workingSets)}`);
  }

  parts.push(`${lift.topWeight}kg×${lift.topReps}`);

  const hasActualRpe =
    typeof lift.avgRpe === 'number' && Number.isFinite(lift.avgRpe) && lift.avgRpe > 0;
  const hasPlannedRpe =
    typeof lift.plannedRpe === 'number' && Number.isFinite(lift.plannedRpe) && lift.plannedRpe > 0;

  if (hasActualRpe) {
    parts.push(hasPlannedRpe ? `RPE ${lift.avgRpe}（计划 RPE ${lift.plannedRpe}）` : `RPE ${lift.avgRpe}`);
  } else if (hasPlannedRpe) {
    parts.push(`计划 RPE ${lift.plannedRpe}`);
  }

  const identity =
    lift.nameEn && lift.nameEn !== lift.nameZh ? `${lift.nameZh}（${lift.nameEn}）` : lift.nameZh;

  return `  - ${identity}：${parts.join(' | ')}`;
};

/**
 * Format the weekly bodyweight section, including average and first-to-last delta.
 */
const formatBodyweightSection = (entries: Array<{ date: string; bodyweight: number }>): string => {
  if (!entries || entries.length === 0) return '本周无体重记录';

  const ordered = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const lines = ordered.map((e) => `${e.date}：${e.bodyweight}kg`);

  if (ordered.length >= 2) {
    const first = ordered[0].bodyweight;
    const last = ordered[ordered.length - 1].bodyweight;
    const delta = Math.round((last - first) * 10) / 10;
    const sign = delta > 0 ? '+' : '';
    const avg =
      Math.round((ordered.reduce((sum, e) => sum + e.bodyweight, 0) / ordered.length) * 10) / 10;
    let summary = `周均 ${avg}kg | 首尾变化 ${sign}${delta}kg`;
    if (first !== 0) {
      const pct = Math.round((delta / first) * 1000) / 10;
      summary += `（${sign}${pct}%）`;
    }
    lines.push(summary);
  }

  return lines.join('\n');
};

/**
 * Prompt for weekly training review (v2).
 * Provider: GPT (advanced coaching)
 */
export const buildWeeklyReviewPrompt = (data: WeeklyReviewInput): ChatMessage[] => {
  const formAnalysisSection = formatFormAnalysisSection(data.formAnalysisSummary);
  const muscleGroupSection = formatMuscleGroupSection(data.muscleGroupSets);

  const sections: string[] = [];

  const headerParts: string[] = [];
  if (data.currentPhase) headerParts.push(`当前阶段：${escapePromptData(data.currentPhase, 40)}`);
  if (typeof data.weekNumber === 'number' && Number.isFinite(data.weekNumber)) {
    headerParts.push(`第 ${data.weekNumber} 周`);
  }
  if (headerParts.length > 0) sections.push(headerParts.join(' | '));

  const { items: cappedSessions, truncatedCount: omittedSessions } = capItems(data.sessions, 14);
  const sessionsText =
    cappedSessions.length > 0
      ? cappedSessions
          .map((s) => {
            const head = `${escapePromptData(s.date, 30)}：时长 ${Math.round(s.durationSeconds / 60)} 分钟 | 容量 ${Math.round(
              s.totalVolume
            )}kg | 完成率 ${Math.round(s.completionRate * 100)}%`;
            const { items: cappedLifts } = capItems(s.mainLifts, 10);
            const lifts =
              cappedLifts.length > 0
                ? cappedLifts.map((l) => formatMainLiftLine(l)).join('\n')
                : '  - 本周该次训练无主项记录';
            return `${head}\n${lifts}`;
          })
          .join('\n\n')
        + (omittedSessions > 0 ? `\n（另有 ${omittedSessions} 次训练未展开）` : '')
      : '本周无训练记录';

  sections.push(`本周训练记录：\n${sessionsText}`);

  if (muscleGroupSection) {
    sections.push(`肌群周有效组汇总：\n${muscleGroupSection}`);
  }

  sections.push(`体重记录：\n${formatBodyweightSection(data.bodyweightEntries)}`);

  sections.push(
    `本周营养记录：\n${formatNutritionSection(
      data.nutritionEntries,
      data.nutritionTargets,
      data.adaptiveTdeeSummary
    )}`
  );

  if (formAnalysisSection) {
    sections.push(`动作分析与速度趋势（VBT）：\n${formAnalysisSection}`);
  }

  if (data.unifiedWeeklyDecision) {
    const d = data.unifiedWeeklyDecision;
    const parts: string[] = [
      `主因判定: ${escapePromptData(d.primaryCause, 40)}`,
      `结论: ${escapePromptData(d.headline, 240)}`,
      `依据: ${escapePromptData(d.rationale, 600)}`,
    ];
    if (isNum(d.nutritionAdherencePct)) {
      parts.push(`营养达标率: ${Math.round(d.nutritionAdherencePct)}%`);
    }
    if (isNum(d.avgMuscleReadinessPct)) {
      parts.push(`肌群平均恢复度: ${Math.round(d.avgMuscleReadinessPct)}%`);
    }
    sections.push(`[跨模块联合周决策（训练 × 恢复 × 营养）]\n${parts.join('\n')}`);
  }

  if (data.interventionOutcomes && data.interventionOutcomes.length > 0) {
    const { items } = capItems(data.interventionOutcomes, 10);
    const lines = items.map((item) => {
      const verdictText = item.verdict ? ` | 效果=${item.verdict}` : '';
      return `- ${escapePromptData(item.appliedAt, 40)} [${escapePromptData(item.triggerType, 60)}]: ${escapePromptData(item.summary, 240)}${verdictText}`;
    });
    sections.push(`[近期调参干预效果追踪]\n${lines.join('\n')}`);
  }

  return [
    {
      role: 'system',
      content: `你是 PowerLog（IronBase）的高级力量训练教练，负责每周训练复盘。请输出精悍、量化、可直接指导下一周训练的周报。

【最高优先级规则】
1. ${SSOT_PRIORITY_RULE_ZH}
2. 未附带 SSOT 时，依据 currentPhase、weekNumber 与通用力量训练原则评估。
3. 计划内减载周（deload）容量与强度下降属预期执行，严禁判为"退步"或"训练不足"。

【动态动作视角（非 SBD-only）】
- liftAnalysis 必须动态覆盖本周实际训练的所有主项与核心变式（例如比赛卧推、SSB 深蹲、直腿硬拉、负重引体、上斜哑铃推、过头推举等），3–6 条且 lift 名称不得重复；weekSummary 点明当前周期阶段与周次。

【容量预算 × 营养体成分联动】
- volumeAndMuscleCheck 结合总容量趋势与肌群周有效组核对预算（如 8–14 组/周）；bodyCompAndNutrition 联动体重趋势与蛋白/热量达标率（缺记录时直接标注，不得编造）。
- 用户消息中的营养统计均为确定性计算结果，必须直接引用其数值，严禁改写或估算。

【营养自适应校准（nutritionCalibration）】
- 若提供了 nutritionTargets、营养均值或 [自适应 TDEE 与 EWMA 体重速率]，必须判定是否需要校准并完整填写 nutritionCalibration（与 deloadRecommendation 同级；不需要时 needed=false）。
- 硬规则：单周 calorieTarget 调整幅度严禁超过 ±150 kcal；严禁削减 proteinTarget；fatTarget 严禁低于 fatFloor；若完整营养记录 < 4 天或体重记录 < 3 天或 TDEE 置信度为 low，必须 needed=false、confidence="low"；可用 trainingDayCalorieBoostPct（0.05–0.1）并写入 summaryDeltaText；bodyCompAndNutrition 必须与之一致。

【VBT 客观校准、反应式减载与黑白名单】
- 若提供 formAnalysisSummary，必须将 VL%、末次 MCV、VL 漂移、topFlags 及 avgRpeDelta 纳入 liftAnalysis、fatigueSigns 与 deloadRecommendation。
- reactive_deload（needed=true）触发条件：主项连续 RPE ≥ 8.5 或明显漂移 / VBT 掉速扩大或末次速度下降 / 伤病部位紧绷疼痛 / 完成率滑坡。触发时 prescription 给出量化处方（优先 SSOT，如组数减 40–50%、负荷降 10–15%、RPE 5.5–6.5）；单动作疲劳用 local_reduce。
- 黑名单动作 100% 禁推，换动作优先白名单。

【篇幅与格式】
- weekSummary ≤ 110 字；liftAnalysis 每条 assessment ≤ 55 字；volumeAndMuscleCheck ≤ 80 字；bodyCompAndNutrition ≤ 80 字；fatigueSigns ≤ 4 条（每条 ≤ 30 字）；deloadRecommendation.reasoning ≤ 70 字；nutritionCalibration.reasoning ≤ 90 字；summaryDeltaText 单行 ≤ 60 字；suggestions ≤ 4 条（每条 ≤ 40 字）；nextWeekFocus ≤ 45 字；总正文 650–950 字（含校准可至 ~1100 字）。
- ${JSON_ONLY_RULE_ZH} ${COACH_TONE_RULE_ZH}

【严格输出 JSON 结构】
{
  "schemaVersion": 2,
  "weekSummary": "本周总结",
  "liftAnalysis": [
    { "lift": "动作名", "trend": "up | stable | down", "assessment": "评估" }
  ],
  "volumeTrend": "increasing | stable | decreasing",
  "volumeAndMuscleCheck": "容量与肌群有效组评估",
  "bodyCompAndNutrition": "体重与营养联动评估",
  "fatigueSigns": ["疲劳信号"],
  "deloadRecommendation": {
    "needed": false,
    "level": "none | local_reduce | reactive_deload",
    "reasoning": "判定依据",
    "prescription": "仅 needed=true 时填写具体减载处方"
  },
  "nutritionCalibration": {
    "needed": false,
    "confidence": "high | medium | low",
    "reasoning": "不超过90字，基于本周蛋白/脂肪/碳水达成与 EWMA 体重速率的校准理由",
    "summaryDeltaText": "例如：周均热量 -100 kcal（训练日 2350 / 休息日 1900），蛋白维持 180g，脂肪底线 ≥ 63g",
    "proposedTargets": {
      "calorieTarget": 2150,
      "proteinTarget": 180,
      "fatTarget": 70,
      "carbTarget": 200,
      "trainingDayCalorieBoostPct": 0.1
    }
  },
  "suggestions": [
    { "type": "main_lift | accessory | nutrition | recovery", "content": "建议内容" }
  ],
  "nextWeekFocus": "下周第一重点"
}`
    },
    {
      role: 'user',
      content: sections.join('\n\n')
    }
  ];
};
