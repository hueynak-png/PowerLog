import { createElement, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, GeminiBackdrop, SectionHeader, TextField } from '@/src/components/ui';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import type { CurrentCycle, ProgramDay, WorkoutSession } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { deleteWorkoutSession, getWorkoutsByDate, getWorkoutsByMonth } from '@/src/repositories';
import {
  getCurrentCycle,
  getDefaultScheduleOffsets,
  getProgramDays,
  getProgramWeeks,
  getRestDayByDate,
  getRestDaysByMonth,
  getScheduledProgramDaysByDate,
  getUncompletedScheduledDates,
  markDateAsRestDayAndShift,
  removeRestDay,
  rescheduleProgramDayCascade,
  rescheduleSingleProgramDay,
  scheduleProgramFromDate,
  setRestDay,
  type RestDayEntry,
} from '@/src/repositories/programRepository';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTranslation } from 'react-i18next';
import i18n from '@/src/i18n';

import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

const getToday = () => formatLocalDate(new Date());

const getDaysInMonth = (year: number, month: number): number =>
  new Date(year, month, 0).getDate();

const getFirstDayOffset = (year: number, month: number): number => {
  const day = new Date(year, month - 1, 1).getDay();
  return day === 0 ? 6 : day - 1;
};

const formatMonthYear = (year: number, month: number): string =>
  new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'long' }).format(new Date(year, month - 1));

const formatDuration = (seconds: number): string => {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

const shiftDateByDays = (dateStr: string, delta: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + delta);
  return formatLocalDate(date);
};

type ThemeColors = ReturnType<typeof useThemeColors>;

