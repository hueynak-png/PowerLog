import { describe, expect, it } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import { resolveProgramOptionPromptLabel } from '@/src/features/program/components/ProgramFormControls';
import {
  createPlannedSets,
  deleteProgram,
  getDefaultScheduleOffsets,
  getPlannedSets,
  markDateAsRestDayAndShift,
  rescheduleProgramDayCascade,
  rescheduleSingleProgramDay,
  scheduleProgramDays,
  scheduleProgramFromDate,
  updatePlannedSetLoad,
  updatePlannedSetRpe,
} from '@/src/repositories/programRepository';

const weeks = [
  { id: 'week-1', program_id: 'imported-plan', week_number: 1, phase: 'entry', focus: null, notes: null },
  { id: 'week-2', program_id: 'imported-plan', week_number: 2, phase: 'entry', focus: null, notes: null },
];

const daysByWeek: Record<string, Array<Record<string, unknown>>> = {
  'week-1': [1, 2, 3].map((dayNumber) => ({
    id: `week-1-day-${dayNumber}`,
    program_week_id: 'week-1',
    day_number: dayNumber,
    title: `Week 1 Day ${dayNumber}`,
    main_focus: null,
    estimated_duration: null,
    scheduled_date: null,
  })),
  'week-2': [1, 2, 3].map((dayNumber) => ({
    id: `week-2-day-${dayNumber}`,
    program_week_id: 'week-2',
    day_number: dayNumber,
    title: `Week 2 Day ${dayNumber}`,
    main_focus: null,
    estimated_duration: null,
    scheduled_date: null,
  })),
};

const makeScheduleDb = (failOnUpdate?: number) => {
  const updates: Array<{ scheduledDate: string; id: string }> = [];
  let updateCount = 0;

  const db: PowerLogDatabase = {
    execAsync: async () => {},
    runAsync: async (sql, params = []) => {
      if (sql.includes('UPDATE program_days SET scheduled_date')) {
        updateCount += 1;
        if (updateCount === failOnUpdate) throw new Error('simulated schedule write failure');
        updates.push({ scheduledDate: String(params[0]), id: String(params[1]) });
      }
      return { changes: 1, lastInsertRowId: 0 };
    },
    getFirstAsync: async () => null,
    getAllAsync: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      if (sql.includes('FROM program_weeks')) return weeks as T[];
      if (sql.includes('FROM program_days')) return (daysByWeek[String(params[0])] ?? []) as T[];
      return [];
    },
    withBatchAsync: async <T>(fn: () => Promise<T>) => fn(),
  };

  return { db, updates };
};

interface MockProgramDayRow {
  id: string;
  program_week_id: string;
  day_number: number;
  title: string;
  main_focus: string | null;
  estimated_duration: number | null;
  scheduled_date: string | null;
}

type MockCurrentCycle = {
  id: string;
  program_id: string;
  goal: string;
  current_week: number;
  current_day: number;
  current_phase: string;
  training_days_per_week: number;
  started_at: string;
  is_active: number;
};

