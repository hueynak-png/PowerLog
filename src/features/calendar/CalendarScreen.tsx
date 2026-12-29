import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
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
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColorScheme } from '@/components/useColorScheme';
import {
  AnimatedDialog,
  Button,
  GeminiBackdrop,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  TextField,
} from '@/src/components/ui';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import type { CurrentCycle, ProgramDay, WorkoutSession } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { confirmAction, showAlert } from '@/src/lib/alert';
import {
  copyWorkoutToDate,
  deleteWorkoutSession,
  getWorkoutsByDate,
  getWorkoutsByDateRange,
  getWorkoutsByMonth,
} from '@/src/repositories';
import {
  getAllRestDayDates,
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
import { useTimerStore } from '@/src/stores/useTimerStore';
import { useTranslation } from 'react-i18next';
import i18n from '@/src/i18n';

import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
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

const getWeekDates = (anchorDateStr: string): string[] => {
  const anchor = parseLocalDate(anchorDateStr);
  const mondayOffset = (anchor.getDay() + 6) % 7;
  const monday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - mondayOffset);
  return Array.from({ length: 7 }, (_, i) =>
    formatLocalDate(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)),
  );
};

type ThemeColors = ReturnType<typeof useThemeColors>;

interface MonthGridTransitionProps {
  direction: -1 | 0 | 1;
  reducedMotion: boolean;
  children: React.ReactNode;
}