export function CalendarScreen() {
  const db = useDatabase();
  const router = useRouter();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);
  const startWorkoutFromProgram = useActiveWorkoutStore((state) => state.startWorkoutFromProgram);
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  const today = getToday();
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [month, setMonth] = useState(() => new Date().getMonth() + 1);
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [monthWorkouts, setMonthWorkouts] = useState<WorkoutSession[]>([]);
  const [monthRestDays, setMonthRestDays] = useState<RestDayEntry[]>([]);
  const [dayWorkouts, setDayWorkouts] = useState<WorkoutSession[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [activeCycle, setActiveCycle] = useState<CurrentCycle | null>(null);
  const [selectedRestDay, setSelectedRestDay] = useState<RestDayEntry | null>(null);
  const [scheduledDays, setScheduledDays] = useState<Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>>([]);
  const [previewDay, setPreviewDay] = useState<(ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }) | null>(null);

  // Range selection state
  const [isRangeMode, setIsRangeMode] = useState(false);
  const [rangeStart, setRangeStart] = useState<string | null>(null);
  const [rangeEnd, setRangeEnd] = useState<string | null>(null);
  const [showReschedulePicker, setShowReschedulePicker] = useState(false);
  const [rescheduleDayId, setRescheduleDayId] = useState<string | null>(null);
  const [customRescheduleDate, setCustomRescheduleDate] = useState('');
  const [rescheduleDayLabel, setRescheduleDayLabel] = useState('');
  const [rescheduleOriginalDate, setRescheduleOriginalDate] = useState('');
  const [rescheduleScope, setRescheduleScope] = useState<'single' | 'cascade'>('single');

  // Load workouts + rest days for current month
  useEffect(() => {
    if (!db) return;
    Promise.all([
      getWorkoutsByMonth(db, year, month),
      getRestDaysByMonth(db, year, month),
    ]).then(([workouts, restDays]) => {
      setMonthWorkouts(workouts);
      setMonthRestDays(restDays);
    });
  }, [db, year, month, refreshKey]);

  // Refresh month workouts when tab regains focus (after completing a workout or setting a Rest Day on Home)
  useFocusEffect(
    useCallback(() => {
      if (!db) return;
      getWorkoutsByMonth(db, year, month).then(setMonthWorkouts);
      setRefreshKey((k) => k + 1);
    }, [db, year, month]),
  );

  // Load active cycle + auto-repair + scheduled dates for month
  useEffect(() => {
    if (!db) return;
    (async () => {
      const cycle = await getCurrentCycle(db);
      setActiveCycle(cycle);
      if (cycle) {
        // Auto-repair: schedule if needed
        const weeks = await getProgramWeeks(db, cycle.programId);
        if (weeks.length > 0) {
          const firstWeekDays = await getProgramDays(db, weeks[0].id);
          if (firstWeekDays.length > 0 && !firstWeekDays[0].scheduledDate) {
            await scheduleProgramFromDate(db, cycle.programId, getToday(), cycle.trainingDaysPerWeek);
            setRefreshKey((k) => k + 1);
          }
        }
      }
    })();
  }, [db]);

  // Load workouts + scheduled program days + rest day for selected date
  useEffect(() => {
    if (!db || !selectedDate) return;
    Promise.all([
      getWorkoutsByDate(db, selectedDate),
      getScheduledProgramDaysByDate(db, selectedDate),
      getRestDayByDate(db, selectedDate),
    ]).then(([workouts, scheduled, restDay]) => {
      setDayWorkouts(workouts);
      setScheduledDays(scheduled);
      setSelectedRestDay(restDay ?? null);
      console.log(`[Calendar] ${selectedDate}: ${workouts.length} completed, ${scheduled.length} scheduled`);
    });
  }, [db, selectedDate, monthWorkouts, refreshKey]);

  // Collect dates with uncompleted scheduled days for calendar dots (from the current active program)
  const [scheduledMonthDates, setScheduledMonthDates] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!db) return;
    getCurrentCycle(db).then(async (cycle) => {
      if (!cycle) { setScheduledMonthDates(new Set()); return; }
      const dates = await getUncompletedScheduledDates(db, cycle.programId);
      setScheduledMonthDates(new Set(dates));
    });
  }, [db, dayWorkouts, scheduledDays, refreshKey]);

  const workoutDates = new Set(monthWorkouts.map((w) => w.date));
  const restDates = new Set(monthRestDays.map((r) => r.date));
  const scheduledDates = scheduledMonthDates;
  const daysInMonth = getDaysInMonth(year, month);
  const firstDayOffset = getFirstDayOffset(year, month);

  const prevMonth = () => {
    if (month === 1) { setYear(year - 1); setMonth(12); }
    else setMonth(month - 1);
  };
  const nextMonth = () => {
    if (month === 12) { setYear(year + 1); setMonth(1); }
    else setMonth(month + 1);
  };

  const isPastDate = selectedDate < today;

  const handleDatePress = (dateStr: string) => {
    if (!isRangeMode) {
      setSelectedDate(dateStr);
      return;
    }
    if (!rangeStart) {
      setRangeStart(dateStr);
    } else if (!rangeEnd) {
      if (dateStr < rangeStart) {
        setRangeEnd(rangeStart);
        setRangeStart(dateStr);
      } else {
        setRangeEnd(dateStr);
      }
    } else {
      setRangeStart(dateStr);
      setRangeEnd(null);
    }
  };

  const handleCancelRange = () => {
    setIsRangeMode(false);
    setRangeStart(null);
    setRangeEnd(null);
  };

  const handleGenerateReview = () => {
    if (!rangeStart || !rangeEnd) return;
    const start = rangeStart < rangeEnd ? rangeStart : rangeEnd;
    const end = rangeStart < rangeEnd ? rangeEnd : rangeStart;
    router.push({
      pathname: '/review',
      params: { startDate: start, endDate: end },
    } as Href);
  };

  const isInRange = (date: string, start: string | null, end: string | null): boolean =>
    start !== null && end !== null && date > start && date < end;

  const rangeComplete = rangeStart !== null && rangeEnd !== null;

  const handleStartWorkout = useCallback(async (date: string) => {
    if (!db) return;
    // Single scheduled day → auto-start
    if (scheduledDays.length === 1) {
      await startWorkoutFromProgram(db, scheduledDays[0].id);
      const sessionId = useActiveWorkoutStore.getState().session?.id;
      if (sessionId) router.push(`/workout/${sessionId}` as Href);
      return;
    }
    // Multiple scheduled days → show selection dialog
    if (scheduledDays.length > 1) {
      const buttons: Array<{ text: string; onPress: () => void; style?: 'cancel' | 'default' | 'destructive' }> = [
        ...scheduledDays.slice(0, 5).map((sd) => ({
          text: `${sd.programName} – Week ${sd.weekNumber} Day ${sd.dayNumber}`,
          onPress: async () => {
            await startWorkoutFromProgram(db, sd.id);
            const sessionId = useActiveWorkoutStore.getState().session?.id;
            if (sessionId) router.push(`/workout/${sessionId}` as Href);
          },
        })),
        { text: t('common.cancel'), style: 'cancel' as const, onPress: () => {} },
      ];
      Alert.alert(
        t('calendar.selectPlan'),
        t('calendar.multiplePlansHint', { count: scheduledDays.length }),
        buttons,
      );
      return;
    }
    // No scheduled days → free training
    await startWorkout(db, date);
    const sessionId = useActiveWorkoutStore.getState().session?.id;
    if (sessionId) router.push(`/workout/${sessionId}` as Href);
  }, [db, router, startWorkout, startWorkoutFromProgram, scheduledDays, t]);

  const handleStartScheduledWorkout = useCallback(async (programDayId: string) => {
    if (!db) return;
    await startWorkoutFromProgram(db, programDayId);
    const sessionId = useActiveWorkoutStore.getState().session?.id;
    if (sessionId) router.push(`/workout/${sessionId}` as Href);
  }, [db, router, startWorkoutFromProgram]);

  const closeRescheduleModal = useCallback(() => {
    setShowReschedulePicker(false);
    setRescheduleDayId(null);
    setCustomRescheduleDate('');
    setRescheduleDayLabel('');
    setRescheduleOriginalDate('');
    setRescheduleScope('single');
  }, []);

  const handleReschedule = useCallback((sd: ProgramDay & { weekNumber: number }) => {
    setRescheduleDayId(sd.id);
    setRescheduleDayLabel(`第 ${sd.weekNumber} 周 第 ${sd.dayNumber} 天 · ${sd.title}`);
    const orig = sd.scheduledDate ?? selectedDate;
    setRescheduleOriginalDate(orig);
    setCustomRescheduleDate(orig);
    setRescheduleScope('single');
    setShowReschedulePicker(true);
  }, [selectedDate]);

  const handleConfirmReschedule = useCallback(async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customRescheduleDate)) {
      showAlert('日期格式错误', '请输入 YYYY-MM-DD 格式');
      return;
    }
    if (!db || !rescheduleDayId) return;

    const targetDate = customRescheduleDate;
    try {
      let message = `已将「${rescheduleDayLabel}」从 ${rescheduleOriginalDate} 调整到 ${targetDate}。`;

      if (rescheduleScope === 'single') {
        await rescheduleSingleProgramDay(db, {
          programDayId: rescheduleDayId,
          targetDate,
        });
      } else {
        const r = await rescheduleProgramDayCascade(db, {
          programDayId: rescheduleDayId,
          mode: 'custom_date',
          targetDate,
          scheduleOffsets: getDefaultScheduleOffsets(activeCycle?.trainingDaysPerWeek),
        });
        const changeLines = r.firstChanges
          .slice(0, 4)
          .map((c) => `${c.label}: ${c.from} → ${c.to}`)
          .join('\n');
        message = `已按每周 ${activeCycle?.trainingDaysPerWeek ?? 3} 练节奏联动重排 ${r.affectedCount} 个训练日${r.historyCreatedCount ? `（${r.historyCreatedCount} 条记录）` : ''}。${changeLines ? `\n${changeLines}` : ''}`;
      }

      const target = parseLocalDate(targetDate);
      const targetYear = target.getFullYear();
      const targetMonth = target.getMonth() + 1;
      if (targetYear !== year || targetMonth !== month) {
        setYear(targetYear);
        setMonth(targetMonth);
      }
      setSelectedDate(targetDate);
      setRefreshKey((k) => k + 1);
      closeRescheduleModal();
      showAlert('已调整日期', message);
    } catch (e) {
      showAlert('调期失败', e instanceof Error ? e.message : 'Unknown error');
    }
  }, [
    activeCycle?.trainingDaysPerWeek,
    closeRescheduleModal,
    customRescheduleDate,
    db,
    month,
    rescheduleDayId,
    rescheduleDayLabel,
    rescheduleOriginalDate,
    rescheduleScope,
    year,
  ]);

  const handleMarkRestDay = useCallback(async () => {
    if (!db) return;
    if (scheduledDays.length > 0) {
      confirmAction(
        '设为休息日',
        `将 ${selectedDate} 设为休息日，并自动把当天及后续未完成计划顺延？`,
        async () => {
          const res = await markDateAsRestDayAndShift(db, selectedDate, { reason: '主动设为休息日' });
          if (res.shiftedCount > 0 && res.nextDate) {
            showAlert('已设为休息日', `已将该课次及后续共 ${res.shiftedCount} 个训练日顺延，下一练为 ${res.nextDate}。`);
          }
          setRefreshKey((k) => k + 1);
        },
      );
    } else {
      await setRestDay(db, selectedDate, isPastDate ? '未练 · 设为休息日' : '计划休息日');
      setRefreshKey((k) => k + 1);
    }
  }, [db, isPastDate, scheduledDays.length, selectedDate]);

  const handleRemoveRestDay = useCallback(async () => {
    if (!db) return;
    await removeRestDay(db, selectedDate);
    setRefreshKey((k) => k + 1);
  }, [db, selectedDate]);

  const handleDeleteWorkout = useCallback(async (session: WorkoutSession) => {
    if (!db) return;
    confirmAction(
      t('common.deleteWorkout'),
      t('common.deleteWorkoutConfirm', { date: session.date }),
      async () => {
        await deleteWorkoutSession(db, session.id);
        setDayWorkouts((prev) => prev.filter((w) => w.id !== session.id));
        setMonthWorkouts((prev) => prev.filter((w) => w.id !== session.id));
      },
    );
  }, [db]);

  const completedCount = dayWorkouts.filter((w) => Boolean(w.endedAt || w.durationSeconds)).length;
  const inProgressCount = dayWorkouts.length - completedCount;

  return (
    <GeminiBackdrop>
    <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: spacing.dockBottomInset + 48 + insets.bottom }]} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: insets.top + spacing.xs }]}>
          <Text style={styles.eyebrow}>{t('calendar.trainingHistory')}</Text>
          <Text style={styles.title}>{t('nav.calendar')}</Text>
          <Text style={styles.subtitle}>{t('calendar.reviewCompletedSessions')}</Text>
        </View>

        {/* Month navigation */}
        <Card variant="elevated" style={styles.calendarCard} padding={spacing.md}>
          <View style={styles.monthNav}>
            <Pressable onPress={prevMonth} style={styles.navBtn}>
              <Text style={styles.navBtnText}>‹</Text>
            </Pressable>
            <View style={styles.monthTitleBlock}>
              <Text style={styles.monthKicker}>{t('calendar.monthView')}</Text>
              <Text style={styles.monthTitle}>{formatMonthYear(year, month)}</Text>
            </View>
            <Pressable onPress={nextMonth} style={styles.navBtn}>
              <Text style={styles.navBtnText}>›</Text>
            </Pressable>
          </View>

          {/* Weekday headers */}
          <View style={styles.weekRow}>
            {WEEKDAYS.map((d) => (
              <Text key={d} style={styles.weekday}>{t(`weekdays.${d}`)}</Text>
            ))}
          </View>

          {/* Calendar grid */}
          <View style={styles.grid}>
            {Array.from({ length: firstDayOffset }).map((_, i) => (
              <View key={`empty-${i}`} style={styles.dayCell} />
            ))}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const hasWorkout = workoutDates.has(dateStr);
              const hasScheduled = scheduledDates.has(dateStr);
              const isRestDay = restDates.has(dateStr);
              const isSelected = dateStr === selectedDate;
              const isToday = dateStr === today;
              return (
                <Pressable
                  key={dateStr}
                  testID={`calendar-date-${dateStr}`}
                  style={[
                    styles.dayCell,
                    isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr) && styles.dayCellSelected,
                    isRangeMode && isInRange(dateStr, rangeStart, rangeEnd) && styles.dayCellInRange,
                    !isRangeMode && isToday && styles.dayCellToday,
                    !isRangeMode && isSelected && styles.dayCellSelected,
                  ]}
                  onPress={() => handleDatePress(dateStr)}
                >
                  <Text style={[
                    styles.dayText,
                    isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr) && styles.dayTextSelected,
                    !isRangeMode && isToday && !isSelected && styles.dayTextToday,
                    !isRangeMode && isSelected && styles.dayTextSelected,
                  ]}>{day}</Text>
                  {hasWorkout && (
                    <View style={[
                      styles.dot,
                      (isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr)) && styles.dotSelected,
                      (!isRangeMode && isSelected) && styles.dotSelected,
                    ]} />
                  )}
                  {!hasWorkout && hasScheduled && (
                    <View style={[
                      styles.scheduledDot,
                      (!isRangeMode && isSelected) && styles.dotSelected,
                    ]} />
                  )}
                  {!hasWorkout && !hasScheduled && isRestDay && (
                    <View style={[
                      styles.restDot,
                      (!isRangeMode && isSelected) && styles.dotSelected,
                    ]} />
                  )}
                </Pressable>
              );
            })}
          </View>

          {/* Legend */}
          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.success }]} />
              <Text style={styles.legendLabel}>已完成</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.accent }]} />
              <Text style={styles.legendLabel}>计划训练</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.warning }]} />
              <Text style={styles.legendLabel}>休息日</Text>
            </View>
          </View>
        </Card>

        {/* Range mode toggle */}
        <View style={styles.rangeToggleRow}>
          {isRangeMode ? (
            <Button title={t('calendar.cancelRange')} onPress={handleCancelRange} variant="secondary" size="sm" />
          ) : (
            <Button title={t('calendar.selectRange')} onPress={() => setIsRangeMode(true)} variant="secondary" size="sm" />
          )}
        </View>

        {/* Range mode info */}
        {isRangeMode && !rangeComplete && (
          <Card variant="tonal" style={styles.rangeInfoCard}>
            <Text style={styles.rangeHint}>
              {!rangeStart ? t('calendar.rangeStartHint') : t('calendar.rangeEndHint')}
            </Text>
            {rangeStart && (
              <Text style={styles.rangeText}>{rangeStart} → ...</Text>
            )}
          </Card>
        )}

        {/* Range complete: show generate button */}
        {rangeComplete && (
          <View style={{ gap: spacing.sm }}>
            <Card variant="tonal" style={styles.rangeInfoCard}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rangeText}>
                  {t('calendar.selectedRange', { start: rangeStart, end: rangeEnd })}
                </Text>
              </View>
              <Pressable onPress={handleCancelRange}>
                <Text style={styles.clearRangeText}>{t('calendar.clearRange')}</Text>
              </Pressable>
            </Card>
            <Button
              title={t('calendar.generateReviewForRange', { start: rangeStart, end: rangeEnd })}
              onPress={handleGenerateReview}
              fullWidth
            />
          </View>
        )}

        {/* Selected date detail — hide in range mode */}
        {!isRangeMode && (
          <>
            {/* Scheduled program days — show FIRST */}
            {scheduledDays.length > 0 && (
              <>
                <SectionHeader title="计划训练" subtitle={`${scheduledDays.length} 个计划训练日`} />
                {scheduledDays.map((sd) => (
                  <Card key={sd.id} variant="elevated" testID="scheduled-card" style={styles.workoutCard}>
                    <Pressable
                      style={{ flex: 1 }}
                      onPress={() => setPreviewDay(sd)}
                      testID={`scheduled-card-preview-area-${sd.id}`}
                    >
                      <Text style={styles.workoutTime}>{sd.programName}</Text>
                      <Text style={styles.workoutMeta}>
                        {`第 ${sd.weekNumber} 周 · 第 ${sd.dayNumber} 天 · ${sd.title}${sd.exerciseCount > 0 ? ` · ${sd.exerciseCount} 个动作` : ''}`}
                      </Text>
                      {sd.mainFocus && <Text style={styles.workoutMeta}>{sd.mainFocus}</Text>}
                      {sd.estimatedDuration && <Text style={styles.workoutMeta}>约 {sd.estimatedDuration} 分钟</Text>}
                      <Text style={styles.previewHint}>
                        {sd.exerciseCount > 0
                          ? `查看全部 ${sd.exerciseCount} 个动作 ›`
                          : '点击查看完整动作课表 ›'}
                      </Text>
                    </Pressable>
                    <View style={styles.scheduledActionBar}>
                      <View style={styles.scheduledActionItem}>
                        <Button
                          title="预览"
                          size="sm"
                          variant="secondary"
                          testID="scheduled-card-preview-btn"
                          onPress={() => setPreviewDay(sd)}
                          fullWidth
                        />
                      </View>
                      <View style={styles.scheduledActionItem}>
                        <Button
                          title="调期"
                          size="sm"
                          variant="secondary"
                          testID="scheduled-card-reschedule-btn"
                          onPress={() => handleReschedule(sd)}
                          fullWidth
                        />
                      </View>
                      <View style={styles.scheduledActionItem}>
                        <Button
                          title="开始"
                          size="sm"
                          variant="primary"
                          testID="scheduled-card-start-btn"
                          onPress={() => void handleStartScheduledWorkout(sd.id)}
                          fullWidth
                        />
                      </View>
                    </View>
                  </Card>
                ))}
              </>
            )}

            {/* Completed workouts */}
            <SectionHeader
              title={selectedDate === today ? t('common.today') : selectedDate}
              subtitle={`${completedCount} 已完成${inProgressCount > 0 ? ` · ${inProgressCount} 进行中` : ''} · ${scheduledDays.length} 计划`}
            />
            {selectedRestDay && (
              <Card variant="tonal" style={styles.workoutCard}>
                <View style={styles.workoutRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.workoutTime, styles.restDayBadgeText]}>休息日 · 主动恢复</Text>
                    <Text style={styles.workoutMeta}>
                      {selectedRestDay.reason || '按计划休整，保持日常步数与蛋白摄入。'}
                    </Text>
                  </View>
                  <Button
                    title="取消休息日"
                    size="sm"
                    variant="secondary"
                    onPress={() => void handleRemoveRestDay()}
                  />
                </View>
              </Card>
            )}
            {dayWorkouts.length > 0 ? (
              dayWorkouts.map((workout) => (
                <Card key={workout.id} variant="outlined" style={styles.workoutCard}>
                  <View style={styles.workoutRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.workoutTime}>
                        {new Date(workout.startedAt).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}
                      </Text>
                      <Text style={styles.workoutMeta}>
                        {workout.durationSeconds ? formatDuration(workout.durationSeconds) : t('common.inProgress')}
                        {workout.totalVolume ? ` · ${Math.round(workout.totalVolume)} kg` : ''}
                        {workout.completionRate != null ? ` · ${Math.round(workout.completionRate * 100)}%` : ''}
                      </Text>
                    </View>
                    <View style={styles.workoutActions}>
                      <Button title={t('common.view')} size="sm" variant="secondary"
                        onPress={() => router.push(`/workout/${workout.id}` as Href)} />
                      <Button title={t('common.delete')} size="sm" variant="dangerSoft"
                        onPress={() => void handleDeleteWorkout(workout)} />
                    </View>
                  </View>
                </Card>
              ))
            ) : scheduledDays.length === 0 && !selectedRestDay ? (
              <Card variant="tonal" style={styles.workoutCard}>
                <Text style={styles.emptyText}>当天无训练安排</Text>
              </Card>
            ) : null}

            <Button
              title={
                scheduledDays.length > 1
                  ? `${t('calendar.selectPlan')} (${scheduledDays.length})`
                  : isPastDate && scheduledDays.length === 0
                    ? `补录 ${selectedDate} 的训练`
                    : t('calendar.startWorkoutFor', { date: selectedDate === today ? t('common.today') : selectedDate })
              }
              onPress={() => void handleStartWorkout(selectedDate)}
              disabled={!db}
              fullWidth
            />

            {completedCount === 0 && !selectedRestDay && (
              <Button
                title={scheduledDays.length > 0 ? '将当天设为休息日（自动顺延计划）' : '将该日标记为休息日'}
                variant="secondary"
                fullWidth
                onPress={() => void handleMarkRestDay()}
              />
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>

    {/* Reschedule modal */}
    <Modal
      visible={showReschedulePicker}
      animationType="fade"
      transparent
      onRequestClose={closeRescheduleModal}
    >
      <SafeAreaView style={styles.modalOverlay}>
        <Pressable
          accessibilityRole="button"
          style={StyleSheet.absoluteFill}
          onPress={closeRescheduleModal}
        />
        <View style={styles.rescheduleCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>调整训练日期</Text>
            <Pressable
              accessibilityRole="button"
              style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}
              onPress={closeRescheduleModal}
            >
              <Text style={styles.cancelText}>取消</Text>
            </Pressable>
          </View>

          <View style={styles.rescheduleContext}>
            <Text style={styles.rescheduleContextTitle}>{rescheduleDayLabel}</Text>
            <Text style={styles.rescheduleContextMeta}>原定日期：{rescheduleOriginalDate}</Text>
          </View>

          {rescheduleOriginalDate ? (
            <View style={styles.quickShiftRow}>
              {[
                { label: '提前 1 天', delta: -1 },
                { label: '延后 1 天', delta: 1 },
                { label: '延后 2 天', delta: 2 },
              ].map(({ label, delta }) => {
                const shifted = shiftDateByDays(rescheduleOriginalDate, delta);
                const active = customRescheduleDate === shifted;
                return (
                  <Pressable
                    key={label}
                    style={[styles.quickShiftChip, active && styles.quickShiftChipActive]}
                    onPress={() => setCustomRescheduleDate(shifted)}
                  >
                    <Text style={[styles.quickShiftChipText, active && styles.quickShiftChipTextActive]}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {Platform.OS === 'web' ? (
            <>
              <Text style={styles.formLabel}>目标日期</Text>
              {createElement('input', {
                type: 'date',
                value: customRescheduleDate,
                onChange: (e: { target: { value: string } }) => setCustomRescheduleDate(e.target.value),
                style: {
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: 12,
                  borderRadius: radius.md,
                  border: `1px solid ${theme.primarySoft}`,
                  backgroundColor: theme.background,
                  color: theme.textPrimary,
                  fontSize: 16,
                },
              } as any)}
            </>
          ) : (
            <TextField
              label="目标日期"
              value={customRescheduleDate}
              onChangeText={setCustomRescheduleDate}
              placeholder="2026-07-01"
            />
          )}

          <Text style={styles.formLabel}>调整方式</Text>
          <View style={styles.scopeRow}>
            <Pressable
              style={[styles.scopePill, rescheduleScope === 'single' && styles.scopePillActive]}
              onPress={() => setRescheduleScope('single')}
            >
              <Text style={[styles.scopePillText, rescheduleScope === 'single' && styles.scopePillTextActive]}>
                仅调这一天
              </Text>
            </Pressable>
            <Pressable
              style={[styles.scopePill, rescheduleScope === 'cascade' && styles.scopePillActive]}
              onPress={() => setRescheduleScope('cascade')}
            >
              <Text style={[styles.scopePillText, rescheduleScope === 'cascade' && styles.scopePillTextActive]}>
                联动后续课次
              </Text>
            </Pressable>
          </View>
          <Text style={styles.scopeHint}>
            {rescheduleScope === 'single'
              ? '只修改本课次日期，其余训练日保持原排期不变。'
              : `按每周 ${activeCycle?.trainingDaysPerWeek ?? 3} 练节奏，自动重排本课次及后续未完成训练。`}
          </Text>

          <Button
            title="确认调期"
            onPress={() => void handleConfirmReschedule()}
            fullWidth
          />
        </View>
      </SafeAreaView>
    </Modal>

    <ProgramDayPreviewModal
      visible={previewDay != null}
      db={db}
      programDayId={previewDay?.id ?? null}
      weekNumber={previewDay?.weekNumber}
      dayNumber={previewDay?.dayNumber}
      dayTitle={previewDay?.title}
      scheduledDate={previewDay?.scheduledDate ?? selectedDate}
      programName={previewDay?.programName}
      onClose={() => setPreviewDay(null)}
      onStartWorkout={(id) => void handleStartScheduledWorkout(id)}
      onReschedule={previewDay ? () => { const target = previewDay; setPreviewDay(null); handleReschedule(target); } : undefined}
    />
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ThemeColors) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset + 48, gap: spacing.md },
    hero: { paddingBottom: 2 },
    eyebrow: { ...typography.overline, color: theme.textSecondary, marginBottom: spacing.xs },
    title: { ...typography.title1, color: theme.textPrimary },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.xs, lineHeight: 20 },
    calendarCard: { gap: spacing.sm },
    monthNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    monthTitleBlock: { alignItems: 'center', flex: 1 },
    monthKicker: { ...typography.overline, color: theme.textSecondary, marginBottom: 2 },
    navBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.full, backgroundColor: theme.primarySoft },
    navBtnText: { fontSize: 28, color: theme.primary, fontWeight: '600' },
    monthTitle: { ...typography.title3, color: theme.textPrimary },
    weekRow: { flexDirection: 'row' },
    weekday: { flex: 1, textAlign: 'center', ...typography.caption, color: theme.textSecondary, fontWeight: '800' },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    dayCell: { width: '14.28%', height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
    dayCellToday: { backgroundColor: theme.primarySoft },
    dayCellSelected: { backgroundColor: theme.primary },
    dayText: { ...typography.callout, color: theme.textPrimary },
    dayTextToday: { color: theme.accent, fontWeight: '800' },
    dayTextSelected: { color: theme.primaryText, fontWeight: '700' },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.success, marginTop: 2 },
    dotSelected: { backgroundColor: theme.primaryText },
    scheduledDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.accent, marginTop: 2 },
    restDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.warning, marginTop: 2 },
    legendRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: spacing.md, paddingTop: spacing.xs },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    legendDot: { width: 6, height: 6, borderRadius: 3 },
    legendLabel: { ...typography.caption, color: theme.textSecondary },
    restDayBadgeText: { ...typography.headline, color: theme.warning },
    workoutCard: { marginBottom: spacing.sm, gap: spacing.sm },
    workoutRow: { flexDirection: 'row', alignItems: 'center' },
    workoutTime: { ...typography.headline, color: theme.textPrimary },
    workoutMeta: { ...typography.footnote, color: theme.textSecondary, marginTop: spacing.xs },
    workoutActions: { flexDirection: 'row', gap: spacing.xs },
    scheduledActionBar: { flexDirection: 'row', gap: spacing.xs, marginTop: spacing.xs },
    scheduledActionItem: { flex: 1 },
    previewHint: { ...typography.footnote, fontSize: 12, color: theme.primary, fontWeight: '600', marginTop: spacing.xs },
    emptyText: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
    // Range mode styles
    rangeToggleRow: { alignItems: 'flex-start' },
    rangeInfoCard: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
    rangeHint: { ...typography.callout, color: theme.textSecondary },
    rangeText: { ...typography.callout, color: theme.textPrimary, fontWeight: '600' },
    clearRangeText: { ...typography.footnote, color: theme.primary, fontWeight: '600' },
    dayCellInRange: { backgroundColor: theme.primary, opacity: 0.25 },
    // Modal styles
    modalOverlay: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.lg,
      backgroundColor: 'rgba(0,0,0,0.45)',
    },
    rescheduleCard: {
      width: '100%',
      maxWidth: 480,
      backgroundColor: theme.background,
      borderRadius: radius.md,
      padding: spacing.lg,
      gap: spacing.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primarySoft,
    },
    modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    modalTitle: { ...typography.title2, color: theme.textPrimary },
    cancelText: { ...typography.body, color: theme.primary },
    rescheduleContext: {
      backgroundColor: theme.primarySoft,
      borderRadius: radius.md,
      padding: spacing.sm,
      gap: 2,
    },
    rescheduleContextTitle: { ...typography.callout, color: theme.textPrimary, fontWeight: '700' },
    rescheduleContextMeta: { ...typography.footnote, color: theme.textSecondary },
    quickShiftRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    quickShiftChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    quickShiftChipActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    quickShiftChipText: { ...typography.footnote, color: theme.primary, fontWeight: '700' },
    quickShiftChipTextActive: { color: theme.primaryText },
    formLabel: { ...typography.footnote, color: theme.textSecondary, fontWeight: '700' },
    scopeRow: {
      flexDirection: 'row',
      gap: spacing.xs,
      backgroundColor: theme.primarySoft,
      borderRadius: radius.full,
      padding: 4,
    },
    scopePill: { flex: 1, alignItems: 'center', paddingVertical: spacing.xs, borderRadius: radius.full },
    scopePillActive: { backgroundColor: theme.primary },
    scopePillText: { ...typography.footnote, color: theme.primary, fontWeight: '700' },
    scopePillTextActive: { color: theme.primaryText },
    scopeHint: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18 },
  });
