/**
 * Declarative Single Source of Truth (SSOT) for SQLite schema metadata shared across:
 *   1. `src/db/migrations.ts` — 1 `PRAGMA table_info(table)` per table when upgrading
 *   2. `src/services/deltaSyncService.ts` — table order, primary keys, and column allowlists
 *
 * Every column listed here must match `src/db/schema.ts`.
 */

export interface MigrationColumnSpec {
  readonly name: string;
  readonly alterSql: string;
}

export interface DeltaTableDescriptor<TName extends string = string> {
  readonly name: TName;
  readonly primaryKey: string;
  readonly columns: readonly string[];
}

export const DELTA_TABLE_DESCRIPTORS = [
  {
    name: 'profile',
    primaryKey: 'id',
    columns: [
      'id',
      'name',
      'preferred_unit',
      'default_session_duration',
      'preferred_training_days_per_week',
      'last_settings_saved_at',
      'protein_target_grams',
      'calorie_target',
      'nutrition_goal',
      'nutrition_cycling_mode',
      'nutrition_rollover_mode',
      'fat_target_grams',
      'carb_target_grams',
      'training_day_calorie_boost_pct',
      'target_weekly_weight_rate_pct',
      'estimated_tdee',
      'tdee_updated_at',
    ],
  },
  {
    name: 'exercises',
    primaryKey: 'id',
    columns: [
      'id',
      'name_en',
      'name_zh',
      'category',
      'lift_family',
      'role',
      'muscle_groups',
      'equipment',
      'is_custom',
    ],
  },
  {
    name: 'workout_sessions',
    primaryKey: 'id',
    columns: [
      'id',
      'program_day_id',
      'date',
      'started_at',
      'ended_at',
      'duration_seconds',
      'completion_rate',
      'total_volume',
      'notes',
      'ai_summary_status',
      'ai_summary_json',
    ],
  },
  {
    name: 'workout_exercises',
    primaryKey: 'id',
    columns: [
      'id',
      'workout_session_id',
      'exercise_id',
      'planned_exercise_id',
      'order_index',
      'notes',
    ],
  },
  {
    name: 'workout_sets',
    primaryKey: 'id',
    columns: [
      'id',
      'workout_exercise_id',
      'set_number',
      'set_label',
      'planned_weight',
      'actual_weight',
      'planned_reps',
      'actual_reps',
      'planned_rep_range',
      'planned_rpe',
      'actual_rpe',
      'vbt_suggested_rpe',
      'planned_percent',
      'completed',
      'is_warmup',
      'notes',
    ],
  },
  {
    name: 'set_form_analyses',
    primaryKey: 'id',
    columns: [
      'id',
      'workout_set_id',
      'workout_session_id',
      'exercise_id',
      'exercise_name_en',
      'exercise_name_zh',
      'lift_family',
      'analyzed_at',
      'analyzed_date',
      'source',
      'weight_kg',
      'rep_count',
      'velocity_loss_pct',
      'calibrated',
      'first_rep_mcv_ms',
      'last_rep_mcv_ms',
      'suggested_rpe',
      'actual_rpe_at_save',
      'depth_pass_rate',
      'avg_torso_lean_deg',
      'max_bar_drift_norm',
      'flag_summary_json',
      'reps_json',
      'ai_feedback_json',
      'tracking_mode',
      'avg_confidence',
      'warnings_json',
    ],
  },
  {
    name: 'bodyweight_entries',
    primaryKey: 'id',
    columns: ['id', 'date', 'bodyweight', 'notes'],
  },
  {
    name: 'nutrition_entries',
    primaryKey: 'id',
    columns: [
      'id',
      'date',
      'status_tags',
      'notes',
      'ai_tags',
      'food_items_json',
      'total_calories',
      'total_protein',
      'total_carbs',
      'total_fat',
      'updated_at',
      'day_type_override',
      'is_partial_log',
      'resolved_calorie_target',
      'resolved_protein_target',
      'resolved_carb_target',
      'resolved_fat_target',
    ],
  },
  {
    name: 'nutrition_presets',
    primaryKey: 'id',
    columns: ['id', 'name', 'food_items_json', 'created_at', 'updated_at'],
  },
  {
    name: 'nutrition_target_history',
    primaryKey: 'id',
    columns: [
      'id',
      'source',
      'reason',
      'previous_targets_json',
      'next_targets_json',
      'created_at',
    ],
  },
  {
    name: 'maxes',
    primaryKey: 'id',
    columns: ['id', 'lift_type', 'one_rm', 'source', 'date', 'notes'],
  },
  {
    name: 'rest_days',
    primaryKey: 'date',
    columns: ['date', 'reason', 'created_at'],
  },
  {
    name: 'weekly_reviews',
    primaryKey: 'id',
    columns: ['id', 'period_start', 'period_end', 'generated_at', 'status', 'review_json'],
  },
  {
    name: 'program_day_reschedules',
    primaryKey: 'id',
    columns: [
      'id',
      'program_id',
      'program_day_id',
      'from_date',
      'to_date',
      'operation_type',
      'affected_count',
      'created_at',
    ],
  },
  {
    name: 'athlete_coach_profile',
    primaryKey: 'id',
    columns: [
      'id',
      'enabled',
      'phase_and_goal',
      'injury_status',
      'blacklist_exercises',
      'whitelist_exercises',
      'rpe_deload_rules',
      'updated_at',
    ],
  },
] as const satisfies readonly DeltaTableDescriptor[];

