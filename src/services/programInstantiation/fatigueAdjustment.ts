import type { PlannedSet } from '@/src/domain/types';
import { roundToPlateIncrement } from '@/src/lib/e1rm';

export interface AiAdjustmentPatch {
  plannedSetId: string;
  action: 'adjust_load' | 'adjust_rpe' | 'reduce_sets' | 'no_change';
  loadMultiplier?: number;
  newTargetLoad?: number;
  rpeDelta?: number;
  removeSet?: boolean;
  reason: string;
}

export interface AiAdjustmentResponse {
  adjustments: AiAdjustmentPatch[];
  summary: {
    overallReadiness: 'normal' | 'fatigued' | 'fresh';
    mainReason: string;
    setsAdjusted: number;
    averageAdjustment: number;
  };
}

interface AdjustmentContext {
  weekPhase: string;
  exerciseRole: string;
  liftFamily: string;
  isDeload: boolean;
  isTaper: boolean;
  isAccessory: boolean;
}

export interface SanitizedAdjustment {
  set: PlannedSet;
  loadMultiplier: number;
  newTargetLoad: number | undefined;
  rpeDelta: number;
  reason: string;
  removeSet?: boolean;
}

export interface SetAdjustmentContext {
  weekPhase?: string;
  exerciseRole?: string;
  liftFamily?: string;
}

export interface SanitizeAdjustmentOptions {
  contextBySetId?: Map<string, SetAdjustmentContext>;
  overallReadiness?: 'normal' | 'fatigued' | 'fresh';
  plateIncrementKg?: number;
  benchIncrementKg?: number;
}

const DEFAULT_PLATE_INCREMENT_KG = 2.5;

const getContext = (set: PlannedSet, weekPhase?: string, exerciseRole?: string, liftFamily?: string): AdjustmentContext => {
  const phase = (weekPhase ?? '').toLowerCase();
  const role = (exerciseRole ?? '').toLowerCase();
  return {
    weekPhase: phase,
    exerciseRole: role,
    liftFamily: liftFamily ?? 'unknown',
    isDeload: phase === 'deload',
    isTaper: phase === 'peak' || phase === 'test' || phase === 'deload',
    isAccessory: role === 'accessory',
  };
};

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const resolvePlateIncrement = (ctx: AdjustmentContext, options?: SanitizeAdjustmentOptions): number => {
  const isBench = (ctx.liftFamily ?? '').toLowerCase() === 'bench';

  if (isBench && isPositiveNumber(options?.benchIncrementKg)) {
    return options!.benchIncrementKg as number;
  }

  if (isPositiveNumber(options?.plateIncrementKg)) {
    return options!.plateIncrementKg as number;
  }

  return DEFAULT_PLATE_INCREMENT_KG;
};

