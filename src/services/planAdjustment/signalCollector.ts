import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type { CurrentCycle, CyclePhase } from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import calculateE1rm, {
  calculateE1rmRpe,
  roundToPlateIncrement,
  STANDARD_BARBELL_INCREMENT,
} from '@/src/lib/e1rm';
import {
  computeMuscleRecovery,
  type MuscleSetLogEntry,
} from '@/src/lib/muscleRecovery';
import { getMaxByLiftType } from '@/src/repositories/maxRepository';
import { getProfile } from '@/src/repositories/profileRepository';
import { getCurrentCycle, getProgramWeeks } from '@/src/repositories/programRepository';
import { normalizePercent } from '@/src/services/programInstantiation/normalizePercent';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';

import type {
  AdjustmentLiftFamily,
  AnalyzeFatigueSignalsInput,
  BigThreeLift,
  CompletedSessionMetaInput,
  CompletedSessionSetInput,
  LiftFamilySignal,
  MacroTmRecommendation,
  NextWeekCalibrationMode,
  PlanAdjustmentOptions,
  PlanAdjustmentSignals,
  ProjectedMuscleFatigue,
  ReadinessLevel,
} from './types';

const LIFT_FAMILIES: readonly AdjustmentLiftFamily[] = [
  'squat',
  'bench',
  'deadlift',
  'accessory',
];

const BIG_THREE_LIFTS: readonly BigThreeLift[] = ['squat', 'bench', 'deadlift'];

const PAIN_MARKER_RE = /\[PAIN\]/i;

const LIFT_LABELS_ZH: Record<BigThreeLift, string> = {
  squat: '深蹲',
  bench: '卧推',
  deadlift: '硬拉',
};

const LIFT_LABELS_EN: Record<BigThreeLift, string> = {
  squat: 'Squat',
  bench: 'Bench',
  deadlift: 'Deadlift',
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const round1 = (value: number): number => Math.round(value * 10) / 10;

const round2 = (value: number): number => Math.round(value * 100) / 100;

export const normalizeAdjustmentLiftFamily = (
  raw: string | null | undefined,
): AdjustmentLiftFamily => {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'squat') return 'squat';
  if (key === 'bench') return 'bench';
  if (key === 'deadlift') return 'deadlift';
  return 'accessory';
};

export const addDaysLocal = (dateStr: string, days: number): string => {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
};

const diffLocalDays = (fromDate: string, toDate: string): number => {
  const a = parseLocalDate(fromDate).getTime();
  const b = parseLocalDate(toDate).getTime();
  return Math.round((b - a) / 86_400_000);
};

const localDateToNoonMs = (dateStr: string): number => {
  const d = parseLocalDate(dateStr);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0).getTime();
};

const hasPainMarker = (text?: string | null): boolean =>
  typeof text === 'string' && PAIN_MARKER_RE.test(text);

const inferLiftFamiliesFromNote = (text: string): AdjustmentLiftFamily[] => {
  const lower = text.toLowerCase();
  const matches: AdjustmentLiftFamily[] = [];
  if (lower.includes('squat') || text.includes('深蹲')) matches.push('squat');
  if (lower.includes('bench') || text.includes('卧推')) matches.push('bench');
  if (lower.includes('deadlift') || text.includes('硬拉')) matches.push('deadlift');
  return matches;
};

const computeSetE1rm = (
  weight?: number | null,
  reps?: number | null,
  rpe?: number | null,
): number | null => {
  if (
    typeof weight !== 'number' ||
    !Number.isFinite(weight) ||
    weight <= 0 ||
    typeof reps !== 'number' ||
    !Number.isFinite(reps) ||
    reps <= 0
  ) {
    return null;
  }

  const raw =
    typeof rpe === 'number' && Number.isFinite(rpe) && rpe >= 6 && rpe <= 10
      ? calculateE1rmRpe(weight, reps, rpe)
      : calculateE1rm(weight, reps);

  return Number.isFinite(raw) && raw > 0 ? round1(raw) : null;
};

const createEmptyLiftSignal = (liftFamily: AdjustmentLiftFamily): LiftFamilySignal => ({
  liftFamily,
  completedSetCount: 0,
  avgRpe: null,
  avgRpeDeviation: null,
  missedRepSetCount: 0,
  hasPain: false,
  painNotes: [],
  sessionCount: 0,
  latestTopE1rm: null,
  baselineE1rm: null,
  e1rmTrendPct: null,
});

interface SignalAccumulator {
  completedSetCount: number;
  rpeSum: number;
  rpeCount: number;
  rpeDevSum: number;
  rpeDevCount: number;
  missedRepSetCount: number;
  painNotes: Set<string>;
  sessionIds: Set<string>;
  sessionTopE1rm: Map<string, { date: string; startedAt: string; topE1rm: number }>;
}

const createSignalAccumulator = (): SignalAccumulator => ({
  completedSetCount: 0,
  rpeSum: 0,
  rpeCount: 0,
  rpeDevSum: 0,
  rpeDevCount: 0,
  missedRepSetCount: 0,
  painNotes: new Set<string>(),
  sessionIds: new Set<string>(),
  sessionTopE1rm: new Map(),
});

const accumulateSetIntoSignal = (
  acc: SignalAccumulator,
  s: CompletedSessionSetInput,
  sessionHasSpecificPain: Set<string>,
): void => {
  acc.completedSetCount += 1;
  acc.sessionIds.add(s.sessionId);

  if (typeof s.actualRpe === 'number' && Number.isFinite(s.actualRpe)) {
    acc.rpeSum += s.actualRpe;
    acc.rpeCount += 1;
    if (typeof s.plannedRpe === 'number' && Number.isFinite(s.plannedRpe)) {
      acc.rpeDevSum += s.actualRpe - s.plannedRpe;
      acc.rpeDevCount += 1;
    }
  }

  if (
    typeof s.actualReps === 'number' &&
    Number.isFinite(s.actualReps) &&
    typeof s.plannedReps === 'number' &&
    Number.isFinite(s.plannedReps) &&
    s.actualReps < s.plannedReps
  ) {
    acc.missedRepSetCount += 1;
  }

  if (hasPainMarker(s.setNotes)) {
    acc.painNotes.add(s.setNotes!.trim());
    sessionHasSpecificPain.add(s.sessionId);
  }
  if (hasPainMarker(s.exerciseNotes)) {
    acc.painNotes.add(s.exerciseNotes!.trim());
    sessionHasSpecificPain.add(s.sessionId);
  }

  const e1rm = computeSetE1rm(s.actualWeight, s.actualReps, s.actualRpe);
  if (e1rm !== null) {
    const existing = acc.sessionTopE1rm.get(s.sessionId);
    if (!existing || e1rm > existing.topE1rm) {
      acc.sessionTopE1rm.set(s.sessionId, {
        date: s.date,
        startedAt: s.startedAt,
        topE1rm: e1rm,
      });
    }
  }
};

