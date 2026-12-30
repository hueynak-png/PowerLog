import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';

import type {
  NutritionCyclingMode,
  NutritionGoal,
  NutritionRolloverMode,
  Profile,
} from '@/src/domain/types';
import generateId from '@/src/lib/uuid';

const NUTRITION_GOALS: readonly NutritionGoal[] = ['cut', 'recomp', 'maintain', 'bulk'];
const NUTRITION_CYCLING_MODES: readonly NutritionCyclingMode[] = [
  'flat',
  'training_rest',
  'intensity_tiered',
];
const NUTRITION_ROLLOVER_MODES: readonly NutritionRolloverMode[] = ['off', 'gentle_weekly'];

const toEnum = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

interface ProfileRow {
  id: string;
  name: string;
  preferred_unit: Profile['preferredUnit'];
  default_session_duration: number;
  preferred_training_days_per_week: number;
  last_settings_saved_at: string | null;
  protein_target_grams: number | null;
  calorie_target: number | null;
  nutrition_goal: string | null;
  nutrition_cycling_mode: string | null;
  nutrition_rollover_mode: string | null;
  fat_target_grams: number | null;
  carb_target_grams: number | null;
  training_day_calorie_boost_pct: number | null;
  target_weekly_weight_rate_pct: number | null;
  estimated_tdee: number | null;
  tdee_updated_at: string | null;
}

const toProfile = (row: ProfileRow): Profile => ({
  id: row.id,
  name: row.name,
  preferredUnit: row.preferred_unit,
  defaultSessionDuration: row.default_session_duration,
  preferredTrainingDaysPerWeek: row.preferred_training_days_per_week,
  lastSettingsSavedAt: row.last_settings_saved_at ?? undefined,
  proteinTargetGrams: toFiniteNumber(row.protein_target_grams),
  calorieTarget: toFiniteNumber(row.calorie_target),
  nutritionGoal: toEnum(row.nutrition_goal, NUTRITION_GOALS),
  nutritionCyclingMode: toEnum(row.nutrition_cycling_mode, NUTRITION_CYCLING_MODES),
  nutritionRolloverMode: toEnum(row.nutrition_rollover_mode, NUTRITION_ROLLOVER_MODES),
  fatTargetGrams: toFiniteNumber(row.fat_target_grams),
  carbTargetGrams: toFiniteNumber(row.carb_target_grams),
  trainingDayCalorieBoostPct: toFiniteNumber(row.training_day_calorie_boost_pct),
  targetWeeklyWeightRatePct: toFiniteNumber(row.target_weekly_weight_rate_pct),
  estimatedTdee: toFiniteNumber(row.estimated_tdee),
  tdeeUpdatedAt: row.tdee_updated_at ?? undefined,
});

export const getProfile = async (db: SQLiteDatabase): Promise<Profile | null> => {
  const row = await db.getFirstAsync<ProfileRow>('SELECT * FROM profile LIMIT 1');

  return row ? toProfile(row) : null;
};

export const createDefaultProfile = async (db: SQLiteDatabase): Promise<Profile> => {
  const profile: Profile = {
    id: generateId(),
    name: 'Athlete',
    preferredUnit: 'kg',
    defaultSessionDuration: 90,
    preferredTrainingDaysPerWeek: 4,
    lastSettingsSavedAt: undefined,
    nutritionGoal: 'maintain',
    nutritionCyclingMode: 'training_rest',
    nutritionRolloverMode: 'gentle_weekly',
    trainingDayCalorieBoostPct: 0,
  };

  await db.runAsync(
    `INSERT INTO profile (
      id,
      name,
      preferred_unit,
      default_session_duration,
      preferred_training_days_per_week,
      last_settings_saved_at,
      protein_target_grams,
      calorie_target,
      nutrition_goal,
      nutrition_cycling_mode,
      nutrition_rollover_mode,
      fat_target_grams,
      carb_target_grams,
      training_day_calorie_boost_pct,
      target_weekly_weight_rate_pct,
      estimated_tdee,
      tdee_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      profile.id,
      profile.name,
      profile.preferredUnit,
      profile.defaultSessionDuration,
      profile.preferredTrainingDaysPerWeek,
      profile.lastSettingsSavedAt ?? null,
      profile.proteinTargetGrams ?? null,
      profile.calorieTarget ?? null,
      profile.nutritionGoal ?? null,
      profile.nutritionCyclingMode ?? null,
      profile.nutritionRolloverMode ?? null,
      profile.fatTargetGrams ?? null,
      profile.carbTargetGrams ?? null,
      profile.trainingDayCalorieBoostPct ?? null,
      profile.targetWeeklyWeightRatePct ?? null,
      profile.estimatedTdee ?? null,
      profile.tdeeUpdatedAt ?? null,
    ],
  );

  return profile;
};

export const updateProfile = async (db: SQLiteDatabase, updates: Partial<Profile>): Promise<Profile> => {
  const existing = (await getProfile(db)) ?? (await createDefaultProfile(db));

  const next: Profile = {
    ...existing,
    ...updates,
    id: existing.id,
  };

  await db.runAsync(
    `UPDATE profile SET
      name = ?,
      preferred_unit = ?,
      default_session_duration = ?,
      preferred_training_days_per_week = ?,
      last_settings_saved_at = ?,
      protein_target_grams = ?,
      calorie_target = ?,
      nutrition_goal = ?,
      nutrition_cycling_mode = ?,
      nutrition_rollover_mode = ?,
      fat_target_grams = ?,
      carb_target_grams = ?,
      training_day_calorie_boost_pct = ?,
      target_weekly_weight_rate_pct = ?,
      estimated_tdee = ?,
      tdee_updated_at = ?
    WHERE id = ?`,
    [
      next.name,
      next.preferredUnit,
      next.defaultSessionDuration,
      next.preferredTrainingDaysPerWeek,
      next.lastSettingsSavedAt ?? null,
      next.proteinTargetGrams ?? null,
      next.calorieTarget ?? null,
      next.nutritionGoal ?? null,
      next.nutritionCyclingMode ?? null,
      next.nutritionRolloverMode ?? null,
      next.fatTargetGrams ?? null,
      next.carbTargetGrams ?? null,
      next.trainingDayCalorieBoostPct ?? null,
      next.targetWeeklyWeightRatePct ?? null,
      next.estimatedTdee ?? null,
      next.tdeeUpdatedAt ?? null,
      existing.id,
    ],
  );

  return next;
};
