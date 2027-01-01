import type {
  CyclePhase,
  ExerciseCategory,
  ExerciseRole,
  SetFormAnalysisRecord,
  WorkoutSet,
} from '@/src/domain/types';
import i18n from '@/src/i18n';

export type ForwardLeanSeverity = 'none' | 'mild' | 'moderate' | 'severe';

export interface SetPerformanceEvidence {
  velocityLossPct?: number | null;
  meanConcentricVelocity?: number | null;
  firstRepMcvMs?: number | null;
  lastRepMcvMs?: number | null;
  depthPassed?: boolean | null;
  depthPassRate?: number | null;
  forwardLeanSeverity?: ForwardLeanSeverity | null;
  avgTorsoLeanDeg?: number | null;
  barDriftCm?: number | null;
  maxBarDriftNorm?: number | null;
  avgConfidence?: number | null;
  flags?: string[];
  flagSummary?: Record<string, number>;
}

export interface SetLoadGuidance {
  action: 'add' | 'hold' | 'reduce' | 'stop';
  severity: 'info' | 'warning' | 'alert';
  title: string;
  message: string;
  adjustmentPercent: number;
  evidenceReason?: 'velocity_loss' | 'technique_flag' | 'velocity_and_technique';
}

export interface SetGuidanceContext {
  exerciseRole?: ExerciseRole;
  exerciseCategory?: ExerciseCategory;
  equipment?: string;
  currentPhase?: CyclePhase;
  hasPain?: boolean;
  painNote?: string;
  performanceEvidence?: SetPerformanceEvidence | null;
}

const MIN_EVIDENCE_CONFIDENCE = 0.55;
const MODERATE_VL_THRESHOLD_PCT = 25;
const SEVERE_VL_THRESHOLD_PCT = 30;
const DEPTH_PASS_RATE_FLOOR = 0.8;
const BAR_DRIFT_CM_THRESHOLD = 8;
const BAR_DRIFT_NORM_THRESHOLD = 0.25;

const FORWARD_LEAN_FLAGS = new Set(['forward_lean', 'good_morning', 'early_hip_rise']);
const DEPTH_FLAGS = new Set(['insufficient_depth', 'shallow_depth']);
const STABILITY_FLAGS = new Set([
  'asymmetry',
  'butt_wink',
  'bar_drift',
  'soft_lockout',
  'forearm_tilt',
]);

const isZhLocale = (): boolean => {
  const lang = i18n.language?.toLowerCase() ?? '';
  return lang.startsWith('zh');
};

export const getPhaseDefaultTargetRpe = (phase?: CyclePhase): number | null => {
  switch (phase) {
    case 'deload':
      return 6;
    case 'entry':
      return 7;
    case 'maintenance':
      return 7;
    case 'accumulation':
      return 7.5;
    case 'intensification':
      return 8;
    case 'peak':
      return 8.5;
    case 'test':
      return 9;
    default:
      return null;
  }
};

export const buildSetPerformanceEvidence = (
  source?: Partial<SetFormAnalysisRecord> | null,
): SetPerformanceEvidence | null => {
  if (!source) return null;

  const flagSummary = source.flagSummary ?? {};
  const flags = Object.entries(flagSummary)
    .filter(([, count]) => typeof count === 'number' && count > 0)
    .map(([flag]) => flag);

  const depthPassRate =
    typeof source.depthPassRate === 'number' && Number.isFinite(source.depthPassRate)
      ? source.depthPassRate
      : null;

  const hasForwardLeanFlag = flags.some((flag) => FORWARD_LEAN_FLAGS.has(flag));
  const avgTorsoLeanDeg =
    typeof source.avgTorsoLeanDeg === 'number' && Number.isFinite(source.avgTorsoLeanDeg)
      ? source.avgTorsoLeanDeg
      : null;

  let forwardLeanSeverity: ForwardLeanSeverity | null = null;
  if (hasForwardLeanFlag || (avgTorsoLeanDeg != null && avgTorsoLeanDeg >= 55)) {
    forwardLeanSeverity = avgTorsoLeanDeg != null && avgTorsoLeanDeg >= 62 ? 'severe' : 'moderate';
  } else if (avgTorsoLeanDeg != null && avgTorsoLeanDeg >= 48) {
    forwardLeanSeverity = 'mild';
  }

  return {
    velocityLossPct:
      typeof source.velocityLossPct === 'number' && Number.isFinite(source.velocityLossPct)
        ? source.velocityLossPct
        : null,
    meanConcentricVelocity:
      typeof source.lastRepMcvMs === 'number' && Number.isFinite(source.lastRepMcvMs)
        ? source.lastRepMcvMs
        : typeof source.firstRepMcvMs === 'number' && Number.isFinite(source.firstRepMcvMs)
          ? source.firstRepMcvMs
          : null,
    firstRepMcvMs:
      typeof source.firstRepMcvMs === 'number' && Number.isFinite(source.firstRepMcvMs)
        ? source.firstRepMcvMs
        : null,
    lastRepMcvMs:
      typeof source.lastRepMcvMs === 'number' && Number.isFinite(source.lastRepMcvMs)
        ? source.lastRepMcvMs
        : null,
    depthPassed: depthPassRate != null ? depthPassRate >= DEPTH_PASS_RATE_FLOOR : null,
    depthPassRate,
    forwardLeanSeverity,
    avgTorsoLeanDeg,
    maxBarDriftNorm:
      typeof source.maxBarDriftNorm === 'number' && Number.isFinite(source.maxBarDriftNorm)
        ? source.maxBarDriftNorm
        : null,
    avgConfidence:
      typeof source.avgConfidence === 'number' && Number.isFinite(source.avgConfidence)
        ? source.avgConfidence
        : null,
    flags,
    flagSummary,
  };
};

