import { describe, expect, it } from '@jest/globals';

import {
  OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
  type AthleteCoachProfile,
} from '@/src/services/athleteCoachContextService';
import type { ImportedPlanData } from '@/src/services/importedPlanService';
import {
  validateFutureSetsAgainstAthletePolicy,
  validatePlanAgainstAthletePolicy,
} from '@/src/services/athletePolicyPreflight';
import type { FuturePlannedSetWithContext } from '@/src/repositories/programRepository';

const enabledProfile: AthleteCoachProfile = {
  ...OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
  enabled: true,
};

describe('athletePolicyPreflight', () => {
  it('passes immediately when athlete policy is disabled', () => {
    const plan: ImportedPlanData = {
      name: 'Any Plan',
      type: 'strength',
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          days: [
            {
              dayNumber: 1,
              title: 'Day 1',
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

    const report = validatePlanAgainstAthletePolicy(plan, {
      profile: { ...enabledProfile, enabled: false },
    });
    expect(report.passed).toBe(true);
    expect(report.policyEnabled).toBe(false);
    expect(report.blacklistedMatches).toHaveLength(0);
  });

  it('catches blacklisted exercises, suggests whitelist alternatives, and passes whitelisted swaps', () => {
    const plan: ImportedPlanData = {
      name: 'Check Plan',
      type: 'strength',
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          days: [
            {
              dayNumber: 1,
              title: 'Lower',
              exercises: [
                {
                  exerciseNameEn: 'Safety Bar Squat',
                  exerciseNameZh: '安全杠深蹲',
                  role: 'variation',
                  targetSets: 4,
                  targetReps: 6,
                  muscleGroups: ['Quads', 'Glutes'],
                  sets: Array.from({ length: 4 }, (_, i) => ({ setNumber: i + 1, targetReps: 6 })),
                },
                {
                  exerciseNameEn: 'Conventional Deadlift',
                  exerciseNameZh: '传统硬拉',
                  role: 'competition',
                  targetSets: 3,
                  targetReps: 5,
                  muscleGroups: ['Hamstrings', 'Back'],
                  sets: Array.from({ length: 3 }, (_, i) => ({ setNumber: i + 1, targetReps: 5 })),
                },
                {
                  exerciseNameEn: 'Leg Press',
                  role: 'accessory',
                  targetSets: 3,
                  targetReps: 10,
                  muscleGroups: ['Quads'],
                  sets: Array.from({ length: 3 }, (_, i) => ({ setNumber: i + 1, targetReps: 10 })),
                },
              ],
            },
          ],
        },
      ],
    };

    const report = validatePlanAgainstAthletePolicy(plan, {
      profile: enabledProfile,
    });
    expect(report.passed).toBe(false);
    expect(report.weeklyVolumeBounds).toEqual({ min: 8, max: 14 });
    expect(report.blacklistedMatches.map((m) => m.exerciseNameEn)).toEqual([
      'Conventional Deadlift',
      'Leg Press',
    ]);
    expect(report.blacklistedMatches[0].suggestedWhitelist.length).toBeGreaterThan(0);
    expect(report.warningsZh.length).toBe(2);
    expect(report.warningsEn.length).toBe(2);
  });

  it('flags weekly muscle volume overflow against parsed bounds', () => {
    const plan: ImportedPlanData = {
      name: 'High Vol Quads',
      type: 'hypertrophy',
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          days: [
            {
              dayNumber: 1,
              title: 'D1',
              exercises: [
                {
                  exerciseNameEn: 'Belt Squat',
                  role: 'variation',
                  targetSets: 16,
                  targetReps: 8,
                  muscleGroups: ['Quads'],
                  sets: Array.from({ length: 16 }, (_, i) => ({ setNumber: i + 1, targetReps: 8 })),
                },
              ],
            },
          ],
        },
      ],
    };

    const report = validatePlanAgainstAthletePolicy(plan, {
      profile: enabledProfile,
    });
    expect(report.passed).toBe(false);
    expect(report.blacklistedMatches).toHaveLength(0);
    expect(report.volumeViolations).toEqual([
      {
        weekNumber: 1,
        muscleGroup: 'Quads',
        totalSets: 16,
        minSets: 8,
        maxSets: 14,
        kind: 'above_max',
      },
    ]);
  });

  it('validates instantiated future sets against athlete policy', () => {
    const futureSets: FuturePlannedSetWithContext[] = [
      {
        set: {
          id: 'ps-1',
          plannedExerciseId: 'pe-1',
          setNumber: 1,
          createdAt: '2026-05-01T00:00:00Z',
        },
        programWeekId: 'pw-1',
        weekNumber: 1,
        weekPhase: 'accumulation',
        programDayId: 'pd-1',
        dayNumber: 1,
        dayTitle: 'Day 1',
        scheduledDate: '2026-05-04',
        exerciseId: 'ex-row',
        exerciseNameEn: 'Bent-Over Barbell Row',
        exerciseNameZh: '杠铃划船',
        liftFamily: 'accessory',
        role: 'accessory',
        muscleGroups: ['Back'],
        totalSetsInExercise: 1,
      },
    ];

    const report = validateFutureSetsAgainstAthletePolicy(futureSets, {
      profile: enabledProfile,
    });
    expect(report.passed).toBe(false);
    expect(report.blacklistedMatches).toHaveLength(1);
    expect(report.blacklistedMatches[0].exerciseNameEn).toBe('Bent-Over Barbell Row');
  });
});