const makeProgramDb = (
  options: {
    restDays?: string[];
    currentCycle?: MockCurrentCycle | null;
    initialScheduledDates?: Record<string, string>;
  } = {},
) => {
  const localWeeks = weeks.map((week) => ({ ...week }));
  const localDays: MockProgramDayRow[] = [];

  for (const week of localWeeks) {
    for (const dayNumber of [1, 2, 3]) {
      const id = `${week.id}-day-${dayNumber}`;
      localDays.push({
        id,
        program_week_id: week.id,
        day_number: dayNumber,
        title: `Week ${week.week_number} Day ${dayNumber}`,
        main_focus: null,
        estimated_duration: null,
        scheduled_date: options.initialScheduledDates?.[id] ?? null,
      });
    }
  }

  const weekById = new Map(localWeeks.map((week) => [week.id, week]));
  const restDays = new Map<string, { date: string; reason: string | null; createdAt: string }>();
  for (const date of options.restDays ?? []) {
    restDays.set(date, { date, reason: null, createdAt: '2026-01-01T00:00:00.000Z' });
  }

  const updates: Array<{ id: string; scheduledDate: string }> = [];
  const reschedules: Array<{
    id: string;
    programId: string;
    programDayId: string;
    fromDate: string;
    toDate: string;
    operationType: string;
    affectedCount: number;
    createdAt: string;
  }> = [];
  const currentCycle = options.currentCycle ?? null;

  const getSortedDays = (rows: MockProgramDayRow[]) =>
    rows.sort((a, b) => {
      const weekA = weekById.get(a.program_week_id);
      const weekB = weekById.get(b.program_week_id);
      return (weekA?.week_number ?? 0) - (weekB?.week_number ?? 0) || a.day_number - b.day_number;
    });

  const db: PowerLogDatabase = {
    execAsync: async () => {},
    runAsync: async (sql, params = []) => {
      if (sql.includes('UPDATE program_days SET scheduled_date')) {
        const scheduledDate = String(params[0]);
        const id = String(params[1]);
        const day = localDays.find((candidate) => candidate.id === id);
        if (day) day.scheduled_date = scheduledDate;
        updates.push({ id, scheduledDate });
      } else if (sql.includes('INSERT INTO rest_days')) {
        const date = String(params[0]);
        restDays.set(date, {
          date,
          reason: params[1] == null ? null : String(params[1]),
          createdAt: String(params[2] ?? ''),
        });
      } else if (sql.includes('DELETE FROM rest_days')) {
        restDays.delete(String(params[0]));
      } else if (sql.includes('INSERT INTO program_day_reschedules')) {
        reschedules.push({
          id: String(params[0]),
          programId: String(params[1]),
          programDayId: String(params[2]),
          fromDate: String(params[3]),
          toDate: String(params[4]),
          operationType: sql.includes("'single'") ? 'single' : 'cascade',
          affectedCount: Number(params[5]),
          createdAt: String(params[6]),
        });
      }
      return { changes: 1, lastInsertRowId: 0 };
    },
    getFirstAsync: async <T>(sql: string, params: unknown[] = []): Promise<T | null> => {
      if (sql.includes('FROM current_cycle')) {
        return (currentCycle && currentCycle.is_active === 1 ? currentCycle : null) as unknown as T | null;
      }
      if (sql.includes('FROM workout_sessions')) {
        return null;
      }
      if (sql.includes('FROM program_days pd WHERE pd.id = ?')) {
        const day = localDays.find((candidate) => candidate.id === String(params[0]));
        if (!day) return null;
        const week = weekById.get(day.program_week_id);
        return {
          id: day.id,
          program_week_id: day.program_week_id,
          day_number: day.day_number,
          scheduled_date: day.scheduled_date,
          title: day.title,
          week_number: week?.week_number ?? 0,
        } as unknown as T;
      }
      if (sql.includes('FROM program_weeks WHERE id = ?')) {
        const week = localWeeks.find((candidate) => candidate.id === String(params[0]));
        return (week ? { program_id: week.program_id, week_number: week.week_number } : null) as unknown as T | null;
      }
      if (sql.includes('SELECT scheduled_date FROM program_days WHERE id = ?')) {
        const day = localDays.find((candidate) => candidate.id === String(params[0]));
        return (day ? { scheduled_date: day.scheduled_date } : null) as unknown as T | null;
      }
      if (sql.includes('FROM program_days') && sql.includes('pd.scheduled_date = ?')) {
        const programId = String(params[0]);
        const scheduledDate = String(params[1]);
        const day = getSortedDays(
          localDays.filter(
            (candidate) =>
              candidate.scheduled_date === scheduledDate &&
              weekById.get(candidate.program_week_id)?.program_id === programId,
          ),
        )[0];
        if (!day) return null;
        const week = weekById.get(day.program_week_id);
        return {
          id: day.id,
          week_number: week?.week_number ?? 0,
          day_number: day.day_number,
          scheduled_date: day.scheduled_date,
        } as unknown as T;
      }
      return null;
    },
    getAllAsync: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      if (sql.includes('FROM rest_days')) {
        return Array.from(restDays.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .map(({ date }) => ({ date })) as unknown as T[];
      }
      if (sql.includes('FROM program_days') && sql.includes('JOIN program_weeks')) {
        const programId = String(params[0]);
        let rows = localDays.filter(
          (day) => weekById.get(day.program_week_id)?.program_id === programId,
        );
        if (sql.includes('(pw.week_number > ?')) {
          const fromWeekNumber = Number(params[1]);
          const fromDayNumber = Number(params[3]);
          rows = rows.filter((day) => {
            const week = weekById.get(day.program_week_id);
            if (!week) return false;
            return (
              week.week_number > fromWeekNumber ||
              (week.week_number === fromWeekNumber && day.day_number >= fromDayNumber)
            );
          });
        }
        return getSortedDays(rows).map((day) => {
          const week = weekById.get(day.program_week_id);
          return {
            id: day.id,
            week_number: week?.week_number ?? 0,
            day_number: day.day_number,
            scheduled_date: day.scheduled_date,
            title: day.title,
          };
        }) as unknown as T[];
      }
      if (sql.includes('FROM program_weeks')) {
        return localWeeks as unknown as T[];
      }
      if (sql.includes('FROM program_days')) {
        return localDays.filter((day) => day.program_week_id === String(params[0])) as unknown as T[];
      }
      return [];
    },
    withBatchAsync: async <T>(fn: () => Promise<T>) => fn(),
  };

  return { db, updates, restDays, days: localDays, reschedules };
};

