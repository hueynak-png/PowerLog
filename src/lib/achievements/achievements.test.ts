/**
 * Unit tests for the PowerLog achievements / strength milestones engine.
 *
 * Every assertion that depends on "today" passes an explicit `referenceDate`
 * so the suite stays fully deterministic.
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { calculateDots } from '@/src/lib/strengthScore';

import {
  ACHIEVEMENT_BY_ID,
  ACHIEVEMENT_CATALOG,
  ACHIEVEMENT_GROUP_ORDER,
  ACHIEVEMENT_GROUP_TITLE_KEYS,
} from './catalog';
import {
  computeWeeklyRhythmStats,
  createEmptyAchievementFacts,
  diffNewlyUnlockedAchievements,
  evaluateAchievements,
} from './evaluator';
import {
  ACHIEVEMENT_LOCAL_STATE_KEY,
  MAX_PINNED_ACHIEVEMENTS,
  clearAchievementLocalState,
  createDefaultAchievementLocalState,
  loadAchievementLocalState,
  markAchievementsSeen,
  reconcileSeenAchievements,
  togglePinnedAchievement,
} from './localState';
import type {
  AchievementEvaluationResult,
  AchievementFacts,
  EvaluatedAchievement,
  WeeklySessionBucket,
} from './types';

/* ------------------------------------------------------------------ */
/* localStorage mock (node environment has no window)                  */
/* ------------------------------------------------------------------ */

const mockStorageValues = new Map<string, string>();

jest.mock('@/src/lib/storageNamespace', () => ({
  getScopedLocalStorageItem: (key: string): string | null =>
    mockStorageValues.has(key) ? (mockStorageValues.get(key) as string) : null,
  setScopedLocalStorageItem: (key: string, value: string): void => {
    mockStorageValues.set(key, value);
  },
  removeScopedLocalStorageItem: (key: string): void => {
    mockStorageValues.delete(key);
  },
}));

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

const findAchievement = (
  result: AchievementEvaluationResult,
  id: string,
): EvaluatedAchievement => {
  const match = result.achievements.find((item) => item.definition.id === id);
  if (!match) {
    throw new Error(`Achievement "${id}" was not present in the evaluation result`);
  }
  return match;
};

const unlockedIds = (result: AchievementEvaluationResult): string[] =>
  result.achievements.filter((item) => item.unlocked).map((item) => item.definition.id);

const buildBucket = (
  weekStart: string,
  completedSessions: number,
  restDays: number,
  lastSessionDate?: string,
): WeeklySessionBucket => ({
  weekStart,
  completedSessions,
  restDays,
  ...(lastSessionDate ? { lastSessionDate } : {}),
});

/* ------------------------------------------------------------------ */
/* 1. Catalog integrity                                                */
/* ------------------------------------------------------------------ */

