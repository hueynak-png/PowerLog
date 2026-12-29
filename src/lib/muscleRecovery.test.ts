import {
  computeMuscleRecovery,
  MAJOR_MUSCLE_GROUPS,
  normalizeMajorMuscleGroup,
  type MuscleSetLogEntry,
} from '@/src/lib/muscleRecovery';
import {
  exportAnalyticsCsv,
  getMuscleRecoveryReport,
} from '@/src/repositories/analyticsRepository';

const HOUR_MS = 60 * 60 * 1000;

describe('muscleRecovery', () => {
  const nowMs = Date.parse('2026-04-10T18:00:00.000Z');

  it('returns all major muscle groups as 100% recovered when untrained', () => {
    const report = computeMuscleRecovery([], nowMs);

    expect(report).toHaveLength(MAJOR_MUSCLE_GROUPS.length);
    for (const item of report) {
      expect(item.recoveryPct).toBe(100);
      expect(item.status).toBe('recovered');
      expect(item.hoursSinceTrained).toBeNull();
      expect(item.effectiveSets7d).toBe(0);
      expect(item.contributions).toEqual([]);
    }
  });

  it('normalizes muscle group aliases cleanly', () => {
    expect(normalizeMajorMuscleGroup('lats')).toBe('Back');
    expect(normalizeMajorMuscleGroup('upper_back')).toBe('Back');
    expect(normalizeMajorMuscleGroup('front_delt')).toBe('Shoulders');
    expect(normalizeMajorMuscleGroup('forearms')).toBe('Biceps');
    expect(normalizeMajorMuscleGroup('core')).toBe('Abs');
    expect(normalizeMajorMuscleGroup('unknown_muscle')).toBeNull();
  });

  it('decays fatigue over time: fatigued right after heavy session, recovering mid-way, recovered after 72h+', () => {
    const makeSquatSets = (hoursAgo: number, count = 6): MuscleSetLogEntry[] => {
      const completedAtIso = new Date(nowMs - hoursAgo * HOUR_MS).toISOString();
      const date = completedAtIso.slice(0, 10);
      return Array.from({ length: count }, () => ({
        date,
        completedAtIso,
        exerciseNameEn: 'Back Squat',
        exerciseNameZh: '杠铃深蹲',
        muscleGroups: ['quads', 'glutes'],
        rpe: 9,
        reps: 5,
        weight: 140,
      }));
    };

    const freshReport = computeMuscleRecovery(makeSquatSets(2), nowMs);
    const freshQuads = freshReport.find((m) => m.muscleGroup === 'Quads')!;
    expect(freshQuads.recoveryPct).toBeLessThan(55);
    expect(freshQuads.status).toBe('fatigued');
    expect(freshQuads.hoursSinceTrained).toBeCloseTo(2, 1);

    const midReport = computeMuscleRecovery(makeSquatSets(28), nowMs);
    const midQuads = midReport.find((m) => m.muscleGroup === 'Quads')!;
    expect(midQuads.recoveryPct).toBeGreaterThanOrEqual(55);
    expect(midQuads.recoveryPct).toBeLessThan(80);
    expect(midQuads.status).toBe('recovering');

    const recoveredReport = computeMuscleRecovery(makeSquatSets(74), nowMs);
    const recoveredQuads = recoveredReport.find((m) => m.muscleGroup === 'Quads')!;
    expect(recoveredQuads.recoveryPct).toBeGreaterThanOrEqual(80);
    expect(recoveredQuads.status).toBe('recovered');
    expect(recoveredQuads.hoursSinceTrained).toBeCloseTo(74, 1);
  });

  it('recovers smaller muscle groups faster (~48h) than large posterior/quad groups', () => {
    const completedAtIso = new Date(nowMs - 48 * HOUR_MS).toISOString();
    const entries: MuscleSetLogEntry[] = Array.from({ length: 6 }, () => ({
      date: completedAtIso.slice(0, 10),
      completedAtIso,
      exerciseNameEn: 'Barbell Curl',
      exerciseNameZh: '杠铃弯举',
      muscleGroups: ['biceps'],
      rpe: 9,
      reps: 10,
      weight: 40,
    }));

    const report = computeMuscleRecovery(entries, nowMs);
    const biceps = report.find((m) => m.muscleGroup === 'Biceps')!;
    expect(biceps.recoveryPct).toBeGreaterThanOrEqual(80);
    expect(biceps.status).toBe('recovered');
  });

  it('credits primary muscle group as 1.0 set and secondary groups as 0.5 set without double-counting aliases', () => {
    const completedAtIso = new Date(nowMs - 4 * HOUR_MS).toISOString();
    const entries: MuscleSetLogEntry[] = [
      {
        date: '2026-04-10',
        completedAtIso,
        exerciseNameEn: 'Competition Bench Press',
        exerciseNameZh: '竞赛卧推',
        muscleGroups: ['chest', 'triceps', 'front_delt'],
        rpe: 8,
      },
      {
        date: '2026-04-10',
        completedAtIso,
        exerciseNameEn: 'Competition Bench Press',
        exerciseNameZh: '竞赛卧推',
        muscleGroups: ['chest', 'triceps', 'front_delt'],
        rpe: 8,
      },
      {
        date: '2026-04-10',
        completedAtIso,
        exerciseNameEn: 'Barbell Row',
        exerciseNameZh: '杠铃划船',
        muscleGroups: ['lats', 'upper_back', 'biceps'],
        rpe: 8,
      },
    ];

    const report = computeMuscleRecovery(entries, nowMs);
    const chest = report.find((m) => m.muscleGroup === 'Chest')!;
    const triceps = report.find((m) => m.muscleGroup === 'Triceps')!;
    const shoulders = report.find((m) => m.muscleGroup === 'Shoulders')!;
    const back = report.find((m) => m.muscleGroup === 'Back')!;
    const biceps = report.find((m) => m.muscleGroup === 'Biceps')!;

    expect(chest.effectiveSets7d).toBe(2);
    expect(triceps.effectiveSets7d).toBe(1);
    expect(shoulders.effectiveSets7d).toBe(1);
    expect(back.effectiveSets7d).toBe(1); // lats + upper_back deduplicated to 1.0
    expect(biceps.effectiveSets7d).toBe(0.5);
    expect(chest.recoveryPct).toBeLessThan(triceps.recoveryPct);
  });

  it('applies RPE weighting so high-RPE sets create more fatigue than low-RPE sets', () => {
    const completedAtIso = new Date(nowMs - 3 * HOUR_MS).toISOString();
    const buildSets = (rpe: number): MuscleSetLogEntry[] =>
      Array.from({ length: 5 }, () => ({
        date: '2026-04-10',
        completedAtIso,
        exerciseNameEn: 'Bench Press',
        exerciseNameZh: '卧推',
        muscleGroups: ['chest'],
        rpe,
      }));

    const lowRpeChest = computeMuscleRecovery(buildSets(6), nowMs).find(
      (m) => m.muscleGroup === 'Chest',
    )!;
    const medRpeChest = computeMuscleRecovery(buildSets(7.5), nowMs).find(
      (m) => m.muscleGroup === 'Chest',
    )!;
    const highRpeChest = computeMuscleRecovery(buildSets(9.5), nowMs).find(
      (m) => m.muscleGroup === 'Chest',
    )!;

    expect(highRpeChest.recoveryPct).toBeLessThan(medRpeChest.recoveryPct);
    expect(medRpeChest.recoveryPct).toBeLessThan(lowRpeChest.recoveryPct);
  });

  it('aggregates top 5 contributing exercises sorted by effectiveSets desc and sorts muscles by lowest recoveryPct first', () => {
    const completedAtIso = new Date(nowMs - 2 * HOUR_MS).toISOString();
    const entries: MuscleSetLogEntry[] = [];

    const exercises = [
      { en: 'Exercise A', zh: '动作A', sets: 1, date: '2026-04-08' },
      { en: 'Exercise B', zh: '动作B', sets: 5, date: '2026-04-10' },
      { en: 'Exercise C', zh: '动作C', sets: 3, date: '2026-04-09' },
      { en: 'Exercise D', zh: '动作D', sets: 4, date: '2026-04-10' },
      { en: 'Exercise E', zh: '动作E', sets: 2, date: '2026-04-09' },
      { en: 'Exercise F', zh: '动作F', sets: 6, date: '2026-04-10' },
    ];

    for (const ex of exercises) {
      for (let i = 0; i < ex.sets; i++) {
        entries.push({
          date: ex.date,
          completedAtIso,
          exerciseNameEn: ex.en,
          exerciseNameZh: ex.zh,
          muscleGroups: ['back'],
          rpe: 8.5,
        });
      }
    }

    // Add a lighter chest session
    entries.push({
      date: '2026-04-10',
      completedAtIso,
      exerciseNameEn: 'Push-Up',
      exerciseNameZh: '俯卧撑',
      muscleGroups: ['chest'],
      rpe: 7,
    });

    const report = computeMuscleRecovery(entries, nowMs);

    // Most fatigued muscle (Back) must be first, followed by Chest, then 100% recovered muscles
    expect(report[0].muscleGroup).toBe('Back');
    expect(report[0].recoveryPct).toBe(10); // Clamped to floor of 10%
    expect(report[1].muscleGroup).toBe('Chest');
    expect(report[1].recoveryPct).toBeGreaterThan(report[0].recoveryPct);
    expect(report[1].recoveryPct).toBeLessThan(100);

    // Contributions capped at 5 and ordered by effectiveSets desc
    expect(report[0].contributions).toHaveLength(5);
    expect(report[0].contributions.map((c) => c.exerciseNameEn)).toEqual([
      'Exercise F',
      'Exercise B',
      'Exercise D',
      'Exercise C',
      'Exercise E',
    ]);
    expect(report[0].contributions[0].effectiveSets).toBe(6);
  });

  it('falls back to local noon date parsing when completedAtIso is missing and ignores sets older than 7 days', () => {
    const localRef = new Date(2026, 3, 10, 18, 0, 0, 0).getTime(); // 2026-04-10 18:00 local
    const entries: MuscleSetLogEntry[] = [
      {
        date: '2026-04-10',
        completedAtIso: null,
        exerciseNameEn: 'Romanian Deadlift',
        exerciseNameZh: '罗马尼亚硬拉',
        muscleGroups: ['hamstrings'],
        rpe: 8,
      },
      {
        date: '2026-04-01',
        completedAtIso: null,
        exerciseNameEn: 'Old Calf Raise',
        exerciseNameZh: '旧提踵',
        muscleGroups: ['calves'],
        rpe: 9,
      },
    ];

    const report = computeMuscleRecovery(entries, localRef);
    const hamstrings = report.find((m) => m.muscleGroup === 'Hamstrings')!;
    const calves = report.find((m) => m.muscleGroup === 'Calves')!;

    expect(hamstrings.hoursSinceTrained).toBeCloseTo(6, 1);
    expect(hamstrings.effectiveSets7d).toBe(1);
    expect(calves.effectiveSets7d).toBe(0);
    expect(calves.recoveryPct).toBe(100);
    expect(calves.hoursSinceTrained).toBeNull();
  });
});

