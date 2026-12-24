import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, type Href } from 'expo-router';

import { useColorScheme } from '@/components/useColorScheme';
import { BarChart } from '@/src/components/charts/BarChart';
import { LineChart } from '@/src/components/charts/LineChart';
import {
  GeminiBackdrop,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
  SegmentedSlider,
} from '@/src/components/ui';
import type { NutritionEntry, Profile } from '@/src/domain/types';
import { NutritionAnalyticsCard } from '@/src/features/analytics/components/NutritionAnalyticsCard';
import { useDatabase } from '@/src/hooks/useDatabase';
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  getBodyweightTrend,
  getCurrentCycle,
  getCurrentE1rmForLift,
  getE1RMHistory,
  getMaxes,
  getMuscleGroupVolume,
  getProfile,
  getRecentNutrition,
  getRPEDistribution,
  getWeeklyCompletionRate,
  getWeeklyMuscleHeatmap,
  getWeeklyVolume,
  getWorkoutsByDateRange,
} from '@/src/repositories';
import { useTranslation } from 'react-i18next';

import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

type LiftFilter = 'all' | 'squat' | 'bench' | 'deadlift';

const MAIN_LIFTS: Array<{ liftFamily: 'squat' | 'bench' | 'deadlift'; label: string }> = [
  { liftFamily: 'squat', label: 'Squat' },
  { liftFamily: 'bench', label: 'Bench' },
  { liftFamily: 'deadlift', label: 'Deadlift' },
];

function getCurrentWeekBounds(): { weekStart: string; weekEnd: string } {
  const now = new Date();
  const day = now.getDay();
  const mondayDelta = day === 0 ? -6 : 1 - day;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + mondayDelta);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return {
    weekStart: formatLocalDate(monday),
    weekEnd: formatLocalDate(sunday),
  };
}