export type DeltaTableName = (typeof DELTA_TABLE_DESCRIPTORS)[number]['name'];

export const DELTA_TRACKED_TABLES = DELTA_TABLE_DESCRIPTORS.map(
  (descriptor) => descriptor.name,
) as unknown as readonly [DeltaTableName, ...DeltaTableName[]];

export const DELTA_TABLE_PRIMARY_KEY = Object.fromEntries(
  DELTA_TABLE_DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor.primaryKey]),
) as Record<DeltaTableName, string>;

export const DELTA_TABLE_COLUMNS = Object.fromEntries(
  DELTA_TABLE_DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor.columns]),
) as unknown as Record<DeltaTableName, readonly string[]>;

/** Child-before-parent delete order so SQLite FK constraints stay valid. */
export const DELTA_DELETE_ORDER: readonly DeltaTableName[] = [
  'set_form_analyses',
  'workout_sets',
  'workout_exercises',
  'workout_sessions',
  'exercises',
  'bodyweight_entries',
  'nutrition_entries',
  'nutrition_presets',
  'nutrition_target_history',
  'maxes',
  'rest_days',
  'weekly_reviews',
  'program_day_reschedules',
  'athlete_coach_profile',
  'profile',
];

/**
 * Columns added via ALTER TABLE across schema versions, grouped per table so
 * `migrations.ts` executes at most one `PRAGMA table_info(table)` per table.
 */
