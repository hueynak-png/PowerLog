import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import type { FormAnalysisReport } from '@/src/services/formAnalysis/types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockCanGoBack = jest.fn(() => true);
let mockSearchParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: mockCanGoBack,
  }),
  useLocalSearchParams: () => mockSearchParams,
}));

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaView: ({ children, ...rest }: Record<string, unknown>) =>
      React.createElement(View, rest, children),
    useSafeAreaInsets: () => ({ top: 12, right: 0, bottom: 16, left: 0 }),
  };
});

let mockLanguage = 'en';
jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: jest.fn() },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown> | string) => {
      if (typeof opts === 'string') return opts;
      if (opts && typeof opts.defaultValue === 'string') return opts.defaultValue;
      return key;
    },
    i18n: {
      get language() {
        return mockLanguage;
      },
      get resolvedLanguage() {
        return mockLanguage;
      },
    },
  }),
}));

const mockDb = {
  getFirstAsync: jest.fn(async () => ({ notes: null })),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => undefined),
};

jest.mock('@/src/hooks/useDatabase', () => ({
  useDatabase: () => mockDb,
}));

jest.mock('@/src/hooks/useResponsiveLayout', () => ({
  useResponsiveLayout: () => ({
    isDesktop: false,
    isTablet: false,
    isCompact: true,
    isMobile: true,
    width: 390,
    height: 844,
  }),
}));

const mockSaveSetFormAnalysis = jest.fn(async (_db: unknown, payload: Record<string, unknown>) => ({
  id: 'analysis-1',
  ...payload,
}));

jest.mock('@/src/repositories/formAnalysisRepository', () => ({
  saveSetFormAnalysis: (...args: [unknown, Record<string, unknown>]) =>
    mockSaveSetFormAnalysis(...args),
  updateSetFormAnalysisAiFeedback: jest.fn(async () => undefined),
  getFormAnalysesBySession: jest.fn(async () => []),
}));

const mockRepoUpdateWorkoutSet = jest.fn(async (..._args: unknown[]) => undefined);
const mockClearSessionAiSummary = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/src/repositories/workoutRepository', () => ({
  updateWorkoutSet: (...args: unknown[]) => mockRepoUpdateWorkoutSet(...args),
  clearSessionAiSummary: (...args: unknown[]) => mockClearSessionAiSummary(...args),
  getRecentWorkouts: jest.fn(async () => []),
  getWorkoutExercises: jest.fn(async () => []),
  getWorkoutSets: jest.fn(async () => []),
}));

jest.mock('@/src/repositories/exerciseRepository', () => ({
  getAllExercises: jest.fn(async () => []),
}));

jest.mock('@/src/services/aiService', () => ({
  isAIConfigured: () => false,
  requestFormAnalysis: jest.fn(),
}));

const syntheticReport: FormAnalysisReport = {
  source: 'video',
  liftFamily: 'squat',
  trackingMode: 'barbell',
  activeSide: 'left',
  durationMs: 6200,
  fps: 30,
  repCount: 5,
  calibrated: true,
  calibration: null,
  firstRepMcvMs: 0.62,
  lastRepMcvMs: 0.48,
  velocityLossPct: 22.5,
  suggestedRpe: 8,
  depthPassRate: 1,
  avgTorsoLeanDeg: 34,
  maxBarDriftNorm: 0.05,
  avgConfidence: 0.94,
  flagSummary: {},
  warnings: [],
  barPath: [],
  frameJoints: [],
  reps: [
    {
      repNumber: 1,
      startTimeMs: 400,
      bottomTimeMs: 1200,
      endTimeMs: 2100,
      eccentricDurationMs: 800,
      concentricDurationMs: 900,
      mcvMs: 0.62,
      velocityLossPct: 0,
      squatDepthRatio: 0.04,
      minKneeAngleDeg: 82,
      maxTorsoLeanDeg: 34,
      flags: [],
    } as any,
  ],
};

jest.mock('@/src/services/formAnalysis/videoPipeline.web', () => ({
  analyzeVideoWithBarbellTracker: jest.fn(async () => ({
    report: syntheticReport,
    keyframes: [],
  })),
  createSpeechCueSpeaker: jest.fn(() => ({ speak: jest.fn(), cancel: jest.fn() })),
  findFrameJointsAtTime: jest.fn(() => null),
}));