interface EvaluatedEvidence {
  effectiveVelocityLossPct: number | null;
  hasModerateVelocityLoss: boolean;
  hasSevereVelocityLoss: boolean;
  techniqueCues: {
    hasForwardLean: boolean;
    hasDepthIssue: boolean;
    hasStabilityIssue: boolean;
    hasAnyTechniqueIssue: boolean;
    primaryFlag: string | null;
  };
}

const evaluatePerformanceEvidence = (
  evidence?: SetPerformanceEvidence | null,
): EvaluatedEvidence | null => {
  if (!evidence) return null;

  if (
    typeof evidence.avgConfidence === 'number' &&
    Number.isFinite(evidence.avgConfidence) &&
    evidence.avgConfidence < MIN_EVIDENCE_CONFIDENCE
  ) {
    return null;
  }

  let effectiveVelocityLossPct: number | null =
    typeof evidence.velocityLossPct === 'number' && Number.isFinite(evidence.velocityLossPct)
      ? evidence.velocityLossPct
      : null;

  if (
    effectiveVelocityLossPct == null &&
    typeof evidence.firstRepMcvMs === 'number' &&
    evidence.firstRepMcvMs > 0 &&
    typeof evidence.lastRepMcvMs === 'number' &&
    Number.isFinite(evidence.lastRepMcvMs)
  ) {
    effectiveVelocityLossPct = Math.max(
      0,
      Math.round(((evidence.firstRepMcvMs - evidence.lastRepMcvMs) / evidence.firstRepMcvMs) * 1000) /
        10,
    );
  }

  const normalizedFlags = new Set<string>();
  for (const flag of evidence.flags ?? []) {
    if (typeof flag === 'string' && flag.trim()) {
      normalizedFlags.add(flag.trim().toLowerCase());
    }
  }
  for (const [flag, count] of Object.entries(evidence.flagSummary ?? {})) {
    if (typeof count === 'number' && count > 0) {
      normalizedFlags.add(flag.trim().toLowerCase());
    }
  }

  const hasForwardLean =
    evidence.forwardLeanSeverity === 'moderate' ||
    evidence.forwardLeanSeverity === 'severe' ||
    Array.from(normalizedFlags).some((flag) => FORWARD_LEAN_FLAGS.has(flag));

  const hasDepthIssue =
    evidence.depthPassed === false ||
    (typeof evidence.depthPassRate === 'number' &&
      Number.isFinite(evidence.depthPassRate) &&
      evidence.depthPassRate < DEPTH_PASS_RATE_FLOOR) ||
    Array.from(normalizedFlags).some((flag) => DEPTH_FLAGS.has(flag));

  const hasBarDrift =
    (typeof evidence.barDriftCm === 'number' &&
      Number.isFinite(evidence.barDriftCm) &&
      evidence.barDriftCm >= BAR_DRIFT_CM_THRESHOLD) ||
    (typeof evidence.maxBarDriftNorm === 'number' &&
      Number.isFinite(evidence.maxBarDriftNorm) &&
      evidence.maxBarDriftNorm >= BAR_DRIFT_NORM_THRESHOLD);

  const hasStabilityIssue =
    hasBarDrift || Array.from(normalizedFlags).some((flag) => STABILITY_FLAGS.has(flag));

  const primaryFlag = hasForwardLean
    ? 'forward_lean'
    : hasDepthIssue
      ? 'insufficient_depth'
      : normalizedFlags.has('asymmetry')
        ? 'asymmetry'
        : normalizedFlags.has('butt_wink')
          ? 'butt_wink'
          : hasBarDrift || normalizedFlags.has('bar_drift')
            ? 'bar_drift'
            : hasStabilityIssue
              ? Array.from(normalizedFlags).find((flag) => STABILITY_FLAGS.has(flag)) ?? 'technique'
              : null;

  const hasModerateVelocityLoss =
    effectiveVelocityLossPct != null && effectiveVelocityLossPct >= MODERATE_VL_THRESHOLD_PCT;
  const hasSevereVelocityLoss =
    effectiveVelocityLossPct != null && effectiveVelocityLossPct >= SEVERE_VL_THRESHOLD_PCT;
  const hasAnyTechniqueIssue = hasForwardLean || hasDepthIssue || hasStabilityIssue;

  if (!hasModerateVelocityLoss && !hasAnyTechniqueIssue) {
    return null;
  }

  return {
    effectiveVelocityLossPct,
    hasModerateVelocityLoss,
    hasSevereVelocityLoss,
    techniqueCues: {
      hasForwardLean,
      hasDepthIssue,
      hasStabilityIssue,
      hasAnyTechniqueIssue,
      primaryFlag,
    },
  };
};

