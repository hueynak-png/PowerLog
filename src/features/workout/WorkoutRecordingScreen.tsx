import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';

import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import {
  AnimatedSheet,
  ProgressRing,
  ScreenTransition,
  SlideActionPill,
} from '@/src/components/ui/MotionPrimitives';
import { NavIcon } from '@/src/components/ui/NavIcons';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { SheetHeader } from '@/src/components/ui/SheetHeader';
import { ExerciseCard, type ExerciseCardMenuAction } from '@/src/components/workout/ExerciseCard';
import { RpeSelector } from '@/src/components/workout/RpeSelector';
import { SetInput, type SetInputPendingUpdates } from '@/src/components/workout/SetInput';
import { TimerPill } from '@/src/components/workout/TimerPill';
import type { CyclePhase, Exercise, SetFormAnalysisRecord, WorkoutSet } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { getExerciseRoleLabel, getPhaseLabel } from '@/src/lib/domainLabels';
import {
  computeDoubleProgression,
  type DoubleProgressionExposure,
  type DoubleProgressionRecommendation,
} from '@/src/lib/doubleProgression';
import { calculateE1rmBrzycki, calculateE1rmRpe, isReliableE1rmSet } from '@/src/lib/e1rm';
import { computeNextSetSuggestedWeight } from '@/src/lib/exerciseProgression';
import { triggerHapticImpact, triggerHapticSelection, triggerHapticSuccess } from '@/src/lib/haptics';
import { buildRestReminderPayload, type RestTimerReminderMeta } from '@/src/lib/restReminderPayload';
import { buildSetPerformanceEvidence, getSetLoadGuidance } from '@/src/lib/setGuidance';
import { getScopedLocalStorageItem, setScopedLocalStorageItem } from '@/src/lib/storageNamespace';
import { calculateCompletionRate, calculateTotalVolume } from '@/src/lib/volume';
import { generateWarmupRamp } from '@/src/lib/warmupGenerator';
import {
  getCurrentCycle,
  getExerciseBestBeforeSession,
  getFormAnalysesForSession,
  updateWorkoutExercise,
  updateWorkoutSession,
  type ExerciseBestStats,
} from '@/src/repositories';
import { matchBlacklistedExercise } from '@/src/services/athleteCoachContextService';
import { uploadCompletedWorkoutSnapshot } from '@/src/services/autoSyncService';
import { triggerAutoSheetsBackupAfterWorkout } from '@/src/services/googleSheetsBackupService';
import { useActiveWorkoutStore, type ActiveWorkoutExercise } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { ExercisePickerModal } from './ExercisePickerModal';

type SetField = 'actualWeight' | 'actualReps' | 'actualRpe' | 'completed';

export const REST_PRESET_SECONDS = [90, 120, 180, 300] as const;
export type LiftRestRole = 'competition' | 'variation' | 'accessory';
const REST_PRESET_STORAGE_PREFIX = 'powerlog-rest-preset-sec';

const isMainLiftRole = (role: string): boolean => role === 'competition' || role === 'variation';

export const normalizeLiftRestRole = (role?: string | null): LiftRestRole => {
  if (role === 'competition') return 'competition';
  if (role === 'variation') return 'variation';
  return 'accessory';
};

export const getDefaultRestSecondsForRole = (role?: string | null): number =>
  normalizeLiftRestRole(role) === 'accessory' ? 120 : 180;

export const getSavedRestPresetForRole = (role?: string | null): number => {
  const normalized = normalizeLiftRestRole(role);
  const raw = getScopedLocalStorageItem(`${REST_PRESET_STORAGE_PREFIX}:${normalized}`);
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 15 && parsed <= 900) {
    return parsed;
  }
  return getDefaultRestSecondsForRole(normalized);
};

export const saveRestPresetForRole = (role: string | null | undefined, seconds: number): void => {
  const normalized = normalizeLiftRestRole(role);
  setScopedLocalStorageItem(`${REST_PRESET_STORAGE_PREFIX}:${normalized}`, String(Math.round(seconds)));
};

export const formatRestPresetChipLabel = (seconds: number): string => {
  if (seconds === 90) return '90s';
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
};

/**
 * Target the most recently completed set of an exercise first (the set just
 * performed & filmed), falling back to activeSetId / first incomplete set only
 * when no set in that exercise has been completed yet.
 */
export const resolveFormCheckTargetSet = (
  sets: WorkoutSet[],
  activeSetId: string | null,
): WorkoutSet | undefined => {
  if (sets.length === 0) return undefined;
  for (let i = sets.length - 1; i >= 0; i -= 1) {
    if (sets[i]?.completed) {
      return sets[i];
    }
  }
  return (
    (activeSetId ? sets.find((set) => set.id === activeSetId) : undefined) ??
    sets.find((set) => !set.completed) ??
    sets[sets.length - 1]
  );
};

/**
 * Default intra-workout load guidance applies ONLY to the immediate next
 * incomplete working set, protecting planned top-set / back-off structure.
 */
export const resolveNextGuidanceTargetSet = (sets: WorkoutSet[]): WorkoutSet | undefined =>
  sets.find((set) => !set.completed && !set.isWarmup);

export const resolveSetEquipmentMode = (
  equipment?: string | null,
): { equipment: 'barbell' | 'dumbbell' | 'bodyweight'; weightStep: number } => {
  const raw = (equipment ?? '').toLowerCase();
  if (raw === 'dumbbell') {
    return { equipment: 'dumbbell', weightStep: 2 };
  }
  if (raw === 'bodyweight') {
    return { equipment: 'bodyweight', weightStep: 2.5 };
  }
  return { equipment: 'barbell', weightStep: 2.5 };
};

const BIG_THREE_FAMILIES = new Set(['squat', 'bench', 'deadlift']);

export const isDoubleProgressionCandidate = (
  exercise: Pick<Exercise, 'role' | 'liftFamily'>,
  sets?: readonly WorkoutSet[],
): boolean => {
  if (exercise.role === 'accessory') return true;
  const family = (exercise.liftFamily ?? '').toLowerCase();
  if (!BIG_THREE_FAMILIES.has(family)) return true;
  if (exercise.role !== 'competition') {
    return Boolean(
      sets?.some(
        (s) => !s.isWarmup && (Boolean(s.plannedRepRange) || s.plannedPercent == null),
      ),
    );
  }
  return false;
};

const formatCompactKg = (weight: number): string =>
  Number.isInteger(weight) ? String(weight) : String(Math.round(weight * 10) / 10);

export const formatDoubleProgressionCue = (
  recommendation: DoubleProgressionRecommendation | null | undefined,
  isZh: boolean,
): string | null => {
  if (!recommendation || recommendation.recommendedWeight == null) return null;
  const kg = formatCompactKg(recommendation.recommendedWeight);
  switch (recommendation.action) {
    case 'add_load':
      return isZh
        ? `双进阶 · 上次打满 ${recommendation.targetRepMax} 次 → 今日建议 ${kg} kg × ${recommendation.recommendedReps} 次`
        : `Double Prog · Hit ${recommendation.targetRepMax} reps → ${kg} kg × ${recommendation.recommendedReps} today`;
    case 'add_reps':
      return isZh
        ? `双进阶 · 维持 ${kg} kg → 今日推进至 ${recommendation.recommendedReps}/${recommendation.targetRepMax} 次`
        : `Double Prog · Hold ${kg} kg → push to ${recommendation.recommendedReps}/${recommendation.targetRepMax} reps`;
    case 'reduce_load':
      return isZh
        ? `双进阶 · 建议回调至 ${kg} kg × ${recommendation.recommendedReps} 次稳住质量`
        : `Double Prog · Step back to ${kg} kg × ${recommendation.recommendedReps} for quality`;
    case 'hold':
    default:
      return null;
  }
};

interface HistoricalSetExposureRow {
  exercise_id: string;
  session_id: string;
  date: string;
  exercise_notes: string | null;
  actual_weight: number | null;
  actual_reps: number | null;
  actual_rpe: number | null;
  planned_reps: number | null;
  planned_rep_range: string | null;
  completed: number;
  is_warmup: number;
}

