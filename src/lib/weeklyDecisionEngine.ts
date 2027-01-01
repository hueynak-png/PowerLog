import type { NutritionDayType } from '@/src/domain/types';
import {
  ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL,
  type AdaptiveTdeeResult,
} from '@/src/lib/adaptiveTdee';
import type { MuscleRecoveryEntry } from '@/src/lib/muscleRecovery';

export type WeeklyDecisionCause =
  | 'fatigue'
  | 'fueling_deficit'
  | 'recovery_mismatch'
  | 'ready_to_progress'
  | 'insufficient_data';

export interface WeeklyNutritionDayEvidence {
  date: string;
  dayType: NutritionDayType;
  totalCalories: number;
  proteinGrams?: number;
  carbsGrams?: number;
  fatGrams?: number;
  resolvedCalorieTarget?: number | null;
  resolvedProteinTarget?: number | null;
  resolvedCarbsTarget?: number | null;
  resolvedFatTarget?: number | null;
  isPartialLog?: boolean;
}

export interface WeeklyDecisionAction {
  kind: 'training' | 'nutrition' | 'data';
  priority: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
}

export interface WeeklyDecisionInput {
  locale?: 'zh' | 'en';
  /** Completed sessions in the review window */
  completedSessionsCount: number;
  /** Completion rate 0..1 */
  completionRate?: number | null;
  /** Average actual - planned RPE across working sets */
  avgRpeDeviation?: number | null;
  /** Total sets that missed planned reps */
  missedRepsCount?: number;
  /** Whether any [PAIN] marker was logged */
  hasPain?: boolean;
  /** Per-muscle recovery entries at end of review window */
  muscleRecovery?: MuscleRecoveryEntry[];
  /** Daily nutrition entries with persisted resolved*Target fields */
  dailyNutritionLogs?: WeeklyNutritionDayEvidence[];
  /** Fallback base calorie target if a historical day lacks resolvedCalorieTarget */
  fallbackCalorieTarget?: number | null;
  /** Fallback protein target if a historical day lacks resolvedProteinTarget */
  fallbackProteinTarget?: number | null;
  /** Adaptive TDEE engine result */
  adaptiveTdee?: AdaptiveTdeeResult | null;
  /** Optional proposed calorie delta from AI/local calibration */
  proposedCalorieDeltaKcal?: number | null;
  /** Whether AI/local calibration proposes any macro-only adjustments */
  hasMacroTargetChange?: boolean;
}

