import { formatLocalDate, getWeekStart, parseLocalDate } from '@/src/lib/date';
import { scheduleProgramFromDate, setRestDay } from '@/src/repositories/programRepository';

import { seedExercises } from './seedExercises';
import { seedPrograms } from './seedPrograms';
import { seedProgramSummaries } from './seedProgramSummaries';
import type { PowerLogDatabase } from './types';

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

/**
 * Legacy pre-seed data repairs for backups restored from schema versions < 10.
 * Kept intact so old backups upgrade seamlessly.
 */
export const runPreSeedLegacyMigrations = async (
  db: PowerLogDatabase,
  fromVersion: number,
): Promise<void> => {
  // v6→v7 (also covers any earlier version): fix the UTC-misdated workout.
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
  // v9→v10: add planned_sets table — clear Brad so seedPrograms re-seeds it with structured set data.
  if (fromVersion > 0 && fromVersion < 10) {
    await db.runAsync(`UPDATE planned_exercises SET target_reps = 10 WHERE target_reps = 45879`);
    await db.runAsync(`UPDATE planned_exercises SET target_reps = 12 WHERE target_reps = 45942`);
    await db.runAsync(`UPDATE workout_sets SET planned_reps = 10 WHERE planned_reps = 45879`);
    await db.runAsync(`UPDATE workout_sets SET planned_reps = 12 WHERE planned_reps = 45942`);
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
};

/**
 * Legacy post-seed data repairs for backups restored from schema versions < 18.
 * Kept intact so old backups upgrade seamlessly.
 */
export const runPostSeedLegacyMigrations = async (
  db: PowerLogDatabase,
  fromVersion: number,
): Promise<void> => {
  // v10→v11: Backfill Brad seed template metadata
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

  // v14→v15: Convert V2 Cycle and W19 pull-up loads from 90kg-based total system weight to external added weight.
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

  // v17→v18: Update seed-program-brad-full-cycle metadata to 'Adam Powerlifting' and re-run seeders.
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
};
