import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@/src/components/ui';
import type { PowerLogDatabase } from '@/src/db/types';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';
import { ExerciseDemoModal, ExerciseMediaThumb } from './ExerciseMediaPreview';

export interface ProgramDayPreviewModalProps {
  visible: boolean;
  db: PowerLogDatabase | null;
  programDayId: string | null;
  weekNumber?: number | null;
  dayNumber?: number | null;
  dayTitle?: string | null;
  scheduledDate?: string | null;
  programName?: string | null;
  onClose: () => void;
  onStartWorkout?: (programDayId: string) => void | Promise<void>;
  onReschedule?: () => void;
}

interface ThemePalette {
  surface?: string;
  surfaceMuted?: string;
  borderLight?: string;
  textPrimary?: string;
  textSecondary?: string;
}

interface DayMetaRow {
  id: string;
  title: string;
  main_focus: string | null;
  estimated_duration: number | null;
  scheduled_date: string | null;
  day_number: number;
  week_number: number | null;
  program_name: string | null;
}

interface PlannedExerciseRow {
  id: string;
  order_index: number;
  target_sets: number | null;
  target_reps: number | null;
  target_rep_range: string | null;
  target_load: number | null;
  target_rpe: number | null;
  target_percent: number | null;
  notes: string | null;
  name_zh: string | null;
  name_en: string | null;
  lift_family: string | null;
  role: string | null;
  muscle_groups: string | null;
}

interface PlannedSetRow {
  id: string;
  planned_exercise_id: string;
  set_number: number;
  set_label: string | null;
  target_reps: number | null;
  target_rep_range: string | null;
  target_load: number | null;
  target_rpe: number | null;
  target_percent: number | null;
  notes: string | null;
}

interface PlannedSetPreview {
  id: string;
  setNumber: number;
  setLabel?: string;
  targetReps?: number;
  targetRepRange?: string;
  targetLoad?: number;
  targetRpe?: number;
  targetPercent?: number;
  notes?: string;
}

interface PlannedExercisePreview {
  id: string;
  orderIndex: number;
  targetSets?: number;
  targetReps?: number;
  targetRepRange?: string;
  targetLoad?: number;
  targetRpe?: number;
  targetPercent?: number;
  notes?: string;
  nameZh?: string;
  nameEn?: string;
  liftFamily?: string;
  role?: string;
  muscleGroups: string[];
  sets: PlannedSetPreview[];
}

const sp = spacing as unknown as Record<string, number>;
const rad = radius as unknown as Record<string, number>;
const typ = typography as unknown as Record<string, unknown>;

const sXs = sp.xs ?? 4;
const sSm = sp.sm ?? 8;
const sMd = sp.md ?? 12;
const sLg = sp.lg ?? 16;
const rLg = rad.lg ?? 16;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: sMd,
  },
  backdropPress: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  sheet: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '86%',
    borderRadius: 24,
    overflow: 'hidden',
    borderWidth: 1,
  },
  header: {
    paddingHorizontal: sLg,
    paddingTop: sLg,
    paddingBottom: sMd,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  pillRow: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    marginRight: sSm,
    marginBottom: sXs,
  },
  pillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 13,
  },
  programText: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: sXs,
  },
  focusText: {
    fontSize: 13,
    marginTop: sXs,
  },
  statsText: {
    fontSize: 12,
    marginTop: sSm,
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingHorizontal: sLg,
    paddingBottom: sLg,
  },
  loadingBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  emptyBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
  },
  card: {
    flexDirection: 'row',
    borderRadius: rLg,
    borderWidth: 1,
    padding: sMd,
    marginBottom: sMd,
  },
  cardBody: {
    flex: 1,
    minWidth: 0,
    marginLeft: sMd,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  indexText: {
    fontSize: 12,
    marginRight: 6,
    fontVariant: ['tabular-nums'],
  },
  nameText: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  roleBadge: {
    marginLeft: sSm,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  roleBadgeText: {
    fontSize: 10,
    fontWeight: '600',
  },
  secondaryName: {
    fontSize: 12,
    marginTop: 2,
  },
  linesWrap: {
    marginTop: sSm,
    alignItems: 'flex-start',
  },
  lineWrap: {
    maxWidth: '100%',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    marginBottom: 6,
  },
  lineText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  noteText: {
    fontSize: 12,
    fontStyle: 'italic',
    marginTop: 2,
  },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: sLg,
    paddingVertical: sMd,
    flexDirection: 'row',
    alignItems: 'center',
  },
  footerItem: {
    flex: 1,
  },
  footerGap: {
    marginRight: sSm,
  },
});

