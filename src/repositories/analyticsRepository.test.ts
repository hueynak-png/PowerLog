import type { PowerLogDatabase } from '@/src/db/types';
import { formatLocalDate } from '@/src/lib/date';
import { calculateE1rmRpe } from '@/src/lib/e1rm';
import {
  getCurrentE1rmForLift,
  getRpeDistribution,
  getWeeklyMuscleGroupHardSets,
} from './analyticsRepository';

const createMockDb = () => {
  const getAllAsync = jest.fn();
  const db = { getAllAsync } as unknown as PowerLogDatabase;
  return { db, getAllAsync };
};

const daysAgo = (days: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return formatLocalDate(date);
};

describe('getRpeDistribution', () => {
  it('filters completed non-warmup sets with RPE and classifies continuous RPE bands without dead zones', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { actual_rpe: 5.5 },
      { actual_rpe: 6 },
      { actual_rpe: 7 },
      { actual_rpe: 7.25 },
      { actual_rpe: 7.5 },
      { actual_rpe: 8 },
      { actual_rpe: 8.75 },
      { actual_rpe: 9 },
      { actual_rpe: 9.5 },
      { actual_rpe: 10 },
    ]);

    const result = await getRpeDistribution(db, 30);

    const sql = getAllAsync.mock.calls[0][0] as string;
    expect(sql).toContain('completed = 1');
    expect(sql).toContain('is_warmup = 0');
    expect(sql).toContain('actual_rpe IS NOT NULL');
    expect(getAllAsync.mock.calls[0][1]).toEqual([daysAgo(30)]);

    expect(result).toEqual({
      recovery: 1,
      low: 3,
      medium: 3,
      high: 3,
    });
  });
});

describe('getCurrentE1rmForLift', () => {
  it('prefers recent reliable sets over older peaks and unreliable high-rep sets', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { date: daysAgo(50), actual_weight: 300, actual_reps: 3, actual_rpe: 9 },
      { date: daysAgo(5), actual_weight: 200, actual_reps: 5, actual_rpe: 8 },
      { date: daysAgo(2), actual_weight: 350, actual_reps: 12, actual_rpe: 6 },
    ]);

    const result = await getCurrentE1rmForLift(db, 'squat', 90);

    const expected = Math.round(calculateE1rmRpe(200, 5, 8) * 10) / 10;
    expect(result).toBe(expected);
    expect(getAllAsync.mock.calls[0][1]).toEqual(['squat', daysAgo(90)]);
  });

  it('falls back to older reliable sets within daysBack when no reliable set exists in the last 35 days', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { date: daysAgo(50), actual_weight: 200, actual_reps: 5, actual_rpe: 8 },
      { date: daysAgo(2), actual_weight: 350, actual_reps: 12, actual_rpe: 6 },
    ]);

    const result = await getCurrentE1rmForLift(db, 'squat', 90);

    const expected = Math.round(calculateE1rmRpe(200, 5, 8) * 10) / 10;
    expect(result).toBe(expected);
  });

  it('falls back to non-reliable sets only when zero reliable sets exist', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { date: daysAgo(5), actual_weight: 350, actual_reps: 12, actual_rpe: 6 },
    ]);

    const result = await getCurrentE1rmForLift(db, 'squat', 90);

    const expected = Math.round(calculateE1rmRpe(350, 12, 6) * 10) / 10;
    expect(result).toBe(expected);
  });
});

describe('getWeeklyMuscleGroupHardSets', () => {
  it('filters SQL to completed non-warmup sets with RPE null or at least 6', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([]);

    await getWeeklyMuscleGroupHardSets(db, 1);

    const sql = getAllAsync.mock.calls[0][0] as string;
    expect(sql).toContain('completed = 1');
    expect(sql).toContain('is_warmup = 0');
    expect(sql).toMatch(/actual_rpe\s+IS\s+NULL\s+OR\s+wset\.actual_rpe\s*>=\s*6/i);
    expect(getAllAsync.mock.calls[0][1]).toEqual([daysAgo(7)]);
  });

  it('gives 1.0 direct credit to the primary muscle and 0.5 indirect credit to synergists', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { muscle_groups: JSON.stringify(['chest', 'triceps', 'shoulders']) },
    ]);

    const result = await getWeeklyMuscleGroupHardSets(db, 1);
    const byGroup = Object.fromEntries(result.map((group) => [group.muscleGroup, group]));

    expect(byGroup.Chest).toMatchObject({
      effectiveSets: 1,
      directSets: 1,
      indirectSets: 0,
    });
    expect(byGroup.Triceps).toMatchObject({
      effectiveSets: 0.5,
      directSets: 0,
      indirectSets: 1,
    });
    expect(byGroup.Shoulders).toMatchObject({
      effectiveSets: 0.5,
      directSets: 0,
      indirectSets: 1,
    });
  });

  it('deduplicates raw tags that normalize to the same major muscle group within a set', async () => {
    const { db, getAllAsync } = createMockDb();
    getAllAsync.mockResolvedValue([
      { muscle_groups: JSON.stringify(['back', 'lats']) },
    ]);

    const result = await getWeeklyMuscleGroupHardSets(db, 1);
    const back = result.find((group) => group.muscleGroup === 'Back');

    expect(back).toBeDefined();
    expect(back).toMatchObject({
      effectiveSets: 1,
      directSets: 1,
      indirectSets: 0,
    });
  });

  it('classifies low, optimal, and high bounds and averages weekly sets when weeks > 1', async () => {
    const { db, getAllAsync } = createMockDb();
    const rows = [
      ...Array.from({ length: 4 }, () => ({
        muscle_groups: JSON.stringify(['chest']),
      })),
      ...Array.from({ length: 2 }, () => ({
        muscle_groups: JSON.stringify(['back']),
      })),
      ...Array.from({ length: 8 }, () => ({
        muscle_groups: JSON.stringify(['quads']),
      })),
    ];
    getAllAsync.mockResolvedValue(rows);

    const result = await getWeeklyMuscleGroupHardSets(db, 2, { min: 2, max: 3 });
    const byGroup = Object.fromEntries(result.map((group) => [group.muscleGroup, group]));

    expect(getAllAsync.mock.calls[0][1]).toEqual([daysAgo(14)]);
    expect(byGroup.Quads).toMatchObject({ effectiveSets: 4, status: 'high' });
    expect(byGroup.Chest).toMatchObject({ effectiveSets: 2, status: 'optimal' });
    expect(byGroup.Back).toMatchObject({ effectiveSets: 1, status: 'low' });
  });
});