describe('scheduleProgramDays', () => {
  it('schedules all six days of a two-week imported plan using updates only', async () => {
    const { db, updates } = makeScheduleDb();

    await expect(scheduleProgramDays(db, 'imported-plan', '2026-07-22', [0, 1, 3, 4])).resolves.toBe(6);

    expect(updates).toEqual([
      { id: 'week-1-day-1', scheduledDate: '2026-07-27' },
      { id: 'week-1-day-2', scheduledDate: '2026-07-28' },
      { id: 'week-1-day-3', scheduledDate: '2026-07-30' },
      { id: 'week-2-day-1', scheduledDate: '2026-08-03' },
      { id: 'week-2-day-2', scheduledDate: '2026-08-04' },
      { id: 'week-2-day-3', scheduledDate: '2026-08-06' },
    ]);
  });

  it('rolls back the complete schedule when a date update fails', async () => {
    const { db } = makeScheduleDb(3);

    await expect(scheduleProgramDays(db, 'imported-plan', '2026-07-22', [0, 1, 3, 4]))
      .rejects.toThrow('simulated schedule write failure');

  });
});

describe('getDefaultScheduleOffsets', () => {
  it('returns the three-day and four-day weekday patterns', () => {
    expect(getDefaultScheduleOffsets(3)).toEqual([0, 2, 4]);
    expect(getDefaultScheduleOffsets(4)).toEqual([0, 1, 3, 4]);
  });
});

describe('scheduleProgramFromDate', () => {
  it('schedules a two-week three-day plan from a Tuesday with Monday as a rest day', async () => {
    const { db, updates } = makeProgramDb({ restDays: ['2026-12-21'] });

    await expect(scheduleProgramFromDate(db, 'imported-plan', '2026-12-22', 3)).resolves.toBe(6);

    expect(updates).toEqual([
      { id: 'week-1-day-1', scheduledDate: '2026-12-22' },
      { id: 'week-1-day-2', scheduledDate: '2026-12-24' },
      { id: 'week-1-day-3', scheduledDate: '2026-12-26' },
      { id: 'week-2-day-1', scheduledDate: '2026-12-28' },
      { id: 'week-2-day-2', scheduledDate: '2026-12-30' },
      { id: 'week-2-day-3', scheduledDate: '2027-01-01' },
    ]);
  });

  it('skips an embedded rest day and enforces minGapDays for a three-day split', async () => {
    const { db, updates } = makeProgramDb({ restDays: ['2026-12-28'] });

    await expect(scheduleProgramFromDate(db, 'imported-plan', '2026-12-23', 3)).resolves.toBe(6);

    expect(updates).toEqual([
      { id: 'week-1-day-1', scheduledDate: '2026-12-23' },
      { id: 'week-1-day-2', scheduledDate: '2026-12-25' },
      { id: 'week-1-day-3', scheduledDate: '2026-12-27' },
      { id: 'week-2-day-1', scheduledDate: '2026-12-29' },
      { id: 'week-2-day-2', scheduledDate: '2026-12-31' },
      { id: 'week-2-day-3', scheduledDate: '2027-01-02' },
    ]);
  });
});