const describeTechniqueCue = (primaryFlag: string | null, zh: boolean): string => {
  switch (primaryFlag) {
    case 'forward_lean':
      return zh ? '躯干前倾明显' : 'noticeable forward torso lean';
    case 'insufficient_depth':
      return zh ? '蹲距未达标准深度' : 'depth fell short of target';
    case 'asymmetry':
      return zh ? '左右发力不对称' : 'bar/body asymmetry detected';
    case 'butt_wink':
      return zh ? '底部骨盆翻转（屁股眨眼）' : 'pelvic tuck (butt wink) at bottom';
    case 'bar_drift':
      return zh ? '杠铃轨迹偏移偏大' : 'excessive bar path drift';
    case 'soft_lockout':
      return zh ? '锁定未完全到位' : 'incomplete lockout';
    case 'forearm_tilt':
      return zh ? '前臂偏离垂直轨迹' : 'forearm alignment drifted off vertical';
    default:
      return zh ? '动作稳定性下降' : 'technique stability dropped';
  }
};

const buildEvidenceGuidance = (
  evaluated: EvaluatedEvidence,
  mode: 'reduce' | 'hold',
): SetLoadGuidance => {
  const zh = isZhLocale();
  const vlRounded =
    evaluated.effectiveVelocityLossPct != null
      ? Math.round(evaluated.effectiveVelocityLossPct)
      : null;
  const techText = describeTechniqueCue(evaluated.techniqueCues.primaryFlag, zh);
  const both = evaluated.hasModerateVelocityLoss && evaluated.techniqueCues.hasAnyTechniqueIssue;

  const evidenceReason: SetLoadGuidance['evidenceReason'] = both
    ? 'velocity_and_technique'
    : evaluated.hasModerateVelocityLoss
      ? 'velocity_loss'
      : 'technique_flag';

  if (mode === 'reduce') {
    const title = zh ? '控速稳技术 · 适当减重' : 'Trim load for bar speed & form';
    const message = both
      ? zh
        ? `实测掉速达 ${vlRounded}% 且出现${techText}，建议下组减重 5% 稳住动作质量。`
        : `Velocity loss reached ${vlRounded}% with ${techText}. Drop 5% next set to restore crisp technique.`
      : evaluated.hasSevereVelocityLoss
        ? zh
          ? `实测掉速达 ${vlRounded}%（神经疲劳累积较快），建议下组减重 5% 保持爆发力。`
          : `Velocity loss spiked to ${vlRounded}%, signaling high fatigue. Drop 5% next set to maintain bar speed.`
        : zh
          ? `检测到${techText}，建议下组小幅减重 5% 优先修正技术动作。`
          : `Form check flagged ${techText}. Trim load by 5% next set to clean up technique.`;

    return {
      action: 'reduce',
      severity: 'warning',
      title,
      message,
      adjustmentPercent: -5,
      evidenceReason,
    };
  }

  const title = zh ? '稳住重量 · 优先技术与杠速' : 'Hold load — prioritize speed & form';
  const message = both
    ? zh
      ? `虽然体感轻松，但实测掉速 ${vlRounded}% 且出现${techText}；暂不加重，稳住当前重量打磨动作。`
      : `Hold this load instead of adding weight: velocity loss hit ${vlRounded}% with ${techText}.`
    : evaluated.hasModerateVelocityLoss
      ? zh
        ? `实测掉速达 ${vlRounded}%，即使主观 RPE 偏低也暂不加重，保持当前重量并加快向心速度。`
        : `Velocity loss reached ${vlRounded}%. Hold this weight instead of progressing and focus on crisp concentric speed.`
      : zh
        ? `检测到${techText}；暂不加重，保持当前重量先把动作轨迹稳定下来。`
        : `Form check flagged ${techText}. Hold this weight rather than adding load until reps stay clean.`;

  return {
    action: 'hold',
    severity: 'info',
    title,
    message,
    adjustmentPercent: 0,
    evidenceReason,
  };
};

