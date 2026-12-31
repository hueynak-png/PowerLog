import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { createTables } from '@/src/db/schema';
import { EXERCISE_SEEDS, seedExercises } from '@/src/db/seedExercises';
import type { PowerLogDatabase } from '@/src/db/types';
import enCommon from '@/src/i18n/locales/en/common.json';
import zhCommon from '@/src/i18n/locales/zh-CN/common.json';
import { roundToPlateIncrement } from '@/src/lib/e1rm';
import { getProgramDaysForWeek } from '@/src/repositories/programRepository';
import {
  OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
  matchBlacklistedExercise,
} from '@/src/services/athleteCoachContextService';
import { instantiateAndActivate } from '@/src/services/programInstantiation';

import { archetypePrograms } from './archetypePrograms';
import bradExcelProgramJson from './bradExcelProgram.json';
import {
  normalizeExerciseName,
  seedPrograms,
} from './index';
import { findUnresolvedExercises } from './exerciseResolver';
import type { ProgramSeed } from './types';

const bradExcelProgram = bradExcelProgramJson as ProgramSeed;
const GENERIC_PROGRAM_SEEDS: ProgramSeed[] = [...archetypePrograms];
const ALL_SEED_PROGRAMS: ProgramSeed[] = [bradExcelProgram, ...GENERIC_PROGRAM_SEEDS];

function createSqlJsAdapter(rawDb: SqlJsDatabase): PowerLogDatabase {
  const adapter = {
    execAsync: async (sql: string): Promise<void> => {
      rawDb.exec(sql);
    },
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (params.length > 0) {
        rawDb.run(sql, params as never);
      } else {
        rawDb.run(sql);
      }

      const result = rawDb.exec(
        'SELECT last_insert_rowid() AS lastInsertRowId, changes() AS changes',
      );
      const values = result[0]?.values[0] ?? [0, 0];

      return {
        lastInsertRowId: Number(values[0] ?? 0),
        changes: Number(values[1] ?? 0),
      };
    },
    getFirstAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T | null> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }
        if (!stmt.step()) {
          return null;
        }
        return stmt.getAsObject() as unknown as T;
      } finally {
        stmt.free();
      }
    },
    getAllAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }

        const rows: T[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as unknown as T);
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
    closeAsync: async (): Promise<void> => {
      rawDb.close();
    },
  };

  return adapter as unknown as PowerLogDatabase;
}

async function createSeededDb(): Promise<{ db: PowerLogDatabase; close: () => void }> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);
  await createTables(db);
  await seedExercises(db);
  await seedPrograms(db, { includeOwnerPrograms: true });
  return { db, close: () => rawDb.close() };
}