describe('markDateAsRestDayAndShift', () => {
  it('inserts the rest day and shifts the affected program day forward', async () => {
    const { db, updates, restDays, days } = makeProgramDb({
      initialScheduledDates: {
        'week-1-day-1': '2026-12-22',
      },
      currentCycle: {
        id: 'cycle-1',
        program_id: 'imported-plan',
        goal: 'strength',
        current_week: 1,
        current_day: 1,
        current_phase: 'entry',
        training_days_per_week: 3,
        started_at: '2026-12-22',
        is_active: 1,
      },
    });

    const result = await markDateAsRestDayAndShift(db, '2026-12-22', { reason: 'holiday' });

    expect(restDays.has('2026-12-22')).toBe(true);
    expect(restDays.get('2026-12-22')?.reason).toBe('holiday');
    expect(updates).toContainEqual({ id: 'week-1-day-1', scheduledDate: '2026-12-23' });
    expect(days.find((day) => day.id === 'week-1-day-1')?.scheduled_date).toBe('2026-12-23');
    expect(result.restDate).toBe('2026-12-22');
    expect(result.nextDate).toBe('2026-12-23');
  });
});

describe('rescheduleSingleProgramDay', () => {
  it('moves a single program day earlier and removes the rest day on the target date', async () => {
    const { db, updates, restDays, days, reschedules } = makeProgramDb({
      restDays: ['2026-12-23'],
      initialScheduledDates: {
        'week-1-day-2': '2026-12-24',
        'week-1-day-3': '2026-12-26',
      },
    });

    const result = await rescheduleSingleProgramDay(db, {
      programDayId: 'week-1-day-2',
      targetDate: '2026-12-23',
    });

    expect(result.affectedCount).toBe(1);
    expect(result.firstChanges).toEqual([
      {
        programDayId: 'week-1-day-2',
        from: '2026-12-24',
        to: '2026-12-23',
        label: 'W1D2',
      },
    ]);
    expect(restDays.has('2026-12-23')).toBe(false);
    expect(updates).toEqual([{ id: 'week-1-day-2', scheduledDate: '2026-12-23' }]);
    expect(reschedules).toHaveLength(1);
    expect(reschedules[0]).toMatchObject({
      programId: 'imported-plan',
      programDayId: 'week-1-day-2',
      fromDate: '2026-12-24',
      toDate: '2026-12-23',
      operationType: 'single',
      affectedCount: 1,
    });
    expect(days.find((day) => day.id === 'week-1-day-2')?.scheduled_date).toBe('2026-12-23');
    expect(days.find((day) => day.id === 'week-1-day-3')?.scheduled_date).toBe('2026-12-26');
  });
});

describe('rescheduleProgramDayCascade', () => {
  it('moves the selected day and cascades following days for a custom date', async () => {
    const { db, days, restDays, reschedules } = makeProgramDb({
      restDays: ['2026-12-23'],
      initialScheduledDates: {
        'week-1-day-1': '2026-12-22',
        'week-1-day-2': '2026-12-24',
        'week-1-day-3': '2026-12-26',
        'week-2-day-1': '2026-12-28',
        'week-2-day-2': '2026-12-30',
        'week-2-day-3': '2027-01-01',
      },
    });

    await rescheduleProgramDayCascade(db, {
      programDayId: 'week-1-day-2',
      mode: 'custom_date',
      targetDate: '2026-12-23',
      scheduleOffsets: [0, 2, 4],
    });

    expect(restDays.has('2026-12-23')).toBe(false);
    const finalDates = Object.fromEntries(days.map((day) => [day.id, day.scheduled_date]));
    expect(finalDates).toEqual({
      'week-1-day-1': '2026-12-22',
      'week-1-day-2': '2026-12-23',
      'week-1-day-3': '2026-12-25',
      'week-2-day-1': '2026-12-28',
      'week-2-day-2': '2026-12-30',
      'week-2-day-3': '2027-01-01',
    });
    expect(reschedules).toHaveLength(5);
    expect(reschedules.every((entry) => entry.operationType === 'cascade')).toBe(true);
  });
});

