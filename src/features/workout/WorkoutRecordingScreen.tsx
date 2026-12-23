import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Animated,
  BackHandler,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { ProgressRing, ScreenTransition, SlideActionPill } from '@/src/components/ui/MotionPrimitives';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { ExerciseCard, type ExerciseCardMenuAction } from '@/src/components/workout/ExerciseCard';
import { RpeSelector } from '@/src/components/workout/RpeSelector';
import { SetInput } from '@/src/components/workout/SetInput';
import { TimerPill } from '@/src/components/workout/TimerPill';
import type { WorkoutSet } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { triggerHapticImpact, triggerHapticSelection } from '@/src/lib/haptics';
import { getSetLoadGuidance } from '@/src/lib/setGuidance';
import { uploadCompletedWorkoutSnapshot } from '@/src/services/autoSyncService';
import { triggerAutoSheetsBackupAfterWorkout } from '@/src/services/googleSheetsBackupService';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { ExercisePickerModal } from './ExercisePickerModal';

type SetField = 'actualWeight' | 'actualReps' | 'actualRpe' | 'completed';

const isMainLiftRole = (role: string): boolean => role === 'competition' || role === 'variation';

const formatClock = (totalSeconds: number): string => {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };

export function WorkoutRecordingScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = useMemo(() => (i18n.language ?? '').toLowerCase().startsWith('zh'), [i18n.language]);

  const session = useActiveWorkoutStore((state) => state.session);
  const isActive = useActiveWorkoutStore((state) => state.isActive);
  const exercises = useActiveWorkoutStore((state) => state.exercises);
  const addSet = useActiveWorkoutStore((state) => state.addSet);
  const removeExercise = useActiveWorkoutStore((state) => state.removeExercise);
  const removeSet = useActiveWorkoutStore((state) => state.removeSet);
  const updateSet = useActiveWorkoutStore((state) => state.updateSet);
  const completeSet = useActiveWorkoutStore((state) => state.completeSet);
  const completeWorkout = useActiveWorkoutStore((state) => state.completeWorkout);
  const reorderExercise = useActiveWorkoutStore((state) => state.reorderExercise);
  const setsCompleted = useActiveWorkoutStore((state) => state.getSetsCompleted());
  const setsTotal = useActiveWorkoutStore((state) => state.getSetsTotal());
  const elapsedSeconds = useTimerStore((state) => state.elapsedSeconds);
  const isRunning = useTimerStore((state) => state.isRunning);
  const resetTimer = useTimerStore((state) => state.reset);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [managingSetsExerciseId, setManagingSetsExerciseId] = useState<string | null>(null);
  const [activeSetId, setActiveSetId] = useState<string | null>(null);
  const [rpeTappedSetId, setRpeTappedSetId] = useState<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [programContext, setProgramContext] = useState<{
    programName: string;
    weekNumber: number;
    dayNumber: number;
    phase: string;
    title: string;
  } | null>(null);

  const [restRemainingSec, setRestRemainingSec] = useState<number | null>(null);
  const [restBannerMounted, setRestBannerMounted] = useState(false);
  const [restBannerVisible, setRestBannerVisible] = useState(false);
  const lastRestSecRef = useRef<number>(0);
  const restBannerAnim = useRef(new Animated.Value(0)).current;
  const restEndAtRef = useRef<number | null>(null);
  const restFinishedNotifiedRef = useRef(false);

  const knownExerciseIdsRef = useRef<Set<string>>(new Set());
  const pendingWritesRef = useRef<Set<Promise<unknown>>>(new Set());
  const completingRef = useRef(false);

  const completionPct = setsTotal > 0 ? Math.round((setsCompleted / setsTotal) * 100) : 0;

  const headerTitle = programContext
    ? `W${programContext.weekNumber}D${programContext.dayNumber} · ${programContext.title || programContext.programName}`
    : t('workoutRecording.title', { defaultValue: '训练记录' });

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
    if (isActive && setsCompleted < setsTotal) {
      confirmAction(t('workout.unsavedWorkout'), t('workout.leaveConfirm'), () => router.back());
      return;
    }
    router.back();
  };
  const handleBackRef = useRef(handleBack);
  handleBackRef.current = handleBack;

  // Exit confirmation: warn if workout has modifications
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isActive && setsCompleted < setsTotal) {
        handleBackRef.current();
        return true;
      }
      return false;
    });
    return () => backHandler.remove();
  }, [isActive, setsCompleted, setsTotal]);

  // Target countdown rest timer -------------------------------------------------
  const clearRestTimer = () => {
    triggerHapticSelection();
    restEndAtRef.current = null;
    restFinishedNotifiedRef.current = false;
    setRestRemainingSec(null);
  };

  const startRestTimer = (rpeRequired: boolean) => {
    const targetSec = rpeRequired ? 180 : 120;
    restEndAtRef.current = Date.now() + targetSec * 1000;
    restFinishedNotifiedRef.current = false;
    setRestRemainingSec(targetSec);
  };

  const adjustRestTimer = (deltaSec: number) => {
    triggerHapticSelection();
    const now = Date.now();
    const nextEndAt = Math.max(now, (restEndAtRef.current ?? now) + deltaSec * 1000);
    restEndAtRef.current = nextEndAt;
    restFinishedNotifiedRef.current = false;
    setRestRemainingSec(Math.max(0, Math.ceil((nextEndAt - now) / 1000)));
  };

  const isRestTimerActive = restRemainingSec !== null;
  if (restRemainingSec !== null) {
    lastRestSecRef.current = restRemainingSec;
  }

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
          duration: 240,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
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
            duration: 200,
            easing: Easing.in(Easing.quad),
            useNativeDriver: true,
          }).start();
        }
        unmountTimer = setTimeout(() => {
          setRestBannerMounted(false);
        }, 230);
      }
    }

    return () => {
      if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (unmountTimer !== null) clearTimeout(unmountTimer);
    };
  }, [isRestTimerActive, isWeb, reducedMotion, restBannerAnim, restBannerMounted]);

  useEffect(() => {
    if (!isRestTimerActive) return;
    const interval = setInterval(() => {
      const endAt = restEndAtRef.current;
      if (endAt == null) return;
      const remaining = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      setRestRemainingSec(remaining);
      if (remaining === 0 && !restFinishedNotifiedRef.current) {
        restFinishedNotifiedRef.current = true;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate([120, 80, 120]);
        }
      }
    }, 250);
    return () => clearInterval(interval);
  }, [isRestTimerActive]);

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
        const nextRpe = set.actualRpe;
        if (rpeRequired && typeof nextRpe !== 'number') {
          triggerHapticSelection();
          setActiveSetId(set.id);
          setRpeTappedSetId(set.id);
          showAlert(t('workout.rpeRequired'), t('workoutRecording.rpeAlertMainLift'));
          return;
        }
        triggerHapticImpact('light');
        await trackWrite(completeSet(db, set.id));
        startRestTimer(rpeRequired);

        // Automatically advance spotlight to the next incomplete set
        const nextTarget = findNextIncompleteSet(set.id);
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
    reorderExercise(index, targetIndex);
    await updateExerciseOrderIndex(db, currentExercise.id, targetIndex);
    await updateExerciseOrderIndex(db, targetExercise.id, index);
  };

  const handleCompleteWorkout = async () => {
    if (!db || !session || completingRef.current) {
      return;
    }

    const missingRpe = exercises.some(
      (exercise) =>
        isMainLiftRole(exercise.exercise.role) &&
        exercise.sets.some((set) => set.completed && typeof set.actualRpe !== 'number'),
    );
    if (missingRpe) {
      showAlert(t('workout.rpeRequired'), t('workoutRecording.rpeAlertAllLifts'));
      return;
    }

    completingRef.current = true;
    setIsCompleting(true);
    try {
      await Promise.allSettled(Array.from(pendingWritesRef.current));
      await completeWorkout(db);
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

  const webRestWrapStyle: ViewStyle | undefined = isWeb
    ? ({
        maxHeight: restBannerVisible ? 64 : 0,
        opacity: restBannerVisible ? 1 : 0,
        marginTop: restBannerVisible ? 6 : 0,
        transform: restBannerVisible ? 'translate3d(0, 0, 0)' : 'translate3d(0, -6px, 0)',
        overflow: 'hidden',
        transition: reducedMotion
          ? 'none'
          : `max-height 240ms ${MOTION_EASE.smooth}, opacity 200ms ease, transform 220ms ${MOTION_EASE.smooth}, margin-top 220ms ease`,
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
            hitSlop={HIT_SLOP}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>-15s</Text>
          </Pressable>
          <Pressable
            onPress={() => adjustRestTimer(30)}
            style={({ pressed }) => [styles.restChip, pressed && styles.pressed]}
            hitSlop={HIT_SLOP}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>+30s</Text>
          </Pressable>
          <Pressable
            onPress={clearRestTimer}
            style={({ pressed }) => [styles.restChip, pressed && styles.pressed]}
            hitSlop={HIT_SLOP}
            accessibilityRole="button"
          >
            <Text style={styles.restChipText}>{isZh ? '跳过' : 'Skip'}</Text>
          </Pressable>
        </View>
      </View>
    ) : (
      <View style={styles.restDonePill}>
        <Text numberOfLines={1} style={styles.restDoneText}>
          {isZh ? '休息结束 · 准备下一组' : 'Rest done · Ready for next set'}
        </Text>
        <Pressable
          onPress={clearRestTimer}
          style={({ pressed }) => [styles.restDoneChip, pressed && styles.pressed]}
          hitSlop={HIT_SLOP}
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
        <View style={[styles.header, { paddingTop: insets.top }]}>
          <View style={styles.headerTopRow}>
            <Pressable
              onPress={handleBack}
              style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
              hitSlop={HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={t('common.back')}
            >
              <Text style={styles.backBtnText}>{`‹ ${t('common.back')}`}</Text>
            </Pressable>

            <Text numberOfLines={1} style={styles.headerTitle}>
              {headerTitle}
            </Text>

            <Pressable
              onPress={() => {
                triggerHapticSelection();
                setShowPicker(true);
              }}
              style={({ pressed }) => [styles.addExerciseBtn, pressed && styles.pressed]}
              hitSlop={HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={t('workout.addExercise')}
            >
              <Text style={styles.addExerciseBtnText}>{isZh ? '+ 动作' : '+ Exercise'}</Text>
            </Pressable>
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
                  {isZh ? `${setsCompleted}/${setsTotal} 组` : `${setsCompleted}/${setsTotal} sets`}
                </Text>
                <Text style={styles.completionSub}>
                  {isZh ? `已完成 ${completionPct}%` : `${completionPct}% completed`}
                </Text>
              </View>
            </View>

            <TimerPill elapsedSeconds={elapsedSeconds} isRunning={isRunning} />
          </View>

          {/* Smooth animated Rest Countdown full-pill banner */}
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

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {programContext && (
            <Card testID="workout-program-context" variant="tonal" style={styles.programContextCard}>
              <Text style={styles.programContextTitle}>{programContext.programName}</Text>
              <Text style={styles.programContextMeta}>
                {isZh
                  ? `第 ${programContext.weekNumber} 周 · 第 ${programContext.dayNumber} 天 · ${programContext.title}`
                  : `Week ${programContext.weekNumber} · Day ${programContext.dayNumber} · ${programContext.title}`}
                {'\n'}
                {isZh
                  ? ({
                      entry: '适应期',
                      accumulation: '累积期',
                      intensification: '强化期',
                      deload: '减载期',
                      peak: '冲顶期',
                      test: '测试期',
                      maintenance: '维持期',
                    }[programContext.phase] ?? programContext.phase)
                  : programContext.phase}{' '}
                · {session?.date ?? '—'}
              </Text>
            </Card>
          )}

          {exercises.length === 0 ? (
            <Card variant="outlined" style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>{t('workout.buildTheSession')}</Text>
              <Text style={styles.emptyCopy}>{t('workoutRecording.emptyStateHint')}</Text>
              <Button title={t('workout.addExercise')} onPress={() => setShowPicker(true)} variant="secondary" disabled={!db} />
            </Card>
          ) : (
            exercises.map((workoutExercise, index) => {
              const completedSets = workoutExercise.sets.filter((set) => set.completed);
              const completed = completedSets.length;
              const rpeRequired = isMainLiftRole(workoutExercise.exercise.role);
              const guidance = getSetLoadGuidance(workoutExercise.sets);
              const isManaging = managingSetsExerciseId === workoutExercise.id;
              const allCompletedHaveRpe = completed > 0 && completedSets.every((set) => set.actualRpe != null);

              let plannedSummary: string;
              let plannedStatusTone: 'default' | 'warning' | 'success';
              if (rpeRequired) {
                if (allCompletedHaveRpe && completed === workoutExercise.sets.length) {
                  plannedSummary = isZh ? '主项 · RPE 已填写' : `${t('workout.mainLift')} · RPE filled`;
                  plannedStatusTone = 'success';
                } else if (allCompletedHaveRpe) {
                  plannedSummary = isZh ? '主项 · 已记录 RPE' : `${t('workout.mainLift')} · RPE logged`;
                  plannedStatusTone = 'success';
                } else {
                  plannedSummary = `${t('workout.mainLift')} · ${t('workout.rpeRequired')}`;
                  plannedStatusTone = 'warning';
                }
              } else {
                plannedSummary = t('workout.accessoryWork');
                plannedStatusTone = 'default';
              }

              const menuActions: ExerciseCardMenuAction[] = [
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
                        hitSlop={HIT_SLOP}
                        accessibilityRole="button"
                      >
                        <Text style={styles.managingDoneText}>{isZh ? '完成' : 'Done'}</Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {guidance ? (
                    <View style={styles.guidanceBox}>
                      <Text style={[styles.guidanceTitle, guidance.severity === 'alert' && styles.guidanceAlert]}>
                        {guidance.title}
                      </Text>
                      <Text style={styles.guidanceText}>{guidance.message}</Text>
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
                    const showInlineRpe = isSpotlight && (rpeRequired || rpeTappedSetId === set.id);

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
                              <RpeSelector
                                value={set.actualRpe ?? null}
                                required={rpeRequired}
                                onChange={(rpe) => void handleRpeChange(set.id, rpe)}
                              />
                            ) : undefined
                          }
                          onUpdate={(field, value) => void handleSetUpdate(set, field, value, rpeRequired)}
                        />

                        {isManaging ? (
                          <Pressable
                            onPress={() => void handleRemoveSet(workoutExercise.id, set.id)}
                            style={({ pressed }) => [styles.deleteSetBtn, pressed && styles.pressed]}
                            hitSlop={HIT_SLOP}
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
        <View style={[styles.footerBar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
          <SlideActionPill
            testID="complete-workout-btn"
            label={isZh ? '向右滑动完成训练 ››' : 'Slide to complete workout ››'}
            confirmLabel={isZh ? '正在保存并结算…' : 'Completing workout…'}
            onConfirm={handleCompleteWorkout}
            loading={isCompleting}
            disabled={!db || !session || setsTotal === 0}
          />
        </View>

        <ExercisePickerModal
          visible={showPicker}
          onSelect={() => setShowPicker(false)}
          onClose={() => setShowPicker(false)}
        />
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
    header: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm + 2,
      gap: spacing.xs + 2,
      backgroundColor: theme.background,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    headerTopRow: {
      minHeight: 46,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    backBtn: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingRight: spacing.sm },
    backBtnText: { ...typography.callout, color: theme.primary, fontWeight: '700' },
    headerTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      flex: 1,
      textAlign: 'center',
    },
    addExerciseBtn: {
      minHeight: 36,
      minWidth: 44,
      paddingHorizontal: 12,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addExerciseBtnText: { ...typography.footnote, color: theme.primary, fontWeight: '800' },
    cockpitRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    cockpitProgressLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      flex: 1,
      minWidth: 0,
    },
    ringPercentText: {
      fontSize: 11,
      fontWeight: '800',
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
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    completionSub: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    restPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingLeft: spacing.md,
      paddingRight: 6,
      paddingVertical: 5,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    restText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
    },
    restActions: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    restChip: {
      minHeight: 32,
      minWidth: 42,
      paddingHorizontal: 10,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      backgroundColor: theme.surface,
    },
    restChipText: { ...typography.caption, color: theme.primary, fontWeight: '700' },
    restDonePill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingLeft: spacing.md,
      paddingRight: 6,
      paddingVertical: 5,
      borderRadius: radius.full,
      backgroundColor: successBg,
      borderWidth: 1,
      borderColor: theme.successBorder,
    },
    restDoneText: { ...typography.footnote, color: successText, fontWeight: '800', flexShrink: 1 },
    restDoneChip: {
      minHeight: 32,
      minWidth: 44,
      paddingHorizontal: 12,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: successText,
      backgroundColor: 'transparent',
    },
    restDoneChipText: { ...typography.caption, color: successText, fontWeight: '800' },
    content: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.lg },
    programContextCard: { marginBottom: 0, gap: spacing.xs },
    programContextTitle: { ...typography.headline, color: theme.textPrimary },
    programContextMeta: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18 },
    emptyCard: { gap: spacing.md },
    emptyTitle: { ...typography.headline, color: theme.textPrimary },
    emptyCopy: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
    managingBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      marginBottom: spacing.sm,
    },
    managingText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      flex: 1,
    },
    managingDoneBtn: {
      paddingHorizontal: 12,
      paddingVertical: 4,
      borderRadius: radius.full,
      backgroundColor: theme.primary,
    },
    managingDoneText: {
      ...typography.caption,
      color: theme.primaryText,
      fontWeight: '700',
    },
    columnHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: spacing.xs + 2,
      paddingBottom: 4,
      marginBottom: 2,
    },
    columnHeaderText: { ...typography.caption, color: theme.textTertiary, fontWeight: '700', fontSize: 11 },
    colSetNum: { width: 28, textAlign: 'center' },
    colWeight: { flex: 1.35, textAlign: 'center' },
    colReps: { flex: 1, textAlign: 'center' },
    colRpe: { flex: 0.95, textAlign: 'center' },
    colDone: { width: 44, textAlign: 'center' },
    setBlock: { marginBottom: 2 },
    deleteSetBtn: {
      minHeight: 34,
      marginTop: 4,
      marginBottom: 4,
      alignSelf: 'flex-start',
      paddingHorizontal: spacing.md,
      justifyContent: 'center',
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      backgroundColor: theme.dangerSoft,
    },
    deleteSetText: { ...typography.caption, color: theme.danger, fontWeight: '800' },
    guidanceBox: {
      borderRadius: radius.well,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    guidanceTitle: { ...typography.subhead, color: theme.primary, fontWeight: '800', marginBottom: spacing.xs },
    guidanceAlert: { color: theme.danger },
    guidanceText: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18 },
    addSetWrap: {
      marginTop: spacing.sm,
    },
    footerBar: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm + 2,
      backgroundColor: theme.background,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    pressed: { opacity: 0.65 },
  });
};