function getTypographyStyle(
  key: string,
  fallback: Record<string, unknown>,
): any {
  const base = typ[key];
  if (base && typeof base === 'object') {
    return { ...(base as Record<string, unknown>), ...fallback };
  }
  return fallback;
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function parseMuscleGroups(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      // Fall through to comma splitting.
    }
  }
  return trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function cleanNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const trimmed = notes.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) return null;
  return trimmed;
}

function roleBadge(role: string | null | undefined, isZh: boolean): string | null {
  if (!role) return null;
  switch (role) {
    case 'competition':
    case 'primary':
    case 'main':
      return isZh ? '主项' : 'Main';
    case 'variation':
      return isZh ? '变式' : 'Variation';
    case 'accessory':
      return isZh ? '辅助' : 'Accessory';
    default:
      return null;
  }
}

function buildPrescriptionLine(params: {
  count: number;
  setLabel?: string | null;
  reps?: number | null;
  repRange?: string | null;
  load?: number | null;
  rpe?: number | null;
  percent?: number | null;
  isZh: boolean;
}): string {
  const { count, setLabel, reps, repRange, load, rpe, percent, isZh } = params;
  const setWord = isZh ? '组' : 'sets';
  const repWord = isZh ? '次' : 'reps';

  const range = repRange && repRange.trim().length > 0 ? repRange.trim() : null;
  const repText = range
    ? `${range} ${repWord}`
    : reps != null
      ? `${reps} ${repWord}`
      : null;

  let line = repText ? `${count} ${setWord} × ${repText}` : `${count} ${setWord}`;

  const rawLabel = setLabel && setLabel.trim().length > 0 ? setLabel.trim() : null;
  const label = rawLabel && isZh
    ? ({
        deload: '减载',
        'top single': '顶组',
        'top set': '顶组',
        'back-off': '退阶',
        backoff: '退阶',
        working: '正式',
        warmup: '热身',
        'warm-up': '热身',
      }[rawLabel.toLowerCase()] ?? rawLabel)
    : rawLabel;
  if (label) {
    line = `${label} · ${line}`;
  }

  if (load != null) {
    line += ` @ ${trimNumber(load)} kg`;
  }
  if (rpe != null) {
    line += ` · RPE ${trimNumber(rpe)}`;
  }
  if (percent != null) {
    line += ` · ${trimNumber(percent)}%`;
  }

  return line;
}

function summarizeSets(
  exercise: PlannedExercisePreview,
  sets: PlannedSetPreview[],
  isZh: boolean,
): { lines: string[]; totalSets: number } {
  const lines: string[] = [];

  if (sets.length > 0) {
    const keyOf = (set: PlannedSetPreview): string =>
      [
        set.setLabel ?? '',
        set.targetLoad ?? '',
        set.targetReps ?? '',
        set.targetRepRange ?? '',
        set.targetRpe ?? '',
        set.targetPercent ?? '',
      ].join('|');

    let index = 0;
    while (index < sets.length) {
      const first = sets[index];
      if (!first) break;

      const key = keyOf(first);
      let count = 1;
      while (true) {
        const next = sets[index + count];
        if (!next || keyOf(next) !== key) break;
        count++;
      }

      lines.push(
        buildPrescriptionLine({
          count,
          setLabel: first.setLabel,
          reps: first.targetReps,
          repRange: first.targetRepRange,
          load: first.targetLoad,
          rpe: first.targetRpe,
          percent: first.targetPercent,
          isZh,
        }),
      );

      index += count;
    }

    return { lines, totalSets: sets.length };
  }

  const count = exercise.targetSets ?? 1;
  lines.push(
    buildPrescriptionLine({
      count,
      reps: exercise.targetReps,
      repRange: exercise.targetRepRange,
      load: exercise.targetLoad,
      rpe: exercise.targetRpe,
      percent: exercise.targetPercent,
      isZh,
    }),
  );

  return { lines, totalSets: count };
}

function mapSetRow(row: PlannedSetRow): PlannedSetPreview {
  return {
    id: row.id,
    setNumber: row.set_number,
    setLabel: row.set_label ?? undefined,
    targetReps: row.target_reps ?? undefined,
    targetRepRange: row.target_rep_range ?? undefined,
    targetLoad: row.target_load ?? undefined,
    targetRpe: row.target_rpe ?? undefined,
    targetPercent: row.target_percent ?? undefined,
    notes: row.notes ?? undefined,
  };
}