export function AnalyticsScreen() {
  const db = useDatabase();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const mainLifts = useMemo(
    () =>
      MAIN_LIFTS.map((lift) => ({
        ...lift,
        color:
          lift.liftFamily === 'squat'
            ? theme.primary
            : lift.liftFamily === 'bench'
              ? theme.success
              : theme.warning,
      })),
    [theme],
  );

  const [e1rmData, setE1rmData] = useState<Record<string, { date: string; e1rm: number }[]>>({});
  const [currentE1rm, setCurrentE1rm] = useState<Record<string, number | null>>({});
  const [savedMaxes, setSavedMaxes] = useState<
    Partial<Record<'squat' | 'bench' | 'deadlift', number>>
  >({});
  const [weeklyVolume, setWeeklyVolume] = useState<{ weekStart: string; totalVolume: number }[]>([]);
  const [rpe, setRpe] = useState<{ low: number; medium: number; high: number }>({ low: 0, medium: 0, high: 0 });
  const [completionRate, setCompletionRate] = useState<{ weekStart: string; rate: number }[]>([]);
  const [bodyweight, setBodyweight] = useState<{ date: string; bodyweight: number }[]>([]);
  const [muscleVolume, setMuscleVolume] = useState<{ muscleGroup: string; volume: number }[]>([]);
  const [muscleHeatmap, setMuscleHeatmap] = useState<{ muscleGroup: string; volume: number }[]>([]);
  const [weeklySessionProgress, setWeeklySessionProgress] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 0,
  });
  const [selectedLiftFilter, setSelectedLiftFilter] = useState<LiftFilter>('all');
  const [selectedMuscleGroup, setSelectedMuscleGroup] = useState<string | null>(null);
  const [recentNutrition, setRecentNutrition] = useState<NutritionEntry[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!db) return;

    const load = async () => {
      setIsLoading(true);
      const { weekStart, weekEnd } = getCurrentWeekBounds();
      const [
        vol,
        sqE1rm,
        bnE1rm,
        dlE1rm,
        rpeD,
        comp,
        bw,
        mv,
        hm,
        sqCur,
        bnCur,
        dlCur,
        maxes,
        weekSessions,
        activeCycle,
        nutritionRecent,
        profileRow,
      ] = await Promise.all([
        getWeeklyVolume(db, 12),
        getE1RMHistory(db, 'squat', 20),
        getE1RMHistory(db, 'bench', 20),
        getE1RMHistory(db, 'deadlift', 20),
        getRPEDistribution(db, 30),
        getWeeklyCompletionRate(db, 12),
        getBodyweightTrend(db, 90),
        getMuscleGroupVolume(db, 30),
        getWeeklyMuscleHeatmap(db, 7),
        getCurrentE1rmForLift(db, 'squat'),
        getCurrentE1rmForLift(db, 'bench'),
        getCurrentE1rmForLift(db, 'deadlift'),
        getMaxes(db),
        getWorkoutsByDateRange(db, weekStart, weekEnd),
        getCurrentCycle(db),
        getRecentNutrition(db, 30),
        getProfile(db),
      ]);

      // Track the first valid positive oneRm per main lift so the strength board
      // can fall back to the user's saved reference baselines.
      const resolvedMaxes: Partial<Record<'squat' | 'bench' | 'deadlift', number>> = {};
      for (const row of maxes ?? []) {
        const record = row as unknown as Record<string, unknown>;
        const rawLift =
          record.liftType ??
          record.lift_type ??
          record.liftFamily ??
          record.lift_family ??
          '';
        const liftKey = String(rawLift).trim().toLowerCase();
        if (liftKey !== 'squat' && liftKey !== 'bench' && liftKey !== 'deadlift') {
          continue;
        }
        const oneRm = Number(record.oneRm ?? record.one_rm ?? record.oneRmKg ?? 0);
        if (!Number.isFinite(oneRm) || oneRm <= 0) {
          continue;
        }
        if (resolvedMaxes[liftKey] == null) {
          resolvedMaxes[liftKey] = oneRm;
        }
      }

      const completedThisWeek = weekSessions.filter(
        (session) =>
          Boolean(session.endedAt) ||
          (session.durationSeconds != null && session.durationSeconds > 0) ||
          (session.completionRate != null && session.completionRate > 0),
      ).length;
      const targetThisWeek = activeCycle?.trainingDaysPerWeek
        ? Math.max(activeCycle.trainingDaysPerWeek, completedThisWeek)
        : weekSessions.length;

      setWeeklyVolume(vol);
      setE1rmData({ squat: sqE1rm, bench: bnE1rm, deadlift: dlE1rm });
      setCurrentE1rm({ squat: sqCur, bench: bnCur, deadlift: dlCur });
      setSavedMaxes(resolvedMaxes);
      setRpe(rpeD);
      setCompletionRate(comp);
      setBodyweight(bw);
      setMuscleVolume(mv);
      setMuscleHeatmap(hm);
      setWeeklySessionProgress({ completed: completedThisWeek, total: targetThisWeek });
      setRecentNutrition(nutritionRecent);
      setProfile(profileRow);
      setIsLoading(false);
    };

    void load();
  }, [db]);

  const language = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const isChinese = language.startsWith('zh');

  const liftFilterOptions = useMemo(
    () => [
      { value: 'all' as LiftFilter, label: isChinese ? '全部' : 'All' },
      { value: 'squat' as LiftFilter, label: t('analytics.squat') },
      { value: 'bench' as LiftFilter, label: t('analytics.bench') },
      { value: 'deadlift' as LiftFilter, label: t('analytics.deadlift') },
    ],
    [isChinese, t],
  );

  const handleSelectLiftFilter = useCallback((next: LiftFilter) => {
    triggerHapticSelection();
    setSelectedLiftFilter(next);
  }, []);

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.075), 0 14px 36px rgba(0, 0, 0, 0.44)'
          : '0 10px 28px rgba(15, 23, 42, 0.065), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webBentoShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 10px 28px rgba(0, 0, 0, 0.38)'
          : '0 8px 24px rgba(15, 23, 42, 0.055), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webSoftTileShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.055), 0 8px 20px rgba(0, 0, 0, 0.32)'
          : '0 6px 18px rgba(15, 23, 42, 0.045), 0 1px 4px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  if (!db || isLoading) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loading}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loadingAnalytics')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const rpeTotal = rpe.low + rpe.medium + rpe.high;
  const rpeLowPct = rpeTotal > 0 ? Math.round((rpe.low / rpeTotal) * 100) : 0;
  const rpeMedPct = rpeTotal > 0 ? Math.round((rpe.medium / rpeTotal) * 100) : 0;
  const rpeHighPct = rpeTotal > 0 ? Math.max(0, 100 - rpeLowPct - rpeMedPct) : 0;

  const latestVolume = weeklyVolume.at(-1)?.totalVolume ?? 0;
  const latestCompletion = completionRate.at(-1)?.rate ?? 0;
  const latestCompletionPct = Math.min(
    100,
    Math.round(latestCompletion > 1 ? latestCompletion : latestCompletion * 100),
  );
  const latestBodyweight = bodyweight.at(-1)?.bodyweight;

  const visibleLifts =
    selectedLiftFilter === 'all'
      ? mainLifts
      : mainLifts.filter((lift) => lift.liftFamily === selectedLiftFilter);

  const getMuscleGroupLabel = (muscleGroup: string) => {
    const normalized = muscleGroup.trim().toLowerCase().replace(/\s+/g, '_');

    if ((normalized === 'abs' || normalized === 'core') && isChinese) {
      return '腹肌';
    }

    return (
      t(`muscleGroups.${normalized}`, { defaultValue: '' }) ||
      t(`muscleGroups.${muscleGroup}`, { defaultValue: muscleGroup })
    );
  };

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              { paddingBottom: spacing.dockBottomInset + 24 + insets.bottom },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {/* Open A2 Frameless Large Title Header */}
            <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
              <View style={styles.heroHeaderRow}>
                <View style={styles.heroTitleBlock}>
                  <Text style={styles.pageTitle}>{t('nav.analytics')}</Text>
                  <Text style={styles.subtitle}>{t('analytics.strengthTrendsWorkload')}</Text>
                </View>

                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    router.push('/review' as Href);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={isChinese ? '周复盘' : 'Weekly Review'}
                  style={({ pressed }) => [
                    styles.reviewPill,
                    webSoftTileShadow,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.reviewPillText}>
                    {isChinese ? '周复盘 ›' : 'Review ›'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Asymmetric A3 Organic Bento Summary Row */}
            <View style={styles.bentoRow}>
              <View style={[styles.bentoLeftIsland, webBentoShadow]}>
                <View style={styles.bentoRingRow}>
                  <ProgressRing
                    progress={latestCompletionPct / 100}
                    size={48}
                    strokeWidth={4.5}
                    color={theme.success}
                    trackColor={theme.surfaceMuted}
                  >
                    <Text style={styles.ringPercentText}>{`${latestCompletionPct}%`}</Text>
                  </ProgressRing>
                  <View style={styles.bentoLeftText}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isChinese ? '本周吨位' : t('analytics.thisWeek')}
                    </Text>
                    <Text style={styles.bentoHeroValue} numberOfLines={1}>
                      {latestVolume ? `${Math.round(latestVolume).toLocaleString()} kg` : '—'}
                    </Text>
                    <Text style={styles.bentoSubReadout} numberOfLines={1}>
                      {isChinese
                        ? `完成率 ${latestCompletionPct}%`
                        : `${latestCompletionPct}% ${t('common.complete')}`}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={styles.bentoRightStack}>
                <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                  <Text style={styles.bentoLabel} numberOfLines={1}>
                    {t('analytics.bodyweight')}
                  </Text>
                  <Text style={styles.bentoTileValue} numberOfLines={1}>
                    {latestBodyweight ? `${latestBodyweight} kg` : '—'}
                  </Text>
                </View>

                <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                  <Text style={styles.bentoLabel} numberOfLines={1}>
                    {isChinese ? '本周训练' : 'Weekly Sessions'}
                  </Text>
                  <Text style={styles.bentoTileValue} numberOfLines={1}>
                    {weeklySessionProgress.total > 0
                      ? isChinese
                        ? `${weeklySessionProgress.completed} / ${weeklySessionProgress.total} 练`
                        : `${weeklySessionProgress.completed} / ${weeklySessionProgress.total}`
                      : '—'}
                  </Text>
                </View>
              </View>
            </View>

            {/* Current 1RM Strength Board — Sculpted 28px Island */}
            <SectionHeader
              title={t('analytics.strengthBoard')}
              subtitle={
                isChinese
                  ? '实测按 RPE 修正 Epley 推算，暂无实测时显示基准 1RM。'
                  : t('analytics.currentEstimated1RM')
              }
            />
            <View style={[styles.island28, webIslandShadow]}>
              <View style={styles.strengthBoardRow}>
                {mainLifts.map((lift, idx) => {
                  const liveValue = currentE1rm[lift.liftFamily];
                  const hasLive = liveValue != null && liveValue > 0;
                  const baseline = savedMaxes[lift.liftFamily];
                  const hasBaseline = baseline != null && baseline > 0;
                  const displayValue = hasLive ? liveValue : hasBaseline ? baseline : null;
                  const baseLabel = t(`analytics.${lift.liftFamily}`);
                  const isBaseFallback = !hasLive && hasBaseline;
                  return (
                    <View
                      key={lift.liftFamily}
                      style={[
                        styles.strengthCell,
                        idx > 0 && styles.strengthCellDivider,
                      ]}
                    >
                      <View style={styles.strengthLabelRow}>
                        <View style={[styles.liftDot, { backgroundColor: lift.color }]} />
                        <Text style={styles.strengthCellLabel} numberOfLines={1}>
                          {baseLabel}
                        </Text>
                      </View>
                      <Text
                        style={[styles.strengthCellValue, { color: lift.color }]}
                        numberOfLines={1}
                      >
                        {displayValue != null ? String(Math.round(displayValue * 10) / 10) : '—'}
                        {displayValue != null ? (
                          <Text style={styles.strengthCellUnit}> kg</Text>
                        ) : null}
                      </Text>
                      <Text style={styles.strengthCellSub} numberOfLines={1}>
                        {isBaseFallback
                          ? isChinese
                            ? '基准 1RM'
                            : 'Baseline'
                          : hasLive
                            ? isChinese
                              ? '实测推算'
                              : 'Est. 1RM'
                            : isChinese
                              ? '未设定'
                              : 'Not set'}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            {/* e1RM Curves — Sculpted 28px Island with Interactive Segment Filter */}
            <SectionHeader
              title={t('analytics.estimated1RMTrend')}
              subtitle={t('analytics.followMainLiftStrength')}
            />
            <View style={[styles.island28, styles.chartIslandGap, webIslandShadow]}>
              <SegmentedSlider
                options={liftFilterOptions}
                value={selectedLiftFilter}
                onChange={handleSelectLiftFilter}
                testID="analytics-lift-filter"
              />
              {visibleLifts.map((lift) => (
                <LineChart
                  key={lift.liftFamily}
                  title={t(`analytics.${lift.liftFamily}`)}
                  data={(e1rmData[lift.liftFamily] ?? []).map((d) => ({
                    label: d.date.slice(5),
                    value: d.e1rm,
                  }))}
                  color={lift.color}
                  unit="kg"
                />
              ))}
            </View>

            {/* Weekly Volume — Sculpted 24px Island */}
            <SectionHeader
              title={t('analytics.weeklyVolume')}
              subtitle={t('analytics.tonnageByWeek')}
            />
            <View style={[styles.island24, webBentoShadow]}>
              <LineChart
                title={t('analytics.totalVolumeKg')}
                data={weeklyVolume.map((d) => ({
                  label: d.weekStart.slice(5),
                  value: d.totalVolume,
                }))}
                color={theme.primary}
                unit="kg"
              />
            </View>

            {/* Completion Rate — Sculpted 24px Island */}
            <SectionHeader
              title={t('analytics.weeklyCompletionRate')}
              subtitle={t('analytics.howMuchPlannedWork')}
            />
            <View style={[styles.island24, webBentoShadow]}>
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

            {/* RPE Distribution — Single Sculpted 24px Island with Stacked Bar + 3 Inline Tabular Readouts */}
            <SectionHeader
              title={t('analytics.rpeDistribution30Days')}
              subtitle={t('analytics.intensityBalance')}
            />
            <View style={[styles.island24, styles.rpeIsland, webBentoShadow]}>
              <View style={styles.rpeHeaderRow}>
                <Text style={styles.rpeTitle}>{t('analytics.rpeBreakdown')}</Text>
                <View style={styles.rpeTotalBadge}>
                  <Text style={styles.rpeTotalBadgeText}>
                    {isChinese ? `${rpeTotal} 组` : `${rpeTotal} sets`}
                  </Text>
                </View>
              </View>

              <View style={styles.stackedBarTrack}>
                {rpeTotal > 0 ? (
                  <>
                    {rpe.low > 0 ? (
                      <View
                        style={[
                          styles.stackedBarSeg,
                          { flex: rpe.low, backgroundColor: theme.rpeLow },
                        ]}
                      />
                    ) : null}
                    {rpe.medium > 0 ? (
                      <View
                        style={[
                          styles.stackedBarSeg,
                          { flex: rpe.medium, backgroundColor: theme.rpeMedium },
                        ]}
                      />
                    ) : null}
                    {rpe.high > 0 ? (
                      <View
                        style={[
                          styles.stackedBarSeg,
                          { flex: rpe.high, backgroundColor: theme.rpeHigh },
                        ]}
                      />
                    ) : null}
                  </>
                ) : (
                  <View style={styles.stackedBarEmpty} />
                )}
              </View>

              <View style={styles.rpeReadoutRow}>
                <View style={styles.rpeReadoutItem}>
                  <View style={styles.rpeReadoutLabelRow}>
                    <View style={[styles.rpeDot, { backgroundColor: theme.rpeLow }]} />
                    <Text style={styles.rpeReadoutLabel} numberOfLines={1}>
                      {t('analytics.low67')}
                    </Text>
                  </View>
                  <Text
                    style={[styles.rpeReadoutValue, { color: theme.rpeLow }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {rpe.low}
                    <Text style={styles.rpeReadoutPct}>{` · ${rpeLowPct}%`}</Text>
                  </Text>
                </View>

                <View style={[styles.rpeReadoutItem, styles.rpeReadoutDivider]}>
                  <View style={styles.rpeReadoutLabelRow}>
                    <View style={[styles.rpeDot, { backgroundColor: theme.rpeMedium }]} />
                    <Text style={styles.rpeReadoutLabel} numberOfLines={1}>
                      {t('analytics.med7585')}
                    </Text>
                  </View>
                  <Text
                    style={[styles.rpeReadoutValue, { color: theme.rpeMedium }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {rpe.medium}
                    <Text style={styles.rpeReadoutPct}>{` · ${rpeMedPct}%`}</Text>
                  </Text>
                </View>

                <View style={[styles.rpeReadoutItem, styles.rpeReadoutDivider]}>
                  <View style={styles.rpeReadoutLabelRow}>
                    <View style={[styles.rpeDot, { backgroundColor: theme.rpeHigh }]} />
                    <Text style={styles.rpeReadoutLabel} numberOfLines={1}>
                      {t('analytics.high9plus')}
                    </Text>
                  </View>
                  <Text
                    style={[styles.rpeReadoutValue, { color: theme.rpeHigh }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {rpe.high}
                    <Text style={styles.rpeReadoutPct}>{` · ${rpeHighPct}%`}</Text>
                  </Text>
                </View>
              </View>
            </View>

            {/* Muscle Group Volume — Sculpted 24px Island */}
            <SectionHeader
              title={t('analytics.muscleGroupVolume30Days')}
              subtitle={t('analytics.whichAreasReceivedWork')}
            />
            <View style={[styles.island24, webBentoShadow]}>
              <BarChart
                title={t('analytics.volumeByMuscleGroup')}
                data={muscleVolume.slice(0, 7).map((d) => ({
                  label: getMuscleGroupLabel(d.muscleGroup),
                  value: Math.round(d.volume),
                }))}
              />
            </View>

            {/* Weekly Muscle Coverage — Sculpted 24px Island with Interactive Pills */}
            <SectionHeader
              title={t('analytics.weeklyMuscleCoverage')}
              subtitle={t('analytics.colorIntensityShowsVolume')}
            />
            <View style={[styles.island24, webBentoShadow]}>
              <View style={styles.heatmapContainer}>
                {muscleHeatmap.map((item) => {
                  const maxVolume = Math.max(1, muscleHeatmap[0]?.volume ?? 1);
                  const ratio = item.volume / maxVolume;
                  const isActivePill = selectedMuscleGroup === item.muscleGroup;

                  let backgroundColor: string = theme.surfaceMuted;
                  let textColor: string = theme.textPrimary;
                  if (item.volume > 0) {
                    if (ratio > 0.5) {
                      backgroundColor = theme.success;
                      textColor = theme.background;
                    } else {
                      backgroundColor = theme.successSoft;
                      textColor = theme.success;
                    }
                  }

                  const formattedVolume =
                    item.volume >= 1000
                      ? (item.volume / 1000).toFixed(1) + 'k'
                      : Math.round(item.volume).toString();

                  return (
                    <Pressable
                      key={item.muscleGroup}
                      onPress={() => {
                        triggerHapticSelection();
                        setSelectedMuscleGroup((prev) =>
                          prev === item.muscleGroup ? null : item.muscleGroup,
                        );
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isActivePill }}
                      style={({ pressed }) => [
                        styles.heatmapPill,
                        { backgroundColor },
                        isActivePill && {
                          borderColor: theme.primary,
                          borderWidth: 1.5,
                        },
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.heatmapPillText, { color: textColor }]}>
                        {getMuscleGroupLabel(item.muscleGroup)}
                      </Text>
                      <Text style={[styles.heatmapPillVolume, { color: textColor }]}>
                        {item.volume > 0 ? `${formattedVolume} kg` : '0 kg'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Bodyweight — Sculpted 24px Island */}
            <SectionHeader
              title={t('analytics.bodyweight')}
              subtitle={t('analytics.bodyweightContext')}
            />
            <View style={[styles.island24, webBentoShadow]}>
              <LineChart
                title={t('analytics.bodyweight90Days')}
                data={bodyweight.map((d) => ({
                  label: d.date.slice(5),
                  value: d.bodyweight,
                }))}
                color={theme.textPrimary}
                unit="kg"
                emptyMessage={t('chart.logFewBodyweights', {
                  defaultValue: '记录几次体重数据以解锁此趋势。',
                })}
              />
            </View>

            {/* Nutrition & Recovery — Linked Trend Board */}
            <SectionHeader
              title={isChinese ? '营养与恢复趋势' : 'Nutrition & Recovery'}
              subtitle={
                isChinese ? '蛋白质达标率、热量摄入与同期体重变化对照' : 'Protein adherence, calories, and bodyweight trend'
              }
            />
            <NutritionAnalyticsCard
              entries={recentNutrition}
              bodyweightEntries={bodyweight}
              profile={profile}
              latestBodyweightKg={latestBodyweight ?? null}
              isZh={isChinese}
              cardStyle={[styles.island24, webBentoShadow]}
            />
          </ScrollView>
          <ScrollCollapseHeader title={t('nav.analytics')} scrollY={scrollY} />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.md,
    },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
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
    pageTitle: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: {
      ...typography.subhead,
      color: theme.textSecondary,
      marginTop: 2,
      lineHeight: 20,
    },
    reviewPill: {
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: radius.full,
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
    reviewPillText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
    },
    bentoRow: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'stretch',
    },
    bentoLeftIsland: {
      flex: 1.28,
      borderRadius: radius.bento,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: 14,
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 1,
      shadowRadius: 20,
      elevation: 2,
    },
    bentoRingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    ringPercentText: {
      fontSize: 12,
      fontWeight: '800',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    bentoLeftText: {
      flex: 1,
      minWidth: 0,
      gap: 2,
      justifyContent: 'center',
    },
    bentoLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    bentoHeroValue: {
      fontSize: 18,
      lineHeight: 23,
      fontWeight: '800',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    bentoSubReadout: {
      ...typography.caption,
      color: theme.success,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    bentoRightStack: {
      flex: 1,
      gap: 8,
      justifyContent: 'space-between',
    },
    bentoSmallTile: {
      flex: 1,
      borderRadius: radius.well,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 14,
      paddingVertical: 10,
      justifyContent: 'center',
      gap: 2,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 12,
      elevation: 1,
    },
    bentoTileValue: {
      fontSize: 16,
      lineHeight: 21,
      fontWeight: '800',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    island28: {
      backgroundColor: theme.surface,
      borderRadius: radius.island,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 2,
    },
    island24: {
      backgroundColor: theme.surface,
      borderRadius: radius.bento,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 1,
      shadowRadius: 20,
      elevation: 2,
    },
    chartIslandGap: {
      gap: spacing.md,
    },
    strengthBoardRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
    },
    strengthCell: {
      flex: 1,
      minWidth: 0,
      paddingHorizontal: 6,
      gap: 4,
    },
    strengthCellDivider: {
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: theme.divider,
      paddingLeft: 10,
    },
    strengthLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    liftDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    strengthCellLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
      flexShrink: 1,
    },
    strengthCellValue: {
      fontSize: 21,
      lineHeight: 26,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    strengthCellUnit: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    strengthCellSub: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '600',
    },
    rpeIsland: {
      gap: spacing.md,
    },
    rpeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    rpeTitle: {
      ...typography.headline,
      color: theme.textPrimary,
      flex: 1,
    },
    rpeTotalBadge: {
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    rpeTotalBadgeText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    stackedBarTrack: {
      height: 12,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
      gap: 2,
    },
    stackedBarSeg: {
      height: '100%',
      borderRadius: radius.full,
    },
    stackedBarEmpty: {
      flex: 1,
      backgroundColor: theme.surfaceMuted,
    },
    rpeReadoutRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
    },
    rpeReadoutItem: {
      flex: 1,
      minWidth: 0,
      gap: 3,
      paddingRight: 6,
    },
    rpeReadoutDivider: {
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: theme.divider,
      paddingLeft: 10,
    },
    rpeReadoutLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    rpeDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
    },
    rpeReadoutLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      flexShrink: 1,
    },
    rpeReadoutValue: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    rpeReadoutPct: {
      fontSize: 12,
      fontWeight: '600',
      color: theme.textSecondary,
    },
    heatmapContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    heatmapPill: {
      paddingVertical: spacing.xs + 2,
      paddingHorizontal: spacing.sm + 4,
      borderRadius: radius.full,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    heatmapPillText: { ...typography.footnote, fontWeight: '600' },
    heatmapPillVolume: { ...typography.caption, opacity: 0.85, fontVariant: ['tabular-nums'] },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  });
