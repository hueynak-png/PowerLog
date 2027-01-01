import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import type { ProgramDay, WorkoutSession } from '@/src/domain/types';
import { spacing, typography } from '@/src/theme';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export type ScheduledDayItem = ProgramDay & {
  programName: string;
  programId: string;
  weekNumber: number;
  exerciseCount: number;
};

export interface WeekAgendaListProps {
  weekDates: string[];
  weekRangeLabel: string;
  weekWorkoutsByDate: Record<string, WorkoutSession[]>;
  weekScheduledByDate: Record<string, ScheduledDayItem[]>;
  weekRestDates: Set<string>;
  selectedDate: string;
  today: string;
  isRangeMode: boolean;
  rangeStart: string | null;
  rangeEnd: string | null;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onSelectDate: (dateStr: string) => void;
}

const isDateInRange = (date: string, start: string | null, end: string | null): boolean => {
  if (!start || !end) return false;
  const [lo, hi] = start <= end ? [start, end] : [end, start];
  return date > lo && date < hi;
};

export function WeekAgendaList({
  weekDates,
  weekRangeLabel,
  weekWorkoutsByDate,
  weekScheduledByDate,
  weekRestDates,
  selectedDate,
  today,
  isRangeMode,
  rangeStart,
  rangeEnd,
  onPrevWeek,
  onNextWeek,
  onSelectDate,
}: WeekAgendaListProps) {
  const { t, i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  return (
    <>
      <View style={styles.weekNav}>
        <Pressable
          onPress={onPrevWeek}
          accessibilityRole="button"
          accessibilityLabel={t('calendar.prevWeek', {
            defaultValue: isZh ? '上一周' : 'Previous week',
          })}
          style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
        >
          <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
            <Path
              d="M15 6L9 12L15 18"
              stroke={theme.textPrimary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
        <Text style={styles.weekTitle}>{weekRangeLabel}</Text>
        <Pressable
          onPress={onNextWeek}
          accessibilityRole="button"
          accessibilityLabel={t('calendar.nextWeek', {
            defaultValue: isZh ? '下一周' : 'Next week',
          })}
          style={({ pressed }) => [styles.navBtn, pressed && styles.pressed]}
        >
          <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
            <Path
              d="M9 6L15 12L9 18"
              stroke={theme.textPrimary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
      </View>

      <View style={styles.list}>
        {weekDates.map((dateStr, idx) => {
          const daySessions = weekWorkoutsByDate[dateStr] ?? [];
          const dayCompleted = daySessions.filter((w) => Boolean(w.endedAt || w.durationSeconds));
          const dayActive = daySessions.filter((w) => !w.endedAt && !w.durationSeconds);
          const dayScheduled = weekScheduledByDate[dateStr] ?? [];
          const isRest = weekRestDates.has(dateStr);
          const isSelected = dateStr === selectedDate;
          const isToday = dateStr === today;
          const isRangeEndpoint = isRangeMode && (rangeStart === dateStr || rangeEnd === dateStr);
          const isMidRange = isRangeMode && isDateInRange(dateStr, rangeStart, rangeEnd);
          const isHighlighted = isRangeMode ? isRangeEndpoint : isSelected;
          const dayVolume = dayCompleted.reduce((sum, w) => sum + (w.totalVolume ?? 0), 0);

          return (
            <Pressable
              key={dateStr}
              testID={`week-agenda-day-${dateStr}`}
              onPress={() => onSelectDate(dateStr)}
              accessibilityRole="button"
              accessibilityState={{ selected: isHighlighted }}
              style={({ pressed }) => [
                styles.row,
                isToday && !isHighlighted && styles.rowToday,
                isMidRange && styles.rowInRange,
                isHighlighted && styles.rowSelected,
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.dateCol}>
                <View style={styles.weekdayRow}>
                  <Text style={[styles.weekday, isHighlighted && styles.textSelected]}>
                    {t(`weekdays.${WEEKDAYS[idx]}`)}
                  </Text>
                  {isToday ? (
                    <View style={styles.todayTag}>
                      <Text style={styles.todayTagText}>{t('common.today')}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.dateText}>{dateStr.slice(5)}</Text>
              </View>

              <View style={styles.badges}>
                {dayCompleted.length > 0 ? (
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: theme.successSoft, borderColor: theme.successBorder },
                    ]}
                  >
                    <View style={[styles.filledDot, { backgroundColor: theme.success }]} />
                    <Text
                      style={[styles.statusBadgeText, { color: theme.success }]}
                      numberOfLines={1}
                    >
                      {isZh
                        ? `${dayCompleted.length} 练已完成${dayVolume > 0 ? ` · ${Math.round(dayVolume).toLocaleString()} kg` : ''}`
                        : `${dayCompleted.length} done${dayVolume > 0 ? ` · ${Math.round(dayVolume).toLocaleString()} kg` : ''}`}
                    </Text>
                  </View>
                ) : null}

                {dayActive.length > 0 ? (
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
                    ]}
                  >
                    <View style={[styles.filledDot, { backgroundColor: theme.primary }]} />
                    <Text
                      style={[styles.statusBadgeText, { color: theme.primary }]}
                      numberOfLines={1}
                    >
                      {t('calendar.statusActive', { defaultValue: isZh ? '进行中' : 'Active' })}
                    </Text>
                  </View>
                ) : null}

                {dayScheduled.length > 0 ? (
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
                    ]}
                  >
                    <View style={[styles.hollowRing, { borderColor: theme.primary }]} />
                    <Text
                      style={[styles.statusBadgeText, { color: theme.primary }]}
                      numberOfLines={1}
                    >
                      {dayScheduled[0].title ||
                        (isZh ? `${dayScheduled.length} 项计划` : `${dayScheduled.length} plan`)}
                    </Text>
                  </View>
                ) : null}

                {isRest ? (
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
                    ]}
                  >
                    <View style={[styles.dashMark, { backgroundColor: theme.warning }]} />
                    <Text
                      style={[styles.statusBadgeText, { color: theme.warning }]}
                      numberOfLines={1}
                    >
                      {t('calendar.statusRest', { defaultValue: isZh ? '休息日' : 'Rest' })}
                    </Text>
                  </View>
                ) : null}

                {dayCompleted.length === 0 &&
                dayActive.length === 0 &&
                dayScheduled.length === 0 &&
                !isRest ? (
                  <Text style={styles.emptyText}>
                    {t('calendar.statusOpen', { defaultValue: isZh ? '无安排' : 'Open' })}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    weekNav: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 2,
    },
    navBtn: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    weekTitle: {
      ...typography.headline,
      fontSize: 17,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    list: {
      gap: spacing.xs + 2,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 52,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    rowToday: {
      borderColor: theme.primaryBorder,
    },
    rowInRange: {
      backgroundColor: theme.primarySoft,
    },
    rowSelected: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primary,
    },
    dateCol: {
      width: 82,
      gap: 2,
    },
    weekdayRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    weekday: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    textSelected: {
      color: theme.primary,
      fontWeight: '600',
    },
    todayTag: {
      borderRadius: radius.xs,
      backgroundColor: theme.primary,
      paddingHorizontal: 6,
      paddingVertical: 1,
    },
    todayTagText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.primaryText,
    },
    dateText: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    badges: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 6,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: radius.xs,
      borderWidth: 1,
      maxWidth: '100%',
    },
    filledDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    hollowRing: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
      borderWidth: 1.5,
      backgroundColor: 'transparent',
    },
    dashMark: {
      width: 8,
      height: 2,
      borderRadius: 1,
    },
    statusBadgeText: {
      ...typography.caption,
      fontWeight: '500',
      flexShrink: 1,
    },
    emptyText: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
    },
    pressed: {
      opacity: 0.82,
      transform: [{ scale: 0.98 }],
    },
  });
