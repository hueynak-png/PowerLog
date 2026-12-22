import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, type Href } from 'expo-router';

import { BarChart } from '@/src/components/charts/BarChart';
import { LineChart } from '@/src/components/charts/LineChart';
import { Button, Card, GeminiBackdrop, MetricCard, SectionHeader } from '@/src/components/ui';
import { useDatabase } from '@/src/hooks/useDatabase';
import {
  getBodyweightTrend,
  getCurrentE1rmForLift,
  getE1RMHistory,
  getMaxes,
  getMuscleGroupVolume,
  getRPEDistribution,
  getWeeklyCompletionRate,
  getWeeklyMuscleHeatmap,
  getWeeklyVolume,
} from '@/src/repositories';
import { useTranslation } from 'react-i18next';

import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

const MAIN_LIFTS: Array<{ liftFamily: 'squat' | 'bench' | 'deadlift'; label: string }> = [
  { liftFamily: 'squat', label: 'Squat' },
  { liftFamily: 'bench', label: 'Bench' },
  { liftFamily: 'deadlift', label: 'Deadlift' },
];

export function AnalyticsScreen() {
  const db = useDatabase();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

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
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!db) return;

    const load = async () => {
      setIsLoading(true);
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

      setWeeklyVolume(vol);
      setE1rmData({ squat: sqE1rm, bench: bnE1rm, deadlift: dlE1rm });
      setCurrentE1rm({ squat: sqCur, bench: bnCur, deadlift: dlCur });
      setSavedMaxes(resolvedMaxes);
      setRpe(rpeD);
      setCompletionRate(comp);
      setBodyweight(bw);
      setMuscleVolume(mv);
      setMuscleHeatmap(hm);
      setIsLoading(false);
    };

    void load();
  }, [db]);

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

  const language = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const isChinese = language.startsWith('zh');

  const rpeTotal = rpe.low + rpe.medium + rpe.high;
  const latestVolume = weeklyVolume.at(-1)?.totalVolume ?? 0;
  const latestCompletion = completionRate.at(-1)?.rate ?? 0;
  const latestCompletionPct = Math.min(
    100,
    Math.round(latestCompletion > 1 ? latestCompletion : latestCompletion * 100),
  );
  const latestBodyweight = bodyweight.at(-1)?.bodyweight;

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
    <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: spacing.dockBottomInset + 24 + insets.bottom }]} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: insets.top }]}>
          <Text style={styles.eyebrow}>{t('analytics.trainingIntelligence')}</Text>
          <Text style={styles.pageTitle}>{t('nav.analytics')}</Text>
          <Text style={styles.subtitle}>{t('analytics.strengthTrendsWorkload')}</Text>
        </View>

        <View style={styles.reviewShortcut}>
          <Button
            title="查看 AI 周报"
            onPress={() => router.push('/review' as Href)}
            variant="secondary"
            size="md"
            fullWidth
          />
        </View>

        <View style={styles.metricsRow}>
          <View style={styles.metricWrap}>
            <MetricCard label={t('analytics.thisWeek')} value={latestVolume ? Math.round(latestVolume).toLocaleString() : '—'} unit={latestVolume ? 'kg' : undefined} color={theme.volume} tone="default" />
          </View>
          <View style={styles.metricWrap}>
            <MetricCard label={t('common.complete')} value={`${latestCompletionPct}`} unit="%" color={theme.success} tone="success" />
          </View>
          <View style={styles.metricWrap}>
            <MetricCard label={t('analytics.bodyweight')} value={latestBodyweight ? String(latestBodyweight) : '—'} unit={latestBodyweight ? 'kg' : undefined} color={theme.textPrimary} tone="coach" />
          </View>
        </View>

        {/* Current 1RM */}
        <SectionHeader
          title={t('analytics.strengthBoard')}
          subtitle={
            isChinese
              ? '实测按 RPE 修正 Epley 推算，暂无实测时显示基准 1RM。'
              : t('analytics.currentEstimated1RM')
          }
        />
        <Card variant="elevated" style={styles.card}>
          <View style={styles.metricsRowCompact}>
            {mainLifts.map((lift) => {
              const liveValue = currentE1rm[lift.liftFamily];
              const hasLive = liveValue != null && liveValue > 0;
              const baseline = savedMaxes[lift.liftFamily];
              const hasBaseline = baseline != null && baseline > 0;
              const displayValue = hasLive ? liveValue : hasBaseline ? baseline : null;
              const baseLabel = t(`analytics.${lift.liftFamily}`);
              const label =
                hasLive || !hasBaseline
                  ? baseLabel
                  : `${baseLabel} · ${isChinese ? '基准' : 'Base'}`;
              return (
                <View key={lift.liftFamily} style={styles.metricWrap}>
                  <MetricCard
                    label={label}
                    value={displayValue != null ? String(Math.round(displayValue * 10) / 10) : '—'}
                    unit={displayValue != null ? 'kg' : undefined}
                    color={lift.color}
                  />
                </View>
              );
            })}
          </View>
        </Card>

        {/* e1RM Curves */}
        <SectionHeader title={t('analytics.estimated1RMTrend')} subtitle={t('analytics.followMainLiftStrength')} />
        <Card style={styles.card}>
          {mainLifts.map((lift) => (
            <LineChart
              key={lift.liftFamily}
              title={t(`analytics.${lift.liftFamily}`)}
              data={(e1rmData[lift.liftFamily] ?? []).map((d) => ({ label: d.date.slice(5), value: d.e1rm }))}
              color={lift.color}
              unit="kg"
            />
          ))}
        </Card>

        {/* Weekly Volume */}
        <SectionHeader title={t('analytics.weeklyVolume')} subtitle={t('analytics.tonnageByWeek')} />
        <Card style={styles.card}>
          <LineChart
            title={t('analytics.totalVolumeKg')}
            data={weeklyVolume.map((d) => ({ label: d.weekStart.slice(5), value: d.totalVolume }))}
            color={theme.primary}
            unit="kg"
          />
        </Card>

        {/* Completion Rate */}
        <SectionHeader title={t('analytics.weeklyCompletionRate')} subtitle={t('analytics.howMuchPlannedWork')} />
        <Card style={styles.card}>
          <LineChart
            title={t('analytics.avgCompletionPct')}
            data={completionRate.map((d) => ({
              label: d.weekStart.slice(5),
              value: Math.min(100, Math.round(d.rate > 1 ? d.rate : d.rate * 100)),
            }))}
            color={theme.success}
            unit="%"
          />
        </Card>

        {/* RPE Distribution */}
        <SectionHeader title={t('analytics.rpeDistribution30Days')} subtitle={t('analytics.intensityBalance')} />
        <View style={styles.metricsRow}>
          <View style={styles.metricWrap}>
              <MetricCard label={t('analytics.low67')} value={`${rpe.low}`} color={theme.rpeLow} tone="success" />
          </View>
          <View style={styles.metricWrap}>
              <MetricCard label={t('analytics.med7585')} value={`${rpe.medium}`} color={theme.rpeMedium} tone="warning" />
          </View>
          <View style={styles.metricWrap}>
              <MetricCard label={t('analytics.high9plus')} value={`${rpe.high}`} color={theme.rpeHigh} tone="danger" />
          </View>
        </View>
        {rpeTotal > 0 && (
          <Card style={styles.card}>
            <BarChart
              title={t('analytics.rpeBreakdown')}
              data={[
                { label: t('analytics.low'), value: rpe.low, color: theme.rpeLow },
                { label: t('analytics.med'), value: rpe.medium, color: theme.rpeMedium },
                { label: t('analytics.high'), value: rpe.high, color: theme.rpeHigh },
              ]}
            />
          </Card>
        )}

        {/* Muscle Group Volume */}
        <SectionHeader title={t('analytics.muscleGroupVolume30Days')} subtitle={t('analytics.whichAreasReceivedWork')} />
        <Card style={styles.card}>
          <BarChart
            title={t('analytics.volumeByMuscleGroup')}
            data={muscleVolume.slice(0, 7).map((d) => ({ label: getMuscleGroupLabel(d.muscleGroup), value: Math.round(d.volume) }))}
          />
        </Card>

        {/* Weekly Muscle Coverage */}
        <SectionHeader title={t('analytics.weeklyMuscleCoverage')} subtitle={t('analytics.colorIntensityShowsVolume')} />
        <Card style={styles.card}>
          <View style={styles.heatmapContainer}>
            {muscleHeatmap.map((item) => {
              const maxVolume = Math.max(1, muscleHeatmap[0]?.volume ?? 1); // Heatmap is sorted by desc volume
              const ratio = item.volume / maxVolume;
              
              // Scale color from muted (0) to successSoft to success
              let backgroundColor: string = theme.surfaceMuted;
              let textColor: string = theme.textPrimary;
              if (item.volume > 0) {
                if (ratio > 0.5) {
                   backgroundColor = theme.success;
                   textColor = theme.background; // ensure contrast
                } else {
                   backgroundColor = theme.successSoft;
                   textColor = theme.success;
                }
              }

              const formattedVolume = item.volume >= 1000 
                ? (item.volume / 1000).toFixed(1) + 'k'
                : Math.round(item.volume).toString();

              return (
                <View key={item.muscleGroup} style={[styles.heatmapPill, { backgroundColor }]}>
                  <Text style={[styles.heatmapPillText, { color: textColor }]}>{getMuscleGroupLabel(item.muscleGroup)}</Text>
                  <Text style={[styles.heatmapPillVolume, { color: textColor }]}>
                    {item.volume > 0 ? formattedVolume + ' kg' : '0 kg'}
                  </Text>
                </View>
              );
            })}
          </View>
        </Card>

        {/* Bodyweight */}
        <SectionHeader title={t('analytics.bodyweight')} subtitle={t('analytics.bodyweightContext')} />
        <Card style={styles.card}>
          <LineChart
            title={t('analytics.bodyweight90Days')}
            data={bodyweight.map((d) => ({ label: d.date.slice(5), value: d.bodyweight }))}
            color={theme.textPrimary}
            unit="kg"
            emptyMessage={t('chart.logFewBodyweights', { defaultValue: '记录几次体重数据以解锁此趋势。' })}
          />
        </Card>
      </ScrollView>
    </SafeAreaView>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset + 24, gap: spacing.md },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
    hero: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
    eyebrow: { ...typography.overline, color: theme.textSecondary, marginBottom: spacing.xs },
    pageTitle: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.xs, lineHeight: 22 },
    reviewShortcut: { marginBottom: spacing.sm },
    metricsRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm, minWidth: 0 },
    metricsRowCompact: { flexDirection: 'row', gap: spacing.sm, minWidth: 0 },
    metricWrap: { flex: 1, minWidth: 0 },
    card: { marginBottom: spacing.sm },
    heatmapContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    heatmapPill: { paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, borderRadius: 100, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    heatmapPillText: { ...typography.footnote, fontWeight: '500' },
    heatmapPillVolume: { ...typography.caption, opacity: 0.8 },
  });
