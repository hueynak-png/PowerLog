import { describe, expect, it } from '@jest/globals';

import {
  buildAthleteCoachContextPrompt,
  DEFAULT_ATHLETE_COACH_PROFILE,
  parseBlacklistArray,
} from './athleteCoachContextService';
import {
  buildV2CyclePlanData,
  V2_CYCLE_PROGRAM_NAME,
} from './personalMigrationService';

describe('Athlete SSOT & V2 Cycle migration data', () => {
  it('builds a complete 4-week x 3-day V2 cycle starting with W20 deload and excluding blacklisted exercises', () => {
    const plan = buildV2CyclePlanData();
    expect(plan.name).toBe(V2_CYCLE_PROGRAM_NAME);
    expect(plan.weeks).toHaveLength(4);
    expect(plan.weeks[0].phase).toBe('deload');
    expect(plan.weeks[1].phase).toBe('accumulation');
    expect(plan.weeks[2].phase).toBe('intensification');
    expect(plan.weeks[3].phase).toBe('peak');

    const allExercises = plan.weeks.flatMap((w) =>
      w.days.flatMap((d) => d.exercises.map((e) => e.exerciseNameEn.toLowerCase())),
    );
    expect(allExercises).toContain('safety bar squat');
    expect(allExercises).toContain('stiff-leg deadlift');
    expect(allExercises).toContain('bench press');
    expect(allExercises).toContain('neutral-grip pull-up');
    expect(allExercises).toContain('seal row');
    expect(allExercises).not.toContain('conventional deadlift');
    expect(allExercises).not.toContain('barbell row');
    expect(allExercises).not.toContain('hack squat');
    expect(allExercises).not.toContain('leg press');
  });

  it('builds mandatory SSOT safety prompt and parses injury blacklist cleanly', () => {
    const prompt = buildAthleteCoachContextPrompt(DEFAULT_ATHLETE_COACH_PROFILE);
    expect(prompt).toBeDefined();
    expect(prompt).toContain('严格禁用黑名单');
    expect(prompt).toContain('RPE ≥ 8.5');
    expect(prompt).toContain('腰带深蹲');

    const blacklist = parseBlacklistArray(DEFAULT_ATHLETE_COACH_PROFILE.blacklistExercises);
    expect(blacklist.length).toBeGreaterThanOrEqual(6);
    expect(blacklist.some((item) => item.includes('传统大重量硬拉'))).toBe(true);
    expect(
      buildAthleteCoachContextPrompt({ ...DEFAULT_ATHLETE_COACH_PROFILE, enabled: false }),
    ).toBeUndefined();
  });
});