describe('analyticsRepository P2-1 helpers', () => {
  it('getMuscleRecoveryReport maps completed sets into the recovery model', async () => {
    const recentIso = new Date(Date.now() - 2 * HOUR_MS).toISOString();
    const today = recentIso.slice(0, 10);

    const mockDb = {
      getAllAsync: jest.fn().mockResolvedValue(
        Array.from({ length: 6 }, () => ({
          date: today,
          ended_at: recentIso,
          started_at: recentIso,
          name_en: 'Back Squat',
          name_zh: '杠铃深蹲',
          muscle_groups: JSON.stringify(['quads', 'glutes']),
          actual_rpe: 9,
          actual_reps: 5,
          actual_weight: 150,
        })),
      ),
    };

    const report = await getMuscleRecoveryReport(mockDb as never, 7);
    const quads = report.find((m) => m.muscleGroup === 'Quads')!;
    const glutes = report.find((m) => m.muscleGroup === 'Glutes')!;

    expect(mockDb.getAllAsync).toHaveBeenCalledTimes(1);
    expect(quads.effectiveSets7d).toBe(6);
    expect(quads.status).toBe('fatigued');
    expect(glutes.effectiveSets7d).toBe(3);
    expect(quads.contributions[0]?.exerciseNameEn).toBe('Back Squat');
  });

  it('exportAnalyticsCsv returns UTF-8 BOM CSV with RFC-4180 escaping and supports all-time export', async () => {
    const mockDb = {
      getAllAsync: jest.fn().mockResolvedValue([
        {
          date: '2026-04-10',
          name_en: 'Bench Press, "Paused"',
          name_zh: '暂停卧推',
          lift_family: 'bench',
          role: 'competition',
          actual_weight: 100,
          actual_reps: 5,
          actual_rpe: 8,
        },
      ]),
    };

    const csv = await exportAnalyticsCsv(mockDb as never, 0);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\n');
    expect(lines[0]).toBe(
      'date,exercise_en,exercise_zh,lift_family,role,weight_kg,reps,rpe,e1rm_kg,volume_kg',
    );
    expect(lines[1]).toContain('"Bench Press, ""Paused"""');
    expect(lines[1]).toContain(',100,5,8,');
    expect(lines[1].endsWith(',500')).toBe(true);
    // days <= 0 should pass empty SQL params (unfiltered)
    expect(mockDb.getAllAsync).toHaveBeenCalledWith(expect.any(String), []);
  });
});