const finalizeSignalAccumulator = (
  liftFamily: AdjustmentLiftFamily,
  acc: SignalAccumulator,
): LiftFamilySignal => {
  const orderedSessions = Array.from(acc.sessionTopE1rm.values()).sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    return a.startedAt.localeCompare(b.startedAt);
  });

  const latestTopE1rm =
    orderedSessions.length > 0 ? orderedSessions[orderedSessions.length - 1].topE1rm : null;

  let baselineE1rm: number | null = null;
  let e1rmTrendPct: number | null = null;
  if (orderedSessions.length >= 2 && latestTopE1rm !== null) {
    const splitIdx = Math.max(1, Math.floor(orderedSessions.length / 2));
    const baselineSlice = orderedSessions.slice(0, splitIdx);
    const avgBaseline =
      baselineSlice.reduce((sum, entry) => sum + entry.topE1rm, 0) / baselineSlice.length;
    if (avgBaseline > 0) {
      baselineE1rm = round1(avgBaseline);
      e1rmTrendPct = round1(((latestTopE1rm - avgBaseline) / avgBaseline) * 100);
    }
  }

  return {
    liftFamily,
    completedSetCount: acc.completedSetCount,
    avgRpe: acc.rpeCount > 0 ? round2(acc.rpeSum / acc.rpeCount) : null,
    avgRpeDeviation: acc.rpeDevCount > 0 ? round2(acc.rpeDevSum / acc.rpeDevCount) : null,
    missedRepSetCount: acc.missedRepSetCount,
    hasPain: acc.painNotes.size > 0,
    painNotes: Array.from(acc.painNotes),
    sessionCount: acc.sessionIds.size,
    latestTopE1rm,
    baselineE1rm,
    e1rmTrendPct,
  };
};

const buildAccessoryExerciseSignals = (
  sets: CompletedSessionSetInput[],
  sessions: CompletedSessionMetaInput[] = [],
): Record<string, LiftFamilySignal> | undefined => {
  const hasExerciseIds = sets.some(
    (s) => typeof s.exerciseId === 'string' && s.exerciseId.length > 0,
  );
  if (!hasExerciseIds) {
    return undefined;
  }

  const accByExerciseId = new Map<string, SignalAccumulator>();
  const sessionAccessoryIds = new Map<string, Set<string>>();
  const sessionHasSpecificPain = new Set<string>();

  for (const s of sets) {
    if (normalizeAdjustmentLiftFamily(s.liftFamily) !== 'accessory') continue;
    const exerciseId = s.exerciseId?.trim();
    if (!exerciseId) continue;

    let acc = accByExerciseId.get(exerciseId);
    if (!acc) {
      acc = createSignalAccumulator();
      accByExerciseId.set(exerciseId, acc);
    }
    accumulateSetIntoSignal(acc, s, sessionHasSpecificPain);

    let exSet = sessionAccessoryIds.get(s.sessionId);
    if (!exSet) {
      exSet = new Set();
      sessionAccessoryIds.set(s.sessionId, exSet);
    }
    exSet.add(exerciseId);
  }

  // Only propagate unattributed session-level [PAIN] to accessories trained in that exact session
  const seenSessionNotes = new Set<string>();
  const allSessionsMeta: Array<{ sessionId: string; notes?: string | null }> = [
    ...sessions.map((item) => ({ sessionId: item.sessionId, notes: item.notes })),
    ...sets.map((item) => ({ sessionId: item.sessionId, notes: item.sessionNotes })),
  ];
  for (const item of allSessionsMeta) {
    if (!hasPainMarker(item.notes)) continue;
    const trimmed = item.notes!.trim();
    const dedupKey = `${item.sessionId}::${trimmed}`;
    if (seenSessionNotes.has(dedupKey)) continue;
    seenSessionNotes.add(dedupKey);

    const inferred = inferLiftFamiliesFromNote(trimmed);
    if (inferred.length === 0 && !sessionHasSpecificPain.has(item.sessionId)) {
      const exIds = sessionAccessoryIds.get(item.sessionId);
      if (exIds) {
        for (const exId of exIds) {
          accByExerciseId.get(exId)?.painNotes.add(trimmed);
        }
      }
    }
  }

  const byExercise: Record<string, LiftFamilySignal> = {};
  for (const [exerciseId, acc] of accByExerciseId.entries()) {
    byExercise[exerciseId] = finalizeSignalAccumulator('accessory', acc);
  }
  return byExercise;
};

const buildLiftFamilySignals = (
  sets: CompletedSessionSetInput[],
  sessions: CompletedSessionMetaInput[] = [],
): Record<AdjustmentLiftFamily, LiftFamilySignal> => {
  const result: Record<AdjustmentLiftFamily, LiftFamilySignal> = {
    squat: createEmptyLiftSignal('squat'),
    bench: createEmptyLiftSignal('bench'),
    deadlift: createEmptyLiftSignal('deadlift'),
    accessory: createEmptyLiftSignal('accessory'),
  };

  const accByFamily = new Map<AdjustmentLiftFamily, SignalAccumulator>();
  for (const family of LIFT_FAMILIES) {
    accByFamily.set(family, createSignalAccumulator());
  }

  const sessionFamilies = new Map<string, Set<AdjustmentLiftFamily>>();
  const sessionHasSpecificPain = new Set<string>();

  for (const s of sets) {
    const family = normalizeAdjustmentLiftFamily(s.liftFamily);
    const acc = accByFamily.get(family)!;

    accumulateSetIntoSignal(acc, s, sessionHasSpecificPain);

    let famSet = sessionFamilies.get(s.sessionId);
    if (!famSet) {
      famSet = new Set();
      sessionFamilies.set(s.sessionId, famSet);
    }
    famSet.add(family);
  }

  // Propagate session-level [PAIN] notes if present
  const seenSessionNotes = new Set<string>();
  const allSessionsMeta: Array<{ sessionId: string; notes?: string | null }> = [
    ...sessions.map((item) => ({ sessionId: item.sessionId, notes: item.notes })),
    ...sets.map((item) => ({ sessionId: item.sessionId, notes: item.sessionNotes })),
  ];

  for (const item of allSessionsMeta) {
    if (!hasPainMarker(item.notes)) continue;
    const trimmed = item.notes!.trim();
    const dedupKey = `${item.sessionId}::${trimmed}`;
    if (seenSessionNotes.has(dedupKey)) continue;
    seenSessionNotes.add(dedupKey);

    const inferred = inferLiftFamiliesFromNote(trimmed);
    if (inferred.length > 0) {
      for (const fam of inferred) {
        accByFamily.get(fam)!.painNotes.add(trimmed);
      }
    } else if (!sessionHasSpecificPain.has(item.sessionId)) {
      const trainedFamilies = sessionFamilies.get(item.sessionId);
      if (trainedFamilies) {
        for (const fam of trainedFamilies) {
          accByFamily.get(fam)!.painNotes.add(trimmed);
        }
      }
    }
  }

  for (const family of LIFT_FAMILIES) {
    result[family] = finalizeSignalAccumulator(family, accByFamily.get(family)!);
  }

  return result;
};

