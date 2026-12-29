import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/src/i18n';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GeminiBackdrop, SafeAreaView, ScreenTransition } from '@/src/components/ui';
import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { MetricCard } from '@/src/components/ui/MetricCard';
import { SectionHeader } from '@/src/components/ui/SectionHeader';
import { CompletionBadge } from '@/src/components/workout/CompletionBadge';
import { ExerciseCard } from '@/src/components/workout/ExerciseCard';
import { RpeSelector } from '@/src/components/workout/RpeSelector';
import { SetInput, type SetInputPendingUpdates } from '@/src/components/workout/SetInput';
import type { CyclePhase, SetFormAnalysisRecord, WorkoutSet } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatDateTimeLocale, formatDurationLocale } from '@/src/lib/date';
import { calculateWorkoutSummary } from '@/src/lib/workoutSummary';
import { getCurrentCycle, getFormAnalysesBySession, getProgramDayContext, updateWorkoutSession } from '@/src/repositories';
import { normalizeLiftFamily } from '@/src/services/formAnalysis/geometry';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { ExercisePickerModal } from './ExercisePickerModal';

type SetField = 'actualWeight' | 'actualReps' | 'actualRpe' | 'completed';

const isMainLiftRole = (role: string): boolean => role === 'competition' || role === 'variation';

const inferDetailLiftFamily = (exercise: {
  id?: string;
  liftFamily?: string;
  nameEn?: string;
  nameZh?: string;
}): 'squat' | 'bench' | 'deadlift' | 'generic' => {
  const direct = normalizeLiftFamily(exercise.liftFamily);
  if (direct !== 'generic') return direct;
  const haystack = `${exercise.id ?? ''} ${exercise.nameEn ?? ''} ${exercise.nameZh ?? ''}`.toLowerCase();
  if (haystack.includes('squat') || haystack.includes('深蹲')) return 'squat';
  if (haystack.includes('bench') || haystack.includes('卧推')) return 'bench';
  if (haystack.includes('deadlift') || haystack.includes('硬拉') || haystack.includes('rdl')) return 'deadlift';
  return 'generic';
};

const formatValue = (value?: number, unit = ''): string =>
  typeof value === 'number' ? `${value}${unit}` : '—';

const getLatestSetSnapshot = (set: WorkoutSet): WorkoutSet =>
  useActiveWorkoutStore
    .getState()
    .exercises.flatMap((exercise) => exercise.sets)
    .find((workoutSet) => workoutSet.id === set.id) ?? set;

function ReadOnlySetRow({ set }: { set: WorkoutSet }) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={[styles.setRow, set.isWarmup && styles.warmupRow]}>
      <Text style={styles.setNumber}>{set.isWarmup ? 'W' : set.setNumber}</Text>
      <View style={styles.setCell}>
        <Text style={styles.setLabel}>{t('common.weight')}</Text>
        <Text style={styles.setValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{formatValue(set.actualWeight ?? set.plannedWeight, ' kg')}</Text>
        {typeof set.plannedWeight === 'number' && <Text style={styles.plannedValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{t('workoutDetail.planWeight', { weight: set.plannedWeight })}</Text>}
      </View>
      <View style={styles.setCell}>
        <Text style={styles.setLabel}>{t('common.reps')}</Text>
        <Text style={styles.setValue}>{formatValue(set.actualReps ?? set.plannedReps)}</Text>
        {typeof set.plannedReps === 'number' && <Text style={styles.plannedValue}>{t('workoutDetail.planReps', { reps: set.plannedReps })}</Text>}
      </View>
      <View style={styles.setCell}>
        <Text style={styles.setLabel}>{t('common.rpe')}</Text>
        <Text style={styles.setValue}>{formatValue(set.actualRpe ?? set.plannedRpe)}</Text>
        {typeof set.plannedRpe === 'number' && <Text style={styles.plannedValue}>{t('workoutDetail.planRpe', { rpe: set.plannedRpe })}</Text>}
      </View>
      <CompletionBadge completed={set.completed} size="sm" />
    </View>
  );
}