function MonthGridTransition({ direction, reducedMotion, children }: MonthGridTransitionProps) {
  const isWeb = Platform.OS === 'web';
  const shouldAnimate = direction !== 0 && !reducedMotion;
  const [entered, setEntered] = useState(!shouldAnimate);
  const anim = useRef(new Animated.Value(shouldAnimate ? 0 : 1)).current;

  useEffect(() => {
    if (!shouldAnimate) {
      setEntered(true);
      anim.setValue(1);
      return;
    }

    if (isWeb) {
      let raf1: number | null = null;
      let raf2: number | null = null;
      if (typeof requestAnimationFrame === 'function') {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => setEntered(true));
        });
      } else {
        setEntered(true);
      }
      return () => {
        if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
        if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      };
    }

    anim.setValue(0);
    const animation = Animated.timing(anim, {
      toValue: 1,
      duration: 300,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [anim, isWeb, shouldAnimate]);

  if (isWeb) {
    const startOffset = direction > 0 ? 14 : -14;
    const webStyle: ViewStyle | undefined = shouldAnimate
      ? ({
          opacity: entered ? 1 : 0,
          transform: entered ? 'translate3d(0, 0, 0)' : `translate3d(${startOffset}px, 0, 0)`,
          transition: entered
            ? `transform 300ms ${MOTION_EASE.smooth}, opacity 280ms ${MOTION_EASE.smooth}`
            : 'none',
        } as unknown as ViewStyle)
      : undefined;
    return <View style={webStyle}>{children}</View>;
  }

  if (!shouldAnimate) {
    return <View>{children}</View>;
  }

  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [
          {
            translateX: anim.interpolate({
              inputRange: [0, 1],
              outputRange: [direction > 0 ? 14 : -14, 0],
            }),
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

export function CalendarScreen() {
  const db = useDatabase();
  const router = useRouter();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const reducedMotion = useReducedMotion();
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);
  const startWorkoutFromProgram = useActiveWorkoutStore((state) => state.startWorkoutFromProgram);
  const activeStoreSessionId = useActiveWorkoutStore((state) => state.session?.id ?? null);
  const activeStoreIsActive = useActiveWorkoutStore((state) => state.isActive);
  const { t } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('zh');
  const insets = useSafeAreaInsets();

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const today = getToday();
  const nowDate = useMemo(() => parseLocalDate(today), [today]);
  const todayYear = nowDate.getFullYear();
  const todayMonth = nowDate.getMonth() + 1;

  const [year, setYear] = useState(() => new Date().getFullYear());
  const [month, setMonth] = useState(() => new Date().getMonth() + 1);
  const [monthDirection, setMonthDirection] = useState<-1 | 0 | 1>(0);
  const [calendarViewMode, setCalendarViewMode] = useState<'month' | 'week'>('month');
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [monthWorkouts, setMonthWorkouts] = useState<WorkoutSession[]>([]);
  const [monthRestDays, setMonthRestDays] = useState<RestDayEntry[]>([]);
  const [weekWorkouts, setWeekWorkouts] = useState<WorkoutSession[]>([]);
  const [weekRestDates, setWeekRestDates] = useState<Set<string>>(new Set());
  const [weekScheduledByDate, setWeekScheduledByDate] = useState<
    Record<string, Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>>
  >({});
  const [copyingSessionId, setCopyingSessionId] = useState<string | null>(null);
  const [dayWorkouts, setDayWorkouts] = useState<WorkoutSession[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [activeCycle, setActiveCycle] = useState<CurrentCycle | null>(null);
  const [selectedRestDay, setSelectedRestDay] = useState<RestDayEntry | null>(null);
  const [scheduledDays, setScheduledDays] = useState<Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>>([]);
  const [previewDay, setPreviewDay] = useState<(ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }) | null>(null);
  const [showMultiPlanPicker, setShowMultiPlanPicker] = useState(false);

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
  }, [db, year, month, refreshKey, activeStoreSessionId, activeStoreIsActive]);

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
  }, [db, selectedDate, monthWorkouts, refreshKey, activeStoreSessionId, activeStoreIsActive]);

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

  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);

  useEffect(() => {
    if (!db || calendarViewMode !== 'week' || weekDates.length !== 7) return;
    let cancelled = false;
    Promise.all([
      getWorkoutsByDateRange(db, weekDates[0], weekDates[6]),
      getAllRestDayDates(db),
      Promise.all(weekDates.map((d) => getScheduledProgramDaysByDate(db, d))),
    ]).then(([workouts, restSet, scheduledLists]) => {
      if (cancelled) return;
      setWeekWorkouts(workouts);
      setWeekRestDates(restSet);
      const map: Record<
        string,
        Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>
      > = {};
      weekDates.forEach((d, idx) => {
        map[d] = scheduledLists[idx] ?? [];
      });
      setWeekScheduledByDate(map);
    });
    return () => {
      cancelled = true;
    };
  }, [db, calendarViewMode, weekDates, refreshKey, activeStoreSessionId, activeStoreIsActive]);

  const workoutDates = new Set(monthWorkouts.map((w) => w.date));
  const restDates = new Set(monthRestDays.map((r) => r.date));
  const scheduledDates = scheduledMonthDates;
  const daysInMonth = getDaysInMonth(year, month);
  const firstDayOffset = getFirstDayOffset(year, month);

  const syncMonthToDate = (dateStr: string) => {
    const d = parseLocalDate(dateStr);
    const nextYear = d.getFullYear();
    const nextMonth = d.getMonth() + 1;
    if (nextYear !== year || nextMonth !== month) {
      setYear(nextYear);
      setMonth(nextMonth);
    }
  };

  const prevWeek = () => {
    triggerHapticSelection();
    const nextSelected = shiftDateByDays(selectedDate, -7);
    setSelectedDate(nextSelected);
    syncMonthToDate(nextSelected);
  };

  const nextWeek = () => {
    triggerHapticSelection();
    const nextSelected = shiftDateByDays(selectedDate, 7);
    setSelectedDate(nextSelected);
    syncMonthToDate(nextSelected);
  };

  const weekRangeLabel = useMemo(() => {
    if (weekDates.length < 7) return '';
    const start = weekDates[0];
    const end = weekDates[6];
    const sameYear = start.slice(0, 4) === end.slice(0, 4);
    if (isZh) {
      return sameYear ? `${start.slice(5)} 至 ${end.slice(5)}` : `${start} 至 ${end}`;
    }
    return sameYear ? `${start.slice(5)} – ${end.slice(5)}` : `${start} – ${end}`;
  }, [isZh, weekDates]);

  const weekWorkoutsByDate = useMemo(() => {
    const map: Record<string, WorkoutSession[]> = {};
    for (const w of weekWorkouts) {
      if (!map[w.date]) map[w.date] = [];
      map[w.date].push(w);
    }
    return map;
  }, [weekWorkouts]);

  const prevMonth = () => {
    triggerHapticSelection();
    setMonthDirection(-1);
    if (month === 1) {
      setYear(year - 1);
      setMonth(12);
    } else {
      setMonth(month - 1);
    }
  };
  const nextMonth = () => {
    triggerHapticSelection();
    setMonthDirection(1);
    if (month === 12) {
      setYear(year + 1);
      setMonth(1);
    } else {
      setMonth(month + 1);
    }
  };

  const handleJumpToToday = () => {
    triggerHapticSelection();
    const currentMonthOrdinal = year * 12 + month;
    const todayMonthOrdinal = todayYear * 12 + todayMonth;
    if (todayMonthOrdinal !== currentMonthOrdinal) {
      setMonthDirection(todayMonthOrdinal > currentMonthOrdinal ? 1 : -1);
      setYear(todayYear);
      setMonth(todayMonth);
    }
    setSelectedDate(today);
    if (isRangeMode) {
      setIsRangeMode(false);
      setRangeStart(null);
      setRangeEnd(null);
    }
  };

  const isViewingToday = selectedDate === today && year === todayYear && month === todayMonth;
  const isPastDate = selectedDate < today;

  const handleDatePress = (dateStr: string) => {
    triggerHapticSelection();
    if (!isRangeMode) {
      setSelectedDate(dateStr);
      syncMonthToDate(dateStr);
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
    // If there's already an in-progress workout, resume it instead of creating a duplicate.
    const existingActive = dayWorkouts.find((w) => !w.endedAt && !w.durationSeconds);
    if (existingActive) {
      router.push(`/workout/${existingActive.id}` as Href);
      return;
    }
    // Single scheduled day → auto-start
    if (scheduledDays.length === 1) {
      await startWorkoutFromProgram(db, scheduledDays[0].id);
      const sessionId = useActiveWorkoutStore.getState().session?.id;
      if (sessionId) router.push(`/workout/${sessionId}` as Href);
      return;
    }
    // Multiple scheduled days → open in-app selection sheet (works on web too)
    if (scheduledDays.length > 1) {
      setShowMultiPlanPicker(true);
      return;
    }
    // No scheduled days → free training
    await startWorkout(db, date);
    const sessionId = useActiveWorkoutStore.getState().session?.id;
    if (sessionId) router.push(`/workout/${sessionId}` as Href);
  }, [db, router, startWorkout, startWorkoutFromProgram, scheduledDays, dayWorkouts, t]);

  const handleStartScheduledWorkout = useCallback(async (programDayId: string) => {
    if (!db) return;
    // Resume an already in-progress session for this program day instead of duplicating.
    const existingActive = dayWorkouts.find((w) => !w.endedAt && !w.durationSeconds && w.programDayId === programDayId);
    if (existingActive) {
      router.push(`/workout/${existingActive.id}` as Href);
      return;
    }
    await startWorkoutFromProgram(db, programDayId);
    const sessionId = useActiveWorkoutStore.getState().session?.id;
    if (sessionId) router.push(`/workout/${sessionId}` as Href);
  }, [db, router, startWorkoutFromProgram, dayWorkouts]);

  const closeMultiPlanPicker = useCallback(() => {
    setShowMultiPlanPicker(false);
  }, []);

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
        useActiveWorkoutStore.getState().clearActiveSessionIfMatches(session.id);
        setDayWorkouts((prev) => prev.filter((w) => w.id !== session.id));
        setMonthWorkouts((prev) => prev.filter((w) => w.id !== session.id));
        setRefreshKey((k) => k + 1);
      },
    );
  }, [db]);

  const handleCopyWorkoutToToday = useCallback(
    async (sourceWorkout: WorkoutSession) => {
      if (!db || copyingSessionId) return;
      triggerHapticSelection();
      setCopyingSessionId(sourceWorkout.id);
      try {
        const todayStr = formatLocalDate(new Date());
        const copied = await copyWorkoutToDate(db, sourceWorkout.id, todayStr);
        await useActiveWorkoutStore.getState().loadWorkout(db, copied.id);
        useTimerStore.getState().startFrom(copied.startedAt);
        setRefreshKey((k) => k + 1);
        router.push(`/workout/${copied.id}` as Href);
      } catch (error) {
        showAlert(
          isZh ? '复制失败' : 'Copy Failed',
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setCopyingSessionId(null);
      }
    },
    [copyingSessionId, db, isZh, router],
  );

  const completedWorkouts = dayWorkouts.filter((w) => Boolean(w.endedAt || w.durationSeconds));
  const inProgressWorkouts = dayWorkouts.filter((w) => !w.endedAt && !w.durationSeconds);
  const completedCount = completedWorkouts.length;
  const inProgressCount = inProgressWorkouts.length;

  const monthKey = `${year}-${String(month).padStart(2, '0')}`;

  const selectedDateSummary = useMemo(() => {
    const parts: string[] = [];
    if (scheduledDays.length > 0) {
      parts.push(isZh ? `${scheduledDays.length} 项计划` : `${scheduledDays.length} scheduled`);
    }
    if (completedCount > 0) {
      parts.push(isZh ? `${completedCount} 已完成` : `${completedCount} completed`);
    }
    if (inProgressCount > 0) {
      parts.push(isZh ? `${inProgressCount} 进行中` : `${inProgressCount} active`);
    }
    if (selectedRestDay) {
      parts.push(isZh ? '主动恢复日' : 'Rest day');
    }
    if (parts.length === 0) {
      return isZh ? '无训练安排' : 'Open day';
    }
    return parts.join(' · ');
  }, [completedCount, inProgressCount, isZh, scheduledDays.length, selectedRestDay]);

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.075), 0 14px 36px rgba(0, 0, 0, 0.44)'
          : '0 10px 28px rgba(15, 23, 42, 0.065), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webCardShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 10px 28px rgba(0, 0, 0, 0.38)'
          : '0 8px 22px rgba(15, 23, 42, 0.055), 0 2px 5px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  const webSoftPillShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 6px 16px rgba(0, 0, 0, 0.32)'
          : '0 4px 12px rgba(15, 23, 42, 0.05), 0 1px 3px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  const getWebCircleTransitionStyle = (isHighlighted: boolean): ViewStyle | undefined =>
    isWeb
      ? ({
          transform: isHighlighted ? 'scale(1.04)' : 'scale(1)',
          transition: reducedMotion
            ? 'none'
            : `transform 260ms ${MOTION_EASE.smooth}, background-color 260ms ${MOTION_EASE.smooth}, border-color 260ms ${MOTION_EASE.smooth}`,
        } as unknown as ViewStyle)
      : undefined;

  const heroHeaderNode = (
    <View style={[styles.hero, { paddingTop: isDesktop ? 0 : insets.top + spacing.sm }]}>
      <View style={styles.heroHeaderRow}>
        <View style={styles.heroTitleBlock}>
          <Text style={styles.title}>{t('nav.calendar')}</Text>
          <Text style={styles.subtitle}>
            {calendarViewMode === 'week' ? weekRangeLabel : formatMonthYear(year, month)}
          </Text>
        </View>

        <Pressable
          onPress={handleJumpToToday}
          accessibilityRole="button"
          accessibilityLabel={t('common.today')}
          style={({ pressed }) => [
            styles.todayJumpPill,
            !isViewingToday && styles.todayJumpPillActive,
            webSoftPillShadow,
            pressed && styles.pressed,
          ]}
        >
          <Text
            style={[
              styles.todayJumpText,
              !isViewingToday && styles.todayJumpTextActive,
            ]}
          >
            {t('common.today')}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const viewModeToggleNode = (
    <View style={styles.viewModeToggle}>
      {(['month', 'week'] as const).map((mode) => {
        const active = calendarViewMode === mode;
        return (
          <Pressable
            key={mode}
            testID={`calendar-view-mode-${mode}`}
            onPress={() => {
              triggerHapticSelection();
              setCalendarViewMode(mode);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.viewModePill,
              active && styles.viewModePillActive,
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[
                styles.viewModePillText,
                active && styles.viewModePillTextActive,
              ]}
            >
              {mode === 'month'
                ? isZh
                  ? '月视图'
                  : 'Month'
                : isZh
                  ? '周议程'
                  : 'Week'}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const calendarPaneNode = (
    <>
      {viewModeToggleNode}

      {/* Sculpted 28px Floating Month Grid / Week Agenda Island */}
      <View style={[styles.calendarIsland, webIslandShadow]}>
        {calendarViewMode === 'month' ? (
          <>
            <View style={styles.monthNav}>
              <Pressable
                onPress={prevMonth}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '上个月' : 'Previous month'}
                style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
              >
                <Text style={styles.navBtnText}>‹</Text>
              </Pressable>
              <Text style={styles.monthTitle}>{formatMonthYear(year, month)}</Text>
              <Pressable
                onPress={nextMonth}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '下个月' : 'Next month'}
                style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
              >
                <Text style={styles.navBtnText}>›</Text>
              </Pressable>
            </View>

            {/* Weekday headers */}
            <View style={styles.weekRow}>
              {WEEKDAYS.map((d) => (
                <Text key={d} style={styles.weekday}>{t(`weekdays.${d}`)}</Text>
              ))}
            </View>

            {/* Animated Calendar Grid */}
            <MonthGridTransition
              key={`${monthKey}-${monthDirection}`}
              direction={monthDirection}
              reducedMotion={reducedMotion}
            >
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
                  const isRangeEndpoint = isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr);
                  const isMidRange = isRangeMode && isInRange(dateStr, rangeStart, rangeEnd);
                  const isHighlighted = isRangeMode ? isRangeEndpoint : isSelected;
                  const showTodayRing = !isHighlighted && isToday;

                  return (
                    <Pressable
                      key={dateStr}
                      testID={`calendar-date-${dateStr}`}
                      style={[
                        styles.dayCell,
                        isMidRange && styles.dayCellInRange,
                      ]}
                      onPress={() => handleDatePress(dateStr)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isHighlighted }}
                    >
                      <View
                        style={[
                          styles.dayCircle,
                          showTodayRing && styles.dayCircleToday,
                          isHighlighted && styles.dayCircleSelected,
                          getWebCircleTransitionStyle(isHighlighted),
                        ]}
                      >
                        <Text
                          style={[
                            styles.dayText,
                            showTodayRing && styles.dayTextToday,
                            isHighlighted && styles.dayTextSelected,
                          ]}
                        >
                          {day}
                        </Text>
                      </View>
                      <View style={styles.dotSlot}>
                        {hasWorkout ? (
                          <View style={styles.dot} />
                        ) : hasScheduled ? (
                          <View style={styles.scheduledDot} />
                        ) : isRestDay ? (
                          <View style={styles.restDot} />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </MonthGridTransition>
          </>
        ) : (
          <>
            <View style={styles.monthNav}>
              <Pressable
                onPress={prevWeek}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '上一周' : 'Previous week'}
                style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
              >
                <Text style={styles.navBtnText}>‹</Text>
              </Pressable>
              <Text style={styles.monthTitle}>{weekRangeLabel}</Text>
              <Pressable
                onPress={nextWeek}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '下一周' : 'Next week'}
                style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
              >
                <Text style={styles.navBtnText}>›</Text>
              </Pressable>
            </View>

            <View style={styles.weekAgendaList}>
              {weekDates.map((dateStr, idx) => {
                const daySessions = weekWorkoutsByDate[dateStr] ?? [];
                const dayCompleted = daySessions.filter((w) => Boolean(w.endedAt || w.durationSeconds));
                const dayActive = daySessions.filter((w) => !w.endedAt && !w.durationSeconds);
                const dayScheduled = weekScheduledByDate[dateStr] ?? [];
                const isRest = weekRestDates.has(dateStr);
                const isSelected = dateStr === selectedDate;
                const isToday = dateStr === today;
                const isRangeEndpoint = isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr);
                const isMidRange = isRangeMode && isInRange(dateStr, rangeStart, rangeEnd);
                const isHighlighted = isRangeMode ? isRangeEndpoint : isSelected;
                const dayVolume = dayCompleted.reduce((sum, w) => sum + (w.totalVolume ?? 0), 0);

                return (
                  <Pressable
                    key={dateStr}
                    testID={`week-agenda-day-${dateStr}`}
                    onPress={() => handleDatePress(dateStr)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isHighlighted }}
                    style={({ pressed }) => [
                      styles.weekAgendaRow,
                      isToday && !isHighlighted && styles.weekAgendaRowToday,
                      isMidRange && styles.weekAgendaRowInRange,
                      isHighlighted && styles.weekAgendaRowSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.weekAgendaDateCol}>
                      <View style={styles.weekAgendaWeekdayRow}>
                        <Text
                          style={[
                            styles.weekAgendaWeekday,
                            isHighlighted && styles.weekAgendaTextSelected,
                          ]}
                        >
                          {t(`weekdays.${WEEKDAYS[idx]}`)}
                        </Text>
                        {isToday ? (
                          <View style={styles.weekTodayTag}>
                            <Text style={styles.weekTodayTagText}>
                              {isZh ? '今天' : 'Today'}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.weekAgendaDateText}>{dateStr.slice(5)}</Text>
                    </View>

                    <View style={styles.weekAgendaBadges}>
                      {dayCompleted.length > 0 ? (
                        <View style={[styles.weekStatusBadge, { backgroundColor: theme.successSoft, borderColor: theme.successBorder }]}>
                          <View style={[styles.badgeDot, { backgroundColor: theme.success }]} />
                          <Text style={[styles.weekStatusBadgeText, { color: theme.success }]} numberOfLines={1}>
                            {isZh
                              ? `${dayCompleted.length} 练已完成${dayVolume > 0 ? ` · ${Math.round(dayVolume).toLocaleString()} kg` : ''}`
                              : `${dayCompleted.length} done${dayVolume > 0 ? ` · ${Math.round(dayVolume).toLocaleString()} kg` : ''}`}
                          </Text>
                        </View>
                      ) : null}

                      {dayActive.length > 0 ? (
                        <View style={[styles.weekStatusBadge, { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder }]}>
                          <View style={[styles.badgeDot, { backgroundColor: theme.primary }]} />
                          <Text style={[styles.weekStatusBadgeText, { color: theme.primary }]} numberOfLines={1}>
                            {isZh ? '进行中' : 'Active'}
                          </Text>
                        </View>
                      ) : null}

                      {dayScheduled.length > 0 ? (
                        <View style={[styles.weekStatusBadge, { backgroundColor: theme.accentSoft, borderColor: theme.borderLight }]}>
                          <View style={[styles.badgeDot, { backgroundColor: theme.accent }]} />
                          <Text style={[styles.weekStatusBadgeText, { color: theme.accent }]} numberOfLines={1}>
                            {dayScheduled[0].title || (isZh ? `${dayScheduled.length} 项计划` : `${dayScheduled.length} plan`)}
                          </Text>
                        </View>
                      ) : null}

                      {isRest ? (
                        <View style={[styles.weekStatusBadge, { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder }]}>
                          <View style={[styles.badgeDot, { backgroundColor: theme.warning }]} />
                          <Text style={[styles.weekStatusBadgeText, { color: theme.warning }]} numberOfLines={1}>
                            {isZh ? '休息日' : 'Rest'}
                          </Text>
                        </View>
                      ) : null}

                      {dayCompleted.length === 0 &&
                      dayActive.length === 0 &&
                      dayScheduled.length === 0 &&
                      !isRest ? (
                        <Text style={styles.weekAgendaEmptyText}>
                          {isZh ? '无安排' : 'Open'}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        {/* Legend + Range Mode Switch */}
        <View style={styles.islandFooterRow}>
          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.success }]} />
              <Text style={styles.legendLabel}>{isZh ? '已完成' : 'Done'}</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.accent }]} />
              <Text style={styles.legendLabel}>{isZh ? '计划' : 'Plan'}</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: theme.warning }]} />
              <Text style={styles.legendLabel}>{isZh ? '休息' : 'Rest'}</Text>
            </View>
          </View>

          <Pressable
            onPress={() => {
              triggerHapticSelection();
              if (isRangeMode) {
                handleCancelRange();
              } else {
                setIsRangeMode(true);
              }
            }}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.rangeModeChip,
              isRangeMode && styles.rangeModeChipActive,
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[
                styles.rangeModeChipText,
                isRangeMode && styles.rangeModeChipTextActive,
              ]}
            >
              {isRangeMode ? t('calendar.cancelRange') : t('calendar.selectRange')}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Range mode info */}
      {isRangeMode && !rangeComplete && (
        <View style={[styles.sculptedIsland, styles.rangeInfoCard, webCardShadow]}>
          <Text style={styles.rangeHint}>
            {!rangeStart ? t('calendar.rangeStartHint') : t('calendar.rangeEndHint')}
          </Text>
          {rangeStart && (
            <Text style={styles.rangeText}>{rangeStart} → ...</Text>
          )}
        </View>
      )}

      {/* Range complete: show generate button */}
      {rangeComplete && (
        <View style={{ gap: spacing.sm }}>
          <View style={[styles.sculptedIsland, styles.rangeInfoCard, webCardShadow]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rangeText}>
                {t('calendar.selectedRange', { start: rangeStart, end: rangeEnd })}
              </Text>
            </View>
            <Pressable onPress={handleCancelRange} hitSlop={8}>
              <Text style={styles.clearRangeText}>{t('calendar.clearRange')}</Text>
            </Pressable>
          </View>
          <Button
            title={t('calendar.generateReviewForRange', { start: rangeStart, end: rangeEnd })}
            onPress={handleGenerateReview}
            fullWidth
          />
        </View>
      )}
    </>
  );

  const hasCompletedWorkouts = dayWorkouts.some((w) => Boolean(w.endedAt || w.durationSeconds));

  const scheduledDaysBlock = scheduledDays.map((sd) => {
    const activeMatch = inProgressWorkouts.find((w) => w.programDayId === sd.id);
    const completedMatch = completedWorkouts.find((w) => w.programDayId === sd.id);

    return (
      <View
        key={sd.id}
        testID="scheduled-card"
        style={[styles.sculptedIsland, isWideLayout && styles.rightPaneWide, webCardShadow]}
      >
        <Pressable
          onPress={() => {
            triggerHapticSelection();
            setPreviewDay(sd);
          }}
          testID={`scheduled-card-preview-area-${sd.id}`}
          style={({ pressed }) => [styles.scheduledCopyWrap, pressed && styles.pressed]}
        >
          <View style={styles.islandTagRow}>
            <View style={styles.scheduledBadge}>
              <View
                style={[
                  styles.badgeDot,
                  {
                    backgroundColor: activeMatch
                      ? theme.primary
                      : completedMatch
                        ? theme.success
                        : theme.accent,
                  },
                ]}
              />
              <Text style={styles.scheduledBadgeText}>
                {isZh ? `第 ${sd.weekNumber} 周 · 第 ${sd.dayNumber} 天` : `W${sd.weekNumber}D${sd.dayNumber}`}
                {activeMatch
                  ? isZh
                    ? ' · 进行中'
                    : ' · Active'
                  : completedMatch
                    ? isZh
                      ? ' · 已完成'
                      : ' · Done'
                    : ''}
              </Text>
            </View>
            {sd.estimatedDuration ? (
              <Text style={styles.islandDurationText}>
                {isZh ? `约 ${sd.estimatedDuration} 分` : `~${sd.estimatedDuration} min`}
              </Text>
            ) : null}
          </View>

          <Text style={styles.workoutTime}>{sd.title || sd.programName}</Text>
          <Text style={styles.workoutMeta}>
            {sd.programName}
            {sd.exerciseCount > 0
              ? isZh
                ? ` · ${sd.exerciseCount} 个动作`
                : ` · ${sd.exerciseCount} exercises`
              : ''}
          </Text>
          {sd.mainFocus ? <Text style={styles.workoutFocus}>{sd.mainFocus}</Text> : null}
        </Pressable>

        <View style={styles.pillActionRow}>
          <Pressable
            testID="scheduled-card-preview-btn"
            onPress={() => {
              triggerHapticSelection();
              setPreviewDay(sd);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.actionPillSecondary, pressed && styles.pressed]}
          >
            <Text
              style={styles.actionPillSecondaryText}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.82}
            >
              {isZh ? '预览课表' : 'Preview'}
            </Text>
          </Pressable>

          {!(activeMatch || completedMatch) && (
            <Pressable
              testID="scheduled-card-reschedule-btn"
              onPress={() => {
                triggerHapticSelection();
                handleReschedule(sd);
              }}
              accessibilityRole="button"
              style={({ pressed }) => [styles.actionPillSecondary, pressed && styles.pressed]}
            >
              <Text
                style={styles.actionPillSecondaryText}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.82}
              >
                {isZh ? '改期' : 'Reschedule'}
              </Text>
            </Pressable>
          )}

          <Pressable
            testID="scheduled-card-start-btn"
            onPress={() => {
              triggerHapticSelection();
              if (activeMatch) {
                router.push(`/workout/${activeMatch.id}` as Href);
              } else if (completedMatch) {
                router.push(`/workout/${completedMatch.id}` as Href);
              } else {
                void handleStartScheduledWorkout(sd.id);
              }
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.actionPillPrimary, pressed && styles.pressed]}
          >
            <Text
              style={styles.actionPillPrimaryText}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.82}
            >
              {activeMatch
                ? isZh
                  ? '继续训练'
                  : 'Resume'
                : completedMatch
                  ? isZh
                    ? '查看记录'
                    : 'View Log'
                  : isZh
                    ? '开始训练'
                    : 'Start'}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  });

  const restDayBlock = selectedRestDay ? (
    <View style={[styles.sculptedIsland, isWideLayout && styles.rightPaneWide, webCardShadow]}>
      <View style={styles.workoutRow}>
        <View style={styles.workoutRowCopy}>
          <View style={styles.restHeaderInline}>
            <View style={[styles.badgeDot, { backgroundColor: theme.warning }]} />
            <Text style={styles.restDayBadgeText}>
              {isZh ? '休息日 · 主动恢复' : 'Rest Day · Recovery'}
            </Text>
          </View>
          <Text style={styles.workoutMeta}>
            {selectedRestDay.reason || (isZh ? '按计划休整，保持日常步数与蛋白摄入。' : 'Planned recovery day.')}
          </Text>
        </View>
        <Pressable
          onPress={() => {
            triggerHapticSelection();
            void handleRemoveRestDay();
          }}
          accessibilityRole="button"
          style={({ pressed }) => [styles.compactPillSecondary, pressed && styles.pressed]}
        >
          <Text style={styles.actionPillSecondaryText}>
            {isZh ? '取消休息日' : 'Remove'}
          </Text>
        </Pressable>
      </View>
    </View>
  ) : null;

  const dayWorkoutsBlock =
    dayWorkouts.length > 0 ? (
      dayWorkouts.map((workout) => {
        const isInProgress = !workout.endedAt && !workout.durationSeconds;
        return (
          <View key={workout.id} style={[styles.sculptedIsland, isWideLayout && styles.rightPaneWide, webCardShadow]}>
            <View style={styles.workoutRow}>
              <View style={styles.workoutRowCopy}>
                <View style={styles.completedHeaderInline}>
                  <View
                    style={[
                      styles.badgeDot,
                      {
                        backgroundColor:
                          workout.endedAt || workout.durationSeconds
                            ? theme.success
                            : theme.primary,
                      },
                    ]}
                  />
                  <Text style={styles.workoutTime}>
                    {new Date(workout.startedAt).toLocaleTimeString(i18n.language, {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </Text>
                </View>
                <Text style={styles.workoutMeta}>
                  {workout.durationSeconds ? formatDuration(workout.durationSeconds) : t('common.inProgress')}
                  {workout.totalVolume ? ` · ${Math.round(workout.totalVolume).toLocaleString()} kg` : ''}
                  {workout.completionRate != null ? ` · ${Math.round(workout.completionRate * 100)}%` : ''}
                </Text>
              </View>
              <View style={styles.workoutActions}>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    router.push(`/workout/${workout.id}` as Href);
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    isInProgress ? styles.compactPillResume : styles.compactPillPrimary,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text
                    style={
                      isInProgress
                        ? styles.compactPillResumeText
                        : styles.compactPillPrimaryText
                    }
                  >
                    {isInProgress
                      ? isZh
                        ? '继续训练'
                        : 'Resume'
                      : isZh
                        ? '查看详情'
                        : t('common.view')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    void handleDeleteWorkout(workout);
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.compactPillDanger, pressed && styles.pressed]}
                >
                  <Text style={styles.compactPillDangerText}>{t('common.delete')}</Text>
                </Pressable>
              </View>
            </View>

            {!isInProgress && (
              <Pressable
                testID={`copy-workout-today-${workout.id}`}
                onPress={() => void handleCopyWorkoutToToday(workout)}
                disabled={copyingSessionId === workout.id}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.copyTodayPill,
                  copyingSessionId === workout.id && styles.copyTodayPillDisabled,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.copyTodayPillText}>
                  {copyingSessionId === workout.id
                    ? isZh
                      ? '正在复制…'
                      : 'Copying…'
                    : isZh
                      ? '复制到今天'
                      : 'Copy to Today'}
                </Text>
              </Pressable>
            )}
          </View>
        );
      })
    ) : scheduledDays.length === 0 && !selectedRestDay ? (
      <View style={[styles.emptyDayCard, isWideLayout && styles.emptyDayCardWide]}>
        <Text style={styles.emptyText}>
          {isZh ? '当天无训练安排，可随时开启自由训练或标记为休息日。' : 'No sessions logged or scheduled for this date.'}
        </Text>
      </View>
    ) : null;

  const dayDetailsPaneNode = !isRangeMode ? (
    <>
      {/* Day details */}
      <View style={styles.dayHeaderRow}>
        <View style={styles.dayHeaderCopy}>
          <Text style={styles.daySectionTitle}>
            {selectedDate === today
              ? isZh
                ? `今天 · ${selectedDate.slice(5)}`
                : `${t('common.today')} · ${selectedDate.slice(5)}`
              : selectedDate}
          </Text>
          <Text style={styles.daySectionSubtitle}>{selectedDateSummary}</Text>
        </View>
      </View>

      {hasCompletedWorkouts ? (
        <>
          {dayWorkoutsBlock}
          {restDayBlock}
          {scheduledDaysBlock}
        </>
      ) : (
        <>
          {scheduledDaysBlock}
          {restDayBlock}
          {dayWorkoutsBlock}
        </>
      )}

      {inProgressCount === 0 && (
        <View style={[styles.bottomCtaStack, isWideLayout && styles.bottomCtaStackWide]}>
          {scheduledDays.length > 0 ? (
            <>
              {completedCount === 0 && !selectedRestDay && (
                <Button
                  title="将当天设为休息日（自动顺延计划）"
                  variant="secondary"
                  fullWidth
                  onPress={() => void handleMarkRestDay()}
                />
              )}
              {completedCount > 0 && (
                <Button
                  title={isZh ? '开启额外自由训练' : 'Start Extra Free Workout'}
                  variant="secondary"
                  fullWidth
                  onPress={async () => {
                    if (!db) return;
                    await startWorkout(db, selectedDate);
                    const sid = useActiveWorkoutStore.getState().session?.id;
                    if (sid) router.push(`/workout/${sid}` as Href);
                  }}
                />
              )}
            </>
          ) : (
            <>
              <Button
                title={
                  isPastDate
                    ? isZh
                      ? `补录 ${selectedDate} 的训练`
                      : `Log Workout for ${selectedDate}`
                    : selectedDate === today
                      ? isZh
                        ? '开始今日训练'
                        : "Start Today's Workout"
                      : t('calendar.startWorkoutFor', { date: selectedDate })
                }
                onPress={() => void handleStartWorkout(selectedDate)}
                disabled={!db}
                fullWidth
              />
              {completedCount === 0 && !selectedRestDay && (
                <Button
                  title={isZh ? '标记为休息日' : 'Mark as Rest Day'}
                  variant="secondary"
                  fullWidth
                  onPress={() => void handleMarkRestDay()}
                />
              )}
            </>
          )}
        </View>
      )}
    </>
  ) : (
    <View style={[styles.emptyDayCard, isWideLayout && styles.emptyDayCardWide]}>
      <Text style={styles.emptyText}>
        {isZh
          ? '请在左侧选择起止日期以生成区间周报。'
          : 'Select start and end dates on the left to generate a period review.'}
      </Text>
    </View>
  );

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
                  (isDesktop ? spacing.xxxl : spacing.dockBottomInset + 48) + insets.bottom,
              },
              isDesktop && styles.desktopContent,
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {isWideLayout ? (
              <View style={styles.desktopContainer}>
                {heroHeaderNode}
                <View style={styles.desktopGrid}>
                  <View style={styles.desktopLeftCol}>{calendarPaneNode}</View>
                  <View style={styles.desktopRightCol}>{dayDetailsPaneNode}</View>
                </View>
              </View>
            ) : (
              <>
                {heroHeaderNode}
                {calendarPaneNode}
                {!isRangeMode && dayDetailsPaneNode}
              </>
            )}
          </ScrollView>
          {!isDesktop ? <ScrollCollapseHeader title={t('nav.calendar')} scrollY={scrollY} /> : null}
        </SafeAreaView>
      </ScreenTransition>

    {/* Multi-plan picker dialog */}
    <AnimatedDialog
      visible={showMultiPlanPicker}
      onClose={closeMultiPlanPicker}
      contentStyle={styles.rescheduleCard}
    >
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>{t('calendar.selectPlan')}</Text>
        <Pressable
          accessibilityRole="button"
          style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}
          onPress={closeMultiPlanPicker}
        >
          <Text style={styles.cancelText}>{t('common.cancel')}</Text>
        </Pressable>
      </View>

      <Text style={styles.multiPlanHint}>
        {t('calendar.multiplePlansHint', { count: scheduledDays.length })}
      </Text>

      <ScrollView
        style={styles.multiPlanList}
        contentContainerStyle={styles.multiPlanListContent}
        showsVerticalScrollIndicator={false}
      >
        {scheduledDays.map((sd) => (
          <Pressable
            key={sd.id}
            testID={`multi-plan-option-${sd.id}`}
            accessibilityRole="button"
            onPress={() => {
              triggerHapticSelection();
              closeMultiPlanPicker();
              void handleStartScheduledWorkout(sd.id);
            }}
            style={({ pressed }) => [styles.multiPlanOption, pressed && styles.pressed]}
          >
            <Text style={styles.multiPlanOptionTitle}>
              {`${sd.programName} – Week ${sd.weekNumber} Day ${sd.dayNumber}`}
            </Text>
            {sd.title ? <Text style={styles.multiPlanOptionMeta}>{sd.title}</Text> : null}
          </Pressable>
        ))}
      </ScrollView>

      <Button
        title={t('common.cancel')}
        variant="secondary"
        fullWidth
        onPress={closeMultiPlanPicker}
      />
    </AnimatedDialog>

    {/* Reschedule dialog */}
    <AnimatedDialog
      visible={showReschedulePicker}
      onClose={closeRescheduleModal}
      contentStyle={styles.rescheduleCard}
    >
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
    </AnimatedDialog>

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