const computeConsecutiveHighFatigueWeeks = (
  sets: CompletedSessionSetInput[],
  referenceDate: string,
): number => {
  if (sets.length === 0) return 0;

  interface Bucket {
    rpeSum: number;
    rpeCount: number;
    rpeDevSum: number;
    rpeDevCount: number;
    missedReps: number;
    hasPain: boolean;
    setCount: number;
  }

  const buckets = new Map<number, Bucket>();
  for (const s of sets) {
    let diff: number;
    try {
      diff = diffLocalDays(s.date, referenceDate);
    } catch {
      continue;
    }
    if (diff < 0 || diff >= 28) continue;
    const bucketIdx = Math.floor(diff / 7); // 0 = most recent 7d, 1 = 7..13d ago, etc.
    let bucket = buckets.get(bucketIdx);
    if (!bucket) {
      bucket = {
        rpeSum: 0,
        rpeCount: 0,
        rpeDevSum: 0,
        rpeDevCount: 0,
        missedReps: 0,
        hasPain: false,
        setCount: 0,
      };
      buckets.set(bucketIdx, bucket);
    }
    bucket.setCount += 1;
    if (typeof s.actualRpe === 'number' && Number.isFinite(s.actualRpe)) {
      bucket.rpeSum += s.actualRpe;
      bucket.rpeCount += 1;
      if (typeof s.plannedRpe === 'number' && Number.isFinite(s.plannedRpe)) {
        bucket.rpeDevSum += s.actualRpe - s.plannedRpe;
        bucket.rpeDevCount += 1;
      }
    }
    if (
      typeof s.actualReps === 'number' &&
      typeof s.plannedReps === 'number' &&
      s.actualReps < s.plannedReps
    ) {
      bucket.missedReps += 1;
    }
    if (hasPainMarker(s.setNotes) || hasPainMarker(s.exerciseNotes) || hasPainMarker(s.sessionNotes)) {
      bucket.hasPain = true;
    }
  }

  const isHighFatigue = (b: Bucket | undefined): boolean => {
    if (!b || b.setCount === 0) return false;
    const avgRpe = b.rpeCount > 0 ? b.rpeSum / b.rpeCount : null;
    const avgDev = b.rpeDevCount > 0 ? b.rpeDevSum / b.rpeDevCount : null;
    return (
      b.hasPain ||
      b.missedReps >= 2 ||
      (avgDev !== null && avgDev >= 1.0) ||
      (avgRpe !== null && avgRpe >= 9.0)
    );
  };

  let consecutive = 0;
  for (let idx = 0; idx < 4; idx += 1) {
    if (isHighFatigue(buckets.get(idx))) {
      consecutive += 1;
    } else {
      break;
    }
  }
  return consecutive;
};