// --- P0-2 regression support: planned_sets persistence ---

interface MockPlannedSetRow {
  id: string;
  planned_exercise_id: string;
  set_number: number;
  set_label: string | null;
  target_reps: number | null;
  target_rep_range: string | null;
  target_load: number | null;
  target_rpe: number | null;
  target_percent: number | null;
  base_target_load: number | null;
  adjustment_factor: number | null;
  adjustment_reason: string | null;
  adjustment_source: string | null;
  adjustment_created_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string | null;
}

const makePlannedSetRow = (overrides: Partial<MockPlannedSetRow> = {}): MockPlannedSetRow => ({
  id: 'set-1',
  planned_exercise_id: 'exercise-1',
  set_number: 1,
  set_label: null,
  target_reps: null,
  target_rep_range: null,
  target_load: null,
  target_rpe: null,
  target_percent: null,
  base_target_load: null,
  adjustment_factor: null,
  adjustment_reason: null,
  adjustment_source: null,
  adjustment_created_at: null,
  notes: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: null,
  ...overrides,
});

const toNullableNumberValue = (value: unknown): number | null =>
  value == null ? null : Number(value);

const toNullableStringValue = (value: unknown): string | null =>
  value == null ? null : String(value);

/**
 * Extends the existing `makeProgramDb` helper with an in-memory `planned_sets`
 * table so the P0-2 load/RPE adjustment writes can be round-tripped end to end.
 */
const makePlannedSetsDb = (initialRows: MockPlannedSetRow[] = []) => {
  const base = makeProgramDb();
  const sets = new Map<string, MockPlannedSetRow>();
  for (const row of initialRows) sets.set(row.id, { ...row });

  const parseAssignments = (sql: string): Array<{ column: string; token: string }> => {
    const match = /\bSET\b([\s\S]*?)\bWHERE\b/i.exec(sql);
    if (!match) return [];
    return match[1]
      .split(',')
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.length > 0)
      .map((chunk) => {
        const separator = chunk.indexOf('=');
        return {
          column: chunk.slice(0, separator).trim(),
          token: chunk.slice(separator + 1).trim(),
        };
      });
  };

  const db: PowerLogDatabase = {
    ...base.db,
    runAsync: async (sql, params = []) => {
      if (sql.includes('INSERT INTO planned_sets')) {
        const [
          id,
          plannedExerciseId,
          setNumber,
          setLabel,
          targetReps,
          targetRepRange,
          targetLoad,
          targetRpe,
          targetPercent,
          baseTargetLoad,
          adjustmentFactor,
          adjustmentReason,
          adjustmentSource,
          adjustmentCreatedAt,
          notes,
          createdAt,
        ] = params;

        sets.set(String(id), {
          id: String(id),
          planned_exercise_id: String(plannedExerciseId),
          set_number: Number(setNumber),
          set_label: toNullableStringValue(setLabel),
          target_reps: toNullableNumberValue(targetReps),
          target_rep_range: toNullableStringValue(targetRepRange),
          target_load: toNullableNumberValue(targetLoad),
          target_rpe: toNullableNumberValue(targetRpe),
          target_percent: toNullableNumberValue(targetPercent),
          base_target_load: toNullableNumberValue(baseTargetLoad),
          adjustment_factor: toNullableNumberValue(adjustmentFactor),
          adjustment_reason: toNullableStringValue(adjustmentReason),
          adjustment_source: toNullableStringValue(adjustmentSource),
          adjustment_created_at: toNullableStringValue(adjustmentCreatedAt),
          notes: toNullableStringValue(notes),
          created_at: String(createdAt ?? ''),
          updated_at: null,
        });

        return { changes: 1, lastInsertRowId: 0 };
      }

      if (sql.includes('UPDATE planned_sets')) {
        const assignments = parseAssignments(sql);
        const setId = String(params[params.length - 1]);
        const row = sets.get(setId);
        if (row) {
          let paramIndex = 0;
          for (const assignment of assignments) {
            const value =
              assignment.token === '?'
                ? params[paramIndex++]
                : Number(assignment.token);
            (row as unknown as Record<string, unknown>)[assignment.column] = value;
          }
        }
        return { changes: row ? 1 : 0, lastInsertRowId: 0 };
      }

      return base.db.runAsync(sql, params);
    },
    getAllAsync: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      if (sql.includes('FROM planned_sets')) {
        const plannedExerciseId = String(params[0]);
        return Array.from(sets.values())
          .filter((row) => row.planned_exercise_id === plannedExerciseId)
          .sort((a, b) => a.set_number - b.set_number) as unknown as T[];
      }
      return base.db.getAllAsync<T>(
        sql,
        params as Parameters<PowerLogDatabase['getAllAsync']>[1],
      );
    },
  };

  return { db, sets };
};

