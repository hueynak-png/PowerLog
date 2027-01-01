import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/src/repositories', () => ({
  createProgram: jest.fn(), createProgramWeek: jest.fn(), createProgramDay: jest.fn(), createPlannedExercise: jest.fn(), createPlannedSets: jest.fn(),
  getCurrentCycle: jest.fn(), getPlannedExercises: jest.fn(), getPlannedSets: jest.fn(), getProgram: jest.fn(), getProgramDays: jest.fn(), getProgramWeeks: jest.fn(),
  getAllExercises: jest.fn(), insertCustomExercise: jest.fn(),
}));

import type { PowerLogDatabase } from '@/src/db/types';
import * as repositories from '@/src/repositories';
import {
  OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
} from './athleteCoachContextService';
import {
  evaluateImportedPlanPolicy,
  saveImportedPlan,
  saveImportedPlanWithPreflight,
  verifyImportedPlan,
  type ImportedPlanData,
} from './importedPlanService';
import { encodeImportedExerciseNotes, encodeImportedSetNotes } from './importedPlanMetadata';

const plan: ImportedPlanData = {
  name: 'All Weeks', type: 'strength', weeks: [1, 2].map((weekNumber) => ({
    weekNumber, phase: weekNumber === 2 ? 'deload' : 'accumulation', notes: `Week ${weekNumber} note`,
    days: [1, 2].map((dayNumber) => ({
      dayNumber, title: `W${weekNumber} D${dayNumber}`, notes: `Day ${dayNumber} note`,
      exercises: [{ exerciseNameEn: 'Squat', variation: 'Paused Squat', role: 'squat', targetSets: 2, targetReps: 3, notes: 'Exercise note', sets: [{ setNumber: 1, targetReps: 3, restSeconds: 180, notes: 'Set note' }, { setNumber: 2, targetReps: 3 }] }],
    })),
  })),
};

const mocked = repositories as jest.Mocked<typeof repositories>;
const db: PowerLogDatabase = { execAsync: async () => {}, runAsync: async () => ({ changes: 1, lastInsertRowId: 1 }), getFirstAsync: async () => null, getAllAsync: async () => [], withBatchAsync: async (fn) => fn() };