export const MIGRATION_TABLE_COLUMNS: Readonly<Record<string, readonly MigrationColumnSpec[]>> = {
  profile: [
    { name: 'last_settings_saved_at', alterSql: 'ALTER TABLE profile ADD COLUMN last_settings_saved_at TEXT' },
    { name: 'protein_target_grams', alterSql: 'ALTER TABLE profile ADD COLUMN protein_target_grams REAL' },
    { name: 'calorie_target', alterSql: 'ALTER TABLE profile ADD COLUMN calorie_target INTEGER' },
    { name: 'nutrition_goal', alterSql: "ALTER TABLE profile ADD COLUMN nutrition_goal TEXT DEFAULT 'maintain'" },
    { name: 'nutrition_cycling_mode', alterSql: "ALTER TABLE profile ADD COLUMN nutrition_cycling_mode TEXT DEFAULT 'training_rest'" },
    { name: 'nutrition_rollover_mode', alterSql: "ALTER TABLE profile ADD COLUMN nutrition_rollover_mode TEXT DEFAULT 'gentle_weekly'" },
    { name: 'fat_target_grams', alterSql: 'ALTER TABLE profile ADD COLUMN fat_target_grams REAL' },
    { name: 'carb_target_grams', alterSql: 'ALTER TABLE profile ADD COLUMN carb_target_grams REAL' },
    { name: 'training_day_calorie_boost_pct', alterSql: 'ALTER TABLE profile ADD COLUMN training_day_calorie_boost_pct REAL DEFAULT 0.1' },
    { name: 'target_weekly_weight_rate_pct', alterSql: 'ALTER TABLE profile ADD COLUMN target_weekly_weight_rate_pct REAL' },
    { name: 'estimated_tdee', alterSql: 'ALTER TABLE profile ADD COLUMN estimated_tdee INTEGER' },
    { name: 'tdee_updated_at', alterSql: 'ALTER TABLE profile ADD COLUMN tdee_updated_at TEXT' },
  ],
  workout_sessions: [
    { name: 'ai_summary_json', alterSql: 'ALTER TABLE workout_sessions ADD COLUMN ai_summary_json TEXT' },
  ],
  current_cycle: [
    { name: 'current_day', alterSql: 'ALTER TABLE current_cycle ADD COLUMN current_day INTEGER NOT NULL DEFAULT 1' },
  ],
  planned_exercises: [
    { name: 'target_rep_range', alterSql: 'ALTER TABLE planned_exercises ADD COLUMN target_rep_range TEXT' },
  ],
  workout_sets: [
    { name: 'set_label', alterSql: 'ALTER TABLE workout_sets ADD COLUMN set_label TEXT' },
    { name: 'planned_rep_range', alterSql: 'ALTER TABLE workout_sets ADD COLUMN planned_rep_range TEXT' },
    { name: 'planned_percent', alterSql: 'ALTER TABLE workout_sets ADD COLUMN planned_percent REAL' },
    { name: 'vbt_suggested_rpe', alterSql: 'ALTER TABLE workout_sets ADD COLUMN vbt_suggested_rpe REAL' },
  ],
  set_form_analyses: [
    { name: 'suggested_rpe', alterSql: 'ALTER TABLE set_form_analyses ADD COLUMN suggested_rpe REAL' },
    { name: 'tracking_mode', alterSql: 'ALTER TABLE set_form_analyses ADD COLUMN tracking_mode TEXT' },
    { name: 'avg_confidence', alterSql: 'ALTER TABLE set_form_analyses ADD COLUMN avg_confidence REAL' },
    { name: 'warnings_json', alterSql: 'ALTER TABLE set_form_analyses ADD COLUMN warnings_json TEXT' },
  ],
  plan_adjustment_history: [
    { name: 'baseline_metrics_json', alterSql: 'ALTER TABLE plan_adjustment_history ADD COLUMN baseline_metrics_json TEXT' },
    { name: 'outcome_metrics_json', alterSql: 'ALTER TABLE plan_adjustment_history ADD COLUMN outcome_metrics_json TEXT' },
    { name: 'outcome_evaluated_at', alterSql: 'ALTER TABLE plan_adjustment_history ADD COLUMN outcome_evaluated_at TEXT' },
  ],
  programs: [
    { name: 'template_key', alterSql: 'ALTER TABLE programs ADD COLUMN template_key TEXT' },
    { name: 'instantiation_strategy', alterSql: 'ALTER TABLE programs ADD COLUMN instantiation_strategy TEXT' },
    { name: 'requires_instantiation', alterSql: 'ALTER TABLE programs ADD COLUMN requires_instantiation INTEGER NOT NULL DEFAULT 0' },
  ],
  planned_sets: [
    { name: 'base_target_load', alterSql: 'ALTER TABLE planned_sets ADD COLUMN base_target_load REAL' },
    { name: 'adjustment_factor', alterSql: 'ALTER TABLE planned_sets ADD COLUMN adjustment_factor REAL' },
    { name: 'adjustment_reason', alterSql: 'ALTER TABLE planned_sets ADD COLUMN adjustment_reason TEXT' },
    { name: 'adjustment_source', alterSql: 'ALTER TABLE planned_sets ADD COLUMN adjustment_source TEXT' },
    { name: 'adjustment_created_at', alterSql: 'ALTER TABLE planned_sets ADD COLUMN adjustment_created_at TEXT' },
  ],
  nutrition_entries: [
    { name: 'food_items_json', alterSql: "ALTER TABLE nutrition_entries ADD COLUMN food_items_json TEXT NOT NULL DEFAULT '[]'" },
    { name: 'total_calories', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN total_calories INTEGER NOT NULL DEFAULT 0' },
    { name: 'total_protein', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN total_protein REAL NOT NULL DEFAULT 0' },
    { name: 'total_carbs', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN total_carbs REAL NOT NULL DEFAULT 0' },
    { name: 'total_fat', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN total_fat REAL NOT NULL DEFAULT 0' },
    { name: 'updated_at', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN updated_at TEXT' },
    { name: 'day_type_override', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN day_type_override TEXT' },
    { name: 'is_partial_log', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN is_partial_log INTEGER NOT NULL DEFAULT 0' },
    { name: 'resolved_calorie_target', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN resolved_calorie_target INTEGER' },
    { name: 'resolved_protein_target', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN resolved_protein_target REAL' },
    { name: 'resolved_carb_target', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN resolved_carb_target REAL' },
    { name: 'resolved_fat_target', alterSql: 'ALTER TABLE nutrition_entries ADD COLUMN resolved_fat_target REAL' },
  ],
};