export function WorkoutDetailScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const horizontalPadding = isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg;
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const session = useActiveWorkoutStore((state) => state.session);
  const exercises = useActiveWorkoutStore((state) => state.exercises);
  const patchSession = useActiveWorkoutStore((state) => state.patchSession);
  const addSet = useActiveWorkoutStore((state) => state.addSet);
  const removeExercise = useActiveWorkoutStore((state) => state.removeExercise);
  const removeSet = useActiveWorkoutStore((state) => state.removeSet);
  const updateSet = useActiveWorkoutStore((state) => state.updateSet);
  const completeSet = useActiveWorkoutStore((state) => state.completeSet);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set(exercises.map((exercise) => exercise.id)));
  const previousExerciseIds = useRef(expandedIds);
  const [isEditing, setIsEditing] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [currentPhase, setCurrentPhase] = useState<CyclePhase | undefined>(undefined);
  const [formAnalyses, setFormAnalyses] = useState<SetFormAnalysisRecord[]>([]);

  useEffect(() => {
    const currentIds = exercises.map((exercise) => exercise.id);
    const addedIds = currentIds.filter((id) => !previousExerciseIds.current.has(id));
    previousExerciseIds.current = new Set(currentIds);
    if (addedIds.length > 0) {
      setExpandedIds((current) => new Set([...current, ...addedIds]));
    }
  }, [exercises]);

  useFocusEffect(
    useCallback(() => {
      if (!db || !session?.id) {
        setFormAnalyses([]);
        return undefined;
      }
      let cancelled = false;
      getFormAnalysesBySession(db, session.id)
        .then((records) => {
          if (!cancelled) {
            setFormAnalyses(records);
          }
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, [db, session?.id]),
  );

  const analysisBySetId = useMemo(() => {
    const map = new Map<string, SetFormAnalysisRecord>();
    for (const record of formAnalyses) {
      if (record.workoutSetId) {
        map.set(record.workoutSetId, record);
      }
    }
    return map;
  }, [formAnalyses]);

  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    const resolvePhase = async () => {
      if (session?.programDayId) {
        const dayCtx = await getProgramDayContext(db, session.programDayId).catch(() => null);
        if (dayCtx && !cancelled) {
          setCurrentPhase(dayCtx.phase);
          return;
        }
      }
      const cycle = await getCurrentCycle(db).catch(() => null);
      if (!cancelled) {
        setCurrentPhase(cycle?.currentPhase);
      }
    };
    void resolvePhase();
    return () => {
      cancelled = true;
    };
  }, [db, session?.programDayId]);

  const painExerciseIds = useMemo(
    () =>
      exercises
        .filter((exercise) => exercise.notes?.includes('[PAIN]'))
        .map((exercise) => exercise.exercise.id),
    [exercises],
  );

  const summary = calculateWorkoutSummary(
    exercises.map((exercise) => ({ workoutExercise: exercise, exercise: exercise.exercise, sets: exercise.sets })),
    session?.durationSeconds ?? 0,
    { currentPhase, painExerciseIds },
  );

  const showError = (error: unknown) => {
    showAlert(t('common.error'), error instanceof Error ? error.message : String(error));
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSetUpdate = async (set: WorkoutSet, field: string, value: number | null | boolean, rpeRequired: boolean) => {
    if (!db) return;

    try {
      if (field === 'completed') {
        if (value === true) {
          const effectiveRpe = getLatestSetSnapshot(set).actualRpe;
          if (rpeRequired && typeof effectiveRpe !== 'number') {
            showAlert(t('workout.rpeRequired'), t('workoutRecording.rpeAlertMainLift'));
            return;
          }
          await completeSet(db, set.id);
          return;
        }
        await updateSet(db, set.id, { completed: false });
        return;
      }

      await updateSet(db, set.id, { [field as SetField]: value } as Partial<WorkoutSet>);
    } catch (error) {
      showError(error);
    }
  };

  const handleCommitSetCompletion = async (
    set: WorkoutSet,
    nextCompleted: boolean,
    pendingUpdates: SetInputPendingUpdates,
    rpeRequired: boolean,
  ) => {
    if (!db) return;

    try {
      const latestSet = getLatestSetSnapshot(set);

      if (nextCompleted === true) {
        const effectiveRpe = 'actualRpe' in pendingUpdates ? pendingUpdates.actualRpe : latestSet.actualRpe;
        if (rpeRequired && typeof effectiveRpe !== 'number') {
          if (Object.keys(pendingUpdates).length > 0) {
            await updateSet(db, set.id, pendingUpdates as Partial<WorkoutSet>);
          }
          showAlert(t('workout.rpeRequired'), t('workoutRecording.rpeAlertMainLift'));
          return;
        }
      }

      await updateSet(db, set.id, { ...pendingUpdates, completed: nextCompleted } as Partial<WorkoutSet>);
    } catch (error) {
      showError(error);
    }
  };

  const handleRpeChange = async (setId: string, rpe: number) => {
    if (!db) return;
    try {
      await updateSet(db, setId, { actualRpe: rpe });
    } catch (error) {
      showError(error);
    }
  };

  const handleAddSet = async (workoutExerciseId: string) => {
    if (!db) return;
    try {
      await addSet(db, workoutExerciseId);
      setExpandedIds((current) => new Set(current).add(workoutExerciseId));
    } catch (error) {
      showError(error);
    }
  };

  const performRemoveSet = async (workoutExerciseId: string, setId: string) => {
    if (!db) return;
    try {
      await removeSet(db, workoutExerciseId, setId);
    } catch (error) {
      showError(error);
    }
  };

  const handleRemoveSet = (workoutExerciseId: string, setId: string, setNumber: number) => {
    if (!db) return;
    confirmAction(
      t('workout.removeSet'),
      t('workoutRecording.deleteSet', { number: setNumber }),
      () => {
        void performRemoveSet(workoutExerciseId, setId);
      },
    );
  };

  const performRemoveExercise = async (workoutExerciseId: string) => {
    if (!db) return;
    try {
      await removeExercise(db, workoutExerciseId);
      setExpandedIds((current) => {
        const next = new Set(current);
        next.delete(workoutExerciseId);
        return next;
      });
    } catch (error) {
      showError(error);
    }
  };

  const handleRemoveExercise = (workoutExerciseId: string, exerciseName: string) => {
    if (!db) return;
    confirmAction(
      t('workout.removeExercise'),
      t('workoutRecording.deleteExercise', { name: exerciseName }),
      () => {
        void performRemoveExercise(workoutExerciseId);
      },
    );
  };

  const isCompleted = !!session?.endedAt;

  if (!db || !session) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>
              {t('common.loading', {
                defaultValue: i18n.language?.startsWith('zh') ? '加载训练详情…' : 'Loading workout…',
              })}
            </Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="push">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={[
            styles.content,
            {
              paddingHorizontal: horizontalPadding,
              paddingTop: insets.top + spacing.sm,
              paddingBottom: Math.max(insets.bottom, spacing.xl) + spacing.lg,
            },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[styles.innerContent, isWideLayout && styles.contentWide]}>
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Text style={styles.backBtnText}>{`‹ ${t('common.back')}`}</Text>
          </Pressable>

          <View style={styles.hero}>
            <Text style={styles.eyebrow}>{t('workout.workoutDetails')}</Text>
            <Text style={styles.title}>{session ? formatDateTimeLocale(session.startedAt, i18n.language) : t('workoutDetail.completedSession')}</Text>
            <Text style={styles.subtitle}>{t('workoutDetail.readonlyHint')}</Text>
          </View>

          <View style={styles.metricsRow}>
            <MetricCard label={t('common.duration')} value={formatDurationLocale(summary.durationSeconds, i18n.language)} color={theme.primary} />
            <MetricCard label={t('common.complete')} value={`${Math.round(summary.completionRate * 100)}`} unit="%" color={theme.success} />
            <MetricCard label={t('common.volume')} value={`${Math.round(summary.totalVolume)}`} unit="kg" color={theme.textPrimary} />
          </View>

          {isCompleted && (
            <Button
              title={isEditing ? t('common.done') : t('workout.edit')}
              variant={isEditing ? 'primary' : 'secondary'}
              onPress={async () => {
                if (isEditing && db && session) {
                  const totals = { completionRate: summary.completionRate, totalVolume: summary.totalVolume };
                  try {
                    await updateWorkoutSession(db, session.id, totals);
                    if (useActiveWorkoutStore.getState().session?.id === session.id) {
                      patchSession(totals);
                    }
                  } catch (error) {
                    showError(error);
                    return;
                  }
                }
                setIsEditing(!isEditing);
                setShowPicker(false);
              }}
              fullWidth
            />
          )}

          <SectionHeader
            title={t('workout.exercises')}
            action={isEditing ? { text: showPicker ? t('common.close') : t('common.add'), onPress: () => setShowPicker((v) => !v) } : undefined}
          />

          {exercises.length > 0 ? (
            exercises.map((workoutExercise) => {
              const completed = workoutExercise.sets.filter((set) => set.completed).length;
              const rpeRequired = isMainLiftRole(workoutExercise.exercise.role);
              const isZh = i18n.language?.startsWith('zh');
              const roleLabel = isZh
                ? ({ competition: '主项', variation: '变式', accessory: '辅助' }[workoutExercise.exercise.role] ?? workoutExercise.exercise.role)
                : workoutExercise.exercise.role;
              const familyLabel = isZh
                ? ({
                    squat: '深蹲',
                    bench: '卧推',
                    deadlift: '硬拉',
                    upper: '上肢',
                    lower: '下肢',
                    back: '背部',
                    push: '推举',
                    pull: '拉类',
                    core: '核心',
                    accessory: '辅助',
                  }[workoutExercise.exercise.liftFamily] ?? workoutExercise.exercise.liftFamily)
                : workoutExercise.exercise.liftFamily;
              return (
                <ExerciseCard
                  key={workoutExercise.id}
                  exerciseNameEn={workoutExercise.exercise.nameEn}
                  exerciseNameZh={workoutExercise.exercise.nameZh}
                  category={workoutExercise.exercise.category}
                  muscleGroups={workoutExercise.exercise.muscleGroups}
                  plannedSummary={`${roleLabel} · ${familyLabel}`}
                  progress={`${completed}/${workoutExercise.sets.length}`}
                  isExpanded={expandedIds.has(workoutExercise.id)}
                  onToggle={() => toggleExpanded(workoutExercise.id)}
                >
                  {isEditing ? (
                    <>
                      <Pressable
                        onPress={() => handleRemoveExercise(workoutExercise.id, workoutExercise.exercise.nameEn)}
                        style={styles.deleteExerciseBtn}
                        accessibilityLabel={t('workoutRecording.deleteExercise', { name: workoutExercise.exercise.nameEn })}
                      >
                        <Text style={styles.deleteExerciseText}>{t('workout.removeExercise')}</Text>
                      </Pressable>

                      {workoutExercise.sets.map((set) => (
                        <View key={set.id} style={styles.editSetBlock}>
                          <View style={styles.editSetRow}>
                            <View style={{ flex: 1 }}>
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
                                onUpdate={(field, value) => void handleSetUpdate(set, field, value, rpeRequired)}
                                onCommitCompletion={(nextCompleted, pendingUpdates) => void handleCommitSetCompletion(set, nextCompleted, pendingUpdates, rpeRequired)}
                              />
                            </View>
                            <Pressable
                              onPress={() => handleRemoveSet(workoutExercise.id, set.id, set.setNumber)}
                              style={styles.deleteSetBtn}
                              accessibilityLabel={t('workoutRecording.deleteSet', { number: set.setNumber })}
                            >
                              <Text style={styles.deleteSetText}>×</Text>
                            </Pressable>
                          </View>
                          <RpeSelector
                            value={set.actualRpe ?? null}
                            required={rpeRequired}
                            onChange={(rpe) => void handleRpeChange(set.id, rpe)}
                          />
                        </View>
                      ))}

                      <Button
                        title={t('workout.addSet')}
                        onPress={() => void handleAddSet(workoutExercise.id)}
                        variant="secondary"
                        size="md"
                        disabled={!db}
                        fullWidth
                      />
                    </>
                  ) : (
                    <>
                      {workoutExercise.notes ? <Text style={styles.notes}>{t('common.notes')}: {workoutExercise.notes}</Text> : null}
                      {workoutExercise.sets.map((set) => {
                        const linkedVbt = analysisBySetId.get(set.id);
                        const inferredFamily = inferDetailLiftFamily(workoutExercise.exercise);
                        const vbtSummaryParts: string[] = [];
                        if (linkedVbt) {
                          if (linkedVbt.firstRepMcvMs != null && linkedVbt.lastRepMcvMs != null) {
                            vbtSummaryParts.push(
                              `⚡ VBT ${linkedVbt.firstRepMcvMs.toFixed(2)}→${linkedVbt.lastRepMcvMs.toFixed(2)} m/s`,
                            );
                          } else {
                            vbtSummaryParts.push(
                              isZh ? `⚡ VBT ${linkedVbt.repCount} 次` : `⚡ VBT ${linkedVbt.repCount} reps`,
                            );
                          }
                          if (linkedVbt.velocityLossPct != null) {
                            vbtSummaryParts.push(
                              isZh
                                ? `掉速 ${Math.round(linkedVbt.velocityLossPct)}%`
                                : `VL ${Math.round(linkedVbt.velocityLossPct)}%`,
                            );
                          }
                          if (linkedVbt.suggestedRpe != null) {
                            vbtSummaryParts.push(`RPE ${linkedVbt.suggestedRpe}`);
                          }
                        }
                        const showVbtRow =
                          Boolean(linkedVbt) ||
                          (Platform.OS === 'web' && Boolean(session) && !set.isWarmup);

                        return (
                          <View key={set.id}>
                            <ReadOnlySetRow set={set} />
                            {showVbtRow ? (
                              <View style={styles.vbtMetaRow}>
                                {linkedVbt ? (
                                  <View style={styles.vbtBadge}>
                                    <Text style={styles.vbtBadgeText} numberOfLines={1}>
                                      {vbtSummaryParts.join(' · ')}
                                    </Text>
                                  </View>
                                ) : (
                                  <View />
                                )}
                                {Platform.OS === 'web' && session && !set.isWarmup ? (
                                  <Pressable
                                    onPress={() => {
                                      const weightParam = set.actualWeight ?? set.plannedWeight ?? '';
                                      router.push(
                                        `/form-check?sessionId=${session.id}&workoutExerciseId=${workoutExercise.id}&setId=${set.id}&setNumber=${set.setNumber}&exerciseId=${workoutExercise.exerciseId}&liftFamily=${inferredFamily}&nameEn=${encodeURIComponent(workoutExercise.exercise.nameEn)}&nameZh=${encodeURIComponent(workoutExercise.exercise.nameZh)}&weight=${weightParam}` as Href,
                                      );
                                    }}
                                    accessibilityRole="button"
                                    style={[
                                      styles.vbtLinkBtn,
                                      linkedVbt && styles.vbtLinkBtnActive,
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.vbtLinkText,
                                        linkedVbt && styles.vbtLinkTextActive,
                                      ]}
                                    >
                                      {linkedVbt
                                        ? isZh
                                          ? '📹 重测'
                                          : '📹 Re-check'
                                        : isZh
                                          ? '📹 关联测速'
                                          : '📹 Link VBT'}
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </View>
                            ) : null}
                            {set.notes ? <Text style={styles.setNotes}>{t('workoutDetail.setNote')} {set.notes}</Text> : null}
                          </View>
                        );
                      })}
                    </>
                  )}
                </ExerciseCard>
              );
            })
          ) : (
            <Card variant="outlined" style={styles.card}>
              <Text style={styles.empty}>{t('workoutDetail.noExerciseData')}</Text>
            </Card>
          )}

          {session?.notes ? (
            <>
              <SectionHeader title={t('workout.sessionNotes')} />
              <Card style={styles.card}>
                <Text style={styles.notes}>{session.notes}</Text>
              </Card>
            </>
          ) : null}

          <Button title={t('workout.viewSummary')} variant="secondary" onPress={() => session && router.push(`/workout/${session.id}/summary` as Href)} />
          <Button title={t('common.done')} onPress={() => router.replace('/(tabs)/calendar')} />
          </View>
        </ScrollView>
        {isEditing ? (
          <ExercisePickerModal
            visible={showPicker}
            // The picker calls onSelect after saving; the exercise-list effect expands the new row.
            onSelect={() => setShowPicker(false)}
            onClose={() => setShowPicker(false)}
          />
        ) : null}
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

function createStyles(theme: ColorPalette) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
    },
    loadingText: {
      ...typography.subhead,
      color: theme.textSecondary,
    },
    content: { paddingVertical: spacing.lg },
    innerContent: { gap: spacing.md },
    contentWide: { maxWidth: 860, width: '100%', alignSelf: 'center' },
    backBtn: { alignSelf: 'flex-start', paddingVertical: spacing.sm },
    backBtnText: { ...typography.callout, color: theme.primary, fontWeight: '600' },
    hero: { paddingTop: spacing.xs, paddingBottom: spacing.sm },
    eyebrow: { ...typography.footnote, color: theme.success, fontWeight: '700', textTransform: 'uppercase' },
    title: { ...typography.title2, color: theme.textPrimary, marginTop: spacing.sm },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.sm, lineHeight: 22 },
    metricsRow: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'space-between', minWidth: 0 },
    card: { gap: spacing.sm },
    setRow: { flexDirection: 'row', alignItems: 'center', borderBottomColor: theme.borderLight, borderBottomWidth: 1, gap: spacing.sm, paddingVertical: spacing.sm },
    warmupRow: { opacity: 0.7 },
    setNumber: { ...typography.footnote, color: theme.textSecondary, textAlign: 'center', width: 20 },
    setCell: { alignItems: 'center', flex: 1, minWidth: 0 },
    setLabel: { ...typography.caption, color: theme.textTertiary },
    setValue: { ...typography.callout, color: theme.textPrimary, marginTop: 2 },
    plannedValue: { ...typography.caption, color: theme.textTertiary, marginTop: 2 },
    notes: { ...typography.callout, color: theme.textPrimary, lineHeight: 20 },
    setNotes: { ...typography.caption, color: theme.textSecondary, lineHeight: 18, paddingBottom: spacing.xs, paddingLeft: spacing.xl },
    vbtMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
      paddingLeft: spacing.xl,
      paddingTop: 4,
      paddingBottom: 4,
    },
    vbtBadge: {
      flexShrink: 1,
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
      borderWidth: 1,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    vbtBadgeText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    vbtLinkBtn: {
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    vbtLinkBtnActive: {
      borderColor: theme.primaryBorder,
      backgroundColor: theme.primarySoft,
    },
    vbtLinkText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    vbtLinkTextActive: {
      color: theme.primary,
      fontWeight: '700',
    },
    empty: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
    // Edit mode styles
    deleteExerciseBtn: { alignSelf: 'flex-start', marginBottom: spacing.sm, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, borderRadius: radius.sm, backgroundColor: theme.dangerSoft },
    deleteExerciseText: { ...typography.footnote, color: theme.danger, fontWeight: '700' },
    editSetBlock: { marginBottom: spacing.sm },
    editSetRow: { flexDirection: 'row', alignItems: 'center' },
    deleteSetBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginLeft: spacing.xs },
    deleteSetText: { fontSize: 20, color: theme.danger, fontWeight: '700' },
  });
}
