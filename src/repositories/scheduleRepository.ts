import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type {
  CurrentCycle,
  CyclePhase,
  ProgramDay,
  ProgramWeek,
} from '@/src/domain/types';
import {
  formatLocalDate,
  getFirstTrainingOffset,
  getWeekStart,
  parseLocalDate,
} from '@/src/lib/date';
import generateId from '@/src/lib/uuid';

interface ProgramWeekRow {
  id: string;
  program_id: string;
  week_number: number;
  phase: string;
  focus: string | null;
  notes: string | null;
}

interface ProgramDayRow {
  id: string;
  program_week_id: string;
  day_number: number;
  title: string;
  main_focus: string | null;
  estimated_duration: number | null;
  scheduled_date: string | null;
}

interface CurrentCycleRow {
  id: string;
  program_id: string;
  goal: string;
  current_week: number;
  current_day: number;
  current_phase: string;
  training_days_per_week: number;
  started_at: string;
  is_active: number;
}

const toProgramWeek = (row: ProgramWeekRow): ProgramWeek => ({
  id: row.id,
  programId: row.program_id,
  weekNumber: row.week_number,
  phase: row.phase as CyclePhase,
  focus: row.focus ?? undefined,
  notes: row.notes ?? undefined,
});

const toProgramDay = (row: ProgramDayRow): ProgramDay => ({
  id: row.id,
  programWeekId: row.program_week_id,
  dayNumber: row.day_number,
  title: row.title,
  mainFocus: row.main_focus ?? undefined,
  estimatedDuration: row.estimated_duration ?? undefined,
  scheduledDate: row.scheduled_date ?? undefined,
});

const toCurrentCycle = (row: CurrentCycleRow): CurrentCycle => ({
  id: row.id,
  programId: row.program_id,
  goal: row.goal,
  currentWeek: row.current_week,
  currentDay: row.current_day,
  currentPhase: row.current_phase as CyclePhase,
  trainingDaysPerWeek: row.training_days_per_week,
  startedAt: row.started_at,
  isActive: row.is_active === 1,
});

// --- Current Cycle ---

export const getCurrentCycle = async (
  db: SQLiteDatabase,
): Promise<CurrentCycle | null> => {
  const row = await db.getFirstAsync<CurrentCycleRow>(
    'SELECT * FROM current_cycle WHERE is_active = 1 LIMIT 1',
  );
  return row ? toCurrentCycle(row) : null;
};