const buildMacroRecommendations = (
  macroByLift: Record<BigThreeLift, LiftFamilySignal>,
  currentMaxes: Partial<Record<BigThreeLift, number>>,
  plateIncrementKg = STANDARD_BARBELL_INCREMENT,
  benchIncrementKg = STANDARD_BARBELL_INCREMENT,
): MacroTmRecommendation[] => {
  return BIG_THREE_LIFTS.map((liftType) => {
    const rawCurrent = currentMaxes[liftType];
    const currentTm =
      typeof rawCurrent === 'number' && Number.isFinite(rawCurrent) && rawCurrent > 0
        ? round1(rawCurrent)
        : 0;
    const stats = macroByLift[liftType];
    const increment =
      liftType === 'bench' && benchIncrementKg > 0
        ? benchIncrementKg
        : plateIncrementKg > 0
          ? plateIncrementKg
          : STANDARD_BARBELL_INCREMENT;

    const rpeTriggered =
      stats.avgRpeDeviation !== null && Math.abs(stats.avgRpeDeviation) >= 1.0;
    const trendTriggered =
      stats.e1rmTrendPct !== null && Math.abs(stats.e1rmTrendPct) >= 4.0;
    const hasSustainedDrift =
      currentTm > 0 && stats.sessionCount >= 2 && (rpeTriggered || trendTriggered);

    if (!hasSustainedDrift) {
      return {
        liftType,
        currentTm,
        recommendedTm: currentTm,
        deltaKg: 0,
        deltaPct: 0,
        sessionCount28d: stats.sessionCount,
        avgRpeDeviation28d: stats.avgRpeDeviation,
        e1rmTrendPct28d: stats.e1rmTrendPct,
        shouldAdjust: false,
        reasonZh:
          currentTm <= 0
            ? `${LIFT_LABELS_ZH[liftType]}暂无训练最大值基线`
            : `${LIFT_LABELS_ZH[liftType]}近 28 天强度表现稳定，暂无需重算 TM`,
        reasonEn:
          currentTm <= 0
            ? `${LIFT_LABELS_EN[liftType]} has no baseline training max`
            : `${LIFT_LABELS_EN[liftType]} intensity tracking is stable over 28d; no TM change needed`,
      };
    }

    const rpeSuggestedPct =
      rpeTriggered && stats.avgRpeDeviation !== null ? -stats.avgRpeDeviation * 3.0 : null;
    const trendSuggestedPct =
      trendTriggered && stats.e1rmTrendPct !== null ? stats.e1rmTrendPct * 0.5 : null;

    let rawPct = 0;
    if (rpeSuggestedPct !== null && trendSuggestedPct !== null) {
      if (Math.sign(rpeSuggestedPct) === Math.sign(trendSuggestedPct)) {
        rawPct = (rpeSuggestedPct + trendSuggestedPct) / 2;
      } else if (rpeSuggestedPct < 0) {
        // Favor safety when RPE overshoots despite e1RM noise
        rawPct = rpeSuggestedPct;
      } else {
        rawPct = (rpeSuggestedPct + trendSuggestedPct) / 2;
      }
    } else if (rpeSuggestedPct !== null) {
      rawPct = rpeSuggestedPct;
    } else if (trendSuggestedPct !== null) {
      rawPct = trendSuggestedPct;
    }

    // Never recommend an upward TM bump if pain or repeated missed reps occurred
    if ((stats.hasPain || stats.missedRepSetCount >= 2) && rawPct > 0) {
      rawPct = 0;
    }

    const clampedPct = clamp(rawPct, -10, 5);
    let recommendedTm = roundToPlateIncrement(currentTm * (1 + clampedPct / 100), increment);

    if (recommendedTm === currentTm && Math.abs(clampedPct) >= 2.0) {
      const nudge = clampedPct > 0 ? increment : -increment;
      const nudged = roundToPlateIncrement(currentTm + nudge, increment);
      const nudgedPct = ((nudged - currentTm) / currentTm) * 100;
      if (nudged > 0 && nudgedPct >= -10 && nudgedPct <= 5) {
        recommendedTm = nudged;
      }
    }

    // Enforce strict [-10%, +5%] bounds even after plate rounding
    const minAllowed = roundToPlateIncrement(currentTm * 0.9, increment);
    const maxAllowed = roundToPlateIncrement(currentTm * 1.05, increment);
    recommendedTm = clamp(recommendedTm, minAllowed > 0 ? minAllowed : increment, maxAllowed);

    const deltaKg = round1(recommendedTm - currentTm);
    const deltaPct = currentTm > 0 ? round1((deltaKg / currentTm) * 100) : 0;
    const shouldAdjust = Math.abs(deltaKg) >= 0.1;

    const detailsZh: string[] = [];
    const detailsEn: string[] = [];
    if (stats.avgRpeDeviation !== null && rpeTriggered) {
      const sign = stats.avgRpeDeviation > 0 ? '+' : '';
      detailsZh.push(`RPE 偏差 ${sign}${stats.avgRpeDeviation.toFixed(1)}`);
      detailsEn.push(`RPE drift ${sign}${stats.avgRpeDeviation.toFixed(1)}`);
    }
    if (stats.e1rmTrendPct !== null && trendTriggered) {
      const sign = stats.e1rmTrendPct > 0 ? '+' : '';
      detailsZh.push(`e1RM 趋势 ${sign}${stats.e1rmTrendPct.toFixed(1)}%`);
      detailsEn.push(`e1RM trend ${sign}${stats.e1rmTrendPct.toFixed(1)}%`);
    }

    const directionZh = deltaKg < 0 ? '下调' : '上调';
    const directionEn = deltaKg < 0 ? 'lower' : 'raise';

    return {
      liftType,
      currentTm,
      recommendedTm,
      deltaKg,
      deltaPct,
      sessionCount28d: stats.sessionCount,
      avgRpeDeviation28d: stats.avgRpeDeviation,
      e1rmTrendPct28d: stats.e1rmTrendPct,
      shouldAdjust,
      reasonZh: shouldAdjust
        ? `${LIFT_LABELS_ZH[liftType]}近 28 天（${stats.sessionCount} 练，${detailsZh.join('，')}），建议${directionZh} TM 至 ${recommendedTm}kg（${deltaKg > 0 ? '+' : ''}${deltaKg}kg）`
        : `${LIFT_LABELS_ZH[liftType]}近 28 天波动在配重片步长内，暂保持 ${currentTm}kg`,
      reasonEn: shouldAdjust
        ? `${LIFT_LABELS_EN[liftType]} 28d drift (${stats.sessionCount} sessions, ${detailsEn.join(', ')}) suggests ${directionEn} TM to ${recommendedTm}kg (${deltaKg > 0 ? '+' : ''}${deltaKg}kg)`
        : `${LIFT_LABELS_EN[liftType]} 28d drift is within plate rounding; keep ${currentTm}kg`,
    };
  });
};