describe('achievement catalog integrity', () => {
  it('declares exactly 29 milestones: 19 strength + 10 discipline', () => {
    expect(ACHIEVEMENT_CATALOG).toHaveLength(29);

    const strength = ACHIEVEMENT_CATALOG.filter((item) => item.category === 'strength');
    const discipline = ACHIEVEMENT_CATALOG.filter((item) => item.category === 'discipline');

    expect(strength).toHaveLength(19);
    expect(discipline).toHaveLength(10);
    expect(strength.length + discipline.length).toBe(ACHIEVEMENT_CATALOG.length);
  });

  it('uses unique ids and exposes each one through ACHIEVEMENT_BY_ID', () => {
    const ids = ACHIEVEMENT_CATALOG.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ACHIEVEMENT_BY_ID.size).toBe(ACHIEVEMENT_CATALOG.length);

    for (const id of ids) {
      expect(ACHIEVEMENT_BY_ID.get(id)?.id).toBe(id);
    }
  });

  it('only uses groups from ACHIEVEMENT_GROUP_ORDER and covers every declared group', () => {
    const usedGroups = new Set(ACHIEVEMENT_CATALOG.map((item) => item.group));

    for (const group of usedGroups) {
      expect(ACHIEVEMENT_GROUP_ORDER).toContain(group);
    }
    for (const group of ACHIEVEMENT_GROUP_ORDER) {
      expect(usedGroups.has(group)).toBe(true);
      expect(ACHIEVEMENT_GROUP_TITLE_KEYS[group]).toBe(`achievements.groups.${group}`);
    }
  });

  it('keeps catalog entries ordered by ACHIEVEMENT_GROUP_ORDER', () => {
    let previousIndex = 0;

    for (const item of ACHIEVEMENT_CATALOG) {
      const index = ACHIEVEMENT_GROUP_ORDER.indexOf(item.group);
      expect(index).toBeGreaterThanOrEqual(previousIndex);
      previousIndex = index;
    }
  });

  it('formats every titleKey / descriptionKey from the achievement id', () => {
    for (const item of ACHIEVEMENT_CATALOG) {
      expect(item.titleKey).toBe(`achievements.items.${item.id}.title`);
      expect(item.descriptionKey).toBe(`achievements.items.${item.id}.desc`);
      expect(item.titleKey.startsWith('achievements.')).toBe(true);
      expect(item.descriptionKey.startsWith('achievements.')).toBe(true);
    }
  });

  it('declares positive finite targets, valid tiers and known units', () => {
    const allowedUnits = ['kg', 'tonnes', 'bw_ratio', 'dots', 'sessions', 'weeks'];

    for (const item of ACHIEVEMENT_CATALOG) {
      expect(Number.isFinite(item.target)).toBe(true);
      expect(item.target).toBeGreaterThan(0);
      expect(item.tier).toBeGreaterThanOrEqual(1);
      expect(allowedUnits).toContain(item.unit);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 2. Empty facts                                                      */
/* ------------------------------------------------------------------ */

describe('createEmptyAchievementFacts and the empty evaluation', () => {
  const referenceDate = '2024-01-01';

  it('produces zeroed facts for the requested sex', () => {
    const maleFacts = createEmptyAchievementFacts();
    expect(maleFacts.athleteSex).toBe('male');
    expect(maleFacts.liftActualWeights).toEqual({ squat: [], bench: [], deadlift: [] });
    expect(maleFacts.liftReliableE1rms).toEqual({ squat: [], bench: [], deadlift: [] });
    expect(maleFacts.bodyweightHistory).toEqual([]);
    expect(maleFacts.completedSessionDates).toEqual([]);
    expect(maleFacts.sessionTonnageEvents).toEqual([]);
    expect(maleFacts.weeklyBuckets).toEqual([]);

    expect(createEmptyAchievementFacts('female').athleteSex).toBe('female');
  });

  it('unlocks nothing and reports a zero completion ratio', () => {
    const result = evaluateAchievements(createEmptyAchievementFacts(), { referenceDate });

    expect(result.summary.totalCount).toBe(29);
    expect(result.summary.unlockedCount).toBe(0);
    expect(result.summary.completionRatio).toBe(0);
    expect(result.summary.recentUnlocked).toEqual([]);
    expect(result.summary.byCategory).toEqual({
      strength: { unlocked: 0, total: 19 },
      discipline: { unlocked: 0, total: 10 },
    });

    expect(result.achievements).toHaveLength(29);
    expect(result.achievements.every((item) => item.unlocked === false)).toBe(true);
    expect(result.achievements.every((item) => item.achievedDate === null)).toBe(true);
  });

  it('populates nextMilestones with resolvable locked milestones', () => {
    const result = evaluateAchievements(createEmptyAchievementFacts(), { referenceDate });

    expect(result.summary.nextMilestones.length).toBeGreaterThan(0);
    expect(result.summary.nextMilestones.length).toBeLessThanOrEqual(3);

    for (const milestone of result.summary.nextMilestones) {
      expect(milestone.unlocked).toBe(false);
      expect(milestone.missingRequirement).toBeUndefined();
    }
  });

  it("flags relative strength and DOTS milestones with missingRequirement 'bodyweight'", () => {
    const result = evaluateAchievements(createEmptyAchievementFacts(), { referenceDate });

    const bodyweightDependent = ACHIEVEMENT_CATALOG.filter(
      (item) => item.group === 'relative_strength' || item.group === 'dots_tier',
    );

    expect(bodyweightDependent).toHaveLength(7);

    for (const definition of bodyweightDependent) {
      const evaluated = findAchievement(result, definition.id);
      expect(evaluated.unlocked).toBe(false);
      expect(evaluated.achievedDate).toBeNull();
      expect(evaluated.missingRequirement).toBe('bodyweight');
    }

    expect(findAchievement(result, 'bench_60').missingRequirement).toBeUndefined();
    expect(findAchievement(result, 'sessions_1').missingRequirement).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* 3. Plate Club                                                       */
/* ------------------------------------------------------------------ */

describe('plate club milestones', () => {
  const referenceDate = '2024-12-31';

  it('unlocks on the FIRST date a real bar weight reaches the target', () => {
    const facts = createEmptyAchievementFacts();
    // Deliberately unsorted input: evaluators must sort defensively.
    facts.liftActualWeights = {
      bench: [
        { date: '2024-06-01', value: 120 },
        { date: '2024-01-10', value: 62.5 },
        { date: '2024-03-05', value: 105 },
      ],
      squat: [{ date: '2024-02-01', value: 105 }],
      deadlift: [
        { date: '2024-08-01', value: 200 },
        { date: '2024-02-15', value: 145 },
      ],
    };

    const result = evaluateAchievements(facts, { referenceDate });

    const bench60 = findAchievement(result, 'bench_60');
    expect(bench60.unlocked).toBe(true);
    expect(bench60.achievedDate).toBe('2024-01-10');
    expect(bench60.progress).toBe(1);
    expect(bench60.currentValue).toBe(120);

    const bench100 = findAchievement(result, 'bench_100');
    expect(bench100.unlocked).toBe(true);
    expect(bench100.achievedDate).toBe('2024-03-05');
    expect(bench100.currentValue).toBe(120);

    const bench140 = findAchievement(result, 'bench_140');
    expect(bench140.unlocked).toBe(false);
    expect(bench140.achievedDate).toBeNull();
    expect(bench140.currentValue).toBe(120);
    expect(bench140.progress).toBeCloseTo(120 / 140, 5);

    expect(findAchievement(result, 'squat_100').achievedDate).toBe('2024-02-01');
    expect(findAchievement(result, 'squat_140').unlocked).toBe(false);

    // deadlift_140 is hit by the 145 kg event, not the later 200 kg one.
    expect(findAchievement(result, 'deadlift_140').achievedDate).toBe('2024-02-15');
    expect(findAchievement(result, 'deadlift_180').achievedDate).toBe('2024-08-01');
    expect(findAchievement(result, 'deadlift_220').unlocked).toBe(false);
  });

  it('ignores estimated 1RMs and malformed / non-positive entries', () => {
    const facts = createEmptyAchievementFacts();
    facts.liftActualWeights = {
      bench: [
        { date: 'not-a-date', value: 500 },
        { date: '2024-01-01', value: 0 },
        { date: '2024-02-02', value: 100 },
      ],
      squat: [],
      deadlift: [],
    };
    facts.liftReliableE1rms = {
      bench: [{ date: '2024-01-01', value: 500 }],
      squat: [],
      deadlift: [],
    };

    const result = evaluateAchievements(facts, { referenceDate });

    expect(findAchievement(result, 'bench_100').achievedDate).toBe('2024-02-02');
    expect(findAchievement(result, 'bench_140').unlocked).toBe(false);
    expect(findAchievement(result, 'bench_140').currentValue).toBe(100);
  });
});

/* ------------------------------------------------------------------ */
/* 4. SBD total                                                        */
/* ------------------------------------------------------------------ */

describe('SBD total milestones', () => {
  const referenceDate = '2024-12-31';

  it('requires all three lifts before unlocking, even when two lifts sum past 300 kg', () => {
    const facts = createEmptyAchievementFacts();
    facts.liftReliableE1rms = {
      squat: [{ date: '2024-01-01', value: 180 }],
      bench: [{ date: '2024-01-02', value: 130 }],
      deadlift: [],
    };

    const result = evaluateAchievements(facts, { referenceDate });
    const sbd300 = findAchievement(result, 'sbd_300');

    expect(sbd300.unlocked).toBe(false);
    expect(sbd300.achievedDate).toBeNull();
    // Partial sums are hard-capped below completion to avoid a false "nearly done" signal.
    expect(sbd300.progress).toBeGreaterThan(0);
    expect(sbd300.progress).toBeLessThanOrEqual(0.95);
    expect(sbd300.currentValue).toBe(310);
    expect(result.summary.peakSbdTotalKg).toBe(0);
  });

  it('unlocks sbd_300 / sbd_454 on the exact dates the thresholds are crossed', () => {
    const facts = createEmptyAchievementFacts();
    facts.liftReliableE1rms = {
      squat: [
        { date: '2024-01-01', value: 150 },
        { date: '2024-02-01', value: 200 },
      ],
      bench: [
        { date: '2024-01-05', value: 100 },
        { date: '2024-03-01', value: 150 },
      ],
      deadlift: [
        { date: '2024-01-10', value: 180 },
        { date: '2024-04-01', value: 220 },
      ],
    };

    const result = evaluateAchievements(facts, { referenceDate });

    // Running total: 150 -> 250 -> 430 (300 crossed) -> 480 (454 crossed) -> 530 -> 570.
    const sbd300 = findAchievement(result, 'sbd_300');
    expect(sbd300.unlocked).toBe(true);
    expect(sbd300.achievedDate).toBe('2024-01-10');
    expect(sbd300.progress).toBe(1);

    const sbd454 = findAchievement(result, 'sbd_454');
    expect(sbd454.unlocked).toBe(true);
    expect(sbd454.achievedDate).toBe('2024-02-01');

    const sbd600 = findAchievement(result, 'sbd_600');
    expect(sbd600.unlocked).toBe(false);
    expect(sbd600.achievedDate).toBeNull();
    expect(sbd600.progress).toBeCloseTo(570 / 600, 5);

    expect(result.summary.peakSbdTotalKg).toBe(570);
  });
});

/* ------------------------------------------------------------------ */
/* 5. Relative strength & DOTS                                         */
/* ------------------------------------------------------------------ */

describe('relative strength milestones', () => {
  const referenceDate = '2024-12-31';

  it('evaluates against the chronological bodyweight in effect on each lift date', () => {
    const facts = createEmptyAchievementFacts();
    facts.bodyweightHistory = [
      { date: '2024-01-01', bodyweight: 100 },
      { date: '2024-07-01', bodyweight: 80 },
    ];
    facts.liftReliableE1rms = {
      squat: [],
      bench: [],
      deadlift: [{ date: '2024-02-01', value: 170 }],
    };

    const result = evaluateAchievements(facts, { referenceDate });
    const rel = findAchievement(result, 'rel_deadlift_2_0');

    // 170 / 100 kg on 2024-02-01 = 1.7 (locked); 170 / 80 kg from 2024-07-01 = 2.125 (unlocked).
    expect(rel.unlocked).toBe(true);
    expect(rel.achievedDate).toBe('2024-07-01');
    expect(rel.currentValue).toBe(2.13);
    expect(rel.progress).toBe(1);
  });

  it('falls back to the earliest recorded bodyweight for lifts logged before any weigh-in', () => {
    const facts = createEmptyAchievementFacts();
    facts.bodyweightHistory = [{ date: '2024-01-01', bodyweight: 100 }];
    facts.liftReliableE1rms = {
      squat: [],
      bench: [{ date: '2023-06-01', value: 100 }],
      deadlift: [],
    };

    const result = evaluateAchievements(facts, { referenceDate: '2023-12-31' });
    const rel = findAchievement(result, 'rel_bench_1_0');

    expect(rel.unlocked).toBe(true);
    expect(rel.achievedDate).toBe('2023-06-01');
    expect(rel.currentValue).toBe(1);
  });

  it('reports normalised progress when the ratio is still below the target', () => {
    const facts = createEmptyAchievementFacts();
    facts.bodyweightHistory = [{ date: '2024-01-01', bodyweight: 100 }];
    facts.liftReliableE1rms = {
      squat: [],
      bench: [{ date: '2024-02-01', value: 80 }],
      deadlift: [],
    };

    const result = evaluateAchievements(facts, { referenceDate });
    const rel = findAchievement(result, 'rel_bench_1_0');

    expect(rel.unlocked).toBe(false);
    expect(rel.achievedDate).toBeNull();
    expect(rel.currentValue).toBe(0.8);
    expect(rel.progress).toBeCloseTo(0.8, 5);
    expect(rel.missingRequirement).toBeUndefined();
  });
});

describe('DOTS milestones', () => {
  const referenceDate = '2024-12-31';

  const buildSbdFacts = (sex: 'male' | 'female'): AchievementFacts => {
    const facts = createEmptyAchievementFacts(sex);
    facts.bodyweightHistory = [{ date: '2024-01-01', bodyweight: 100 }];
    facts.liftReliableE1rms = {
      squat: [{ date: '2024-01-01', value: 200 }],
      bench: [{ date: '2024-01-01', value: 150 }],
      deadlift: [{ date: '2024-01-01', value: 250 }],
    };
    return facts;
  };

  it('differentiates male and female coefficients exactly like calculateDots', () => {
    const maleDots = calculateDots(600, 100, 'male');
    const femaleDots = calculateDots(600, 100, 'female');

    // Sanity check on the coefficients themselves: identical totals score very differently.
    expect(maleDots).toBeGreaterThan(325);
    expect(maleDots).toBeLessThan(400);
    expect(femaleDots).toBeGreaterThan(475);
    expect(femaleDots).not.toBe(maleDots);

    const maleResult = evaluateAchievements(buildSbdFacts('male'), { referenceDate });
    expect(maleResult.summary.peakDots).toBe(maleDots);

    const maleDots325 = findAchievement(maleResult, 'dots_325');
    expect(maleDots325.unlocked).toBe(true);
    expect(maleDots325.achievedDate).toBe('2024-01-01');
    expect(maleDots325.currentValue).toBe(maleDots);

    const maleDots400 = findAchievement(maleResult, 'dots_400');
    expect(maleDots400.unlocked).toBe(false);
    expect(maleDots400.progress).toBeCloseTo(maleDots / 400, 5);

    const femaleResult = evaluateAchievements(buildSbdFacts('female'), { referenceDate });
    expect(femaleResult.summary.peakDots).toBe(femaleDots);

    const femaleDots475 = findAchievement(femaleResult, 'dots_475');
    expect(femaleDots475.unlocked).toBe(true);
    expect(femaleDots475.achievedDate).toBe('2024-01-01');
    expect(femaleDots475.currentValue).toBe(femaleDots);
  });

  it("sets missingRequirement: 'bodyweight' when no bodyweight history exists", () => {
    const facts = createEmptyAchievementFacts('male');
    facts.liftReliableE1rms = {
      squat: [{ date: '2024-01-01', value: 200 }],
      bench: [{ date: '2024-01-01', value: 150 }],
      deadlift: [{ date: '2024-01-01', value: 250 }],
    };

    const result = evaluateAchievements(facts, { referenceDate });

    for (const id of ['dots_250', 'dots_325', 'dots_400', 'dots_475']) {
      const evaluated = findAchievement(result, id);
      expect(evaluated.unlocked).toBe(false);
      expect(evaluated.achievedDate).toBeNull();
      expect(evaluated.missingRequirement).toBe('bodyweight');
    }

    expect(result.summary.peakDots).toBe(0);
    expect(result.summary.peakSbdTotalKg).toBe(600);
  });
});

/* ------------------------------------------------------------------ */
/* 6. Sessions & tonnage                                               */
/* ------------------------------------------------------------------ */

describe('session count milestones', () => {
  const referenceDate = '2024-12-31';

  it('unlocks sessions_1 / sessions_10 on the exact first and tenth session dates', () => {
    const sessionDates = [
      '2024-01-01',
      '2024-01-03',
      '2024-01-05',
      '2024-01-08',
      '2024-01-10',
      '2024-01-12',
      '2024-01-15',
      '2024-01-17',
      '2024-01-19',
      '2024-01-22',
      '2024-01-24',
      '2024-01-26',
    ];

    const facts = createEmptyAchievementFacts();
    // Unsorted input on purpose: the evaluator must sort before indexing.
    facts.completedSessionDates = sessionDates.slice().reverse();

    const result = evaluateAchievements(facts, { referenceDate });

    const first = findAchievement(result, 'sessions_1');
    expect(first.unlocked).toBe(true);
    expect(first.achievedDate).toBe('2024-01-01');

    const tenth = findAchievement(result, 'sessions_10');
    expect(tenth.unlocked).toBe(true);
    expect(tenth.achievedDate).toBe('2024-01-22');
    expect(tenth.currentValue).toBe(12);

    const fifty = findAchievement(result, 'sessions_50');
    expect(fifty.unlocked).toBe(false);
    expect(fifty.achievedDate).toBeNull();
    expect(fifty.progress).toBeCloseTo(12 / 50, 5);

    expect(result.summary.totalCompletedSessions).toBe(12);
  });
});

describe('tonnage milestones', () => {
  const referenceDate = '2024-12-31';

  it('unlocks tonnage_10t on the exact session that crosses 10,000 kg', () => {
    const facts = createEmptyAchievementFacts();
    facts.sessionTonnageEvents = [
      { date: '2024-01-01', value: 4000 },
      { date: '2024-01-05', value: 3500 },
      { date: '2024-01-10', value: 3000 },
      { date: '2024-01-15', value: 2000 },
    ];

    const result = evaluateAchievements(facts, { referenceDate });

    // Cumulative: 4,000 -> 7,500 -> 10,500 (10 t crossed) -> 12,500.
    const tenTonnes = findAchievement(result, 'tonnage_10t');
    expect(tenTonnes.unlocked).toBe(true);
    expect(tenTonnes.achievedDate).toBe('2024-01-10');
    expect(tenTonnes.currentValue).toBe(12.5);
    expect(tenTonnes.progress).toBe(1);

    const hundredTonnes = findAchievement(result, 'tonnage_100t');
    expect(hundredTonnes.unlocked).toBe(false);
    expect(hundredTonnes.achievedDate).toBeNull();
    expect(hundredTonnes.progress).toBeCloseTo(12.5 / 100, 5);

    expect(result.summary.totalTonnageKg).toBe(12500);
  });

  it('does not unlock when cumulative tonnage stays below the threshold', () => {
    const facts = createEmptyAchievementFacts();
    facts.sessionTonnageEvents = [
      { date: '2024-01-01', value: 4000 },
      { date: '2024-01-05', value: 3500 },
    ];

    const result = evaluateAchievements(facts, { referenceDate });
    const tenTonnes = findAchievement(result, 'tonnage_10t');

    expect(tenTonnes.unlocked).toBe(false);
    expect(tenTonnes.achievedDate).toBeNull();
    expect(tenTonnes.progress).toBeCloseTo(0.75, 5);
    expect(result.summary.totalTonnageKg).toBe(7500);
  });
});

/* ------------------------------------------------------------------ */
/* 7. Weekly rhythm (consistency)                                      */
/* ------------------------------------------------------------------ */

describe('computeWeeklyRhythmStats', () => {
  it('counts four consecutive qualifying weeks and stamps the last session date', () => {
    const buckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 3, 2, '2024-01-13'),
      buildBucket('2024-01-15', 2, 2, '2024-01-20'),
      buildBucket('2024-01-22', 2, 3, '2024-01-27'),
    ];

    const stats = computeWeeklyRhythmStats(buckets, '2024-01-27');

    expect(stats.currentWeeklyStreak).toBe(4);
    expect(stats.bestWeeklyStreak).toBe(4);
    expect(stats.streakMilestones.get(1)).toBe('2024-01-06');
    expect(stats.streakMilestones.get(2)).toBe('2024-01-13');
    expect(stats.streakMilestones.get(3)).toBe('2024-01-20');
    expect(stats.streakMilestones.get(4)).toBe('2024-01-27');
  });

  it('unlocks streak_weeks_4 with the exact date of the 4th qualifying week', () => {
    const facts = createEmptyAchievementFacts();
    facts.weeklyBuckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 3, 2, '2024-01-13'),
      buildBucket('2024-01-15', 2, 2, '2024-01-20'),
      buildBucket('2024-01-22', 2, 3, '2024-01-27'),
    ];

    const result = evaluateAchievements(facts, { referenceDate: '2024-01-27' });

    const streak4 = findAchievement(result, 'streak_weeks_4');
    expect(streak4.unlocked).toBe(true);
    expect(streak4.achievedDate).toBe('2024-01-27');
    expect(streak4.currentValue).toBe(4);
    expect(streak4.progress).toBe(1);

    expect(findAchievement(result, 'streak_weeks_12').unlocked).toBe(false);
    expect(result.summary.currentWeeklyStreak).toBe(4);
    expect(result.summary.bestWeeklyStreak).toBe(4);
  });

  it('preserves (but does not increment) the streak during a protected recovery week', () => {
    const buckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 2, 3, '2024-01-13'),
      buildBucket('2024-01-15', 0, 3), // recovery week: restDays >= 2
      buildBucket('2024-01-22', 2, 3, '2024-01-27'),
      buildBucket('2024-01-29', 2, 3, '2024-02-03'),
    ];

    const stats = computeWeeklyRhythmStats(buckets, '2024-02-03');

    // 1 -> 2 -> (protected, still 2) -> 3 -> 4
    expect(stats.currentWeeklyStreak).toBe(4);
    expect(stats.bestWeeklyStreak).toBe(4);
    expect(stats.streakMilestones.get(3)).toBe('2024-01-27');
    expect(stats.streakMilestones.get(4)).toBe('2024-02-03');
  });

  it('also protects a week with a single session and at least one rest day', () => {
    const buckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 1, 1, '2024-01-10'), // protected: 1 session + 1 rest day
      buildBucket('2024-01-15', 2, 3, '2024-01-20'),
    ];

    const stats = computeWeeklyRhythmStats(buckets, '2024-01-20');

    expect(stats.currentWeeklyStreak).toBe(2);
    expect(stats.bestWeeklyStreak).toBe(2);
  });

  it('does not break the streak for an in-progress reference week with no sessions yet', () => {
    const buckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 2, 3, '2024-01-13'),
    ];

    // Wednesday of the week after the last recorded session.
    const stats = computeWeeklyRhythmStats(buckets, '2024-01-17');

    expect(stats.currentWeeklyStreak).toBe(2);
    expect(stats.bestWeeklyStreak).toBe(2);
  });

  it('resets currentWeeklyStreak on a later break while bestWeeklyStreak keeps the record', () => {
    const facts = createEmptyAchievementFacts();
    facts.weeklyBuckets = [
      buildBucket('2024-01-01', 2, 3, '2024-01-06'),
      buildBucket('2024-01-08', 2, 3, '2024-01-13'),
      buildBucket('2024-01-15', 2, 3, '2024-01-20'),
      buildBucket('2024-01-22', 2, 3, '2024-01-27'),
    ];

    // Two empty weeks after the streak: 2024-01-29 and the reference week of 2024-02-05.
    const referenceDate = '2024-02-10';

    const stats = computeWeeklyRhythmStats(facts.weeklyBuckets, referenceDate);
    expect(stats.currentWeeklyStreak).toBe(0);
    expect(stats.bestWeeklyStreak).toBe(4);

    const result = evaluateAchievements(facts, { referenceDate });
    expect(result.summary.currentWeeklyStreak).toBe(0);
    expect(result.summary.bestWeeklyStreak).toBe(4);

    const streak4 = findAchievement(result, 'streak_weeks_4');
    expect(streak4.unlocked).toBe(true);
    expect(streak4.achievedDate).toBe('2024-01-27');

    expect(findAchievement(result, 'streak_weeks_12').unlocked).toBe(false);
  });

  it('merges duplicate buckets for the same week before counting', () => {
    const stats = computeWeeklyRhythmStats(
      [
        buildBucket('2024-01-01', 1, 2, '2024-01-03'),
        buildBucket('2024-01-01', 1, 1, '2024-01-06'),
      ],
      '2024-01-06',
    );

    // 1 + 1 = 2 sessions in the week -> qualifies.
    expect(stats.currentWeeklyStreak).toBe(1);
    expect(stats.bestWeeklyStreak).toBe(1);
    expect(stats.streakMilestones.get(1)).toBe('2024-01-06');
  });

  it('returns a zeroed result for empty or invalid input', () => {
    const stats = computeWeeklyRhythmStats([], '2024-01-01');

    expect(stats.currentWeeklyStreak).toBe(0);
    expect(stats.bestWeeklyStreak).toBe(0);
    expect(stats.streakMilestones.size).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* 8. Diffing newly unlocked achievements                              */
/* ------------------------------------------------------------------ */

describe('diffNewlyUnlockedAchievements', () => {
  const referenceDate = '2024-12-31';

  it('returns an empty array when nothing changed', () => {
    const facts = createEmptyAchievementFacts();
    const before = evaluateAchievements(facts, { referenceDate });
    const after = evaluateAchievements(facts, { referenceDate });

    expect(diffNewlyUnlockedAchievements(before, after)).toEqual([]);
  });

  it('returns only the milestones that flipped from locked to unlocked', () => {
    const beforeFacts = createEmptyAchievementFacts();
    beforeFacts.liftActualWeights = {
      squat: [],
      bench: [{ date: '2024-01-10', value: 60 }],
      deadlift: [],
    };

    const afterFacts = createEmptyAchievementFacts();
    afterFacts.liftActualWeights = {
      squat: [],
      bench: [
        { date: '2024-01-10', value: 60 },
        { date: '2024-03-01', value: 105 },
      ],
      deadlift: [],
    };
    afterFacts.completedSessionDates = ['2024-03-01'];

    const before = evaluateAchievements(beforeFacts, { referenceDate });
    const after = evaluateAchievements(afterFacts, { referenceDate });

    expect(unlockedIds(before)).toEqual(['bench_60']);
    expect(unlockedIds(after).sort()).toEqual(['bench_100', 'bench_60', 'sessions_1']);

    const newlyUnlocked = diffNewlyUnlockedAchievements(before, after);
    // Strength milestones sort before discipline milestones.
    expect(newlyUnlocked.map((item) => item.definition.id)).toEqual(['bench_100', 'sessions_1']);

    for (const item of newlyUnlocked) {
      expect(item.unlocked).toBe(true);
      expect(item.achievedDate).toBe('2024-03-01');
    }
  });

  it('does not re-report milestones that were already unlocked before', () => {
    const beforeFacts = createEmptyAchievementFacts();
    beforeFacts.completedSessionDates = ['2024-01-01'];

    const afterFacts = createEmptyAchievementFacts();
    afterFacts.completedSessionDates = [
      '2024-01-01',
      '2024-01-02',
      '2024-01-03',
      '2024-01-04',
      '2024-01-05',
      '2024-01-06',
      '2024-01-07',
      '2024-01-08',
      '2024-01-09',
      '2024-01-10',
    ];

    const before = evaluateAchievements(beforeFacts, { referenceDate });
    const after = evaluateAchievements(afterFacts, { referenceDate });

    const newlyUnlocked = diffNewlyUnlockedAchievements(before, after);
    expect(newlyUnlocked.map((item) => item.definition.id)).toEqual(['sessions_10']);
  });
});

/* ------------------------------------------------------------------ */
/* 9. Device-local UI state                                            */
/* ------------------------------------------------------------------ */

describe('achievement local state', () => {
  beforeEach(() => {
    mockStorageValues.clear();
  });

  it('starts from an uninitialized default state', () => {
    const defaultState = createDefaultAchievementLocalState();

    expect(defaultState).toEqual({ initialized: false, seenUnlockedIds: [], pinnedIds: [] });
    expect(loadAchievementLocalState()).toEqual(defaultState);
  });

  it('marks historical unlocks as seen on first run without any discovery spam', () => {
    const firstRun = reconcileSeenAchievements(['bench_60', 'squat_100']);

    expect(firstRun.newlyDiscoveredIds).toEqual([]);
    expect(firstRun.state.initialized).toBe(true);
    expect(firstRun.state.seenUnlockedIds).toEqual(['bench_60', 'squat_100']);
    expect(loadAchievementLocalState().initialized).toBe(true);
    expect(loadAchievementLocalState().seenUnlockedIds).toEqual(['bench_60', 'squat_100']);
  });

  it('reports subsequent new unlocks as newly discovered', () => {
    reconcileSeenAchievements(['bench_60']);

    const second = reconcileSeenAchievements(['bench_60', 'bench_100']);

    expect(second.newlyDiscoveredIds).toEqual(['bench_100']);
    expect(second.state.initialized).toBe(true);
    expect(second.state.seenUnlockedIds).toEqual(['bench_60']);
  });

  it('markAchievementsSeen clears pending discoveries without dropping known ids', () => {
    reconcileSeenAchievements(['bench_60']);
    expect(reconcileSeenAchievements(['bench_60', 'bench_100']).newlyDiscoveredIds).toEqual([
      'bench_100',
    ]);

    const updated = markAchievementsSeen(['bench_100']);

    expect(updated.seenUnlockedIds).toEqual(['bench_60', 'bench_100']);
    expect(loadAchievementLocalState().seenUnlockedIds).toEqual(['bench_60', 'bench_100']);
    expect(reconcileSeenAchievements(['bench_60', 'bench_100']).newlyDiscoveredIds).toEqual([]);
  });

  it('respects MAX_PINNED_ACHIEVEMENTS when toggling pins', () => {
    expect(MAX_PINNED_ACHIEVEMENTS).toBe(3);

    togglePinnedAchievement('bench_60');
    togglePinnedAchievement('bench_100');
    togglePinnedAchievement('squat_100');

    const overflow = togglePinnedAchievement('deadlift_140');

    expect(overflow.pinnedIds).toHaveLength(MAX_PINNED_ACHIEVEMENTS);
    expect(overflow.pinnedIds).toEqual(['deadlift_140', 'squat_100', 'bench_100']);
    expect(loadAchievementLocalState().pinnedIds).toEqual([
      'deadlift_140',
      'squat_100',
      'bench_100',
    ]);

    const unpinned = togglePinnedAchievement('squat_100');
    expect(unpinned.pinnedIds).toEqual(['deadlift_140', 'bench_100']);
  });

  it('persists to the scoped key and clears back to defaults', () => {
    reconcileSeenAchievements(['bench_60']);

    expect(mockStorageValues.has(ACHIEVEMENT_LOCAL_STATE_KEY)).toBe(true);

    clearAchievementLocalState();

    expect(mockStorageValues.has(ACHIEVEMENT_LOCAL_STATE_KEY)).toBe(false);
    expect(loadAchievementLocalState()).toEqual(createDefaultAchievementLocalState());
  });

  it('falls back to defaults when stored JSON is corrupt', () => {
    mockStorageValues.set(ACHIEVEMENT_LOCAL_STATE_KEY, '{not-json');

    expect(loadAchievementLocalState()).toEqual(createDefaultAchievementLocalState());
  });
});
