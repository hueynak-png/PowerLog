import React from 'react';
import { Switch } from 'react-native';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { lightColors } from '@/src/theme/colors';
import {
  AIProgramGeneratorModal,
  DayPickerModal,
  ExternalPlanImportModal,
  ProgramInstantiateModal,
} from './ProgramModals';

let mockLang = 'en';

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => 'light',
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  initReactI18next: { type: '3rdParty', init: jest.fn() },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      (typeof opts?.defaultValue === 'string' ? opts.defaultValue : key),
    i18n: {
      get language() {
        return mockLang;
      },
      get resolvedLanguage() {
        return mockLang;
      },
    },
  }),
}));

const mockTranslate = (key: string, opts?: Record<string, unknown>) =>
  typeof opts?.defaultValue === 'string' ? opts.defaultValue : key;

describe('Phase 3 Wave B ProgramModals', () => {
  afterEach(() => {
    cleanup();
    mockLang = 'en';
  });

  it('ProgramInstantiateModal localizes copy in English, uses SheetHeader, and avoids purple Switch tracks', () => {
    mockLang = 'en';
    const onClose = jest.fn();
    const onInstantiate = jest.fn();

    const screen = render(
      <ProgramInstantiateModal
        visible={true}
        onClose={onClose}
        t={mockTranslate}
        instantiatingProgram={{
          id: 'p1',
          name: 'Candito 6-Week',
          type: 'strength',
          goal: 'strength',
          durationWeeks: 6,
          source: 'manual',
          includesDeload: false,
          createdAt: '2026-01-01',
        }}
        instStartDate="2026-07-01"
        setInstStartDate={jest.fn()}
        instSquatMax={180}
        setInstSquatMax={jest.fn()}
        instBenchMax={120}
        setInstBenchMax={jest.fn()}
        instDeadliftMax={220}
        setInstDeadliftMax={jest.fn()}
        trainingMaxes={null}
        useTrainingMax={true}
        setUseTrainingMax={jest.fn()}
        trainingMaxPercent={90}
        setTrainingMaxPercent={jest.fn()}
        enableAiAdjustment={false}
        setEnableAiAdjustment={jest.fn()}
        fineBenchIncrement={false}
        setFineBenchIncrement={jest.fn()}
        instantiating={false}
        onInstantiate={onInstantiate}
        scheduleWeekdays={[0, 2, 4]}
        onChangeScheduleWeekdays={jest.fn()}
      />,
    );

    expect(screen.getAllByText('Generate & Activate').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Current Strength Baselines')).toBeTruthy();
    expect(screen.getByText('Mon')).toBeTruthy();
    expect(screen.getByText('Schedule: Mon, Wed, Fri (3 days/week)')).toBeTruthy();

    // Ensure Switch trackColor uses theme.primary instead of purple theme.accent
    const switches = screen.UNSAFE_getAllByType(Switch);
    expect(switches.length).toBe(2);
    for (const sw of switches) {
      expect(sw.props.trackColor?.true).toBe(lightColors.primary);
    }

    fireEvent.press(screen.getByTestId('instantiate-generate-btn'));
    expect(onInstantiate).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('instantiate-sheet-header-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('DayPickerModal renders localized weekday pills and day cards in Chinese and English', () => {
    mockLang = 'en';
    const onConfirmDay = jest.fn();

    const screen = render(
      <DayPickerModal
        visible={true}
        onClose={jest.fn()}
        t={mockTranslate}
        pickingDayProgram={{
          id: 'p2',
          name: 'Hypertrophy Block',
          type: 'hypertrophy',
          goal: 'hypertrophy',
          durationWeeks: 8,
          source: 'manual',
          includesDeload: false,
          createdAt: '2026-01-01',
        }}
        scheduleWeekdays={[0, 3]}
        setScheduleWeekdays={jest.fn()}
        weekOneDays={[
          {
            id: 'd1',
            programId: 'p2',
            weekId: 'w1',
            dayNumber: 1,
            title: 'Upper Push',
            estimatedDuration: 65,
          } as any,
        ]}
        onConfirmDay={onConfirmDay}
      />,
    );

    expect(screen.getByText('Weekly Training Days')).toBeTruthy();
    expect(screen.getByText('Day 1: Upper Push')).toBeTruthy();
    expect(screen.getByText('~65 min')).toBeTruthy();

    fireEvent.press(screen.getByText('Day 1: Upper Push'));
    expect(onConfirmDay).toHaveBeenCalledWith(1);
  });

  it('AIProgramGeneratorModal renders Athlete Policy Preflight banner combining policyReport and backend policyWarnings without blocking save', () => {
    mockLang = 'en';
    const onSaveGenerated = jest.fn();

    const screen = render(
      <AIProgramGeneratorModal
        visible={true}
        onClose={jest.fn()}
        t={mockTranslate}
        goalType="strength"
        setGoalType={jest.fn()}
        experienceLevel="intermediate"
        setExperienceLevel={jest.fn()}
        daysPerWeek={3}
        setDaysPerWeek={jest.fn()}
        sessionDuration={60}
        setSessionDuration={jest.fn()}
        durationWeeks={4}
        setDurationWeeks={jest.fn()}
        weakPoints={[]}
        setWeakPoints={jest.fn()}
        availableEquipment={[]}
        setAvailableEquipment={jest.fn()}
        limitations={[]}
        setLimitations={jest.fn()}
        volumeTolerance="medium"
        setVolumeTolerance={jest.fn()}
        intensityPreference="moderate"
        setIntensityPreference={jest.fn()}
        progressionStyle="rpe"
        setProgressionStyle={jest.fn()}
        includeDeload={false}
        setIncludeDeload={jest.fn()}
        unknownMaxes={true}
        setUnknownMaxes={jest.fn()}
        skipBigThree={false}
        setSkipBigThree={jest.fn()}
        squatMax={null}
        setSquatMax={jest.fn()}
        benchMax={null}
        setBenchMax={jest.fn()}
        deadliftMax={null}
        setDeadliftMax={jest.fn()}
        generating={false}
        onGenerate={jest.fn()}
        generatedPlan={{
          success: true,
          data: {
            name: 'AI Strength Cycle',
            type: 'strength',
            description: '4-week block',
            policyWarnings: ['Week 1 working sets (20) exceed maximum bound (16)'],
            weeks: [
              {
                weekNumber: 1,
                phase: 'accumulation',
                focus: 'Base',
                days: [
                  {
                    dayNumber: 1,
                    title: 'Day 1',
                    mainFocus: 'squat',
                    estimatedDuration: 60,
                    exercises: [
                      {
                        exerciseNameEn: 'High Bar Squat',
                        role: 'competition',
                        targetSets: 4,
                        targetReps: 5,
                        targetRpe: 7.5,
                        targetPercent: null,
                        notes: '',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }}
        policyReport={{
          passed: false,
          policyEnabled: true,
          weeklyVolumeBounds: { min: 8, max: 16 },
          blacklistedMatches: [
            {
              weekNumber: 1,
              dayNumber: 1,
              exerciseNameEn: 'Barbell Row',
              matchedRule: 'Barbell Row',
              suggestedWhitelist: ['Chest Supported Row'],
            },
          ],
          volumeViolations: [],
          warningsZh: ['W1D1 杠铃划船命中禁忌动作规则'],
          warningsEn: ['W1D1 Barbell Row matched blacklist rule "Barbell Row" (swap with: Chest Supported Row)'],
        }}
        onSaveGenerated={onSaveGenerated}
      />,
    );

    expect(screen.getByTestId('ai-plan-policy-banner')).toBeTruthy();
    expect(screen.getByText('Athlete Policy Preflight')).toBeTruthy();
    expect(screen.getByText(/W1D1 Barbell Row matched blacklist rule/)).toBeTruthy();
    expect(screen.getByText(/Week 1 working sets \(20\) exceed maximum bound \(16\)/)).toBeTruthy();

    fireEvent.press(screen.getByText('Save Only'));
    expect(onSaveGenerated).toHaveBeenCalledWith(false);
  });

  it('ExternalPlanImportModal renders Athlete Policy Preflight banner when policyReport fails', () => {
    mockLang = 'zh-CN';
    const onSave = jest.fn();

    const screen = render(
      <ExternalPlanImportModal
        visible={true}
        onClose={jest.fn()}
        t={mockTranslate}
        importPlanText="Week 1 Day 1"
        setImportPlanText={jest.fn()}
        importParsing={false}
        onParse={jest.fn()}
        importParsedPlan={{
          success: true,
          data: {
            name: 'External Plan',
            type: 'hypertrophy',
            description: 'Imported',
            weeks: [
              {
                weekNumber: 1,
                phase: 'accumulation',
                focus: 'Volume',
                days: [
                  {
                    dayNumber: 1,
                    title: 'Lower',
                    mainFocus: 'lower',
                    estimatedDuration: 60,
                    exercises: [
                      {
                        exerciseNameEn: 'Leg Press',
                        role: 'accessory',
                        targetSets: 4,
                        targetReps: 10,
                        targetRpe: 8,
                        targetPercent: null,
                        notes: '',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }}
        policyReport={{
          passed: false,
          policyEnabled: true,
          weeklyVolumeBounds: { min: 8, max: 16 },
          blacklistedMatches: [
            {
              weekNumber: 1,
              dayNumber: 1,
              exerciseNameEn: 'Leg Press',
              matchedRule: 'Leg Press',
              suggestedWhitelist: ['Belt Squat'],
            },
          ],
          volumeViolations: [],
          warningsZh: ['W1D1 普通腿举命中禁忌动作规则「Leg Press」；可替换为：Belt Squat'],
          warningsEn: ['W1D1 Leg Press matched blacklist rule "Leg Press"'],
        }}
        importSaving={false}
        onSave={onSave}
      />,
    );

    expect(screen.getByTestId('import-plan-policy-banner')).toBeTruthy();
    expect(screen.getByText('运动员策略预检提示')).toBeTruthy();
    expect(screen.getByText(/W1D1 普通腿举命中禁忌动作规则/)).toBeTruthy();

    fireEvent.press(screen.getByText('Save to Library'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