export const analyzeFatigueSignals = (
  input: AnalyzeFatigueSignalsInput,
): PlanAdjustmentSignals => {
  const byLiftFamily = buildLiftFamilySignals(input.recentSets, input.recentSessions);
  const byAccessoryExerciseId = buildAccessoryExerciseSignals(
    input.recentSets,
    input.recentSessions,
  );
  const macroAllFamilies = buildLiftFamilySignals(input.macroSets);
  const macroByLift: Record<BigThreeLift, LiftFamilySignal> = {
    squat: macroAllFamilies.squat,
    bench: macroAllFamilies.bench,
    deadlift: macroAllFamilies.deadlift,
  };

  // Recent completion rate normalized to 0..1
  const completionRates: number[] = [];
  for (const session of input.recentSessions) {
    if (typeof session.completionRate === 'number' && Number.isFinite(session.completionRate)) {
      const normalized =
        session.completionRate > 1 ? session.completionRate / 100 : session.completionRate;
      completionRates.push(clamp(normalized, 0, 1));
    }
  }
  const recentCompletionRate =
    completionRates.length > 0
      ? round2(completionRates.reduce((acc, v) => acc + v, 0) / completionRates.length)
      : 1;

  // Overall recent RPE & RPE deviation
  let overallRpeSum = 0;
  let overallRpeCount = 0;
  let overallDevSum = 0;
  let overallDevCount = 0;
  for (const s of input.recentSets) {
    if (typeof s.actualRpe === 'number' && Number.isFinite(s.actualRpe)) {
      overallRpeSum += s.actualRpe;
      overallRpeCount += 1;
      if (typeof s.plannedRpe === 'number' && Number.isFinite(s.plannedRpe)) {
        overallDevSum += s.actualRpe - s.plannedRpe;
        overallDevCount += 1;
      }
    }
  }
  const overallAvgRpe = overallRpeCount > 0 ? round2(overallRpeSum / overallRpeCount) : null;
  const overallAvgRpeDeviation =
    overallDevCount > 0 ? round2(overallDevSum / overallDevCount) : null;

  // Last deload weeks ago from program_weeks before currentWeek with phase === 'deload'
  let lastDeloadWeekNumber: number | null = null;
  for (const week of input.programWeeks) {
    if (week.weekNumber < input.currentWeek && week.phase === 'deload') {
      if (lastDeloadWeekNumber === null || week.weekNumber > lastDeloadWeekNumber) {
        lastDeloadWeekNumber = week.weekNumber;
      }
    }
  }
  const lastDeloadWeeksAgo =
    lastDeloadWeekNumber !== null ? input.currentWeek - lastDeloadWeekNumber : null;

  // Consecutive high fatigue weeks (up to 4 weeks)
  const consecutiveHighFatigueWeeks = computeConsecutiveHighFatigueWeeks(
    input.macroSets.length > 0 ? input.macroSets : input.recentSets,
    input.referenceDate,
  );

  // Pain notes aggregated across families and recent sessions
  const painNotesSet = new Set<string>();
  for (const family of LIFT_FAMILIES) {
    for (const note of byLiftFamily[family].painNotes) {
      painNotesSet.add(note);
    }
  }
  for (const session of input.recentSessions) {
    if (hasPainMarker(session.notes)) {
      painNotesSet.add(session.notes!.trim());
    }
  }
  const painNotes = Array.from(painNotesSet);
  const hasAnyPain = painNotes.length > 0;

  // Projected muscle recovery for upcoming scheduled dates within 7 days of referenceDate
  const muscleRecoveryByDate: Record<string, ProjectedMuscleFatigue> = {};
  const uniqueDates = Array.from(new Set(input.upcomingScheduledDates)).sort();
  for (const dateStr of uniqueDates) {
    if (!dateStr) continue;
    let deltaDays: number;
    try {
      deltaDays = diffLocalDays(input.referenceDate, dateStr);
    } catch {
      continue;
    }
    if (deltaDays < 0 || deltaDays > 7) continue;

    const targetNoonMs = localDateToNoonMs(dateStr);
    const entries = computeMuscleRecovery(input.muscleEntries7d, targetNoonMs);
    const byMuscle: Record<string, number> = {};
    const fatiguedMuscles: string[] = [];
    let lowestRecoveryPct = 100;
    for (const entry of entries) {
      byMuscle[entry.muscleGroup] = entry.recoveryPct;
      if (entry.recoveryPct < lowestRecoveryPct) {
        lowestRecoveryPct = entry.recoveryPct;
      }
      if (entry.recoveryPct < 55) {
        fatiguedMuscles.push(entry.muscleGroup);
      }
    }

    muscleRecoveryByDate[dateStr] = {
      date: dateStr,
      entries,
      byMuscle,
      fatiguedMuscles,
      lowestRecoveryPct,
    };
  }

  // Macro TM recommendations
  const macroRecommendations = buildMacroRecommendations(
    macroByLift,
    input.currentMaxes,
    input.plateIncrementKg,
    input.benchIncrementKg,
  );

  // Aggregate fatigue indicators for readiness classification
  const totalMissedReps = LIFT_FAMILIES.reduce(
    (sum, fam) => sum + byLiftFamily[fam].missedRepSetCount,
    0,
  );

  let maxFamilyRpeDeviation: number | null = null;
  let minFamilyRpeDeviation: number | null = null;
  for (const fam of LIFT_FAMILIES) {
    const dev = byLiftFamily[fam].avgRpeDeviation;
    if (dev !== null) {
      if (maxFamilyRpeDeviation === null || dev > maxFamilyRpeDeviation) {
        maxFamilyRpeDeviation = dev;
      }
      if (minFamilyRpeDeviation === null || dev < minFamilyRpeDeviation) {
        minFamilyRpeDeviation = dev;
      }
    }
  }

  const anyFatiguedUpcomingMuscle = Object.values(muscleRecoveryByDate).some(
    (proj) => proj.fatiguedMuscles.length > 0,
  );

  const analyzedSessionIds = new Set<string>([
    ...input.recentSessions.map((s) => s.sessionId),
    ...input.recentSets.map((s) => s.sessionId),
  ]);
  const analyzedSessionCount = analyzedSessionIds.size;
  const hasSufficientData = analyzedSessionCount > 0 || input.recentSets.length > 0;

  // Readiness classification
  let readinessLevel: ReadinessLevel = 'green';
  const isRed =
    hasAnyPain ||
    totalMissedReps >= 2 ||
    (totalMissedReps >= 1 && maxFamilyRpeDeviation !== null && maxFamilyRpeDeviation >= 1.5) ||
    (overallAvgRpeDeviation !== null && overallAvgRpeDeviation >= 2.0) ||
    (maxFamilyRpeDeviation !== null && maxFamilyRpeDeviation >= 2.0) ||
    consecutiveHighFatigueWeeks >= 2 ||
    (recentCompletionRate < 0.7 && input.recentSessions.length >= 2);

  const isYellow =
    !isRed &&
    (totalMissedReps >= 1 ||
      (maxFamilyRpeDeviation !== null && maxFamilyRpeDeviation >= 1.0) ||
      (overallAvgRpeDeviation !== null && overallAvgRpeDeviation >= 1.0) ||
      anyFatiguedUpcomingMuscle ||
      (input.nutritionDeficitActive && overallAvgRpe !== null && overallAvgRpe >= 8.5));

  const isFresh =
    !isRed &&
    !isYellow &&
    analyzedSessionCount >= 1 &&
    !input.nutritionDeficitActive &&
    ((overallAvgRpeDeviation !== null && overallAvgRpeDeviation <= -1.5) ||
      (minFamilyRpeDeviation !== null && minFamilyRpeDeviation <= -1.5));

  if (isRed) {
    readinessLevel = 'red';
  } else if (isYellow) {
    readinessLevel = 'yellow';
  } else if (!hasSufficientData) {
    readinessLevel = 'unknown';
  } else if (isFresh) {
    readinessLevel = 'fresh';
  } else {
    readinessLevel = 'green';
  }

  // Recommended next-week calibration mode
  const weeksSinceDeloadHigh =
    lastDeloadWeeksAgo !== null ? lastDeloadWeeksAgo >= 4 : input.currentWeek >= 4;
  let recommendedNextWeekMode: NextWeekCalibrationMode = 'targeted_load';
  if (
    readinessLevel === 'red' &&
    (consecutiveHighFatigueWeeks >= 2 ||
      (hasAnyPain && totalMissedReps >= 1) ||
      totalMissedReps >= 3 ||
      (weeksSinceDeloadHigh &&
        (hasAnyPain ||
          (overallAvgRpeDeviation !== null && overallAvgRpeDeviation >= 1.5) ||
          input.nutritionDeficitActive)))
  ) {
    recommendedNextWeekMode = 'early_deload';
  } else if (
    anyFatiguedUpcomingMuscle ||
    (input.nutritionDeficitActive && (readinessLevel === 'yellow' || readinessLevel === 'red')) ||
    (recentCompletionRate < 0.85 && input.recentSessions.length >= 1) ||
    totalMissedReps >= 2
  ) {
    recommendedNextWeekMode = 'volume_trim';
  }

  // Machine-readable reason codes & bilingual explanations
  const reasonCodes: string[] = [];
  const reasonsZh: string[] = [];
  const reasonsEn: string[] = [];

  if (hasAnyPain) {
    reasonCodes.push('pain_reported');
    reasonsZh.push('近期训练记录到疼痛标记 [PAIN]，建议立即降低受影响动作负荷并减少退阶容量');
    reasonsEn.push('Recent workout logged a [PAIN] marker; reduce affected lift load and trim back-off volume');
  }
  if (totalMissedReps > 0) {
    reasonCodes.push('missed_reps');
    reasonsZh.push(`近期有 ${totalMissedReps} 组未完成目标次数，存在明显力竭或负荷偏高信号`);
    reasonsEn.push(`${totalMissedReps} working set(s) missed target reps, indicating excessive load or fatigue`);
  }
  if (maxFamilyRpeDeviation !== null && maxFamilyRpeDeviation >= 1.0) {
    reasonCodes.push('rpe_overshoot');
    reasonsZh.push(`主项实际 RPE 高于计划 +${maxFamilyRpeDeviation.toFixed(1)}，体感难度偏大`);
    reasonsEn.push(`Actual RPE overshot prescription by +${maxFamilyRpeDeviation.toFixed(1)}`);
  }
  if (consecutiveHighFatigueWeeks >= 2) {
    reasonCodes.push('consecutive_high_fatigue');
    reasonsZh.push(`已连续 ${consecutiveHighFatigueWeeks} 周处于高疲劳状态，建议考虑主动减载`);
    reasonsEn.push(`${consecutiveHighFatigueWeeks} consecutive high-fatigue weeks detected; consider proactive deload`);
  }
  if (anyFatiguedUpcomingMuscle) {
    reasonCodes.push('muscle_recovery_low');
    reasonsZh.push('未来训练日存在主肌群预计恢复度低于 55%，建议微调目标重量或容量');
    reasonsEn.push('Upcoming sessions show primary muscle recovery projected below 55%');
  }
  if (input.nutritionDeficitActive && (readinessLevel === 'yellow' || readinessLevel === 'red')) {
    reasonCodes.push('nutrition_deficit');
    reasonsZh.push('当前处于减脂热量缺口期，恢复储备偏低，优先控量保强度');
    reasonsEn.push('Active calorie deficit (cut) reduces recovery reserve; prioritize volume control');
  }
  if (recentCompletionRate < 0.85 && input.recentSessions.length >= 1) {
    reasonCodes.push('low_completion_rate');
    reasonsZh.push(`近期训练完成率 ${Math.round(recentCompletionRate * 100)}%，建议精简退阶组`);
    reasonsEn.push(`Recent completion rate is ${Math.round(recentCompletionRate * 100)}%; consider trimming back-off sets`);
  }
  if (readinessLevel === 'fresh') {
    reasonCodes.push('fresh_readiness');
    reasonsZh.push('近期实际 RPE 明显低于计划，恢复充沛，可小幅上调主项负荷');
    reasonsEn.push('Actual RPE is well below target with strong recovery; small upward load bump eligible');
  }
  if (reasonCodes.length === 0) {
    if (readinessLevel === 'unknown') {
      reasonCodes.push('insufficient_data');
      reasonsZh.push('近期尚无足够已完成训练数据，先记录 1–2 次训练后再进行动态校准');
      reasonsEn.push('No recent completed sessions logged yet; record 1–2 workouts before calibrating');
    } else {
      reasonCodes.push('on_track');
      reasonsZh.push('近期 RPE 与完成度符合计划预期，状态良好，按原计划推进即可');
      reasonsEn.push('Recent RPE and completion are on target; stay on the current plan');
    }
  }

  let headlineZh: string;
  let headlineEn: string;
  switch (readinessLevel) {
    case 'red':
      headlineZh = '高疲劳 / 疼痛预警：建议下调负荷并保护恢复';
      headlineEn = 'High Fatigue / Pain Alert: Load Reduction Recommended';
      break;
    case 'yellow':
      headlineZh = '中度疲劳信号：建议微调后续训练负荷或容量';
      headlineEn = 'Moderate Fatigue Detected: Minor Calibration Suggested';
      break;
    case 'fresh':
      headlineZh = '状态充沛：可适度小幅上调后续训练重量';
      headlineEn = 'Fresh Readiness: Small Load Progression Available';
      break;
    case 'unknown':
      headlineZh = '训练数据不足：暂按原计划执行并积累基线';
      headlineEn = 'Insufficient Data: Follow Baseline Plan Until Logged';
      break;
    case 'green':
    default:
      headlineZh = '状态稳定：训练按计划正常推进';
      headlineEn = 'Green Readiness: Training On Track';
      break;
  }

  return {
    programId: input.programId,
    cycleId: input.cycleId,
    currentWeek: input.currentWeek,
    currentDay: input.currentDay,
    currentPhase: input.currentPhase,
    referenceDate: input.referenceDate,
    analyzedSessionCount,
    hasSufficientData,
    recentCompletionRate,
    overallAvgRpe,
    overallAvgRpeDeviation,
    lastDeloadWeeksAgo,
    nutritionDeficitActive: input.nutritionDeficitActive,
    consecutiveHighFatigueWeeks,
    hasAnyPain,
    painNotes,
    byLiftFamily,
    byAccessoryExerciseId,
    macroByLift,
    muscleRecoveryByDate,
    macroRecommendations,
    readinessLevel,
    recommendedNextWeekMode,
    reasonCodes,
    headlineZh,
    headlineEn,
    reasonsZh,
    reasonsEn,
  };
};

