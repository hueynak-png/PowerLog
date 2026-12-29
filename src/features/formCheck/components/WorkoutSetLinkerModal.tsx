import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getDatabase, initDatabase } from '@/src/db';
import type { PowerLogDatabase } from '@/src/db/types';
import type {
  Exercise,
  FormLiftFamily,
  SetFormAnalysisRecord,
  WorkoutExercise,
  WorkoutSession,
  WorkoutSet,
} from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { formatLocalDate } from '@/src/lib/date';
import { getAllExercises } from '@/src/repositories/exerciseRepository';
import { getFormAnalysesBySession } from '@/src/repositories/formAnalysisRepository';
import {
  getRecentWorkouts,
  getWorkoutExercises,
  getWorkoutSets,
} from '@/src/repositories/workoutRepository';
import { normalizeLiftFamily } from '@/src/services/formAnalysis/geometry';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export interface LinkedWorkoutSetTarget {
  sessionId: string;
  sessionDate: string;
  sessionTitle: string;
  isActiveSession: boolean;
  workoutExerciseId: string;
  exerciseId: string;
  exerciseNameZh: string;
  exerciseNameEn: string;
  liftFamily: 'squat' | 'bench' | 'deadlift' | 'generic';
  setId: string;
  setNumber: number;
  weightKg: number | null;
  reps: number | null;
  rpe: number | null;
  existingNotes: string | null;
}

export interface WorkoutSetLinkerModalProps {
  visible: boolean;
  isZh: boolean;
  preferredLiftFamily: 'squat' | 'bench' | 'deadlift' | 'generic';
  selectedSetId?: string | null;
  onSelect: (target: LinkedWorkoutSetTarget) => void;
  onClear?: () => void;
  onClose: () => void;
}

interface SessionExerciseItem {
  workoutExercise: WorkoutExercise;
  exercise: Exercise | null;
  inferredLiftFamily: FormLiftFamily;
  sets: WorkoutSet[];
}

interface ExpandedSessionDetails {
  exercises: SessionExerciseItem[];
  analysisBySetId: Map<string, SetFormAnalysisRecord>;
}

function inferLiftFamily(exercise: {
  id?: string | null;
  liftFamily?: string | null;
  nameEn?: string | null;
  nameZh?: string | null;
}): FormLiftFamily {
  const direct = normalizeLiftFamily(exercise.liftFamily);
  if (direct !== 'generic') {
    return direct;
  }

  const haystack = `${exercise.id ?? ''} ${exercise.nameEn ?? ''} ${exercise.nameZh ?? ''}`.toLowerCase();
  if (haystack.includes('squat') || haystack.includes('深蹲')) return 'squat';
  if (haystack.includes('bench') || haystack.includes('卧推')) return 'bench';
  if (haystack.includes('deadlift') || haystack.includes('硬拉') || haystack.includes('rdl')) {
    return 'deadlift';
  }
  return 'generic';
}

function formatSessionDateDisplay(dateStr: string, isZh: boolean): string {
  const today = formatLocalDate(new Date());
  if (dateStr === today) {
    return isZh ? `今天 · ${dateStr}` : `Today · ${dateStr}`;
  }
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  if (dateStr === formatLocalDate(yesterdayDate)) {
    return isZh ? `昨天 · ${dateStr}` : `Yesterday · ${dateStr}`;
  }
  return dateStr;
}

function buildSessionTitle(session: WorkoutSession, isActive: boolean, isZh: boolean): string {
  if (isActive) {
    return isZh ? '当前训练' : 'Active Workout';
  }
  return isZh ? `${session.date} 训练` : `Workout · ${session.date}`;
}

