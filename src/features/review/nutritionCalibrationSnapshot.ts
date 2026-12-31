import type { Profile } from '@/src/domain/types';

export const CALIBRATION_TARGET_KEYS = [
  'proteinTargetGrams',
  'calorieTarget',
  'fatTargetGrams',
  'carbTargetGrams',
  'trainingDayCalorieBoostPct',
] as const;

export type CalibrationTargetKey = (typeof CALIBRATION_TARGET_KEYS)[number];

export type NutritionTargetSnapshot = Record<CalibrationTargetKey, number | null>;

const toFiniteNumberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Snapshot the current profile nutrition target fields into an explicit nullable record.
 * Unset / automatic fields (`undefined`) serialize as explicit `null` so `JSON.stringify`
 * preserves them and rollback knows to clear newly applied overrides back to unset.
 */
export function buildTargetSnapshot(
  profile: Partial<Profile> | null | undefined,
): NutritionTargetSnapshot {
  return {
    proteinTargetGrams: toFiniteNumberOrNull(profile?.proteinTargetGrams),
    calorieTarget: toFiniteNumberOrNull(profile?.calorieTarget),
    fatTargetGrams: toFiniteNumberOrNull(profile?.fatTargetGrams),
    carbTargetGrams: toFiniteNumberOrNull(profile?.carbTargetGrams),
    trainingDayCalorieBoostPct: toFiniteNumberOrNull(profile?.trainingDayCalorieBoostPct),
  };
}

/**
 * Produce the post-apply nullable target snapshot from `previous` and an applied `Profile` patch.
 */
export function applyPatchToTargetSnapshot(
  previous: NutritionTargetSnapshot,
  patch: Partial<Profile>,
): NutritionTargetSnapshot {
  const next: NutritionTargetSnapshot = { ...previous };
  for (const key of CALIBRATION_TARGET_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      next[key] = toFiniteNumberOrNull(patch[key]);
    }
  }
  return next;
}

/**
 * Parse a `previousTargetsJson` snapshot into a `Partial<Profile>` patch suitable for both
 * `updateProfile(db, patch)` (`{ ...existing, ...updates }` -> `?? null` in SQL) and React state.
 * Explicit `null` (or legacy omitted keys on a valid snapshot object) map to own-property
 * `undefined` values so newly set overrides are cleared back to automatic/unset on rollback.
 */
export function parseTargetSnapshotPatch(json: string): Partial<Profile> {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const record = parsed as Record<string, unknown>;
  const patch: Partial<Profile> = {};
  const mutablePatch = patch as Record<CalibrationTargetKey, number | undefined>;

  for (const key of CALIBRATION_TARGET_KEYS) {
    const raw = record[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      mutablePatch[key] = raw;
    } else if (raw === null || !(key in record)) {
      mutablePatch[key] = undefined;
    }
  }

  return patch;
}