interface SessionMetaRow {
  id: string;
  program_day_id: string | null;
  week_number: number | null;
  date: string;
  started_at: string;
  ended_at: string | null;
  completion_rate: number | null;
  notes: string | null;
}

interface SessionSetRow {
  session_id: string;
  exercise_id: string | null;
  date: string;
  started_at: string;
  week_number: number | null;
  lift_family: string | null;
  role: string | null;
  planned_reps: number | null;
  actual_reps: number | null;
  planned_rpe: number | null;
  actual_rpe: number | null;
  actual_weight: number | null;
  set_notes: string | null;
  exercise_notes: string | null;
  session_notes: string | null;
}

interface MuscleLogRow {
  date: string;
  ended_at: string | null;
  name_en: string | null;
  name_zh: string | null;
  muscle_groups: string | null;
  actual_rpe: number | null;
  actual_reps: number | null;
  actual_weight: number | null;
}

const parseMuscleGroups = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  } catch {
    return [];
  }
};

const mapSetRow = (row: SessionSetRow): CompletedSessionSetInput => ({
  sessionId: row.session_id,
  exerciseId: row.exercise_id,
  date: row.date,
  startedAt: row.started_at,
  weekNumber: row.week_number,
  liftFamily: row.lift_family ?? 'accessory',
  role: row.role,
  plannedReps: row.planned_reps,
  actualReps: row.actual_reps,
  plannedRpe: row.planned_rpe,
  actualRpe: row.actual_rpe,
  actualWeight: row.actual_weight,
  setNotes: row.set_notes,
  exerciseNotes: row.exercise_notes,
  sessionNotes: row.session_notes,
});

