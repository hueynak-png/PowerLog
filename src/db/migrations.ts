import type { PowerLogDatabase } from './types';
import { createTables } from './schema';
import { seedExercises } from './seedExercises';
import { seedProgramSummaries } from './seedProgramSummaries';
import { seedPrograms } from './seedPrograms';
import { formatLocalDate, getWeekStart, parseLocalDate } from '@/src/lib/date';
import { scheduleProgramFromDate, setRestDay } from '@/src/repositories/programRepository';

export const CURRENT_SCHEMA_VERSION = 21;

const ensureColumn = async (db: PowerLogDatabase, tableName: string, columnName: string, alterSql: string): Promise<void> => {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName})`);
  if (!columns.some((column) => column.name === columnName)) {
    await db.execAsync(alterSql);
  }
};

type ActiveCycleRow = {
  program_id: string;
  training_days_per_week: number;
};

type Week1DayRow = {
  id: string;
  day_number: number;
  scheduled_date: string | null;
  completed: number | boolean;
};

type LegacyFoodItem = {
  unitFat?: unknown;
  quantity?: unknown;
  [key: string]: unknown;
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const backfillFoodItemsUnitFat = (
  raw: string,
): { items: LegacyFoodItem[]; changed: boolean } | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Corrupted JSON — skip silently and never block the migration.
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  let changed = false;
  const items = parsed.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry as LegacyFoodItem;
    }
    const item = entry as LegacyFoodItem;
    if (isFiniteNumber(item.unitFat)) {
      return item;
    }
    changed = true;
    return { ...item, unitFat: 0 };
  });

  return { items: items as LegacyFoodItem[], changed };
};

const computeFoodItemsTotalFat = (items: LegacyFoodItem[]): number => {
  const sum = items.reduce((acc, item) => {
    if (!item || typeof item !== 'object') {
      return acc;
    }
    const unitFat = isFiniteNumber(item.unitFat) ? item.unitFat : 0;
    const quantity = isFiniteNumber(item.quantity) ? item.quantity : 1;
    const contribution = unitFat * quantity;
    return Number.isFinite(contribution) ? acc + contribution : acc;
  }, 0);

  return Math.max(0, Math.round(sum * 10) / 10);
};

const backfillLegacyFoodItemFat = async (db: PowerLogDatabase): Promise<void> => {
  // 1) nutrition_entries: backfill missing unitFat and recompute total_fat.
  try {
    const entries = await db.getAllAsync<{ id: string; food_items_json: string | null }>(
      `SELECT id, food_items_json FROM nutrition_entries
       WHERE food_items_json IS NOT NULL
         AND food_items_json != ''
         AND food_items_json != '[]'`,
    );

    for (const row of entries) {
      const raw = row.food_items_json;
      if (typeof raw !== 'string' || raw.length === 0) {
        continue;
      }

      const result = backfillFoodItemsUnitFat(raw);
      if (!result || !result.changed) {
        continue;
      }

      const totalFat = computeFoodItemsTotalFat(result.items);
      try {
        await db.runAsync(
          `UPDATE nutrition_entries SET food_items_json = ?, total_fat = ? WHERE id = ?`,
          [JSON.stringify(result.items), totalFat, row.id],
        );
      } catch {
        // Best-effort per-row update: skip and keep migrating.
      }
    }
  } catch {
    // Best-effort: ignore unexpected shapes/databases and keep migrating.
  }

  // 2) nutrition_presets: backfill missing unitFat only (no totals stored).
  try {
    const presets = await db.getAllAsync<{ id: string; food_items_json: string | null }>(
      `SELECT id, food_items_json FROM nutrition_presets
       WHERE food_items_json IS NOT NULL
         AND food_items_json != ''
         AND food_items_json != '[]'`,
    );

    for (const preset of presets) {
      const raw = preset.food_items_json;
      if (typeof raw !== 'string' || raw.length === 0) {
        continue;
      }

      const result = backfillFoodItemsUnitFat(raw);
      if (!result || !result.changed) {
        continue;
      }

      try {
        await db.runAsync(
          `UPDATE nutrition_presets SET food_items_json = ? WHERE id = ?`,
          [JSON.stringify(result.items), preset.id],
        );
      } catch {
        // Best-effort per-row update: skip and keep migrating.
      }
    }
  } catch {
    // Best-effort: ignore unexpected shapes/databases and keep migrating.
  }
};

const repairV11ToV12ThreeDayCycle = async (db: PowerLogDatabase): Promise<void> => {
  try {
    const activeCycle = await db.getFirstAsync<ActiveCycleRow>(
      `SELECT program_id, training_days_per_week FROM current_cycle WHERE is_active = 1 LIMIT 1`,
    );

    if (!activeCycle || activeCycle.training_days_per_week !== 3) {
      return;
    }

    const week1Days = await db.getAllAsync<Week1DayRow>(
      `SELECT pd.id, pd.day_number, pd.scheduled_date,
              EXISTS(
                SELECT 1 FROM workout_sessions ws
                WHERE ws.program_day_id = pd.id AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
              ) AS completed
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       WHERE pw.program_id = ? AND pw.week_number = 1
       ORDER BY pd.day_number ASC`,
      [activeCycle.program_id],
    );

    if (!(week1Days.length >= 2 && week1Days.every((day) => !day.completed))) {
      return;
    }

    const today = formatLocalDate(new Date());
    const d1 = week1Days[0]?.scheduled_date ?? null;
    const d2 = week1Days[1]?.scheduled_date ?? null;

    const isUnscheduled = !d1;
    const isBrokenNextWeekConsecutive = (() => {
      if (!d1 || !d2 || d1 <= today) {
        return false;
      }

      const differenceInDays = Math.round(
        (parseLocalDate(d2).getTime() - parseLocalDate(d1).getTime()) / 86400000,
      );

      return differenceInDays === 1;
    })();

    if (!isUnscheduled && !isBrokenNextWeekConsecutive) {
      return;
    }

    const weekMonday = formatLocalDate(getWeekStart(new Date()));

    if (weekMonday < today) {
      const workoutOnWeekMonday = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM workout_sessions WHERE date = ? LIMIT 1`,
        [weekMonday],
      );

      if (!workoutOnWeekMonday) {
        await setRestDay(db, weekMonday, '周一未练 · 设为休息日');
      }
    }

    await scheduleProgramFromDate(
      db,
      activeCycle.program_id,
      today,
      activeCycle.training_days_per_week,
    );
  } catch {
    // Best-effort repair: ignore unexpected shapes/databases and keep migrating.
  }
};

