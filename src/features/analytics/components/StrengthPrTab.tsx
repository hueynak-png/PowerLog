import { useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import { LineChart } from '@/src/components/charts/LineChart';
import { SectionHeader, SegmentedSlider } from '@/src/components/ui';
import type { FormLiftFamily, SetFormAnalysisRecord } from '@/src/domain/types';
import { getLiftFamilyLabel } from '@/src/lib/domainLabels';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  computePersonalRpeCalibration,
  getRpeCalibrationInterpretation,
  type RpeReliabilityTier,
} from '@/src/lib/rpeCalibration';
import {
  calculateStrengthScores,
  type AthleteSex,
  type StrengthTierKey,
} from '@/src/lib/strengthScore';
import type { ExercisePersonalRecord } from '@/src/repositories/analyticsRepository';
import { aggregateFormTrends } from '@/src/repositories/formAnalysisRepository';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

export type LiftFilter = 'all' | 'squat' | 'bench' | 'deadlift';

export interface MainLiftConfig {
  liftFamily: 'squat' | 'bench' | 'deadlift';
  color: string;
}

export interface RpeDistributionData {
  recovery?: number;
  low: number;
  medium: number;
  high: number;
}

export interface StrengthBoardCardProps {
  mainLifts: ReadonlyArray<MainLiftConfig>;
  currentE1rm: Record<string, number | null>;
  savedMaxes: Partial<Record<'squat' | 'bench' | 'deadlift', number>>;
  latestBodyweightKg: number | null;
  athleteSex: AthleteSex;
  onToggleAthleteSex: () => void;
  isWideLayout: boolean;
  isChinese: boolean;
}

export interface StrengthPrTabProps {
  mainLifts: ReadonlyArray<MainLiftConfig>;
  e1rmData: Record<string, Array<{ date: string; e1rm: number }>>;
  personalRecords: ExercisePersonalRecord[];
  recentVbtRecords: SetFormAnalysisRecord[];
  matchedFormAnalyses: SetFormAnalysisRecord[];
  rpe: RpeDistributionData;
  activeRangeLabel: string;
  isWideLayout: boolean;
  isChinese: boolean;
  onOpenFormCheck: () => void;
}

const STRENGTH_TIER_LABELS: Readonly<Record<StrengthTierKey, { zh: string; en: string }>> = {
  beginner: { zh: '入门', en: 'Beginner' },
  novice: { zh: '进阶', en: 'Novice' },
  intermediate: { zh: '中级', en: 'Intermediate' },
  advanced: { zh: '高级', en: 'Advanced' },
  elite: { zh: '精英', en: 'Elite' },
};

const VBT_LIFT_ORDER: Readonly<Record<string, number>> = {
  squat: 0,
  bench: 1,
  deadlift: 2,
  generic: 3,
};

interface MatchedLoadVelocityTrend {
  loadKg: number;
  setCount: number;
  startMcvMs: number;
  endMcvMs: number;
  deltaMcvMs: number;
}

type VlTrendState = 'improving' | 'fatiguing' | 'steady';

function resolveVbtFallbackLiftLabel(liftFamily: string, isChinese: boolean): string {
  if (liftFamily === 'overhead') {
    return isChinese ? '推举' : 'OHP';
  }
  if (liftFamily === 'other' || !liftFamily) {
    return isChinese ? '动作' : 'Lift';
  }
  return getLiftFamilyLabel(liftFamily, isChinese);
}