jest.mock('@/src/services/formAnalysis/videoExporter.web', () => ({
  exportTrajectoryVideo: jest.fn(),
  getTrajectoryExportExtension: () => 'webm',
  isTrajectoryVideoExportSupported: () => false,
  triggerBlobDownload: jest.fn(),
}));

jest.mock('./components/FormHistoryAndComparePanel', () => ({
  FormHistoryAndComparePanel: () => null,
}));

jest.mock('./components/FormCanvasPlayer', () => {
  const React = require('react');
  const { Pressable, Text, View } = require('react-native');
  return {
    FormCanvasPlayer: ({
      videoRef,
      onSelectBarbellSeed,
    }: {
      videoRef: React.MutableRefObject<unknown>;
      onSelectBarbellSeed?: (seed: { x: number; y: number; timestampMs: number }) => void;
    }) => {
      videoRef.current = { paused: true, pause: jest.fn() };
      return React.createElement(
        View,
        { testID: 'mock-form-canvas-player' },
        React.createElement(
          Pressable,
          {
            testID: 'trigger-plate-seed',
            onPress: () => onSelectBarbellSeed?.({ x: 100, y: 120, timestampMs: 100 }),
          },
          React.createElement(Text, null, 'Simulate Plate Tap'),
        ),
      );
    },
  };
});

const mockStoreUpdateSet = jest.fn(async () => undefined);
let mockActiveWorkoutState: any;

jest.mock('@/src/stores/useActiveWorkoutStore', () => {
  const fn: any = (selector: (s: any) => unknown) => selector(mockActiveWorkoutState);
  fn.getState = () => mockActiveWorkoutState;
  return {
    useActiveWorkoutStore: fn,
  };
});

let mockTimerState: any;
jest.mock('@/src/stores/useTimerStore', () => {
  const fn: any = (selector: (s: any) => unknown) => selector(mockTimerState);
  fn.getState = () => mockTimerState;
  return {
    useTimerStore: fn,
  };
});

import FormCheckScreen from './FormCheckScreen';
import { BackfillConfirmModal, PlateCalibratorModal } from './components/FormCheckModals';
import { FormReportSection } from './components/FormReportSection';
import { WorkoutSetLinkerModal } from './components/WorkoutSetLinkerModal';

const CJK_REGEX = /[\u4e00-\u9fff]/;

function collectAllStrings(node: unknown, acc: string[] = []): string[] {
  if (node == null) return acc;
  if (typeof node === 'string') {
    acc.push(node);
    return acc;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => collectAllStrings(item, acc));
    return acc;
  }
  if (typeof node === 'object' && 'children' in (node as Record<string, unknown>)) {
    collectAllStrings((node as { children?: unknown }).children, acc);
  }
  return acc;
}