describe('seedPrograms integrity & domain invariants', () => {
  it('enforces Adam Powerlifting 33W invariants (name, duration, Block C/D ordering, deloads, zero-percent cleanup)', () => {
    expect(bradExcelProgram.id).toBe('seed-program-brad-full-cycle');
    expect(bradExcelProgram.name).toBe('Adam Powerlifting');
    expect(bradExcelProgram.durationWeeks).toBe(33);
    expect(bradExcelProgram.weeks).toHaveLength(33);

    const weekNumbers = bradExcelProgram.weeks.map((w) => w.weekNumber);
    expect(weekNumbers).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));

    const blockC = bradExcelProgram.weeks.slice(10, 15);
    expect(blockC.map((w) => w.weekNumber)).toEqual([11, 12, 13, 14, 15]);
    blockC.forEach((w, idx) => {
      expect(w.focus).toContain(`Block C Week ${idx + 1}/5`);
    });

    const blockD = bradExcelProgram.weeks.slice(15, 20);
    expect(blockD.map((w) => w.weekNumber)).toEqual([16, 17, 18, 19, 20]);
    blockD.forEach((w, idx) => {
      expect(w.focus).toContain(`Block D Week ${idx + 1}/5`);
    });

    for (const deloadWeek of [5, 10, 15, 20, 25, 31]) {
      const week = bradExcelProgram.weeks.find((w) => w.weekNumber === deloadWeek);
      expect(week?.phase).toBe('deload');
    }

    const zeroPercentHits: string[] = [];
    for (const week of bradExcelProgram.weeks) {
      for (const day of week.days) {
        for (const ex of day.exercises) {
          if (ex.targetPercent === 0) {
            zeroPercentHits.push(`W${week.weekNumber}D${day.dayNumber} ${ex.exerciseName}`);
          }
          for (const ps of ex.sets ?? []) {
            if (ps.targetPercent === 0) {
              zeroPercentHits.push(`W${week.weekNumber}D${day.dayNumber} ${ex.exerciseName} S${ps.setNumber}`);
            }
          }
        }
      }
    }
    expect(zeroPercentHits).toEqual([]);
  });

  it('validates all 10 GENERIC_PROGRAM_SEEDS have instantiation metadata, deloads, and structured sets on main compounds', () => {
    expect(GENERIC_PROGRAM_SEEDS).toHaveLength(10);

    for (const program of GENERIC_PROGRAM_SEEDS) {
      expect(program.requiresInstantiation).toBe(true);
      expect(program.instantiationStrategy).toBe('preserve_structure_recalculate_loads');
      expect(program.includesDeload).toBe(true);
      expect(program.weeks).toHaveLength(program.durationWeeks);
      expect(program.weeks.some((w) => w.phase === 'deload')).toBe(true);

      const mainCompounds = program.weeks.flatMap((w) =>
        w.days.flatMap((d) =>
          d.exercises.filter((ex) => ex.accessoryCategory !== 'accessory'),
        ),
      );
      expect(mainCompounds.length).toBeGreaterThan(0);
      for (const compound of mainCompounds) {
        expect(Array.isArray(compound.sets)).toBe(true);
        expect(compound.sets?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it('resolves 100% of exercise names across all 11 built-in programs against canonical EXERCISE_SEEDS', () => {
    const exerciseMap = new Map<string, string>();
    for (const seed of EXERCISE_SEEDS) {
      exerciseMap.set(normalizeExerciseName(seed.nameEn), seed.nameEn);
    }

    const allRawNames = new Set<string>();
    for (const program of ALL_SEED_PROGRAMS) {
      for (const week of program.weeks) {
        for (const day of week.days) {
          for (const ex of day.exercises) {
            allRawNames.add(ex.exerciseName);
          }
        }
      }
    }

    const unresolved = findUnresolvedExercises(exerciseMap, [...allRawNames]);
    expect(unresolved).toEqual([]);
  });

  it('keeps seed-program-spine-sparing-powerbuilding-8 100% SSOT blacklist-free and caps Stiff-Leg Deadlift at RPE <= 7.5', () => {
    const spineSparing = GENERIC_PROGRAM_SEEDS.find(
      (p) => p.id === 'seed-program-spine-sparing-powerbuilding-8',
    );
    expect(spineSparing).toBeDefined();

    const zhByNormalized = new Map<string, string>();
    for (const seed of EXERCISE_SEEDS) {
      zhByNormalized.set(normalizeExerciseName(seed.nameEn), seed.nameZh);
    }

    let sldlSetCount = 0;
    for (const week of spineSparing!.weeks) {
      for (const day of week.days) {
        for (const ex of day.exercises) {
          const nameZh = zhByNormalized.get(normalizeExerciseName(ex.exerciseName));
          const match = matchBlacklistedExercise(
            { nameEn: ex.exerciseName, nameZh },
            OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
          );
          expect(match.isBlacklisted).toBe(false);

          if (normalizeExerciseName(ex.exerciseName) === 'stiff leg deadlift') {
            if (ex.targetRpe != null) {
              expect(ex.targetRpe).toBeLessThanOrEqual(7.5);
            }
            for (const ps of ex.sets ?? []) {
              sldlSetCount++;
              expect(ps.targetRpe).toBeDefined();
              expect(ps.targetRpe!).toBeLessThanOrEqual(7.5);
            }
          }
        }
      }
    }

    expect(sldlSetCount).toBeGreaterThan(0);
  });

  it('verifies true daily undulating periodization (DUP) in Week 1 of seed-program-dup-strength-hypertrophy-10', () => {
    const dup = GENERIC_PROGRAM_SEEDS.find(
      (p) => p.id === 'seed-program-dup-strength-hypertrophy-10',
    );
    expect(dup).toBeDefined();

    const week1 = dup!.weeks[0];
    expect(week1.weekNumber).toBe(1);

    const squatSchemes = new Set<string>();
    const benchSchemes = new Set<string>();

    for (const day of week1.days) {
      for (const ex of day.exercises) {
        const signature = (ex.sets ?? [])
          .map((s) => `${s.targetReps}@${s.targetRpe}`)
          .join(',');
        if (ex.exerciseName === 'Squat') {
          squatSchemes.add(signature);
        }
        if (ex.exerciseName === 'Bench Press' || ex.exerciseName === 'Paused Bench Press') {
          benchSchemes.add(`${ex.exerciseName}:${signature}`);
        }
      }
    }

    expect(squatSchemes.size).toBeGreaterThanOrEqual(2);
    expect(benchSchemes.size).toBeGreaterThanOrEqual(3);
  });

  it('verifies Week 12 of powerlifting-strength-12 and deload-peak-test-12 contain only clean SBD test lifts', () => {
    const allowedSbd = new Set(['Squat', 'Bench Press', 'Deadlift']);
    const meetTemplates = [
      'seed-program-powerlifting-strength-12',
      'seed-program-deload-peak-test-12',
    ];

    for (const id of meetTemplates) {
      const program = GENERIC_PROGRAM_SEEDS.find((p) => p.id === id);
      expect(program).toBeDefined();
      const week12 = program!.weeks.find((w) => w.weekNumber === 12);
      expect(week12?.phase).toBe('test');

      const week12Exercises = week12!.days.flatMap((d) => d.exercises);
      expect(week12Exercises.length).toBeGreaterThanOrEqual(3);
      for (const ex of week12Exercises) {
        expect(allowedSbd.has(ex.exerciseName)).toBe(true);
        expect(ex.accessoryCategory).not.toBe('accessory');
      }
    }
  });

  it('verifies 5/3/1 FSL Week 1-3 ramp percentages and 5x5 FSL back-off structure', () => {
    const fsl = GENERIC_PROGRAM_SEEDS.find((p) => p.id === 'seed-program-531-fsl-12');
    expect(fsl).toBeDefined();

    const expectedWaves = [
      { week: 1, rampPercents: [65, 75, 85], rampReps: [5, 5, 5], fslPercent: 65 },
      { week: 2, rampPercents: [70, 80, 90], rampReps: [3, 3, 3], fslPercent: 70 },
      { week: 3, rampPercents: [75, 85, 95], rampReps: [5, 3, 1], fslPercent: 75 },
    ];

    for (const expected of expectedWaves) {
      const week = fsl!.weeks.find((w) => w.weekNumber === expected.week);
      expect(week).toBeDefined();
      expect(week!.days).toHaveLength(4);

      for (const day of week!.days) {
        const main = day.exercises[0];
        expect(main.sets).toHaveLength(8);
        const ramp = main.sets!.slice(0, 3);
        const fslBackoffs = main.sets!.slice(3);

        expect(ramp.map((s) => s.targetPercent)).toEqual(expected.rampPercents);
        expect(ramp.map((s) => s.targetReps)).toEqual(expected.rampReps);
        expect(fslBackoffs).toHaveLength(5);
        for (const s of fslBackoffs) {
          expect(s.targetReps).toBe(5);
          expect(s.targetPercent).toBe(expected.fslPercent);
        }
      }
    }
  });

  it('ensures 100% i18n parity with non-empty name, goal, and description for every seed program in zh-CN and en', () => {
    const zhSeedPrograms = zhCommon.seedPrograms as Record<
      string,
      { name?: string; goal?: string; description?: string }
    >;
    const enSeedPrograms = enCommon.seedPrograms as Record<
      string,
      { name?: string; goal?: string; description?: string }
    >;

    const zhKeys = Object.keys(zhSeedPrograms).sort();
    const enKeys = Object.keys(enSeedPrograms).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const program of ALL_SEED_PROGRAMS) {
      const zhEntry = zhSeedPrograms[program.id];
      const enEntry = enSeedPrograms[program.id];

      expect(zhEntry).toBeDefined();
      expect(enEntry).toBeDefined();

      expect(zhEntry.name?.trim().length ?? 0).toBeGreaterThan(0);
      expect(zhEntry.goal?.trim().length ?? 0).toBeGreaterThan(0);
      expect(zhEntry.description?.trim().length ?? 0).toBeGreaterThan(0);

      expect(enEntry.name?.trim().length ?? 0).toBeGreaterThan(0);
      expect(enEntry.goal?.trim().length ?? 0).toBeGreaterThan(0);
      expect(enEntry.description?.trim().length ?? 0).toBeGreaterThan(0);
    }

    expect(enSeedPrograms['seed-program-brad-full-cycle']?.name).toBe('Adam Powerlifting');
    expect(zhSeedPrograms['seed-program-brad-full-cycle']?.name).toBe('Adam Powerlifting');
  });

  it('recalculates per-set targetLoad from userMaxes and schedules 4-day [0,1,3,4] and 3-day [0,2,4] offsets', async () => {
    const { db, close } = await createSeededDb();
    try {
      // 1) 4-day 5/3/1 FSL instantiation
      const fslProgram = await instantiateAndActivate(db, {
        templateProgramId: 'seed-program-531-fsl-12',
        startDate: '2026-06-01', // Monday
        userMaxes: { squat: 180, bench: 120, deadlift: 200 },
        trainingDaysPerWeek: 4,
        plateIncrementKg: 2.5,
      });

      const toRelativeOffsets = (dates: Array<string | null | undefined>): number[] => {
        const valid = dates.filter((d): d is string => Boolean(d));
        const base = new Date(`${valid[0]}T00:00:00Z`).getTime();
        return valid.map((d) => Math.round((new Date(`${d}T00:00:00Z`).getTime() - base) / 86400000));
      };

      const fslWeek1Days = await getProgramDaysForWeek(db, fslProgram.id, 1);
      expect(toRelativeOffsets(fslWeek1Days.map((d) => d.scheduledDate))).toEqual([0, 1, 3, 4]);

      const querySets = async (programDayId: string, exerciseNameEn: string) =>
        db.getAllAsync<{ set_number: number; target_load: number; target_percent: number }>(
          `SELECT ps.set_number, ps.target_load, ps.target_percent
           FROM planned_sets ps
           INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
           INNER JOIN exercises e ON e.id = pe.exercise_id
           WHERE pe.program_day_id = ? AND LOWER(e.name_en) = LOWER(?)
           ORDER BY ps.set_number ASC`,
          [programDayId, exerciseNameEn],
        );

      const squatSets = await querySets(fslWeek1Days[0].id, 'Back Squat');
      expect(squatSets.map((s) => s.target_load)).toEqual([
        roundToPlateIncrement(180 * 0.65, 2.5),
        roundToPlateIncrement(180 * 0.75, 2.5),
        roundToPlateIncrement(180 * 0.85, 2.5),
        roundToPlateIncrement(180 * 0.65, 2.5),
        roundToPlateIncrement(180 * 0.65, 2.5),
        roundToPlateIncrement(180 * 0.65, 2.5),
        roundToPlateIncrement(180 * 0.65, 2.5),
        roundToPlateIncrement(180 * 0.65, 2.5),
      ]);

      const benchSets = await querySets(fslWeek1Days[1].id, 'Bench Press');
      expect(benchSets.map((s) => s.target_load)).toEqual([
        roundToPlateIncrement(120 * 0.65, 2.5),
        roundToPlateIncrement(120 * 0.75, 2.5),
        roundToPlateIncrement(120 * 0.85, 2.5),
        roundToPlateIncrement(120 * 0.65, 2.5),
        roundToPlateIncrement(120 * 0.65, 2.5),
        roundToPlateIncrement(120 * 0.65, 2.5),
        roundToPlateIncrement(120 * 0.65, 2.5),
        roundToPlateIncrement(120 * 0.65, 2.5),
      ]);

      const deadliftSets = await querySets(fslWeek1Days[2].id, 'Deadlift');
      expect(deadliftSets.map((s) => s.target_load)).toEqual([
        130, 150, 170, 130, 130, 130, 130, 130,
      ]);

      // 2) 3-day Spine-Sparing Powerbuilding instantiation
      const spineProgram = await instantiateAndActivate(db, {
        templateProgramId: 'seed-program-spine-sparing-powerbuilding-8',
        startDate: '2026-06-01', // Monday
        userMaxes: { squat: 160, bench: 110, deadlift: 180 },
        trainingDaysPerWeek: 3,
        plateIncrementKg: 2.5,
      });

      const spineWeek1Days = await getProgramDaysForWeek(db, spineProgram.id, 1);
      expect(toRelativeOffsets(spineWeek1Days.map((d) => d.scheduledDate))).toEqual([0, 2, 4]);

      const spineBenchSets = await querySets(spineWeek1Days[0].id, 'Bench Press');
      expect(spineBenchSets.length).toBe(4);
      for (const s of spineBenchSets) {
        expect(s.target_load).toBe(
          roundToPlateIncrement(110 * (s.target_percent / 100), 2.5),
        );
      }

      const spineSsbSets = await querySets(spineWeek1Days[0].id, 'Safety Bar Squat');
      expect(spineSsbSets.length).toBe(3);
      for (const s of spineSsbSets) {
        expect(s.target_load).toBe(
          roundToPlateIncrement(160 * (s.target_percent / 100), 2.5),
        );
      }

      const spineSldlSets = await querySets(spineWeek1Days[1].id, 'Stiff-Leg Deadlift');
      expect(spineSldlSets.length).toBe(3);
      for (const s of spineSldlSets) {
        expect(s.target_load).toBe(
          roundToPlateIncrement(180 * (s.target_percent / 100), 2.5),
        );
      }
    } finally {
      close();
    }
  });
});
