import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  Stop,
} from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import {
  GeminiGlassCard,
  GeminiSparkle,
} from '@/src/components/ui/GeminiBackdrop';
import { BarbellPlateVisualizer } from '@/src/components/workout/BarbellPlateVisualizer';
import { radius, spacing, typography } from '@/src/theme';

export type BigLiftKey = 'squat' | 'bench' | 'deadlift';

export interface LiftTrendPoint {
  date: string;
  e1rm: number;
}

export interface GeminiStrengthPanelProps {
  liftValues: Record<BigLiftKey, number | null>;
  liftTrends: Record<BigLiftKey, LiftTrendPoint[]>;
  selectedLift: BigLiftKey;
  onSelectLift: (lift: BigLiftKey) => void;
  onConfigureMaxes?: () => void;
  isZh: boolean;
}

type ChartPoint = {
  x: number;
  y: number;
};

type TypeToken = {
  fontSize?: number;
  fontWeight?: '400' | '500' | '600' | '700' | '800';
  lineHeight?: number;
  letterSpacing?: number;
};

const BIG_LIFTS: readonly BigLiftKey[] = ['squat', 'bench', 'deadlift'];

const PREVIEW_DEFAULTS: Record<BigLiftKey, number> = {
  squat: 100,
  bench: 80,
  deadlift: 140,
};

const LIFT_COLORS: Record<BigLiftKey, string> = {
  squat: '#C82820',
  bench: '#1A56B8',
  deadlift: '#D49B1A',
};

const LIFT_NAMES: Record<BigLiftKey, { zh: string; en: string }> = {
  squat: { zh: '深蹲', en: 'Squat' },
  bench: { zh: '卧推', en: 'Bench' },
  deadlift: { zh: '硬拉', en: 'Deadlift' },
};

const TYPE_TOKENS = typography as unknown as Record<
  string,
  TypeToken | undefined
>;

const CAPTION_TYPE: TypeToken =
  TYPE_TOKENS.caption ??
  TYPE_TOKENS.footnote ??
  TYPE_TOKENS.small ?? {
    fontSize: 10,
    fontWeight: '500',
  };

const CHART_MIN_X = 10;
const CHART_MAX_X = 290;
const CHART_MIN_Y = 12;
const CHART_MAX_Y = 54;
const AREA_BOTTOM = 60;

const PREVIEW_START: ChartPoint = { x: 10, y: 49 };
const PREVIEW_END: ChartPoint = { x: 290, y: 22 };
const PREVIEW_POINTS: readonly ChartPoint[] = [
  PREVIEW_START,
  { x: 78, y: 45 },
  { x: 150, y: 38 },
  { x: 222, y: 30 },
  PREVIEW_END,
];

const WEB_BLUR: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
      } as unknown as ViewStyle)
    : undefined;

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function toSmoothPath(points: readonly ChartPoint[]): string {
  const first = points[0];

  if (!first) {
    return '';
  }

  if (points.length === 1) {
    return `M ${roundCoord(first.x)} ${roundCoord(first.y)}`;
  }

  let path = `M ${roundCoord(first.x)} ${roundCoord(first.y)}`;

  for (let index = 0; index < points.length - 1; index += 1) {
    const current = points[index];
    const next = points[index + 1];

    if (!current || !next) {
      continue;
    }

    const previous = points[index - 1] ?? current;
    const afterNext = points[index + 2] ?? next;

    const controlOneX = current.x + (next.x - previous.x) / 6;
    const controlOneY = current.y + (next.y - previous.y) / 6;
    const controlTwoX = next.x - (afterNext.x - current.x) / 6;
    const controlTwoY = next.y - (afterNext.y - current.y) / 6;

    path +=
      ` C ${roundCoord(controlOneX)} ${roundCoord(controlOneY)},` +
      ` ${roundCoord(controlTwoX)} ${roundCoord(controlTwoY)},` +
      ` ${roundCoord(next.x)} ${roundCoord(next.y)}`;
  }

  return path;
}