describe('Phase 3 Wave B — FormCheck VBT Loop, Design Primitives & English Localization', () => {
  const originalPlatform = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    (Platform as any).OS = 'web';
    const g = globalThis as Record<string, any>;
    g.window = g.window ?? {};
    g.window.addEventListener = g.window.addEventListener ?? jest.fn();
    g.window.removeEventListener = g.window.removeEventListener ?? jest.fn();
    g.document = g.document ?? {
      visibilityState: 'visible',
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    mockLanguage = 'en';
    mockSearchParams = {};
    mockActiveWorkoutState = {
      isActive: false,
      session: null,
      exercises: [],
      updateSet: mockStoreUpdateSet,
    };
    mockTimerState = {
      restRemainingSec: null,
      elapsedSeconds: 0,
    };
  });

  afterAll(() => {
    (Platform as any).OS = originalPlatform;
  });

  it('renders SegmentedSlider for lift options, live Rest Countdown pill when active workout runs, and zero raw Chinese in English mode', () => {
    mockActiveWorkoutState = {
      isActive: true,
      session: { id: 'sess-live', date: '2026-12-31' },
      exercises: [],
      updateSet: mockStoreUpdateSet,
    };
    mockTimerState = {
      restRemainingSec: 135,
      elapsedSeconds: 610,
    };

    const screen = render(<FormCheckScreen embeddedInTab />);

    // Canonical SegmentedSlider for LIFT_OPTIONS + balanced compact mobile Load row
    expect(screen.getByTestId('form-check-lift-switch')).toBeTruthy();
    expect(screen.getByTestId('form-check-load-row-compact')).toBeTruthy();
    expect(screen.getByText('Load')).toBeTruthy();

    // Live rest countdown pill in header
    const restPill = screen.getByTestId('form-check-rest-pill');
    expect(restPill).toBeTruthy();
    expect(screen.getByText('Rest 02:15')).toBeTruthy();

    // Zero raw Chinese characters anywhere in English rendered tree
    const texts = collectAllStrings(screen.toJSON());
    const leakedChinese = texts.filter((str) => CJK_REGEX.test(str));
    expect(leakedChinese).toEqual([]);
    expect(texts.join(' ')).not.toContain('🔗');
  });

  it('offers 1-tap "Apply Reps & VBT RPE + Return to Set" when launched from a specific setId', async () => {
    mockSearchParams = {
      sessionId: 'sess-1',
      workoutExerciseId: 'we-1',
      setId: 'set-1',
      setNumber: '1',
      exerciseId: 'squat',
      liftFamily: 'squat',
      nameEn: 'Competition Squat',
      nameZh: '比赛深蹲',
      weight: '160',
    };

    mockActiveWorkoutState = {
      isActive: true,
      session: { id: 'sess-1', date: '2026-12-31', aiSummaryJson: '{"verdict":"stale"}' },
      exercises: [
        {
          id: 'we-1',
          sets: [{ id: 'set-1', setNumber: 1, notes: 'Belt on' }],
        },
      ],
      updateSet: mockStoreUpdateSet,
      patchSession: jest.fn(),
    };
    mockTimerState = {
      restRemainingSec: 95,
      elapsedSeconds: 300,
    };

    const screen = render(<FormCheckScreen initialReport={syntheticReport} />);

    const oneTapBtn = await screen.findByTestId('one-tap-apply-return-btn');
    expect(oneTapBtn).toBeTruthy();

    // Verify English report + header contain zero raw Chinese
    const texts = collectAllStrings(screen.toJSON());
    expect(texts.filter((str) => CJK_REGEX.test(str))).toEqual([]);

    // 1 tap writes reps + vbtSuggestedRpe + prefills empty actualRpe, saves v23 provenance, and invalidates stale AI summary
    fireEvent.press(oneTapBtn);

    await waitFor(() => {
      expect(mockStoreUpdateSet).toHaveBeenCalledWith(
        mockDb,
        'set-1',
        expect.objectContaining({
          actualReps: 5,
          vbtSuggestedRpe: 8,
          actualRpe: 8,
          notes: expect.stringContaining('[Form]'),
        }),
      );
    });
    expect(mockSaveSetFormAnalysis).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({
        workoutSetId: 'set-1',
        repCount: 5,
        suggestedRpe: 8,
        actualRpeAtSave: null,
        trackingMode: 'barbell',
        avgConfidence: 0.94,
        warnings: [],
      }),
    );
    expect(mockClearSessionAiSummary).toHaveBeenCalledWith(mockDb, 'sess-1');
    expect(mockActiveWorkoutState.patchSession).toHaveBeenCalledWith({
      aiSummaryJson: undefined,
      aiSummaryStatus: 'not_requested',
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('preserves existing athlete-entered actualRpe while persisting vbtSuggestedRpe and v23 provenance', async () => {
    mockSearchParams = {
      sessionId: 'sess-1',
      workoutExerciseId: 'we-1',
      setId: 'set-1',
      setNumber: '1',
      exerciseId: 'squat',
      liftFamily: 'squat',
      nameEn: 'Competition Squat',
      nameZh: '比赛深蹲',
      weight: '160',
    };

    const mockPatch = jest.fn();
    mockActiveWorkoutState = {
      isActive: true,
      session: { id: 'sess-1', date: '2026-12-31' },
      exercises: [
        {
          id: 'we-1',
          sets: [{ id: 'set-1', setNumber: 1, actualRpe: 7, notes: 'Belt on' }],
        },
      ],
      updateSet: mockStoreUpdateSet,
      patchSession: mockPatch,
    };

    const screen = render(<FormCheckScreen initialReport={syntheticReport} />);
    const oneTapBtn = await screen.findByTestId('one-tap-apply-return-btn');

    // Summary explicitly notes that logged RPE 7 is preserved (zero raw Chinese)
    const texts = collectAllStrings(screen.toJSON());
    expect(texts.filter((str) => CJK_REGEX.test(str))).toEqual([]);
    expect(texts.join(' ')).toContain('preserves your logged RPE 7');

    fireEvent.press(oneTapBtn);

    await waitFor(() => {
      expect(mockStoreUpdateSet).toHaveBeenCalledTimes(1);
    });
    const setPatchPayload = (mockStoreUpdateSet.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(setPatchPayload.actualReps).toBe(5);
    expect(setPatchPayload.vbtSuggestedRpe).toBe(8);
    // Must NEVER silently overwrite existing athlete-entered actualRpe (7)
    expect('actualRpe' in setPatchPayload).toBe(false);

    expect(mockSaveSetFormAnalysis).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({
        workoutSetId: 'set-1',
        suggestedRpe: 8,
        actualRpeAtSave: 7,
        trackingMode: 'barbell',
        avgConfidence: 0.94,
        warnings: [],
      }),
    );
    expect(mockClearSessionAiSummary).toHaveBeenCalledWith(mockDb, 'sess-1');
  });

  it('renders FormReportSection, FormCheckModals, and WorkoutSetLinkerModal via AnimatedSheet + SheetHeader with zero Chinese leak in English', async () => {
    const onApplyPlate = jest.fn();
    const onConfirmBackfill = jest.fn();

    const reportView = render(
      <FormReportSection
        report={syntheticReport}
        keyframes={[]}
        selectedRepNumber={1}
        onSelectRep={jest.fn()}
        sendKeyframes={true}
        onToggleSendKeyframes={jest.fn()}
        aiFeedback={null}
        aiLoading={false}
        aiError={null}
        aiConfigured={false}
        onRequestAiFeedback={jest.fn()}
        locale="en"
      />,
    );
    expect(collectAllStrings(reportView.toJSON()).filter((s) => CJK_REGEX.test(s))).toEqual([]);

    const plateModal = render(
      <PlateCalibratorModal
        visible
        initialPlatePx={64}
        locale="en"
        onClose={jest.fn()}
        onApply={onApplyPlate}
        onClear={jest.fn()}
      />,
    );
    expect(plateModal.getByTestId('plate-calibrator-sheet')).toBeTruthy();
    expect(plateModal.getByTestId('plate-calibrator-header')).toBeTruthy();
    expect(collectAllStrings(plateModal.toJSON()).filter((s) => CJK_REGEX.test(s))).toEqual([]);
    fireEvent.press(plateModal.getByTestId('plate-calibrator-apply'));
    expect(onApplyPlate).toHaveBeenCalledWith(64);

    const backfillModal = render(
      <BackfillConfirmModal
        visible
        setLabel="Squat · Set 1"
        initialReps={5}
        suggestedRpe={8}
        notePreview="[Form] 5 reps · VL 22.5%"
        hasTargetSet
        saving={false}
        locale="en"
        onClose={jest.fn()}
        onConfirm={onConfirmBackfill}
      />,
    );
    expect(backfillModal.getByTestId('backfill-confirm-sheet')).toBeTruthy();
    expect(backfillModal.getByTestId('backfill-confirm-header')).toBeTruthy();
    expect(collectAllStrings(backfillModal.toJSON()).filter((s) => CJK_REGEX.test(s))).toEqual([]);
    fireEvent.press(backfillModal.getByTestId('backfill-confirm'));
    expect(onConfirmBackfill).toHaveBeenCalledWith({ reps: 5, applyRpe: false });

    const linkerModal = render(
      <WorkoutSetLinkerModal
        visible
        isZh={false}
        preferredLiftFamily="squat"
        selectedSetId={null}
        onSelect={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await waitFor(() => {
      expect(linkerModal.getByTestId('workout-set-linker-sheet')).toBeTruthy();
      expect(linkerModal.getByTestId('workout-set-linker-header')).toBeTruthy();
    });
    expect(collectAllStrings(linkerModal.toJSON()).filter((s) => CJK_REGEX.test(s))).toEqual([]);
  });
});