function normalizeDepthPct(rate: number | null | undefined): number | null {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
  const pct = rate > 1 ? rate : rate * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function formatSignedRpeBias(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '±0.0';
  if (Math.abs(rounded) <= 0.1) return `±${Math.abs(rounded).toFixed(1)}`;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
}

function classifyVlTrend(
  firstHalf: number | null,
  secondHalf: number | null,
): { state: VlTrendState; deltaPct: number } | null {
  if (firstHalf == null || secondHalf == null) return null;
  const deltaPct = Math.round((secondHalf - firstHalf) * 10) / 10;
  if (deltaPct <= -2) return { state: 'improving', deltaPct };
  if (deltaPct >= 2) return { state: 'fatiguing', deltaPct };
  return { state: 'steady', deltaPct };
}

function computeMatchedLoadTrend(
  records: readonly SetFormAnalysisRecord[],
  liftFamily: FormLiftFamily,
): MatchedLoadVelocityTrend | null {
  const buckets = new Map<number, SetFormAnalysisRecord[]>();
  for (const record of records) {
    if (record.liftFamily !== liftFamily) continue;
    if (typeof record.weightKg !== 'number' || !Number.isFinite(record.weightKg) || record.weightKg <= 0) {
      continue;
    }
    const vel = record.lastRepMcvMs ?? record.firstRepMcvMs;
    if (typeof vel !== 'number' || !Number.isFinite(vel)) continue;
    const bucketKg = Math.round(record.weightKg / 2.5) * 2.5;
    const existing = buckets.get(bucketKg);
    if (existing) existing.push(record);
    else buckets.set(bucketKg, [record]);
  }

  let bestBucketKg = 0;
  let bestList: SetFormAnalysisRecord[] | null = null;
  let bestLatestAt = '';

  for (const [bucketKg, list] of buckets) {
    if (list.length < 2) continue;
    const latestAt = list.reduce(
      (max, item) => ((item.analyzedAt ?? '') > max ? (item.analyzedAt ?? '') : max),
      '',
    );
    if (
      !bestList ||
      list.length > bestList.length ||
      (list.length === bestList.length && latestAt > bestLatestAt) ||
      (list.length === bestList.length && latestAt === bestLatestAt && bucketKg > bestBucketKg)
    ) {
      bestBucketKg = bucketKg;
      bestList = list;
      bestLatestAt = latestAt;
    }
  }

  if (!bestList || bestList.length < 2) return null;
  const ordered = [...bestList].sort((a, b) => (a.analyzedAt ?? '').localeCompare(b.analyzedAt ?? ''));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const startMcvMs = (first.lastRepMcvMs ?? first.firstRepMcvMs) as number;
  const endMcvMs = (last.lastRepMcvMs ?? last.firstRepMcvMs) as number;

  return {
    loadKg: bestBucketKg,
    setCount: ordered.length,
    startMcvMs: Math.round(startMcvMs * 100) / 100,
    endMcvMs: Math.round(endMcvMs * 100) / 100,
    deltaMcvMs: Math.round((endMcvMs - startMcvMs) * 100) / 100,
  };
}

function hasVbtBadgeMetrics(record: SetFormAnalysisRecord): boolean {
  return (
    (typeof record.lastRepMcvMs === 'number' && Number.isFinite(record.lastRepMcvMs)) ||
    (typeof record.firstRepMcvMs === 'number' && Number.isFinite(record.firstRepMcvMs)) ||
    (typeof record.depthPassRate === 'number' && Number.isFinite(record.depthPassRate)) ||
    (typeof record.velocityLossPct === 'number' && Number.isFinite(record.velocityLossPct))
  );
}

function getWeightDistanceToPr(record: SetFormAnalysisRecord, pr: ExercisePersonalRecord): number {
  if (typeof record.weightKg !== 'number' || !Number.isFinite(record.weightKg)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(
    Math.abs(record.weightKg - pr.bestWeight),
    Math.abs(record.weightKg - pr.bestE1rmWeight),
  );
}

function findMatchedVbtForPr(
  pr: ExercisePersonalRecord,
  records: readonly SetFormAnalysisRecord[],
): SetFormAnalysisRecord | null {
  const candidates = records.filter(hasVbtBadgeMetrics);
  if (candidates.length === 0) return null;

  const pickBest = (list: SetFormAnalysisRecord[]): SetFormAnalysisRecord =>
    [...list].sort((a, b) => {
      const distDiff = getWeightDistanceToPr(a, pr) - getWeightDistanceToPr(b, pr);
      if (Number.isFinite(distDiff) && Math.abs(distDiff) > 0.01) return distDiff;
      const aDateMatch =
        a.analyzedDate === pr.bestWeightDate || a.analyzedDate === pr.bestE1rmDate ? 1 : 0;
      const bDateMatch =
        b.analyzedDate === pr.bestWeightDate || b.analyzedDate === pr.bestE1rmDate ? 1 : 0;
      if (aDateMatch !== bDateMatch) return bDateMatch - aDateMatch;
      return (b.analyzedAt ?? '').localeCompare(a.analyzedAt ?? '');
    })[0];

  const exactExercise = candidates.filter(
    (record) => record.exerciseId != null && record.exerciseId === pr.exerciseId,
  );
  if (exactExercise.length > 0) {
    return pickBest(exactExercise);
  }

  if (pr.liftFamily === 'squat' || pr.liftFamily === 'bench' || pr.liftFamily === 'deadlift') {
    const familyAndWeight = candidates.filter(
      (record) => record.liftFamily === pr.liftFamily && getWeightDistanceToPr(record, pr) <= 2.5,
    );
    if (familyAndWeight.length > 0) {
      return pickBest(familyAndWeight);
    }
  }

  return null;
}

function formatPrVbtBadge(record: SetFormAnalysisRecord, isChinese: boolean): string | null {
  const parts: string[] = [];
  const velocity =
    typeof record.lastRepMcvMs === 'number' && Number.isFinite(record.lastRepMcvMs)
      ? record.lastRepMcvMs
      : typeof record.firstRepMcvMs === 'number' && Number.isFinite(record.firstRepMcvMs)
        ? record.firstRepMcvMs
        : null;

  if (velocity != null) {
    parts.push(`${velocity.toFixed(2)} m/s`);
  }

  const depthPct = normalizeDepthPct(record.depthPassRate);
  if (depthPct != null) {
    parts.push(isChinese ? `深度 ${depthPct}%` : `Depth ${depthPct}%`);
  } else if (
    typeof record.velocityLossPct === 'number' &&
    Number.isFinite(record.velocityLossPct)
  ) {
    parts.push(
      isChinese
        ? `掉速 ${Math.round(record.velocityLossPct)}%`
        : `VL ${Math.round(record.velocityLossPct)}%`,
    );
  }

  return parts.length > 0 ? parts.join(' · ') : null;
}

function getWebCardShadow(isWeb: boolean, isDark: boolean): ViewStyle | undefined {
  if (!isWeb) return undefined;
  return {
    boxShadow: isDark
      ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06)'
      : '0 4px 16px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.025)',
  } as unknown as ViewStyle;
}

export function StrengthBoardCard({
  mainLifts,
  currentE1rm,
  savedMaxes,
  latestBodyweightKg,
  athleteSex,
  onToggleAthleteSex,
  isWideLayout,
  isChinese,
}: StrengthBoardCardProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const webCardShadow = useMemo(() => getWebCardShadow(isWeb, isDark), [isWeb, isDark]);

  const boardSbdTotal = useMemo(() => {
    let total = 0;
    let count = 0;
    for (const lift of mainLifts) {
      const live = currentE1rm[lift.liftFamily];
      const base = savedMaxes[lift.liftFamily];
      const val = live != null && live > 0 ? live : base != null && base > 0 ? base : 0;
      if (val > 0) {
        total += val;
        count += 1;
      }
    }
    return count > 0 ? Math.round(total * 10) / 10 : null;
  }, [currentE1rm, mainLifts, savedMaxes]);

  const strengthScore = useMemo(() => {
    if (!boardSbdTotal || !latestBodyweightKg) return null;
    return calculateStrengthScores(boardSbdTotal, latestBodyweightKg, athleteSex);
  }, [athleteSex, boardSbdTotal, latestBodyweightKg]);

  const tierLabel = strengthScore
    ? isChinese
      ? STRENGTH_TIER_LABELS[strengthScore.tier].zh
      : STRENGTH_TIER_LABELS[strengthScore.tier].en
    : '';

  return (
    <View style={isWideLayout ? styles.desktopStretchCol : undefined} testID="analytics-strength-board">
      <SectionHeader
        title={t('analytics.strengthBoard')}
        subtitle={
          isChinese
            ? '实测按 RPE 修正 Epley 推算，暂无实测时显示基准 1RM。'
            : t('analytics.currentEstimated1RM')
        }
      />
      <View style={[styles.card, isWideLayout && styles.desktopStretchCard, webCardShadow]}>
        <View style={styles.strengthBoardRow}>
          {mainLifts.map((lift, idx) => {
            const liveValue = currentE1rm[lift.liftFamily];
            const hasLive = liveValue != null && liveValue > 0;
            const baseline = savedMaxes[lift.liftFamily];
            const hasBaseline = baseline != null && baseline > 0;
            const displayValue = hasLive ? liveValue : hasBaseline ? baseline : null;
            const isBaseFallback = !hasLive && hasBaseline;
            return (
              <View
                key={lift.liftFamily}
                style={[styles.strengthCell, idx > 0 && styles.strengthCellDivider]}
              >
                <View style={styles.strengthLabelRow}>
                  <View style={[styles.liftDot, { backgroundColor: lift.color }]} />
                  <Text style={styles.strengthCellLabel} numberOfLines={1}>
                    {t(`analytics.${lift.liftFamily}`)}
                  </Text>
                </View>
                <Text style={[styles.strengthCellValue, { color: lift.color }]} numberOfLines={1}>
                  {displayValue != null ? String(Math.round(displayValue * 10) / 10) : '—'}
                  {displayValue != null ? <Text style={styles.strengthCellUnit}> kg</Text> : null}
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

        {strengthScore && boardSbdTotal != null ? (
          <View style={styles.scoreSummaryBox}>
            <View style={styles.scoreSummaryHeader}>
              <Text style={styles.scoreSummaryTitle}>
                {isChinese
                  ? `三大项总计 ${boardSbdTotal} kg · ${tierLabel}`
                  : `SBD Total ${boardSbdTotal} kg · ${tierLabel}`}
              </Text>
              <Pressable
                onPress={onToggleAthleteSex}
                style={({ pressed }) => [styles.sexPill, pressed && styles.pressed]}
                accessibilityRole="button"
                testID="analytics-sex-toggle"
              >
                <Text style={styles.sexPillText}>
                  {athleteSex === 'male'
                    ? isChinese
                      ? '男子公式'
                      : 'Male'
                    : isChinese
                      ? '女子公式'
                      : 'Female'}
                </Text>
                <Svg width={12} height={12} viewBox="0 0 16 16" fill="none">
                  {athleteSex === 'male' ? (
                    <>
                      <Circle cx={6.6} cy={9.4} r={3.8} stroke={theme.primary} strokeWidth={1.8} />
                      <Path
                        d="M9.4 6.6L13.5 2.5M10.2 2.5H13.5V5.8"
                        stroke={theme.primary}
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </>
                  ) : (
                    <>
                      <Circle cx={8} cy={6.2} r={3.8} stroke={theme.primary} strokeWidth={1.8} />
                      <Path
                        d="M8 10V14.5M5.8 12.6H10.2"
                        stroke={theme.primary}
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </>
                  )}
                </Svg>
              </Pressable>
            </View>
            <View style={styles.scoreMetricsRow}>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>DOTS</Text>
                <Text style={styles.scoreMetricValue}>{strengthScore.dots.toFixed(1)}</Text>
              </View>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>IPF GL</Text>
                <Text style={styles.scoreMetricValue}>{strengthScore.ipfGl.toFixed(1)}</Text>
              </View>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>{isChinese ? '相对力量' : 'Rel. Strength'}</Text>
                <Text style={styles.scoreMetricValue}>{`${strengthScore.relativeRatio.toFixed(2)}× BW`}</Text>
              </View>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function StrengthPrTab({
  mainLifts,
  e1rmData,
  personalRecords,
  recentVbtRecords,
  matchedFormAnalyses,
  rpe,
  activeRangeLabel,
  isWideLayout,
  isChinese,
  onOpenFormCheck,
}: StrengthPrTabProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const webCardShadow = useMemo(() => getWebCardShadow(isWeb, isDark), [isWeb, isDark]);

  const [selectedLiftFilter, setSelectedLiftFilter] = useState<LiftFilter>('all');
  const [prExpanded, setPrExpanded] = useState(false);
  const [vbtRecentMode, setVbtRecentMode] = useState<'preview' | 'expanded' | 'collapsed'>('preview');

  const allVbtRecords = useMemo(() => {
    const byId = new Map<string, SetFormAnalysisRecord>();
    for (const record of matchedFormAnalyses) {
      byId.set(record.id, record);
    }
    for (const record of recentVbtRecords) {
      if (!byId.has(record.id)) {
        byId.set(record.id, record);
      }
    }
    return Array.from(byId.values()).sort((a, b) =>
      (b.analyzedAt ?? '').localeCompare(a.analyzedAt ?? ''),
    );
  }, [matchedFormAnalyses, recentVbtRecords]);

  const vbtLiftTrends = useMemo(() => {
    const trends = aggregateFormTrends(allVbtRecords);
    return [...trends].sort((a, b) => {
      const aOrder = VBT_LIFT_ORDER[a.liftFamily] ?? 99;
      const bOrder = VBT_LIFT_ORDER[b.liftFamily] ?? 99;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return b.analyzedSets - a.analyzedSets;
    });
  }, [allVbtRecords]);

  const rpeCalibration = useMemo(
    () => computePersonalRpeCalibration(matchedFormAnalyses),
    [matchedFormAnalyses],
  );

  const rpeCalibrationNote = useMemo(
    () => getRpeCalibrationInterpretation(rpeCalibration, isChinese),
    [rpeCalibration, isChinese],
  );

  const calibratedLifts = useMemo(
    () =>
      (['squat', 'bench', 'deadlift'] as const)
        .map((family) => rpeCalibration.byLift[family])
        .filter((entry) => entry.sampleCount > 0),
    [rpeCalibration],
  );

  const getLiftDotColor = useCallback(
    (liftFamily: string): string => {
      if (liftFamily === 'squat') return theme.primary;
      if (liftFamily === 'bench') return theme.success;
      if (liftFamily === 'deadlift') return theme.warning;
      return theme.textTertiary;
    },
    [theme],
  );

  const getReliabilityBadgeStyle = useCallback(
    (tier: RpeReliabilityTier) => {
      if (tier === 'calibrated') {
        return {
          bg: theme.successSoft,
          border: theme.successBorder,
          color: theme.success,
          label: isChinese ? '已校准' : 'Calibrated',
        };
      }
      if (tier === 'preliminary') {
        return {
          bg: theme.warningSoft,
          border: theme.warningBorder,
          color: theme.warning,
          label: isChinese ? '初步样本' : 'Preliminary',
        };
      }
      return {
        bg: theme.surfaceMuted,
        border: theme.borderLight,
        color: theme.textSecondary,
        label: isChinese ? '样本不足' : 'Insufficient',
      };
    },
    [isChinese, theme],
  );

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

  const handleOpenVbt = useCallback(() => {
    triggerHapticSelection();
    onOpenFormCheck();
  }, [onOpenFormCheck]);

  const visibleLifts = useMemo(
    () =>
      selectedLiftFilter === 'all'
        ? mainLifts
        : mainLifts.filter((lift) => lift.liftFamily === selectedLiftFilter),
    [mainLifts, selectedLiftFilter],
  );

  const visiblePersonalRecords = prExpanded ? personalRecords : personalRecords.slice(0, 5);

  const rpeRecovery = rpe.recovery ?? 0;
  const hasRecoveryRpe = rpeRecovery > 0;
  const rpeTotal = rpeRecovery + rpe.low + rpe.medium + rpe.high;
  const rpeRecoveryPct = rpeTotal > 0 ? Math.round((rpeRecovery / rpeTotal) * 100) : 0;
  const rpeLowPct = rpeTotal > 0 ? Math.round((rpe.low / rpeTotal) * 100) : 0;
  const rpeMedPct = rpeTotal > 0 ? Math.round((rpe.medium / rpeTotal) * 100) : 0;
  const rpeHighPct =
    rpeTotal > 0 ? Math.max(0, 100 - rpeRecoveryPct - rpeLowPct - rpeMedPct) : 0;

  const estimated1rmSection = (
    <View testID="analytics-tab-strength-e1rm">
      <SectionHeader
        title={t('analytics.estimated1RMTrend')}
        subtitle={t('analytics.followMainLiftStrength')}
      />
      <View style={[styles.card, styles.chartCardGap, webCardShadow]}>
        <SegmentedSlider
          options={liftFilterOptions}
          value={selectedLiftFilter}
          onChange={handleSelectLiftFilter}
          testID="analytics-lift-filter"
        />
        {visibleLifts.map((lift, idx) => {
          const liftSeries = (e1rmData[lift.liftFamily] ?? []).map((d) => ({
            label: d.date.slice(5),
            value: d.e1rm,
          }));
          if (liftSeries.length < 2) {
            return (
              <View key={lift.liftFamily} style={styles.flatChartEmptyBox}>
                <Text style={styles.flatChartEmptyTitle}>{t(`analytics.${lift.liftFamily}`)}</Text>
                <Text style={styles.flatChartEmptyCopy}>
                  {t('chart.logFewSessions', {
                    defaultValue: isChinese
                      ? '完成几次训练以解锁此趋势。'
                      : 'Log a few sessions to unlock this trend.',
                  })}
                </Text>
              </View>
            );
          }
          return (
            <View
              key={lift.liftFamily}
              style={[styles.chartSeriesBlock, idx > 0 && styles.chartSeriesDivider]}
            >
              <LineChart
                title={t(`analytics.${lift.liftFamily}`)}
                data={liftSeries}
                color={lift.color}
                unit="kg"
              />
            </View>
          );
        })}
      </View>
    </View>
  );

  const prWallSection =
    personalRecords.length > 0 ? (
      <View testID="analytics-pr-wall">
        <SectionHeader
          title={isChinese ? 'PR 荣誉墙' : 'PR Wall'}
          subtitle={
            isChinese
              ? '历史已完成正式组最高负重与最佳预估 1RM（独立记录达成日期）'
              : 'All-time heaviest working sets and peak e1RM with separate dates'
          }
        />
        <View style={[styles.card, styles.listCard, webCardShadow]}>
          {visiblePersonalRecords.map((pr, idx) => {
            const matchedVbt = findMatchedVbtForPr(pr, allVbtRecords);
            const vbtBadgeText = matchedVbt ? formatPrVbtBadge(matchedVbt, isChinese) : null;

            return (
              <View
                key={pr.exerciseId}
                testID={`analytics-pr-row-${pr.exerciseId}`}
                style={[styles.prRow, idx > 0 && styles.rowDivider]}
              >
                <View style={styles.prHeaderRow}>
                  <Text style={styles.prName} numberOfLines={1}>
                    {isChinese ? pr.nameZh : pr.nameEn}
                  </Text>
                  {vbtBadgeText ? (
                    <View
                      style={styles.prVbtBadge}
                      testID={`analytics-pr-vbt-badge-${pr.exerciseId}`}
                    >
                      <Text style={styles.prVbtBadgeText} numberOfLines={1}>
                        {vbtBadgeText}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.prMetricsStack}>
                  <View style={styles.prMetricLine}>
                    <View style={styles.prMetricLabelGroup}>
                      <Text style={styles.prMetricLabel}>
                        {isChinese ? '最高负重' : 'Heaviest'}
                      </Text>
                      <Text
                        style={styles.prDate}
                        testID={`analytics-pr-weight-date-${pr.exerciseId}`}
                      >
                        {pr.bestWeightDate}
                      </Text>
                    </View>
                    <Text style={styles.prWeight}>{`${pr.bestWeight} kg × ${pr.bestWeightReps}`}</Text>
                  </View>

                  <View style={styles.prMetricLine}>
                    <View style={styles.prMetricLabelGroup}>
                      <Text style={styles.prMetricLabel}>
                        {isChinese ? '最佳 e1RM' : 'Peak e1RM'}
                      </Text>
                      <Text
                        style={styles.prDate}
                        testID={`analytics-pr-e1rm-date-${pr.exerciseId}`}
                      >
                        {pr.bestE1rmDate}
                      </Text>
                    </View>
                    <Text style={styles.prE1rm}>{`e1RM ${pr.bestE1rm} kg`}</Text>
                  </View>
                </View>
              </View>
            );
          })}
          {personalRecords.length > 5 ? (
            <Pressable
              onPress={() => {
                triggerHapticSelection();
                setPrExpanded((prev) => !prev);
              }}
              accessibilityRole="button"
              accessibilityState={{ expanded: prExpanded }}
              testID="analytics-pr-toggle"
              style={({ pressed }) => [styles.prToggleBtn, pressed && styles.pressed]}
            >
              <Text style={styles.prToggleText}>
                {prExpanded
                  ? isChinese
                    ? '收起 ▲'
                    : 'Show less ▲'
                  : isChinese
                    ? `展开全部 ${personalRecords.length} 条 PR ▼`
                    : `Show all ${personalRecords.length} PRs ▼`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    ) : null;

  const visibleRecentVbt =
    vbtRecentMode === 'collapsed'
      ? []
      : vbtRecentMode === 'expanded'
        ? allVbtRecords.slice(0, 10)
        : allVbtRecords.slice(0, 3);

  const handleToggleVbtRecent = useCallback(() => {
    triggerHapticSelection();
    setVbtRecentMode((prev) => {
      if (allVbtRecords.length > 3) {
        if (prev === 'preview') return 'expanded';
        if (prev === 'expanded') return 'collapsed';
        return 'preview';
      }
      return prev === 'collapsed' ? 'preview' : 'collapsed';
    });
  }, [allVbtRecords.length]);

  const vbtRecentToggleLabel =
    allVbtRecords.length > 3
      ? vbtRecentMode === 'preview'
        ? isChinese
          ? `展开更多 (${Math.min(allVbtRecords.length, 10)})`
          : `Show more (${Math.min(allVbtRecords.length, 10)})`
        : vbtRecentMode === 'expanded'
          ? isChinese
            ? '收起记录'
            : 'Hide records'
          : isChinese
            ? `查看近期 (${allVbtRecords.length})`
            : `Show recent (${allVbtRecords.length})`
      : vbtRecentMode === 'collapsed'
        ? isChinese
          ? `展开近期 (${allVbtRecords.length})`
          : `Show recent (${allVbtRecords.length})`
        : isChinese
          ? '收起近期'
          : 'Hide recent';

  const vbtTrendsSection = (
    <View testID="analytics-vbt-history">
      <View style={styles.vbtSectionHeaderRow}>
        <View style={styles.vbtHeaderTitleWrap}>
          <Text style={styles.vbtSectionTitle} numberOfLines={1}>
            {isChinese ? 'VBT 杠速与深度趋势' : 'VBT Velocity & Depth Trends'}
          </Text>
          <Text style={styles.vbtSectionSubtitle} numberOfLines={1}>
            {isChinese
              ? '按动作汇总同负重杠速、掉速演变与蹲深达标率'
              : 'Per-lift matched-load velocity, VL trend delta, and squat depth pass rate'}
          </Text>
        </View>
        <Pressable
          onPress={handleOpenVbt}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={isChinese ? '打开动作测速' : 'Open VBT'}
          style={({ pressed }) => [styles.vbtHeaderLinkBtn, pressed && styles.pressed]}
        >
          <Text style={styles.vbtHeaderLinkText}>
            {isChinese ? '打开动作测速 ›' : 'Open VBT ›'}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.card, styles.listCard, webCardShadow]}>
        {allVbtRecords.length === 0 ? (
          <View style={styles.vbtEmptyRow} testID="analytics-vbt-empty">
            <Text style={styles.vbtEmptyText}>
              {isChinese
                ? '在「测速」标签页完成杠铃视频分析后，同负重杠速、掉速趋势与深蹲深度将汇总在此。'
                : 'Analyze lifting videos in the VBT tab to track matched-load bar speed, velocity loss trends, and squat depth here.'}
            </Text>
            <Pressable
              onPress={handleOpenVbt}
              accessibilityRole="button"
              testID="analytics-vbt-empty-cta"
              style={({ pressed }) => [styles.vbtEmptyCta, pressed && styles.pressed]}
            >
              <Text style={styles.vbtEmptyCtaText}>{isChinese ? '去测速 ›' : 'Go to VBT ›'}</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View testID="analytics-vbt-trends">
              {vbtLiftTrends.map((trend, idx) => {
                const liftLabel = resolveVbtFallbackLiftLabel(trend.liftFamily, isChinese);
                const liftColor = getLiftDotColor(trend.liftFamily);
                const matchedLoad = computeMatchedLoadTrend(allVbtRecords, trend.liftFamily);
                const vlTrend = classifyVlTrend(trend.firstHalfAvgVlPct, trend.secondHalfAvgVlPct);
                const depthPct = normalizeDepthPct(trend.depthPassRate);
                const depthColor =
                  depthPct == null
                    ? theme.textSecondary
                    : depthPct >= 85
                      ? theme.success
                      : depthPct >= 65
                        ? theme.warning
                        : theme.danger;
                const vlTrendStyle =
                  vlTrend?.state === 'improving'
                    ? {
                        bg: theme.successSoft,
                        border: theme.successBorder,
                        color: theme.success,
                        label: isChinese ? '↓ 掉速改善' : '↓ Improving',
                      }
                    : vlTrend?.state === 'fatiguing'
                      ? {
                          bg: theme.warningSoft,
                          border: theme.warningBorder,
                          color: theme.warning,
                          label: isChinese ? '↑ 疲劳加深' : '↑ Fatiguing',
                        }
                      : vlTrend
                        ? {
                            bg: theme.surfaceMuted,
                            border: theme.borderLight,
                            color: theme.textSecondary,
                            label: isChinese ? '→ 掉速平稳' : '→ Steady',
                          }
                        : null;

                return (
                  <View
                    key={trend.liftFamily}
                    testID={`analytics-vbt-trend-${trend.liftFamily}`}
                    style={[styles.vbtTrendBlock, idx > 0 && styles.rowDivider]}
                  >
                    <View style={styles.vbtTrendHeaderRow}>
                      <View style={styles.vbtTrendTitleCluster}>
                        <View style={[styles.liftDot, { backgroundColor: liftColor }]} />
                        <Text style={styles.vbtTrendLiftName} numberOfLines={1}>
                          {liftLabel}
                        </Text>
                        <Text style={styles.vbtTrendSetCount} numberOfLines={1}>
                          {isChinese
                            ? `${trend.analyzedSets} 组 · ${trend.totalReps} 次`
                            : `${trend.analyzedSets} ${trend.analyzedSets === 1 ? 'set' : 'sets'} · ${trend.totalReps} reps`}
                        </Text>
                      </View>
                      {matchedLoad ? (
                        <Text style={styles.vbtMatchedLoadTag} numberOfLines={1}>
                          {isChinese ? `同重 ${matchedLoad.loadKg} kg` : `@ ${matchedLoad.loadKg} kg`}
                        </Text>
                      ) : trend.avgWeightKg != null ? (
                        <Text style={styles.vbtMatchedLoadTag} numberOfLines={1}>
                          {isChinese ? `均重 ${trend.avgWeightKg} kg` : `Avg ${trend.avgWeightKg} kg`}
                        </Text>
                      ) : null}
                    </View>

                    <View style={styles.vbtMetricsStrip}>
                      <View style={styles.vbtMetricCell}>
                        <Text style={styles.vbtMetricLabel} numberOfLines={1}>
                          {isChinese ? '末次杠速' : 'Avg Last MCV'}
                        </Text>
                        <Text style={styles.vbtMetricValue} numberOfLines={1}>
                          {trend.avgLastRepMcvMs != null ? `${trend.avgLastRepMcvMs.toFixed(2)} m/s` : '—'}
                        </Text>
                      </View>

                      <View style={styles.vbtMetricCell}>
                        <Text style={styles.vbtMetricLabel} numberOfLines={1}>
                          {isChinese ? '平均掉速' : 'Avg VL'}
                        </Text>
                        <Text style={styles.vbtMetricValue} numberOfLines={1}>
                          {trend.avgVelocityLossPct != null ? `${trend.avgVelocityLossPct.toFixed(1)}%` : '—'}
                        </Text>
                      </View>

                      {depthPct != null || trend.liftFamily === 'squat' ? (
                        <View style={styles.vbtMetricCell}>
                          <Text style={styles.vbtMetricLabel} numberOfLines={1}>
                            {isChinese ? '蹲深达标' : 'Depth Pass'}
                          </Text>
                          <Text
                            style={[styles.vbtMetricValue, { color: depthColor }]}
                            numberOfLines={1}
                          >
                            {depthPct != null ? `${depthPct}%` : '—'}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    {matchedLoad || (vlTrend && vlTrendStyle) ? (
                      <View style={styles.vbtTrendDeltaRow}>
                        {matchedLoad ? (
                          <Text style={styles.vbtTrendDeltaText} numberOfLines={1}>
                            {isChinese
                              ? `同负重速度 ${matchedLoad.startMcvMs.toFixed(2)} → ${matchedLoad.endMcvMs.toFixed(2)} m/s (${matchedLoad.deltaMcvMs >= 0 ? '+' : ''}${matchedLoad.deltaMcvMs.toFixed(2)})`
                              : `Matched load ${matchedLoad.startMcvMs.toFixed(2)} → ${matchedLoad.endMcvMs.toFixed(2)} m/s (${matchedLoad.deltaMcvMs >= 0 ? '+' : ''}${matchedLoad.deltaMcvMs.toFixed(2)})`}
                          </Text>
                        ) : null}
                        {vlTrend && vlTrendStyle ? (
                          <View style={styles.vbtVlTrendCluster}>
                            <Text style={styles.vbtTrendDeltaText} numberOfLines={1}>
                              {isChinese
                                ? `掉速 ${trend.firstHalfAvgVlPct}% → ${trend.secondHalfAvgVlPct}%`
                                : `VL ${trend.firstHalfAvgVlPct}% → ${trend.secondHalfAvgVlPct}%`}
                            </Text>
                            <View
                              style={[
                                styles.microPill,
                                {
                                  backgroundColor: vlTrendStyle.bg,
                                  borderColor: vlTrendStyle.border,
                                },
                              ]}
                            >
                              <Text style={[styles.microPillText, { color: vlTrendStyle.color }]}>
                                {vlTrendStyle.label}
                              </Text>
                            </View>
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>

            <View style={styles.vbtRecentSection}>
              <Pressable
                onPress={handleToggleVbtRecent}
                accessibilityRole="button"
                accessibilityState={{ expanded: vbtRecentMode !== 'collapsed' }}
                testID="analytics-vbt-recent-toggle"
                style={({ pressed }) => [styles.vbtRecentToggleRow, pressed && styles.pressed]}
              >
                <Text style={styles.vbtRecentHeaderText}>
                  {isChinese ? '近期测速记录' : 'Recent VBT Records'}
                </Text>
                <Text style={styles.vbtRecentToggleAction}>{vbtRecentToggleLabel}</Text>
              </Pressable>

              {visibleRecentVbt.map((record, idx) => {
                const fallbackLabel = resolveVbtFallbackLiftLabel(record.liftFamily, isChinese);
                const rawZh = record.exerciseNameZh?.trim();
                const rawEn = record.exerciseNameEn?.trim();
                const specificZh = rawZh && rawZh !== '动作' && rawZh !== 'Lift' ? rawZh : '';
                const specificEn = rawEn && rawEn !== 'Lift' && rawEn !== '动作' ? rawEn : '';
                const liftLabel = isChinese
                  ? specificZh || fallbackLabel || specificEn
                  : specificEn || fallbackLabel || specificZh;
                const weightLabel =
                  record.weightKg != null && Number.isFinite(record.weightKg)
                    ? `${Math.round(record.weightKg * 10) / 10} kg`
                    : null;
                const shortDate = record.analyzedDate
                  ? record.analyzedDate.slice(5)
                  : record.analyzedAt.slice(5, 10);
                const firstV = record.firstRepMcvMs;
                const lastV = record.lastRepMcvMs;
                const velocityText =
                  firstV != null && lastV != null
                    ? `${firstV.toFixed(2)} → ${lastV.toFixed(2)} m/s`
                    : firstV != null
                      ? `${firstV.toFixed(2)} m/s`
                      : lastV != null
                        ? `${lastV.toFixed(2)} m/s`
                        : `${record.repCount} ${isChinese ? '次' : 'reps'}`;
                const rpeVal = record.actualRpeAtSave ?? record.suggestedRpe;

                return (
                  <Pressable
                    key={record.id}
                    onPress={handleOpenVbt}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.vbtRecordRow,
                      idx > 0 && styles.rowDivider,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.vbtRecordLeft}>
                      <View style={styles.vbtRecordTitleRow}>
                        <Text style={styles.prName} numberOfLines={1}>
                          {liftLabel}
                        </Text>
                        {weightLabel ? (
                          <Text style={styles.vbtWeightText} numberOfLines={1}>
                            {weightLabel}
                          </Text>
                        ) : null}
                      </View>
                      <View style={styles.vbtMetaRow}>
                        <Text style={styles.prDate}>{shortDate}</Text>
                        {record.workoutSetId ? (
                          <View style={styles.vbtLinkedPill}>
                            <Svg width={12} height={12} viewBox="0 0 16 16" fill="none">
                              <Path
                                d="M6.5 9.5L9.5 6.5M5.2 10.8L4.2 11.8a2.3 2.3 0 0 1-3.25-3.25l1.5-1.5a2.3 2.3 0 0 1 3.25 0M10.8 5.2l1-1a2.3 2.3 0 0 1 3.25 3.25l-1.5 1.5a2.3 2.3 0 0 1-3.25 0"
                                stroke={theme.success}
                                strokeWidth={1.75}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </Svg>
                            <Text style={styles.vbtLinkedText}>
                              {isChinese ? '已关联' : 'Linked'}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </View>

                    <View style={styles.vbtRecordRight}>
                      <Text style={styles.vbtVelocityText} numberOfLines={1}>
                        {velocityText}
                      </Text>
                      <View style={styles.vbtBadgeRow}>
                        {record.velocityLossPct != null ? (
                          <View style={[styles.microPill, styles.vbtMetricPill]}>
                            <Text style={styles.vbtMetricPillText}>
                              {isChinese
                                ? `掉速 ${Math.round(record.velocityLossPct)}%`
                                : `VL ${Math.round(record.velocityLossPct)}%`}
                            </Text>
                          </View>
                        ) : null}
                        {rpeVal != null ? (
                          <View style={[styles.microPill, styles.vbtRpePill]}>
                            <Text style={styles.vbtRpePillText}>{`RPE ${rpeVal}`}</Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}
      </View>
    </View>
  );

  const reliabilityMeta = getReliabilityBadgeStyle(rpeCalibration.reliabilityTier);
  const rpeBiasDirectionLabel =
    rpeCalibration.biasDirection === 'underestimates'
      ? isChinese
        ? '偏向低估 RPE'
        : 'Tends to under-rate'
      : rpeCalibration.biasDirection === 'overestimates'
        ? isChinese
          ? '偏向高估 RPE'
          : 'Tends to over-rate'
        : rpeCalibration.biasDirection === 'accurate'
          ? isChinese
            ? '评估吻合度高'
            : 'Well-aligned'
          : isChinese
            ? '待积累样本'
            : 'Building baseline';
  const rpeBiasColor =
    rpeCalibration.biasDirection === 'accurate'
      ? theme.success
      : rpeCalibration.biasDirection === 'underestimates' ||
          rpeCalibration.biasDirection === 'overestimates'
        ? theme.warning
        : theme.textPrimary;

  const rpeCalibrationSection = (
    <View testID="analytics-rpe-calibration">
      <SectionHeader
        title={isChinese ? '个人 RPE 校准' : 'Personal RPE Calibration'}
        subtitle={
          isChinese
            ? '对比主观 RPE 与 VBT 杠速建议 RPE（主观 − VBT）'
            : 'Subjective RPE vs VBT-derived RPE (Actual − VBT)'
        }
      />
      <View style={[styles.card, styles.rpeCalCard, webCardShadow]}>
        <View style={styles.rpeCalHeaderRow}>
          <View style={styles.rpeCalHeaderLeft}>
            <Text style={styles.rpeTitle} numberOfLines={1}>
              {isChinese ? '主观感知偏差' : 'Perceived Effort Bias'}
            </Text>
            <Text style={styles.rpeCalSampleMeta} numberOfLines={1}>
              {isChinese
                ? `${rpeCalibration.sampleCount} 组匹配样本`
                : `${rpeCalibration.sampleCount} matched ${rpeCalibration.sampleCount === 1 ? 'set' : 'sets'}`}
            </Text>
          </View>
          <View
            testID="analytics-rpe-calibration-tier"
            style={[
              styles.rpeTierBadge,
              {
                backgroundColor: reliabilityMeta.bg,
                borderColor: reliabilityMeta.border,
              },
            ]}
          >
            <View style={[styles.rpeTierDot, { backgroundColor: reliabilityMeta.color }]} />
            <Text style={[styles.rpeTierText, { color: reliabilityMeta.color }]}>
              {reliabilityMeta.label}
            </Text>
          </View>
        </View>

        {rpeCalibration.reliabilityTier === 'insufficient' ? (
          <View style={styles.rpeCalEmptyBlock} testID="analytics-rpe-calibration-empty">
            <View style={styles.rpeCalProgressHeader}>
              <Text style={styles.rpeCalProgressLabel}>
                {isChinese ? '初步校准进度' : 'Preliminary calibration progress'}
              </Text>
              <Text style={styles.rpeCalProgressCount}>
                {`${Math.min(3, rpeCalibration.sampleCount)} / 3`}
              </Text>
            </View>
            <View style={styles.rpeCalProgressTrack}>
              <View
                style={[
                  styles.rpeCalProgressFill,
                  {
                    width: `${Math.min(100, Math.round((rpeCalibration.sampleCount / 3) * 100))}%`,
                    backgroundColor: theme.primary,
                  },
                ]}
              />
            </View>
            <Text style={styles.rpeCalInterpretation}>{rpeCalibrationNote}</Text>
            <Pressable
              onPress={handleOpenVbt}
              accessibilityRole="button"
              testID="analytics-rpe-calibration-cta"
              style={({ pressed }) => [styles.rpeCalCta, pressed && styles.pressed]}
            >
              <Text style={styles.vbtEmptyCtaText}>
                {isChinese ? '记录测速并填写 RPE ›' : 'Log VBT Set with RPE ›'}
              </Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={styles.rpeCalMetricsRow}>
              <View style={styles.rpeCalMetricTile}>
                <Text style={styles.rpeCalMetricLabel} numberOfLines={1}>
                  {isChinese ? '平均偏差 (主观−VBT)' : 'Signed Bias (Act−VBT)'}
                </Text>
                <Text
                  style={[styles.rpeCalMetricValue, { color: rpeBiasColor }]}
                  testID="analytics-rpe-calibration-bias"
                >
                  {formatSignedRpeBias(rpeCalibration.meanActualMinusVbt)}
                </Text>
                <Text style={styles.rpeCalMetricSub} numberOfLines={1}>
                  {rpeBiasDirectionLabel}
                </Text>
              </View>

              <View style={styles.rpeCalMetricTile}>
                <Text style={styles.rpeCalMetricLabel} numberOfLines={1}>
                  {isChinese ? '平均误差 (MAE)' : 'Mean Error (MAE)'}
                </Text>
                <Text
                  style={styles.rpeCalMetricValue}
                  testID="analytics-rpe-calibration-mae"
                >
                  {rpeCalibration.meanAbsoluteError != null
                    ? `${rpeCalibration.meanAbsoluteError.toFixed(1)}`
                    : '—'}
                </Text>
                <Text style={styles.rpeCalMetricSub} numberOfLines={1}>
                  {rpeCalibration.reliabilityTier === 'preliminary'
                    ? isChinese
                      ? '满 8 组进入完全校准'
                      : '8 sets for full calibration'
                    : isChinese
                      ? '高置信度校准基准'
                      : 'High-confidence baseline'}
                </Text>
              </View>
            </View>

            <Text style={styles.rpeCalInterpretation} testID="analytics-rpe-calibration-note">
              {rpeCalibrationNote}
            </Text>
          </>
        )}

        {calibratedLifts.length > 0 ? (
          <View style={styles.rpeCalLiftList} testID="analytics-rpe-calibration-lifts">
            <Text style={styles.rpeCalLiftHeading}>
              {isChinese ? '分项校准明细' : 'By-Lift Breakdown'}
            </Text>
            {calibratedLifts.map((entry, idx) => (
              <View
                key={entry.liftFamily}
                testID={`analytics-rpe-cal-lift-${entry.liftFamily}`}
                style={[styles.rpeCalLiftRow, idx > 0 && styles.rowDivider]}
              >
                <View style={styles.rpeCalLiftLeft}>
                  <View
                    style={[
                      styles.liftDot,
                      { backgroundColor: getLiftDotColor(entry.liftFamily) },
                    ]}
                  />
                  <Text style={styles.rpeCalLiftName} numberOfLines={1}>
                    {getLiftFamilyLabel(entry.liftFamily, isChinese)}
                  </Text>
                  <Text style={styles.rpeCalLiftCount} numberOfLines={1}>
                    {isChinese
                      ? `${entry.sampleCount} 组`
                      : `${entry.sampleCount} ${entry.sampleCount === 1 ? 'set' : 'sets'}`}
                  </Text>
                </View>
                <View style={styles.rpeCalLiftRight}>
                  <Text style={styles.rpeCalLiftBias}>
                    {formatSignedRpeBias(entry.meanActualMinusVbt)}
                  </Text>
                  <Text style={styles.rpeCalLiftMae}>
                    {`MAE ${entry.meanAbsoluteError != null ? entry.meanAbsoluteError.toFixed(1) : '—'}`}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {rpeCalibration.excludedLowConfidenceCount > 0 ? (
          <Text style={styles.rpeCalFootnote}>
            {isChinese
              ? `已自动排除 ${rpeCalibration.excludedLowConfidenceCount} 组低置信度视频追踪样本。`
              : `Excluded ${rpeCalibration.excludedLowConfidenceCount} low-confidence tracking ${rpeCalibration.excludedLowConfidenceCount === 1 ? 'sample' : 'samples'}.`}
          </Text>
        ) : null}
      </View>
    </View>
  );

  const rpeBuckets = [
    ...(hasRecoveryRpe
      ? [{ key: 'recovery', label: t('analytics.recoveryRpe'), count: rpeRecovery, pct: rpeRecoveryPct, color: theme.coach }]
      : []),
    { key: 'low', label: t('analytics.low67'), count: rpe.low, pct: rpeLowPct, color: theme.rpeLow },
    { key: 'medium', label: t('analytics.med7585'), count: rpe.medium, pct: rpeMedPct, color: theme.rpeMedium },
    { key: 'high', label: t('analytics.high9plus'), count: rpe.high, pct: rpeHighPct, color: theme.rpeHigh },
  ];

  const rpeSection = (
    <View testID="analytics-rpe-distribution">
      <SectionHeader
        title={
          isChinese
            ? `RPE 强度分布（${activeRangeLabel}）`
            : `RPE Distribution (${activeRangeLabel})`
        }
        subtitle={t('analytics.intensityBalance')}
      />
      <View style={[styles.card, styles.rpeCard, webCardShadow]}>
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
            rpeBuckets
              .filter((bucket) => bucket.count > 0)
              .map((bucket) => (
                <View
                  key={bucket.key}
                  style={[styles.stackedBarSeg, { flex: bucket.count, backgroundColor: bucket.color }]}
                />
              ))
          ) : (
            <View style={styles.stackedBarEmpty} />
          )}
        </View>

        <View style={styles.rpeReadoutRow}>
          {rpeBuckets.map((bucket) => (
            <View key={bucket.key} style={styles.rpeReadoutItem}>
              <View style={styles.rpeReadoutLabelRow}>
                <View style={[styles.rpeDot, { backgroundColor: bucket.color }]} />
                <Text style={styles.rpeReadoutLabel}>{bucket.label}</Text>
              </View>
              <Text
                style={[styles.rpeReadoutValue, { color: bucket.color }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                {bucket.count}
                <Text style={styles.rpeReadoutPct}>{` · ${bucket.pct}%`}</Text>
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );

  return (
    <>
      {estimated1rmSection}
      {isWideLayout ? (
        prWallSection ? (
          <View style={styles.desktopGridRow}>
            <View style={[styles.desktopGridCol, styles.desktopStackedCol]}>
              {prWallSection}
              {rpeSection}
            </View>
            <View style={[styles.desktopGridCol, styles.desktopStackedCol]}>
              {vbtTrendsSection}
              {rpeCalibrationSection}
            </View>
          </View>
        ) : (
          <View style={styles.desktopGridRow}>
            <View style={styles.desktopGridCol}>{vbtTrendsSection}</View>
            <View style={[styles.desktopGridCol, styles.desktopStackedCol]}>
              {rpeCalibrationSection}
              {rpeSection}
            </View>
          </View>
        )
      ) : (
        <>
          {prWallSection}
          {vbtTrendsSection}
          {rpeCalibrationSection}
          {rpeSection}
        </>
      )}
    </>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>, isDark: boolean) =>
  StyleSheet.create({
    desktopStretchCol: { flex: 1 },
    desktopStretchCard: { flex: 1, justifyContent: 'center' },
    desktopGridRow: { flexDirection: 'row', gap: spacing.lg, alignItems: 'flex-start' },
    desktopGridCol: { flex: 1, minWidth: 0 },
    desktopStackedCol: { gap: spacing.lg },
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
    strengthBoardRow: { flexDirection: 'row', alignItems: 'stretch' },
    strengthCell: { flex: 1, minWidth: 0, paddingHorizontal: spacing.xs, gap: spacing.xs },
    strengthCellDivider: {
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: theme.divider,
      paddingLeft: spacing.sm,
    },
    strengthLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    liftDot: { width: 6, height: 6, borderRadius: radius.full },
    strengthCellLabel: { ...typography.caption, color: theme.textSecondary, fontWeight: '500', flexShrink: 1 },
    strengthCellValue: {
      fontSize: 21,
      lineHeight: 26,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    strengthCellUnit: { fontSize: 12, fontWeight: '500', color: theme.textSecondary },
    strengthCellSub: { ...typography.caption, color: theme.textTertiary, fontWeight: '400' },
    scoreSummaryBox: {
      marginTop: spacing.md,
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      gap: spacing.sm,
    },
    scoreSummaryHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    scoreSummaryTitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flex: 1,
    },
    sexPill: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
    },
    sexPillText: { fontSize: 12, lineHeight: 16, fontWeight: '500', color: theme.primary },
    scoreMetricsRow: { flexDirection: 'row', gap: spacing.sm },
    scoreMetricTile: {
      flex: 1,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      gap: spacing.xs,
    },
    scoreMetricLabel: { fontSize: 12, fontWeight: '500', color: theme.textTertiary },
    scoreMetricValue: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    chartCardGap: { gap: spacing.md },
    chartSeriesBlock: { paddingTop: spacing.xs },
    chartSeriesDivider: {
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    flatChartEmptyBox: {
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      gap: spacing.xs,
    },
    flatChartEmptyTitle: { ...typography.subhead, fontWeight: '600', color: theme.textPrimary },
    flatChartEmptyCopy: { ...typography.footnote, fontWeight: '400', color: theme.textSecondary },
    listCard: { gap: 0, paddingVertical: spacing.sm },
    prRow: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.divider },
    prHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    prName: { ...typography.subhead, color: theme.textPrimary, fontWeight: '600', flexShrink: 1 },
    prVbtBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      flexShrink: 0,
    },
    prVbtBadgeText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    prMetricsStack: { gap: spacing.xs },
    prMetricLine: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    prMetricLabelGroup: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    prMetricLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    prDate: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    prWeight: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    prE1rm: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    prToggleBtn: {
      minHeight: 44,
      marginTop: spacing.xs,
      paddingVertical: spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    prToggleText: { ...typography.footnote, color: theme.primary, fontWeight: '600' },
    vbtSectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
    },
    vbtHeaderTitleWrap: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    vbtSectionTitle: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    vbtSectionSubtitle: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    vbtHeaderLinkBtn: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: spacing.xs,
      flexShrink: 0,
    },
    vbtHeaderLinkText: { ...typography.footnote, color: theme.primary, fontWeight: '500' },
    vbtEmptyRow: {
      paddingVertical: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    vbtEmptyText: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 19,
      flex: 1,
      minWidth: 0,
    },
    vbtEmptyCta: {
      minHeight: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    vbtEmptyCtaText: { ...typography.caption, color: theme.primary, fontWeight: '600' },
    vbtTrendBlock: {
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    vbtTrendHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    vbtTrendTitleCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    vbtTrendLiftName: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      flexShrink: 1,
    },
    vbtTrendSetCount: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    vbtMatchedLoadTag: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    vbtMetricsStrip: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    vbtMetricCell: {
      flex: 1,
      minWidth: 0,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      gap: spacing.xs,
    },
    vbtMetricLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    vbtMetricValue: {
      fontSize: 15,
      lineHeight: 20,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    vbtTrendDeltaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    vbtVlTrendCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexWrap: 'wrap',
    },
    vbtTrendDeltaText: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    vbtRecentSection: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      marginTop: spacing.xs,
    },
    vbtRecentToggleRow: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    vbtRecentHeaderText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.textSecondary,
    },
    vbtRecentToggleAction: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    vbtRecordRow: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    vbtRecordLeft: { flex: 1, minWidth: 0, gap: spacing.xs },
    vbtRecordTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    vbtWeightText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    vbtMetaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
    vbtLinkedPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      borderRadius: radius.xs,
      backgroundColor: theme.successSoft,
      borderWidth: 1,
      borderColor: theme.successBorder,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    vbtLinkedText: { fontSize: 11, lineHeight: 15, color: theme.success, fontWeight: '500' },
    vbtRecordRight: { alignItems: 'flex-end', gap: spacing.xs, flexShrink: 0 },
    vbtVelocityText: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    vbtBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    microPill: {
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    microPillText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    vbtMetricPill: { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
    vbtMetricPillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    vbtRpePill: { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
    vbtRpePillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.textPrimary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    rpeCalCard: { gap: spacing.md },
    rpeCalHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    rpeCalHeaderLeft: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    rpeCalSampleMeta: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    rpeTierBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      flexShrink: 0,
    },
    rpeTierDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    rpeTierText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '600',
    },
    rpeCalEmptyBlock: {
      gap: spacing.sm,
    },
    rpeCalProgressHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    rpeCalProgressLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    rpeCalProgressCount: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    rpeCalProgressTrack: {
      height: 6,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    rpeCalProgressFill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    rpeCalCta: {
      minHeight: 44,
      alignSelf: 'flex-start',
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rpeCalMetricsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    rpeCalMetricTile: {
      flex: 1,
      minWidth: 0,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      gap: spacing.xs,
    },
    rpeCalMetricLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    rpeCalMetricValue: {
      fontSize: 22,
      lineHeight: 27,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.3,
    },
    rpeCalMetricSub: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    rpeCalInterpretation: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 20,
    },
    rpeCalLiftList: {
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      gap: spacing.xs,
    },
    rpeCalLiftHeading: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textSecondary,
      marginBottom: spacing.xs,
    },
    rpeCalLiftRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.sm,
      gap: spacing.sm,
    },
    rpeCalLiftLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    rpeCalLiftName: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    rpeCalLiftCount: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    rpeCalLiftRight: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.md,
      flexShrink: 0,
    },
    rpeCalLiftBias: {
      ...typography.footnote,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    rpeCalLiftMae: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    rpeCalFootnote: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    rpeCard: { gap: spacing.md },
    rpeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    rpeTitle: { ...typography.headline, fontWeight: '600', color: theme.textPrimary, flex: 1 },
    rpeTotalBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    rpeTotalBadgeText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    stackedBarTrack: {
      height: 12,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
      gap: 2,
    },
    stackedBarSeg: { height: '100%', borderRadius: radius.xs },
    stackedBarEmpty: { flex: 1, backgroundColor: theme.surfaceMuted },
    rpeReadoutRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    rpeReadoutItem: {
      flexGrow: 1,
      flexBasis: '47%',
      minWidth: 120,
      gap: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    rpeReadoutLabelRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    rpeDot: { width: 7, height: 7, borderRadius: radius.full },
    rpeReadoutLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      flexShrink: 1,
    },
    rpeReadoutValue: { fontSize: 17, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
    rpeReadoutPct: {
      fontSize: 12,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  });
