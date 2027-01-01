import React from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Path,
  Stop,
  Text as SvgText,
} from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface DataPoint {
  label: string;
  value: number;
}

export interface LineChartProps {
  data: DataPoint[];
  title: string;
  color?: string;
  height?: number;
  unit?: string;
  emptyMessage?: string;
}

interface PlottedPoint extends DataPoint {
  x: number;
  y: number;
  index: number;
}

export function formatYAxisValue(val: number, unit: string): string {
  if (!Number.isFinite(val)) {
    return unit ? (unit === '%' ? '0%' : `0${unit}`) : '0';
  }
  if (Math.abs(val) >= 10000) {
    const compact = `${Number((val / 1000).toFixed(1))}k`;
    if (!unit) {
      return compact;
    }
    return unit === '%' ? `${compact}%` : `${compact} ${unit}`;
  }
  return `${Math.round(val)}${unit}`;
}

function formatPointValue(val: number): string {
  if (!Number.isFinite(val)) {
    return '0';
  }
  if (Math.abs(val) >= 1000) {
    return Math.round(val).toLocaleString();
  }
  if (Math.abs(val - Math.round(val)) < 0.05) {
    return `${Math.round(val)}`;
  }
  return `${Number(val.toFixed(1))}`;
}

function formatValueWithUnit(val: number, unit: string): string {
  const formatted = formatPointValue(val);
  if (!unit) {
    return formatted;
  }
  return unit === '%' ? `${formatted}%` : `${formatted} ${unit}`;
}

/**
 * Builds a Fritsch-Carlson monotone cubic Bezier SVG path so curves stay silky
 * smooth without ever overshooting local min/max bounds.
 */
function buildMonotoneSplinePath(points: PlottedPoint[]): string {
  const n = points.length;
  if (n === 0) {
    return '';
  }
  if (n === 1) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  }
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const dx: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const deltaX = Math.max(points[i + 1].x - points[i].x, 0.0001);
    dx[i] = deltaX;
    slopes[i] = (points[i + 1].y - points[i].y) / deltaX;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const mPrev = slopes[i - 1];
    const mNext = slopes[i];
    if (mPrev * mNext <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / mPrev + w2 / mNext);
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const m = slopes[i];
    if (Math.abs(m) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const alpha = tangents[i] / m;
    const beta = tangents[i + 1] / m;
    const magSq = alpha * alpha + beta * beta;
    if (magSq > 9) {
      const scale = 3 / Math.sqrt(magSq);
      tangents[i] = scale * alpha * m;
      tangents[i + 1] = scale * beta * m;
    }
  }

  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = points[i].x + h;
    const cp1y = points[i].y + tangents[i] * h;
    const cp2x = points[i + 1].x - h;
    const cp2y = points[i + 1].y - tangents[i + 1] * h;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }

  return path;
}