export const sanitizeAndApplyAdjustments = (
  sets: PlannedSet[],
  patches: AiAdjustmentPatch[],
  weekPhase?: string,
  exerciseRole?: string,
  liftFamily?: string,
  options?: SanitizeAdjustmentOptions,
): SanitizedAdjustment[] => {
  const patchMap = new Map<string, AiAdjustmentPatch>();
  for (const p of patches) {
    patchMap.set(p.plannedSetId, p);
  }

  // Total sets per exercise (needed for the volume-reduction safety cap)
  const totalSetsByExercise = new Map<string, number>();
  for (const s of sets) {
    const key = s.plannedExerciseId ?? '';
    totalSetsByExercise.set(key, (totalSetsByExercise.get(key) ?? 0) + 1);
  }

  // Removed sets per exercise (tracks the safety cap)
  const removedByExercise = new Map<string, number>();

  const results: SanitizedAdjustment[] = [];

  for (const set of sets) {
    const patch = patchMap.get(set.id);
    if (!patch || patch.action === 'no_change') continue;

    const perSetContext = options?.contextBySetId?.get(set.id);
    const ctx = getContext(
      set,
      perSetContext?.weekPhase ?? weekPhase,
      perSetContext?.exerciseRole ?? exerciseRole,
      perSetContext?.liftFamily ?? liftFamily,
    );

    // Rule: deload/taper weeks — no upward adjustments
    if (ctx.isTaper && patch.loadMultiplier != null && patch.loadMultiplier > 1.0) {
      continue;
    }

    // Rule: accessories — default no adjustment unless AI explicitly reasoned
    if (ctx.isAccessory && !patch.reason.toLowerCase().includes('accessory')) {
      continue;
    }

    // Rule: reactive volume reduction (reduce_sets / removeSet)
    if (patch.action === 'reduce_sets' || patch.removeSet === true) {
      const exerciseKey = set.plannedExerciseId ?? '';
      const totalSetsForExercise = totalSetsByExercise.get(exerciseKey) ?? 0;

      // Never remove the last remaining set of an exercise
      if (totalSetsForExercise <= 1) continue;

      // Hard safety cap: never remove more than 50% of an exercise's sets
      const maxRemovable = Math.floor(totalSetsForExercise / 2);
      const removedSoFar = removedByExercise.get(exerciseKey) ?? 0;
      if (removedSoFar >= maxRemovable) continue;

      removedByExercise.set(exerciseKey, removedSoFar + 1);

      results.push({
        set,
        loadMultiplier: 1.0,
        newTargetLoad: set.targetLoad,
        rpeDelta: 0,
        removeSet: true,
        reason: patch.reason,
      });
      continue;
    }

    // Rule: RPE-only sets (no load) — only RPE adjustments are allowed
    if (set.targetLoad == null && set.baseTargetLoad == null) {
      if (patch.action === 'adjust_rpe' && patch.rpeDelta != null) {
        results.push({
          set,
          loadMultiplier: 1.0,
          newTargetLoad: undefined,
          rpeDelta: clamp(patch.rpeDelta, -0.5, 0.5),
          reason: patch.reason,
        });
      }
      continue;
    }

    const baseLoad = set.baseTargetLoad ?? set.targetLoad ?? 0;

    // Clamp load multiplier: fatigued floor 0.85, otherwise 0.90; ceiling 1.05 (1.0 on taper)
    const minMultiplier = options?.overallReadiness === 'fatigued' ? 0.85 : 0.90;
    const maxMultiplier = ctx.isTaper ? 1.0 : 1.05;
    let multiplier = patch.loadMultiplier ?? 1.0;
    multiplier = clamp(multiplier, minMultiplier, maxMultiplier);

    const incrementKg = resolvePlateIncrement(ctx, options);
    const newLoad = roundToPlateIncrement(baseLoad * multiplier, incrementKg);

    // Rule: final load must be > 0
    if (!(newLoad > 0)) continue;

    // Clamp RPE delta to ±0.5
    const rpeDelta = clamp(patch.rpeDelta ?? 0, -0.5, 0.5);

    results.push({
      set,
      loadMultiplier: multiplier,
      newTargetLoad: newLoad,
      rpeDelta,
      reason: patch.reason,
    });
  }

  return results;
};

export const buildAdjustmentSummary = (results: SanitizedAdjustment[]): string => {
  if (results.length === 0) return '';

  let removedCount = 0;
  let loadAdjustedCount = 0;
  let rpeAdjustedCount = 0;
  let multiplierSum = 0;

  for (const r of results) {
    if (r.removeSet === true) {
      removedCount += 1;
    } else if (r.newTargetLoad != null) {
      loadAdjustedCount += 1;
      multiplierSum += r.loadMultiplier;
    } else if (r.newTargetLoad == null && r.rpeDelta !== 0) {
      rpeAdjustedCount += 1;
    }
  }

  if (loadAdjustedCount === 0 && rpeAdjustedCount > 0 && removedCount === 0) {
    return `AI微调了 ${rpeAdjustedCount} 组目标 RPE`;
  }

  if (removedCount > 0 && loadAdjustedCount === 0 && rpeAdjustedCount > 0) {
    return `AI微调了 ${rpeAdjustedCount} 组目标 RPE，并反应式削减了 ${removedCount} 组容量`;
  }

  if (removedCount > 0 && loadAdjustedCount === 0) {
    return `AI反应式削减了 ${removedCount} 组容量以控制疲劳`;
  }

  if (loadAdjustedCount === 0) return '';

  const avgMultiplier = multiplierSum / loadAdjustedCount;
  const pctNum = (avgMultiplier - 1) * 100;
  const sign = pctNum > 0 ? '+' : '';
  const pct = `${sign}${pctNum.toFixed(1)}%`;

  if (removedCount > 0) {
    return `AI微调了 ${loadAdjustedCount} 组（平均 ${pct}），并反应式削减了 ${removedCount} 组容量`;
  }

  return `AI微调了 ${loadAdjustedCount} 组，平均 ${pct}`;
};