export function WorkoutSetLinkerModal({
  visible,
  isZh,
  preferredLiftFamily,
  selectedSetId,
  onSelect,
  onClear,
  onClose,
}: WorkoutSetLinkerModalProps) {
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const { isDesktop } = useResponsiveLayout();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [sessions, setSessions] = useState<Array<{ session: WorkoutSession; isActive: boolean }>>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [detailsBySessionId, setDetailsBySessionId] = useState<Record<string, ExpandedSessionDetails>>({});
  const [loadingSessionIds, setLoadingSessionIds] = useState<Record<string, boolean>>({});
  const [loadError, setLoadError] = useState<string | null>(null);

  const exerciseMapRef = useRef<Map<string, Exercise> | null>(null);
  const openGenerationRef = useRef(0);

  const resolveDatabase = useCallback(async (): Promise<PowerLogDatabase> => {
    if (db) return db;
    await initDatabase();
    return getDatabase();
  }, [db]);

  const ensureExercisesMap = useCallback(async (database: PowerLogDatabase): Promise<Map<string, Exercise>> => {
    if (exerciseMapRef.current && exerciseMapRef.current.size > 0) {
      return exerciseMapRef.current;
    }
    const all = await getAllExercises(database);
    const map = new Map<string, Exercise>();
    for (const ex of all) {
      map.set(ex.id, ex);
    }
    exerciseMapRef.current = map;
    return map;
  }, []);

  const loadSessionDetails = useCallback(
    async (sessionId: string, generation: number) => {
      setLoadingSessionIds((prev) => ({ ...prev, [sessionId]: true }));
      try {
        const database = await resolveDatabase();
        const [exerciseMap, workoutExercises, analyses] = await Promise.all([
          ensureExercisesMap(database),
          getWorkoutExercises(database, sessionId),
          getFormAnalysesBySession(database, sessionId),
        ]);

        const setsByWorkoutExercise = await Promise.all(
          workoutExercises.map((we) => getWorkoutSets(database, we.id)),
        );

        if (openGenerationRef.current !== generation) return;

        const activeExercises = useActiveWorkoutStore.getState().exercises;
        const activeExerciseLookup = new Map(activeExercises.map((item) => [item.id, item.exercise]));

        const analysisBySetId = new Map<string, SetFormAnalysisRecord>();
        for (const record of analyses) {
          if (record.workoutSetId) {
            analysisBySetId.set(record.workoutSetId, record);
          }
        }

        const items: SessionExerciseItem[] = workoutExercises.map((we, idx) => {
          const ex = exerciseMap.get(we.exerciseId) ?? activeExerciseLookup.get(we.id) ?? null;
          const inferredLiftFamily = inferLiftFamily({
            id: we.exerciseId,
            liftFamily: ex?.liftFamily,
            nameEn: ex?.nameEn,
            nameZh: ex?.nameZh,
          });
          return {
            workoutExercise: we,
            exercise: ex,
            inferredLiftFamily,
            sets: setsByWorkoutExercise[idx] ?? [],
          };
        });

        setDetailsBySessionId((prev) => ({
          ...prev,
          [sessionId]: {
            exercises: items,
            analysisBySetId,
          },
        }));
      } catch (err) {
        if (openGenerationRef.current === generation) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (openGenerationRef.current === generation) {
          setLoadingSessionIds((prev) => {
            const next = { ...prev };
            delete next[sessionId];
            return next;
          });
        }
      }
    },
    [ensureExercisesMap, resolveDatabase],
  );

  useEffect(() => {
    if (!visible) return;

    const generation = ++openGenerationRef.current;
    let cancelled = false;

    setLoadingSessions(true);
    setLoadError(null);
    setDetailsBySessionId({});
    setLoadingSessionIds({});

    void (async () => {
      try {
        const database = await resolveDatabase();
        const activeStoreSession = useActiveWorkoutStore.getState().session;
        const activeSession =
          activeStoreSession && !activeStoreSession.endedAt ? activeStoreSession : null;
        const recent = await getRecentWorkouts(database, 14);

        if (cancelled || openGenerationRef.current !== generation) return;

        const seen = new Set<string>();
        const combined: Array<{ session: WorkoutSession; isActive: boolean }> = [];

        if (activeSession) {
          seen.add(activeSession.id);
          combined.push({ session: activeSession, isActive: true });
        }

        for (const s of recent) {
          if (seen.has(s.id)) continue;
          seen.add(s.id);
          combined.push({ session: s, isActive: !s.endedAt });
        }

        setSessions(combined);

        const firstId = combined[0]?.session.id ?? null;
        setExpandedSessionId(firstId);
        if (firstId) {
          void loadSessionDetails(firstId, generation);
        }
      } catch (err) {
        if (!cancelled && openGenerationRef.current === generation) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled && openGenerationRef.current === generation) {
          setLoadingSessions(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, loadSessionDetails, resolveDatabase]);

  const handleToggleSession = useCallback(
    (sessionId: string) => {
      if (expandedSessionId === sessionId) {
        setExpandedSessionId(null);
        return;
      }
      setExpandedSessionId(sessionId);
      if (!detailsBySessionId[sessionId] && !loadingSessionIds[sessionId]) {
        void loadSessionDetails(sessionId, openGenerationRef.current);
      }
    },
    [detailsBySessionId, expandedSessionId, loadSessionDetails, loadingSessionIds],
  );

  const sortExercisesForDisplay = useCallback(
    (items: SessionExerciseItem[]): SessionExerciseItem[] => {
      if (preferredLiftFamily === 'generic') return items;
      return [...items].sort((a, b) => {
        const aMatch = a.inferredLiftFamily === preferredLiftFamily ? 0 : 1;
        const bMatch = b.inferredLiftFamily === preferredLiftFamily ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.workoutExercise.orderIndex - b.workoutExercise.orderIndex;
      });
    },
    [preferredLiftFamily],
  );

  const closeLabel = isZh ? '关闭' : 'Close';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, isDesktop ? styles.backdropDesktop : styles.backdropMobile]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
        />

        <View
          style={[
            styles.sheet,
            isDesktop ? styles.sheetDesktop : styles.sheetMobile,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderLight,
              shadowColor: colors.shadowMedium,
              paddingBottom: isDesktop ? spacing.lg : Math.max(insets.bottom, spacing.lg),
            },
          ]}
        >
          {!isDesktop ? (
            <View style={styles.grabberWrap}>
              <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />
            </View>
          ) : null}

          <View style={styles.header}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {isZh ? '关联训练组' : 'Link to Workout Set'}
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {isZh
                  ? '选择进行中或历史训练中的某一组，保存时将自动关联 VBT 测速数据。'
                  : 'Pick any set from an active or past workout to link your VBT metrics.'}
              </Text>
            </View>
            <View style={styles.headerActions}>
              {selectedSetId && onClear ? (
                <Pressable
                  onPress={() => {
                    onClear();
                    onClose();
                  }}
                  accessibilityRole="button"
                  style={[
                    styles.unlinkBtn,
                    { backgroundColor: colors.dangerSoft, borderColor: colors.dangerBorder },
                  ]}
                >
                  <Text style={[styles.unlinkText, { color: colors.danger }]}>
                    {isZh ? '取消关联' : 'Unlink'}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={onClose}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                style={[
                  styles.closeBtn,
                  { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.closeGlyph, { color: colors.textSecondary }]}>✕</Text>
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {loadingSessions ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[styles.helperText, { color: colors.textSecondary }]}>
                  {isZh ? '正在加载最近训练…' : 'Loading recent workouts…'}
                </Text>
              </View>
            ) : loadError ? (
              <View style={styles.centerBox}>
                <Text style={[styles.helperText, { color: colors.danger }]}>{loadError}</Text>
              </View>
            ) : sessions.length === 0 ? (
              <View style={styles.centerBox}>
                <Text style={[styles.helperText, { color: colors.textSecondary }]}>
                  {isZh
                    ? '暂无训练记录。你可以先直接分析视频，稍后再开始训练。'
                    : 'No workouts found yet. You can still run standalone analysis.'}
                </Text>
              </View>
            ) : (
              sessions.map(({ session, isActive }) => {
                const isExpanded = expandedSessionId === session.id;
                const details = detailsBySessionId[session.id];
                const isLoadingDetails = Boolean(loadingSessionIds[session.id]);
                const sessionTitle = buildSessionTitle(session, isActive, isZh);

                const metaParts: string[] = [];
                if (typeof session.totalVolume === 'number' && session.totalVolume > 0) {
                  metaParts.push(`${Math.round(session.totalVolume)} kg`);
                }
                if (typeof session.completionRate === 'number' && session.completionRate > 0) {
                  metaParts.push(`${Math.round(session.completionRate * 100)}%`);
                }

                return (
                  <View
                    key={session.id}
                    style={[
                      styles.sessionCard,
                      {
                        borderColor: isActive ? colors.successBorder : colors.border,
                        backgroundColor: colors.surfaceSecondary,
                      },
                    ]}
                  >
                    <Pressable
                      onPress={() => handleToggleSession(session.id)}
                      accessibilityRole="button"
                      style={styles.sessionHeader}
                    >
                      <View style={styles.sessionHeaderLeft}>
                        <View style={styles.sessionTitleRow}>
                          <Text style={[styles.sessionDate, { color: colors.textPrimary }]}>
                            {formatSessionDateDisplay(session.date, isZh)}
                          </Text>
                          {isActive ? (
                            <View
                              style={[
                                styles.livePill,
                                {
                                  backgroundColor: colors.successSoft,
                                  borderColor: colors.successBorder,
                                },
                              ]}
                            >
                              <Text style={[styles.livePillText, { color: colors.success }]}>
                                {isZh ? '进行中' : 'Live'}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        {metaParts.length > 0 ? (
                          <Text style={[styles.sessionMeta, { color: colors.textTertiary }]}>
                            {metaParts.join(' · ')}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={[styles.chevron, { color: colors.textSecondary }]}>
                        {isExpanded ? '▾' : '▸'}
                      </Text>
                    </Pressable>

                    {isExpanded ? (
                      <View style={[styles.sessionBody, { borderTopColor: colors.divider }]}>
                        {isLoadingDetails && !details ? (
                          <View style={styles.inlineLoading}>
                            <ActivityIndicator size="small" color={colors.primary} />
                            <Text style={[styles.helperText, { color: colors.textSecondary }]}>
                              {isZh ? '加载动作与组数…' : 'Loading exercises…'}
                            </Text>
                          </View>
                        ) : !details || details.exercises.length === 0 ? (
                          <Text style={[styles.emptyExText, { color: colors.textTertiary }]}>
                            {isZh ? '本次训练暂无动作记录' : 'No exercises logged in this workout'}
                          </Text>
                        ) : (
                          sortExercisesForDisplay(details.exercises).map((item) => {
                            const exNameEn = item.exercise?.nameEn ?? 'Exercise';
                            const exNameZh = item.exercise?.nameZh ?? '动作';
                            const exDisplayName = isZh ? exNameZh : exNameEn;
                            const isPreferredMatch =
                              preferredLiftFamily !== 'generic' &&
                              item.inferredLiftFamily === preferredLiftFamily;

                            return (
                              <View key={item.workoutExercise.id} style={styles.exerciseBlock}>
                                <View style={styles.exerciseHeaderRow}>
                                  <Text
                                    style={[styles.exerciseTitle, { color: colors.textPrimary }]}
                                    numberOfLines={1}
                                  >
                                    {exDisplayName}
                                  </Text>
                                  {isPreferredMatch ? (
                                    <View
                                      style={[
                                        styles.matchTag,
                                        {
                                          backgroundColor: colors.primarySoft,
                                          borderColor: colors.primaryBorder,
                                        },
                                      ]}
                                    >
                                      <Text style={[styles.matchTagText, { color: colors.primary }]}>
                                        {isZh ? '当前动作' : 'Matched'}
                                      </Text>
                                    </View>
                                  ) : null}
                                </View>

                                {item.sets.length === 0 ? (
                                  <Text style={[styles.emptyExText, { color: colors.textTertiary }]}>
                                    {isZh ? '暂无组数' : 'No sets'}
                                  </Text>
                                ) : (
                                  <View style={styles.setsList}>
                                    {item.sets.map((set) => {
                                      const isSelected = selectedSetId === set.id;
                                      const weightKg = set.actualWeight ?? set.plannedWeight ?? null;
                                      const reps = set.actualReps ?? set.plannedReps ?? null;
                                      const rpe = set.actualRpe ?? set.plannedRpe ?? null;
                                      const isPlannedOnly =
                                        !set.completed &&
                                        set.actualWeight == null &&
                                        set.actualReps == null &&
                                        (set.plannedWeight != null || set.plannedReps != null);
                                      const existingAnalysis = details.analysisBySetId.get(set.id);

                                      const loadParts: string[] = [];
                                      if (weightKg != null && reps != null) {
                                        loadParts.push(`${weightKg} kg × ${reps}`);
                                      } else if (weightKg != null) {
                                        loadParts.push(`${weightKg} kg`);
                                      } else if (reps != null) {
                                        loadParts.push(isZh ? `${reps} 次` : `${reps} reps`);
                                      } else {
                                        loadParts.push(isZh ? '未记录' : 'Unlogged');
                                      }

                                      return (
                                        <Pressable
                                          key={set.id}
                                          onPress={() => {
                                            onSelect({
                                              sessionId: session.id,
                                              sessionDate: session.date,
                                              sessionTitle,
                                              isActiveSession: isActive,
                                              workoutExerciseId: item.workoutExercise.id,
                                              exerciseId: item.workoutExercise.exerciseId || item.exercise?.id || '',
                                              exerciseNameZh: exNameZh,
                                              exerciseNameEn: exNameEn,
                                              liftFamily: item.inferredLiftFamily,
                                              setId: set.id,
                                              setNumber: set.setNumber,
                                              weightKg,
                                              reps,
                                              rpe,
                                              existingNotes: set.notes ?? null,
                                            });
                                            onClose();
                                          }}
                                          accessibilityRole="button"
                                          style={[
                                            styles.setRow,
                                            {
                                              backgroundColor: isSelected
                                                ? colors.primarySoft
                                                : colors.surface,
                                              borderColor: isSelected
                                                ? colors.primary
                                                : colors.border,
                                            },
                                          ]}
                                        >
                                          <View style={styles.setRowMain}>
                                            <View style={styles.setRowTop}>
                                              <Text
                                                style={[
                                                  styles.setNumberLabel,
                                                  {
                                                    color: isSelected
                                                      ? colors.primary
                                                      : colors.textSecondary,
                                                  },
                                                ]}
                                              >
                                                {isZh
                                                  ? `第 ${set.setNumber} 组`
                                                  : `Set ${set.setNumber}`}
                                              </Text>
                                              {set.isWarmup ? (
                                                <View
                                                  style={[
                                                    styles.warmupTag,
                                                    { backgroundColor: colors.surfaceMuted },
                                                  ]}
                                                >
                                                  <Text
                                                    style={[
                                                      styles.warmupTagText,
                                                      { color: colors.textTertiary },
                                                    ]}
                                                  >
                                                    {isZh ? '热身' : 'W'}
                                                  </Text>
                                                </View>
                                              ) : null}
                                              <Text
                                                style={[
                                                  styles.setMetricsText,
                                                  { color: colors.textPrimary },
                                                ]}
                                              >
                                                {loadParts[0]}
                                              </Text>
                                              {isPlannedOnly ? (
                                                <Text
                                                  style={[
                                                    styles.plannedHint,
                                                    { color: colors.textTertiary },
                                                  ]}
                                                >
                                                  {isZh ? '(计划)' : '(Plan)'}
                                                </Text>
                                              ) : null}
                                              {rpe != null ? (
                                                <View
                                                  style={[
                                                    styles.rpePill,
                                                    { backgroundColor: colors.surfaceMuted },
                                                  ]}
                                                >
                                                  <Text
                                                    style={[
                                                      styles.rpePillText,
                                                      { color: colors.textSecondary },
                                                    ]}
                                                  >
                                                    {`RPE ${rpe}`}
                                                  </Text>
                                                </View>
                                              ) : null}
                                            </View>

                                            {existingAnalysis ? (
                                              <View
                                                style={[
                                                  styles.vbtPill,
                                                  {
                                                    backgroundColor: colors.accentSoft,
                                                    borderColor: colors.accentBorder,
                                                  },
                                                ]}
                                              >
                                                <Text
                                                  style={[
                                                    styles.vbtPillText,
                                                    { color: colors.accent },
                                                  ]}
                                                >
                                                  {existingAnalysis.firstRepMcvMs != null
                                                    ? isZh
                                                      ? `⚡ 已测速 ${existingAnalysis.firstRepMcvMs.toFixed(2)} m/s`
                                                      : `⚡ VBT ${existingAnalysis.firstRepMcvMs.toFixed(2)} m/s`
                                                    : isZh
                                                      ? `⚡ 已测速 ${existingAnalysis.repCount} 次`
                                                      : `⚡ VBT ${existingAnalysis.repCount} reps`}
                                                </Text>
                                              </View>
                                            ) : null}
                                          </View>

                                          <Text
                                            style={[
                                              styles.selectIndicator,
                                              {
                                                color: isSelected
                                                  ? colors.primary
                                                  : colors.textTertiary,
                                              },
                                            ]}
                                          >
                                            {isSelected ? '✓' : '›'}
                                          </Text>
                                        </Pressable>
                                      );
                                    })}
                                  </View>
                                )}
                              </View>
                            );
                          })
                        )}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(colors: ColorPalette) {
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: colors.overlay,
    },
    backdropMobile: {
      justifyContent: 'flex-end',
    },
    backdropDesktop: {
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.lg,
    },
    sheet: {
      borderWidth: 1,
      shadowOpacity: 0.24,
      shadowOffset: { width: 0, height: 14 },
      shadowRadius: 28,
      elevation: 14,
    },
    sheetMobile: {
      width: '100%',
      maxHeight: '86%',
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
    },
    sheetDesktop: {
      width: '100%',
      maxWidth: 540,
      maxHeight: '84%',
      borderRadius: radius.xl,
      paddingHorizontal: spacing.xl,
      paddingTop: spacing.xl,
    },
    grabberWrap: {
      alignItems: 'center',
      paddingBottom: spacing.sm,
    },
    grabber: {
      width: 36,
      height: 4,
      borderRadius: radius.full,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingBottom: spacing.md,
    },
    headerTextWrap: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      ...typography.headline,
      fontWeight: '700',
    },
    subtitle: {
      ...typography.footnote,
      marginTop: 3,
      lineHeight: 18,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    unlinkBtn: {
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 6,
      borderRadius: radius.sm,
      borderWidth: 1,
    },
    unlinkText: {
      ...typography.caption,
      fontWeight: '700',
    },
    closeBtn: {
      width: 32,
      height: 32,
      borderRadius: radius.full,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeGlyph: {
      fontSize: 13,
      lineHeight: 16,
      fontWeight: '700',
    },
    scroll: {
      flexShrink: 1,
    },
    scrollContent: {
      gap: spacing.sm,
      paddingBottom: spacing.sm,
    },
    centerBox: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.xxl,
      gap: spacing.sm,
    },
    helperText: {
      ...typography.footnote,
      textAlign: 'center',
    },
    sessionCard: {
      borderRadius: radius.lg,
      borderWidth: 1,
      overflow: 'hidden',
    },
    sessionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    sessionHeaderLeft: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    sessionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexWrap: 'wrap',
    },
    sessionDate: {
      ...typography.subhead,
      fontWeight: '700',
    },
    livePill: {
      borderWidth: 1,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    livePillText: {
      fontSize: 11,
      fontWeight: '700',
    },
    sessionMeta: {
      ...typography.caption,
    },
    chevron: {
      fontSize: 14,
      fontWeight: '700',
    },
    sessionBody: {
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: spacing.md,
    },
    inlineLoading: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    emptyExText: {
      ...typography.footnote,
      paddingVertical: spacing.xs,
    },
    exerciseBlock: {
      gap: spacing.xs + 2,
    },
    exerciseHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    exerciseTitle: {
      ...typography.footnote,
      fontWeight: '700',
      flex: 1,
    },
    matchTag: {
      borderWidth: 1,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    matchTagText: {
      fontSize: 11,
      fontWeight: '700',
    },
    setsList: {
      gap: spacing.xs + 2,
    },
    setRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderWidth: 1,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: spacing.sm,
    },
    setRowMain: {
      flex: 1,
      minWidth: 0,
      gap: 4,
    },
    setRowTop: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.xs + 2,
    },
    setNumberLabel: {
      ...typography.footnote,
      fontWeight: '700',
    },
    warmupTag: {
      borderRadius: radius.sm,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    warmupTagText: {
      fontSize: 10,
      fontWeight: '700',
    },
    setMetricsText: {
      ...typography.subhead,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    plannedHint: {
      ...typography.caption,
    },
    rpePill: {
      borderRadius: radius.xs,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    rpePillText: {
      fontSize: 11,
      fontWeight: '600',
    },
    vbtPill: {
      alignSelf: 'flex-start',
      borderWidth: 1,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    vbtPillText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    selectIndicator: {
      fontSize: 16,
      fontWeight: '700',
    },
  });
}