function toAreaPath(
  linePath: string,
  first: ChartPoint,
  last: ChartPoint,
): string {
  return `${linePath} L ${roundCoord(last.x)} ${AREA_BOTTOM} L ${roundCoord(
    first.x,
  )} ${AREA_BOTTOM} Z`;
}

function buildChartPoints(trend: readonly LiftTrendPoint[]): ChartPoint[] {
  const values = trend
    .map((point) => point.e1rm)
    .filter((value) => Number.isFinite(value));

  if (values.length < 2) {
    return [];
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const usableWidth = CHART_MAX_X - CHART_MIN_X;

  return values.map((value, index) => {
    const xRatio = index / (values.length - 1);
    const yRatio = span <= 0 ? 0.5 : (value - min) / span;

    return {
      x: roundCoord(CHART_MIN_X + xRatio * usableWidth),
      y: roundCoord(CHART_MAX_Y - yRatio * (CHART_MAX_Y - CHART_MIN_Y)),
    };
  });
}

function formatKg(value: number): string {
  const rounded = Math.round(value * 10) / 10;

  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const PREVIEW_PATH = toSmoothPath(PREVIEW_POINTS);
const PREVIEW_AREA_PATH = toAreaPath(
  PREVIEW_PATH,
  PREVIEW_START,
  PREVIEW_END,
);

export function GeminiStrengthPanel({
  liftValues,
  liftTrends,
  selectedLift,
  onSelectLift,
  onConfigureMaxes,
  isZh,
}: GeminiStrengthPanelProps) {
  const theme = useThemeColors();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  const rawId = useId();
  const safeId = useMemo(
    () => rawId.replace(/[^a-zA-Z0-9_-]/g, ''),
    [rawId],
  );
  const strokeGradientId = `gemini-strength-stroke-${safeId}`;
  const areaGradientId = `gemini-strength-area-${safeId}`;

  const [weightOffset, setWeightOffset] = useState(0);

  useEffect(() => {
    setWeightOffset(0);
  }, [selectedLift]);

  const baseWeight = liftValues[selectedLift];
  const effectiveBaseWeight = baseWeight ?? PREVIEW_DEFAULTS[selectedLift];
  const previewWeight = Math.max(
    20,
    Math.round((effectiveBaseWeight + weightOffset) * 4) / 4,
  );

  const totalSbd = useMemo<number | null>(() => {
    const squat = liftValues.squat;
    const bench = liftValues.bench;
    const deadlift = liftValues.deadlift;

    if (squat == null || bench == null || deadlift == null) {
      return null;
    }

    return squat + bench + deadlift;
  }, [liftValues]);

  const trend = liftTrends[selectedLift];
  const liftColor = LIFT_COLORS[selectedLift];

  const trendDelta = useMemo<number | null>(() => {
    if (trend.length < 2) {
      return null;
    }

    const firstValue = trend[0]?.e1rm;
    const lastValue = trend[trend.length - 1]?.e1rm;

    if (
      firstValue == null ||
      lastValue == null ||
      !Number.isFinite(firstValue) ||
      !Number.isFinite(lastValue)
    ) {
      return null;
    }

    return lastValue - firstValue;
  }, [trend]);

  const chartGeometry = useMemo(() => {
    const points = buildChartPoints(trend);

    if (points.length < 2) {
      return null;
    }

    const first = points[0];
    const last = points[points.length - 1];

    if (!first || !last) {
      return null;
    }

    const linePath = toSmoothPath(points);

    return {
      linePath,
      areaPath: toAreaPath(linePath, first, last),
      end: last,
    };
  }, [trend]);

  const selectedPillGlow = useMemo<ViewStyle | undefined>(() => {
    if (Platform.OS !== 'web') {
      return undefined;
    }

    return {
      boxShadow: `0 0 0 1px ${theme.primaryBorder}, 0 10px 24px ${theme.shadowMedium}`,
    } as unknown as ViewStyle;
  }, [theme.primaryBorder, theme.shadowMedium]);

  const offsetSubtitle =
    weightOffset !== 0
      ? `${weightOffset > 0 ? '+' : ''}${formatKg(weightOffset)}kg`
      : baseWeight == null
        ? isZh
          ? '试算示例'
          : 'Preview'
        : undefined;

  const resetDisabled = weightOffset === 0;
  const deltaPositive = trendDelta != null && trendDelta > 0;

  const liftLabel = isZh
    ? `${LIFT_NAMES[selectedLift].zh}预估 1RM`
    : `${LIFT_NAMES[selectedLift].en} Est. 1RM`;

  const heroValue =
    baseWeight == null
      ? isZh
        ? '未设定 1RM'
        : '1RM Not Set'
      : `${formatKg(baseWeight)} kg`;

  const strokeStart = isDark ? '#60A5FA' : '#4285F4';
  const strokeMid = isDark ? '#A78BFA' : '#8B72F8';
  const strokeEnd = isDark ? '#F472B6' : '#D96570';

  return (
    <GeminiGlassCard padding={18} contentStyle={styles.cardContent}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={styles.labelRow}>
            <GeminiSparkle size={14} />
            <Text
              style={[
                styles.labelText,
                CAPTION_TYPE,
                { color: theme.textSecondary },
              ]}
              numberOfLines={1}
            >
              {liftLabel}
            </Text>
          </View>

          <View style={styles.valueRow}>
            <Text
              style={[
                styles.heroValue,
                baseWeight == null ? styles.heroValueEmpty : null,
                { color: baseWeight == null ? theme.textSecondary : theme.textPrimary },
              ]}
              numberOfLines={1}
            >
              {heroValue}
            </Text>

            {trendDelta != null ? (
              <View
                style={[
                  styles.trendPill,
                  deltaPositive
                    ? {
                        backgroundColor: theme.successSoft,
                        borderColor: theme.successBorder,
                      }
                    : {
                        backgroundColor: theme.surfaceMuted,
                        borderColor: theme.borderLight,
                      },
                ]}
              >
                <Text
                  style={[
                    styles.trendText,
                    CAPTION_TYPE,
                    {
                      color: deltaPositive
                        ? theme.success
                        : theme.textSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {`${trendDelta > 0 ? '+' : ''}${trendDelta.toFixed(1)} kg`}
                </Text>
              </View>
            ) : baseWeight != null ? (
              <View
                style={[
                  styles.trendPill,
                  {
                    backgroundColor: theme.primarySoft,
                    borderColor: theme.primaryBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.trendText,
                    CAPTION_TYPE,
                    { color: theme.primary },
                  ]}
                  numberOfLines={1}
                >
                  {isZh ? '当前基准' : 'Baseline'}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {totalSbd != null ? (
          <View
            style={[
              styles.totalPill,
              {
                backgroundColor: theme.surfaceMuted,
                borderColor: theme.borderLight,
              },
              WEB_BLUR,
            ]}
          >
            <Text
              style={[
                styles.totalText,
                CAPTION_TYPE,
                { color: theme.textSecondary },
              ]}
              numberOfLines={1}
            >
              {isZh ? '总计' : 'Total'}{' '}
              <Text style={[styles.totalValue, { color: theme.textPrimary }]}>
                {formatKg(totalSbd)} kg
              </Text>
            </Text>
          </View>
        ) : onConfigureMaxes ? (
          <Pressable
            accessibilityRole="button"
            onPress={onConfigureMaxes}
            style={({ pressed }) => [
              styles.totalPill,
              {
                backgroundColor: theme.primarySoft,
                borderColor: theme.primaryBorder,
                minHeight: 34,
                justifyContent: 'center',
              },
              WEB_BLUR,
              pressed ? styles.offsetPressed : null,
            ]}
          >
            <Text
              style={[
                styles.totalText,
                CAPTION_TYPE,
                { color: theme.primary, fontWeight: '700' },
              ]}
              numberOfLines={1}
            >
              {isZh ? '录入 1RM ›' : 'Set 1RM ›'}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.chartWrap}>
        <Svg width="100%" height={66} viewBox="0 0 300 66">
          <Defs>
            <LinearGradient
              id={strokeGradientId}
              x1="0"
              y1="0"
              x2="300"
              y2="0"
              gradientUnits="userSpaceOnUse"
            >
              <Stop offset="0" stopColor={strokeStart} />
              <Stop offset="0.52" stopColor={strokeMid} />
              <Stop offset="1" stopColor={strokeEnd} />
            </LinearGradient>

            <LinearGradient
              id={areaGradientId}
              x1="0"
              y1="12"
              x2="0"
              y2={AREA_BOTTOM}
              gradientUnits="userSpaceOnUse"
            >
              <Stop
                offset="0"
                stopColor={theme.geminiStart}
                stopOpacity={0.24}
              />
              <Stop
                offset="0.55"
                stopColor={theme.geminiMid}
                stopOpacity={0.06}
              />
              <Stop
                offset="1"
                stopColor={theme.geminiMid}
                stopOpacity={0}
              />
            </LinearGradient>
          </Defs>

          {chartGeometry ? (
            <React.Fragment>
              <Path
                d={chartGeometry.areaPath}
                fill={`url(#${areaGradientId})`}
              />
              <Path
                d={chartGeometry.linePath}
                stroke={`url(#${strokeGradientId})`}
                strokeOpacity={0.26}
                strokeWidth={6}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <Path
                d={chartGeometry.linePath}
                stroke={`url(#${strokeGradientId})`}
                strokeWidth={2.4}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <Circle
                cx={chartGeometry.end.x}
                cy={chartGeometry.end.y}
                r={9}
                fill={theme.geminiEnd}
                opacity={0.16}
              />
              <Circle
                cx={chartGeometry.end.x}
                cy={chartGeometry.end.y}
                r={4.2}
                fill={theme.surface}
                stroke={`url(#${strokeGradientId})`}
                strokeWidth={2.4}
              />
            </React.Fragment>
          ) : (
            <React.Fragment>
              <Path
                d={PREVIEW_AREA_PATH}
                fill={`url(#${areaGradientId})`}
                opacity={0.7}
              />
              <Path
                d={PREVIEW_PATH}
                stroke={`url(#${strokeGradientId})`}
                strokeOpacity={0.62}
                strokeWidth={2}
                strokeDasharray="2 5"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <Circle
                cx={PREVIEW_END.x}
                cy={PREVIEW_END.y}
                r={9}
                fill={theme.geminiEnd}
                opacity={0.14}
              />
              <Circle
                cx={PREVIEW_END.x}
                cy={PREVIEW_END.y}
                r={3.6}
                fill={theme.surface}
                stroke={`url(#${strokeGradientId})`}
                strokeWidth={2.2}
              />
            </React.Fragment>
          )}
        </Svg>
      </View>

      <View style={styles.selectorRow}>
        {BIG_LIFTS.map((lift) => {
          const isSelected = selectedLift === lift;
          const value = liftValues[lift];

          return (
            <Pressable
              key={lift}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={
                isZh ? LIFT_NAMES[lift].zh : LIFT_NAMES[lift].en
              }
              onPress={() => onSelectLift(lift)}
              style={[
                styles.liftPill,
                isSelected
                  ? {
                      backgroundColor: theme.primary,
                      borderColor: theme.primary,
                    }
                  : {
                      backgroundColor: theme.surfaceMuted,
                      borderColor: theme.borderLight,
                    },
                isSelected ? selectedPillGlow : null,
              ]}
            >
              <View style={styles.liftPillHeader}>
                <View
                  style={[
                    styles.liftDot,
                    {
                      backgroundColor: LIFT_COLORS[lift],
                      borderWidth: isSelected ? 1.5 : 0,
                      borderColor: isSelected ? 'rgba(255,255,255,0.9)' : 'transparent',
                    },
                  ]}
                />
                <Text
                  style={[
                    styles.liftPillName,
                    CAPTION_TYPE,
                    {
                      color: isSelected
                        ? theme.primaryText
                        : theme.textSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {isZh ? LIFT_NAMES[lift].zh : LIFT_NAMES[lift].en}
                </Text>
              </View>

              <Text
                style={[
                  styles.liftPillValue,
                  value == null ? styles.liftPillEmpty : null,
                  {
                    color: isSelected
                      ? theme.primaryText
                      : value == null
                        ? theme.textTertiary
                        : theme.textPrimary,
                  },
                ]}
                numberOfLines={1}
              >
                {value == null ? (isZh ? '未录入' : 'Unset') : formatKg(value)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.plateSection}>
        <BarbellPlateVisualizer
          weightKg={previewWeight}
          title={isZh ? '实时 IPF 杠铃配片' : 'Live IPF Plate Load'}
          subtitle={offsetSubtitle}
          accentColor={liftColor}
          compact
          isZh={isZh}
        />

        <View style={styles.offsetRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isZh ? '减少 2.5 公斤' : 'Decrease by 2.5 kg'
            }
            onPress={() =>
              setWeightOffset((current) => current - 2.5)
            }
            style={({ pressed }) => [
              styles.offsetButton,
              {
                backgroundColor: theme.surfaceMuted,
                borderColor: theme.borderLight,
              },
              pressed ? styles.offsetPressed : null,
            ]}
          >
            <Text
              style={[
                styles.offsetText,
                CAPTION_TYPE,
                { color: theme.textPrimary },
              ]}
              numberOfLines={1}
            >
              -2.5 kg
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: resetDisabled }}
            accessibilityLabel={isZh ? '重置重量偏移' : 'Reset weight offset'}
            disabled={resetDisabled}
            onPress={() => setWeightOffset(0)}
            style={({ pressed }) => [
              styles.offsetButton,
              {
                backgroundColor: resetDisabled
                  ? theme.disabledBg
                  : theme.primarySoft,
                borderColor: resetDisabled
                  ? theme.disabledBorder
                  : theme.primaryBorder,
              },
              resetDisabled ? styles.offsetDisabled : null,
              pressed && !resetDisabled ? styles.offsetPressed : null,
            ]}
          >
            <Text
              style={[
                styles.offsetText,
                CAPTION_TYPE,
                {
                  color: resetDisabled
                    ? theme.disabledText
                    : theme.primary,
                },
              ]}
              numberOfLines={1}
            >
              {isZh ? '重置' : 'Reset'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isZh ? '增加 2.5 公斤' : 'Increase by 2.5 kg'
            }
            onPress={() =>
              setWeightOffset((current) => current + 2.5)
            }
            style={({ pressed }) => [
              styles.offsetButton,
              {
                backgroundColor: theme.surfaceMuted,
                borderColor: theme.borderLight,
              },
              pressed ? styles.offsetPressed : null,
            ]}
          >
            <Text
              style={[
                styles.offsetText,
                CAPTION_TYPE,
                { color: theme.textPrimary },
              ]}
              numberOfLines={1}
            >
              +2.5 kg
            </Text>
          </Pressable>
        </View>
      </View>
    </GeminiGlassCard>
  );
}

const styles = StyleSheet.create({
  cardContent: {
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  labelText: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  heroValue: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  heroValueEmpty: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  trendPill: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  trendText: {
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  totalPill: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 5,
    overflow: 'hidden',
  },
  totalText: {
    fontSize: 10,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  totalValue: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chartWrap: {
    marginTop: spacing.xs,
    marginHorizontal: -2,
    overflow: 'hidden',
  },
  selectorRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  liftPill: {
    flex: 1,
    minHeight: 44,
    minWidth: 0,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 6,
    justifyContent: 'center',
    gap: 1,
  },
  liftPillHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  liftDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  liftPillName: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: '600',
  },
  liftPillValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    paddingLeft: 11,
  },
  liftPillEmpty: {
    fontSize: 11,
    fontWeight: '600',
    opacity: 0.85,
  },
  plateSection: {
    marginTop: spacing.xs,
    gap: spacing.xs,
  },
  offsetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  offsetButton: {
    flex: 1,
    minHeight: 36,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  offsetText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  offsetPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.98 }],
  },
  offsetDisabled: {
    opacity: 0.75,
  },
});