export const collectPlanAdjustmentSignals = async (
  db: SQLiteDatabase,
  programId: string,
  cycle?: CurrentCycle | null,
  options?: PlanAdjustmentOptions,
): Promise<PlanAdjustmentSignals> => {
  const resolvedCycle =
    cycle ??
    (await getCurrentCycle(db).then((active) =>
      active && active.programId === programId ? active : null,
    ));

  const currentWeek = resolvedCycle?.currentWeek ?? 1;
  const currentDay = resolvedCycle?.currentDay ?? 1;
  const currentPhase: CyclePhase = resolvedCycle?.currentPhase ?? 'accumulation';
  const referenceDate = options?.referenceDate ?? formatLocalDate(new Date());
  const recentWindowDays = options?.recentWindowDays ?? 14;
  const macroWindowDays = options?.macroWindowDays ?? 28;

  const recentCutoff = addDaysLocal(referenceDate, -recentWindowDays);
  const macroCutoff = addDaysLocal(referenceDate, -macroWindowDays);
  const recoveryCutoff = addDaysLocal(referenceDate, -7);
  const upcomingHorizonDate = addDaysLocal(referenceDate, 7);

  // 1. Recent completed workout sessions (program-linked or ad-hoc within 14d, plus current week of this program)
  const recentSessionRows = await db.getAllAsync<SessionMetaRow>(
    `SELECT ws.id, ws.program_day_id, pw.week_number, ws.date, ws.started_at, ws.ended_at,
            ws.completion_rate, ws.notes
     FROM workout_sessions ws
     LEFT JOIN program_days pd ON pd.id = ws.program_day_id
     LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
       AND (
         (pw.program_id = ? AND (ws.date >= ? OR pw.week_number = ?))
         OR (ws.program_day_id IS NULL AND ws.date >= ?)
       )
       AND ws.date <= ?
     ORDER BY ws.date ASC, ws.started_at ASC`,
    [programId, recentCutoff, currentWeek, recentCutoff, referenceDate],
  );

  const recentSessions: CompletedSessionMetaInput[] = recentSessionRows.map((row) => ({
    sessionId: row.id,
    programDayId: row.program_day_id,
    weekNumber: row.week_number,
    date: row.date,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    completionRate: row.completion_rate,
    notes: row.notes,
  }));

  // 2. Recent completed non-warmup sets (microcycle window)
  const recentSetRows = await db.getAllAsync<SessionSetRow>(
    `SELECT ws.id AS session_id, e.id AS exercise_id, ws.date, ws.started_at, pw.week_number,
            e.lift_family, e.role,
            wset.planned_reps, wset.actual_reps,
            wset.planned_rpe, wset.actual_rpe, wset.actual_weight,
            wset.notes AS set_notes, we.notes AS exercise_notes, ws.notes AS session_notes
     FROM workout_sets wset
     INNER JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     INNER JOIN exercises e ON e.id = we.exercise_id
     INNER JOIN workout_sessions ws ON ws.id = we.workout_session_id
     LEFT JOIN program_days pd ON pd.id = ws.program_day_id
     LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
       AND wset.completed = 1
       AND wset.is_warmup = 0
       AND (
         (pw.program_id = ? AND (ws.date >= ? OR pw.week_number = ?))
         OR (ws.program_day_id IS NULL AND ws.date >= ?)
       )
       AND ws.date <= ?
     ORDER BY ws.date ASC, ws.started_at ASC, we.order_index ASC, wset.set_number ASC`,
    [programId, recentCutoff, currentWeek, recentCutoff, referenceDate],
  );

  // 3. Macro 28-day completed non-warmup sets
  const macroSetRows = await db.getAllAsync<SessionSetRow>(
    `SELECT ws.id AS session_id, e.id AS exercise_id, ws.date, ws.started_at, pw.week_number,
            e.lift_family, e.role,
            wset.planned_reps, wset.actual_reps,
            wset.planned_rpe, wset.actual_rpe, wset.actual_weight,
            wset.notes AS set_notes, we.notes AS exercise_notes, ws.notes AS session_notes
     FROM workout_sets wset
     INNER JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     INNER JOIN exercises e ON e.id = we.exercise_id
     INNER JOIN workout_sessions ws ON ws.id = we.workout_session_id
     LEFT JOIN program_days pd ON pd.id = ws.program_day_id
     LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
       AND wset.completed = 1
       AND wset.is_warmup = 0
       AND (pw.program_id = ? OR ws.program_day_id IS NULL)
       AND ws.date >= ?
       AND ws.date <= ?
     ORDER BY ws.date ASC, ws.started_at ASC, we.order_index ASC, wset.set_number ASC`,
    [programId, macroCutoff, referenceDate],
  );

  // 4. Muscle recovery entries across all completed workouts in last 7 days
  const muscleRows = await db.getAllAsync<MuscleLogRow>(
    `SELECT ws.date, ws.ended_at, e.name_en, e.name_zh, e.muscle_groups,
            wset.actual_rpe, wset.actual_reps, wset.actual_weight
     FROM workout_sets wset
     INNER JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     INNER JOIN exercises e ON e.id = we.exercise_id
     INNER JOIN workout_sessions ws ON ws.id = we.workout_session_id
     WHERE ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
       AND wset.completed = 1
       AND wset.is_warmup = 0
       AND ws.date >= ?
       AND ws.date <= ?
     ORDER BY ws.date ASC`,
    [recoveryCutoff, referenceDate],
  );

  const muscleEntries7d: MuscleSetLogEntry[] = muscleRows.map((row) => ({
    date: row.date,
    completedAtIso: row.ended_at,
    exerciseNameEn: row.name_en ?? '',
    exerciseNameZh: row.name_zh ?? row.name_en ?? '',
    muscleGroups: parseMuscleGroups(row.muscle_groups),
    rpe: row.actual_rpe,
    reps: row.actual_reps,
    weight: row.actual_weight,
  }));

  // 5. Upcoming scheduled dates within 7 days of referenceDate
  const upcomingDateRows = await db.getAllAsync<{ scheduled_date: string }>(
    `SELECT DISTINCT pd.scheduled_date
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
     WHERE pw.program_id = ?
       AND ws.id IS NULL
       AND pd.scheduled_date IS NOT NULL
       AND pd.scheduled_date >= ?
       AND pd.scheduled_date <= ?
     ORDER BY pd.scheduled_date ASC`,
    [programId, referenceDate, upcomingHorizonDate],
  );

  // 6. Program weeks, profile nutrition goal, and training maxes
  const [programWeeks, profile, currentMaxes] = await Promise.all([
    getProgramWeeks(db, programId),
    getProfile(db),
    loadEffectiveBigThreeMaxes(db, programId, options?.plateIncrementKg, options?.benchIncrementKg),
  ]);

  return analyzeFatigueSignals({
    programId,
    cycleId: resolvedCycle?.id,
    currentWeek,
    currentDay,
    currentPhase,
    referenceDate,
    recentSessions,
    recentSets: recentSetRows.map(mapSetRow),
    macroSets: macroSetRows.map(mapSetRow),
    muscleEntries7d,
    upcomingScheduledDates: upcomingDateRows.map((r) => r.scheduled_date),
    programWeeks: programWeeks.map((w) => ({ weekNumber: w.weekNumber, phase: w.phase })),
    nutritionDeficitActive: profile?.nutritionGoal === 'cut',
    currentMaxes,
    plateIncrementKg: options?.plateIncrementKg,
    benchIncrementKg: options?.benchIncrementKg,
  });
};