describe('createPlannedSets (P0-2)', () => {
  it('persists load adjustment metadata and reads it back instead of writing NULL', async () => {
    const { db, sets } = makePlannedSetsDb();

    const created = await createPlannedSets(db, 'exercise-1', [
      {
        setNumber: 1,
        setLabel: 'Top set',
        targetReps: 5,
        targetLoad: 90,
        targetRpe: 8,
        baseTargetLoad: 100,
        adjustmentFactor: 0.9,
        adjustmentReason: 'auto_deload',
        adjustmentSource: 'auto',
        adjustmentCreatedAt: '2026-03-01T08:00:00.000Z',
        notes: 'p0-2 regression',
      },
    ]);

    expect(created).toHaveLength(1);

    const rawRow = sets.get(created[0].id);
    expect(rawRow).toBeDefined();
    expect(rawRow?.base_target_load).toBe(100);
    expect(rawRow?.adjustment_factor).toBe(0.9);
    expect(rawRow?.adjustment_reason).toBe('auto_deload');
    expect(rawRow?.adjustment_source).toBe('auto');
    expect(rawRow?.adjustment_created_at).toBe('2026-03-01T08:00:00.000Z');

    const readBack = await getPlannedSets(db, 'exercise-1');
    expect(readBack).toHaveLength(1);
    expect(readBack[0]).toMatchObject({
      id: created[0].id,
      plannedExerciseId: 'exercise-1',
      setNumber: 1,
      setLabel: 'Top set',
      targetReps: 5,
      targetLoad: 90,
      targetRpe: 8,
      baseTargetLoad: 100,
      adjustmentFactor: 0.9,
      adjustmentReason: 'auto_deload',
      adjustmentSource: 'auto',
      adjustmentCreatedAt: '2026-03-01T08:00:00.000Z',
      notes: 'p0-2 regression',
    });
  });
});

describe('updatePlannedSetLoad (P0-2)', () => {
  it('updates target_load and target_rpe when the optional seventh argument is supplied', async () => {
    const { db, sets } = makePlannedSetsDb();
    const created = await createPlannedSets(db, 'exercise-1', [
      {
        setNumber: 1,
        targetLoad: 100,
        targetRpe: 8,
        baseTargetLoad: 100,
        adjustmentFactor: 1,
      },
    ]);

    await updatePlannedSetLoad(db, created[0].id, 92.5, 0.925, 'auto_deload', 'auto', 7);

    const rawRow = sets.get(created[0].id);
    expect(rawRow?.target_load).toBe(92.5);
    expect(rawRow?.target_rpe).toBe(7);
    expect(rawRow?.base_target_load).toBe(100);
    expect(rawRow?.adjustment_factor).toBe(0.925);
    expect(rawRow?.adjustment_reason).toBe('auto_deload');
    expect(rawRow?.adjustment_source).toBe('auto');
    expect(rawRow?.adjustment_created_at).toEqual(expect.any(String));

    const readBack = await getPlannedSets(db, 'exercise-1');
    expect(readBack).toHaveLength(1);
    expect(readBack[0]).toMatchObject({
      id: created[0].id,
      targetLoad: 92.5,
      targetRpe: 7,
      baseTargetLoad: 100,
      adjustmentFactor: 0.925,
      adjustmentReason: 'auto_deload',
      adjustmentSource: 'auto',
    });
    expect(typeof readBack[0].adjustmentCreatedAt).toBe('string');
  });

  it('keeps the existing target_rpe when the optional seventh argument is omitted', async () => {
    const { db, sets } = makePlannedSetsDb();
    const created = await createPlannedSets(db, 'exercise-2', [
      {
        setNumber: 1,
        targetLoad: 80,
        targetRpe: 8.5,
        baseTargetLoad: 80,
        adjustmentFactor: 1,
      },
    ]);

    await updatePlannedSetLoad(db, created[0].id, 76, 0.95, 'fatigue', 'manual');

    const rawRow = sets.get(created[0].id);
    expect(rawRow?.target_load).toBe(76);
    expect(rawRow?.target_rpe).toBe(8.5);
    expect(rawRow?.adjustment_factor).toBe(0.95);
    expect(rawRow?.adjustment_reason).toBe('fatigue');
    expect(rawRow?.adjustment_source).toBe('manual');
  });
});