const createStyles = (theme: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.dockBottomInset + 48, gap: spacing.md },
    desktopContent: {
      paddingTop: spacing.md,
    },
    desktopContainer: {
      maxWidth: 1200,
      width: '100%',
      alignSelf: 'center',
      gap: spacing.md,
    },
    desktopGrid: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'flex-start',
    },
    desktopLeftCol: {
      flex: 1.05,
      minWidth: 0,
      gap: spacing.md,
    },
    desktopRightCol: {
      flex: 0.95,
      minWidth: 0,
      gap: spacing.md,
    },
    viewModeToggle: {
      flexDirection: 'row',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: 3,
      gap: 4,
    },
    viewModePill: {
      flex: 1,
      minHeight: 34,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    viewModePillActive: {
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    viewModePillText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    viewModePillTextActive: {
      color: theme.primary,
      fontWeight: '600',
    },
    weekAgendaList: {
      gap: spacing.xs + 2,
    },
    weekAgendaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    weekAgendaRowToday: {
      borderColor: theme.primaryBorder,
    },
    weekAgendaRowInRange: {
      backgroundColor: theme.primarySoft,
    },
    weekAgendaRowSelected: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primary,
    },
    weekAgendaDateCol: {
      width: 78,
      gap: 2,
    },
    weekAgendaWeekdayRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    weekAgendaWeekday: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    weekAgendaTextSelected: {
      color: theme.primary,
      fontWeight: '600',
    },
    weekTodayTag: {
      borderRadius: radius.xs,
      backgroundColor: theme.primary,
      paddingHorizontal: 6,
      paddingVertical: 1,
    },
    weekTodayTagText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.primaryText,
    },
    weekAgendaDateText: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    weekAgendaBadges: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 6,
    },
    weekStatusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: radius.xs,
      borderWidth: 1,
      maxWidth: '100%',
    },
    weekStatusBadgeText: {
      ...typography.caption,
      fontWeight: '500',
      flexShrink: 1,
    },
    weekAgendaEmptyText: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
    },
    copyTodayPill: {
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    copyTodayPillDisabled: {
      opacity: 0.6,
    },
    copyTodayPillText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '500',
    },
    hero: { paddingBottom: 2 },
    heroHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    heroTitleBlock: {
      flex: 1,
      minWidth: 0,
    },
    title: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: {
      ...typography.subhead,
      color: theme.textSecondary,
      fontWeight: '400',
      marginTop: 2,
    },
    todayJumpPill: {
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 10,
      elevation: 1,
    },
    todayJumpPillActive: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    todayJumpText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    todayJumpTextActive: {
      color: theme.primary,
    },
    calendarIsland: {
      backgroundColor: theme.surface,
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md + 2,
      gap: spacing.sm + 2,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 2,
      overflow: 'hidden',
    },
    monthNav: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 2,
    },
    navBtn: {
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    navBtnText: { fontSize: 22, lineHeight: 24, color: theme.textPrimary, fontWeight: '500' },
    monthTitle: {
      ...typography.headline,
      fontSize: 17,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    weekRow: { flexDirection: 'row', paddingTop: 2 },
    weekday: {
      flex: 1,
      textAlign: 'center',
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '500',
    },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    dayCell: {
      width: '14.2857%',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 3,
      borderRadius: radius.md,
    },
    dayCellInRange: {
      backgroundColor: theme.primarySoft,
    },
    dayCircle: {
      width: 34,
      height: 34,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.5,
      borderColor: 'transparent',
    },
    dayCircleToday: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primary,
    },
    dayCircleSelected: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    dayText: {
      ...typography.subhead,
      fontWeight: '500',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    dayTextToday: {
      color: theme.primary,
      fontWeight: '600',
    },
    dayTextSelected: {
      color: theme.primaryText,
      fontWeight: '600',
    },
    dotSlot: {
      height: 8,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    dot: { width: 5, height: 5, borderRadius: radius.full, backgroundColor: theme.success },
    scheduledDot: { width: 5, height: 5, borderRadius: radius.full, backgroundColor: theme.accent },
    restDot: { width: 5, height: 5, borderRadius: radius.full, backgroundColor: theme.warning },
    islandFooterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingTop: spacing.xs + 2,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    legendRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2 },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    legendDot: { width: 5, height: 5, borderRadius: radius.full },
    legendLabel: { ...typography.caption, color: theme.textSecondary, fontWeight: '400' },
    rangeModeChip: {
      minHeight: 30,
      paddingHorizontal: 11,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rangeModeChipActive: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    rangeModeChipText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    rangeModeChipTextActive: {
      color: theme.primary,
    },
    dayHeaderRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingHorizontal: 2,
      paddingTop: spacing.xs,
    },
    dayHeaderCopy: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    daySectionTitle: {
      fontSize: 20,
      lineHeight: 26,
      fontWeight: '600',
      letterSpacing: -0.3,
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    daySectionSubtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '400',
    },
    sculptedIsland: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md + 2,
      gap: spacing.sm + 2,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 1,
      shadowRadius: 20,
      elevation: 2,
    },
    emptyDayCard: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
    },
    emptyDayCardWide: {
      maxWidth: 480,
      width: '100%',
    },
    rightPaneWide: {
      maxWidth: 480,
      width: '100%',
    },
    scheduledCopyWrap: {
      gap: 4,
    },
    islandTagRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: 2,
    },
    scheduledBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.xs,
      backgroundColor: isDark ? theme.accentSoft : theme.primarySoft,
    },
    badgeDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    scheduledBadgeText: {
      ...typography.caption,
      color: isDark ? theme.accent : theme.primary,
      fontWeight: '500',
    },
    islandDurationText: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
    },
    restHeaderInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    completedHeaderInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    restDayBadgeText: { ...typography.headline, fontWeight: '600', color: theme.warning },
    workoutRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    workoutRowCopy: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    workoutTime: {
      ...typography.headline,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    workoutMeta: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
      fontVariant: ['tabular-nums'],
    },
    workoutFocus: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textTertiary,
      lineHeight: 18,
    },
    workoutActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    pillActionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingTop: 2,
    },
    actionPillSecondary: {
      flex: 1,
      minWidth: 0,
      minHeight: 38,
      paddingHorizontal: 8,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionPillSecondaryText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    actionPillPrimary: {
      flex: 1.15,
      minWidth: 0,
      minHeight: 38,
      paddingHorizontal: 8,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionPillPrimaryText: {
      ...typography.footnote,
      color: theme.primaryText,
      fontWeight: '600',
    },
    compactPillSecondary: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    compactPillPrimary: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    compactPillPrimaryText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '500',
    },
    compactPillResume: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    compactPillResumeText: {
      ...typography.footnote,
      color: theme.primaryText,
      fontWeight: '600',
    },
    compactPillDanger: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: radius.sm,
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    compactPillDangerText: {
      ...typography.footnote,
      color: theme.danger,
      fontWeight: '500',
    },
    bottomCtaStack: {
      gap: spacing.sm,
      marginTop: 2,
    },
    bottomCtaStackWide: {
      maxWidth: 480,
      width: '100%',
    },
    emptyText: { ...typography.callout, fontWeight: '400', color: theme.textSecondary, lineHeight: 20 },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
    // Range mode styles
    rangeInfoCard: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.sm,
    },
    rangeHint: { ...typography.callout, fontWeight: '400', color: theme.textSecondary },
    rangeText: { ...typography.callout, color: theme.textPrimary, fontWeight: '500' },
    clearRangeText: { ...typography.footnote, color: theme.primary, fontWeight: '600' },
    // Modal styles
    rescheduleCard: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    modalTitle: { ...typography.title2, fontWeight: '600', color: theme.textPrimary },
    cancelText: { ...typography.body, fontWeight: '500', color: theme.primary },
    multiPlanHint: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    multiPlanList: {
      maxHeight: 320,
    },
    multiPlanListContent: {
      gap: spacing.xs,
      paddingBottom: spacing.xs,
    },
    multiPlanOption: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      gap: 2,
    },
    multiPlanOptionTitle: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    multiPlanOptionMeta: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    rescheduleContext: {
      backgroundColor: theme.primarySoft,
      borderRadius: radius.md,
      padding: spacing.sm,
      gap: 2,
    },
    rescheduleContextTitle: { ...typography.callout, color: theme.textPrimary, fontWeight: '600' },
    rescheduleContextMeta: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary },
    quickShiftRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    quickShiftChip: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    quickShiftChipActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    quickShiftChipText: { ...typography.footnote, color: theme.primary, fontWeight: '500' },
    quickShiftChipTextActive: { color: theme.primaryText, fontWeight: '600' },
    formLabel: { ...typography.footnote, color: theme.textSecondary, fontWeight: '500' },
    scopeRow: {
      flexDirection: 'row',
      gap: spacing.xs,
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      padding: 4,
    },
    scopePill: { flex: 1, alignItems: 'center', paddingVertical: spacing.xs, borderRadius: radius.sm },
    scopePillActive: { backgroundColor: theme.primary },
    scopePillText: { ...typography.footnote, color: theme.textSecondary, fontWeight: '500' },
    scopePillTextActive: { color: theme.primaryText, fontWeight: '600' },
    scopeHint: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary, lineHeight: 18 },
  });