const buildStopGuidance = (): SetLoadGuidance => ({
  action: 'stop',
  severity: 'alert',
  title: i18n.t('guidance.stopAddingLoad', { defaultValue: 'Stop adding load' }),
  message: i18n.t('guidance.stopAddingLoadMessage', {
    defaultValue:
      'Recent sets are too close to failure. Keep the next set conservative or end this exercise.',
  }),
  adjustmentPercent: -7.5,
});

const buildReduceGuidance = (adjustmentPercent: number): SetLoadGuidance => ({
  action: 'reduce',
  severity: 'warning',
  title: i18n.t('guidance.reduceNextSet', { defaultValue: 'Reduce next set' }),
  message: i18n.t('guidance.reduceNextSetMessage', {
    defaultValue: 'The last set was harder than target. Drop 2.5–5% to stay in the planned RPE zone.',
  }),
  adjustmentPercent,
});

const buildHoldGuidance = (message?: string): SetLoadGuidance => ({
  action: 'hold',
  severity: 'info',
  title: i18n.t('guidance.holdThisLoad', { defaultValue: 'Hold this load' }),
  message:
    message ??
    i18n.t('guidance.holdThisLoadMessage', {
      defaultValue: 'The last set landed near the target RPE. Keep the same weight for the next set.',
    }),
  adjustmentPercent: 0,
});

const getRepDeficit = (set: WorkoutSet): number => {
  if (typeof set.plannedReps !== 'number' || typeof set.actualReps !== 'number') {
    return 0;
  }
  return set.plannedReps - set.actualReps;
};

