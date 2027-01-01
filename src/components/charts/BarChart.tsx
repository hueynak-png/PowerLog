import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface BarChartDatum {
  label: string;
  value: number;
  color?: string;
}

export interface BarChartProps {
  data: BarChartDatum[];
  title: string;
  height?: number;
  unit?: string;
  selectedIndex?: number | null;
  onSelectBar?: (item: BarChartDatum, index: number) => void;
}

function formatCompactBarValue(val: number): string {
  const safe = Number.isFinite(val) ? Math.max(0, val) : 0;
  if (safe >= 10000) {
    return `${Number((safe / 1000).toFixed(1))}k`;
  }
  return `${Math.round(safe)}`;
}

function formatReadoutValue(val: number, unit: string): string {
  const safe = Number.isFinite(val) ? Math.max(0, val) : 0;
  const formatted = Math.round(safe).toLocaleString();
  if (!unit) {
    return formatted;
  }
  return unit === '%' ? `${formatted}%` : `${formatted} ${unit}`;
}

export function BarChart({
  data,
  title,
  height = 148,
  unit = '',
  selectedIndex,
  onSelectBar,
}: BarChartProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = useTranslation();

  const [containerWidth, setContainerWidth] = useState(320);
  const [internalSelectedIndex, setInternalSelectedIndex] = useState<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [pillWidth, setPillWidth] = useState(124);

  const isControlled = selectedIndex !== undefined;

  const dataSignature = useMemo(
    () => data.map((d) => `${d.label}:${d.value}`).join('|'),
    [data],
  );

  useEffect(() => {
    setInternalSelectedIndex(null);
    setHoveredIndex(null);
  }, [dataSignature]);

  const handleContainerLayout = useCallback((event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured > 0) {
      setContainerWidth(measured);
    }
  }, []);

  const handlePillLayout = useCallback((event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured > 0) {
      setPillWidth(measured);
    }
  }, []);

  const handlePressBar = useCallback(
    (item: BarChartDatum, index: number) => {
      triggerHapticSelection();
      if (!isControlled) {
        setInternalSelectedIndex((prev) => (prev === index ? null : index));
      }
      onSelectBar?.(item, index);
    },
    [isControlled, onSelectBar],
  );

  const handleClearHover = useCallback(() => {
    setHoveredIndex(null);
  }, []);

  if (data.length === 0) {
    return (
      <View
        style={styles.container}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${title}: ${t('chart.noData')}`}
      >
        <View style={styles.headerRow}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.badge}>{t('chart.noData')}</Text>
        </View>
        <View style={styles.emptyPanel}>
          <Text style={styles.empty}>{t('chart.logMoreSessions')}</Text>
        </View>
      </View>
    );
  }

  const svgWidth = Math.max(containerWidth, 240);
  const padding = { top: 24, right: 8, bottom: 28, left: 8 };
  const chartW = Math.max(svgWidth - padding.left - padding.right, 40);
  const chartH = Math.max(height - padding.top - padding.bottom, 40);
  const baselineY = padding.top + chartH;

  const safeValues = data.map((d) => (Number.isFinite(d.value) ? Math.max(0, d.value) : 0));
  const maxVal = Math.max(...safeValues, 1);
  const peakIndex = safeValues.reduce(
    (peak, val, i, arr) => (val > arr[peak] ? i : peak),
    0,
  );

  const slotWidth = chartW / data.length;
  const barWidth = Math.min(44, Math.max(12, slotWidth * 0.62));
  const gap = (chartW - barWidth * data.length) / (data.length + 1);
  const maxLabelChars = Math.max(5, Math.floor(slotWidth / 7));

  const effectiveSelectedIndex = isControlled ? (selectedIndex ?? null) : internalSelectedIndex;
  const validSelectedIndex =
    effectiveSelectedIndex !== null &&
    effectiveSelectedIndex >= 0 &&
    effectiveSelectedIndex < data.length
      ? effectiveSelectedIndex
      : null;
  const validHoveredIndex =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < data.length
      ? hoveredIndex
      : null;

  const activeIndex = validHoveredIndex ?? validSelectedIndex;
  const activeDatum = activeIndex !== null ? data[activeIndex] : null;
  const activeSafeValue = activeIndex !== null ? safeValues[activeIndex] : 0;

  const getBarX = (i: number) => padding.left + gap + i * (barWidth + gap);
  const activeCenterX = activeIndex !== null ? getBarX(activeIndex) + barWidth / 2 : 0;
  const clampedPillLeft =
    activeIndex !== null
      ? Math.max(4, Math.min(svgWidth - pillWidth - 4, activeCenterX - pillWidth / 2))
      : 0;

  const activeColor =
    activeIndex !== null
      ? (data[activeIndex].color ?? theme.primary)
      : theme.primary;

  const pillText = activeDatum
    ? `${activeDatum.label} · ${formatReadoutValue(activeSafeValue, unit)}`
    : null;

  const peakLabel = data[peakIndex]?.label ?? '';
  const chartAccessibilityLabel = `${title}: ${peakLabel} ${formatReadoutValue(safeValues[peakIndex] ?? 0, unit)}`;

  const webWrapperProps = isWeb
    ? ({
        onMouseLeave: handleClearHover,
      } as unknown as Record<string, unknown>)
    : undefined;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text
          style={styles.title}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.85}
        >
          {title}
        </Text>
        <Text style={styles.badge}>
          {t('chart.peak', { value: formatReadoutValue(safeValues[peakIndex] ?? 0, unit) })}
        </Text>
      </View>

      {/* Reserved floating inspection readout pill lane (zero vertical layout shift) */}
      <View style={styles.tooltipLane} pointerEvents="none">
        {activeDatum && pillText ? (
          <View
            onLayout={handlePillLayout}
            testID="bar-chart-tooltip"
            style={[
              styles.tooltipPill,
              {
                backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
                borderColor: theme.borderStrong,
                shadowColor: theme.shadowMedium,
                transform: [{ translateX: clampedPillLeft }],
              },
              isWeb
                ? ({
                    boxShadow: isDark
                      ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 4px 12px rgba(0, 0, 0, 0.22)'
                      : '0 6px 18px rgba(15, 23, 42, 0.10)',
                  } as unknown as ViewStyle)
                : null,
            ]}
          >
            <View style={[styles.tooltipDot, { backgroundColor: activeColor }]} />
            <Text style={[styles.tooltipText, { color: theme.textPrimary }]} numberOfLines={1}>
              {pillText}
            </Text>
          </View>
        ) : null}
      </View>

      <View
        style={styles.chartWrap}
        onLayout={handleContainerLayout}
        {...webWrapperProps}
      >
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={chartAccessibilityLabel}
        >
          <Svg width={svgWidth} height={height} viewBox={`0 0 ${svgWidth} ${height}`}>
            <Line
              x1={padding.left}
              y1={padding.top}
              x2={padding.left + chartW}
              y2={padding.top}
              stroke={theme.divider}
              strokeWidth={1}
              strokeDasharray="4 6"
            />
            <Line
              x1={padding.left}
              y1={baselineY}
              x2={padding.left + chartW}
              y2={baselineY}
              stroke={theme.divider}
              strokeWidth={1}
            />
            {data.map((d, i) => {
              const safeVal = safeValues[i];
              const barH = Math.max(0, Math.min(chartH, (safeVal / maxVal) * chartH));
              const x = getBarX(i);
              const y = baselineY - barH;
              const isPeak = i === peakIndex && safeVal > 0;
              const isActive = activeIndex === i;
              const isDimmed = activeIndex !== null && !isActive;
              const fillColor = d.color ?? theme.primary;
              const baseOpacity = isDimmed ? 0.38 : isPeak ? 1 : 0.76;
              const valueLabelY = Math.min(baselineY - 6, Math.max(y - 6, 13));
              const trimmedLabel =
                d.label.length > maxLabelChars
                  ? `${d.label.slice(0, Math.max(1, maxLabelChars - 1))}…`
                  : d.label;

              return (
                <React.Fragment key={`bar-${i}-${d.label}`}>
                  {isActive && barH > 0 ? (
                    <Rect
                      x={x - 2}
                      y={Math.max(padding.top - 2, y - 2)}
                      width={barWidth + 4}
                      height={barH + 2}
                      rx={8}
                      fill={fillColor}
                      fillOpacity={isDark ? 0.24 : 0.16}
                    />
                  ) : null}
                  <Rect
                    x={x}
                    y={y}
                    width={barWidth}
                    height={barH}
                    rx={Math.min(6, barH / 2)}
                    fill={fillColor}
                    fillOpacity={isActive ? 1 : baseOpacity}
                    stroke={isActive ? fillColor : 'none'}
                    strokeWidth={isActive ? 1.5 : 0}
                  />
                  <SvgText
                    x={x + barWidth / 2}
                    y={valueLabelY}
                    fontSize={11}
                    fill={isActive || isPeak ? theme.textPrimary : theme.textSecondary}
                    textAnchor="middle"
                    fontWeight="600"
                    fillOpacity={isDimmed ? 0.6 : 1}
                  >
                    {formatCompactBarValue(safeVal)}
                  </SvgText>
                  <SvgText
                    x={x + barWidth / 2}
                    y={height - 6}
                    fontSize={11}
                    fill={isActive ? theme.textPrimary : theme.textTertiary}
                    fontWeight={isActive ? '600' : '400'}
                    textAnchor="middle"
                  >
                    {trimmedLabel}
                  </SvgText>
                </React.Fragment>
              );
            })}
          </Svg>
        </View>

        {/* Interactive tap + web hover hit targets for each bar */}
        <View style={styles.hitOverlay} pointerEvents="box-none">
          {data.map((d, i) => {
            const x = getBarX(i);
            const hitLeft = Math.max(padding.left, x - gap / 2);
            const hitWidth = Math.max(barWidth + gap, 22);
            const isSelected = validSelectedIndex === i;

            const webBarHoverProps = isWeb
              ? ({
                  onMouseEnter: () => setHoveredIndex(i),
                  onMouseLeave: () =>
                    setHoveredIndex((prev) => (prev === i ? null : prev)),
                } as unknown as Record<string, unknown>)
              : undefined;

            return (
              <Pressable
                key={`bar-hit-${i}-${d.label}`}
                onPress={() => handlePressBar(d, i)}
                accessibilityRole="button"
                accessibilityLabel={`${d.label}: ${formatReadoutValue(safeValues[i], unit)}`}
                accessibilityState={{ selected: isSelected }}
                testID={`bar-chart-bar-${i}`}
                style={[
                  styles.hitBar,
                  {
                    left: hitLeft,
                    width: hitWidth,
                    top: Math.max(0, padding.top - 8),
                    height: chartH + 24,
                  },
                  isWeb
                    ? ({ cursor: 'pointer', outlineStyle: 'none' } as unknown as ViewStyle)
                    : null,
                ]}
                {...webBarHoverProps}
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: { marginBottom: spacing.md },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      marginBottom: spacing.xs,
    },
    title: { ...typography.headline, color: theme.textPrimary, flex: 1, minWidth: 0 },
    badge: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      overflow: 'hidden',
      flexShrink: 0,
    },
    tooltipLane: {
      height: 30,
      marginBottom: spacing.xs,
      justifyContent: 'center',
      position: 'relative',
    },
    tooltipPill: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 10,
      elevation: 4,
    },
    tooltipDot: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
    },
    tooltipText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    chartWrap: {
      position: 'relative',
      width: '100%',
    },
    hitOverlay: {
      ...StyleSheet.absoluteFillObject,
    },
    hitBar: {
      position: 'absolute',
    },
    emptyPanel: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
    },
    empty: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
  });