export const runMigrations = async (db: PowerLogDatabase): Promise<void> => {
  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);
`);

  const current = await db.getFirstAsync<{ version: number }>(
    'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
  );
  const fromVersion = current?.version ?? 0;

  // ---------------------------------------------------------------------------
  // 1. DDL: tables, columns, and indexes. Do NOT bump schema_version yet —
  //    the bump only happens after every migration step below succeeds.
  // ---------------------------------------------------------------------------
  await createTables(db);
  // v18→v19: adds the `set_form_analyses` table (DDL created via createTables).
  // v19→v20: adds nutrition target/cycling/rollover + resolved targets columns
  //          (`profile`, `nutrition_entries`) and the target-history index.
  // v20→v21: adds `plan_adjustment_history` table + index and backfills
  //          `planned_sets.base_target_load` where missing.

  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await ensureColumn(db, 'profile', 'last_settings_saved_at', 'ALTER TABLE profile ADD COLUMN last_settings_saved_at TEXT');
    await ensureColumn(db, 'workout_sessions', 'ai_summary_json', 'ALTER TABLE workout_sessions ADD COLUMN ai_summary_json TEXT');
    await ensureColumn(db, 'current_cycle', 'current_day', 'ALTER TABLE current_cycle ADD COLUMN current_day INTEGER NOT NULL DEFAULT 1');
    await ensureColumn(db, 'planned_exercises', 'target_rep_range', 'ALTER TABLE planned_exercises ADD COLUMN target_rep_range TEXT');
    await ensureColumn(db, 'workout_sets', 'set_label', 'ALTER TABLE workout_sets ADD COLUMN set_label TEXT');
    await ensureColumn(db, 'workout_sets', 'planned_rep_range', 'ALTER TABLE workout_sets ADD COLUMN planned_rep_range TEXT');
    await ensureColumn(db, 'workout_sets', 'planned_percent', 'ALTER TABLE workout_sets ADD COLUMN planned_percent REAL');
    await ensureColumn(db, 'programs', 'template_key', 'ALTER TABLE programs ADD COLUMN template_key TEXT');
    await ensureColumn(db, 'programs', 'instantiation_strategy', 'ALTER TABLE programs ADD COLUMN instantiation_strategy TEXT');
    await ensureColumn(db, 'programs', 'requires_instantiation', 'ALTER TABLE programs ADD COLUMN requires_instantiation INTEGER NOT NULL DEFAULT 0');
    await ensureColumn(db, 'planned_sets', 'base_target_load', 'ALTER TABLE planned_sets ADD COLUMN base_target_load REAL');
    await ensureColumn(db, 'planned_sets', 'adjustment_factor', 'ALTER TABLE planned_sets ADD COLUMN adjustment_factor REAL');
    await ensureColumn(db, 'planned_sets', 'adjustment_reason', 'ALTER TABLE planned_sets ADD COLUMN adjustment_reason TEXT');
    await ensureColumn(db, 'planned_sets', 'adjustment_source', 'ALTER TABLE planned_sets ADD COLUMN adjustment_source TEXT');
    await ensureColumn(db, 'planned_sets', 'adjustment_created_at', 'ALTER TABLE planned_sets ADD COLUMN adjustment_created_at TEXT');
    await ensureColumn(db, 'profile', 'protein_target_grams', 'ALTER TABLE profile ADD COLUMN protein_target_grams REAL');
    await ensureColumn(db, 'profile', 'calorie_target', 'ALTER TABLE profile ADD COLUMN calorie_target INTEGER');
    await ensureColumn(db, 'nutrition_entries', 'food_items_json', "ALTER TABLE nutrition_entries ADD COLUMN food_items_json TEXT NOT NULL DEFAULT '[]'");
    await ensureColumn(db, 'nutrition_entries', 'total_calories', 'ALTER TABLE nutrition_entries ADD COLUMN total_calories INTEGER NOT NULL DEFAULT 0');
    await ensureColumn(db, 'nutrition_entries', 'total_protein', 'ALTER TABLE nutrition_entries ADD COLUMN total_protein REAL NOT NULL DEFAULT 0');
    await ensureColumn(db, 'nutrition_entries', 'total_carbs', 'ALTER TABLE nutrition_entries ADD COLUMN total_carbs REAL NOT NULL DEFAULT 0');
    await ensureColumn(db, 'nutrition_entries', 'total_fat', 'ALTER TABLE nutrition_entries ADD COLUMN total_fat REAL NOT NULL DEFAULT 0');
    await ensureColumn(db, 'nutrition_entries', 'updated_at', 'ALTER TABLE nutrition_entries ADD COLUMN updated_at TEXT');

    // v19→v20: profile nutrition goal / cycling / rollover / TDEE columns.
    await ensureColumn(db, 'profile', 'nutrition_goal', "ALTER TABLE profile ADD COLUMN nutrition_goal TEXT DEFAULT 'maintain'");
    await ensureColumn(db, 'profile', 'nutrition_cycling_mode', "ALTER TABLE profile ADD COLUMN nutrition_cycling_mode TEXT DEFAULT 'training_rest'");
    await ensureColumn(db, 'profile', 'nutrition_rollover_mode', "ALTER TABLE profile ADD COLUMN nutrition_rollover_mode TEXT DEFAULT 'gentle_weekly'");
    await ensureColumn(db, 'profile', 'fat_target_grams', 'ALTER TABLE profile ADD COLUMN fat_target_grams REAL');
    await ensureColumn(db, 'profile', 'carb_target_grams', 'ALTER TABLE profile ADD COLUMN carb_target_grams REAL');
    await ensureColumn(db, 'profile', 'training_day_calorie_boost_pct', 'ALTER TABLE profile ADD COLUMN training_day_calorie_boost_pct REAL DEFAULT 0.1');
    await ensureColumn(db, 'profile', 'target_weekly_weight_rate_pct', 'ALTER TABLE profile ADD COLUMN target_weekly_weight_rate_pct REAL');
    await ensureColumn(db, 'profile', 'estimated_tdee', 'ALTER TABLE profile ADD COLUMN estimated_tdee INTEGER');
    await ensureColumn(db, 'profile', 'tdee_updated_at', 'ALTER TABLE profile ADD COLUMN tdee_updated_at TEXT');

    // v19→v20: nutrition entry day-type / partial-log / resolved-target columns.
    await ensureColumn(db, 'nutrition_entries', 'day_type_override', 'ALTER TABLE nutrition_entries ADD COLUMN day_type_override TEXT');
    await ensureColumn(db, 'nutrition_entries', 'is_partial_log', 'ALTER TABLE nutrition_entries ADD COLUMN is_partial_log INTEGER NOT NULL DEFAULT 0');
    await ensureColumn(db, 'nutrition_entries', 'resolved_calorie_target', 'ALTER TABLE nutrition_entries ADD COLUMN resolved_calorie_target INTEGER');
    await ensureColumn(db, 'nutrition_entries', 'resolved_protein_target', 'ALTER TABLE nutrition_entries ADD COLUMN resolved_protein_target REAL');
    await ensureColumn(db, 'nutrition_entries', 'resolved_carb_target', 'ALTER TABLE nutrition_entries ADD COLUMN resolved_carb_target REAL');
    await ensureColumn(db, 'nutrition_entries', 'resolved_fat_target', 'ALTER TABLE nutrition_entries ADD COLUMN resolved_fat_target REAL');
  }

  // Performance indexes on frequently-queried FK columns
  await db.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_we_session ON workout_exercises(workout_session_id);
    CREATE INDEX IF NOT EXISTS idx_ws_exercise ON workout_sets(workout_exercise_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_date ON workout_sessions(date);
    CREATE INDEX IF NOT EXISTS idx_exercises_family ON exercises(lift_family);
    CREATE INDEX IF NOT EXISTS idx_exercises_role ON exercises(role);
    CREATE INDEX IF NOT EXISTS idx_bodyweight_date ON bodyweight_entries(date);
    CREATE INDEX IF NOT EXISTS idx_nutrition_date ON nutrition_entries(date);
    CREATE INDEX IF NOT EXISTS idx_nutrition_presets_updated ON nutrition_presets(updated_at);
    CREATE INDEX IF NOT EXISTS idx_nutrition_target_history_created ON nutrition_target_history(created_at);
    CREATE INDEX IF NOT EXISTS idx_pah_program_created ON plan_adjustment_history(program_id, created_at);
  `);

  // ---------------------------------------------------------------------------
  // 2. Data migrations — MUST run BEFORE seeding so that the subsequent
  //    seedPrograms(db) cleanly re-seeds Brad instead of having its freshly
  //    seeded rows deleted.
  // ---------------------------------------------------------------------------

  // v6→v7 (also covers any earlier version): fix the UTC-misdated workout.
  // Corrected — matches by most recent workout on the wrong date.
  if (fromVersion > 0 && fromVersion < 7) {
    const row = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM workout_sessions
       WHERE date = '2026-05-28'
       ORDER BY started_at DESC
       LIMIT 1`,
    );
    if (row) {
      await db.runAsync(
        `UPDATE workout_sessions SET date = '2026-06-04' WHERE id = ?`,
        [row.id],
      );
    }
  }

  // v8→v9: fix Excel date serial numbers + add target_rep_range
  // v9→v10: add planned_sets table — clear Brad so seedPrograms re-seeds
  //         it with structured set data.
  if (fromVersion > 0 && fromVersion < 10) {
    // Fix planned_exercises
    await db.runAsync(
      `UPDATE planned_exercises SET target_reps = 10 WHERE target_reps = 45879`,
    );
    await db.runAsync(
      `UPDATE planned_exercises SET target_reps = 12 WHERE target_reps = 45942`,
    );
    // Fix workout_sets that inherited the bad planned_reps
    await db.runAsync(
      `UPDATE workout_sets SET planned_reps = 10 WHERE planned_reps = 45879`,
    );
    await db.runAsync(
      `UPDATE workout_sets SET planned_reps = 12 WHERE planned_reps = 45942`,
    );
    // Force re-seed of Brad program to pick up target_rep_range and planned_sets values
    await db.runAsync(
      `DELETE FROM planned_sets WHERE planned_exercise_id IN (
        SELECT pe.id FROM planned_exercises pe
        INNER JOIN program_days pd ON pd.id = pe.program_day_id
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = 'seed-program-brad-full-cycle'
      )`,
    );
    await db.runAsync(
      `DELETE FROM planned_exercises WHERE program_day_id IN (
        SELECT pd.id FROM program_days pd
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = 'seed-program-brad-full-cycle'
      )`,
    );
    await db.runAsync(
      `DELETE FROM program_days WHERE program_week_id IN (
        SELECT id FROM program_weeks WHERE program_id = 'seed-program-brad-full-cycle'
      )`,
    );
    await db.runAsync(
      `DELETE FROM program_weeks WHERE program_id = 'seed-program-brad-full-cycle'`,
    );
    await db.runAsync(
      `DELETE FROM programs WHERE id = 'seed-program-brad-full-cycle'`,
    );
  }

  // ---------------------------------------------------------------------------
  // 3. Seeding — only when this database is behind the current schema version.
  // ---------------------------------------------------------------------------
  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await seedExercises(db);
    await seedProgramSummaries(db);
    await seedPrograms(db);
  }

  // ---------------------------------------------------------------------------
  // 4. Post-seed backfill — runs after seeding so the Brad program exists.
  // v10→v11: Backfill Brad seed template metadata (cols added by ensureColumn above)
  // ---------------------------------------------------------------------------
  if (fromVersion > 0 && fromVersion < 11) {
    await db.runAsync(
      `UPDATE programs SET
        template_key = 'brad_33_week_full_cycle',
        instantiation_strategy = 'preserve_structure_recalculate_loads',
        requires_instantiation = 1
      WHERE id = 'seed-program-brad-full-cycle'
        AND (template_key IS NULL OR requires_instantiation = 0)`,
    );
  }

  // v11→v12: Repair 3-day cycles mis-scheduled by the old next-Monday [0, 1, 3, 4] bug.
  if (fromVersion > 0 && fromVersion < 12) {
    await repairV11ToV12ThreeDayCycle(db);
  }

  // v12→v13: Normalize migrated completion_rate values written on 0-100 scale back to 0-1.
  if (fromVersion > 0 && fromVersion < 13) {
    await db.runAsync(
      `UPDATE workout_sessions
       SET completion_rate = completion_rate / 100.0
       WHERE completion_rate > 1`,
    );
  }

  // v13→v14: Prune extra library programs, keeping Brad Excel 大周期, latest V2 cycle, and any active cycle.
  if (fromVersion > 0 && fromVersion < 14) {
    const keepName = 'V2 动态三日减脂保强度周期 (W20–W23)';
    const extraPrograms = await db.getAllAsync<{ id: string }>(
      `SELECT id FROM programs
       WHERE id != 'seed-program-brad-full-cycle'
         AND name != ?
         AND id NOT IN (SELECT program_id FROM current_cycle WHERE is_active = 1)`,
      [keepName],
    );
    for (const prog of extraPrograms) {
      await db.runAsync(
        `UPDATE workout_sessions SET program_day_id = NULL
         WHERE program_day_id IN (
           SELECT pd.id FROM program_days pd
           INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
           WHERE pw.program_id = ?
         )`,
        [prog.id],
      );
      await db.runAsync(
        `DELETE FROM planned_sets
         WHERE planned_exercise_id IN (
           SELECT pe.id FROM planned_exercises pe
           INNER JOIN program_days pd ON pd.id = pe.program_day_id
           INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
           WHERE pw.program_id = ?
         )`,
        [prog.id],
      );
      await db.runAsync(
        `DELETE FROM planned_exercises
         WHERE program_day_id IN (
           SELECT pd.id FROM program_days pd
           INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
           WHERE pw.program_id = ?
         )`,
        [prog.id],
      );
      await db.runAsync(
        `DELETE FROM program_days
         WHERE program_week_id IN (
           SELECT id FROM program_weeks WHERE program_id = ?
         )`,
        [prog.id],
      );
      await db.runAsync('DELETE FROM program_weeks WHERE program_id = ?', [prog.id]);
      await db.runAsync('DELETE FROM current_cycle WHERE program_id = ? AND is_active = 0', [prog.id]);
      await db.runAsync('DELETE FROM programs WHERE id = ?', [prog.id]);
    }
  }

  // v14→v15: Convert V2 Cycle and W19 pull-up loads from 90kg-based total system weight
  // to external added weight.
  if (fromVersion > 0 && fromVersion < 15) {
    const v2ProgramName = 'V2 动态三日减脂保强度周期 (W20–W23)';

    await db.runAsync(
      `UPDATE planned_sets
       SET target_load = CASE
             WHEN target_load >= 90 THEN ROUND((target_load - 90) * 4) / 4
             ELSE target_load
           END,
           base_target_load = CASE
             WHEN base_target_load >= 90 THEN ROUND((base_target_load - 90) * 4) / 4
             ELSE base_target_load
           END
       WHERE planned_exercise_id IN (
         SELECT pe.id
         FROM planned_exercises pe
         INNER JOIN program_days pd ON pd.id = pe.program_day_id
         INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
         INNER JOIN programs p ON p.id = pw.program_id
         INNER JOIN exercises e ON e.id = pe.exercise_id
         WHERE p.name = ?
           AND LOWER(e.name_en) IN ('pull-up', 'neutral-grip pull-up')
       )
         AND (target_load >= 90 OR base_target_load >= 90)`,
      [v2ProgramName],
    );

    await db.runAsync(
      `UPDATE planned_exercises
       SET target_load = CASE
             WHEN target_load >= 90 THEN ROUND((target_load - 90) * 4) / 4
             ELSE target_load
           END,
           notes = CASE
             WHEN notes LIKE '%系统负重约 100–102.5kg（体重 90kg + 外挂 10–12.5kg）%' THEN '外挂 +10–12.5kg ×5–6×2（减载）'
             WHEN notes LIKE '%外挂 +10–12.5kg ×5–6×2（系统约 100–102.5kg）%' THEN '外挂 +10–12.5kg ×5–6×2（减载）'
             WHEN notes LIKE '%体重 90kg + 外挂 20kg ×6×3%' THEN '外挂 +20kg ×6×3'
             ELSE notes
           END
       WHERE id IN (
         SELECT pe.id
         FROM planned_exercises pe
         INNER JOIN program_days pd ON pd.id = pe.program_day_id
         INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
         INNER JOIN programs p ON p.id = pw.program_id
         INNER JOIN exercises e ON e.id = pe.exercise_id
         WHERE p.name = ?
           AND LOWER(e.name_en) IN ('pull-up', 'neutral-grip pull-up')
       )`,
      [v2ProgramName],
    );

    const affectedSessions = await db.getAllAsync<{ id: string; ended_at: string | null }>(
      `SELECT DISTINCT s.id, s.ended_at
       FROM workout_sessions s
       INNER JOIN workout_exercises we ON we.workout_session_id = s.id
       INNER JOIN workout_sets ws ON ws.workout_exercise_id = we.id
       INNER JOIN exercises e ON e.id = we.exercise_id
       WHERE LOWER(e.name_en) IN ('pull-up', 'neutral-grip pull-up')
         AND (ws.planned_weight >= 90 OR ws.actual_weight >= 90)
         AND (
           s.notes LIKE '[Config W19 Day %]%'
           OR s.program_day_id IN (
             SELECT pd.id
             FROM program_days pd
             INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
             INNER JOIN programs p ON p.id = pw.program_id
             WHERE p.name = ?
           )
         )`,
      [v2ProgramName],
    );

    for (const session of affectedSessions) {
      await db.runAsync(
        `UPDATE workout_sets
         SET planned_weight = CASE
               WHEN planned_weight >= 90 THEN ROUND((planned_weight - 90) * 4) / 4
               ELSE planned_weight
             END,
             actual_weight = CASE
               WHEN actual_weight >= 90 THEN ROUND((actual_weight - 90) * 4) / 4
               ELSE actual_weight
             END,
             notes = CASE
               WHEN notes = '系统 110kg（体重 90kg + 外挂 20kg）' THEN '外挂 +20kg'
               WHEN notes = '体重 90kg + 外挂 17.5kg' THEN '外挂 +17.5kg'
               WHEN notes = '体重 90kg + 外挂 20kg' THEN '外挂 +20kg'
               ELSE notes
             END
         WHERE workout_exercise_id IN (
           SELECT we.id
           FROM workout_exercises we
           INNER JOIN exercises e ON e.id = we.exercise_id
           WHERE we.workout_session_id = ?
             AND LOWER(e.name_en) IN ('pull-up', 'neutral-grip pull-up')
         )`,
        [session.id],
      );

      if (session.ended_at !== null) {
        await db.runAsync(
          `UPDATE workout_sessions
           SET total_volume = COALESCE((
             SELECT ROUND(SUM(COALESCE(ws.actual_weight, ws.planned_weight, 0) * COALESCE(ws.actual_reps, ws.planned_reps, 0)))
             FROM workout_exercises we
             INNER JOIN workout_sets ws ON ws.workout_exercise_id = we.id
             WHERE we.workout_session_id = workout_sessions.id
               AND ws.completed = 1
               AND ws.is_warmup = 0
           ), 0)
           WHERE id = ?`,
          [session.id],
        );
      }
    }
  }

  // v17→v18: Update seed-program-brad-full-cycle metadata to 'Adam Powerlifting'
  // and re-run seeders so all upgraded & new built-in programs are automatically
  // seeded for existing users without deleting active V2 cycle or custom programs.
  if (fromVersion > 0 && fromVersion < 18) {
    await db.runAsync(
      `UPDATE programs
       SET name = 'Adam Powerlifting',
           goal = '33 周中高级力量举/增肌大周期（Block A–H），包含竞赛顶组与退阶组、定期块末减载与赛前冲峰。',
           description = 'Adam Powerlifting 33 周大周期模板（已修正 Block C/D 周次顺序、补齐定期减载标记、削减减载/冲峰周冗余辅助容量并清理零值百分比）。',
           template_key = 'brad_33_week_full_cycle',
           instantiation_strategy = 'preserve_structure_recalculate_loads',
           requires_instantiation = 1
       WHERE id = 'seed-program-brad-full-cycle'`,
    );
    await seedExercises(db);
    await seedProgramSummaries(db);
    await seedPrograms(db);
  }

  // v19→v20: Backfill `unitFat` on legacy food items (entries + presets).
  // Idempotent + best-effort: only rows actually missing a finite `unitFat` are written.
  if (fromVersion < 20) {
    await backfillLegacyFoodItemFat(db);
  }

  // v20→v21: Ensure existing planned_sets with an explicit target_load also carry
  // base_target_load so repeated microcycle adjustments never compound drift.
  if (fromVersion < 21) {
    try {
      await db.runAsync(
        `UPDATE planned_sets
         SET base_target_load = target_load
         WHERE target_load IS NOT NULL
           AND target_load > 0
           AND base_target_load IS NULL`,
      );
    } catch {
      // Best-effort backfill: never block migration.
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Only after all DDL, data migrations, and seeding succeed: record the
  //    new schema version.
  // ---------------------------------------------------------------------------
  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await db.runAsync('DELETE FROM schema_version');
    await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [CURRENT_SCHEMA_VERSION]);
  }
};