interface InferredMaxRow {
  lift_family: string | null;
  base_load: number | null;
  pct: number | null;
}

const medianNumber = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const loadEffectiveBigThreeMaxes = async (
  db: SQLiteDatabase,
  programId: string,
  plateIncrementKg = STANDARD_BARBELL_INCREMENT,
  benchIncrementKg = STANDARD_BARBELL_INCREMENT,
): Promise<Partial<Record<BigThreeLift, number>>> => {
  const trainingMaxes = await getCurrentTrainingMaxes(db);
  const currentMaxes: Partial<Record<BigThreeLift, number>> = {};

  for (const lift of BIG_THREE_LIFTS) {
    const entry = trainingMaxes[lift];
    if (entry && entry.value > 0) {
      currentMaxes[lift] = entry.value;
    } else {
      const manual = await getMaxByLiftType(db, lift);
      if (manual && manual.oneRm > 0) {
        currentMaxes[lift] = manual.oneRm;
      }
    }
  }

  const missingLifts = BIG_THREE_LIFTS.filter(
    (lift) => !(currentMaxes[lift] && currentMaxes[lift]! > 0),
  );
  if (missingLifts.length === 0) {
    return currentMaxes;
  }

  // Fallback: infer baseline TM from the active program's planned percentage sets
  // (e.g., right after template instantiation when the user has not saved 1RMs in Settings yet).
  try {
    const rows = await db.getAllAsync<InferredMaxRow>(
      `SELECT
         e.lift_family AS lift_family,
         COALESCE(ps.base_target_load, ps.target_load, pe.target_load) AS base_load,
         COALESCE(ps.target_percent, pe.target_percent) AS pct
       FROM planned_sets ps
       INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
       INNER JOIN exercises e ON e.id = pe.exercise_id
       INNER JOIN program_days pd ON pd.id = pe.program_day_id
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       WHERE pw.program_id = ?
         AND LOWER(COALESCE(e.lift_family, '')) IN ('squat', 'bench', 'deadlift')
         AND COALESCE(ps.base_target_load, ps.target_load, pe.target_load) > 0
         AND COALESCE(ps.target_percent, pe.target_percent) > 0`,
      [programId],
    );

    const estimates: Record<BigThreeLift, number[]> = {
      squat: [],
      bench: [],
      deadlift: [],
    };

    for (const row of rows) {
      const family = normalizeAdjustmentLiftFamily(row.lift_family);
      if (family !== 'squat' && family !== 'bench' && family !== 'deadlift') continue;
      if (!missingLifts.includes(family)) continue;
      const load = row.base_load;
      const norm = normalizePercent(row.pct);
      if (typeof load !== 'number' || !Number.isFinite(load) || load <= 0) continue;
      if (norm.ratio == null || norm.ratio < 0.4 || norm.ratio > 1.05) continue;
      const implied = load / norm.ratio;
      if (Number.isFinite(implied) && implied >= 20 && implied <= 500) {
        estimates[family].push(implied);
      }
    }

    for (const lift of missingLifts) {
      const med = medianNumber(estimates[lift]);
      if (med !== null) {
        const step = lift === 'bench' ? benchIncrementKg : plateIncrementKg;
        currentMaxes[lift] = roundToPlateIncrement(med, step);
      }
    }
  } catch {
    // Best-effort inference; ignore if schema or data is incomplete.
  }

  return currentMaxes;
};
