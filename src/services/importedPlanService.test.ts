import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/src/repositories', () => ({
  createProgram: jest.fn(), createProgramWeek: jest.fn(), createProgramDay: jest.fn(), createPlannedExercise: jest.fn(), createPlannedSets: jest.fn(),
  getCurrentCycle: jest.fn(), getPlannedExercises: jest.fn(), getPlannedSets: jest.fn(), getProgram: jest.fn(), getProgramDays: jest.fn(), getProgramWeeks: jest.fn(),
  getAllExercises: jest.fn(), insertCustomExercise: jest.fn(),
}));

import type { PowerLogDatabase } from '@/src/db/types';
import * as repositories from '@/src/repositories';
import { saveImportedPlan, verifyImportedPlan, type ImportedPlanData } from './importedPlanService';

const plan: ImportedPlanData = {
  name: 'All Weeks', type: 'strength', weeks: [1, 2].map((weekNumber) => ({
    weekNumber, phase: weekNumber === 2 ? 'deload' : 'accumulation',
    days: [1, 2].map((dayNumber) => ({
      dayNumber, title: `W${weekNumber} D${dayNumber}`,
      exercises: [{ exerciseNameEn: 'Squat', role: 'squat', targetSets: 2, targetReps: 3, sets: [{ setNumber: 1, targetReps: 3 }, { setNumber: 2, targetReps: 3 }] }],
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
  });

  it('re-reads all weeks rather than accepting only the first week', async () => {
    jest.clearAllMocks();
    mocked.getProgram.mockResolvedValue({ id: 'program-1', durationWeeks: 2 } as never);
    mocked.getProgramWeeks.mockResolvedValue([{ id: 'week-1', weekNumber: 1, phase: 'accumulation' }, { id: 'week-2', weekNumber: 2, phase: 'deload' }] as never);
    mocked.getProgramDays.mockImplementation(async (currentDb, weekId) => {
      const weekNumber = String(weekId).replace('week-', '');
      return [{ id: `${weekId}-day-1`, dayNumber: 1, title: `W${weekNumber} D1` }, { id: `${weekId}-day-2`, dayNumber: 2, title: `W${weekNumber} D2` }] as never;
    });
    mocked.getPlannedExercises.mockImplementation(async (currentDb, dayId) => [{ id: `${dayId}-exercise`, orderIndex: 0, targetSets: 2, targetReps: 3, targetRpe: undefined, targetPercent: undefined }] as never);
    mocked.getPlannedSets.mockResolvedValue([{ id: 'set-1', setNumber: 1, targetReps: 3 }, { id: 'set-2', setNumber: 2, targetReps: 3 }] as never);

    await expect(verifyImportedPlan(db, 'program-1', plan)).resolves.toMatchObject({ id: 'program-1' });
    expect(mocked.getProgramDays).toHaveBeenCalledTimes(2);
    expect(mocked.getPlannedSets).toHaveBeenCalledTimes(4);
  });
});