function mapExerciseRow(
  row: PlannedExerciseRow,
  sets: PlannedSetPreview[],
): PlannedExercisePreview {
  return {
    id: row.id,
    orderIndex: row.order_index,
    targetSets: row.target_sets ?? undefined,
    targetReps: row.target_reps ?? undefined,
    targetRepRange: row.target_rep_range ?? undefined,
    targetLoad: row.target_load ?? undefined,
    targetRpe: row.target_rpe ?? undefined,
    targetPercent: row.target_percent ?? undefined,
    notes: row.notes ?? undefined,
    nameZh: row.name_zh ?? undefined,
    nameEn: row.name_en ?? undefined,
    liftFamily: row.lift_family ?? undefined,
    role: row.role ?? undefined,
    muscleGroups: parseMuscleGroups(row.muscle_groups),
    sets,
  };
}

export function ProgramDayPreviewModal(props: ProgramDayPreviewModalProps) {
  const {
    visible,
    db,
    programDayId,
    weekNumber,
    dayNumber,
    dayTitle,
    scheduledDate,
    programName,
    onClose,
    onStartWorkout,
    onReschedule,
  } = props;

  const { t, i18n } = useTranslation();
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh');

  const theme = useThemeColors() as unknown as ThemePalette;
  const cSurface = theme.surface ?? '#FFFFFF';
  const cSurfaceMuted = theme.surfaceMuted ?? '#F3F4F6';
  const cBorderLight = theme.borderLight ?? '#E5E7EB';
  const cTextPrimary = theme.textPrimary ?? '#111827';
  const cTextSecondary = theme.textSecondary ?? '#6B7280';

  const closeLabel = String(
    t('workout.programDayPreview.close', {
      defaultValue: isZh ? '关闭' : 'Close',
    }),
  );
  const rescheduleLabel = String(
    t('workout.programDayPreview.reschedule', {
      defaultValue: isZh ? '调期' : 'Reschedule',
    }),
  );
  const startLabel = String(
    t('workout.programDayPreview.start', {
      defaultValue: isZh ? '开始本次训练' : 'Start Workout',
    }),
  );

  const [loading, setLoading] = useState(true);
  const [dayMeta, setDayMeta] = useState<DayMetaRow | null>(null);
  const [exercises, setExercises] = useState<PlannedExercisePreview[]>([]);
  const [demoExercise, setDemoExercise] = useState<PlannedExercisePreview | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!visible || !db || !programDayId) {
      setLoading(false);
      if (!visible) {
        setDemoExercise(null);
      }
      return () => {
        cancelled = true;
      };
    }

    const dayId = programDayId;
    const database = db;

    const run = async () => {
      setLoading(true);
      setDayMeta(null);
      setExercises([]);

      try {
        const [metaRow, exerciseRows, setRows] = await Promise.all([
          database.getFirstAsync<DayMetaRow>(
            `SELECT pd.id, pd.title, pd.main_focus, pd.estimated_duration, pd.scheduled_date, pd.day_number, pw.week_number, p.name AS program_name FROM program_days pd LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id LEFT JOIN programs p ON p.id = pw.program_id WHERE pd.id = ? LIMIT 1`,
            [dayId],
          ),
          database.getAllAsync<PlannedExerciseRow>(
            `SELECT pe.id, pe.order_index, pe.target_sets, pe.target_reps, pe.target_rep_range, pe.target_load, pe.target_rpe, pe.target_percent, pe.notes, e.name_zh, e.name_en, e.lift_family, e.role, e.muscle_groups FROM planned_exercises pe INNER JOIN exercises e ON e.id = pe.exercise_id WHERE pe.program_day_id = ? ORDER BY pe.order_index ASC`,
            [dayId],
          ),
          database.getAllAsync<PlannedSetRow>(
            `SELECT ps.id, ps.planned_exercise_id, ps.set_number, ps.set_label, ps.target_reps, ps.target_rep_range, ps.target_load, ps.target_rpe, ps.target_percent, ps.notes FROM planned_sets ps INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id WHERE pe.program_day_id = ? ORDER BY pe.order_index ASC, ps.set_number ASC`,
            [dayId],
          ),
        ]);

        if (cancelled) return;

        const setsByExercise = new Map<string, PlannedSetPreview[]>();
        for (const setRow of setRows) {
          const list = setsByExercise.get(setRow.planned_exercise_id) ?? [];
          list.push(mapSetRow(setRow));
          setsByExercise.set(setRow.planned_exercise_id, list);
        }

        const mappedExercises = exerciseRows.map((row) =>
          mapExerciseRow(row, setsByExercise.get(row.id) ?? []),
        );

        setDayMeta(metaRow ?? null);
        setExercises(mappedExercises);
      } catch {
        if (!cancelled) {
          setDayMeta(null);
          setExercises([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [visible, db, programDayId]);

  const { items, totalSets } = useMemo(() => {
    const mapped = exercises.map((exercise) => ({
      exercise,
      summary: summarizeSets(exercise, exercise.sets, isZh),
    }));

    return {
      items: mapped,
      totalSets: mapped.reduce((total, item) => total + item.summary.totalSets, 0),
    };
  }, [exercises, isZh]);

  const week = dayMeta?.week_number ?? weekNumber ?? null;
  const day = dayMeta?.day_number ?? dayNumber ?? null;
  const dateStr = dayMeta?.scheduled_date ?? scheduledDate ?? null;
  const title = dayMeta?.title ?? dayTitle ?? null;
  const focus = dayMeta?.main_focus ?? null;
  const program = dayMeta?.program_name ?? programName ?? null;
  const estimatedDuration = dayMeta?.estimated_duration ?? null;

  let weekDayLabel: string | null = null;
  if (week != null && day != null) {
    weekDayLabel = isZh ? `第 ${week} 周 · 第 ${day} 天` : `Week ${week} · Day ${day}`;
  } else if (week != null) {
    weekDayLabel = isZh ? `第 ${week} 周` : `Week ${week}`;
  } else if (day != null) {
    weekDayLabel = isZh ? `第 ${day} 天` : `Day ${day}`;
  }

  const displayTitle = title ?? (isZh ? '训练日预览' : 'Day Preview');

  const statsParts: string[] = [];
  statsParts.push(isZh ? `共 ${exercises.length} 个动作` : `${exercises.length} exercises`);
  if (totalSets > 0) {
    statsParts.push(isZh ? `${totalSets} 组` : `${totalSets} sets`);
  }
  const estimatedMinutes =
    estimatedDuration ?? (totalSets > 0 ? Math.round(totalSets * 3) : null);
  if (estimatedMinutes != null && estimatedMinutes > 0) {
    statsParts.push(
      isZh ? `约 ~${estimatedMinutes} 分钟` : `~${estimatedMinutes} min`,
    );
  }
  const statsText = statsParts.join(' · ');

  const titleStyle = getTypographyStyle('title', {
    fontSize: 20,
    fontWeight: '700',
    marginTop: sXs,
  });

  const hasStart = !!onStartWorkout && !!programDayId;

  const handleClose = () => {
    setDemoExercise(null);
    onClose();
  };

  const handleStart = () => {
    if (!programDayId) return;
    handleClose();
    void onStartWorkout?.(programDayId);
  };

  return (
    <>
      <Modal visible={visible} animationType="fade" transparent onRequestClose={handleClose}>
        <View style={styles.backdrop}>
          <Pressable
            onPress={handleClose}
            style={styles.backdropPress}
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
          />

          <View
            style={[
              styles.sheet,
              {
                backgroundColor: cSurface,
                borderColor: cBorderLight,
              },
            ]}
          >
            <View style={styles.header}>
              <View style={styles.headerRow}>
                <View style={styles.pillRow}>
                  {weekDayLabel ? (
                    <View
                      style={[
                        styles.pill,
                        {
                          backgroundColor: cSurfaceMuted,
                          borderColor: cBorderLight,
                        },
                      ]}
                    >
                      <Text style={[styles.pillText, { color: cTextSecondary }]}>
                        {weekDayLabel}
                      </Text>
                    </View>
                  ) : null}

                  {dateStr ? (
                    <View
                      style={[
                        styles.pill,
                        {
                          backgroundColor: cSurfaceMuted,
                          borderColor: cBorderLight,
                        },
                      ]}
                    >
                      <Text style={[styles.pillText, { color: cTextSecondary }]}>
                        {dateStr}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Pressable
                  onPress={handleClose}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={closeLabel}
                  style={styles.closeButton}
                >
                  <Text style={[styles.closeText, { color: cTextSecondary }]}>
                    {closeLabel}
                  </Text>
                </Pressable>
              </View>

              {program ? (
                <Text
                  numberOfLines={1}
                  style={[styles.programText, { color: cTextSecondary }]}
                >
                  {program}
                </Text>
              ) : null}

              <Text style={[titleStyle, { color: cTextPrimary }]}>{displayTitle}</Text>

              {focus ? (
                <Text style={[styles.focusText, { color: cTextSecondary }]}>
                  {focus}
                </Text>
              ) : null}

              {!loading ? (
                <Text style={[styles.statsText, { color: cTextSecondary }]}>
                  {statsText}
                </Text>
              ) : null}
            </View>

            <ScrollView
              style={styles.scroll}
              nestedScrollEnabled
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator={false}
            >
              {loading ? (
                <View style={styles.loadingBox}>
                  <ActivityIndicator color={cTextSecondary} />
                </View>
              ) : items.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={[styles.emptyText, { color: cTextSecondary }]}>
                    {isZh ? '该训练日暂无动作安排' : 'No exercises planned for this day'}
                  </Text>
                </View>
              ) : (
                items.map(({ exercise, summary }, index) => {
                  const primaryName = isZh
                    ? exercise.nameZh || exercise.nameEn || '—'
                    : exercise.nameEn || exercise.nameZh || '—';
                  const secondaryCandidate = isZh ? exercise.nameEn : exercise.nameZh;
                  const secondaryName =
                    secondaryCandidate && secondaryCandidate !== primaryName
                      ? secondaryCandidate
                      : null;
                  const badge = roleBadge(exercise.role, isZh);
                  const note = cleanNotes(exercise.notes);

                  return (
                    <View
                      key={exercise.id}
                      style={[
                        styles.card,
                        {
                          backgroundColor: cSurface,
                          borderColor: cBorderLight,
                        },
                      ]}
                    >
                      <ExerciseMediaThumb
                        nameEn={exercise.nameEn}
                        liftFamily={exercise.liftFamily}
                        size={46}
                        showPlayBadge
                        onPress={() => setDemoExercise(exercise)}
                      />

                      <View style={styles.cardBody}>
                        <View style={styles.nameRow}>
                          <Text style={[styles.indexText, { color: cTextSecondary }]}>
                            {index + 1}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.nameText, { color: cTextPrimary }]}
                          >
                            {primaryName}
                          </Text>
                          {badge ? (
                            <View
                              style={[
                                styles.roleBadge,
                                {
                                  backgroundColor: cSurfaceMuted,
                                  borderColor: cBorderLight,
                                },
                              ]}
                            >
                              <Text
                                style={[styles.roleBadgeText, { color: cTextSecondary }]}
                              >
                                {badge}
                              </Text>
                            </View>
                          ) : null}
                        </View>

                        {secondaryName ? (
                          <Text
                            numberOfLines={1}
                            style={[styles.secondaryName, { color: cTextSecondary }]}
                          >
                            {secondaryName}
                          </Text>
                        ) : null}

                        <View style={styles.linesWrap}>
                          {summary.lines.map((line, lineIndex) => (
                            <View
                              key={`${exercise.id}-line-${lineIndex}`}
                              style={[
                                styles.lineWrap,
                                { backgroundColor: cSurfaceMuted },
                              ]}
                            >
                              <Text
                                style={[styles.lineText, { color: cTextPrimary }]}
                              >
                                {line}
                              </Text>
                            </View>
                          ))}
                        </View>

                        {note ? (
                          <Text
                            numberOfLines={3}
                            style={[styles.noteText, { color: cTextSecondary }]}
                          >
                            {note}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: cBorderLight }]}>
              {onReschedule ? (
                <View
                  style={[styles.footerItem, hasStart ? styles.footerGap : undefined]}
                >
                  <Button
                    title={rescheduleLabel}
                    variant="secondary"
                    fullWidth
                    onPress={onReschedule}
                  />
                </View>
              ) : null}

              {hasStart ? (
                <View style={styles.footerItem}>
                  <Button
                    title={startLabel}
                    variant="primary"
                    fullWidth
                    onPress={handleStart}
                  />
                </View>
              ) : null}

              {!onReschedule && !hasStart ? (
                <View style={styles.footerItem}>
                  <Button
                    title={closeLabel}
                    variant="secondary"
                    fullWidth
                    onPress={handleClose}
                  />
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>

      <ExerciseDemoModal
        visible={!!demoExercise}
        onClose={() => setDemoExercise(null)}
        nameEn={demoExercise?.nameEn ?? demoExercise?.nameZh ?? ''}
        nameZh={demoExercise?.nameZh}
        liftFamily={demoExercise?.liftFamily}
        muscleTags={demoExercise?.muscleGroups}
      />
    </>
  );
}