const formatClock = (totalSeconds: number): string => {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export function WorkoutRecordingScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const horizontalPadding = isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg;
  const theme = useThemeColors();
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = useMemo(() => (i18n.language ?? '').toLowerCase().startsWith('zh'), [i18n.language]);

  const session = useActiveWorkoutStore((state) => state.session);
  const isActive = useActiveWorkoutStore((state) => state.isActive);
  const exercises = useActiveWorkoutStore((state) => state.exercises);
  const addSet = useActiveWorkoutStore((state) => state.addSet);
  const addWarmupSets = useActiveWorkoutStore((state) => state.addWarmupSets);
  const removeExercise = useActiveWorkoutStore((state) => state.removeExercise);
  const removeSet = useActiveWorkoutStore((state) => state.removeSet);
  const updateSet = useActiveWorkoutStore((state) => state.updateSet);
  const completeSet = useActiveWorkoutStore((state) => state.completeSet);
  const completeWorkout = useActiveWorkoutStore((state) => state.completeWorkout);
  const discardWorkout = useActiveWorkoutStore((state) => state.discardWorkout);
  const patchSession = useActiveWorkoutStore((state) => state.patchSession);
  const reorderExercise = useActiveWorkoutStore((state) => state.reorderExercise);
  const setsCompleted = useActiveWorkoutStore((state) => state.getSetsCompleted());
  const setsTotal = useActiveWorkoutStore((state) => state.getSetsTotal());
  const elapsedSeconds = useTimerStore((state) => state.elapsedSeconds);
  const isRunning = useTimerStore((state) => state.isRunning);
  const resetTimer = useTimerStore((state) => state.reset);
  const restRemainingSec = useTimerStore((state) => state.restRemainingSec);
  const restMeta = useTimerStore((state) => state.restMeta);
  const startGlobalRest = useTimerStore((state) => state.startRest);
  const adjustGlobalRest = useTimerStore((state) => state.adjustRest);
  const clearGlobalRest = useTimerStore((state) => state.clearRest);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [managingSetsExerciseId, setManagingSetsExerciseId] = useState<string | null>(null);
  const [activeSetId, setActiveSetId] = useState<string | null>(null);
  const [rpeTappedSetId, setRpeTappedSetId] = useState<string | null>(null);
  const [rpePromptSetId, setRpePromptSetId] = useState<string | null>(null);
  const [restPresetsByRole, setRestPresetsByRole] = useState<Record<LiftRestRole, number>>(() => ({
    competition: getSavedRestPresetForRole('competition'),
    variation: getSavedRestPresetForRole('variation'),
    accessory: getSavedRestPresetForRole('accessory'),
  }));
  const [showSessionMenu, setShowSessionMenu] = useState(false);
  const [sessionNotesDraft, setSessionNotesDraft] = useState('');
  const [isSavingNotes, setIsSavingNotes] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [currentPhase, setCurrentPhase] = useState<CyclePhase | undefined>(undefined);
  const [painExerciseIds, setPainExerciseIds] = useState<Record<string, boolean>>({});
  const [sessionFormAnalyses, setSessionFormAnalyses] = useState<SetFormAnalysisRecord[]>([]);
  const [doubleProgExposuresByExId, setDoubleProgExposuresByExId] = useState<
    Record<string, DoubleProgressionExposure[]>
  >({});
  const [prBannerText, setPrBannerText] = useState<string | null>(null);
  const priorBestMapRef = useRef<Record<string, ExerciseBestStats>>({});
  const prTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rpePulseAnim = useRef(new Animated.Value(1)).current;
  const [programContext, setProgramContext] = useState<{
    programName: string;
    weekNumber: number;
    dayNumber: number;
    phase: string;
    title: string;
  } | null>(null);

  const [restBannerMounted, setRestBannerMounted] = useState(() => restRemainingSec !== null);
  const [restBannerVisible, setRestBannerVisible] = useState(() => restRemainingSec !== null);
  const lastRestSecRef = useRef<number>(restRemainingSec ?? 0);
  const restBannerAnim = useRef(new Animated.Value(restRemainingSec !== null ? 1 : 0)).current;

  const knownExerciseIdsRef = useRef<Set<string>>(new Set());
  const pendingWritesRef = useRef<Set<Promise<unknown>>>(new Set());
  const completingRef = useRef(false);

  const allSets = useMemo(() => exercises.flatMap((ex) => ex.sets), [exercises]);
  const workingSets = useMemo(() => allSets.filter((set) => !set.isWarmup), [allSets]);
  const workingSetsCompleted = useMemo(() => workingSets.filter((set) => set.completed).length, [workingSets]);
  const workingSetsTotal = workingSets.length;
  const liveWorkingVolume = useMemo(() => calculateTotalVolume(allSets), [allSets]);

  const displayedSetsCompleted = workingSetsTotal > 0 ? workingSetsCompleted : setsCompleted;
  const displayedSetsTotal = workingSetsTotal > 0 ? workingSetsTotal : setsTotal;
  const completionPct =
    displayedSetsTotal > 0 ? Math.round((displayedSetsCompleted / displayedSetsTotal) * 100) : 0;

  const headerTitle = programContext
    ? `W${programContext.weekNumber}D${programContext.dayNumber} · ${programContext.title || programContext.programName}`
    : t('workoutRecording.title', { defaultValue: '训练记录' });

  const programPhaseLabel = useMemo(
    () => (programContext ? getPhaseLabel(programContext.phase, isZh) : ''),
    [isZh, programContext],
  );

  const activeExercise = useMemo(
    () =>
      exercises.find((ex) => ex.sets.some((s) => s.id === activeSetId)) ??
      exercises.find((ex) => ex.sets.some((s) => !s.completed)) ??
      exercises[0] ??
      null,
    [activeSetId, exercises],
  );
  const activeLiftRole = normalizeLiftRestRole(activeExercise?.exercise.role);
  const activeRolePresetSec = restPresetsByRole[activeLiftRole];

  const reportError = (error: unknown) => {
    showAlert(t('common.error'), error instanceof Error ? error.message : String(error));
  };

  const trackWrite = (promise: Promise<unknown>): Promise<unknown> => {
    const tracked: Promise<unknown> = promise
      .catch((error: unknown) => {
        reportError(error);
      })
      .finally(() => {
        pendingWritesRef.current.delete(tracked);
      });
    pendingWritesRef.current.add(tracked);
    return tracked;
  };

  // Load active cycle phase via getCurrentCycle(db)
  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    getCurrentCycle(db)
      .then((cycle) => {
        if (!cancelled) {
          setCurrentPhase(cycle?.currentPhase);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [db]);

  // Refresh linked VBT Form Check analyses whenever active workout screen gains focus
  useFocusEffect(
    useCallback(() => {
      if (!db || !session?.id) {
        setSessionFormAnalyses([]);
        return undefined;
      }
      let cancelled = false;
      getFormAnalysesForSession(db, session.id)
        .then((records) => {
          if (!cancelled) {
            setSessionFormAnalyses(Array.isArray(records) ? records : []);
          }
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, [db, session?.id]),
  );

  const formAnalysisBySetId = useMemo(() => {
    const map = new Map<string, SetFormAnalysisRecord>();
    for (const record of sessionFormAnalyses) {
      if (record.workoutSetId) {
        map.set(record.workoutSetId, record);
      }
    }
    return map;
  }, [sessionFormAnalyses]);

  const formAnalysesByExerciseId = useMemo(() => {
    const map = new Map<string, SetFormAnalysisRecord[]>();
    for (const record of sessionFormAnalyses) {
      if (!record.exerciseId) continue;
      const list = map.get(record.exerciseId) ?? [];
      list.push(record);
      map.set(record.exerciseId, list);
    }
    return map;
  }, [sessionFormAnalyses]);

  // Initialize per-exercise pain flag state from persisted notes
  useEffect(() => {
    setPainExerciseIds((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const ex of exercises) {
        if (next[ex.id] === undefined) {
          next[ex.id] = Boolean(ex.notes?.includes('[PAIN]'));
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [exercises]);

  // Load program context when session comes from a program day
  useEffect(() => {
    if (!db || !session?.programDayId) return;
    (async () => {
      const row = await db.getFirstAsync<any>(
        `SELECT p.name as program_name, pw.week_number, pd.day_number, pw.phase, pd.title
         FROM program_days pd
         JOIN program_weeks pw ON pw.id = pd.program_week_id
         JOIN programs p ON p.id = pw.program_id
         WHERE pd.id = ?`,
        [session.programDayId],
      );
      if (row) {
        setProgramContext({
          programName: row.program_name,
          weekNumber: row.week_number,
          dayNumber: row.day_number,
          phase: row.phase,
          title: row.title,
        });
      }
    })();
  }, [db, session?.programDayId]);

  const handleBack = () => {
    triggerHapticSelection();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/' as Href);
    }
  };

  const openFormCheckForExercise = (workoutExercise: ActiveWorkoutExercise) => {
    const targetSet = resolveFormCheckTargetSet(workoutExercise.sets, activeSetId);

    const query = new URLSearchParams({
      sessionId: session?.id ?? '',
      workoutExerciseId: workoutExercise.id,
      setId: targetSet?.id ?? '',
      setNumber: String(targetSet?.setNumber ?? 1),
      exerciseId: workoutExercise.exercise.id,
      liftFamily: workoutExercise.exercise.liftFamily,
      nameEn: workoutExercise.exercise.nameEn,
      nameZh: workoutExercise.exercise.nameZh,
      weight: String(targetSet?.actualWeight ?? targetSet?.plannedWeight ?? ''),
      plannedReps: String(targetSet?.plannedReps ?? ''),
      plannedRpe: String(targetSet?.plannedRpe ?? ''),
    });

    router.push(`/form-check?${query.toString()}` as Href);
  };

  // Target countdown rest timer -------------------------------------------------
  const clearRestTimer = () => {
    triggerHapticSelection();
    clearGlobalRest();
  };

  const startRestTimerForRole = useCallback(
    (role: string | null | undefined, meta?: RestTimerReminderMeta | null) => {
      const normalized = normalizeLiftRestRole(role);
      const seconds = restPresetsByRole[normalized] ?? getSavedRestPresetForRole(normalized);
      startGlobalRest(seconds, meta);
    },
    [restPresetsByRole, startGlobalRest],
  );

  const handleSelectRestPreset = useCallback(
    (seconds: number) => {
      triggerHapticSelection();
      saveRestPresetForRole(activeLiftRole, seconds);
      setRestPresetsByRole((prev) => ({
        ...prev,
        [activeLiftRole]: seconds,
      }));
      const currentExercises = useActiveWorkoutStore.getState().exercises;
      const ordered = currentExercises.flatMap((ex) =>
        ex.sets.map((s) => ({ setId: s.id, exerciseId: ex.id, completed: s.completed })),
      );
      const nextIncomplete = ordered.find((item) => !item.completed) ?? null;
      const reminderMeta = buildRestReminderPayload({
        exercises: currentExercises,
        nextTarget: nextIncomplete
          ? { setId: nextIncomplete.setId, exerciseId: nextIncomplete.exerciseId }
          : null,
        sessionId: session?.id,
        locale: i18n.language,
      });
      startGlobalRest(seconds, reminderMeta);
    },
    [activeLiftRole, i18n.language, session?.id, startGlobalRest],
  );

  const adjustRestTimer = (deltaSec: number) => {
    triggerHapticSelection();
    adjustGlobalRest(deltaSec);
  };

  const promptMissingRpeInline = useCallback(
    (targetSetId: string) => {
      triggerHapticImpact('medium');
      setActiveSetId(targetSetId);
      setRpeTappedSetId(targetSetId);
      setRpePromptSetId(targetSetId);

      const owner = useActiveWorkoutStore
        .getState()
        .exercises.find((ex) => ex.sets.some((s) => s.id === targetSetId));
      if (owner) {
        setExpandedIds((current) => {
          if (current.has(owner.id)) return current;
          const next = new Set(current);
          next.add(owner.id);
          return next;
        });
      }

      if (!reducedMotion && !isWeb) {
        rpePulseAnim.setValue(0.97);
        Animated.spring(rpePulseAnim, {
          toValue: 1,
          friction: 5,
          tension: 120,
          useNativeDriver: true,
        }).start();
      }
    },
    [isWeb, reducedMotion, rpePulseAnim],
  );

  const isRestTimerActive = restRemainingSec !== null;
  if (restRemainingSec !== null) {
    lastRestSecRef.current = restRemainingSec;
  }

  // Web keyboard shortcut: Space toggles rest timer (when focus is not inside an editable input)
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (target) {
        const tagName = target.tagName?.toUpperCase();
        if (
          tagName === 'INPUT' ||
          tagName === 'TEXTAREA' ||
          tagName === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        triggerHapticSelection();
        const timerState = useTimerStore.getState();
        if (timerState.restRemainingSec !== null) {
          timerState.clearRest();
        } else {
          timerState.startRest(getSavedRestPresetForRole(activeLiftRole));
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeLiftRole]);

  // Smooth unfold/collapse animation for Rest Countdown pill banner
  useEffect(() => {
    let raf1: number | null = null;
    let raf2: number | null = null;
    let unmountTimer: ReturnType<typeof setTimeout> | null = null;

    if (isRestTimerActive) {
      setRestBannerMounted(true);
      if (reducedMotion) {
        setRestBannerVisible(true);
        restBannerAnim.setValue(1);
      } else if (isWeb) {
        if (typeof requestAnimationFrame === 'function') {
          raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => setRestBannerVisible(true));
          });
        } else {
          setRestBannerVisible(true);
        }
      } else {
        setRestBannerVisible(true);
        Animated.timing(restBannerAnim, {
          toValue: 1,
          duration: 380,
          easing: Easing.bezier(0.32, 0.72, 0, 1),
          useNativeDriver: true,
        }).start();
      }
    } else if (restBannerMounted) {
      setRestBannerVisible(false);
      if (reducedMotion) {
        setRestBannerMounted(false);
        restBannerAnim.setValue(0);
      } else {
        if (!isWeb) {
          Animated.timing(restBannerAnim, {
            toValue: 0,
            duration: 300,
            easing: Easing.bezier(0.32, 0.72, 0, 1),
            useNativeDriver: true,
          }).start();
        }
        unmountTimer = setTimeout(() => {
          setRestBannerMounted(false);
        }, 330);
      }
    }

    return () => {
      if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (unmountTimer !== null) clearTimeout(unmountTimer);
    };
  }, [isRestTimerActive, isWeb, reducedMotion, restBannerAnim, restBannerMounted]);

  // Auto-expand newly added exercises (and the first actionable one on load)
  useEffect(() => {
    const known = knownExerciseIdsRef.current;
    const isInitialLoad = known.size === 0;
    const incomingIds = exercises.map((exercise) => exercise.id).filter((id) => !known.has(id));
    exercises.forEach((exercise) => known.add(exercise.id));

    if (incomingIds.length === 0) return;

    setExpandedIds((current) => {
      const next = new Set(current);
      if (isInitialLoad && current.size === 0) {
        const focus = exercises.find((exercise) => exercise.sets.some((set) => !set.completed)) ?? exercises[0];
        if (focus) next.add(focus.id);
        return next;
      }
      incomingIds.forEach((id) => next.add(id));
      return next;
    });
  }, [exercises]);

  // Default activeSetId to first incomplete set across exercises, and recover if active set was removed
  useEffect(() => {
    const allSets = exercises.flatMap((ex) => ex.sets);
    if (allSets.length === 0) {
      if (activeSetId !== null) setActiveSetId(null);
      return;
    }
    const stillExists = activeSetId != null && allSets.some((s) => s.id === activeSetId);
    if (!stillExists) {
      const firstIncomplete = allSets.find((s) => !s.completed);
      setActiveSetId(firstIncomplete?.id ?? allSets[0]?.id ?? null);
    }
  }, [activeSetId, exercises]);

  const findNextIncompleteSet = useCallback(
    (justCompletedSetId: string): { setId: string; exerciseId: string } | null => {
      const ordered = exercises.flatMap((ex) =>
        ex.sets.map((s) => ({ setId: s.id, exerciseId: ex.id, completed: s.completed })),
      );
      const currentIdx = ordered.findIndex((item) => item.setId === justCompletedSetId);
      if (currentIdx >= 0) {
        for (let i = currentIdx + 1; i < ordered.length; i += 1) {
          const item = ordered[i];
          if (item && !item.completed) {
            return { setId: item.setId, exerciseId: item.exerciseId };
          }
        }
      }
      const fallback = ordered.find((item) => item.setId !== justCompletedSetId && !item.completed);
      return fallback ? { setId: fallback.setId, exerciseId: fallback.exerciseId } : null;
    },
    [exercises],
  );

  const toggleExpanded = (id: string) => {
    triggerHapticSelection();
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Atomic completion path used by <SetInput />: pending weight/reps/RPE values
  // collected by the input are handed over in one payload so completing a set
  // never races with three separate field writes (P0-3 + 4x concurrent writes fix).
  const handleCommitSetCompletion = async (
    set: WorkoutSet,
    nextCompleted: boolean,
    pendingUpdates: SetInputPendingUpdates,
    rpeRequired: boolean,
  ) => {
    if (!db) return;
    const latestSet =
      useActiveWorkoutStore
        .getState()
        .exercises.flatMap((ex) => ex.sets)
        .find((item) => item.id === set.id) ?? set;

    // Preserve the exact values coming from <SetInput /> so a `null` still clears
    // the column (never coerce `null` to `undefined`).
    const patch: Partial<WorkoutSet> = {};
    if ('actualWeight' in pendingUpdates) {
      patch.actualWeight = pendingUpdates.actualWeight as unknown as number | undefined;
    }
    if ('actualReps' in pendingUpdates) {
      patch.actualReps = pendingUpdates.actualReps as unknown as number | undefined;
    }
    if ('actualRpe' in pendingUpdates) {
      patch.actualRpe = pendingUpdates.actualRpe as unknown as number | undefined;
    }

    if (nextCompleted) {
      const effectiveRpe =
        'actualRpe' in pendingUpdates
          ? pendingUpdates.actualRpe
          : latestSet.actualRpe;
      if (rpeRequired && typeof effectiveRpe !== 'number') {
        // Persist any newly typed weight/reps even when prompting inline for missing RPE
        if (Object.keys(patch).length > 0) {
          await trackWrite(updateSet(db, set.id, patch));
        }
        promptMissingRpeInline(set.id);
        return;
      }

      setRpePromptSetId(null);
      triggerHapticImpact('light');
      await trackWrite(updateSet(db, set.id, { ...patch, completed: true }));

      const parentExercise = useActiveWorkoutStore
        .getState()
        .exercises.find((ex) => ex.sets.some((item) => item.id === set.id));

      // Live PR detection & celebration for completed non-warmup working sets
      if (!latestSet.isWarmup) {
        const finalWeight =
          'actualWeight' in pendingUpdates
            ? pendingUpdates.actualWeight
            : (latestSet.actualWeight ?? latestSet.plannedWeight);
        const finalReps =
          'actualReps' in pendingUpdates
            ? pendingUpdates.actualReps
            : (latestSet.actualReps ?? latestSet.plannedReps);
        const finalRpe =
          'actualRpe' in pendingUpdates ? pendingUpdates.actualRpe : latestSet.actualRpe;

        if (
          parentExercise &&
          typeof finalWeight === 'number' &&
          finalWeight > 0 &&
          typeof finalReps === 'number' &&
          finalReps > 0
        ) {
          const e1rm = isReliableE1rmSet(finalReps, finalRpe ?? null)
            ? Math.round(calculateE1rmRpe(finalWeight, finalReps, finalRpe ?? null) * 10) / 10
            : Math.round(calculateE1rmBrzycki(finalWeight, Math.min(finalReps, 15)) * 10) / 10;
          const prior = priorBestMapRef.current[parentExercise.exerciseId];
          if (prior && (finalWeight > prior.bestWeight || e1rm > prior.bestE1rm)) {
            const isWeightPr = finalWeight > prior.bestWeight;
            priorBestMapRef.current[parentExercise.exerciseId] = {
              bestWeight: Math.max(prior.bestWeight, finalWeight),
              bestE1rm: Math.max(prior.bestE1rm, e1rm),
            };
            triggerHapticSuccess();
            const exLabel = isZh ? parentExercise.exercise.nameZh : parentExercise.exercise.nameEn;
            setPrBannerText(
              isZh
                ? `新纪录 · ${exLabel} ${finalWeight} kg × ${finalReps}（${isWeightPr ? '负重 PR' : `预估 1RM ${e1rm} kg`}）`
                : `New PR · ${exLabel} ${finalWeight} kg × ${finalReps} (${isWeightPr ? 'Weight PR' : `e1RM ${e1rm} kg`})`,
            );
            if (prTimerRef.current) clearTimeout(prTimerRef.current);
            prTimerRef.current = setTimeout(() => setPrBannerText(null), 5000);
          }
        }
      }

      // Compute the next target first so the rest timer can carry exact next-set details.
      const nextTarget = findNextIncompleteSet(set.id);
      const reminderMeta = buildRestReminderPayload({
        exercises: useActiveWorkoutStore.getState().exercises,
        nextTarget,
        sessionId: session?.id,
        locale: i18n.language,
      });
      startRestTimerForRole(
        parentExercise?.exercise.role ?? (rpeRequired ? 'competition' : 'accessory'),
        reminderMeta,
      );

      // Automatically advance spotlight to the next incomplete set
      if (nextTarget) {
        setActiveSetId(nextTarget.setId);
        setRpeTappedSetId(null);
        setExpandedIds((current) => {
          if (current.has(nextTarget.exerciseId)) return current;
          const next = new Set(current);
          next.add(nextTarget.exerciseId);
          return next;
        });
      } else {
        setActiveSetId(null);
        setRpeTappedSetId(null);
      }
      return;
    }

    triggerHapticImpact('light');
    await trackWrite(updateSet(db, set.id, { ...patch, completed: false }));
    setActiveSetId(set.id);
  };

  const handleSetUpdate = async (
    set: WorkoutSet,
    field: string,
    value: number | null | boolean,
    rpeRequired: boolean,
  ) => {
    if (!db) {
      return;
    }

    if (field === 'completed') {
      if (value === true) {
        const latestSet =
          useActiveWorkoutStore
            .getState()
            .exercises.flatMap((ex) => ex.sets)
            .find((item) => item.id === set.id) ?? set;
        const nextRpe = latestSet.actualRpe;
        if (rpeRequired && typeof nextRpe !== 'number') {
          promptMissingRpeInline(set.id);
          return;
        }
        setRpePromptSetId(null);
        triggerHapticImpact('light');
        await trackWrite(completeSet(db, set.id));

        const parentExercise = useActiveWorkoutStore
          .getState()
          .exercises.find((ex) => ex.sets.some((item) => item.id === set.id));

        // Compute the next target first so the rest timer can carry exact next-set details.
        const nextTarget = findNextIncompleteSet(set.id);
        const reminderMeta = buildRestReminderPayload({
          exercises: useActiveWorkoutStore.getState().exercises,
          nextTarget,
          sessionId: session?.id,
          locale: i18n.language,
        });
        startRestTimerForRole(
          parentExercise?.exercise.role ?? (rpeRequired ? 'competition' : 'accessory'),
          reminderMeta,
        );

        // Automatically advance spotlight to the next incomplete set
        if (nextTarget) {
          setActiveSetId(nextTarget.setId);
          setRpeTappedSetId(null);
          setExpandedIds((current) => {
            if (current.has(nextTarget.exerciseId)) return current;
            const next = new Set(current);
            next.add(nextTarget.exerciseId);
            return next;
          });
        } else {
          setActiveSetId(null);
          setRpeTappedSetId(null);
        }
        return;
      }
      triggerHapticImpact('light');
      await trackWrite(updateSet(db, set.id, { completed: false }));
      setActiveSetId(set.id);
      return;
    }

    await trackWrite(updateSet(db, set.id, { [field as SetField]: value } as Partial<WorkoutSet>));
  };

  const handleRpeChange = async (setId: string, rpe: number) => {
    if (!db) {
      return;
    }

    triggerHapticSelection();
    setRpePromptSetId((current) => (current === setId ? null : current));
    await trackWrite(updateSet(db, setId, { actualRpe: rpe }));
  };

  const handleAddSet = async (workoutExerciseId: string) => {
    if (!db) {
      return;
    }

    triggerHapticSelection();
    await addSet(db, workoutExerciseId);
    setExpandedIds((current) => new Set(current).add(workoutExerciseId));
    const latestExercise = useActiveWorkoutStore
      .getState()
      .exercises.find((ex) => ex.id === workoutExerciseId);
    const addedSet = latestExercise?.sets[latestExercise.sets.length - 1];
    if (addedSet) {
      setActiveSetId(addedSet.id);
    }
  };

  const handleGenerateWarmup = async (workoutExercise: ActiveWorkoutExercise) => {
    if (!db) return;
    const firstWorking = workoutExercise.sets.find((s) => !s.isWarmup);
    const workingWeight =
      firstWorking?.actualWeight ?? firstWorking?.plannedWeight ?? 0;

    if (!workingWeight || workingWeight <= 20) {
      showAlert(
        isZh ? '无法生成热身组' : 'Cannot Generate Warm-up',
        isZh
          ? '请先在正式组填写目标重量（> 20 kg），再自动生成爬坡热身组。'
          : 'Enter a working weight above 20 kg first to generate warm-up sets.',
      );
      return;
    }

    const eq = (workoutExercise.exercise.equipment ?? '').toLowerCase();
    const isBarbell = !['dumbbell', 'machine', 'cable', 'bodyweight', 'band'].includes(eq);
    const ramp = generateWarmupRamp({ workingWeightKg: workingWeight, isBarbell });

    if (ramp.length === 0) {
      showAlert(
        isZh ? '无需热身组' : 'No Warm-up Needed',
        isZh ? '当前工作重量较轻，无需额外爬坡热身组。' : 'Working load is light enough without a ramp.',
      );
      return;
    }

    triggerHapticSelection();
    await trackWrite(addWarmupSets(db, workoutExercise.id, ramp));
    setExpandedIds((current) => new Set(current).add(workoutExercise.id));
  };

  // Load historical best weight & e1RM for live PR celebration
  const exerciseIdKey = useMemo(
    () => exercises.map((ex) => ex.exerciseId).sort().join(','),
    [exercises],
  );
  useEffect(() => {
    if (!db || !session?.id || !exerciseIdKey) return;
    let cancelled = false;
    const ids = exerciseIdKey.split(',').filter(Boolean);
    void getExerciseBestBeforeSession(db, ids, session.id)
      .then((map) => {
        if (!cancelled) {
          priorBestMapRef.current = { ...priorBestMapRef.current, ...map };
        }
      })
      .catch(() => undefined);

    const placeholders = ids.map(() => '?').join(', ');
    void db
      .getAllAsync<HistoricalSetExposureRow>(
        `SELECT
           we.exercise_id AS exercise_id,
           s.id AS session_id,
           s.date AS date,
           we.notes AS exercise_notes,
           ws.actual_weight AS actual_weight,
           ws.actual_reps AS actual_reps,
           ws.actual_rpe AS actual_rpe,
           ws.planned_reps AS planned_reps,
           ws.planned_rep_range AS planned_rep_range,
           ws.completed AS completed,
           ws.is_warmup AS is_warmup
         FROM workout_sets ws
         INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
         INNER JOIN workout_sessions s ON s.id = we.workout_session_id
         WHERE we.exercise_id IN (${placeholders})
           AND s.id <> ?
           AND s.ended_at IS NOT NULL
           AND ws.completed = 1
           AND ws.is_warmup = 0
         ORDER BY s.date DESC, s.started_at DESC, ws.set_number ASC`,
        [...ids, session.id],
      )
      .then((rows) => {
        if (cancelled || !Array.isArray(rows)) return;
        const groupedSessionsByEx = new Map<
          string,
          Map<string, { date: string; hasPain: boolean; sets: DoubleProgressionExposure['sets'][number][] }>
        >();

        for (const row of rows) {
          let exSessions = groupedSessionsByEx.get(row.exercise_id);
          if (!exSessions) {
            exSessions = new Map();
            groupedSessionsByEx.set(row.exercise_id, exSessions);
          }
          let bucket = exSessions.get(row.session_id);
          if (!bucket) {
            if (exSessions.size >= 3) continue;
            bucket = {
              date: row.date,
              hasPain: Boolean(row.exercise_notes?.includes('[PAIN]')),
              sets: [],
            };
            exSessions.set(row.session_id, bucket);
          }
          bucket.sets.push({
            actualWeight: row.actual_weight,
            actualReps: row.actual_reps,
            actualRpe: row.actual_rpe,
            plannedReps: row.planned_reps,
            plannedRepRange: row.planned_rep_range,
            completed: Boolean(row.completed),
            isWarmup: Boolean(row.is_warmup),
          });
        }

        const nextMap: Record<string, DoubleProgressionExposure[]> = {};
        groupedSessionsByEx.forEach((sessionBuckets, exId) => {
          nextMap[exId] = Array.from(sessionBuckets.values());
        });
        setDoubleProgExposuresByExId(nextMap);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [db, session?.id, exerciseIdKey]);

  useEffect(
    () => () => {
      if (prTimerRef.current) clearTimeout(prTimerRef.current);
    },
    [],
  );

  const handleRemoveExercise = (workoutExerciseId: string) => {
    if (!db) return;

    confirmAction(
      t('workout.removeExercise'),
      t('workoutRecording.confirmRemoveExercise', '确定要从本次训练中移除该动作及其所有组记录吗？'),
      async () => {
        try {
          await removeExercise(db, workoutExerciseId);
          setExpandedIds((current) => {
            const next = new Set(current);
            next.delete(workoutExerciseId);
            return next;
          });
          setManagingSetsExerciseId((current) => (current === workoutExerciseId ? null : current));
        } catch (error) {
          reportError(error);
        }
      },
    );
  };

  const handleRemoveSet = (workoutExerciseId: string, setId: string) => {
    if (!db) return;

    confirmAction(
      t('workout.removeSet', 'Remove Set'),
      t('workoutRecording.confirmRemoveSet', 'Remove this set from the workout?'),
      async () => {
        try {
          await removeSet(db, workoutExerciseId, setId);
        } catch (error) {
          reportError(error);
        }
      },
    );
  };

  const updateExerciseOrderIndex = async (dbInstance: any, exerciseId: string, newOrderIndex: number) => {
    await dbInstance.runAsync('UPDATE workout_exercises SET order_index = ? WHERE id = ?', [newOrderIndex, exerciseId]);
  };

  const handleMoveExercise = async (index: number, direction: 'up' | 'down') => {
    if (!db) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= exercises.length) return;
    const currentExercise = exercises[index];
    const targetExercise = exercises[targetIndex];
    reorderExercise(index, targetIndex, db);
    await updateExerciseOrderIndex(db, currentExercise.id, targetIndex);
    await updateExerciseOrderIndex(db, targetExercise.id, index);
  };

  const handleTogglePain = (workoutExerciseId: string) => {
    triggerHapticSelection();
    const target = exercises.find((ex) => ex.id === workoutExerciseId);
    const currentFlag = Boolean(painExerciseIds[workoutExerciseId]);
    const nextFlag = !currentFlag;

    setPainExerciseIds((prev) => ({ ...prev, [workoutExerciseId]: nextFlag }));

    const currentNotes = target?.notes ?? '';
    const nextNotes = nextFlag
      ? currentNotes.includes('[PAIN]')
        ? currentNotes
        : currentNotes.trim()
          ? `${currentNotes.trim()} [PAIN]`
          : '[PAIN]'
      : currentNotes.replace(/\s*\[PAIN\]\s*/g, ' ').trim() || undefined;

    useActiveWorkoutStore.setState((state) => ({
      exercises: state.exercises.map((ex) =>
        ex.id === workoutExerciseId ? { ...ex, notes: nextNotes } : ex,
      ),
    }));

    if (db) {
      void trackWrite(updateWorkoutExercise(db, workoutExerciseId, { notes: nextNotes }));
    }
  };

  const handleOpenSessionMenu = () => {
    triggerHapticSelection();
    setSessionNotesDraft(session?.notes ?? '');
    setShowSessionMenu(true);
  };

  const handleSaveSessionNotes = async () => {
    if (!db || !session || isSavingNotes) return;
    setIsSavingNotes(true);
    try {
      const trimmed = sessionNotesDraft.trim();
      await updateWorkoutSession(db, session.id, { notes: trimmed || undefined });
      patchSession({ notes: trimmed || undefined });
      triggerHapticSuccess();
      setShowSessionMenu(false);
    } catch (error) {
      reportError(error);
    } finally {
      setIsSavingNotes(false);
    }
  };

  const handleDiscardWorkout = () => {
    if (!db || isDiscarding) return;
    confirmAction(
      isZh ? '放弃本次训练' : 'Discard Workout',
      isZh
        ? '确定要放弃本次未完成的训练并清空组记录吗？此操作不可撤销。'
        : 'Discard this active workout and clear its logged sets? This cannot be undone.',
      async () => {
        if (!db) return;
        setIsDiscarding(true);
        try {
          await Promise.allSettled(Array.from(pendingWritesRef.current));
          await discardWorkout(db);
          setShowSessionMenu(false);
          router.replace('/(tabs)' as Href);
        } catch (error) {
          reportError(error);
        } finally {
          setIsDiscarding(false);
        }
      },
      {
        confirmText: isZh ? '确认放弃' : 'Discard',
        cancelText: t('common.cancel', { defaultValue: isZh ? '取消' : 'Cancel' }),
        destructive: true,
      },
    );
  };

  const handleCompleteWorkout = async () => {
    if (!db || !session || completingRef.current) {
      return;
    }

    for (const exercise of exercises) {
      if (!isMainLiftRole(exercise.exercise.role)) continue;
      const missingSet = exercise.sets.find(
        (set) => set.completed && typeof set.actualRpe !== 'number',
      );
      if (missingSet) {
        promptMissingRpeInline(missingSet.id);
        return;
      }
    }

    completingRef.current = true;
    setIsCompleting(true);
    try {
      await Promise.allSettled(Array.from(pendingWritesRef.current));
      await completeWorkout(db);
      const allSetsNow = useActiveWorkoutStore.getState().exercises.flatMap((ex) => ex.sets);
      const workingVolume = calculateTotalVolume(allSetsNow);
      const workingCompletionRate = calculateCompletionRate(allSetsNow);
      await updateWorkoutSession(db, session.id, {
        totalVolume: workingVolume,
        completionRate: workingCompletionRate,
      });
      useActiveWorkoutStore.setState((state) =>
        state.session
          ? {
              session: {
                ...state.session,
                totalVolume: workingVolume,
                completionRate: workingCompletionRate,
              },
            }
          : state,
      );
      void uploadCompletedWorkoutSnapshot().catch(() => undefined);
      void triggerAutoSheetsBackupAfterWorkout(db).catch(() => undefined);
      resetTimer();
      router.push(`/workout/${session.id}/summary` as Href);
    } catch (error) {
      reportError(error);
    } finally {
      completingRef.current = false;
      setIsCompleting(false);
    }
  };

  const displayedRestSec = restRemainingSec ?? lastRestSecRef.current;
  const restDoneSummary = restMeta?.nextSetSummary?.trim() ?? '';

  const webRestWrapStyle: ViewStyle | undefined = isWeb
    ? ({
        maxHeight: restBannerVisible ? 88 : 0,
        opacity: restBannerVisible ? 1 : 0,
        marginTop: restBannerVisible ? spacing.sm : 0,
        transform: restBannerVisible ? 'translate3d(0, 0, 0)' : 'translate3d(0, -6px, 0)',
        overflow: 'hidden',
        transition: reducedMotion
          ? 'none'
          : `max-height 380ms ${MOTION_EASE.smooth}, opacity 300ms ${MOTION_EASE.smooth}, transform 360ms ${MOTION_EASE.smooth}, margin-top 360ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const restPillContent =
    displayedRestSec > 0 ? (
      <View style={styles.restPill}>
        <Text numberOfLines={1} style={styles.restText}>
          {`${isZh ? '休息' : 'Rest'} ${formatClock(displayedRestSec)}`}
        </Text>
        <View style={styles.restActions}>
          <Pressable
            onPress={() => adjustRestTimer(-15)}
            style={({ pressed }) => [styles.restChip, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>-15s</Text>
          </Pressable>
          <Pressable
            onPress={() => adjustRestTimer(30)}
            style={({ pressed }) => [styles.restChip, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>+30s</Text>
          </Pressable>
          <Pressable
            onPress={clearRestTimer}
            style={({ pressed }) => [styles.restChip, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>{isZh ? '跳过' : 'Skip'}</Text>
          </Pressable>
        </View>
      </View>
    ) : (
      <View style={styles.restDonePill}>
        <Text numberOfLines={1} style={[styles.restDoneText, { flex: 1 }]}>
          {restDoneSummary.length > 0
            ? restDoneSummary
            : isZh
              ? '休息结束 · 准备下一组'
              : 'Rest done · Ready for next set'}
        </Text>
        <Pressable
          onPress={clearRestTimer}
          style={({ pressed }) => [styles.restDoneChip, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Text style={styles.restDoneChipText}>{isZh ? '关闭' : 'Close'}</Text>
        </Pressable>
      </View>
    );

  return (
    <ScreenTransition variant="modal">
      <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
        {/* Sticky cockpit header */}
        <View style={[styles.header, { paddingTop: insets.top, paddingHorizontal: horizontalPadding }]}>
          <View style={[styles.headerInner, isWideLayout && styles.centeredContainer]}>
            <View style={styles.headerTopRow}>
              <Pressable
                onPress={handleBack}
                style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={t('common.back')}
              >
                <Text style={styles.backBtnText}>{`‹ ${t('common.back')}`}</Text>
              </Pressable>

              <View style={styles.headerCenter}>
                <Text numberOfLines={1} style={styles.headerTitle}>
                  {headerTitle}
                </Text>
                {programContext ? (
                  <View testID="workout-program-context" style={styles.programContextPill}>
                    <Text numberOfLines={1} style={styles.programContextSubtitle}>
                      {`${programContext.programName} · ${programPhaseLabel}${session?.date ? ` · ${session.date}` : ''}`}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View style={styles.headerRightActions}>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    setShowPicker(true);
                  }}
                  style={({ pressed }) => [styles.addExerciseBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={t('workout.addExercise')}
                >
                  <Text style={styles.addExerciseBtnText}>{isZh ? '+ 动作' : '+ Exercise'}</Text>
                </Pressable>

                <Pressable
                  testID="workout-session-menu-btn"
                  onPress={handleOpenSessionMenu}
                  style={({ pressed }) => [styles.sessionMenuBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '训练选项' : 'Session options'}
                >
                  <Svg width={18} height={18} viewBox="0 0 22 22" fill="none">
                    <Circle cx={5.5} cy={11} r={1.6} fill={theme.textSecondary} />
                    <Circle cx={11} cy={11} r={1.6} fill={theme.textSecondary} />
                    <Circle cx={16.5} cy={11} r={1.6} fill={theme.textSecondary} />
                  </Svg>
                </Pressable>
              </View>
            </View>

            {/* A3 ProgressRing + Set Count Readout (left) + TimerPill (right) */}
            <View style={styles.cockpitRow}>
              <View style={styles.cockpitProgressLeft}>
                <ProgressRing
                  progress={completionPct / 100}
                  size={44}
                  strokeWidth={4.5}
                  color={theme.primary}
                  trackColor={theme.surfaceMuted}
                >
                  <Text style={styles.ringPercentText}>{`${completionPct}%`}</Text>
                </ProgressRing>
                <View style={styles.cockpitMeta}>
                  <Text style={styles.setCountBold}>
                    {isZh
                      ? `${displayedSetsCompleted}/${displayedSetsTotal} 组`
                      : `${displayedSetsCompleted}/${displayedSetsTotal} sets`}
                  </Text>
                  <Text style={styles.completionSub}>
                    {isZh
                      ? `已完成 ${completionPct}% · ${Math.round(liveWorkingVolume).toLocaleString()} kg`
                      : `${completionPct}% · ${Math.round(liveWorkingVolume).toLocaleString()} kg`}
                  </Text>
                </View>
              </View>

              <TimerPill elapsedSeconds={elapsedSeconds} isRunning={isRunning} />
            </View>

            {/* Per-role remembered rest timer presets (90s · 2m · 3m · 5m) */}
            <View style={styles.restPresetRow} testID="workout-rest-preset-bar">
              <View style={styles.restPresetLabelWrap}>
                <NavIcon name="timer" size={14} color={theme.textTertiary} strokeWidth={1.75} />
                <Text style={styles.restPresetRoleLabel} numberOfLines={1}>
                  {`${getExerciseRoleLabel(activeLiftRole, isZh, { short: true })}${isZh ? '休息' : ' Rest'}`}
                </Text>
              </View>
              <View style={styles.restPresetChips}>
                {REST_PRESET_SECONDS.map((sec) => {
                  const isSelected = activeRolePresetSec === sec;
                  return (
                    <Pressable
                      key={sec}
                      testID={`rest-preset-${sec}`}
                      onPress={() => handleSelectRestPreset(sec)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      style={({ pressed }) => [
                        styles.restPresetChip,
                        isSelected && styles.restPresetChipActive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.restPresetChipText,
                          isSelected && styles.restPresetChipTextActive,
                        ]}
                      >
                        {formatRestPresetChipLabel(sec)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {prBannerText ? (
              <Pressable
                onPress={() => setPrBannerText(null)}
                style={styles.prBanner}
                accessibilityRole="alert"
              >
                <NavIcon name="achievements" size={16} color={theme.warning} strokeWidth={1.75} />
                <Text style={styles.prBannerText}>{prBannerText}</Text>
              </Pressable>
            ) : null}

            {/* Smooth animated Rest Countdown banner */}
            {restBannerMounted ? (
              isWeb ? (
                <View style={webRestWrapStyle}>{restPillContent}</View>
              ) : (
                <Animated.View
                  style={{
                    marginTop: 6,
                    opacity: restBannerAnim,
                    transform: [
                      {
                        translateY: restBannerAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [-6, 0],
                        }),
                      },
                    ],
                  }}
                >
                  {restPillContent}
                </Animated.View>
              )
            ) : null}
          </View>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            {
              paddingHorizontal: horizontalPadding,
              paddingBottom: spacing.xxxl + spacing.xxl + insets.bottom,
            },
            isWideLayout && styles.centeredContainer,
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {exercises.length === 0 ? (
            <Card variant="outlined" style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>{t('workout.buildTheSession')}</Text>
              <Text style={styles.emptyCopy}>{t('workoutRecording.emptyStateHint')}</Text>
              <View style={isWideLayout ? styles.emptyCtaWrap : undefined}>
                <Button title={t('workout.addExercise')} onPress={() => setShowPicker(true)} variant="secondary" disabled={!db} fullWidth />
              </View>
            </Card>
          ) : (
            exercises.map((workoutExercise, index) => {
              const completedSets = workoutExercise.sets.filter((set) => set.completed);
              const completed = completedSets.length;
              const rpeRequired = isMainLiftRole(workoutExercise.exercise.role);
              const hasPain = Boolean(painExerciseIds[workoutExercise.id]);

              // Resolve latest linked VBT / technique analysis for this exercise's completed working sets
              let latestLinkedAnalysis: SetFormAnalysisRecord | null = null;
              for (let sIdx = workoutExercise.sets.length - 1; sIdx >= 0; sIdx -= 1) {
                const candidateSet = workoutExercise.sets[sIdx];
                if (!candidateSet || !candidateSet.completed || candidateSet.isWarmup) continue;
                const matched = formAnalysisBySetId.get(candidateSet.id);
                if (matched) {
                  latestLinkedAnalysis = matched;
                  break;
                }
              }
              if (!latestLinkedAnalysis) {
                const byEx = formAnalysesByExerciseId.get(workoutExercise.exerciseId);
                if (byEx && byEx.length > 0) {
                  latestLinkedAnalysis = byEx[byEx.length - 1] ?? null;
                }
              }
              const performanceEvidence = buildSetPerformanceEvidence(latestLinkedAnalysis);

              const guidance = getSetLoadGuidance(workoutExercise.sets, {
                exerciseRole: workoutExercise.exercise.role,
                exerciseCategory: workoutExercise.exercise.category,
                equipment: workoutExercise.exercise.equipment,
                currentPhase,
                hasPain,
                performanceEvidence,
              });
              const suggestedNextWeight = computeNextSetSuggestedWeight(
                workoutExercise.sets,
                guidance,
                workoutExercise.exercise.equipment,
                workoutExercise.exercise.muscleGroups,
              );
              const firstWorkingSet = workoutExercise.sets.find((s) => !s.isWarmup);
              const doubleProgExposures =
                doubleProgExposuresByExId[workoutExercise.exerciseId] ?? [];
              const latestHistoricalRange =
                doubleProgExposures[0]?.sets.find((s) => Boolean(s.plannedRepRange))
                  ?.plannedRepRange ?? undefined;
              const doubleProgRec =
                doubleProgExposures.length > 0 &&
                isDoubleProgressionCandidate(workoutExercise.exercise, workoutExercise.sets)
                  ? computeDoubleProgression({
                      exposures: doubleProgExposures,
                      targetRepRange: firstWorkingSet?.plannedRepRange ?? latestHistoricalRange,
                      targetReps: firstWorkingSet?.plannedReps,
                      targetRpe: firstWorkingSet?.plannedRpe,
                      equipment: workoutExercise.exercise.equipment,
                      muscleGroups: workoutExercise.exercise.muscleGroups,
                      currentPhase,
                      hasPain,
                    })
                  : null;
              const doubleProgCue = formatDoubleProgressionCue(doubleProgRec, isZh);
              const nextGuidanceSet = resolveNextGuidanceTargetSet(workoutExercise.sets);
              const eqMode = resolveSetEquipmentMode(workoutExercise.exercise.equipment);
              const blacklistMatch = matchBlacklistedExercise(workoutExercise.exercise);
              const isManaging = managingSetsExerciseId === workoutExercise.id;
              const allCompletedHaveRpe = completed > 0 && completedSets.every((set) => set.actualRpe != null);
              const roleLabel = getExerciseRoleLabel(workoutExercise.exercise.role, isZh);

              let plannedSummary: string;
              let plannedStatusTone: 'default' | 'warning' | 'success';
              if (rpeRequired) {
                if (allCompletedHaveRpe && completed === workoutExercise.sets.length) {
                  plannedSummary = isZh ? `${roleLabel} · RPE 已填写` : `${roleLabel} · RPE filled`;
                  plannedStatusTone = 'success';
                } else if (allCompletedHaveRpe) {
                  plannedSummary = isZh ? `${roleLabel} · 已记录 RPE` : `${roleLabel} · RPE logged`;
                  plannedStatusTone = 'success';
                } else {
                  plannedSummary = `${roleLabel} · ${t('workout.rpeRequired')}`;
                  plannedStatusTone = 'warning';
                }
              } else {
                plannedSummary = roleLabel || t('workout.accessoryWork');
                plannedStatusTone = 'default';
              }

              const hasWarmupSets = workoutExercise.sets.some((s) => s.isWarmup);
              const firstWorkingLoad =
                workoutExercise.sets.find((s) => !s.isWarmup)?.actualWeight ??
                workoutExercise.sets.find((s) => !s.isWarmup)?.plannedWeight ??
                0;

              const menuActions: ExerciseCardMenuAction[] = [
                {
                  id: 'generate-warmup',
                  icon: '↗',
                  label: isZh ? '生成热身爬坡组' : 'Generate Warm-up Ramp',
                  onPress: () => void handleGenerateWarmup(workoutExercise),
                },
                ...(isWeb
                  ? [
                      {
                        id: 'form-check',
                        icon: '◎',
                        label: t('formCheck.menuAction', {
                          defaultValue: isZh ? '动作分析' : 'Form Check',
                        }),
                        onPress: () => openFormCheckForExercise(workoutExercise),
                      },
                    ]
                  : []),
                {
                  id: 'manage-sets',
                  icon: '≡',
                  label: isManaging
                    ? isZh
                      ? '完成管理'
                      : 'Done managing'
                    : isZh
                      ? '管理组'
                      : 'Manage sets',
                  onPress: () => {
                    triggerHapticSelection();
                    setExpandedIds((current) => new Set(current).add(workoutExercise.id));
                    setManagingSetsExerciseId(isManaging ? null : workoutExercise.id);
                  },
                },
                ...(exercises.length > 1
                  ? [
                      {
                        id: 'move-up',
                        icon: '↑',
                        label: isZh ? '上移动作' : 'Move up',
                        disabled: index === 0,
                        onPress: () => {
                          triggerHapticSelection();
                          void handleMoveExercise(index, 'up');
                        },
                      },
                      {
                        id: 'move-down',
                        icon: '↓',
                        label: isZh ? '下移动作' : 'Move down',
                        disabled: index === exercises.length - 1,
                        onPress: () => {
                          triggerHapticSelection();
                          void handleMoveExercise(index, 'down');
                        },
                      },
                    ]
                  : []),
                {
                  id: 'remove',
                  icon: '×',
                  label: isZh ? '移除动作' : t('workout.removeExercise'),
                  destructive: true,
                  onPress: () => {
                    triggerHapticSelection();
                    handleRemoveExercise(workoutExercise.id);
                  },
                },
              ];

              const painLabel = hasPain
                ? t('workout.painFlagged', { defaultValue: isZh ? '已标不适' : 'Pain Flagged' })
                : t('workout.flagPain', { defaultValue: isZh ? '不适标记' : 'Flag Pain' });

              return (
                <ExerciseCard
                  key={workoutExercise.id}
                  exerciseNameEn={workoutExercise.exercise.nameEn}
                  exerciseNameZh={workoutExercise.exercise.nameZh}
                  liftFamily={workoutExercise.exercise.liftFamily}
                  category={workoutExercise.exercise.category}
                  muscleGroups={workoutExercise.exercise.muscleGroups}
                  plannedSummary={plannedSummary}
                  plannedStatusTone={plannedStatusTone}
                  progress={`${completed}/${workoutExercise.sets.length}`}
                  isExpanded={expandedIds.has(workoutExercise.id)}
                  onToggle={() => toggleExpanded(workoutExercise.id)}
                  headerAction={
                    <View style={styles.headerActionRow}>
                      {isWeb ? (
                        <Pressable
                          testID={`vbt-btn-${workoutExercise.id}`}
                          onPress={(event) => {
                            event?.stopPropagation?.();
                            triggerHapticSelection();
                            openFormCheckForExercise(workoutExercise);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={isZh ? 'VBT 测速' : 'VBT Form Check'}
                          style={({ pressed }) => [styles.vbtPill, pressed && styles.pressed]}
                        >
                          <NavIcon name="form-check" size={14} color={theme.primary} strokeWidth={1.75} />
                          <Text style={styles.vbtPillText}>
                            {isZh ? '测速' : 'VBT'}
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        testID={`pain-toggle-${workoutExercise.id}`}
                        onPress={(event) => {
                          event?.stopPropagation?.();
                          handleTogglePain(workoutExercise.id);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: hasPain }}
                        accessibilityLabel={painLabel}
                        style={({ pressed }) => [
                          styles.painPill,
                          hasPain && styles.painPillActive,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.painPillText, hasPain && styles.painPillTextActive]}>
                          {painLabel}
                        </Text>
                      </Pressable>
                    </View>
                  }
                  menuActions={menuActions}
                >
                  {isManaging ? (
                    <View style={styles.managingBanner}>
                      <Text style={styles.managingText}>
                        {isZh ? '管理组模式 · 点击下方按钮移除组' : 'Managing sets · Tap delete on any set'}
                      </Text>
                      <Pressable
                        onPress={() => {
                          triggerHapticSelection();
                          setManagingSetsExerciseId(null);
                        }}
                        style={({ pressed }) => [styles.managingDoneBtn, pressed && styles.pressed]}
                        accessibilityRole="button"
                      >
                        <Text style={styles.managingDoneText}>{isZh ? '完成' : 'Done'}</Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {blacklistMatch.isBlacklisted ? (
                    <View style={styles.blacklistBanner} testID={`blacklist-banner-${workoutExercise.id}`}>
                      <Text style={styles.blacklistTitle}>
                        {t('workout.blacklistWarning', {
                          rule: blacklistMatch.matchedRule ?? '',
                          defaultValue: isZh
                            ? `禁用动作提醒（匹配：${blacklistMatch.matchedRule ?? ''}）`
                            : `Restricted exercise (matched: ${blacklistMatch.matchedRule ?? ''})`,
                        })}
                      </Text>
                      {blacklistMatch.suggestedWhitelist.length > 0 ? (
                        <Text style={styles.blacklistHint}>
                          {t('workout.blacklistWhitelistHint', {
                            alternatives: blacklistMatch.suggestedWhitelist.join(isZh ? '、' : ', '),
                            defaultValue: isZh
                              ? `建议替代：${blacklistMatch.suggestedWhitelist.join('、')}`
                              : `Suggested alternatives: ${blacklistMatch.suggestedWhitelist.join(', ')}`,
                          })}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}

                  {typeof workoutExercise.notes === 'string' && workoutExercise.notes.trim().length > 0 ? (
                    <View style={styles.progressionNoteBanner}>
                      <Text style={styles.progressionNoteText}>{workoutExercise.notes}</Text>
                    </View>
                  ) : null}

                  {guidance ? (
                    <View style={styles.guidanceBox}>
                      <Text style={[styles.guidanceTitle, guidance.severity === 'alert' && styles.guidanceAlert]}>
                        {guidance.title}
                      </Text>
                      <Text style={styles.guidanceText}>{guidance.message}</Text>
                      {suggestedNextWeight != null && nextGuidanceSet && db ? (
                        <Pressable
                          testID={`apply-guidance-${workoutExercise.id}`}
                          accessibilityRole="button"
                          onPress={() => {
                            triggerHapticSelection();
                            if (!db) return;
                            void trackWrite(
                              updateSet(db, nextGuidanceSet.id, {
                                actualWeight: suggestedNextWeight,
                                plannedWeight: nextGuidanceSet.plannedWeight ?? suggestedNextWeight,
                              }),
                            );
                          }}
                          style={({ pressed }) => [styles.guidanceApplyBtn, pressed && styles.pressed]}
                        >
                          <Text style={styles.guidanceApplyBtnText}>
                            {isZh
                              ? `应用 ${suggestedNextWeight} kg 到下一组（第 ${nextGuidanceSet.setNumber} 组）`
                              : `Apply ${suggestedNextWeight} kg to next set (Set ${nextGuidanceSet.setNumber})`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}

                  {doubleProgCue && doubleProgRec ? (
                    <View
                      style={styles.doubleProgressionRow}
                      testID={`double-progression-cue-${workoutExercise.id}`}
                    >
                      <View
                        style={[
                          styles.doubleProgressionDot,
                          {
                            backgroundColor:
                              doubleProgRec.action === 'add_load'
                                ? theme.success
                                : doubleProgRec.action === 'reduce_load'
                                  ? theme.warning
                                  : theme.primary,
                          },
                        ]}
                      />
                      <Text style={styles.doubleProgressionText} numberOfLines={1}>
                        {doubleProgCue}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.columnHeaderRow}>
                    <Text style={[styles.columnHeaderText, styles.colSetNum]}>{isZh ? '组' : 'SET'}</Text>
                    <Text style={[styles.columnHeaderText, styles.colWeight]}>{isZh ? '重量(kg)' : 'WEIGHT (KG)'}</Text>
                    <Text style={[styles.columnHeaderText, styles.colReps]}>{isZh ? '次数' : 'REPS'}</Text>
                    <Text style={[styles.columnHeaderText, styles.colRpe]}>RPE</Text>
                    <Text style={[styles.columnHeaderText, styles.colDone]}>{isZh ? '完成' : 'DONE'}</Text>
                  </View>

                  {workoutExercise.sets.map((set) => {
                    const isSpotlight = activeSetId === set.id;
                    const isRpePrompted = rpePromptSetId === set.id && set.actualRpe == null;
                    const showInlineRpe = isSpotlight && (rpeRequired || rpeTappedSetId === set.id || isRpePrompted);

                    return (
                      <View key={set.id} style={styles.setBlock}>
                        <SetInput
                          setNumber={set.setNumber}
                          setLabel={set.setLabel}
                          plannedWeight={set.plannedWeight}
                          plannedReps={set.plannedReps}
                          plannedRepRange={set.plannedRepRange}
                          plannedRpe={set.plannedRpe}
                          plannedPercent={set.plannedPercent}
                          plannedNotes={set.notes}
                          actualWeight={set.actualWeight ?? null}
                          actualReps={set.actualReps ?? null}
                          actualRpe={set.actualRpe ?? null}
                          completed={set.completed}
                          isWarmup={set.isWarmup}
                          rpeRequired={rpeRequired}
                          isSpotlight={isSpotlight}
                          equipment={eqMode.equipment}
                          weightStep={eqMode.weightStep}
                          repStep={1}
                          showQuickSteppers={isSpotlight && !set.completed}
                          showPlateVisualizerToggle={
                            isSpotlight && !set.completed && eqMode.equipment !== 'bodyweight'
                          }
                          onFocusSet={() => {
                            if (activeSetId !== set.id) {
                              triggerHapticSelection();
                            }
                            setActiveSetId(set.id);
                          }}
                          onFocusRpe={() => {
                            triggerHapticSelection();
                            setActiveSetId(set.id);
                            setRpeTappedSetId(set.id);
                          }}
                          spotlightFooter={
                            showInlineRpe ? (
                              <Animated.View
                                testID={isRpePrompted ? `rpe-inline-prompt-${set.id}` : undefined}
                                style={[
                                  isRpePrompted && styles.rpeInlinePromptBox,
                                  isRpePrompted && !isWeb && { transform: [{ scale: rpePulseAnim }] },
                                ]}
                              >
                                {isRpePrompted ? (
                                  <Text style={styles.rpeInlinePromptText}>
                                    {isZh
                                      ? '请先点选本组 RPE 后再勾选完成'
                                      : 'Select RPE below to complete this main-lift set'}
                                  </Text>
                                ) : null}
                                <RpeSelector
                                  value={set.actualRpe ?? null}
                                  required={rpeRequired}
                                  onChange={(rpe) => void handleRpeChange(set.id, rpe)}
                                />
                              </Animated.View>
                            ) : undefined
                          }
                          onUpdate={(field, value) => void handleSetUpdate(set, field, value, rpeRequired)}
                          onCommitCompletion={(nextCompleted, pendingUpdates) =>
                            void handleCommitSetCompletion(set, nextCompleted, pendingUpdates, rpeRequired)
                          }
                        />

                        {isManaging ? (
                          <Pressable
                            onPress={() => void handleRemoveSet(workoutExercise.id, set.id)}
                            style={({ pressed }) => [styles.deleteSetBtn, pressed && styles.pressed]}
                            accessibilityRole="button"
                            accessibilityLabel={t('workoutRecording.deleteSet', { number: set.setNumber })}
                          >
                            <Text style={styles.deleteSetText}>{isZh ? '删除此组' : 'Delete set'}</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}

                  <View style={styles.addSetWrap}>
                    {!hasWarmupSets && firstWorkingLoad > 20 ? (
                      <Button
                        title={isZh ? '生成热身组' : 'Warm-up Ramp'}
                        onPress={() => void handleGenerateWarmup(workoutExercise)}
                        variant="ghost"
                        size="sm"
                        disabled={!db}
                        fullWidth
                      />
                    ) : null}
                    <Button
                      title={t('workout.addSet')}
                      onPress={() => void handleAddSet(workoutExercise.id)}
                      variant="secondary"
                      size="md"
                      disabled={!db}
                      fullWidth
                    />
                  </View>
                </ExerciseCard>
              );
            })
          )}
        </ScrollView>

        {/* Sticky bottom Slide-to-Complete bar */}
        <View
          style={[
            styles.footerBar,
            {
              paddingHorizontal: horizontalPadding,
              paddingBottom: Math.max(insets.bottom, spacing.md),
            },
          ]}
        >
          <View style={isWideLayout ? styles.footerInnerWide : undefined}>
            <SlideActionPill
              testID="complete-workout-btn"
              label={isZh ? '向右滑动完成训练 ››' : 'Slide to complete workout ››'}
              confirmLabel={isZh ? '正在保存并结算…' : 'Completing workout…'}
              onConfirm={handleCompleteWorkout}
              loading={isCompleting}
              disabled={!db || !session || setsTotal === 0}
            />
          </View>
        </View>

        <ExercisePickerModal
          visible={showPicker}
          onSelect={() => setShowPicker(false)}
          onClose={() => setShowPicker(false)}
        />

        <AnimatedSheet
          visible={showSessionMenu}
          onClose={() => setShowSessionMenu(false)}
          testID="workout-session-menu-sheet"
        >
          <SheetHeader
            title={isZh ? '本次训练选项' : 'Session Options'}
            subtitle={session?.date}
            onClose={() => setShowSessionMenu(false)}
            showDivider
            testID="workout-session-menu-header"
          />
          <View style={[styles.sessionSheetBody, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
            <View style={styles.sessionNotesSection}>
              <Text style={styles.sessionSectionLabel}>
                {isZh ? '训练备注' : 'Session Notes'}
              </Text>
              <TextInput
                testID="workout-session-notes-input"
                value={sessionNotesDraft}
                onChangeText={setSessionNotesDraft}
                placeholder={
                  isZh
                    ? '记录睡眠、体感、装备或今日训练重点…'
                    : 'Log readiness, sleep, gear, or session cues…'
                }
                placeholderTextColor={theme.textTertiary}
                multiline
                textAlignVertical="top"
                style={styles.sessionNotesInput}
              />
              <Button
                testID="save-session-notes-btn"
                title={isZh ? '保存训练备注' : 'Save Session Notes'}
                onPress={() => void handleSaveSessionNotes()}
                loading={isSavingNotes}
                disabled={!db || !session || isSavingNotes}
                fullWidth
              />
            </View>

            <View style={styles.sessionDangerSection}>
              <Button
                testID="discard-workout-btn"
                title={isZh ? '放弃本次训练' : 'Discard Workout'}
                variant="dangerSoft"
                onPress={handleDiscardWorkout}
                loading={isDiscarding}
                disabled={!db || isDiscarding}
                fullWidth
              />
            </View>
          </View>
        </AnimatedSheet>
      </SafeAreaView>
    </ScreenTransition>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) => {
  const tones = theme as typeof theme & { success?: string; successSoft?: string };
  const successText = tones.success ?? theme.primary;
  const successBg = tones.successSoft ?? theme.primarySoft;

  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: theme.background },
    scroll: { flex: 1 },
    centeredContainer: {
      maxWidth: 860,
      width: '100%',
      alignSelf: 'center',
    },
    header: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
      backgroundColor: theme.background,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    headerInner: {
      gap: spacing.sm,
    },
    headerTopRow: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    backBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingRight: spacing.sm },
    backBtnText: { ...typography.callout, color: theme.primary, fontWeight: '600' },
    headerCenter: {
      flex: 1,
      minWidth: 0,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    headerTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      textAlign: 'center',
      maxWidth: '100%',
    },
    programContextPill: {
      maxWidth: '100%',
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
    },
    programContextSubtitle: {
      ...typography.caption,
      fontSize: 12,
      lineHeight: 16,
      color: theme.textSecondary,
      fontWeight: '500',
      textAlign: 'center',
    },
    headerRightActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexShrink: 0,
    },
    addExerciseBtn: {
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addExerciseBtnText: { ...typography.footnote, color: theme.primary, fontWeight: '600' },
    sessionMenuBtn: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cockpitRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    cockpitProgressLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      flex: 1,
      minWidth: 0,
    },
    ringPercentText: {
      fontSize: 11,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    cockpitMeta: {
      gap: 1,
      minWidth: 0,
    },
    setCountBold: {
      ...typography.headline,
      fontSize: 16,
      lineHeight: 20,
      color: theme.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    completionSub: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
    },
    restPresetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    restPresetLabelWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 1,
    },
    restPresetRoleLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    restPresetChips: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 0,
    },
    restPresetChip: {
      minHeight: 44,
      minWidth: 48,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    restPresetChipActive: {
      borderColor: theme.primaryBorder,
      backgroundColor: theme.primarySoft,
    },
    restPresetChipText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    restPresetChipTextActive: {
      color: theme.primary,
      fontWeight: '700',
    },
    restPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingLeft: spacing.md,
      paddingRight: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    restText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
    },
    restActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    restChip: {
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      backgroundColor: theme.surface,
    },
    restChipText: { ...typography.caption, color: theme.primary, fontWeight: '600', fontVariant: ['tabular-nums'] },
    restDonePill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingLeft: spacing.md,
      paddingRight: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: successBg,
      borderWidth: 1,
      borderColor: theme.successBorder,
    },
    restDoneText: { ...typography.footnote, color: successText, fontWeight: '600', flexShrink: 1 },
    restDoneChip: {
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: successText,
      backgroundColor: 'transparent',
    },
    restDoneChipText: { ...typography.caption, color: successText, fontWeight: '600' },
    content: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.lg },
    emptyCard: { gap: spacing.md },
    emptyTitle: { ...typography.headline, fontWeight: '600', color: theme.textPrimary },
    emptyCopy: { ...typography.callout, fontWeight: '400', color: theme.textSecondary, lineHeight: 20 },
    emptyCtaWrap: { maxWidth: 520, width: '100%', alignSelf: 'center' },
    managingBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      marginBottom: spacing.sm,
    },
    managingText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      flex: 1,
    },
    managingDoneBtn: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    managingDoneText: {
      ...typography.caption,
      color: theme.primaryText,
      fontWeight: '600',
    },
    columnHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.xs,
      paddingBottom: spacing.xs,
      marginBottom: 2,
    },
    columnHeaderText: { ...typography.caption, color: theme.textTertiary, fontWeight: '500', fontSize: 11 },
    colSetNum: { width: 28, textAlign: 'center' },
    colWeight: { flex: 1.35, textAlign: 'center' },
    colReps: { flex: 1, textAlign: 'center' },
    colRpe: { flex: 0.95, textAlign: 'center' },
    colDone: { width: 44, textAlign: 'center' },
    setBlock: { marginBottom: 2 },
    rpeInlinePromptBox: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.warningBorder,
      backgroundColor: theme.warningSoft,
      paddingHorizontal: spacing.sm,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xs,
      marginTop: spacing.xs,
    },
    rpeInlinePromptText: {
      ...typography.caption,
      color: theme.warning,
      fontWeight: '600',
      paddingHorizontal: spacing.xs,
      marginBottom: spacing.xs,
    },
    deleteSetBtn: {
      minHeight: 44,
      marginTop: spacing.xs,
      marginBottom: spacing.xs,
      alignSelf: 'flex-start',
      paddingHorizontal: spacing.md,
      justifyContent: 'center',
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      backgroundColor: theme.dangerSoft,
    },
    deleteSetText: { ...typography.caption, color: theme.danger, fontWeight: '500' },
    guidanceBox: {
      borderRadius: radius.md,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    guidanceTitle: { ...typography.subhead, color: theme.primary, fontWeight: '600', marginBottom: spacing.xs },
    guidanceAlert: { color: theme.danger },
    guidanceText: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary, lineHeight: 18 },
    progressionNoteBanner: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      marginBottom: spacing.sm,
    },
    progressionNoteText: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 18,
      fontWeight: '400',
    },
    doubleProgressionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
      paddingHorizontal: spacing.xs,
      marginBottom: spacing.xs,
    },
    doubleProgressionDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
      flexShrink: 0,
    },
    doubleProgressionText: {
      ...typography.caption,
      fontSize: 12,
      lineHeight: 17,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flex: 1,
    },
    guidanceApplyBtn: {
      alignSelf: 'flex-start',
      marginTop: spacing.sm,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    guidanceApplyBtnText: {
      ...typography.footnote,
      color: theme.primaryText,
      fontWeight: '600',
    },
    headerActionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
    },
    vbtPill: {
      minHeight: 44,
      flexDirection: 'row',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      backgroundColor: theme.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    vbtPillText: {
      ...typography.caption,
      fontSize: 12,
      color: theme.primary,
      fontWeight: '600',
    },
    painPill: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    painPillActive: {
      borderColor: theme.dangerBorder,
      backgroundColor: theme.dangerSoft,
    },
    painPillText: {
      ...typography.caption,
      fontSize: 12,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    painPillTextActive: {
      color: theme.danger,
    },
    blacklistBanner: {
      borderRadius: radius.md,
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      padding: spacing.md,
      marginBottom: spacing.sm,
      gap: spacing.xs,
    },
    blacklistTitle: {
      ...typography.subhead,
      color: theme.danger,
      fontWeight: '600',
    },
    blacklistHint: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    addSetWrap: {
      marginTop: spacing.sm,
      gap: spacing.xs,
    },
    prBanner: {
      marginTop: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.warningSoft,
      borderWidth: 1,
      borderColor: theme.warningBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    prBannerText: {
      ...typography.footnote,
      color: theme.warning,
      fontWeight: '600',
      textAlign: 'center',
      flexShrink: 1,
    },
    sessionSheetBody: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      gap: spacing.lg,
    },
    sessionNotesSection: {
      gap: spacing.sm,
    },
    sessionSectionLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    sessionNotesInput: {
      ...typography.callout,
      minHeight: 96,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.surfaceSecondary,
      color: theme.textPrimary,
      padding: spacing.md,
    },
    sessionDangerSection: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.md,
    },
    footerBar: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      backgroundColor: theme.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    footerInnerWide: {
      maxWidth: 520,
      width: '100%',
      alignSelf: 'center',
    },
    pressed: { opacity: 0.65 },
  });
};
