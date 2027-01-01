import type { PowerLogDatabase } from './types';

export const createTables = async (db: PowerLogDatabase): Promise<void> => {
  await db.execAsync(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Athlete',
  preferred_unit TEXT NOT NULL DEFAULT 'kg',
  default_session_duration INTEGER NOT NULL DEFAULT 90,
  preferred_training_days_per_week INTEGER NOT NULL DEFAULT 4,
  last_settings_saved_at TEXT,
  protein_target_grams REAL,
  calorie_target INTEGER,
  nutrition_goal TEXT DEFAULT 'maintain',
  nutrition_cycling_mode TEXT DEFAULT 'training_rest',
  nutrition_rollover_mode TEXT DEFAULT 'gentle_weekly',
  fat_target_grams REAL,
  carb_target_grams REAL,
  training_day_calorie_boost_pct REAL DEFAULT 0.1,
  target_weekly_weight_rate_pct REAL,
  estimated_tdee INTEGER,
  tdee_updated_at TEXT
);

CREATE TABLE IF NOT EXISTS maxes (
  id TEXT PRIMARY KEY,
  lift_type TEXT NOT NULL,
  one_rm REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  date TEXT NOT NULL,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS exercises (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_zh TEXT NOT NULL,
  category TEXT NOT NULL,
  lift_family TEXT NOT NULL,
  role TEXT NOT NULL,
  muscle_groups TEXT NOT NULL,
  equipment TEXT,
  is_custom INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS workout_sessions (
  id TEXT PRIMARY KEY,
  program_day_id TEXT,
  date TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_seconds INTEGER,
  completion_rate REAL,
  total_volume REAL,
  notes TEXT,
  ai_summary_status TEXT NOT NULL DEFAULT 'not_requested',
  ai_summary_json TEXT
);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id TEXT PRIMARY KEY,
  workout_session_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  planned_exercise_id TEXT,
  order_index INTEGER NOT NULL,
  notes TEXT,
  FOREIGN KEY (workout_session_id) REFERENCES workout_sessions(id),
  FOREIGN KEY (exercise_id) REFERENCES exercises(id)
);

CREATE TABLE IF NOT EXISTS planned_sets (
  id TEXT PRIMARY KEY NOT NULL,
  planned_exercise_id TEXT NOT NULL,
  set_number INTEGER NOT NULL,
  set_label TEXT,
  target_reps INTEGER,
  target_rep_range TEXT,
  target_load REAL,
  target_rpe REAL,
  target_percent REAL,
  base_target_load REAL,
  adjustment_factor REAL,
  adjustment_reason TEXT,
  adjustment_source TEXT,
  adjustment_created_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (planned_exercise_id) REFERENCES planned_exercises(id)
);

CREATE INDEX IF NOT EXISTS idx_ps_exercise ON planned_sets(planned_exercise_id);
CREATE INDEX IF NOT EXISTS idx_ps_exercise_set ON planned_sets(planned_exercise_id, set_number);

CREATE TABLE IF NOT EXISTS workout_sets (
  id TEXT PRIMARY KEY,
  workout_exercise_id TEXT NOT NULL,
  set_number INTEGER NOT NULL,
  set_label TEXT,
  planned_weight REAL,
  actual_weight REAL,
  planned_reps INTEGER,
  actual_reps INTEGER,
  planned_rep_range TEXT,
  planned_rpe REAL,
  actual_rpe REAL,
  vbt_suggested_rpe REAL,
  planned_percent REAL,
  completed INTEGER NOT NULL DEFAULT 0,
  is_warmup INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  FOREIGN KEY (workout_exercise_id) REFERENCES workout_exercises(id)
);

CREATE TABLE IF NOT EXISTS bodyweight_entries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  bodyweight REAL NOT NULL,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS nutrition_entries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  status_tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  ai_tags TEXT,
  food_items_json TEXT NOT NULL DEFAULT '[]',
  total_calories INTEGER NOT NULL DEFAULT 0,
  total_protein REAL NOT NULL DEFAULT 0,
  total_carbs REAL NOT NULL DEFAULT 0,
  total_fat REAL NOT NULL DEFAULT 0,
  updated_at TEXT,
  day_type_override TEXT,
  is_partial_log INTEGER NOT NULL DEFAULT 0,
  resolved_calorie_target INTEGER,
  resolved_protein_target REAL,
  resolved_carb_target REAL,
  resolved_fat_target REAL
);

CREATE TABLE IF NOT EXISTS nutrition_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  food_items_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nutrition_target_history (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  reason TEXT,
  previous_targets_json TEXT NOT NULL,
  next_targets_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nutrition_target_history_created ON nutrition_target_history(created_at);

CREATE TABLE IF NOT EXISTS weekly_reviews (
  id TEXT PRIMARY KEY,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'generated',
  review_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS programs (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  goal TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  duration_weeks INTEGER NOT NULL,
  includes_deload INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  template_key TEXT,
  instantiation_strategy TEXT,
  requires_instantiation INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS program_weeks (
  id TEXT PRIMARY KEY NOT NULL,
  program_id TEXT NOT NULL,
  week_number INTEGER NOT NULL,
  phase TEXT NOT NULL,
  focus TEXT,
  notes TEXT,
  FOREIGN KEY (program_id) REFERENCES programs(id)
);

CREATE TABLE IF NOT EXISTS program_days (
  id TEXT PRIMARY KEY NOT NULL,
  program_week_id TEXT NOT NULL,
  day_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  main_focus TEXT,
  estimated_duration INTEGER,
  scheduled_date TEXT,
  FOREIGN KEY (program_week_id) REFERENCES program_weeks(id)
);

CREATE TABLE IF NOT EXISTS planned_exercises (
  id TEXT PRIMARY KEY NOT NULL,
  program_day_id TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  order_index INTEGER NOT NULL,
  target_sets INTEGER,
  target_reps INTEGER,
  target_rep_range TEXT,
  target_load REAL,
  target_rpe REAL,
  target_percent REAL,
  accessory_category TEXT,
  notes TEXT,
  FOREIGN KEY (program_day_id) REFERENCES program_days(id),
  FOREIGN KEY (exercise_id) REFERENCES exercises(id)
);

CREATE TABLE IF NOT EXISTS current_cycle (
  id TEXT PRIMARY KEY NOT NULL,
  program_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  current_week INTEGER NOT NULL DEFAULT 1,
  current_day INTEGER NOT NULL DEFAULT 1,
  current_phase TEXT NOT NULL DEFAULT 'entry',
  training_days_per_week INTEGER NOT NULL DEFAULT 4,
  started_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (program_id) REFERENCES programs(id)
);

CREATE TABLE IF NOT EXISTS rest_days (
  date TEXT PRIMARY KEY NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS program_day_reschedules (
  id TEXT PRIMARY KEY NOT NULL,
  program_id TEXT NOT NULL,
  program_day_id TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  operation_type TEXT NOT NULL,
  affected_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

    CREATE TABLE IF NOT EXISTS set_form_analyses (
      id TEXT PRIMARY KEY NOT NULL,
      workout_set_id TEXT,
      workout_session_id TEXT,
      exercise_id TEXT,
      exercise_name_en TEXT NOT NULL DEFAULT '',
      exercise_name_zh TEXT NOT NULL DEFAULT '',
      lift_family TEXT NOT NULL DEFAULT 'generic',
      analyzed_at TEXT NOT NULL,
      analyzed_date TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'video',
      weight_kg REAL,
      rep_count INTEGER NOT NULL DEFAULT 0,
      velocity_loss_pct REAL,
      calibrated INTEGER NOT NULL DEFAULT 0,
      first_rep_mcv_ms REAL,
      last_rep_mcv_ms REAL,
      suggested_rpe REAL,
      actual_rpe_at_save REAL,
      depth_pass_rate REAL,
      avg_torso_lean_deg REAL,
      max_bar_drift_norm REAL,
      flag_summary_json TEXT NOT NULL DEFAULT '{}',
      reps_json TEXT NOT NULL DEFAULT '[]',
      ai_feedback_json TEXT,
      tracking_mode TEXT,
      avg_confidence REAL,
      warnings_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_sfa_set ON set_form_analyses(workout_set_id);
    CREATE INDEX IF NOT EXISTS idx_sfa_session ON set_form_analyses(workout_session_id);
    CREATE INDEX IF NOT EXISTS idx_sfa_date ON set_form_analyses(analyzed_date);
    CREATE INDEX IF NOT EXISTS idx_sfa_lift_date ON set_form_analyses(lift_family, analyzed_date);

    CREATE TABLE IF NOT EXISTS plan_adjustment_history (
      id TEXT PRIMARY KEY NOT NULL,
      program_id TEXT NOT NULL,
      cycle_id TEXT,
      scope TEXT NOT NULL,
      trigger_source TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'targeted_load',
      status TEXT NOT NULL DEFAULT 'applied',
      summary_text TEXT NOT NULL,
      reason_codes_json TEXT NOT NULL DEFAULT '[]',
      operations_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      rolled_back_at TEXT,
      baseline_metrics_json TEXT,
      outcome_metrics_json TEXT,
      outcome_evaluated_at TEXT,
      FOREIGN KEY (program_id) REFERENCES programs(id)
    );

    CREATE INDEX IF NOT EXISTS idx_pah_program_created ON plan_adjustment_history(program_id, created_at);

    CREATE TABLE IF NOT EXISTS athlete_coach_profile (
      id TEXT PRIMARY KEY NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      phase_and_goal TEXT NOT NULL DEFAULT '',
      injury_status TEXT NOT NULL DEFAULT '',
      blacklist_exercises TEXT NOT NULL DEFAULT '',
      whitelist_exercises TEXT NOT NULL DEFAULT '',
      rpe_deload_rules TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS _sync_state (
      id TEXT PRIMARY KEY NOT NULL,
      initialized INTEGER NOT NULL DEFAULT 0,
      last_seq INTEGER NOT NULL DEFAULT 0,
      pending_cursor_advance INTEGER NOT NULL DEFAULT 0,
      deferred_ops_json TEXT,
      last_snapshot_at TEXT,
      last_snapshot_sha256 TEXT,
      last_snapshot_seq INTEGER,
      delta_ops_since_snapshot INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS _sync_row_fingerprints (
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      last_server_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (table_name, row_id)
    );
`);
};