export const setCurrentCycle = async (
  db: SQLiteDatabase,
  cycle: Omit<CurrentCycle, 'id'>,
): Promise<CurrentCycle> => {
  const id = generateId();
  const apply = async () => {
    await deactivateCurrentCycle(db);
    await db.runAsync(
      `INSERT INTO current_cycle (
        id, program_id, goal, current_week, current_day, current_phase,
        training_days_per_week, started_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        cycle.programId,
        cycle.goal,
        cycle.currentWeek,
        cycle.currentDay,
        cycle.currentPhase,
        cycle.trainingDaysPerWeek,
        cycle.startedAt,
        cycle.isActive ? 1 : 0,
      ],
    );
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(apply);
  } else {
    await apply();
  }

  return { id, ...cycle };
};

export const updateCurrentCycle = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<CurrentCycle>,
): Promise<void> => {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.goal !== undefined) {
    fields.push('goal = ?');
    values.push(updates.goal);
  }
  if (updates.currentWeek !== undefined) {
    fields.push('current_week = ?');
    values.push(updates.currentWeek);
  }
  if (updates.currentDay !== undefined) {
    fields.push('current_day = ?');
    values.push(updates.currentDay);
  }
  if (updates.currentPhase !== undefined) {
    fields.push('current_phase = ?');
    values.push(updates.currentPhase);
  }
  if (updates.trainingDaysPerWeek !== undefined) {
    fields.push('training_days_per_week = ?');
    values.push(updates.trainingDaysPerWeek);
  }
  if (updates.isActive !== undefined) {
    fields.push('is_active = ?');
    values.push(updates.isActive ? 1 : 0);
  }

  if (fields.length === 0) return;

  values.push(id);
  await db.runAsync(
    `UPDATE current_cycle SET ${fields.join(', ')} WHERE id = ?`,
    values,
  );
};

export const deactivateCurrentCycle = async (
  db: SQLiteDatabase,
): Promise<void> => {
  await db.runAsync('UPDATE current_cycle SET is_active = 0 WHERE is_active = 1');
};

// --- Rest Days ---

export interface RestDayEntry {
  date: string;
  reason: string | null;
  createdAt: string;
}

interface RestDayRow {
  date: string;
  reason: string | null;
  created_at: string;
}

const toRestDayEntry = (row: RestDayRow): RestDayEntry => ({
  date: row.date,
  reason: row.reason ?? null,
  createdAt: row.created_at,
});

export const getDefaultScheduleOffsets = (trainingDaysPerWeek?: number | null): number[] => {
  switch (trainingDaysPerWeek) {
    case 2:
      return [0, 3];
    case 3:
      return [0, 2, 4];
    case 5:
      return [0, 1, 2, 3, 4];
    case 6:
      return [0, 1, 2, 3, 4, 5];
    case 7:
      return [0, 1, 2, 3, 4, 5, 6];
    case 4:
    default:
      return [0, 1, 3, 4];
  }
};

export const getRestDaysByMonth = async (
  db: SQLiteDatabase,
  year: number,
  month: number,
): Promise<RestDayEntry[]> => {
  const monthStr = `${year}-${String(month).padStart(2, '0')}`;
  const start = `${monthStr}-01`;
  const end = `${monthStr}-31`;
  try {
    const rows = await db.getAllAsync<RestDayRow>(
      'SELECT date, reason, created_at FROM rest_days WHERE date >= ? AND date <= ? ORDER BY date ASC',
      [start, end],
    );
    return rows.map(toRestDayEntry);
  } catch {
    return [];
  }
};

export const getRestDayByDate = async (
  db: SQLiteDatabase,
  date: string,
): Promise<RestDayEntry | null> => {
  try {
    const row = await db.getFirstAsync<RestDayRow>(
      'SELECT date, reason, created_at FROM rest_days WHERE date = ? LIMIT 1',
      [date],
    );
    return row ? toRestDayEntry(row) : null;
  } catch {
    return null;
  }
};

export const getAllRestDayDates = async (db: SQLiteDatabase): Promise<Set<string>> => {
  try {
    const rows = await db.getAllAsync<{ date: string }>(
      'SELECT date FROM rest_days ORDER BY date ASC',
    );
    return new Set(rows.map((row) => row.date));
  } catch {
    return new Set();
  }
};

export const setRestDay = async (
  db: SQLiteDatabase,
  date: string,
  reason?: string | null,
): Promise<void> => {
  const now = new Date().toISOString();
  try {
    await db.runAsync(
      `INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`,
      [date, reason ?? null, now],
    );
  } catch {
    // Ignore when legacy mock DBs lack the rest_days table.
  }
};

export const removeRestDay = async (
  db: SQLiteDatabase,
  date: string,
): Promise<void> => {
  try {
    await db.runAsync('DELETE FROM rest_days WHERE date = ?', [date]);
  } catch {
    // Ignore when legacy mock DBs lack the rest_days table.
  }
};

export const getUncompletedScheduledDates = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<Set<string>> => {
  try {
    const rows = await db.getAllAsync<{ scheduled_date: string }>(
      `SELECT DISTINCT pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ? AND pd.scheduled_date IS NOT NULL AND ws.id IS NULL`,
      [programId],
    );
    return new Set(rows.map((row) => row.scheduled_date));
  } catch {
    return new Set();
  }
};

// --- Cycle Day Navigation & Schedule Queries ---

export const getProgramWeek = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
): Promise<ProgramWeek | null> => {
  const row = await db.getFirstAsync<ProgramWeekRow>(
    'SELECT * FROM program_weeks WHERE program_id = ? AND week_number = ? LIMIT 1',
    [programId, weekNumber],
  );
  return row ? toProgramWeek(row) : null;
};

export const getProgramDayByWeekDay = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
  dayNumber: number,
): Promise<ProgramDay | null> => {
  const row = await db.getFirstAsync<ProgramDayRow>(
    `SELECT pd.* FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ? AND pw.week_number = ? AND pd.day_number = ?
     LIMIT 1`,
    [programId, weekNumber, dayNumber],
  );
  return row ? toProgramDay(row) : null;
};

export const getProgramDayContext = async (
  db: SQLiteDatabase,
  programDayId: string,
): Promise<{ programId: string; weekNumber: number; phase: CyclePhase; dayNumber: number } | null> => {
  const row = await db.getFirstAsync<{ program_id: string; week_number: number; phase: string; day_number: number }>(
    `SELECT pw.program_id, pw.week_number, pw.phase, pd.day_number
     FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pd.id = ? LIMIT 1`,
    [programDayId],
  );
  if (!row) return null;
  return {
    programId: row.program_id,
    weekNumber: row.week_number,
    phase: row.phase as CyclePhase,
    dayNumber: row.day_number,
  };
};

export const getProgramDaysForWeek = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
): Promise<ProgramDay[]> => {
  const rows = await db.getAllAsync<ProgramDayRow>(
    `SELECT pd.* FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ? AND pw.week_number = ?
     ORDER BY pd.day_number`,
    [programId, weekNumber],
  );
  return rows.map(toProgramDay);
};

export const getAvailableTrainingDays = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<ProgramDay[]> => {
  let days = await getProgramDaysForWeek(db, programId, 1);
  if (days.length > 0) return days;

  const weekRows = await db.getAllAsync<ProgramWeekRow>(
    'SELECT * FROM program_weeks WHERE program_id = ? ORDER BY week_number',
    [programId],
  );
  for (const week of weekRows) {
    days = await getProgramDaysForWeek(db, programId, week.week_number);
    if (days.length > 0) return days;
  }

  return [];
};

export const scheduleProgramDays = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  scheduleOffsets: number[] = [0, 1, 3, 4],
): Promise<number> => {
  const startDateObj = parseLocalDate(startDate);
  const startOffset = getFirstTrainingOffset(startDate, scheduleOffsets);
  const weekRows = await db.getAllAsync<ProgramWeekRow>(
    'SELECT * FROM program_weeks WHERE program_id = ? ORDER BY week_number',
    [programId],
  );
  const updates: Array<{ id: string; scheduledDate: string }> = [];

  for (const week of weekRows) {
    const dayRows = await db.getAllAsync<ProgramDayRow>(
      'SELECT * FROM program_days WHERE program_week_id = ? ORDER BY day_number',
      [week.id],
    );
    const weekOffset = (week.week_number - 1) * 7;

    for (const day of dayRows) {
      const dayOffset = scheduleOffsets[(day.day_number - 1) % scheduleOffsets.length] ?? (day.day_number - 1);
      const scheduledDate = new Date(startDateObj);
      scheduledDate.setDate(scheduledDate.getDate() + startOffset + weekOffset + dayOffset);
      updates.push({ id: day.id, scheduledDate: formatLocalDate(scheduledDate) });
    }
  }

  const writeSchedule = async () => {
    for (const update of updates) {
      await db.runAsync(
        'UPDATE program_days SET scheduled_date = ? WHERE id = ?',
        [update.scheduledDate, update.id],
      );
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(writeSchedule);
  else await writeSchedule();

  return updates.length;
};

interface ScheduleRow {
  id: string;
  week_number: number;
  day_number: number;
  scheduled_date: string | null;
}

export const scheduleProgramFromDate = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  trainingDaysPerWeek?: number | null,
  options?: { scheduleOffsets?: number[]; fromWeekNumber?: number; fromDayNumber?: number },
): Promise<number> => {
  const fromWeekNumber = options?.fromWeekNumber;
  const fromDayNumber = options?.fromDayNumber ?? 1;

  let rows: ScheduleRow[];
  if (fromWeekNumber != null) {
    rows = await db.getAllAsync<ScheduleRow>(
      `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ?
         AND (pw.week_number > ? OR (pw.week_number = ? AND pd.day_number >= ?))
         AND ws.id IS NULL
       ORDER BY pw.week_number ASC, pd.day_number ASC`,
      [programId, fromWeekNumber, fromWeekNumber, fromDayNumber],
    );
  } else {
    rows = await db.getAllAsync<ScheduleRow>(
      `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ? AND ws.id IS NULL
       ORDER BY pw.week_number ASC, pd.day_number ASC`,
      [programId],
    );
  }

  if (rows.length === 0) return 0;

  const restDates = await getAllRestDayDates(db);

  let offsets = [
    ...(options?.scheduleOffsets ?? getDefaultScheduleOffsets(trainingDaysPerWeek)),
  ].sort((a, b) => a - b);
  if (offsets.length === 0) offsets = [0, 1, 3, 4];

  const minGapDays = offsets.length <= 3 ? 2 : 1;

  const anchorDate = parseLocalDate(startDate);
  let anchorGuard = 0;
  while (restDates.has(formatLocalDate(anchorDate)) && anchorGuard < 30) {
    anchorDate.setDate(anchorDate.getDate() + 1);
    anchorGuard++;
  }

  const baseWeekMonday = getWeekStart(anchorDate);
  const firstWeekNum = rows[0].week_number;
  const firstSlotOffset = offsets[(rows[0].day_number - 1) % offsets.length] ?? 0;

  const updates: Array<{ id: string; scheduledDate: string; oldDate: string | null }> = [];
  let lastDate: Date | null = null;

  for (const row of rows) {
    const weekDiff = row.week_number - firstWeekNum;
    const slotOffset = offsets[(row.day_number - 1) % offsets.length] ?? (row.day_number - 1);

    let candidate: Date;
    if (weekDiff === 0) {
      candidate = new Date(anchorDate);
      candidate.setDate(candidate.getDate() + Math.max(0, slotOffset - firstSlotOffset));
    } else {
      candidate = new Date(baseWeekMonday);
      candidate.setDate(candidate.getDate() + weekDiff * 7 + slotOffset);
    }

    if (lastDate !== null) {
      const minAllowed = new Date(lastDate);
      minAllowed.setDate(minAllowed.getDate() + minGapDays);
      if (candidate.getTime() < minAllowed.getTime()) {
        candidate = minAllowed;
      }
    }

    let restGuard = 0;
    while (restDates.has(formatLocalDate(candidate)) && restGuard < 30) {
      candidate.setDate(candidate.getDate() + 1);
      restGuard++;
    }

    lastDate = new Date(candidate);
    updates.push({
      id: row.id,
      scheduledDate: formatLocalDate(candidate),
      oldDate: row.scheduled_date,
    });
  }

  const writeSchedule = async () => {
    for (const update of updates) {
      await db.runAsync(
        'UPDATE program_days SET scheduled_date = ? WHERE id = ?',
        [update.scheduledDate, update.id],
      );
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(writeSchedule);
  else await writeSchedule();

  return updates.length;
};

export const markDateAsRestDayAndShift = async (
  db: SQLiteDatabase,
  date: string,
  options?: { reason?: string | null },
): Promise<{ restDate: string; shiftedCount: number; nextDate: string | null }> => {
  await setRestDay(db, date, options?.reason ?? null);

  const activeCycle = await getCurrentCycle(db);
  if (!activeCycle) {
    return { restDate: date, shiftedCount: 0, nextDate: null };
  }

  const hit = await db.getFirstAsync<{
    id: string;
    week_number: number;
    day_number: number;
    scheduled_date: string | null;
  }>(
    `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
     WHERE pw.program_id = ? AND pd.scheduled_date = ? AND ws.id IS NULL
     ORDER BY pw.week_number ASC, pd.day_number ASC
     LIMIT 1`,
    [activeCycle.programId, date],
  );

  if (!hit) {
    return { restDate: date, shiftedCount: 0, nextDate: null };
  }

  const nextDayObj = parseLocalDate(date);
  nextDayObj.setDate(nextDayObj.getDate() + 1);

  const shiftedCount = await scheduleProgramFromDate(
    db,
    activeCycle.programId,
    formatLocalDate(nextDayObj),
    activeCycle.trainingDaysPerWeek,
    { fromWeekNumber: hit.week_number, fromDayNumber: hit.day_number },
  );

  const updated = await db.getFirstAsync<{ scheduled_date: string | null }>(
    'SELECT scheduled_date FROM program_days WHERE id = ?',
    [hit.id],
  );

  return {
    restDate: date,
    shiftedCount,
    nextDate: updated?.scheduled_date ?? null,
  };
};

export const getProgramDaysByScheduledDateRange = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  endDate: string,
): Promise<Array<ProgramDay & { weekNumber: number; weekPhase: CyclePhase }>> => {
  const rows = await db.getAllAsync<
    ProgramDayRow & { week_number: number; week_phase: string | null }
  >(
    `SELECT pd.*, pw.week_number, pw.phase AS week_phase
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
       AND pd.scheduled_date >= ?
       AND pd.scheduled_date <= ?
     ORDER BY pd.scheduled_date ASC, pw.week_number ASC, pd.day_number ASC`,
    [programId, startDate, endDate],
  );
  return rows.map((row) => ({
    ...toProgramDay(row),
    weekNumber: row.week_number,
    weekPhase: (row.week_phase as CyclePhase) ?? 'accumulation',
  }));
};

export const getScheduledProgramDaysByDate = async (
  db: SQLiteDatabase,
  date: string,
): Promise<Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>> => {
  const rows = await db.getAllAsync<
    ProgramDayRow & {
      program_name: string;
      program_id: string;
      week_number: number;
      exercise_count: number;
    }
  >(
    `SELECT pd.*, p.name as program_name, p.id as program_id, pw.week_number,
            (SELECT COUNT(*) FROM planned_exercises WHERE program_day_id = pd.id) as exercise_count
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     INNER JOIN programs p ON p.id = pw.program_id
     INNER JOIN current_cycle cc ON cc.program_id = p.id AND cc.is_active = 1
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL
       AND ws.duration_seconds > 0
     WHERE pd.scheduled_date = ?
       AND ws.id IS NULL
     ORDER BY pd.day_number`,
    [date],
  );
  return rows.map((row) => ({
    ...toProgramDay(row),
    programName: row.program_name,
    programId: row.program_id,
    weekNumber: row.week_number,
    exerciseCount: row.exercise_count,
  }));
};

export const advanceCycleDay = async (
  db: SQLiteDatabase,
): Promise<void> => {
  const cycle = await getCurrentCycle(db);
  if (!cycle) return;

  const nextDay = await getProgramDayByWeekDay(db, cycle.programId, cycle.currentWeek, cycle.currentDay + 1);
  if (nextDay) {
    await updateCurrentCycle(db, cycle.id, { currentDay: cycle.currentDay + 1 });
    return;
  }

  const nextWeekDay = await getProgramDayByWeekDay(db, cycle.programId, cycle.currentWeek + 1, 1);
  if (nextWeekDay) {
    const nextWeek = await getProgramWeek(db, cycle.programId, cycle.currentWeek + 1);
    await updateCurrentCycle(db, cycle.id, {
      currentWeek: cycle.currentWeek + 1,
      currentDay: 1,
      currentPhase: nextWeek?.phase ?? cycle.currentPhase,
    });
    return;
  }

  await deactivateCurrentCycle(db);
};

export interface RescheduleResult {
  affectedCount: number;
  historyCreatedCount: number;
  firstChanges: Array<{ programDayId: string; from: string; to: string; label: string }>;
}

export const rescheduleSingleProgramDay = async (
  db: SQLiteDatabase,
  params: {
    programDayId: string;
    targetDate: string;
  },
): Promise<RescheduleResult> => {
  const dayRow = await db.getFirstAsync<{
    id: string; program_week_id: string; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pd.program_week_id, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd WHERE pd.id = ?`,
    [params.programDayId],
  );
  if (!dayRow) throw new Error(`Program day not found: ${params.programDayId}`);

  const completedCheck = await db.getFirstAsync<{ id: string }>(
    `SELECT ws.id FROM workout_sessions ws
     WHERE ws.program_day_id = ? AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 LIMIT 1`,
    [params.programDayId],
  );
  if (completedCheck) throw new Error('该训练已完成，不能调整日期。');

  const weekRow = await db.getFirstAsync<{ program_id: string; week_number: number }>(
    'SELECT program_id, week_number FROM program_weeks WHERE id = ?',
    [dayRow.program_week_id],
  );
  if (!weekRow) throw new Error('Program week not found');

  const targetDate = formatLocalDate(parseLocalDate(params.targetDate));
  const now = new Date().toISOString();

  const applyReschedule = async () => {
    try {
      await db.runAsync('DELETE FROM rest_days WHERE date = ?', [targetDate]);
    } catch {
      // Ignore when legacy mock DBs lack the rest_days table.
    }

    await db.runAsync(
      'UPDATE program_days SET scheduled_date = ? WHERE id = ?',
      [targetDate, dayRow.id],
    );

    await db.runAsync(
      `INSERT INTO program_day_reschedules (id, program_id, program_day_id, from_date, to_date, operation_type, affected_count, created_at)
       VALUES (?, ?, ?, ?, ?, 'single', ?, ?)`,
      [generateId(), weekRow.program_id, dayRow.id, dayRow.scheduled_date ?? '?', targetDate, 1, now],
    );
  };

  if (db.withBatchAsync) await db.withBatchAsync(applyReschedule);
  else await applyReschedule();

  return {
    affectedCount: 1,
    historyCreatedCount: 1,
    firstChanges: [
      {
        programDayId: dayRow.id,
        from: dayRow.scheduled_date ?? '?',
        to: params.targetDate,
        label: `W${weekRow.week_number}D${dayRow.day_number}`,
      },
    ],
  };
};

/**
 * Generate consecutive training dates following a weekly schedule.
 * scheduleOffsets: day-of-week offsets (0=Mon, 1=Tue, 3=Thu, 4=Fri)
 */
export const generateTrainingDates = (startDate: string, count: number, scheduleOffsets: number[]): string[] => {
  const dates: string[] = [];
  const d = parseLocalDate(startDate);
  let offset = 0;
  while (dates.length < count) {
    const testDate = new Date(d);
    testDate.setDate(testDate.getDate() + offset);
    const dow = testDate.getDay();
    const monBased = dow === 0 ? 6 : dow - 1;
    if (scheduleOffsets.includes(monBased)) {
      dates.push(formatLocalDate(testDate));
    }
    offset++;
    if (offset > count * 14) break;
  }
  return dates;
};

export const rescheduleProgramDayCascade = async (
  db: SQLiteDatabase,
  params: {
    programDayId: string;
    mode: 'next_training_day' | 'custom_date';
    targetDate?: string;
    scheduleOffsets?: number[];
  },
): Promise<RescheduleResult> => {
  const providedOffsets = params.scheduleOffsets;
  let scheduleOffsets: number[];
  if (providedOffsets) {
    scheduleOffsets = providedOffsets;
  } else {
    const activeCycle = await getCurrentCycle(db);
    scheduleOffsets = getDefaultScheduleOffsets(activeCycle?.trainingDaysPerWeek);
  }

  const dayRow = await db.getFirstAsync<{
    id: string; program_week_id: string; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pd.program_week_id, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd WHERE pd.id = ?`,
    [params.programDayId],
  );
  if (!dayRow) throw new Error(`Program day not found: ${params.programDayId}`);

  const completedCheck = await db.getFirstAsync<{ id: string }>(
    `SELECT ws.id FROM workout_sessions ws
     WHERE ws.program_day_id = ? AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 LIMIT 1`,
    [params.programDayId],
  );
  if (completedCheck) throw new Error('该训练已完成，不能推迟。');

  const weekRow = await db.getFirstAsync<{ program_id: string; week_number: number }>(
    'SELECT program_id, week_number FROM program_weeks WHERE id = ?',
    [dayRow.program_week_id],
  );
  if (!weekRow) throw new Error('Program week not found');

  const rows = await db.getAllAsync<{
    id: string; week_number: number; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
       AND (pw.week_number > ? OR (pw.week_number = ? AND pd.day_number >= ?))
       AND pd.id NOT IN (
         SELECT ws.program_day_id FROM workout_sessions ws
         WHERE ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 AND ws.program_day_id IS NOT NULL
       )
     ORDER BY pw.week_number ASC, pd.day_number ASC`,
    [weekRow.program_id, weekRow.week_number, weekRow.week_number, dayRow.day_number],
  );

  if (rows.length === 0) return { affectedCount: 0, historyCreatedCount: 0, firstChanges: [] };

  const restDates = await getAllRestDayDates(db);

  let targetStartDate: string;
  if (params.mode === 'next_training_day') {
    const d = parseLocalDate(dayRow.scheduled_date ?? formatLocalDate(new Date()));
    d.setDate(d.getDate() + 1);
    targetStartDate = formatLocalDate(d);
  } else {
    targetStartDate = params.targetDate ?? formatLocalDate(new Date());
  }

  if (params.mode === 'custom_date' && restDates.has(targetStartDate)) {
    await removeRestDay(db, targetStartDate);
    restDates.delete(targetStartDate);
  }

  if (params.mode === 'next_training_day') {
    const targetObj = parseLocalDate(targetStartDate);
    const targetDow = targetObj.getDay();
    const targetMonBased = targetDow === 0 ? 6 : targetDow - 1;
    if (!scheduleOffsets.includes(targetMonBased)) {
      let advance = 0;
      let found = false;
      while (advance < 7) {
        advance++;
        const check = new Date(targetObj);
        check.setDate(check.getDate() + advance);
        const cd = check.getDay();
        const cm = cd === 0 ? 6 : cd - 1;
        if (scheduleOffsets.includes(cm)) {
          targetStartDate = formatLocalDate(check);
          found = true;
          break;
        }
      }
      if (!found) throw new Error('Cannot find next training day');
    }
  }

  const minGapDays = scheduleOffsets.length <= 3 ? 2 : 1;
  const rawDates =
    params.mode === 'custom_date'
      ? (() => {
          const anchor = parseLocalDate(targetStartDate);
          const anchorWeekMonday = getWeekStart(anchor);
          const firstWeekNum = rows[0].week_number;
          const sortedOffsets = [...scheduleOffsets].sort((a, b) => a - b);
          const firstSlotOffset = sortedOffsets[(rows[0].day_number - 1) % sortedOffsets.length] ?? 0;
          return rows.map((row) => {
            const weekDiff = row.week_number - firstWeekNum;
            const slotOffset = sortedOffsets[(row.day_number - 1) % sortedOffsets.length] ?? (row.day_number - 1);
            const candidate = weekDiff === 0 ? new Date(anchor) : new Date(anchorWeekMonday);
            if (weekDiff === 0) {
              candidate.setDate(candidate.getDate() + Math.max(0, slotOffset - firstSlotOffset));
            } else {
              candidate.setDate(candidate.getDate() + weekDiff * 7 + slotOffset);
            }
            return formatLocalDate(candidate);
          });
        })()
      : generateTrainingDates(targetStartDate, rows.length, scheduleOffsets);

  const newDates: string[] = [];
  let lastScheduled: Date | null = null;
  for (const raw of rawDates) {
    let candidate = parseLocalDate(raw);
    if (lastScheduled) {
      const minAllowed = new Date(lastScheduled);
      minAllowed.setDate(minAllowed.getDate() + minGapDays);
      if (candidate.getTime() < minAllowed.getTime()) {
        candidate = minAllowed;
      }
    }
    let restGuard = 0;
    while (restDates.has(formatLocalDate(candidate)) && restGuard < 60) {
      candidate.setDate(candidate.getDate() + 1);
      restGuard++;
    }
    lastScheduled = new Date(candidate);
    newDates.push(formatLocalDate(candidate));
  }

  const firstChanges: RescheduleResult['firstChanges'] = [];
  const now = new Date().toISOString();
  let historyCount = 0;
  const applyReschedule = async () => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const newDate = newDates[i];
      if (!newDate) break;
      await db.runAsync(
        'UPDATE program_days SET scheduled_date = ? WHERE id = ?',
        [newDate, row.id],
      );
      await db.runAsync(
        `INSERT INTO program_day_reschedules (id, program_id, program_day_id, from_date, to_date, operation_type, affected_count, created_at)
         VALUES (?, ?, ?, ?, ?, 'cascade', ?, ?)`,
        [generateId(), weekRow.program_id, row.id, row.scheduled_date ?? '?', newDate, rows.length, now],
      );
      historyCount++;
      if (i < 5) {
        firstChanges.push({
          programDayId: row.id,
          from: row.scheduled_date ?? '?',
          to: newDate,
          label: `W${row.week_number}D${row.day_number}`,
        });
      }
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(applyReschedule);
  else await applyReschedule();

  return { affectedCount: rows.length, historyCreatedCount: historyCount, firstChanges };
};
