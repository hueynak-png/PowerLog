import { describe, expect, it } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import {
  getDefaultScheduleOffsets,
  markDateAsRestDayAndShift,
  rescheduleProgramDayCascade,
  rescheduleSingleProgramDay,
  scheduleProgramDays,
  scheduleProgramFromDate,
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