describe('saveImportedPlan', () => {
  it('writes every week, day, exercise and planned-set prescription before verification', async () => {
    let week = 0; let day = 0; let exercise = 0;
    mocked.createProgram.mockResolvedValue({ id: 'program-1', name: plan.name, type: 'strength', goal: 'strength', source: 'imported_text', durationWeeks: 2, includesDeload: true, createdAt: 'now' });
    mocked.getAllExercises.mockResolvedValue([{ id: 'squat', nameEn: 'Squat' } as never]);
    mocked.createProgramWeek.mockImplementation(async () => ({ id: `week-${++week}` } as never));
    mocked.createProgramDay.mockImplementation(async () => ({ id: `day-${++day}` } as never));
    mocked.createPlannedExercise.mockImplementation(async () => ({ id: `exercise-${++exercise}` } as never));
    mocked.createPlannedSets.mockResolvedValue([]);

    const saved = await saveImportedPlan(db, plan);

    expect(saved.id).toBe('program-1');
    expect(mocked.createProgramWeek).toHaveBeenCalledTimes(2);
    expect(mocked.createProgramDay).toHaveBeenCalledTimes(4);
    expect(mocked.createPlannedExercise).toHaveBeenCalledTimes(4);
    expect(mocked.createPlannedSets).toHaveBeenCalledTimes(4);
    expect(mocked.createPlannedSets.mock.calls.every(([, , sets]) => sets.length === 2)).toBe(true);
    expect(mocked.createPlannedExercise.mock.calls[0][1]).toMatchObject({ notes: encodeImportedExerciseNotes('Paused Squat', 'Exercise note') });
    expect(mocked.createPlannedSets.mock.calls[0][2][0]).toMatchObject({ notes: encodeImportedSetNotes(180, 'Set note') });
  });

  it('re-reads all weeks rather than accepting only the first week', async () => {
    jest.clearAllMocks();
    mocked.getProgram.mockResolvedValue({ id: 'program-1', durationWeeks: 2 } as never);
    mocked.getProgramWeeks.mockResolvedValue([{ id: 'week-1', weekNumber: 1, phase: 'accumulation', notes: 'Week 1 note' }, { id: 'week-2', weekNumber: 2, phase: 'deload', notes: 'Week 2 note' }] as never);
    mocked.getProgramDays.mockImplementation(async (currentDb, weekId) => {
      const weekNumber = String(weekId).replace('week-', '');
      return [{ id: `${weekId}-day-1`, dayNumber: 1, title: `W${weekNumber} D1`, mainFocus: 'Day 1 note' }, { id: `${weekId}-day-2`, dayNumber: 2, title: `W${weekNumber} D2`, mainFocus: 'Day 2 note' }] as never;
    });
    mocked.getPlannedExercises.mockImplementation(async (currentDb, dayId) => [{ id: `${dayId}-exercise`, orderIndex: 0, targetSets: 2, targetReps: 3, targetRpe: undefined, targetPercent: undefined, notes: encodeImportedExerciseNotes('Paused Squat', 'Exercise note') }] as never);
    mocked.getPlannedSets.mockImplementation(async () => [{ id: 'set-1', setNumber: 1, targetReps: 3, notes: encodeImportedSetNotes(180, 'Set note') }, { id: 'set-2', setNumber: 2, targetReps: 3 }] as never);

    await expect(verifyImportedPlan(db, 'program-1', plan)).resolves.toMatchObject({ id: 'program-1' });
    expect(mocked.getProgramDays).toHaveBeenCalledTimes(2);
    expect(mocked.getPlannedSets).toHaveBeenCalledTimes(4);
  });

  it('does not ack when imported metadata is lost', async () => {
    jest.clearAllMocks();
    mocked.getProgram.mockResolvedValue({ id: 'program-1', durationWeeks: 2 } as never);
    mocked.getProgramWeeks.mockResolvedValue([{ id: 'week-1', weekNumber: 1, phase: 'accumulation', notes: 'Week 1 note' }, { id: 'week-2', weekNumber: 2, phase: 'deload', notes: 'Week 2 note' }] as never);
    mocked.getProgramDays.mockImplementation(async (currentDb, weekId) => {
      const weekNumber = String(weekId).replace('week-', '');
      return [{ id: `${weekId}-day-1`, dayNumber: 1, title: `W${weekNumber} D1`, mainFocus: 'Day 1 note' }, { id: `${weekId}-day-2`, dayNumber: 2, title: `W${weekNumber} D2`, mainFocus: 'Day 2 note' }] as never;
    });
    mocked.getPlannedExercises.mockImplementation(async (currentDb, dayId) => [{ id: `${dayId}-exercise`, orderIndex: 0, targetSets: 2, targetReps: 3, notes: 'Exercise note' }] as never);
    mocked.getPlannedSets.mockResolvedValue([{ id: 'set-1', setNumber: 1, targetReps: 3, notes: encodeImportedSetNotes(180, 'Set note') }, { id: 'set-2', setNumber: 2, targetReps: 3 }] as never);

    await expect(verifyImportedPlan(db, 'program-1', plan)).rejects.toThrow('计划未完整保存');
  });

  it('runs athlete policy preflight and blocks blacklisted plans only when strictAthletePolicy is enabled', async () => {
    jest.clearAllMocks();
    mocked.getAllExercises.mockResolvedValue([]);
    mocked.insertCustomExercise.mockResolvedValue({
      id: 'ex-deadlift',
      nameEn: 'Conventional Deadlift',
    } as never);
    mocked.createProgram.mockResolvedValue({ id: 'program-2', name: 'Bad', type: 'strength', goal: 'strength', source: 'imported_text', durationWeeks: 1, includesDeload: false, createdAt: 'now' });
    mocked.createProgramWeek.mockResolvedValue({ id: 'w1' } as never);
    mocked.createProgramDay.mockResolvedValue({ id: 'd1' } as never);
    mocked.createPlannedExercise.mockResolvedValue({ id: 'pe1' } as never);
    mocked.createPlannedSets.mockResolvedValue([]);

    const riskyPlan: ImportedPlanData = {
      name: 'Risky Plan',
      type: 'strength',
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          days: [
            {
              dayNumber: 1,
              title: 'Pull',
              exercises: [
                {
                  exerciseNameEn: 'Conventional Deadlift',
                  role: 'competition',
                  targetSets: 3,
                  targetReps: 5,
                  sets: [{ setNumber: 1, targetReps: 5 }],
                },
              ],
            },
          ],
        },
      ],
    };

    const preview = await evaluateImportedPlanPolicy(db, riskyPlan, {
      profile: { ...OWNER_PERSONAL_ATHLETE_COACH_PROFILE, enabled: true },
    });
    expect(preview.passed).toBe(false);
    expect(preview.blacklistedMatches[0].exerciseNameEn).toBe('Conventional Deadlift');

    await expect(
      saveImportedPlan(db, riskyPlan, {
        strictAthletePolicy: true,
        policyOptions: { profile: { ...OWNER_PERSONAL_ATHLETE_COACH_PROFILE, enabled: true } },
      }),
    ).rejects.toThrow(/Conventional Deadlift|传统/);

    const nonStrict = await saveImportedPlanWithPreflight(db, riskyPlan, {
      policyOptions: { profile: { ...OWNER_PERSONAL_ATHLETE_COACH_PROFILE, enabled: true } },
    });
    expect(nonStrict.program.id).toBe('program-2');
    expect(nonStrict.policyReport.passed).toBe(false);
  });
});