export interface WeeklyDecisionVerdict {
  primaryCause: WeeklyDecisionCause;
  headline: string;
  headlineZh: string;
  headlineEn: string;
  rationale: string;
  rationaleZh: string;
  rationaleEn: string;
  recommendedActions: WeeklyDecisionAction[];
  nutritionAdherencePct: number | null;
  trainingDayAdherencePct: number | null;
  restDayAdherencePct: number | null;
  proteinAdherencePct: number | null;
  trainingDayCalorieBiasPct: number | null;
  avgMuscleReadinessPct: number | null;
  hasMeaningfulNutritionChange: boolean;
  signalsSummary: {
    validNutritionDays: number;
    ignoredPartialDays: number;
    completedSessions: number;
    fatiguedMuscleCount: number;
    missedRepsCount: number;
    avgRpeDeviation: number | null;
  };
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const round1 = (value: number): number => Math.round(value * 10) / 10;

const avg = (values: number[]): number | null => {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
};

/**
 * Computes target-relative calorie adherence (100% = exact hit; penalized linearly
 * for deviation above or below the day's own resolved target).
 */
const scoreCalorieAdherence = (actual: number, target: number): number => {
  if (!(target > 0)) return 100;
  const relErr = Math.abs(actual - target) / target;
  return clamp(round1((1 - relErr) * 100), 0, 100);
};

/**
 * Evaluates training load, muscle recovery, target-relative nutrition adherence,
 * and adaptive TDEE confidence together into one non-contradictory weekly verdict.
 */
export function evaluateWeeklyDecision(
  input: WeeklyDecisionInput,
): WeeklyDecisionVerdict {
  const isZh = (input.locale ?? 'zh') === 'zh';
  const missedRepsCount = input.missedRepsCount ?? 0;
  const avgRpeDeviation =
    typeof input.avgRpeDeviation === 'number' && Number.isFinite(input.avgRpeDeviation)
      ? round1(input.avgRpeDeviation)
      : null;
  const hasPain = input.hasPain === true;

  // 1. Muscle readiness summary (exclude completely untrained 100%/0-set groups if active groups exist)
  const recoveryEntries = input.muscleRecovery ?? [];
  const trainedMuscles = recoveryEntries.filter((e) => e.effectiveSets7d > 0);
  const recoveryPool = trainedMuscles.length > 0 ? trainedMuscles : recoveryEntries;
  const avgMuscleReadinessPct =
    recoveryPool.length > 0
      ? round1(
          recoveryPool.reduce((sum, e) => sum + e.recoveryPct, 0) /
            recoveryPool.length,
        )
      : null;
  const fatiguedMuscleCount = recoveryPool.filter((e) => e.recoveryPct < 55).length;

  // 2. Target-relative nutrition adherence using persisted resolved*Target fields
  const logs = input.dailyNutritionLogs ?? [];
  let ignoredPartialDays = 0;
  const allDayScores: number[] = [];
  const trainingDayScores: number[] = [];
  const restDayScores: number[] = [];
  const trainingDayBiasesPct: number[] = [];
  const proteinScores: number[] = [];

  for (const log of logs) {
    if (log.isPartialLog) {
      ignoredPartialDays += 1;
      continue;
    }
    if (!(log.totalCalories > 0)) {
      continue;
    }

    const calTarget =
      log.resolvedCalorieTarget && log.resolvedCalorieTarget > 0
        ? log.resolvedCalorieTarget
        : input.fallbackCalorieTarget ?? null;

    if (calTarget && calTarget > 0) {
      const score = scoreCalorieAdherence(log.totalCalories, calTarget);
      allDayScores.push(score);
      if (log.dayType === 'rest') {
        restDayScores.push(score);
      } else {
        trainingDayScores.push(score);
        trainingDayBiasesPct.push(((log.totalCalories - calTarget) / calTarget) * 100);
      }
    }

    const protTarget =
      log.resolvedProteinTarget && log.resolvedProteinTarget > 0
        ? log.resolvedProteinTarget
        : input.fallbackProteinTarget ?? null;
    if (
      protTarget &&
      protTarget > 0 &&
      typeof log.proteinGrams === 'number' &&
      Number.isFinite(log.proteinGrams)
    ) {
      proteinScores.push(clamp(round1((log.proteinGrams / protTarget) * 100), 0, 100));
    }
  }

  const validNutritionDays = allDayScores.length;
  const nutritionAdherencePct =
    allDayScores.length > 0 ? round1(avg(allDayScores)!) : null;
  const trainingDayAdherencePct =
    trainingDayScores.length > 0 ? round1(avg(trainingDayScores)!) : null;
  const restDayAdherencePct =
    restDayScores.length > 0 ? round1(avg(restDayScores)!) : null;
  const proteinAdherencePct =
    proteinScores.length > 0 ? round1(avg(proteinScores)!) : null;
  const trainingDayCalorieBiasPct =
    trainingDayBiasesPct.length > 0 ? round1(avg(trainingDayBiasesPct)!) : null;

  // 3. Meaningful nutrition calibration gate (suppresses no-op Apply buttons)
  const effectiveDeltaKcal =
    typeof input.proposedCalorieDeltaKcal === 'number' &&
    Number.isFinite(input.proposedCalorieDeltaKcal)
      ? input.proposedCalorieDeltaKcal
      : input.adaptiveTdee?.recommendedDeltaKcal ?? 0;

  const tdeeAllowsAdjust =
    input.adaptiveTdee == null
      ? Math.abs(effectiveDeltaKcal) >= ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL
      : input.adaptiveTdee.confidence === 'high' &&
        (input.adaptiveTdee.shouldAdjust ||
          Math.abs(effectiveDeltaKcal) >= ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL);

  const hasMeaningfulNutritionChange =
    (tdeeAllowsAdjust &&
      Math.abs(effectiveDeltaKcal) >= ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL) ||
    input.hasMacroTargetChange === true;

  // 4. Unified root-cause classification
  const hasInsufficientTraining = input.completedSessionsCount === 0;
  const hasInsufficientNutrition = validNutritionDays < 2;

  const hasTrainingStrain =
    hasPain ||
    missedRepsCount >= 1 ||
    (avgRpeDeviation !== null && avgRpeDeviation >= 0.8) ||
    (avgMuscleReadinessPct !== null && avgMuscleReadinessPct < 65);

  const hasFuelingDeficit =
    (nutritionAdherencePct !== null && nutritionAdherencePct < 80) ||
    (trainingDayCalorieBiasPct !== null && trainingDayCalorieBiasPct <= -12) ||
    (proteinAdherencePct !== null && proteinAdherencePct < 75);

  const hasAcuteTrainingFatigue =
    hasPain ||
    missedRepsCount >= 2 ||
    (avgRpeDeviation !== null && avgRpeDeviation >= 1.2) ||
    (avgMuscleReadinessPct !== null &&
      avgMuscleReadinessPct < 55 &&
      (missedRepsCount >= 1 || (avgRpeDeviation !== null && avgRpeDeviation >= 0.8)));

  let primaryCause: WeeklyDecisionCause;
  if (hasInsufficientTraining && hasInsufficientNutrition) {
    primaryCause = 'insufficient_data';
  } else if (hasAcuteTrainingFatigue && !hasFuelingDeficit) {
    primaryCause = 'fatigue';
  } else if (
    hasFuelingDeficit &&
    (hasTrainingStrain ||
      (nutritionAdherencePct !== null &&
        nutritionAdherencePct < 75 &&
        validNutritionDays >= 3))
  ) {
    primaryCause = 'fueling_deficit';
  } else if (hasAcuteTrainingFatigue) {
    primaryCause = 'fatigue';
  } else if (
    (avgMuscleReadinessPct !== null && avgMuscleReadinessPct < 70) ||
    fatiguedMuscleCount >= 2
  ) {
    primaryCause = 'recovery_mismatch';
  } else if (hasInsufficientTraining) {
    primaryCause = 'insufficient_data';
  } else {
    primaryCause = 'ready_to_progress';
  }

  // 5. Bilingual explanation & cohesive actions
  let headlineZh = '';
  let headlineEn = '';
  let rationaleZh = '';
  let rationaleEn = '';
  const actions: WeeklyDecisionAction[] = [];

  switch (primaryCause) {
    case 'insufficient_data': {
      headlineZh = '数据样本尚少：先补齐训练与完整饮食记录再校准';
      headlineEn = 'Insufficient Data: Collect More Training & Nutrition Logs Before Calibrating';
      rationaleZh = `本周已完成 ${input.completedSessionsCount} 次训练、${validNutritionDays} 天有效饮食记录，暂不足以区分疲劳与营养因素。`;
      rationaleEn = `Only ${input.completedSessionsCount} session(s) and ${validNutritionDays} valid nutrition day(s) logged this week.`;
      actions.push({
        kind: 'data',
        priority: 'high',
        title: isZh ? '优先保持记录连续性' : 'Prioritize log completeness',
        detail: isZh
          ? '先完成 2–3 次训练并记录完整饮食，再决定是否调整目标。'
          : 'Complete 2–3 workouts and full-day nutrition logs before adjusting targets.',
      });
      break;
    }

    case 'fueling_deficit': {
      headlineZh = '训练吃紧主因是供能不足：先补齐训练日碳水/蛋白，暂不盲目加练';
      headlineEn = 'Fueling Deficit Driving Strain: Fix Training-Day Intake Before Pushing Load';
      rationaleZh = `饮食达标率 ${nutritionAdherencePct ?? '--'}%${trainingDayCalorieBiasPct != null ? `（训练日偏差 ${trainingDayCalorieBiasPct > 0 ? '+' : ''}${trainingDayCalorieBiasPct}%）` : ''}${proteinAdherencePct != null ? `，蛋白达标率 ${proteinAdherencePct}%` : ''}；先恢复训练日供能，再评估真实疲劳。`;
      rationaleEn = `Nutrition adherence is ${nutritionAdherencePct ?? '--'}%${trainingDayCalorieBiasPct != null ? ` (training-day bias ${trainingDayCalorieBiasPct > 0 ? '+' : ''}${trainingDayCalorieBiasPct}%)` : ''}${proteinAdherencePct != null ? `, protein ${proteinAdherencePct}%` : ''}. Stabilize fueling before altering training loads.`;
      actions.push({
        kind: 'nutrition',
        priority: 'high',
        title: isZh ? '优先补齐训练日目标热量与蛋白' : 'Hit training-day calorie & protein targets',
        detail: isZh
          ? '优先保证训练前后碳水与蛋白达标，避免将吃不够误判为力量下降。'
          : 'Close training-day carbohydrate and protein gaps before cutting TDEE or adding volume.',
      });
      if (hasTrainingStrain) {
        actions.push({
          kind: 'training',
          priority: 'medium',
          title: isZh ? '下周暂维持当前重量' : 'Hold current working loads next week',
          detail: isZh
            ? '供能不足时保持主项强度、不强行加重。'
            : 'Hold prescribed loads while fueling stabilizes.',
        });
      }
      break;
    }

    case 'fatigue': {
      headlineZh = '高疲劳或疼痛累积：建议下周降载或削减退阶组以保护恢复';
      headlineEn = 'Accumulated Fatigue / Pain: Trim Volume or Deload Next Week';
      rationaleZh = `${hasPain ? '出现疼痛标记；' : ''}${missedRepsCount > 0 ? `掉次 ${missedRepsCount} 组；` : ''}${avgRpeDeviation != null ? `平均 RPE 偏差 +${avgRpeDeviation.toFixed(1)}；` : ''}${avgMuscleReadinessPct != null ? `肌群平均恢复度 ${avgMuscleReadinessPct}%。` : ''}`;
      rationaleEn = `${hasPain ? 'Pain flagged; ' : ''}${missedRepsCount > 0 ? `${missedRepsCount} missed-rep set(s); ` : ''}${avgRpeDeviation != null ? `avg RPE +${avgRpeDeviation.toFixed(1)}; ` : ''}${avgMuscleReadinessPct != null ? `avg muscle readiness ${avgMuscleReadinessPct}%.` : ''}`;
      actions.push({
        kind: 'training',
        priority: 'high',
        title: isZh ? '执行反应式减量或减载' : 'Apply volume trim or early deload',
        detail: isZh
          ? '优先保住主项顶组质量，削减 1–2 组退阶容量或安排减载周。'
          : 'Protect top-set intensity and trim back-off sets or trigger a deload week.',
      });
      if (input.adaptiveTdee?.recommendedDeltaKcal && input.adaptiveTdee.recommendedDeltaKcal < 0) {
        actions.push({
          kind: 'nutrition',
          priority: 'medium',
          title: isZh ? '疲劳期暂缓下调热量' : 'Hold off cutting calories during fatigue',
          detail: isZh
            ? '高疲劳窗口下继续加大热量缺口会拖慢神经与软组织恢复。'
            : 'Avoid deepening a calorie deficit during a high-fatigue window.',
        });
      }
      break;
    }

    case 'recovery_mismatch': {
      headlineZh = '供能达标但肌群恢复偏低：排查作息与训练日间隔';
      headlineEn = 'Recovery Lag Despite Good Fueling: Adjust Spacing & Sleep';
      rationaleZh = `饮食达标率 ${nutritionAdherencePct ?? '--'}%，但肌群平均恢复度仅 ${avgMuscleReadinessPct ?? '--'}%（${fatiguedMuscleCount} 个肌群处于疲劳态）。`;
      rationaleEn = `Nutrition adherence is ${nutritionAdherencePct ?? '--'}%, yet avg muscle readiness is ${avgMuscleReadinessPct ?? '--'}% (${fatiguedMuscleCount} fatigued group(s)).`;
      actions.push({
        kind: 'training',
        priority: 'high',
        title: isZh ? '稳住负荷、优化肌群恢复间隔' : 'Hold load and space heavy muscle stress',
        detail: isZh
          ? '保留主项目标重量，适度削减重叠肌群辅助组并优先保证睡眠。'
          : 'Keep main-lift weights steady, trim overlapping accessory sets, and prioritize sleep.',
      });
      break;
    }

    case 'ready_to_progress':
    default: {
      headlineZh = '恢复与供能同步在线：按计划推进并执行微幅渐进';
      headlineEn = 'Recovery & Fueling Aligned: Progress as Planned';
      rationaleZh = `本周完成 ${input.completedSessionsCount} 练，肌群恢复度 ${avgMuscleReadinessPct ?? '--'}%，饮食达标率 ${nutritionAdherencePct ?? '--'}%，训练与恢复处于良性闭环。`;
      rationaleEn = `${input.completedSessionsCount} session(s) completed, muscle readiness ${avgMuscleReadinessPct ?? '--'}%, nutrition adherence ${nutritionAdherencePct ?? '--'}%.`;
      actions.push({
        kind: 'training',
        priority: 'medium',
        title: isZh ? '按计划推进下周渐进超负荷' : 'Proceed with planned progression',
        detail: isZh
          ? '保持当前组数与 RPE 锚定，仅在状态充沛时小幅 +2.5% 微调。'
          : 'Maintain planned volume and RPE anchors; nudge loads modestly when fresh.',
      });
      break;
    }
  }

  if (hasMeaningfulNutritionChange && primaryCause !== 'fueling_deficit') {
    actions.push({
      kind: 'nutrition',
      priority: 'medium',
      title: isZh ? '可执行自适应热量微调' : 'Adaptive calorie adjustment ready',
      detail: isZh
        ? `自适应 TDEE 高置信度建议调整 ${effectiveDeltaKcal > 0 ? '+' : ''}${effectiveDeltaKcal} kcal/天。`
        : `High-confidence adaptive TDEE suggests ${effectiveDeltaKcal > 0 ? '+' : ''}${effectiveDeltaKcal} kcal/day.`,
    });
  }

  return {
    primaryCause,
    headline: isZh ? headlineZh : headlineEn,
    headlineZh,
    headlineEn,
    rationale: isZh ? rationaleZh : rationaleEn,
    rationaleZh,
    rationaleEn,
    recommendedActions: actions,
    nutritionAdherencePct,
    trainingDayAdherencePct,
    restDayAdherencePct,
    proteinAdherencePct,
    trainingDayCalorieBiasPct,
    avgMuscleReadinessPct,
    hasMeaningfulNutritionChange,
    signalsSummary: {
      validNutritionDays,
      ignoredPartialDays,
      completedSessions: input.completedSessionsCount,
      fatiguedMuscleCount,
      missedRepsCount,
      avgRpeDeviation,
    },
  };
}
