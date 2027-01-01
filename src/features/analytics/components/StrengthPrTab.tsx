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
import type { SetFormAnalysisRecord } from '@/src/domain/types';
import { getLiftFamilyLabel } from '@/src/lib/domainLabels';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  calculateStrengthScores,
  type AthleteSex,
  type StrengthTierKey,
} from '@/src/lib/strengthScore';
import type { ExercisePersonalRecord } from '@/src/repositories/analyticsRepository';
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

function resolveVbtFallbackLiftLabel(liftFamily: string, isChinese: boolean): string {
  if (liftFamily === 'overhead') {
    return isChinese ? '推举' : 'OHP';
  }
  if (liftFamily === 'other' || !liftFamily) {
    return isChinese ? '动作' : 'Lift';
  }
  return getLiftFamilyLabel(liftFamily, isChinese);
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
                  {t('chart.logFewSessions', { defaultValue: '完成几次训练以解锁此趋势。' })}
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
              ? '历史已完成正式组最高负重与最佳预估 1RM'
              : 'All-time heaviest working sets and peak e1RM'
          }
        />
        <View style={[styles.card, styles.listCard, webCardShadow]}>
          {visiblePersonalRecords.map((pr, idx) => (
            <View key={pr.exerciseId} style={[styles.prRow, idx > 0 && styles.rowDivider]}>
              <View style={styles.prLeft}>
                <Text style={styles.prName} numberOfLines={1}>
                  {isChinese ? pr.nameZh : pr.nameEn}
                </Text>
                <Text style={styles.prDate}>
                  {isChinese ? `达成于 ${pr.bestE1rmDate}` : `Achieved ${pr.bestE1rmDate}`}
                </Text>
              </View>
              <View style={styles.prRight}>
                <Text style={styles.prWeight}>{`${pr.bestWeight} kg × ${pr.bestWeightReps}`}</Text>
                <Text style={styles.prE1rm}>{`e1RM ${pr.bestE1rm} kg`}</Text>
              </View>
            </View>
          ))}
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

  const vbtRecentSection = (
    <View testID="analytics-vbt-history">
      <View style={styles.vbtSectionHeaderRow}>
        <Text style={styles.vbtSectionTitle} numberOfLines={1}>
          {isChinese ? 'VBT 测速记录' : 'VBT History'}
        </Text>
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
        {recentVbtRecords.length === 0 ? (
          <View style={styles.vbtEmptyRow}>
            <Text style={styles.vbtEmptyText}>
              {isChinese
                ? '在「测速」标签页完成杠铃视频分析后，速度衰减与 RPE 趋势将汇总在此。'
                : 'Analyze lifting videos in the VBT tab to track velocity loss and RPE trends here.'}
            </Text>
            <Pressable
              onPress={handleOpenVbt}
              accessibilityRole="button"
              style={({ pressed }) => [styles.vbtEmptyCta, pressed && styles.pressed]}
            >
              <Text style={styles.vbtEmptyCtaText}>{isChinese ? '去测速 ›' : 'Go to VBT ›'}</Text>
            </Pressable>
          </View>
        ) : (
          recentVbtRecords.map((record, idx) => {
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
          })
        )}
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
            <View style={styles.desktopGridCol}>{prWallSection}</View>
            <View style={[styles.desktopGridCol, styles.desktopStackedCol]}>
              {rpeSection}
              {vbtRecentSection}
            </View>
          </View>
        ) : (
          <View style={styles.desktopGridRow}>
            <View style={styles.desktopGridCol}>{vbtRecentSection}</View>
            <View style={styles.desktopGridCol}>{rpeSection}</View>
          </View>
        )
      ) : (
        <>
          {prWallSection}
          {vbtRecentSection}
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
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.md,
      gap: spacing.sm,
    },
    rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.divider },
    prLeft: { flex: 1, minWidth: 0, gap: spacing.xs },
    prName: { ...typography.subhead, color: theme.textPrimary, fontWeight: '500' },
    prDate: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    prRight: { alignItems: 'flex-end', gap: spacing.xs },
    prWeight: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    prE1rm: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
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
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
    },
    vbtSectionTitle: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
      minWidth: 0,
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
      color: theme.primary,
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
    vbtMetricPill: { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
    vbtMetricPillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    vbtRpePill: { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
    vbtRpePillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.primary,
      fontWeight: '500',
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
