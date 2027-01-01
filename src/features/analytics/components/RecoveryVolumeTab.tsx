import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { BarChart } from '@/src/components/charts/BarChart';
import { LineChart } from '@/src/components/charts/LineChart';
import { SectionHeader } from '@/src/components/ui';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  normalizeMajorMuscleGroup,
  type MuscleRecoveryEntry,
  type WeeklyMuscleGroupHardSets,
} from '@/src/repositories/analyticsRepository';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

export interface RecoveryVolumeTabProps {
  dateRangeKey: string;
  activeRangeLabel: string;
  muscleRecovery: MuscleRecoveryEntry[];
  weeklyHardSets: WeeklyMuscleGroupHardSets[];
  volumeBounds: { min: number; max: number };
  weeklyVolume: Array<{ weekStart: string; totalVolume: number }>;
  muscleVolume: Array<{ muscleGroup: string; volume: number }>;
  completionRate: Array<{ weekStart: string; rate: number }>;
  isWideLayout: boolean;
  isChinese: boolean;
}

export function RecoveryVolumeTab({
  dateRangeKey,
  activeRangeLabel,
  muscleRecovery,
  weeklyHardSets,
  volumeBounds,
  weeklyVolume,
  muscleVolume,
  completionRate,
  isWideLayout,
  isChinese,
}: RecoveryVolumeTabProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const [selectedMuscleGroup, setSelectedMuscleGroup] = useState<string | null>(null);
  const [selectedVolumeWeekIndex, setSelectedVolumeWeekIndex] = useState<number | null>(null);

  useEffect(() => {
    setSelectedVolumeWeekIndex(null);
  }, [dateRangeKey]);

  const webCardShadow: ViewStyle | undefined = useMemo(
    () =>
      isWeb
        ? ({
            boxShadow: isDark
              ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06)'
              : '0 4px 16px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.025)',
          } as unknown as ViewStyle)
        : undefined,
    [isDark, isWeb],
  );

  const topMuscleVolume = useMemo(() => muscleVolume.slice(0, 7), [muscleVolume]);

  const selectedMuscleBarIndex = useMemo(() => {
    if (!selectedMuscleGroup) return null;
    const idx = topMuscleVolume.findIndex(
      (d) =>
        normalizeMajorMuscleGroup(d.muscleGroup) === selectedMuscleGroup ||
        d.muscleGroup === selectedMuscleGroup,
    );
    return idx >= 0 ? idx : null;
  }, [selectedMuscleGroup, topMuscleVolume]);

  const visibleWeeklyVolume = useMemo(
    () => (weeklyVolume.length > 14 ? weeklyVolume.slice(-14) : weeklyVolume),
    [weeklyVolume],
  );

  const getMuscleGroupLabel = useCallback(
    (muscleGroup: string) => {
      const normalized = muscleGroup.trim().toLowerCase().replace(/\s+/g, '_');

      if ((normalized === 'abs' || normalized === 'core') && isChinese) {
        return '腹肌';
      }

      return (
        t(`muscleGroups.${normalized}`, { defaultValue: '' }) ||
        t(`muscleGroups.${muscleGroup}`, { defaultValue: muscleGroup })
      );
    },
    [isChinese, t],
  );

  const muscleRecoverySection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-muscle-recovery">
      <SectionHeader
        title={isChinese ? '肌群恢复与疲劳模型' : 'Muscle Recovery & Fatigue'}
        subtitle={
          isChinese
            ? '基于近 7 天正式组与 RPE 指数衰减估算；点击肌群查看贡献动作'
            : 'Time-decay recovery from last 7d working sets & RPE · tap a muscle to inspect'
        }
      />
      <View style={[styles.card, webCardShadow]}>
        {muscleRecovery.length === 0 ? (
          <Text style={styles.hardSetEmpty}>{t('chart.logFewSessions')}</Text>
        ) : (
          <View style={styles.recoveryList}>
            {muscleRecovery.map((entry) => {
              const isActive = selectedMuscleGroup === entry.muscleGroup;
              const statusColor =
                entry.status === 'recovered'
                  ? theme.success
                  : entry.status === 'recovering'
                    ? theme.warning
                    : theme.danger;
              const statusBg =
                entry.status === 'recovered'
                  ? theme.successSoft
                  : entry.status === 'recovering'
                    ? theme.warningSoft
                    : theme.dangerSoft;
              const statusBorder =
                entry.status === 'recovered'
                  ? theme.successBorder
                  : entry.status === 'recovering'
                    ? theme.warningBorder
                    : theme.dangerBorder;
              const statusLabel =
                entry.status === 'recovered'
                  ? isChinese
                    ? '已恢复'
                    : 'Recovered'
                  : entry.status === 'recovering'
                    ? isChinese
                      ? '恢复中'
                      : 'Recovering'
                    : isChinese
                      ? '疲劳'
                      : 'Fatigued';

              const trainedAgoLabel =
                entry.hoursSinceTrained == null
                  ? isChinese
                    ? '近7天未练'
                    : 'Untrained 7d'
                  : entry.hoursSinceTrained < 24
                    ? isChinese
                      ? `${Math.max(1, Math.round(entry.hoursSinceTrained))}小时前`
                      : `${Math.max(1, Math.round(entry.hoursSinceTrained))}h ago`
                    : isChinese
                      ? `${(entry.hoursSinceTrained / 24).toFixed(1)}天前`
                      : `${(entry.hoursSinceTrained / 24).toFixed(1)}d ago`;

              return (
                <View key={entry.muscleGroup} style={styles.recoveryItemWrap}>
                  <Pressable
                    onPress={() => {
                      triggerHapticSelection();
                      setSelectedMuscleGroup((prev) =>
                        prev === entry.muscleGroup ? null : entry.muscleGroup,
                      );
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isActive, selected: isActive }}
                    testID={`muscle-recovery-row-${entry.muscleGroup}`}
                    style={({ pressed }) => [
                      styles.recoveryRow,
                      isActive && {
                        borderColor: theme.primary,
                        backgroundColor: theme.surfaceMuted,
                      },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.recoveryHeaderRow}>
                      <View style={styles.recoveryTitleCluster}>
                        <Text style={styles.recoveryGroupName} numberOfLines={1}>
                          {getMuscleGroupLabel(entry.muscleGroup)}
                        </Text>
                        <Text style={styles.recoveryTrainedAgo} numberOfLines={1}>
                          {trainedAgoLabel}
                        </Text>
                      </View>
                      <View style={styles.recoveryMetaCluster}>
                        <Text style={styles.recoveryEffectiveSets}>
                          {`${entry.effectiveSets7d} ${isChinese ? '组' : 'sets'}`}
                        </Text>
                        <View
                          style={[
                            styles.hardSetBadge,
                            {
                              backgroundColor: statusBg,
                              borderColor: statusBorder,
                            },
                          ]}
                        >
                          <Text
                            style={[styles.hardSetBadgeText, { color: statusColor }]}
                            numberOfLines={1}
                          >
                            {`${entry.recoveryPct}% · ${statusLabel}`}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.hardSetTrack}>
                      <View
                        style={[
                          styles.hardSetFill,
                          {
                            width: `${Math.max(0, Math.min(100, entry.recoveryPct))}%`,
                            backgroundColor: statusColor,
                          },
                        ]}
                      />
                    </View>
                  </Pressable>

                  {isActive ? (
                    <View
                      style={styles.drilldownPanel}
                      testID={`muscle-recovery-drilldown-${entry.muscleGroup}`}
                    >
                      <View style={styles.drilldownHeader}>
                        <Text style={styles.drilldownTitle}>
                          {isChinese
                            ? `${getMuscleGroupLabel(entry.muscleGroup)} · 7日贡献动作`
                            : `${getMuscleGroupLabel(entry.muscleGroup)} · 7d Contributing Exercises`}
                        </Text>
                        <Text style={styles.drilldownSummary}>
                          {isChinese
                            ? `共 ${entry.effectiveSets7d} 有效组`
                            : `${entry.effectiveSets7d} eff. sets`}
                        </Text>
                      </View>
                      {entry.contributions.length === 0 ? (
                        <Text style={styles.drilldownEmpty}>
                          {isChinese
                            ? '近 7 天暂无该肌群正式组，已完全恢复。'
                            : 'No working sets logged in the last 7 days — fully recovered.'}
                        </Text>
                      ) : (
                        entry.contributions.map((contrib, idx) => (
                          <View
                            key={`${contrib.exerciseNameEn}-${idx}`}
                            style={[
                              styles.drilldownRow,
                              idx > 0 && styles.drilldownRowDivider,
                            ]}
                          >
                            <View style={styles.drilldownLeft}>
                              <Text style={styles.drilldownExercise} numberOfLines={1}>
                                {isChinese ? contrib.exerciseNameZh : contrib.exerciseNameEn}
                              </Text>
                              <Text style={styles.drilldownDate}>
                                {isChinese ? `最近 ${contrib.lastDate}` : `Last ${contrib.lastDate}`}
                              </Text>
                            </View>
                            <Text style={styles.drilldownSets}>
                              {`${contrib.effectiveSets} ${isChinese ? '有效组' : 'eff. sets'}`}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );

  const weeklyHardSetsSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-weekly-hard-sets">
      <SectionHeader
        title={t('analytics.weeklyHardSets')}
        subtitle={t('analytics.weeklyHardSetsSub', {
          min: volumeBounds.min,
          max: volumeBounds.max,
        })}
      />
      <View style={[styles.card, webCardShadow]}>
        {weeklyHardSets.length === 0 ? (
          <Text style={styles.hardSetEmpty}>{t('chart.logFewSessions')}</Text>
        ) : (
          <View style={styles.hardSetsList}>
            {weeklyHardSets.map((item) => {
              const maxScale = Math.max(1, volumeBounds.max);
              const fillPct = Math.min(
                100,
                Math.max(0, Math.round((item.effectiveSets / maxScale) * 100)),
              );

              const statusColor =
                item.status === 'optimal'
                  ? theme.success
                  : item.status === 'high'
                    ? theme.danger
                    : theme.warning;
              const statusBg =
                item.status === 'optimal'
                  ? theme.successSoft
                  : item.status === 'high'
                    ? theme.dangerSoft
                    : theme.warningSoft;
              const statusBorder =
                item.status === 'optimal'
                  ? theme.successBorder
                  : item.status === 'high'
                    ? theme.dangerBorder
                    : theme.warningBorder;
              const statusLabel =
                item.status === 'optimal'
                  ? t('analytics.volumeOptimal')
                  : item.status === 'high'
                    ? t('analytics.volumeHigh')
                    : t('analytics.volumeLow');

              return (
                <View key={item.muscleGroup} style={styles.hardSetRow}>
                  <View style={styles.hardSetHeaderRow}>
                    <Text style={styles.hardSetGroup} numberOfLines={1}>
                      {getMuscleGroupLabel(item.muscleGroup)}
                    </Text>
                    <View style={styles.hardSetMeta}>
                      <Text style={styles.hardSetCount}>
                        {`${item.effectiveSets} ${isChinese ? '组' : 'sets'}`}
                      </Text>
                      <View
                        style={[
                          styles.hardSetBadge,
                          {
                            backgroundColor: statusBg,
                            borderColor: statusBorder,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.hardSetBadgeText, { color: statusColor }]}
                          numberOfLines={1}
                        >
                          {statusLabel}
                        </Text>
                      </View>
                    </View>
                  </View>
                  <View style={styles.hardSetTrack}>
                    <View
                      style={[
                        styles.hardSetFill,
                        {
                          width: `${fillPct}%`,
                          backgroundColor: statusColor,
                        },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );

  const weeklyVolumeSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-weekly-volume">
      <SectionHeader
        title={t('analytics.weeklyVolume')}
        subtitle={t('analytics.tonnageByWeek')}
      />
      <View style={[styles.card, webCardShadow]}>
        <BarChart
          title={`${t('analytics.totalVolumeKg')} (${activeRangeLabel})`}
          data={visibleWeeklyVolume.map((d) => ({
            label: d.weekStart.slice(5),
            value: Math.round(d.totalVolume),
          }))}
          unit="kg"
          selectedIndex={selectedVolumeWeekIndex}
          onSelectBar={(_item, idx) => {
            setSelectedVolumeWeekIndex((prev) => (prev === idx ? null : idx));
          }}
        />
      </View>
    </View>
  );

  const muscleVolumeSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-muscle-volume">
      <SectionHeader
        title={
          isChinese
            ? `肌群训练量分布（${activeRangeLabel}）`
            : `Muscle Group Volume (${activeRangeLabel})`
        }
        subtitle={t('analytics.whichAreasReceivedWork')}
      />
      <View style={[styles.card, webCardShadow]}>
        <BarChart
          title={t('analytics.volumeByMuscleGroup')}
          data={topMuscleVolume.map((d) => ({
            label: getMuscleGroupLabel(d.muscleGroup),
            value: Math.round(d.volume),
          }))}
          unit="kg"
          selectedIndex={selectedMuscleBarIndex}
          onSelectBar={(_item, idx) => {
            const raw = topMuscleVolume[idx]?.muscleGroup;
            if (!raw) return;
            const normalized = normalizeMajorMuscleGroup(raw) ?? raw;
            setSelectedMuscleGroup((prev) => (prev === normalized ? null : normalized));
          }}
        />
      </View>
    </View>
  );

  const completionRateSection = (
    <View testID="analytics-completion-rate">
      <SectionHeader
        title={t('analytics.weeklyCompletionRate')}
        subtitle={t('analytics.howMuchPlannedWork')}
      />
      <View style={[styles.card, webCardShadow]}>
        <LineChart
          title={t('analytics.avgCompletionPct')}
          data={completionRate.map((d) => ({
            label: d.weekStart.slice(5),
            value: Math.min(100, Math.round(d.rate > 1 ? d.rate : d.rate * 100)),
          }))}
          color={theme.success}
          unit="%"
        />
      </View>
    </View>
  );

  return isWideLayout ? (
    <>
      <View style={styles.desktopGridRow}>
        {muscleRecoverySection}
        {weeklyHardSetsSection}
      </View>
      <View style={styles.desktopGridRow}>
        {weeklyVolumeSection}
        {muscleVolumeSection}
      </View>
      {completionRateSection}
    </>
  ) : (
    <>
      {muscleRecoverySection}
      {weeklyHardSetsSection}
      {weeklyVolumeSection}
      {muscleVolumeSection}
      {completionRateSection}
    </>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>, isDark: boolean) =>
  StyleSheet.create({
    desktopGridRow: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'flex-start',
    },
    desktopGridCol: {
      flex: 1,
      minWidth: 0,
    },
    card: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: isDark ? theme.border : theme.borderLight,
      padding: spacing.lg,
      shadowColor: isDark ? 'transparent' : theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: isDark ? 0 : 12,
      elevation: isDark ? 0 : 1,
    },
    recoveryList: {
      gap: spacing.sm,
    },
    recoveryItemWrap: {
      gap: spacing.xs,
    },
    recoveryRow: {
      minHeight: 44,
      justifyContent: 'center',
      gap: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    recoveryHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    recoveryTitleCluster: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.sm,
    },
    recoveryGroupName: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '500',
      flexShrink: 1,
    },
    recoveryTrainedAgo: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    recoveryMetaCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexShrink: 0,
    },
    recoveryEffectiveSets: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    drilldownPanel: {
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      gap: spacing.xs,
    },
    drilldownHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    drilldownTitle: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
    },
    drilldownSummary: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    drilldownEmpty: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    drilldownRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    drilldownRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    drilldownLeft: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    drilldownExercise: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    drilldownDate: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    drilldownSets: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    hardSetsList: {
      gap: spacing.md,
    },
    hardSetRow: {
      gap: spacing.sm,
    },
    hardSetHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    hardSetGroup: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '500',
      flex: 1,
      minWidth: 0,
    },
    hardSetMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexShrink: 0,
    },
    hardSetCount: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    hardSetBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
    },
    hardSetBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    hardSetTrack: {
      height: 8,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    hardSetFill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    hardSetEmpty: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  });