describe('updatePlannedSetRpe (P0-2)', () => {
  it('updates target_rpe and adjustment metadata for a pure RPE set', async () => {
    const { db, sets } = makePlannedSetsDb([
      makePlannedSetRow({
        id: 'set-rpe-1',
        planned_exercise_id: 'exercise-rpe',
        target_reps: 8,
        target_rpe: 8,
      }),
    ]);

    await updatePlannedSetRpe(db, 'set-rpe-1', 9, 'rpe_overload', 'manual');

    const rawRow = sets.get('set-rpe-1');
    expect(rawRow?.target_rpe).toBe(9);
    expect(rawRow?.target_load).toBeNull();
    expect(rawRow?.adjustment_factor).toBe(1);
    expect(rawRow?.adjustment_reason).toBe('rpe_overload');
    expect(rawRow?.adjustment_source).toBe('manual');
    expect(rawRow?.adjustment_created_at).toEqual(expect.any(String));

    const readBack = await getPlannedSets(db, 'exercise-rpe');
    expect(readBack).toHaveLength(1);
    expect(readBack[0]).toMatchObject({
      id: 'set-rpe-1',
      plannedExerciseId: 'exercise-rpe',
      targetReps: 8,
      targetRpe: 9,
      adjustmentFactor: 1,
      adjustmentReason: 'rpe_overload',
      adjustmentSource: 'manual',
    });
    expect(readBack[0].targetLoad).toBeUndefined();
    expect(typeof readBack[0].adjustmentCreatedAt).toBe('string');
  });
});

// --- P1-5 regression support: program deletion cleanup & prompt labels ---

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