export function LineChart({
  data,
  title,
  color,
  height = 160,
  unit = '',
  emptyMessage,
}: LineChartProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const resolvedColor = color ?? theme.primary;
  const sanitizedTitle = title.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'chart';
  const reactId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradientId = `line-gradient-${sanitizedTitle}-${reactId}`;

  const [chartContainerWidth, setChartContainerWidth] = React.useState(320);
  const [selectedIndex, setSelectedIndex] = React.useState<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);
  const [pillWidth, setPillWidth] = React.useState(124);
  const pointsRef = React.useRef<PlottedPoint[]>([]);

  // Reset inspection state whenever data contents change (even if length stays identical)
  const dataSignature = React.useMemo(
    () => data.map((d) => `${d.label}:${d.value}`).join('|'),
    [data],
  );

  React.useEffect(() => {
    setSelectedIndex(null);
    setHoveredIndex(null);
  }, [dataSignature]);

  const handleContainerLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured > 0) {
      setChartContainerWidth(measured);
    }
  }, []);

  const handlePillLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured > 0) {
      setPillWidth(measured);
    }
  }, []);

  const handleSelectPoint = React.useCallback((index: number) => {
    triggerHapticSelection();
    setSelectedIndex((current) => (current === index ? null : index));
  }, []);

  const resolveNearestIndexFromEvent = React.useCallback((event: unknown): number | null => {
    const currentPoints = pointsRef.current;
    if (currentPoints.length === 0) {
      return null;
    }
    const ev = event as {
      nativeEvent?: { offsetX?: number; locationX?: number; clientX?: number };
      clientX?: number;
      currentTarget?: { getBoundingClientRect?: () => { left: number } };
    };
    const clientX = ev?.nativeEvent?.clientX ?? ev?.clientX;
    const rect = ev?.currentTarget?.getBoundingClientRect?.();
    let relX: number | null = null;
    if (typeof clientX === 'number' && rect && typeof rect.left === 'number') {
      relX = clientX - rect.left;
    } else {
      const offsetX = ev?.nativeEvent?.offsetX ?? ev?.nativeEvent?.locationX;
      if (typeof offsetX === 'number' && Number.isFinite(offsetX)) {
        relX = offsetX;
      }
    }
    if (relX === null) {
      return null;
    }
    if (currentPoints.length === 1) {
      return 0;
    }

    let nearestIdx = 0;
    let minDist = Infinity;
    for (let i = 0; i < currentPoints.length; i++) {
      const dist = Math.abs(currentPoints[i].x - relX);
      if (dist < minDist) {
        minDist = dist;
        nearestIdx = i;
      }
    }
    return nearestIdx;
  }, []);

  const handleWebScrub = React.useCallback(
    (event: unknown, isPointerDown = false) => {
      const idx = resolveNearestIndexFromEvent(event);
      if (idx === null) return;
      setHoveredIndex((prev) => (prev === idx ? prev : idx));
      if (isPointerDown) {
        const ev = event as {
          pointerType?: string;
          nativeEvent?: { pointerType?: string };
        };
        const pointerType = ev?.pointerType ?? ev?.nativeEvent?.pointerType;
        if (pointerType && pointerType !== 'mouse') {
          setSelectedIndex(idx);
        }
      }
    },
    [resolveNearestIndexFromEvent],
  );

  const handleWebMouseLeave = React.useCallback(() => {
    setHoveredIndex(null);
  }, []);

  if (data.length === 0) {
    pointsRef.current = [];
    return (
      <View
        style={styles.container}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${title}: ${t('chart.noData')}`}
      >
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
          <Text
            style={[
              styles.badge,
              { color: theme.textSecondary, backgroundColor: theme.surfaceMuted },
            ]}
          >
            {t('chart.noData')}
          </Text>
        </View>
        <View
          style={[
            styles.emptyPanel,
            { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
          ]}
        >
          <Text style={[styles.empty, { color: theme.textSecondary }]}>
            {emptyMessage ?? t('chart.logFewSessions')}
          </Text>
        </View>
      </View>
    );
  }

  const values = data.map((d) => (Number.isFinite(d.value) ? d.value : 0));
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const maxAbsVal = Math.max(Math.abs(minVal), Math.abs(maxVal));
  const isFlat = maxVal === minVal;
  const range = maxVal - minVal || 1;
  const midVal = (minVal + maxVal) / 2;

  const svgWidth = Math.max(chartContainerWidth, 240);
  const hasWideYAxis = Boolean(unit) && maxAbsVal >= 10000;
  const padding = { top: 18, right: 16, bottom: 28, left: hasWideYAxis ? 58 : 48 };
  const chartW = Math.max(svgWidth - padding.left - padding.right, 40);
  const chartH = Math.max(height - padding.top - padding.bottom, 40);
  const baselineY = padding.top + chartH;
  const midY = padding.top + chartH / 2;

  const points: PlottedPoint[] =
    data.length === 1
      ? [{ ...data[0], x: padding.left + chartW / 2, y: midY, index: 0 }]
      : data.map((d, i) => {
          const val = Number.isFinite(d.value) ? d.value : 0;
          const x = padding.left + (i / Math.max(data.length - 1, 1)) * chartW;
          const y = isFlat
            ? midY
            : padding.top + chartH - ((val - minVal) / range) * chartH;
          return { ...d, value: val, x, y, index: i };
        });

  pointsRef.current = points;

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  const curvePath = data.length >= 2 ? buildMonotoneSplinePath(points) : '';
  const areaPath =
    data.length >= 2
      ? `${curvePath} L ${lastPoint.x.toFixed(2)} ${baselineY.toFixed(2)} L ${firstPoint.x.toFixed(2)} ${baselineY.toFixed(2)} Z`
      : '';

  const validHoveredIndex =
    hoveredIndex !== null && hoveredIndex < points.length ? hoveredIndex : null;
  const validSelectedIndex =
    selectedIndex !== null && selectedIndex < points.length ? selectedIndex : null;
  const activeIndex = validHoveredIndex ?? validSelectedIndex;
  const activePoint = activeIndex !== null ? points[activeIndex] : null;
  const highlightedPoint = activePoint ?? lastPoint;

  const headerValue = formatPointValue(highlightedPoint.value);
  const pillText = activePoint
    ? `${activePoint.label} · ${formatValueWithUnit(activePoint.value, unit)}`
    : null;

  const clampedPillLeft = activePoint
    ? Math.max(4, Math.min(svgWidth - pillWidth - 4, activePoint.x - pillWidth / 2))
    : 0;

  const showMidLabel =
    !isFlat &&
    chartH >= 80 &&
    Math.round(midVal) !== Math.round(minVal) &&
    Math.round(midVal) !== Math.round(maxVal);

  const showMiddleXLabel = data.length >= 5;
  const middlePoint = showMiddleXLabel ? points[Math.floor((points.length - 1) / 2)] : null;
  const showAllNodeMarkers = data.length <= 14;

  const chartAccessibilityLabel = `${title}: ${formatValueWithUnit(lastPoint.value, unit)} (${lastPoint.label})`;

  const webScrubProps = isWeb
    ? ({
        onMouseMove: (event: unknown) => handleWebScrub(event, false),
        onMouseLeave: handleWebMouseLeave,
        onPointerDown: (event: unknown) => handleWebScrub(event, true),
        onPointerMove: (event: unknown) => {
          const ev = event as {
            buttons?: number;
            pointerType?: string;
            nativeEvent?: { buttons?: number; pointerType?: string };
          };
          const pointerType = ev?.pointerType ?? ev?.nativeEvent?.pointerType;
          const buttons = ev?.buttons ?? ev?.nativeEvent?.buttons ?? 0;
          if (pointerType === 'mouse' || pointerType === 'touch' || pointerType === 'pen' || buttons > 0) {
            handleWebScrub(event, false);
          }
        },
        onPointerCancel: handleWebMouseLeave,
      } as unknown as Record<string, unknown>)
    : undefined;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
        <Text
          style={[
            styles.badge,
            { color: resolvedColor, backgroundColor: theme.surfaceMuted },
          ]}
        >
          {headerValue}
          {unit}
        </Text>
      </View>

      {/* Reserved floating Apple Health-style inspection pill lane (zero vertical layout shift) */}
      <View style={styles.tooltipLane} pointerEvents="none">
        {activePoint && pillText ? (
          <View
            onLayout={handlePillLayout}
            testID="line-chart-tooltip"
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
            <View style={[styles.tooltipDot, { backgroundColor: resolvedColor }]} />
            <Text style={[styles.tooltipText, { color: theme.textPrimary }]} numberOfLines={1}>
              {pillText}
            </Text>
          </View>
        ) : null}
      </View>

      <View
        style={[
          styles.chartWrap,
          isWeb ? ({ userSelect: 'none', touchAction: 'pan-y' } as unknown as ViewStyle) : null,
        ]}
        onLayout={handleContainerLayout}
        {...webScrubProps}
      >
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={chartAccessibilityLabel}
        >
          <Svg width={svgWidth} height={height} viewBox={`0 0 ${svgWidth} ${height}`}>
            <Defs>
              <LinearGradient
                id={gradientId}
                x1={padding.left}
                y1={padding.top}
                x2={padding.left}
                y2={baselineY}
                gradientUnits="userSpaceOnUse"
              >
                <Stop offset="0" stopColor={resolvedColor} stopOpacity={isDark ? 0.28 : 0.22} />
                <Stop offset="0.72" stopColor={resolvedColor} stopOpacity={isDark ? 0.07 : 0.05} />
                <Stop offset="1" stopColor={resolvedColor} stopOpacity={0} />
              </LinearGradient>
            </Defs>

            {/* Dashed horizontal reference grid lines (max / mid / min) */}
            <Line
              x1={padding.left}
              y1={padding.top}
              x2={padding.left + chartW}
              y2={padding.top}
              stroke={theme.divider}
              strokeWidth={1}
              strokeDasharray="3 5"
            />
            <Line
              x1={padding.left}
              y1={midY}
              x2={padding.left + chartW}
              y2={midY}
              stroke={theme.divider}
              strokeWidth={1}
              strokeDasharray="3 5"
            />
            <Line
              x1={padding.left}
              y1={baselineY}
              x2={padding.left + chartW}
              y2={baselineY}
              stroke={theme.borderLight}
              strokeWidth={1}
              strokeDasharray="3 5"
            />

            {/* Y axis labels */}
            {isFlat ? (
              <SvgText
                x={padding.left - 8}
                y={midY + 4}
                fontSize={11}
                fill={theme.textTertiary}
                textAnchor="end"
              >
                {formatYAxisValue(maxVal, unit)}
              </SvgText>
            ) : (
              <>
                <SvgText
                  x={padding.left - 8}
                  y={padding.top + 4}
                  fontSize={11}
                  fill={theme.textTertiary}
                  textAnchor="end"
                >
                  {formatYAxisValue(maxVal, unit)}
                </SvgText>
                {showMidLabel ? (
                  <SvgText
                    x={padding.left - 8}
                    y={midY + 4}
                    fontSize={11}
                    fill={theme.textTertiary}
                    textAnchor="end"
                  >
                    {formatYAxisValue(midVal, unit)}
                  </SvgText>
                ) : null}
                {Math.round(minVal) !== Math.round(maxVal) ? (
                  <SvgText
                    x={padding.left - 8}
                    y={baselineY + 4}
                    fontSize={11}
                    fill={theme.textTertiary}
                    textAnchor="end"
                  >
                    {formatYAxisValue(minVal, unit)}
                  </SvgText>
                ) : null}
              </>
            )}

            {/* Smooth Bezier curve + vertical gradient area fill */}
            {data.length >= 2 ? (
              <>
                <Path d={areaPath} fill={`url(#${gradientId})`} />
                <Path
                  d={curvePath}
                  fill="none"
                  stroke={resolvedColor}
                  strokeWidth={2.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            ) : null}

            {/* Crisp vertical dashed crosshair when hovering/scrubbing or tapping a point */}
            {activePoint ? (
              <Line
                x1={activePoint.x}
                y1={padding.top}
                x2={activePoint.x}
                y2={baselineY}
                stroke={resolvedColor}
                strokeOpacity={0.55}
                strokeWidth={1.25}
                strokeDasharray="3 3"
              />
            ) : null}

            {/* Subtle interactive node markers for sparse datasets */}
            {showAllNodeMarkers
              ? points.map((pt) => {
                  if (pt.index === highlightedPoint.index) {
                    return null;
                  }
                  return (
                    <Circle
                      key={`node-${pt.index}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={2.8}
                      fill={theme.surface}
                      stroke={resolvedColor}
                      strokeWidth={1.8}
                      strokeOpacity={0.75}
                    />
                  );
                })
              : null}

            {/* Active hovered/selected point glowing halo OR subtle latest point highlight */}
            {activePoint ? (
              <>
                <Circle
                  cx={activePoint.x}
                  cy={activePoint.y}
                  r={12.5}
                  fill={resolvedColor}
                  fillOpacity={isDark ? 0.22 : 0.14}
                />
                <Circle
                  cx={activePoint.x}
                  cy={activePoint.y}
                  r={7.8}
                  fill={resolvedColor}
                  fillOpacity={isDark ? 0.34 : 0.24}
                />
                <Circle
                  cx={activePoint.x}
                  cy={activePoint.y}
                  r={4.8}
                  fill={resolvedColor}
                  stroke={theme.surface}
                  strokeWidth={2.2}
                />
              </>
            ) : (
              <>
                <Circle
                  cx={lastPoint.x}
                  cy={lastPoint.y}
                  r={8.5}
                  fill={resolvedColor}
                  fillOpacity={0.18}
                />
                <Circle
                  cx={lastPoint.x}
                  cy={lastPoint.y}
                  r={4.5}
                  fill={resolvedColor}
                  stroke={theme.surface}
                  strokeWidth={2}
                />
              </>
            )}

            {/* X axis labels */}
            {data.length === 1 ? (
              <SvgText
                x={firstPoint.x}
                y={height - 4}
                fontSize={11}
                fill={theme.textTertiary}
                textAnchor="middle"
              >
                {firstPoint.label}
              </SvgText>
            ) : (
              <>
                <SvgText
                  x={firstPoint.x}
                  y={height - 4}
                  fontSize={11}
                  fill={theme.textTertiary}
                  textAnchor="start"
                >
                  {firstPoint.label}
                </SvgText>
                {middlePoint ? (
                  <SvgText
                    x={middlePoint.x}
                    y={height - 4}
                    fontSize={11}
                    fill={theme.textTertiary}
                    textAnchor="middle"
                  >
                    {middlePoint.label}
                  </SvgText>
                ) : null}
                <SvgText
                  x={lastPoint.x}
                  y={height - 4}
                  fontSize={11}
                  fill={theme.textTertiary}
                  textAnchor="end"
                >
                  {lastPoint.label}
                </SvgText>
              </>
            )}
          </Svg>
        </View>

        {/* Interactive pressable chart columns + node hit targets (mobile fallback & desktop click-pin) */}
        <View style={styles.hitOverlay} pointerEvents="box-none">
          {points.map((pt, i) => {
            const colLeft =
              points.length === 1
                ? padding.left
                : i === 0
                  ? padding.left
                  : (points[i - 1].x + pt.x) / 2;
            const colRight =
              points.length === 1
                ? padding.left + chartW
                : i === points.length - 1
                  ? padding.left + chartW
                  : (pt.x + points[i + 1].x) / 2;
            const colWidth = Math.max(colRight - colLeft, 16);
            const isSelected = validSelectedIndex === i;

            return (
              <Pressable
                key={`hit-${i}-${pt.label}`}
                onPress={() => handleSelectPoint(i)}
                accessibilityRole="button"
                accessibilityLabel={`${pt.label}: ${formatValueWithUnit(pt.value, unit)}`}
                accessibilityState={{ selected: isSelected }}
                testID={`line-chart-point-${i}`}
                style={[
                  styles.hitColumn,
                  {
                    left: colLeft,
                    width: colWidth,
                    top: Math.max(0, padding.top - 10),
                    height: chartH + 20,
                  },
                  isWeb ? ({ cursor: 'crosshair', outlineStyle: 'none' } as unknown as ViewStyle) : null,
                ]}
              />
            );
          })}
        </View>
      </View>

      {data.length > 1 ? (
        <Text style={[styles.latest, { color: theme.textSecondary }]}>
          {activePoint
            ? `${activePoint.label} · ${formatValueWithUnit(activePoint.value, unit)}`
            : t('chart.latestSample', { label: lastPoint.label })}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginBottom: spacing.md },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginBottom: spacing.xs,
  },
  title: { ...typography.headline, flex: 1 },
  badge: {
    ...typography.footnote,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    overflow: 'hidden',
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
  hitColumn: {
    position: 'absolute',
  },
  emptyPanel: { borderRadius: radius.lg, borderWidth: 1, padding: spacing.lg },
  empty: { ...typography.callout, lineHeight: 20 },
  latest: { ...typography.footnote, marginTop: spacing.xs, fontWeight: '600' },
});
