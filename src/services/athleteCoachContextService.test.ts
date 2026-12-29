import {
  DEFAULT_ATHLETE_COACH_PROFILE,
  OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
  matchBlacklistedExercise,
  parseWeeklyVolumeBounds,
  parseWhitelistArray,
  type AthleteCoachProfile,
} from './athleteCoachContextService';

const OWNER = OWNER_PERSONAL_ATHLETE_COACH_PROFILE;

const DISABLED_PROFILE: AthleteCoachProfile = {
  ...DEFAULT_ATHLETE_COACH_PROFILE,
  enabled: false,
};

const OWNER_WHITELIST_ENTRIES = parseWhitelistArray(OWNER.whitelistExercises);

describe('athleteCoachContextService', () => {
  describe('matchBlacklistedExercise — profile.enabled === false', () => {
    const exercises = [
      { nameEn: 'Conventional Deadlift', nameZh: '传统硬拉' },
      { nameEn: 'Barbell Deadlift' },
      { nameEn: 'Deadlift' },
      { nameEn: 'Leg Press', nameZh: '腿举' },
      { nameEn: 'Hack Squat', nameZh: '哈克深蹲' },
      { nameEn: 'Heavy Hip Thrust', nameZh: '臀推' },
      { nameEn: 'Barbell Row', nameZh: '杠铃划船' },
      { nameEn: 'Bulgarian Split Squat', nameZh: '保加利亚分腿蹲' },
      { nameEn: 'Upright Row' },
    ];

    it('always returns { isBlacklisted: false, suggestedWhitelist: [] }', () => {
      for (const exercise of exercises) {
        const result = matchBlacklistedExercise(exercise, DISABLED_PROFILE);
        expect(result).toEqual({ isBlacklisted: false, suggestedWhitelist: [] });
        expect(result.isBlacklisted).toBe(false);
        expect(result.suggestedWhitelist).toEqual([]);
        expect(result.matchedRule).toBeUndefined();
      }
    });

    it('ignores a fully populated blacklist when enabled is false', () => {
      const disabledOwnerProfile: AthleteCoachProfile = { ...OWNER, enabled: false };

      for (const exercise of exercises) {
        const result = matchBlacklistedExercise(exercise, disabledOwnerProfile);
        expect(result.isBlacklisted).toBe(false);
        expect(result.suggestedWhitelist).toEqual([]);
        expect(result.matchedRule).toBeUndefined();
      }
    });

    it('returns the empty result for the default (disabled) profile', () => {
      const result = matchBlacklistedExercise(
        { nameEn: 'Conventional Deadlift', nameZh: '传统硬拉' },
        DEFAULT_ATHLETE_COACH_PROFILE,
      );
      expect(result).toEqual({ isBlacklisted: false, suggestedWhitelist: [] });
    });
  });

  describe('matchBlacklistedExercise — OWNER_PERSONAL_ATHLETE_COACH_PROFILE blacklist', () => {
    const blacklistedExercises: Array<{
      label: string;
      exercise: { nameEn?: string; nameZh?: string };
      expectedRuleFragment?: string;
    }> = [
      {
        label: 'Conventional Deadlift (EN)',
        exercise: { nameEn: 'Conventional Deadlift' },
        expectedRuleFragment: '硬拉',
      },
      { label: 'Barbell Deadlift (EN)', exercise: { nameEn: 'Barbell Deadlift' } },
      { label: 'Deadlift (EN, exact)', exercise: { nameEn: 'Deadlift' } },
      { label: '传统硬拉 (ZH)', exercise: { nameZh: '传统硬拉' } },
      {
        label: 'Leg Press (EN)',
        exercise: { nameEn: 'Leg Press' },
        expectedRuleFragment: '腿举',
      },
      { label: '腿举 (ZH)', exercise: { nameZh: '腿举' } },
      {
        label: 'Hack Squat (EN)',
        exercise: { nameEn: 'Hack Squat' },
        expectedRuleFragment: '哈克深蹲',
      },
      { label: '哈克深蹲 (ZH)', exercise: { nameZh: '哈克深蹲' } },
      {
        label: 'Heavy Hip Thrust (EN)',
        exercise: { nameEn: 'Heavy Hip Thrust' },
        expectedRuleFragment: '臀推',
      },
      { label: '臀推 (ZH)', exercise: { nameZh: '臀推' } },
      {
        label: 'Barbell Row (EN)',
        exercise: { nameEn: 'Barbell Row' },
        expectedRuleFragment: '杠铃划船',
      },
      { label: 'Pendlay Row (EN)', exercise: { nameEn: 'Pendlay Row' } },
      { label: 'Bent-Over Barbell Row (EN)', exercise: { nameEn: 'Bent-Over  Barbell_Row' } },
      { label: '杠铃划船 (ZH)', exercise: { nameZh: '杠铃划船' } },
      {
        label: 'Bulgarian Split Squat (EN)',
        exercise: { nameEn: 'Bulgarian Split Squat' },
        expectedRuleFragment: '保加利亚分腿蹲',
      },
      { label: '保加利亚分腿蹲 (ZH)', exercise: { nameZh: '保加利亚分腿蹲' } },
    ];

    for (const { label, exercise, expectedRuleFragment } of blacklistedExercises) {
      it(`flags ${label} with a matchedRule and non-empty suggestedWhitelist`, () => {
        const result = matchBlacklistedExercise(exercise, OWNER);

        expect(result.isBlacklisted).toBe(true);
        expect(typeof result.matchedRule).toBe('string');
        expect(result.matchedRule?.length).toBeGreaterThan(0);
        if (expectedRuleFragment) {
          expect(result.matchedRule).toContain(expectedRuleFragment);
        }

        expect(Array.isArray(result.suggestedWhitelist)).toBe(true);
        expect(result.suggestedWhitelist.length).toBeGreaterThan(0);
        for (const suggestion of result.suggestedWhitelist) {
          expect(OWNER_WHITELIST_ENTRIES).toContain(suggestion);
        }
      });
    }

    it('flags a bilingual candidate when only one of the names matches', () => {
      const result = matchBlacklistedExercise(
        { nameEn: 'Unknown Machine Thing', nameZh: '传统大重量硬拉' },
        OWNER,
      );

      expect(result.isBlacklisted).toBe(true);
      expect(result.suggestedWhitelist.length).toBeGreaterThan(0);
    });

    it('is case-, whitespace- and hyphen-insensitive', () => {
      const variants = [
        'conventional deadlift',
        'CONVENTIONAL   DEADLIFT',
        'conventional-deadlift',
        'conventional_deadlift',
        '  Conventional   Deadlift  ',
      ];

      for (const nameEn of variants) {
        const result = matchBlacklistedExercise({ nameEn }, OWNER);
        expect(result.isBlacklisted).toBe(true);
      }
    });

    it('does not flag unrelated exercises', () => {
      const unrelated = [
        { nameEn: 'Lateral Raise' },
        { nameEn: 'Cable Fly', nameZh: '绳索夹胸' },
        { nameEn: 'Bicep Curl', nameZh: '弯举' },
        { nameEn: 'Overhead Press', nameZh: '站姿推举' },
      ];

      for (const exercise of unrelated) {
        const result = matchBlacklistedExercise(exercise, OWNER);
        expect(result.isBlacklisted).toBe(false);
        expect(result.suggestedWhitelist).toEqual([]);
        expect(result.matchedRule).toBeUndefined();
      }
    });

    it('returns not blacklisted when no usable name is provided', () => {
      expect(matchBlacklistedExercise({}, OWNER)).toEqual({
        isBlacklisted: false,
        suggestedWhitelist: [],
      });
      expect(matchBlacklistedExercise({ nameEn: '   ', nameZh: '' }, OWNER)).toEqual({
        isBlacklisted: false,
        suggestedWhitelist: [],
      });
    });

    it('returns not blacklisted when the blacklist text is empty', () => {
      const emptyBlacklist: AthleteCoachProfile = {
        ...OWNER,
        blacklistExercises: '',
      };

      expect(matchBlacklistedExercise({ nameEn: 'Conventional Deadlift' }, emptyBlacklist)).toEqual({
        isBlacklisted: false,
        suggestedWhitelist: [],
      });
    });
  });

  describe('matchBlacklistedExercise — OWNER whitelist must never be false-positived', () => {
    const approvedExercises: Array<{ label: string; exercise: { nameEn?: string; nameZh?: string } }> =
      [
        { label: 'Belt Squat (EN)', exercise: { nameEn: 'Belt Squat' } },
        { label: '腰带深蹲 (ZH)', exercise: { nameZh: '腰带深蹲' } },
        {
          label: 'Belt Squat (bilingual)',
          exercise: { nameEn: 'Belt Squat', nameZh: '腰带深蹲' },
        },
        { label: 'Safety Bar Squat (EN)', exercise: { nameEn: 'Safety Bar Squat' } },
        { label: 'SSB Squat (EN)', exercise: { nameEn: 'SSB Squat' } },
        { label: 'SSB (EN, exact)', exercise: { nameEn: 'SSB' } },
        { label: '安全杠深蹲 (ZH)', exercise: { nameZh: '安全杠深蹲' } },
        { label: 'High Bar Squat (EN)', exercise: { nameEn: 'High Bar Squat' } },
        { label: '高杠深蹲 (ZH)', exercise: { nameZh: '高杠深蹲' } },
        { label: 'Stiff-Leg Deadlift (EN)', exercise: { nameEn: 'Stiff-Leg Deadlift' } },
        { label: 'Stiff Leg Deadlift (EN)', exercise: { nameEn: 'Stiff Leg Deadlift' } },
        { label: 'SLDL (EN)', exercise: { nameEn: 'SLDL' } },
        { label: '直腿硬拉 (ZH)', exercise: { nameZh: '直腿硬拉' } },
        { label: 'Romanian Deadlift (EN)', exercise: { nameEn: 'Romanian Deadlift' } },
        { label: 'RDL (EN)', exercise: { nameEn: 'RDL' } },
        { label: 'Leg Extension (EN)', exercise: { nameEn: 'Leg Extension' } },
        { label: '腿屈伸 (ZH)', exercise: { nameZh: '腿屈伸' } },
        { label: 'Seated Leg Curl (EN)', exercise: { nameEn: 'Seated Leg Curl' } },
        { label: '坐姿腿弯举 (ZH)', exercise: { nameZh: '坐姿腿弯举' } },
        { label: 'Chest-Supported Row (EN)', exercise: { nameEn: 'Chest-Supported Row' } },
        { label: '胸托划船 (ZH)', exercise: { nameZh: '胸托划船' } },
        { label: 'Seal Row (EN)', exercise: { nameEn: 'Seal Row' } },
        { label: '海豹划船 (ZH)', exercise: { nameZh: '海豹划船' } },
        { label: 'Dead Bug (EN)', exercise: { nameEn: 'Dead Bug' } },
        { label: 'Bird Dog (EN)', exercise: { nameEn: 'Bird Dog' } },
      ];

    for (const { label, exercise } of approvedExercises) {
      it(`does not flag approved whitelist exercise: ${label}`, () => {
        const result = matchBlacklistedExercise(exercise, OWNER);

        expect(result.isBlacklisted).toBe(false);
        expect(result.suggestedWhitelist).toEqual([]);
        expect(result.matchedRule).toBeUndefined();
      });
    }

    it('whitelist wins over a blacklist rule that would otherwise match', () => {
      const profile: AthleteCoachProfile = {
        ...OWNER,
        blacklistExercises: '深蹲、Squat',
        whitelistExercises: '安全杠深蹲 (Safety Bar Squat)、腰带深蹲 (Belt Squat)',
      };

      expect(
        matchBlacklistedExercise({ nameEn: 'Safety Bar Squat', nameZh: '安全杠深蹲' }, profile)
          .isBlacklisted,
      ).toBe(false);
      expect(matchBlacklistedExercise({ nameEn: 'Belt Squat', nameZh: '腰带深蹲' }, profile).isBlacklisted).toBe(
        false,
      );
      expect(
        matchBlacklistedExercise({ nameEn: 'Hack Squat', nameZh: '哈克深蹲' }, profile).isBlacklisted,
      ).toBe(true);
    });
  });

  describe('matchBlacklistedExercise — arbitrary custom user blacklist entries', () => {
    const customProfile: AthleteCoachProfile = {
      ...OWNER,
      blacklistExercises: `${OWNER.blacklistExercises}、Upright Row、颈后推举`,
    };

    it('flags the English custom entry "Upright Row"', () => {
      const result = matchBlacklistedExercise({ nameEn: 'Upright Row' }, customProfile);

      expect(result.isBlacklisted).toBe(true);
      expect(result.matchedRule).toBe('Upright Row');
      expect(result.suggestedWhitelist.length).toBeGreaterThan(0);
    });

    it('flags the Chinese custom entry "颈后推举"', () => {
      const result = matchBlacklistedExercise({ nameZh: '颈后推举' }, customProfile);

      expect(result.isBlacklisted).toBe(true);
      expect(result.matchedRule).toBe('颈后推举');
    });

    it('matches custom entries ignoring case, spacing and hyphens', () => {
      expect(matchBlacklistedExercise({ nameEn: 'upright row' }, customProfile).isBlacklisted).toBe(
        true,
      );
      expect(matchBlacklistedExercise({ nameEn: 'UPRIGHT   ROW' }, customProfile).isBlacklisted).toBe(
        true,
      );
      expect(
        matchBlacklistedExercise({ nameEn: 'upright-row' }, customProfile).isBlacklisted,
      ).toBe(true);
    });

    it('supports a blacklist composed only of custom entries (empty whitelist)', () => {
      const customOnly: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        blacklistExercises: 'Upright Row, 颈后推举',
        whitelistExercises: '',
      };

      const hit = matchBlacklistedExercise({ nameEn: 'Upright Row' }, customOnly);
      expect(hit.isBlacklisted).toBe(true);
      expect(hit.matchedRule).toBe('Upright Row');
      expect(hit.suggestedWhitelist).toEqual([]);

      expect(matchBlacklistedExercise({ nameZh: '颈后推举' }, customOnly).isBlacklisted).toBe(true);
      expect(matchBlacklistedExercise({ nameEn: 'Face Pull' }, customOnly).isBlacklisted).toBe(false);
    });

    it('still matches the built-in owner rules alongside the custom entries', () => {
      const result = matchBlacklistedExercise({ nameEn: 'Leg Press' }, customProfile);
      expect(result.isBlacklisted).toBe(true);
      expect(result.matchedRule).toContain('腿举');
    });

    it('does not flag near-miss names of custom entries', () => {
      expect(matchBlacklistedExercise({ nameEn: 'Row' }, customProfile).isBlacklisted).toBe(false);
      expect(matchBlacklistedExercise({ nameZh: '推举' }, customProfile).isBlacklisted).toBe(false);
    });
  });

  describe('parseWhitelistArray', () => {
    it('splits OWNER_PERSONAL_ATHLETE_COACH_PROFILE.whitelistExercises into entries', () => {
      const entries = parseWhitelistArray(OWNER.whitelistExercises);

      expect(Array.isArray(entries)).toBe(true);
      expect(entries).toHaveLength(10);
      expect(entries[0]).toBe('腰带深蹲 (Belt Squat)');
      expect(entries).toContain('SSB 安全杠深蹲 (Safety Bar Squat)');
      expect(entries).toContain('胸托划船');
      expect(entries[entries.length - 1]).toBe('Dead Bug / Bird Dog');
    });

    it('splits on ASCII comma, Chinese comma, enumeration comma and newline', () => {
      expect(parseWhitelistArray('A, B，C、D\nE')).toEqual(['A', 'B', 'C', 'D', 'E']);
    });

    it('trims whitespace and drops empty entries', () => {
      expect(parseWhitelistArray('  Belt Squat ,, \n 、 安全杠深蹲  ')).toEqual([
        'Belt Squat',
        '安全杠深蹲',
      ]);
    });

    it('collapses runs of delimiters without producing blank entries', () => {
      const entries = parseWhitelistArray(',,,、\n\nChest-Supported Row,,,');
      expect(entries).toEqual(['Chest-Supported Row']);
    });

    it('returns an empty array for empty or whitespace-only input', () => {
      expect(parseWhitelistArray('')).toEqual([]);
      expect(parseWhitelistArray('   \n\t  、, ')).toEqual([]);
    });

    it('preserves parenthetical descriptions inside a single entry', () => {
      expect(parseWhitelistArray('腰带深蹲 (Belt Squat)、海豹划船')).toEqual([
        '腰带深蹲 (Belt Squat)',
        '海豹划船',
      ]);
    });
  });

  describe('parseWeeklyVolumeBounds', () => {
    it('extracts { min: 8, max: 14 } from OWNER_PERSONAL_ATHLETE_COACH_PROFILE', () => {
      expect(parseWeeklyVolumeBounds(OWNER)).toEqual({ min: 8, max: 14 });
    });

    it("parses the English form '10-18 sets'", () => {
      const profile: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: 'Hypertrophy block — 10-18 sets per major muscle group each week.',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 10, max: 18 });
    });

    it("parses '8 - 14 sets' with surrounding whitespace", () => {
      const profile: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: 'Volume target: 8 - 14 sets weekly',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 8, max: 14 });
    });

    it("parses the Chinese form '12 至 18 组/周'", () => {
      const profile: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: '大肌群 12 至 18 组/周，削减冗余辅助容量。',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 12, max: 18 });
    });

    it('parses a tilde range', () => {
      const profile: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: '每肌群 9~15 组',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 9, max: 15 });
    });

    it('defaults to { min: 8, max: 16 } when the profile is disabled', () => {
      const disabled: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: false,
        phaseAndGoal: '大肌群 8–14 组/周',
      };

      expect(parseWeeklyVolumeBounds(disabled)).toEqual({ min: 8, max: 16 });
    });

    it('defaults to { min: 8, max: 16 } when phaseAndGoal is empty', () => {
      const profile: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: '',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 8, max: 16 });
    });

    it('defaults to { min: 8, max: 16 } when no set range is specified', () => {
      const profile: AthleteCoachProfile = {
        ...OWNER,
        phaseAndGoal: '减脂期，保持主项强度，蛋白 165–200 g/天。',
      };

      expect(parseWeeklyVolumeBounds(profile)).toEqual({ min: 8, max: 16 });
    });

    it('defaults to { min: 8, max: 16 } when the range is out of sane bounds', () => {
      const tooHigh: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: '大肌群 50-60 组/周',
      };
      expect(parseWeeklyVolumeBounds(tooHigh)).toEqual({ min: 8, max: 16 });

      const inverted: AthleteCoachProfile = {
        ...DEFAULT_ATHLETE_COACH_PROFILE,
        enabled: true,
        phaseAndGoal: '大肌群 18-10 组/周',
      };
      expect(parseWeeklyVolumeBounds(inverted)).toEqual({ min: 8, max: 16 });
    });

    it('defaults to { min: 8, max: 16 } when no profile is passed and none is stored', () => {
      expect(parseWeeklyVolumeBounds()).toEqual({ min: 8, max: 16 });
    });
  });
});
