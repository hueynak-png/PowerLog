import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import Svg, { Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import {
  Button,
  GeminiBackdrop,
  GeminiGlassCard,
  GeminiSparkle,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
} from '@/src/components/ui';
import { PlanAdjustmentModal } from '@/src/components/program/PlanAdjustmentModal';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import type { CurrentCycle, Program, ProgramDay } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatLocalDate, parseLocalDate, getFirstTrainingOffset } from '@/src/lib/date';
import { getPhaseLabel } from '@/src/lib/domainLabels';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  cloneProgram,
  getPrograms,
  deleteProgram,
  getCurrentCycle,
  setCurrentCycle,
  deactivateCurrentCycle,
  getProgramDaysForWeek,
  getAvailableTrainingDays,
  getDefaultScheduleOffsets,
  getLatestBodyweight,
  loadFullProgramTree,
  scheduleProgramDays,
  type ManualProgramDraft,
} from '@/src/repositories';
import {
  isAIConfigured,
  isAICancelledError,
  requestPlanGeneration,
  requestPlanParse,
  type PlanGenerationResponse,
} from '@/src/services/aiService';
import {
  evaluateImportedPlanPolicy,
  saveImportedPlanWithPreflight,
  verifyImportedPlan,
  type SaveImportedPlanOptions,
} from '@/src/services/importedPlanService';
import type { PolicyPreflightReport } from '@/src/services/athletePolicyPreflight';
import {
  getProgramAdjustmentOverview,
  rollbackPlanAdjustment,
  type ProgramAdjustmentOverview,
} from '@/src/services/planAdjustment';
import { instantiateAndActivate } from '@/src/services/programInstantiation';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import type { CurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import { useSettingsStore } from '@/src/stores/useSettingsStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

import {
  parsedPlanToImportedPlan,
  resolveProgramOptionPromptLabel,
  type ExperienceLevel,
  type GoalType,
  type IntensityPreference,
  type ProgressionStyle,
  type VolumeTolerance,
} from './components/ProgramFormControls';
import {
  AIProgramGeneratorModal,
  DayPickerModal,
  ExternalPlanImportModal,
  ProgramInstantiateModal,
} from './components/ProgramModals';
import { ProgramEditorModal } from './components/ProgramEditorModal';

const readSavedPositiveMax = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

type ResolvedDbMax = {
  value: number;
  label: string;
  source: 'analytics_e1rm' | 'manual_1rm' | 'none';
};

const resolveDbMaxEntry = (
  entry: CurrentTrainingMaxes['squat'],
  label: string,
): ResolvedDbMax | null => {
  if (!entry || !Number.isFinite(entry.value) || entry.value <= 0) return null;
  return { value: entry.value, label, source: entry.source };
};

const INCOMPLETE_PLAN_ERROR = 'AI 返回的计划结构不完整，请减少周数或点击重试。';

export function ProgramScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const isZh = i18n.language?.startsWith('zh');
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);
  const [programs, setPrograms] = useState<Program[]>([]);
  const [cycle, setCycle] = useState<CurrentCycle | null>(null);
  const [activeWeekDays, setActiveWeekDays] = useState<ProgramDay[]>([]);
  const [previewDay, setPreviewDay] = useState<ProgramDay | null>(null);
  const [loading, setLoading] = useState(true);
  const refreshSeqRef = useRef(0);
  const [generating, setGenerating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [generatedPlan, setGeneratedPlan] = useState<PlanGenerationResponse | null>(null);
  const [generatedPolicyReport, setGeneratedPolicyReport] = useState<PolicyPreflightReport | null>(null);
  const [savingGeneratedPlan, setSavingGeneratedPlan] = useState(false);
  const [streamProgress, setStreamProgress] = useState<{
    chars: number;
    elapsedSec: number;
    model?: string;
  } | null>(null);
  const [maxSourceSummary, setMaxSourceSummary] = useState<string | null>(null);
  const [latestBodyweight, setLatestBodyweight] = useState<number | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);
  const generateTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [showDayPicker, setShowDayPicker] = useState(false);
  const [activatingProgram, setActivatingProgram] = useState<Program | null>(null);
  const [weekOneDays, setWeekOneDays] = useState<ProgramDay[]>([]);
  const [pickingDayProgram, setPickingDayProgram] = useState<Program | null>(null);

  // Instantiation state
  const [showInstantiateModal, setShowInstantiateModal] = useState(false);
  const [instantiatingProgram, setInstantiatingProgram] = useState<Program | null>(null);
  const [instStartDate, setInstStartDate] = useState(() => formatLocalDate(new Date()));
  const [instSquatMax, setInstSquatMax] = useState<number | null>(null);
  const [instBenchMax, setInstBenchMax] = useState<number | null>(null);
  const [instDeadliftMax, setInstDeadliftMax] = useState<number | null>(null);
  const [instantiating, setInstantiating] = useState(false);
  const [enableAiAdjustment, setEnableAiAdjustment] = useState(false);
  const [fineBenchIncrement, setFineBenchIncrement] = useState(false);
  const [trainingMaxes, setTrainingMaxes] = useState<CurrentTrainingMaxes | null>(null);
  const [useTrainingMax, setUseTrainingMax] = useState(false);
  const [trainingMaxPercent, setTrainingMaxPercent] = useState<number | null>(90);

  // Form state
  const [goalType, setGoalType] = useState<GoalType>('strength');
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>('intermediate');
  const [daysPerWeek, setDaysPerWeek] = useState<number | null>(4);
  const [sessionDuration, setSessionDuration] = useState<number | null>(90);
  const [durationWeeks, setDurationWeeks] = useState<number | null>(6);
  const [includeDeload, setIncludeDeload] = useState(true);
  const [weakPoints, setWeakPoints] = useState<string[]>([]);
  const [availableEquipment, setAvailableEquipment] = useState<string[]>(['programOpts.equipFullGym']);
  const [limitations, setLimitations] = useState<string[]>([]);
  const [volumeTolerance, setVolumeTolerance] = useState<VolumeTolerance>('medium');
  const [intensityPreference, setIntensityPreference] = useState<IntensityPreference>('moderate');
  const [progressionStyle, setProgressionStyle] = useState<ProgressionStyle>('rpe');
  const [squatMax, setSquatMax] = useState<number | null>(null);
  const [benchMax, setBenchMax] = useState<number | null>(null);
  const [deadliftMax, setDeadliftMax] = useState<number | null>(null);
  const [unknownMaxes, setUnknownMaxes] = useState(false);
  const [skipBigThree, setSkipBigThree] = useState(false);
  const [scheduleWeekdays, setScheduleWeekdays] = useState<number[]>([0, 1, 3, 4]);

  // Import external plan state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importPlanText, setImportPlanText] = useState('');
  const [importParsing, setImportParsing] = useState(false);
  const [importParsedPlan, setImportParsedPlan] = useState<PlanGenerationResponse | null>(null);
  const [importPolicyReport, setImportPolicyReport] = useState<PolicyPreflightReport | null>(null);
  const [importSaving, setImportSaving] = useState(false);

  // Manual program editor state (P1-4)
  const [showEditorModal, setShowEditorModal] = useState(false);
  const [editorDraft, setEditorDraft] = useState<ManualProgramDraft | null>(null);

  // Dynamic plan adjustment state
  const [adjustmentOverview, setAdjustmentOverview] = useState<ProgramAdjustmentOverview | null>(null);
  const [showPlanAdjustmentModal, setShowPlanAdjustmentModal] = useState(false);
  const [rollingBackAdjustment, setRollingBackAdjustment] = useState(false);

  // Abort any in-flight AI generation and clear the elapsed-time ticker on unmount
  useEffect(() => {
    return () => {
      generateAbortRef.current?.abort();
      if (generateTimerRef.current) {
        clearInterval(generateTimerRef.current);
        generateTimerRef.current = null;
      }
    };
  }, []);

  const handleOpenNewManualEditor = () => {
    triggerHapticSelection();
    setEditorDraft(null);
    setShowEditorModal(true);
  };

  const handleOpenEditProgram = async (program: Program) => {
    if (!db) return;
    triggerHapticSelection();
    const tree = await loadFullProgramTree(db, program.id);
    if (!tree) return;
    // Built-in seed templates open as a detached custom draft so seed data stays immutable
    const isSeed = program.id.startsWith('seed-program-');
    setEditorDraft(
      isSeed
        ? {
            ...tree,
            id: undefined,
            name: isZh ? `${program.name}（自定义版）` : `${program.name} (Custom)`,
          }
        : tree,
    );
    setShowEditorModal(true);
  };

  const handleCloneProgram = async (program: Program) => {
    if (!db) return;
    triggerHapticSelection();
    try {
      await cloneProgram(
        db,
        program.id,
        isZh ? `${program.name}（副本）` : `${program.name} (Copy)`,
      );
      await refresh();
    } catch (err) {
      showAlert(
        t('common.error'),
        err instanceof Error ? err.message : isZh ? '复制计划失败' : 'Failed to clone program',
      );
    }
  };

  const refresh = useCallback(async () => {
    if (!db) return;
    const seq = ++refreshSeqRef.current;
    setLoading(true);
    try {
      const [progs, activeCycle] = await Promise.all([
        getPrograms(db),
        getCurrentCycle(db),
      ]);
      const days = activeCycle
        ? await getProgramDaysForWeek(db, activeCycle.programId, activeCycle.currentWeek)
        : [];
      let overview: ProgramAdjustmentOverview | null = null;
      if (activeCycle) {
        try {
          overview = await getProgramAdjustmentOverview(db, activeCycle.programId);
        } catch (err) {
          console.warn('Failed to load plan adjustment overview', err);
          overview = null;
        }
      }
      if (seq !== refreshSeqRef.current) return;
      setPrograms(progs);
      setCycle(activeCycle);
      setActiveWeekDays(days);
      setAdjustmentOverview(overview);
    } finally {
      if (seq === refreshSeqRef.current) setLoading(false);
    }
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void refresh().catch((error) => console.warn('Failed to refresh program', error));
    }, [refresh]),
  );

  const stopGenerateProgress = () => {
    if (generateTimerRef.current) {
      clearInterval(generateTimerRef.current);
      generateTimerRef.current = null;
    }
    generateAbortRef.current = null;
  };

  const handleCancelGenerate = () => {
    generateAbortRef.current?.abort();
    stopGenerateProgress();
    setGenerating(false);
    setStreamProgress(null);
  };

  const handleCloseAIGenerator = () => {
    if (generating) {
      handleCancelGenerate();
    }
    setShowForm(false);
    setGeneratedPlan(null);
    setStreamProgress(null);
  };

  const handleOpenAIGenerator = () => {
    triggerHapticSelection();
    // Reset the pipeline UI immediately so the sheet opens with no stale state.
    setGeneratedPlan(null);
    setStreamProgress(null);
    setSavingGeneratedPlan(false);
    setMaxSourceSummary(null);
    setShowForm(true);

    const settingsState = useSettingsStore.getState();
    const savedSquat = readSavedPositiveMax(settingsState.getMaxForLift('squat')?.oneRm);
    const savedBench = readSavedPositiveMax(settingsState.getMaxForLift('bench')?.oneRm);
    const savedDeadlift = readSavedPositiveMax(settingsState.getMaxForLift('deadlift')?.oneRm);

    if (squatMax == null && savedSquat != null) setSquatMax(savedSquat);
    if (benchMax == null && savedBench != null) setBenchMax(savedBench);
    if (deadliftMax == null && savedDeadlift != null) setDeadliftMax(savedDeadlift);

    // Fresh beginner / colleague with no saved positive 1RMs: zero-friction defaults
    if (savedSquat == null && savedBench == null && savedDeadlift == null) {
      setUnknownMaxes(true);
      setProgressionStyle('double_progression');
    }

    if (!db) return;
    const database = db;

    // Hydrate analytics e1RM / manual 1RM + latest bodyweight in the background.
    void (async () => {
      try {
        const [maxes, latestBw] = await Promise.all([
          getCurrentTrainingMaxes(database),
          getLatestBodyweight(database),
        ]);

        const bodyweight = latestBw?.bodyweight;
        if (typeof bodyweight === 'number' && bodyweight > 0) {
          setLatestBodyweight(bodyweight);
        }

        const dbSquat = resolveDbMaxEntry(maxes.squat, t('analytics.squat'));
        const dbBench = resolveDbMaxEntry(maxes.bench, t('analytics.bench'));
        const dbDeadlift = resolveDbMaxEntry(maxes.deadlift, t('analytics.deadlift'));

        if (dbSquat) setSquatMax((prev) => (prev != null && prev > 0 ? prev : dbSquat.value));
        if (dbBench) setBenchMax((prev) => (prev != null && prev > 0 ? prev : dbBench.value));
        if (dbDeadlift) {
          setDeadliftMax((prev) => (prev != null && prev > 0 ? prev : dbDeadlift.value));
        }

        const filled = [dbSquat, dbBench, dbDeadlift].filter(
          (entry): entry is ResolvedDbMax => entry != null,
        );
        const manualLabels = filled
          .filter((entry) => entry.source === 'manual_1rm')
          .map((entry) => entry.label);
        const estimatedLabels = filled
          .filter((entry) => entry.source === 'analytics_e1rm')
          .map((entry) => entry.label);

        if (filled.length > 0) {
          const parts: string[] = [];
          if (manualLabels.length > 0) {
            parts.push(
              `${t('programOpts.maxSourceManual', { defaultValue: isZh ? '手动 1RM' : 'Manual 1RM' })} (${manualLabels.join(' / ')})`,
            );
          }
          if (estimatedLabels.length > 0) {
            parts.push(
              `${t('programOpts.maxSourceAnalytics', { defaultValue: isZh ? '分析估算 e1RM' : 'Estimated e1RM' })} (${estimatedLabels.join(' / ')})`,
            );
          }
          const sources = parts.join(' · ');
          setMaxSourceSummary(
            sources
              ? t('programOpts.maxesAutoFilledHint', {
                  sources,
                  defaultValue: isZh
                    ? `已自动填入训练基准（${sources}），可随时微调`
                    : `Auto-filled baselines (${sources})`,
                })
              : null,
          );
        }

        const hasAnyPositive =
          savedSquat != null ||
          savedBench != null ||
          savedDeadlift != null ||
          filled.length > 0;

        if (!hasAnyPositive) {
          setUnknownMaxes(true);
          setProgressionStyle('double_progression');
        } else if (savedSquat == null && savedBench == null && savedDeadlift == null) {
          // Database supplied usable maxes after all — undo the zero-friction fallback.
          setUnknownMaxes(false);
        }
      } catch (error) {
        console.warn('Failed to prefill AI generator data', error);
      }
    })();
  };

  const handleToggleUnknownMaxes = (value: boolean) => {
    setUnknownMaxes(value);
    if (value && progressionStyle === 'percentage') {
      setProgressionStyle('double_progression');
    }
  };

  const handleToggleSkipBigThree = (value: boolean) => {
    setSkipBigThree(value);
    if (value && progressionStyle === 'percentage') {
      setProgressionStyle('double_progression');
    }
  };

  const handleGenerate = async () => {
    if (!db) return;
    if (!isAIConfigured()) {
      showAlert(t('program.aiNotConfiguredProgram'), t('common.aiNotConfiguredSetup'));
      return;
    }
    if (
      !unknownMaxes &&
      !skipBigThree &&
      progressionStyle === 'percentage' &&
      (!squatMax || !benchMax || !deadliftMax)
    ) {
      showAlert(t('program.missingData'), t('program.missing1RMData'));
      return;
    }

    const effectiveUnknownMaxes =
      unknownMaxes || skipBigThree || (!squatMax && !benchMax && !deadliftMax);

    // Abort any previous in-flight generation before starting a new one.
    generateAbortRef.current?.abort();
    if (generateTimerRef.current) {
      clearInterval(generateTimerRef.current);
      generateTimerRef.current = null;
    }
    const controller = new AbortController();
    generateAbortRef.current = controller;
    const startedAt = Date.now();

    setGenerating(true);
    setGeneratedPlan(null);
    setStreamProgress({ chars: 0, elapsedSec: 0 });
    generateTimerRef.current = setInterval(() => {
      setStreamProgress((prev) => ({
        chars: prev?.chars ?? 0,
        elapsedSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        model: prev?.model,
      }));
    }, 1000);

    try {
      const result = await requestPlanGeneration(
        {
          goalType,
          experienceLevel,
          trainingDaysPerWeek: daysPerWeek ?? 4,
          maxSessionDuration: sessionDuration ?? 90,
          durationWeeks: durationWeeks ?? 6,
          includesDeload: includeDeload,
          squatMax: effectiveUnknownMaxes ? null : squatMax,
          benchMax: effectiveUnknownMaxes ? null : benchMax,
          deadliftMax: effectiveUnknownMaxes ? null : deadliftMax,
          unknownMaxes: effectiveUnknownMaxes,
          skipBigThree,
          weakPoints: weakPoints.length
            ? weakPoints.map(resolveProgramOptionPromptLabel)
            : undefined,
          availableEquipment: availableEquipment.length
            ? availableEquipment.map(resolveProgramOptionPromptLabel)
            : undefined,
          limitations: limitations.length
            ? limitations.map(resolveProgramOptionPromptLabel)
            : undefined,
          volumeTolerance,
          intensityPreference,
          progressionStyle,
          currentBodyweight: latestBodyweight ?? undefined,
          locale: i18n.language?.startsWith('en') ? 'en' : 'zh-CN',
        },
        {
          signal: controller.signal,
          onStreamProgress: (progress) =>
            setStreamProgress((prev) => ({
              chars: progress.chars,
              elapsedSec: Math.max(
                prev?.elapsedSec ?? 0,
                Math.floor((Date.now() - startedAt) / 1000),
              ),
              model: progress.model ?? prev?.model,
            })),
        },
      );

      // Defensive client-side structural validation before showing the preview.
      const incompletePlanMsg = isZh
        ? INCOMPLETE_PLAN_ERROR
        : 'AI returned an incomplete plan structure. Please reduce duration or retry.';
      if (!Array.isArray(result?.data?.weeks) || result.data.weeks.length === 0) {
        throw new Error(incompletePlanMsg);
      }
      for (const week of result.data.weeks) {
        if (!Array.isArray(week?.days) || week.days.length === 0) {
          throw new Error(incompletePlanMsg);
        }
        for (const day of week.days) {
          if (!Array.isArray(day?.exercises) || day.exercises.length === 0) {
            throw new Error(incompletePlanMsg);
          }
          for (const exercise of day.exercises) {
            if (
              !exercise ||
              typeof exercise.exerciseNameEn !== 'string' ||
              exercise.exerciseNameEn.trim().length === 0
            ) {
              throw new Error(incompletePlanMsg);
            }
          }
        }
      }

      // Do NOT persist yet — show the preview so the user can review / save.
      setGeneratedPlan(result);
      if (db) {
        try {
          const policy = await evaluateImportedPlanPolicy(db, parsedPlanToImportedPlan(result));
          setGeneratedPolicyReport(policy);
        } catch {
          setGeneratedPolicyReport(null);
        }
      } else {
        setGeneratedPolicyReport(null);
      }
    } catch (error) {
      if (isAICancelledError(error)) {
        return;
      }
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.generationFailed'), msg);
    } finally {
      if (generateAbortRef.current === controller) {
        if (generateTimerRef.current) {
          clearInterval(generateTimerRef.current);
          generateTimerRef.current = null;
        }
        generateAbortRef.current = null;
        setGenerating(false);
      }
    }
  };

  const persistVerifiedPlan = async (
    planResponse: PlanGenerationResponse,
    options?: SaveImportedPlanOptions,
  ): Promise<Program> => {
    if (!db) {
      throw new Error('Database is not ready');
    }
    const data = parsedPlanToImportedPlan(planResponse);
    const { program } = await saveImportedPlanWithPreflight(db, data, options);
    await verifyImportedPlan(db, program.id, data);
    return program;
  };

  const handleSaveGeneratedPlan = async (activateAfterSave: boolean) => {
    if (!db || !generatedPlan) return;
    setSavingGeneratedPlan(true);
    try {
      const program = await persistVerifiedPlan(generatedPlan, {
        source: 'ai_generated',
        goal: goalType,
        includesDeload: includeDeload,
      });

      setShowForm(false);
      setGeneratedPlan(null);
      setGeneratedPolicyReport(null);
      setStreamProgress(null);
      await refresh();

      if (activateAfterSave) {
        await handleSetActive(program);
      } else {
        showAlert(t('common.success'), t('programOpts.programCreated', { name: program.name }));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.generationFailed'), msg);
    } finally {
      setSavingGeneratedPlan(false);
    }
  };

  const handleSetActive = async (program: Program) => {
    if (!db) return;
    triggerHapticSelection();

    // If a different cycle is already active, confirm replacement
    if (cycle && cycle.programId !== program.id) {
      const currentName =
        programs.find((p) => p.id === cycle.programId)?.name ??
        (isZh ? '未知计划' : 'Unknown Program');
      confirmAction(
        isZh ? '替换当前激活周期' : 'Replace Active Cycle',
        isZh
          ? `当前已激活: ${currentName}\n是否替换为: ${program.name}？`
          : `Currently active: ${currentName}\nReplace with: ${program.name}?`,
        async () => {
          await doSetActive(program);
        },
      );
      return;
    }

    await doSetActive(program);
  };

  const handleParsePlan = async () => {
    if (!importPlanText.trim()) {
      showAlert(t('program.importNoText'), '');
      return;
    }
    setImportParsing(true);
    setImportParsedPlan(null);
    setImportPolicyReport(null);
    try {
      const result = await requestPlanParse({ planText: importPlanText.trim() });
      setImportParsedPlan(result);
      if (db) {
        try {
          const policy = await evaluateImportedPlanPolicy(db, parsedPlanToImportedPlan(result));
          setImportPolicyReport(policy);
        } catch {
          setImportPolicyReport(null);
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.importFailed'), msg);
    } finally {
      setImportParsing(false);
    }
  };

  const handleSaveImported = async () => {
    if (!db || !importParsedPlan) return;
    setImportSaving(true);
    try {
      await persistVerifiedPlan(importParsedPlan);

      setShowImportModal(false);
      setImportParsedPlan(null);
      setImportPolicyReport(null);
      setImportPlanText('');
      showAlert(t('common.success'), t('program.importSuccess'));
      await refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.importFailed'), msg);
    } finally {
      setImportSaving(false);
    }
  };

  const doSetActive = async (program: Program) => {
    if (!db) return;
    if (program.requiresInstantiation) {
      setInstantiatingProgram(program);
      setShowInstantiateModal(true);
      const [maxes, days] = await Promise.all([
        getCurrentTrainingMaxes(db),
        getAvailableTrainingDays(db, program.id),
      ]);
      const daysCount = days.length > 0 ? days.length : 4;
      setScheduleWeekdays(getDefaultScheduleOffsets(daysCount));
      setTrainingMaxes(maxes);
      setInstSquatMax(maxes.squat?.value && maxes.squat.value > 0 ? maxes.squat.value : null);
      setInstBenchMax(maxes.bench?.value && maxes.bench.value > 0 ? maxes.bench.value : null);
      setInstDeadliftMax(maxes.deadlift?.value && maxes.deadlift.value > 0 ? maxes.deadlift.value : null);
      return;
    }
    const days = await getAvailableTrainingDays(db, program.id);
    if (days.length === 0) {
      showAlert(t('programOpts.noTrainingDays'), t('programOpts.noTrainingDaysHint'));
      return;
    }
    setScheduleWeekdays(getDefaultScheduleOffsets(days.length || 4));
    setWeekOneDays(days);
    setPickingDayProgram(program);
    setShowDayPicker(true);
  };

  const handleDelete = (program: Program) => {
    if (!db) return;
    triggerHapticSelection();
    const isDeletingActive = cycle != null && cycle.programId === program.id;
    const baseMessage = t('programOpts.programDeleteConfirm', { name: program.name });
    const confirmMessage = isDeletingActive
      ? isZh
        ? `${baseMessage}\n\n⚠️ 该计划是当前正在激活的周期，删除将同时结束当前周期并移除其日历排期，确定删除吗？`
        : `${baseMessage}\n\nWarning: This program is currently active. Deleting it will end the active cycle and remove its calendar schedule. Continue?`
      : baseMessage;
    confirmAction(t('program.deleteProgram'), confirmMessage, async () => {
      await deleteProgram(db, program.id);
      await refresh();
    });
  };

  const handleConfirmDay = async (dayNumber: number) => {
    if (!db || !pickingDayProgram) return;
    triggerHapticSelection();
    setShowDayPicker(false);
    setPickingDayProgram(null);
    const wasReplacing = cycle != null;
    const startDate = formatLocalDate(new Date());
    const effectiveWeekdays =
      scheduleWeekdays.length > 0
        ? scheduleWeekdays
        : getDefaultScheduleOffsets(weekOneDays.length || 4);
    try {
      // Finish the transactional calendar schedule before replacing the active cycle.
      const scheduled = await scheduleProgramDays(db, pickingDayProgram.id, startDate, effectiveWeekdays);
      await setCurrentCycle(db, {
        programId: pickingDayProgram.id,
        goal: pickingDayProgram.goal,
        currentWeek: 1,
        currentDay: dayNumber,
        currentPhase: 'entry',
        trainingDaysPerWeek: effectiveWeekdays.length,
        startedAt: new Date().toISOString(),
        isActive: true,
      });
      console.log(`[ProgramScreen] Scheduled ${scheduled} program days starting ${startDate}`);
      await refresh();
      if (wasReplacing) {
        showAlert(
          isZh ? '已替换' : 'Cycle Replaced',
          isZh
            ? `当前激活周期已替换。${scheduled} 个训练日已排入日历。`
            : `Active cycle replaced. ${scheduled} training days scheduled on calendar.`,
        );
      } else {
        showAlert(
          isZh ? '已激活' : 'Program Activated',
          isZh
            ? `${scheduled} 个训练日已排入日历。`
            : `${scheduled} training days scheduled on calendar.`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      showAlert(
        isZh ? '激活失败' : 'Activation Failed',
        isZh
          ? `当前计划未切换；日历排程未发生部分写入。\n${message}`
          : `Active program unchanged; no partial calendar schedule written.\n${message}`,
      );
    }
  };

  const handleInstantiate = async () => {
    if (!db || !instantiatingProgram) return;
    if (!instSquatMax || !instBenchMax || !instDeadliftMax) {
      showAlert(
        isZh ? '数据缺失' : 'Missing Baselines',
        isZh
          ? '请填写 Squat / Bench / Deadlift 三项基准值。'
          : 'Please enter Squat, Bench, and Deadlift baseline values.',
      );
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(instStartDate)) {
      showAlert(
        isZh ? '日期格式错误' : 'Invalid Date Format',
        isZh ? '请输入 YYYY-MM-DD 格式的开始日期。' : 'Please enter a start date in YYYY-MM-DD format.',
      );
      return;
    }

    // Outlier warnings (non-blocking)
    const warnings: string[] = [];
    if (instSquatMax < 50 || instSquatMax > 400) {
      warnings.push(
        isZh
          ? `Squat ${instSquatMax}kg 超出常见范围 (50-400)`
          : `Squat ${instSquatMax} kg outside typical range (50-400)`,
      );
    }
    if (instBenchMax < 30 || instBenchMax > 300) {
      warnings.push(
        isZh
          ? `Bench ${instBenchMax}kg 超出常见范围 (30-300)`
          : `Bench ${instBenchMax} kg outside typical range (30-300)`,
      );
    }
    if (instDeadliftMax < 60 || instDeadliftMax > 450) {
      warnings.push(
        isZh
          ? `Deadlift ${instDeadliftMax}kg 超出常见范围 (60-450)`
          : `Deadlift ${instDeadliftMax} kg outside typical range (60-450)`,
      );
    }

    // Stale data warning
    const staleLifts: string[] = [];
    if (trainingMaxes?.squat?.staleDays && trainingMaxes.squat.staleDays > 60) staleLifts.push('Squat');
    if (trainingMaxes?.bench?.staleDays && trainingMaxes.bench.staleDays > 60) staleLifts.push('Bench');
    if (trainingMaxes?.deadlift?.staleDays && trainingMaxes.deadlift.staleDays > 60) staleLifts.push('Deadlift');
    if (staleLifts.length > 0) {
      warnings.push(
        isZh
          ? `${staleLifts.join('、')} 估算值较旧（>60天），建议确认后再生成`
          : `${staleLifts.join(', ')} estimates are >60 days old; please verify before generating.`,
      );
    }

    const effectiveTrainingMaxPercent = Math.min(100, Math.max(50, trainingMaxPercent ?? 90));
    const finalSquat = useTrainingMax ? instSquatMax * effectiveTrainingMaxPercent / 100 : instSquatMax;
    const finalBench = useTrainingMax ? instBenchMax * effectiveTrainingMaxPercent / 100 : instBenchMax;
    const finalDeadlift = useTrainingMax ? instDeadliftMax * effectiveTrainingMaxPercent / 100 : instDeadliftMax;

    if (!(finalSquat > 0 && finalBench > 0 && finalDeadlift > 0)) {
      showAlert(
        isZh ? '数据无效' : 'Invalid Values',
        isZh
          ? '训练基准值必须大于 0，请检查输入或训练上限百分比（50-100）。'
          : 'Baseline values must be greater than 0. Check inputs or TM percentage (50-100).',
      );
      return;
    }

    const effectiveScheduleOffsets =
      scheduleWeekdays.length > 0 ? scheduleWeekdays : getDefaultScheduleOffsets(4);

    setInstantiating(true);
    try {
      const instantiated = await instantiateAndActivate(db, {
        templateProgramId: instantiatingProgram.id,
        startDate: instStartDate,
        userMaxes: { squat: finalSquat, bench: finalBench, deadlift: finalDeadlift },
        scheduleOffsets: effectiveScheduleOffsets,
        trainingDaysPerWeek: effectiveScheduleOffsets.length,
        enableAiFatigueAdjustment: enableAiAdjustment,
        adjustmentWeeks: 2,
        plateIncrementKg: 2.5,
        benchIncrementKg: fineBenchIncrement ? 1.25 : 2.5,
      });
      setShowInstantiateModal(false);
      const wasReplacing = cycle != null && cycle.programId !== instantiatingProgram.id;
      const aiNote = enableAiAdjustment
        ? instantiated.adjustmentSummary
          ? `\n${instantiated.adjustmentSummary}`
          : isZh
            ? '\nAI 疲劳微调已启用（前 2 周，当前状态无需调整）'
            : '\nAI fatigue adjustment enabled (first 2 weeks, no adjustment needed)'
        : '';
      const replaceNote = wasReplacing
        ? isZh
          ? '\n已替换当前激活周期'
          : '\nReplaced previous active cycle'
        : '';

      // Compute first training date from startDate + schedule
      const scheduleOffsets = effectiveScheduleOffsets;
      const startOffset = getFirstTrainingOffset(instStartDate, scheduleOffsets);
      const firstTrainingDateObj = parseLocalDate(instStartDate);
      firstTrainingDateObj.setDate(firstTrainingDateObj.getDate() + startOffset);
      const firstTrainingDate = formatLocalDate(firstTrainingDateObj);

      showAlert(
        isZh ? '计划已生成' : 'Program Generated',
        isZh
          ? `${instantiatingProgram.name} 已生成\n\n` +
            `开始日期：${instStartDate}\n` +
            `第一天训练：${firstTrainingDate}\n` +
            `训练频率：每周 ${scheduleOffsets.length} 天\n` +
            `周期长度：${instantiatingProgram.durationWeeks} 周\n\n` +
            `已排入日历。${aiNote}${replaceNote}`
          : `${instantiatingProgram.name} generated\n\n` +
            `Start date: ${instStartDate}\n` +
            `First session: ${firstTrainingDate}\n` +
            `Frequency: ${scheduleOffsets.length} days/week\n` +
            `Duration: ${instantiatingProgram.durationWeeks} weeks\n\n` +
            `Scheduled on calendar.${aiNote}${replaceNote}`,
      );

      // Navigate to calendar after alert
      setTimeout(() => {
        router.push('/(tabs)/calendar');
      }, 300);
      await refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert('Instantiation failed', msg);
    } finally {
      setInstantiating(false);
    }
  };

  const handleDeactivate = () => {
    if (!db) return;
    triggerHapticSelection();
    confirmAction(t('program.endCycle'), t('programOpts.cycleDeactivateConfirm'), async () => {
      await deactivateCurrentCycle(db);
      await refresh();
    });
  };

  const handleRollbackLatestAdjustment = () => {
    const latest = adjustmentOverview?.latestApplied;
    if (!db || !latest || rollingBackAdjustment) return;
    triggerHapticSelection();
    confirmAction(
      isZh ? '撤销上次计划调整' : 'Undo Last Plan Adjustment',
      isZh
        ? `将恢复上次校准前的训练组重量、RPE 或周次结构：\n${latest.summaryText}`
        : `Restore planned sets, RPE, and week structure before the last adjustment:\n${latest.summaryText}`,
      async () => {
        setRollingBackAdjustment(true);
        try {
          await rollbackPlanAdjustment(db, latest.id);
          await refresh();
        } catch (err) {
          showAlert(
            t('common.error'),
            err instanceof Error
              ? err.message
              : isZh
                ? '撤销计划调整失败'
                : 'Failed to undo plan adjustment',
          );
        } finally {
          setRollingBackAdjustment(false);
        }
      },
    );
  };

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08)'
          : '0 10px 28px rgba(15, 23, 42, 0.065), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webGroupedShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.07)'
          : '0 6px 20px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  if (!db || loading) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loading')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const activeProgram = cycle ? programs.find((p) => p.id === cycle.programId) : undefined;
  const totalCycleWeeks = cycle ? Math.max(activeProgram?.durationWeeks ?? cycle.currentWeek ?? 1, 1) : 1;
  const clampedCycleWeek = cycle ? Math.max(1, Math.min(cycle.currentWeek, totalCycleWeeks)) : 1;
  const cycleProgress = cycle ? Math.max(0, Math.min(1, clampedCycleWeek / totalCycleWeeks)) : 0;
  const cyclePhaseLabel = cycle ? getPhaseLabel(cycle.currentPhase, isZh) : '';
  const currentCycleDay = cycle
    ? activeWeekDays.find((day) => day.dayNumber === cycle.currentDay) ?? activeWeekDays[0] ?? null
    : null;

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              {
                paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                paddingBottom:
                  (isDesktop ? spacing.xxl : spacing.dockBottomInset + 24) + insets.bottom,
              },
              isWideLayout && {
                maxWidth: 1080,
                width: '100%',
                alignSelf: 'center',
              },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {/* Open A2 Frameless Large Title Header */}
            <View style={[styles.hero, { paddingTop: isDesktop ? spacing.md : insets.top + spacing.sm }]}>
              <Text style={styles.title}>{t('nav.program')}</Text>
              <Text style={styles.subtitle}>{t('programOpts.heroSubtitle')}</Text>
            </View>

            {/* Active Cycle — Sculpted 28px Floating Hero Island */}
            <SectionHeader title={t('home.currentCycle')} />
            {cycle ? (
              <View style={[styles.heroIsland28, webIslandShadow]}>
                <View style={styles.cycleHeroRow}>
                  <ProgressRing
                    progress={cycleProgress}
                    size={48}
                    strokeWidth={4.5}
                    color={theme.primary}
                    trackColor={theme.surfaceMuted}
                  >
                    <Text style={styles.cycleRingText}>{`W${cycle.currentWeek}`}</Text>
                  </ProgressRing>

                  <View style={styles.cycleHeroInfo}>
                    <Text style={styles.cycleName} numberOfLines={2}>
                      {activeProgram?.name ?? t('programOpts.unknown')}
                    </Text>
                    <Text style={styles.cycleMetaLine} numberOfLines={1}>
                      {isZh
                        ? `第 ${cycle.currentWeek}/${totalCycleWeeks} 周 · ${cyclePhaseLabel}${activeWeekDays.length > 0 ? ` · ${activeWeekDays.length} 练` : ''}`
                        : `Week ${cycle.currentWeek}/${totalCycleWeeks} · ${cyclePhaseLabel}${activeWeekDays.length > 0 ? ` · ${activeWeekDays.length}d` : ''}`}
                    </Text>
                  </View>
                </View>

                {activeWeekDays.length > 0 && (
                  <View style={styles.cycleDayStrip}>
                    {activeWeekDays.map((day) => {
                      const isCurrentDay = day.dayNumber === cycle.currentDay;
                      const dateLabel = day.scheduledDate
                        ? day.scheduledDate.length >= 10
                          ? day.scheduledDate.slice(5, 10)
                          : day.scheduledDate
                        : null;
                      return (
                        <Pressable
                          key={day.id}
                          onPress={() => {
                            triggerHapticSelection();
                            setPreviewDay(day);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`D${day.dayNumber} ${day.title}`}
                          style={({ pressed }) => [
                            styles.cycleDayChip,
                            isCurrentDay && styles.cycleDayChipCurrent,
                            pressed && styles.pressedOpacity,
                          ]}
                        >
                          <Text
                            style={[styles.cycleDayChipText, isCurrentDay && styles.cycleDayChipTextCurrent]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.8}
                          >
                            {`D${day.dayNumber}`}
                          </Text>
                          {dateLabel ? (
                            <Text
                              style={[
                                styles.cycleDayChipDate,
                                isCurrentDay && styles.cycleDayChipDateCurrent,
                              ]}
                              numberOfLines={1}
                              adjustsFontSizeToFit
                              minimumFontScale={0.8}
                            >
                              {dateLabel}
                            </Text>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                <View style={styles.cycleAdjustRow}>
                  <View style={styles.cycleAdjustInfo}>
                    {adjustmentOverview?.signals.readinessLevel === 'red' ||
                    adjustmentOverview?.signals.readinessLevel === 'yellow' ? (
                      <View
                        style={[
                          styles.cycleReadinessBadge,
                          {
                            backgroundColor:
                              adjustmentOverview.signals.readinessLevel === 'red'
                                ? theme.dangerSoft
                                : theme.warningSoft,
                            borderColor:
                              adjustmentOverview.signals.readinessLevel === 'red'
                                ? theme.dangerBorder
                                : theme.warningBorder,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.cycleReadinessDot,
                            {
                              backgroundColor:
                                adjustmentOverview.signals.readinessLevel === 'red'
                                  ? theme.danger
                                  : theme.warning,
                            },
                          ]}
                        />
                        <Text
                          style={[
                            styles.cycleReadinessText,
                            {
                              color:
                                adjustmentOverview.signals.readinessLevel === 'red'
                                  ? theme.danger
                                  : theme.warning,
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {adjustmentOverview.signals.readinessLevel === 'red'
                            ? isZh
                              ? '高疲劳'
                              : 'High Fatigue'
                            : isZh
                              ? '建议微调'
                              : 'Review'}
                        </Text>
                      </View>
                    ) : (
                      <View
                        style={[
                          styles.cycleReadinessBadge,
                          {
                            backgroundColor: theme.successSoft,
                            borderColor: theme.successBorder,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.cycleReadinessDot,
                            { backgroundColor: theme.success },
                          ]}
                        />
                        <Text
                          style={[
                            styles.cycleReadinessText,
                            { color: theme.success },
                          ]}
                          numberOfLines={1}
                        >
                          {isZh ? '状态稳定' : 'On Track'}
                        </Text>
                      </View>
                    )}
                    <Text style={styles.cycleAdjustHint} numberOfLines={1}>
                      {isZh
                        ? '支持本周剩余、下周负荷、大周期 TM 与插入减载周'
                        : 'Adjust this week, next week, macro TM, or insert deload'}
                    </Text>
                  </View>

                  <Pressable
                    onPress={() => {
                      triggerHapticSelection();
                      setShowPlanAdjustmentModal(true);
                    }}
                    accessibilityRole="button"
                    testID="program-dynamic-calibrate-btn"
                    style={({ pressed }) => [
                      styles.cycleAdjustBtn,
                      !isDesktop && !isTablet && styles.cycleAdjustBtnCompact,
                      pressed && styles.pressedOpacity,
                    ]}
                  >
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"
                        stroke={theme.textSecondary}
                        strokeWidth={1.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                    <Text style={styles.cycleAdjustBtnText} numberOfLines={1}>
                      {isZh ? '动态校准计划' : 'Dynamic Calibrate'}
                    </Text>
                  </Pressable>
                </View>

                {adjustmentOverview?.latestApplied ? (
                  <View style={styles.cycleRollbackRow}>
                    <View style={styles.cycleRollbackInfo}>
                      <Text style={styles.cycleRollbackLabel} numberOfLines={1}>
                        {isZh ? '已应用动态校准' : 'Last Calibration Applied'}
                      </Text>
                      <Text style={styles.cycleRollbackSummary} numberOfLines={2}>
                        {adjustmentOverview.latestApplied.summaryText}
                      </Text>
                    </View>
                    <Pressable
                      onPress={handleRollbackLatestAdjustment}
                      disabled={rollingBackAdjustment}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.cycleRollbackBtn,
                        rollingBackAdjustment && styles.pressedOpacity,
                        pressed && !rollingBackAdjustment && styles.pressedOpacity,
                      ]}
                    >
                      <Text style={styles.cycleRollbackBtnText} numberOfLines={1}>
                        {rollingBackAdjustment
                          ? isZh
                            ? '撤销中…'
                            : 'Undoing…'
                          : isZh
                            ? '撤销'
                            : 'Undo'}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                <View style={styles.cycleFooter}>
                  {currentCycleDay ? (
                    <Pressable
                      onPress={() => {
                        triggerHapticSelection();
                        setPreviewDay(currentCycleDay);
                      }}
                      accessibilityRole="button"
                      hitSlop={6}
                      style={({ pressed }) => [
                        styles.cycleFooterLink,
                        pressed && styles.pressedOpacity,
                      ]}
                    >
                      <Text style={styles.cycleFooterLinkText} numberOfLines={1}>
                        {isZh
                          ? `预览 D${currentCycleDay.dayNumber} 课表 ›`
                          : `Preview D${currentCycleDay.dayNumber} ›`}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={handleDeactivate}
                    accessibilityRole="button"
                    hitSlop={6}
                    style={({ pressed }) => [
                      styles.cycleFooterDanger,
                      pressed && styles.pressedOpacity,
                    ]}
                  >
                    <Text style={styles.cycleFooterDangerText} numberOfLines={1}>
                      {t('program.stopActivePlan')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={[styles.insetIsland24, styles.emptyIsland, isWideLayout && styles.emptyIslandWide, webGroupedShadow]}>
                <Text style={styles.emptyText}>{t('home.noActiveProgram')}</Text>
              </View>
            )}

            {/* Program Library — Moved UP to #3 immediately below Current Cycle */}
            <SectionHeader
              title={t('program.programLibrary')}
              subtitle={`${programs.length} ${t('programOpts.savedProgram')}${isZh || programs.length === 1 ? '' : 's'}`}
            />
            {programs.length === 0 ? (
              <View style={[styles.insetIsland24, styles.emptyIsland, isWideLayout && styles.emptyIslandWide, webGroupedShadow]}>
                <Text style={styles.emptyText}>{t('programOpts.noSavedPrograms')}</Text>
              </View>
            ) : (
              <View style={isWideLayout ? styles.libraryGrid : [styles.insetIsland24, webGroupedShadow]}>
                {programs.map((program, idx) => {
                  const sourceLabelMap: Record<string, string> = {
                    imported_excel: isZh ? 'Excel 导入' : 'Excel Import',
                    imported_text: isZh ? '文本导入' : 'Text Import',
                    ai_generated: isZh ? 'AI 生成' : 'AI Generated',
                    manual: isZh ? '手动创建' : 'Custom',
                  };
                  const sourceLabel = sourceLabelMap[program.source] ?? program.source.replace(/_/g, ' ');
                  const isSeedProgram = program.id.startsWith('seed-program-');
                  const localizedGoal = program.goal
                    ? isSeedProgram
                      ? t(`seedPrograms.${program.id}.goal`, { defaultValue: program.goal })
                      : ['strength', 'hypertrophy', 'powerbuilding', 'maintenance'].includes(program.goal.toLowerCase())
                        ? t(`program.${program.goal.toLowerCase()}`)
                        : program.goal
                    : null;
                  const typeLabel = t(`program.${program.type}`);
                  const showGoal = Boolean(localizedGoal && localizedGoal.trim() !== typeLabel.trim());
                  const isProgramActive = cycle?.programId === program.id;

                  return (
                    <View
                      key={program.id}
                      testID={program.id === 'seed-program-brad-full-cycle' ? 'brad-excel-card' : undefined}
                      style={isWideLayout ? [styles.libraryGridCard, webGroupedShadow] : undefined}
                    >
                      {!isWideLayout && idx > 0 ? <View style={styles.indentedDivider} /> : null}
                      <View style={[styles.libraryRow, isWideLayout && styles.libraryRowGrid]}>
                        <Pressable
                          onPress={() => {
                            if (!isProgramActive) {
                              void handleSetActive(program);
                            } else {
                              triggerHapticSelection();
                            }
                          }}
                          accessibilityRole="button"
                          style={({ pressed }) => [styles.libraryRowTopPressable, pressed && styles.rowPressed]}
                        >
                          <View style={styles.libraryRowHeader}>
                            <View style={styles.libraryBadgeRow}>
                              <View style={styles.sourcePill}>
                                <Text style={styles.sourcePillText}>{sourceLabel}</Text>
                              </View>
                              <View style={styles.weeksPill}>
                                <Text style={styles.weeksPillText}>
                                  {`${program.durationWeeks} ${t('programOpts.weeks')}`}
                                </Text>
                              </View>
                            </View>
                            <Text style={styles.chevron}>›</Text>
                          </View>

                          <Text style={styles.programName}>
                            {isSeedProgram
                              ? t(`seedPrograms.${program.id}.name`, { defaultValue: program.name })
                              : program.name}
                          </Text>

                          <View style={styles.programMetaRow}>
                            <Text style={styles.programMeta}>{typeLabel}</Text>
                            {showGoal && localizedGoal ? (
                              <Text style={styles.programGoal} numberOfLines={1}>
                                · {localizedGoal}
                              </Text>
                            ) : null}
                          </View>

                          {program.description ? (
                            <Text style={styles.programDesc} numberOfLines={2}>
                              {isSeedProgram
                                ? t(`seedPrograms.${program.id}.description`, { defaultValue: program.description ?? '' })
                                : program.description}
                            </Text>
                          ) : null}
                        </Pressable>

                        <View style={styles.programActions}>
                          {isProgramActive ? (
                            <View style={styles.activeBadgePill}>
                              <Text style={styles.activeIndicator}>
                                {isZh ? '当前已激活' : 'Active'}
                              </Text>
                            </View>
                          ) : (
                            <Button
                              testID="brad-excel-activate-btn"
                              title={
                                program.requiresInstantiation
                                  ? t('programOpts.generateAndActivate', {
                                      defaultValue: isZh ? '生成并激活' : 'Generate & Activate',
                                    })
                                  : t('program.setActive')
                              }
                              onPress={() => void handleSetActive(program)}
                              variant="primary"
                              size="sm"
                            />
                          )}
                          <Button
                            title={
                              isSeedProgram
                                ? isZh
                                  ? '派生编辑'
                                  : 'Fork & Edit'
                                : isZh
                                  ? '编辑'
                                  : 'Edit'
                            }
                            onPress={() => void handleOpenEditProgram(program)}
                            variant="secondary"
                            size="sm"
                          />
                          <Button
                            title={isZh ? '复制' : 'Clone'}
                            onPress={() => void handleCloneProgram(program)}
                            variant="secondary"
                            size="sm"
                          />
                          <Button
                            title={t('common.delete')}
                            onPress={() => handleDelete(program)}
                            variant="dangerSoft"
                            size="sm"
                          />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}

            {/* Quick-Create & Import — Moved DOWN to #4 as compact 3-column horizontal glass tiles */}
            <SectionHeader
              title={isZh ? '创建与导入' : 'Create & Import'}
              subtitle={t('programOpts.createNewCycle')}
            />
            <View style={styles.createTileRow}>
              <Pressable
                onPress={handleOpenAIGenerator}
                accessibilityRole="button"
                accessibilityLabel={t('program.generateAIProgram')}
                style={({ pressed }) => [styles.createTilePress, pressed && styles.pressedOpacity]}
              >
                <GeminiGlassCard
                  padding={spacing.sm + 4}
                  style={styles.createTileCard}
                  contentStyle={styles.createTileInner}
                >
                  <View style={[styles.createTileIconBadge, { backgroundColor: theme.surfaceMuted }]}>
                    <GeminiSparkle size={16} />
                  </View>
                  <Text
                    style={styles.createTileTitle}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {isZh ? '生成 AI 计划' : 'AI Plan'}
                  </Text>
                  <Text style={styles.createTileSubtitle} numberOfLines={1}>
                    {isZh ? '智能周期排课' : 'Smart cycles'}
                  </Text>
                </GeminiGlassCard>
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerHapticSelection();
                  setShowImportModal(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('program.importExternalPlan')}
                style={({ pressed }) => [styles.createTilePress, pressed && styles.pressedOpacity]}
              >
                <GeminiGlassCard
                  padding={spacing.sm + 4}
                  style={styles.createTileCard}
                  contentStyle={styles.createTileInner}
                >
                  <View style={[styles.createTileIconBadge, { backgroundColor: theme.surfaceMuted }]}>
                    <Svg width={15} height={15} viewBox="0 0 24 24">
                      <Path
                        d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
                        stroke={theme.primary}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                      <Path
                        d="M14 2v6h6M12 18v-6M9 15h6"
                        stroke={theme.primary}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    </Svg>
                  </View>
                  <Text
                    style={styles.createTileTitle}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {isZh ? '导入外部计划' : 'Import Plan'}
                  </Text>
                  <Text style={styles.createTileSubtitle} numberOfLines={1}>
                    {isZh ? '文本与表格' : 'Text & sheet'}
                  </Text>
                </GeminiGlassCard>
              </Pressable>

              <Pressable
                onPress={handleOpenNewManualEditor}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '手动编排训练计划' : 'Build Custom Program'}
                style={({ pressed }) => [styles.createTilePress, pressed && styles.pressedOpacity]}
              >
                <GeminiGlassCard
                  padding={spacing.sm + 4}
                  style={styles.createTileCard}
                  contentStyle={styles.createTileInner}
                >
                  <View style={[styles.createTileIconBadge, { backgroundColor: theme.surfaceMuted }]}>
                    <Svg width={15} height={15} viewBox="0 0 24 24">
                      <Path
                        d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"
                        stroke={theme.success}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    </Svg>
                  </View>
                  <Text
                    style={styles.createTileTitle}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {isZh ? '手动编排' : 'Custom Build'}
                  </Text>
                  <Text style={styles.createTileSubtitle} numberOfLines={1}>
                    {isZh ? '自选动作组次' : 'Sets & RPE'}
                  </Text>
                </GeminiGlassCard>
              </Pressable>
            </View>
          </ScrollView>
          {!isDesktop ? <ScrollCollapseHeader title={t('nav.program')} scrollY={scrollY} /> : null}

      <ProgramEditorModal
        visible={showEditorModal}
        initialDraft={editorDraft}
        isZh={isZh}
        onClose={() => setShowEditorModal(false)}
        onSaved={() => {
          void refresh();
        }}
      />

      <AIProgramGeneratorModal
        visible={showForm}
        onClose={handleCloseAIGenerator}
        t={t}
        goalType={goalType}
        setGoalType={setGoalType}
        experienceLevel={experienceLevel}
        setExperienceLevel={setExperienceLevel}
        daysPerWeek={daysPerWeek}
        setDaysPerWeek={setDaysPerWeek}
        sessionDuration={sessionDuration}
        setSessionDuration={setSessionDuration}
        durationWeeks={durationWeeks}
        setDurationWeeks={setDurationWeeks}
        weakPoints={weakPoints}
        setWeakPoints={setWeakPoints}
        availableEquipment={availableEquipment}
        setAvailableEquipment={setAvailableEquipment}
        limitations={limitations}
        setLimitations={setLimitations}
        volumeTolerance={volumeTolerance}
        setVolumeTolerance={setVolumeTolerance}
        intensityPreference={intensityPreference}
        setIntensityPreference={setIntensityPreference}
        progressionStyle={progressionStyle}
        setProgressionStyle={setProgressionStyle}
        includeDeload={includeDeload}
        setIncludeDeload={setIncludeDeload}
        unknownMaxes={unknownMaxes}
        setUnknownMaxes={handleToggleUnknownMaxes}
        skipBigThree={skipBigThree}
        setSkipBigThree={handleToggleSkipBigThree}
        squatMax={squatMax}
        setSquatMax={setSquatMax}
        benchMax={benchMax}
        setBenchMax={setBenchMax}
        deadliftMax={deadliftMax}
        setDeadliftMax={setDeadliftMax}
        generating={generating}
        onGenerate={() => void handleGenerate()}
        maxSourceSummary={maxSourceSummary}
        streamProgress={streamProgress}
        onCancelGenerate={handleCancelGenerate}
        generatedPlan={generatedPlan}
        policyReport={generatedPolicyReport}
        savingGeneratedPlan={savingGeneratedPlan}
        onBackToForm={() => {
          setGeneratedPlan(null);
          setGeneratedPolicyReport(null);
        }}
        onSaveGenerated={(activateAfterSave) => void handleSaveGeneratedPlan(activateAfterSave)}
      />

      <DayPickerModal
        visible={showDayPicker}
        onClose={() => {
          setShowDayPicker(false);
          setPickingDayProgram(null);
        }}
        t={t}
        pickingDayProgram={pickingDayProgram}
        scheduleWeekdays={scheduleWeekdays}
        setScheduleWeekdays={setScheduleWeekdays}
        weekOneDays={weekOneDays}
        onConfirmDay={(dayNumber) => void handleConfirmDay(dayNumber)}
      />

      <ProgramInstantiateModal
        visible={showInstantiateModal}
        onClose={() => {
          setShowInstantiateModal(false);
          setInstantiatingProgram(null);
        }}
        instantiatingProgram={instantiatingProgram}
        t={t}
        instStartDate={instStartDate}
        setInstStartDate={setInstStartDate}
        instSquatMax={instSquatMax}
        setInstSquatMax={setInstSquatMax}
        instBenchMax={instBenchMax}
        setInstBenchMax={setInstBenchMax}
        instDeadliftMax={instDeadliftMax}
        setInstDeadliftMax={setInstDeadliftMax}
        trainingMaxes={trainingMaxes}
        useTrainingMax={useTrainingMax}
        setUseTrainingMax={setUseTrainingMax}
        trainingMaxPercent={trainingMaxPercent}
        setTrainingMaxPercent={setTrainingMaxPercent}
        enableAiAdjustment={enableAiAdjustment}
        setEnableAiAdjustment={setEnableAiAdjustment}
        fineBenchIncrement={fineBenchIncrement}
        setFineBenchIncrement={setFineBenchIncrement}
        instantiating={instantiating}
        onInstantiate={() => void handleInstantiate()}
        scheduleWeekdays={scheduleWeekdays}
        onChangeScheduleWeekdays={setScheduleWeekdays}
      />

      <ExternalPlanImportModal
        visible={showImportModal}
        onClose={() => {
          setShowImportModal(false);
          setImportParsedPlan(null);
          setImportPolicyReport(null);
          setImportPlanText('');
        }}
        t={t}
        importPlanText={importPlanText}
        setImportPlanText={setImportPlanText}
        importParsing={importParsing}
        onParse={() => void handleParsePlan()}
        importParsedPlan={importParsedPlan}
        policyReport={importPolicyReport}
        importSaving={importSaving}
        onSave={() => void handleSaveImported()}
      />

      <ProgramDayPreviewModal
        visible={previewDay != null}
        db={db}
        programDayId={previewDay?.id ?? null}
        weekNumber={cycle?.currentWeek ?? null}
        dayNumber={previewDay?.dayNumber ?? null}
        dayTitle={previewDay?.title ?? null}
        scheduledDate={previewDay?.scheduledDate ?? null}
        programName={programs.find((p) => p.id === cycle?.programId)?.name ?? null}
        onClose={() => setPreviewDay(null)}
      />

      <PlanAdjustmentModal
        visible={showPlanAdjustmentModal && Boolean(cycle)}
        db={db}
        programId={cycle?.programId ?? null}
        isZh={isZh}
        initialScope="intra_week"
        triggerSource="manual_program"
        initialProposal={adjustmentOverview?.intraWeekProposal ?? null}
        allowScopeSwitch={true}
        onClose={() => setShowPlanAdjustmentModal(false)}
        onApplied={() => {
          void refresh();
        }}
        onRolledBack={() => {
          void refresh();
        }}
      />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ColorPalette, isDark: boolean) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.md,
    },
    loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
    hero: { paddingBottom: 2 },
    title: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.subhead, fontWeight: '400', color: theme.textSecondary, marginTop: 2, lineHeight: 20 },
    heroIsland28: {
      backgroundColor: theme.surface,
      borderRadius: radius.xl,
      borderWidth: isDark ? 1 : StyleSheet.hairlineWidth,
      borderColor: isDark ? theme.border : theme.borderLight,
      padding: spacing.lg,
      gap: spacing.md,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: 24,
      elevation: isDark ? 0 : 2,
    },
    cycleHeroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    cycleRingText: {
      fontSize: 13,
      fontWeight: '700',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    cycleHeroInfo: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    cycleName: { ...typography.title3, color: theme.textPrimary, fontWeight: '600' },
    cycleMetaLine: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    cycleDayStrip: {
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: spacing.xs,
    },
    cycleDayChip: {
      flex: 1,
      minWidth: 0,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      paddingVertical: 8,
      paddingHorizontal: 4,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    cycleDayChipCurrent: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    cycleDayChipText: {
      fontSize: 13,
      lineHeight: 17,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    cycleDayChipTextCurrent: { color: theme.primary },
    cycleDayChipDate: {
      fontSize: 12,
      lineHeight: 15,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    cycleDayChipDateCurrent: { color: theme.primary },
    cycleAdjustRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingTop: spacing.xs,
    },
    cycleAdjustInfo: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      minWidth: 200,
    },
    cycleAdjustHint: {
      flex: 1,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    cycleAdjustBtn: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      flexShrink: 0,
    },
    cycleAdjustBtnCompact: {
      width: '100%',
    },
    cycleAdjustBtnText: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    cycleReadinessBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
      flexShrink: 0,
    },
    cycleReadinessDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    cycleReadinessText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
    },
    cycleRollbackRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      padding: spacing.md,
    },
    cycleRollbackInfo: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    cycleRollbackLabel: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: theme.success,
    },
    cycleRollbackSummary: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    cycleRollbackBtn: {
      minHeight: 44,
      minWidth: 64,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    cycleRollbackBtnText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    cycleFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.sm,
    },
    cycleFooterLink: {
      minHeight: 36,
      justifyContent: 'center',
    },
    cycleFooterLinkText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
    },
    cycleFooterDanger: {
      minHeight: 36,
      justifyContent: 'center',
      marginLeft: 'auto',
    },
    cycleFooterDangerText: {
      ...typography.subhead,
      color: theme.danger,
      fontWeight: '500',
    },
    pressedOpacity: { opacity: 0.7 },
    rowPressed: { backgroundColor: theme.surfaceMuted },
    chevron: {
      fontSize: 20,
      lineHeight: 22,
      color: theme.textTertiary,
      fontWeight: '500',
      marginLeft: 2,
    },
    insetIsland24: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: isDark ? 1 : StyleSheet.hairlineWidth,
      borderColor: isDark ? theme.border : theme.borderLight,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: 18,
      elevation: isDark ? 0 : 1,
      overflow: 'hidden',
    },
    libraryGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.lg,
      alignItems: 'stretch',
    },
    libraryGridCard: {
      flexBasis: '48%',
      flexGrow: 1,
      minWidth: 320,
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: isDark ? 1 : StyleSheet.hairlineWidth,
      borderColor: isDark ? theme.border : theme.borderLight,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: 18,
      elevation: isDark ? 0 : 1,
      overflow: 'hidden',
    },
    emptyIsland: {
      borderRadius: radius.lg,
      padding: spacing.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyIslandWide: {
      maxWidth: 560,
      width: '100%',
    },
    emptyText: {
      ...typography.subhead,
      fontWeight: '400',
      color: theme.textSecondary,
      textAlign: 'center',
    },
    createTileRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      alignItems: 'stretch',
    },
    createTilePress: {
      flex: 1,
      minWidth: 0,
    },
    createTileCard: {
      flex: 1,
      borderRadius: radius.lg,
    },
    createTileInner: {
      gap: 4,
    },
    createTileIconBadge: {
      width: 30,
      height: 30,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    createTileTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    createTileSubtitle: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 16,
    },
    indentedDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.divider,
      marginLeft: spacing.lg,
    },
    libraryRow: {
      paddingBottom: spacing.md,
    },
    libraryRowGrid: {
      flex: 1,
      justifyContent: 'space-between',
    },
    libraryRowTopPressable: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
      gap: 4,
    },
    libraryRowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    libraryBadgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    sourcePill: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    sourcePillText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    weeksPill: {
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    weeksPillText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    programName: { ...typography.headline, fontWeight: '600', color: theme.textPrimary, marginTop: 2 },
    programMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    programMeta: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary, flexShrink: 0 },
    programGoal: { ...typography.footnote, color: theme.textSecondary, fontWeight: '400', flexShrink: 1 },
    programDesc: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary, lineHeight: 18, marginTop: 2 },
    programActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingTop: 2,
    },
    activeBadgePill: {
      minHeight: 40,
      borderRadius: radius.sm,
      backgroundColor: theme.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    activeIndicator: {
      ...typography.footnote,
      color: theme.success,
      fontWeight: '600',
    },
  });