export const getSetLoadGuidance = (
  sets: WorkoutSet[],
  context?: SetGuidanceContext,
): SetLoadGuidance | null => {
  if (context?.hasPain === true) {
    return {
      action: 'stop',
      severity: 'alert',
      title: i18n.t('guidance.painStopTitle', { defaultValue: 'Joint discomfort flagged' }),
      message: i18n.t('guidance.painStopMessage', {
        defaultValue:
          'Pain or joint discomfort is flagged. Stop adding load, reduce weight/sets, or switch to a pain-free whitelist alternative.',
      }),
      adjustmentPercent: -10,
    };
  }

  const completedWorking = sets
    .filter((set) => set.completed && !set.isWarmup)
    .sort((a, b) => a.setNumber - b.setNumber);

  if (completedWorking.length === 0) {
    return null;
  }

  // Always check rep deficit on the LATEST completed working set FIRST — even if
  // actualRpe was not logged — so an earlier light set's RPE can never override a recent miss.
  const latestWorking = completedWorking[completedWorking.length - 1];
  const latestRepDeficit = getRepDeficit(latestWorking);
  const latestZeroReps =
    typeof latestWorking.plannedReps === 'number' &&
    latestWorking.plannedReps >= 1 &&
    latestWorking.actualReps === 0;

  if (latestRepDeficit >= 2 || latestZeroReps) {
    return buildStopGuidance();
  }

  const evidence = evaluatePerformanceEvidence(context?.performanceEvidence);
  const completedWithRpe = completedWorking.filter((set) => typeof set.actualRpe === 'number');

  if (completedWithRpe.length === 0) {
    if (latestRepDeficit === 1) {
      return buildReduceGuidance(-5);
    }

    if (evidence) {
      const shouldReduce =
        evidence.hasSevereVelocityLoss ||
        (evidence.hasModerateVelocityLoss && evidence.techniqueCues.hasAnyTechniqueIssue);
      return buildEvidenceGuidance(evidence, shouldReduce ? 'reduce' : 'hold');
    }

    return null;
  }

  // If the latest completed working set missed 1 rep without logging RPE, reduce immediately
  // rather than falling back to an earlier set's RPE.
  if (typeof latestWorking.actualRpe !== 'number' && latestRepDeficit === 1) {
    return buildReduceGuidance(-5);
  }

  const last = completedWithRpe[completedWithRpe.length - 1];
  const targetRpe = last.plannedRpe ?? getPhaseDefaultTargetRpe(context?.currentPhase);
  const repDeficit = getRepDeficit(last);
  const isAccessory = context?.exerciseRole === 'accessory';
  const isPeakOrTestSingle =
    (context?.currentPhase === 'peak' || context?.currentPhase === 'test') &&
    (last.plannedReps ?? last.actualReps ?? 0) <= 1;

  const lastTwo = completedWithRpe.slice(-2);
  const twoHardSets =
    lastTwo.length === 2 &&
    lastTwo.every((set) => {
      const t = set.plannedRpe ?? getPhaseDefaultTargetRpe(context?.currentPhase);
      return t != null && typeof set.actualRpe === 'number' && set.actualRpe >= t + 1;
    });

  // STOP (alert, -7.5)
  const missedTwoOrZero =
    repDeficit >= 2 ||
    (typeof last.plannedReps === 'number' && last.plannedReps >= 1 && last.actualReps === 0);
  const twoHardSetsTrigger =
    (!isAccessory && twoHardSets) ||
    (isAccessory && twoHardSets && (repDeficit >= 1 || (last.actualRpe ?? 0) >= 10));
  const nonPeakHighRpeTrigger = !isAccessory && !isPeakOrTestSingle && (last.actualRpe ?? 0) >= 9.5;
  const peakSingleTrigger =
    !isAccessory &&
    isPeakOrTestSingle &&
    targetRpe != null &&
    (last.actualRpe ?? 0) >= Math.max(9.5, targetRpe + 1);

  if (missedTwoOrZero || twoHardSetsTrigger || nonPeakHighRpeTrigger || peakSingleTrigger) {
    return buildStopGuidance();
  }

  // REDUCE (warning)
  if (repDeficit === 1 || latestRepDeficit === 1) {
    return buildReduceGuidance(-5);
  }

  const actualRpe = last.actualRpe!;
  if (targetRpe != null && actualRpe - targetRpe >= 1.5) {
    return buildReduceGuidance(-5);
  }

  if (targetRpe != null && actualRpe - targetRpe >= 1.0) {
    if (isAccessory && last.plannedRpe == null && actualRpe <= 9.5) {
      if (evidence?.hasSevereVelocityLoss) {
        return buildEvidenceGuidance(evidence, 'reduce');
      }
      return buildHoldGuidance();
    }
    return buildReduceGuidance(-3.5);
  }

  // Velocity / technique override before any ADD or plain HOLD:
  // severe VL (>= 30%) or combined moderate VL + technique flag -> reduce (-5%);
  // moderate VL (>= 25%) or technique flag -> block aggressive ADD and hold with cue.
  if (evidence) {
    const shouldReduce =
      evidence.hasSevereVelocityLoss ||
      (evidence.hasModerateVelocityLoss && evidence.techniqueCues.hasAnyTechniqueIssue);
    return buildEvidenceGuidance(evidence, shouldReduce ? 'reduce' : 'hold');
  }

  // If the latest completed set did not log RPE (while an earlier set did), avoid
  // suggesting an aggressive ADD solely from stale RPE.
  if (typeof latestWorking.actualRpe !== 'number') {
    return buildHoldGuidance();
  }

  // ADD (info)
  if (targetRpe != null && targetRpe - actualRpe >= 1.0) {
    if (context?.currentPhase === 'deload') {
      return buildHoldGuidance(
        i18n.t('guidance.deloadHoldMessage', {
          defaultValue:
            'Deload phase: conserve recovery and keep weight steady instead of adding load.',
        }),
      );
    }

    const adjustmentPercent = !isAccessory && targetRpe - actualRpe >= 1.5 ? 3.5 : 2.5;
    const message = isAccessory
      ? i18n.t('guidance.addAccessoryLoadMessage', {
          defaultValue:
            'The last set was easier than target. Use rep-first double progression before adding 2.5% load if technique felt solid.',
        })
      : i18n.t('guidance.addALittleWeightMessage', {
          defaultValue: 'The last set was easier than target. Add 2.5–5% if technique felt solid.',
        });

    return {
      action: 'add',
      severity: 'info',
      title: i18n.t('guidance.addALittleWeight', { defaultValue: 'Add a little weight' }),
      message,
      adjustmentPercent,
    };
  }

  // HOLD (info, 0)
  return buildHoldGuidance();
};