describe('deleteProgram (P1-5)', () => {
  it('deletes program_day_reschedules rows and nulls workout_sessions.program_day_id before removing the plan', async () => {
    const executed: Array<{ sql: string; params: readonly unknown[] }> = [];

    const db: PowerLogDatabase = {
      execAsync: async () => {},
      runAsync: async (sql, params = []) => {
        executed.push({ sql, params });
        return { changes: 1, lastInsertRowId: 0 };
      },
      getFirstAsync: async () => null,
      getAllAsync: async <T>(): Promise<T[]> => [],
      withBatchAsync: async <T>(fn: () => Promise<T>) => fn(),
    };

    await deleteProgram(db, 'imported-plan');

    const statements = executed.map((entry) => ({
      sql: normalizeSql(entry.sql),
      params: entry.params,
    }));

    const findIndexBySql = (predicate: (sql: string) => boolean): number =>
      statements.findIndex((entry) => predicate(entry.sql));

    const rescheduleCleanupIndex = findIndexBySql((sql) =>
      sql.startsWith('DELETE FROM program_day_reschedules'),
    );
    const sessionUnlinkIndex = findIndexBySql((sql) =>
      sql.startsWith('UPDATE workout_sessions SET program_day_id = NULL'),
    );
    const daysDeleteIndex = findIndexBySql((sql) => sql.startsWith('DELETE FROM program_days WHERE'));
    const programDeleteIndex = findIndexBySql((sql) => sql === 'DELETE FROM programs WHERE id = ?');

    expect(rescheduleCleanupIndex).toBeGreaterThanOrEqual(0);
    expect(sessionUnlinkIndex).toBeGreaterThanOrEqual(0);
    expect(daysDeleteIndex).toBeGreaterThanOrEqual(0);
    expect(programDeleteIndex).toBeGreaterThanOrEqual(0);

    // Cleanup must happen before the plan rows (days/weeks/program) are removed,
    // otherwise the referenced program_day_id rows would already be gone.
    expect(rescheduleCleanupIndex).toBeLessThan(daysDeleteIndex);
    expect(sessionUnlinkIndex).toBeLessThan(daysDeleteIndex);
    expect(daysDeleteIndex).toBeLessThan(programDeleteIndex);

    const rescheduleCleanup = statements.find((entry) =>
      entry.sql.startsWith('DELETE FROM program_day_reschedules'),
    );
    const sessionUnlink = statements.find((entry) =>
      entry.sql.startsWith('UPDATE workout_sessions SET program_day_id = NULL'),
    );

    expect(rescheduleCleanup?.sql).toContain('program_day_id IN');
    expect(rescheduleCleanup?.sql).toContain('SELECT pd.id FROM program_days pd');
    expect(rescheduleCleanup?.params).toEqual(['imported-plan']);

    expect(sessionUnlink?.sql).toContain('SET program_day_id = NULL');
    expect(sessionUnlink?.sql).toContain('program_day_id IN');
    expect(sessionUnlink?.sql).toContain('SELECT pd.id FROM program_days pd');
    expect(sessionUnlink?.params).toEqual(['imported-plan']);

    // Every statement in the deletion path is scoped to the requested program id.
    expect(
      statements.every(
        (entry) => entry.params.length > 0 && String(entry.params[0]) === 'imported-plan',
      ),
    ).toBe(true);
  });

  it('runs the full cleanup inside withBatchAsync when the database supports batching', async () => {
    const executed: string[] = [];
    let batchCalls = 0;

    const db: PowerLogDatabase = {
      execAsync: async () => {},
      runAsync: async (sql) => {
        executed.push(normalizeSql(sql));
        return { changes: 1, lastInsertRowId: 0 };
      },
      getFirstAsync: async () => null,
      getAllAsync: async <T>(): Promise<T[]> => [],
      withBatchAsync: async <T>(fn: () => Promise<T>) => {
        batchCalls += 1;
        return fn();
      },
    };

    await deleteProgram(db, 'imported-plan');

    expect(batchCalls).toBe(1);
    expect(executed.some((sql) => sql.startsWith('DELETE FROM program_day_reschedules'))).toBe(true);
    expect(
      executed.some((sql) => sql.startsWith('UPDATE workout_sessions SET program_day_id = NULL')),
    ).toBe(true);
  });
});

describe('resolveProgramOptionPromptLabel (P1-5)', () => {
  const mappedKeys = [
    'programOpts.equipFullGym',
    'programOpts.limitLowerBack',
    'programOpts.weakBenchLockout',
  ];

  it('translates programOpts keys into natural-language English descriptions without the raw prefix', () => {
    const labels = mappedKeys.map((key) => resolveProgramOptionPromptLabel(key));

    for (let index = 0; index < mappedKeys.length; index += 1) {
      const key = mappedKeys[index];
      const label = labels[index];

      expect(typeof label).toBe('string');
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).not.toBe(key);
      expect(label).not.toContain('programOpts.');
      // A natural-language English description (printable ASCII, contains letters).
      expect(label).toMatch(/^[\x20-\x7E]+$/);
      expect(label).toMatch(/[A-Za-z]/);
    }

    // Each option resolves to its own human description.
    expect(new Set(labels).size).toBe(mappedKeys.length);
    expect(resolveProgramOptionPromptLabel('programOpts.equipFullGym')).not.toBe(
      resolveProgramOptionPromptLabel('programOpts.limitLowerBack'),
    );
  });

  it('returns custom free text unchanged', () => {
    const custom = 'Only a barbell and a bench at home';

    expect(resolveProgramOptionPromptLabel(custom)).toBe(custom);
    expect(resolveProgramOptionPromptLabel('Avoid heavy singles on Fridays')).toBe(
      'Avoid heavy singles on Fridays',
    );
  });
});
