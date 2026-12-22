import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Polyline, Circle, Line, Text as SvgText, Defs, LinearGradient, Stop, Polygon } from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

interface DataPoint {
  label: string;
  value: number;
}

interface LineChartProps {
  data: DataPoint[];
  title: string;
  color?: string;
  height?: number;
  unit?: string;
  emptyMessage?: string;
}

function formatYAxisValue(val: number, unit: string): string {
  if (Math.abs(val) >= 10000) {
    return `${Number((val / 1000).toFixed(1))}k`;
  }
  return `${Math.round(val)}${unit}`;
}

export function LineChart({ data, title, color, height = 160, unit = '', emptyMessage }: LineChartProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const resolvedColor = color ?? theme.primary;
  const sanitizedTitle = title.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'chart';
  const reactId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradientId = `line-gradient-${sanitizedTitle}-${reactId}`;

  if (data.length === 0) {
    return (
      <View style={styles.container}>
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
          <Text style={[styles.badge, { color: theme.textSecondary, backgroundColor: theme.surfaceMuted }]}>
            {t('chart.noData')}
          </Text>
        </View>
        <View style={[styles.emptyPanel, { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight }]}>
          <Text style={[styles.empty, { color: theme.textSecondary }]}>{emptyMessage ?? t('chart.logFewSessions')}</Text>
        </View>
      </View>
    );
  }

  const padding = { top: 20, right: 16, bottom: 30, left: 50 };
  const width = 320;
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;

  const values = data.map((d) => d.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal || 1;

  const points = data.length === 1
    ? [{ ...data[0], x: padding.left + chartW / 2, y: padding.top + chartH / 2 }]
    : data.map((d, i) => {
        const x = padding.left + (i / Math.max(data.length - 1, 1)) * chartW;
        const y = padding.top + chartH - ((d.value - minVal) / range) * chartH;
        return { x, y, ...d };
      });

  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(' ');
  const lastPoint = points[points.length - 1];
  const baselineY = padding.top + chartH;
  const areaPoints = `${points[0].x},${baselineY} ${polylinePoints} ${lastPoint.x},${baselineY}`;

  const formattedHeaderValue = Math.abs(lastPoint.value) >= 1000
    ? Math.round(lastPoint.value).toLocaleString()
    : `${Math.round(lastPoint.value)}`;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
        <Text style={[styles.badge, { color: resolvedColor, backgroundColor: theme.surfaceMuted }]}>
          {formattedHeaderValue}{unit}
        </Text>
      </View>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <LinearGradient
            id={gradientId}
            x1={padding.left}
            y1={padding.top}
            x2={padding.left}
            y2={baselineY}
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor={resolvedColor} stopOpacity={0.18} />
            <Stop offset="1" stopColor={resolvedColor} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Line x1={padding.left} y1={padding.top} x2={padding.left + chartW} y2={padding.top} stroke={theme.divider} strokeWidth={1} strokeDasharray="4 6" />
        <Line x1={padding.left} y1={padding.top + chartH / 2} x2={padding.left + chartW} y2={padding.top + chartH / 2} stroke={theme.divider} strokeWidth={1} strokeDasharray="4 6" />
        {/* Y axis labels */}
        {maxVal === minVal ? (
          <SvgText x={padding.left - 6} y={padding.top + chartH / 2 + 4} fontSize={10} fill={theme.textTertiary} textAnchor="end">
            {formatYAxisValue(maxVal, unit)}
          </SvgText>
        ) : (
          <>
            <SvgText x={padding.left - 6} y={padding.top + 4} fontSize={10} fill={theme.textTertiary} textAnchor="end">
              {formatYAxisValue(maxVal, unit)}
            </SvgText>
            {Math.round(minVal) !== Math.round(maxVal) && (
              <SvgText x={padding.left - 6} y={padding.top + chartH + 4} fontSize={10} fill={theme.textTertiary} textAnchor="end">
                {formatYAxisValue(minVal, unit)}
              </SvgText>
            )}
          </>
        )}
        {/* Baseline */}
        <Line x1={padding.left} y1={baselineY} x2={padding.left + chartW} y2={baselineY} stroke={theme.borderLight} strokeWidth={1} />
        {/* Area fill and line */}
        {data.length >= 2 && (
          <>
            <Polygon points={areaPoints} fill={`url(#${gradientId})`} />
            <Polyline points={polylinePoints} fill="none" stroke={resolvedColor} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" />
          </>
        )}
        {/* End dot */}
        <Circle cx={lastPoint.x} cy={lastPoint.y} r={8} fill={resolvedColor} fillOpacity={0.18} />
        <Circle cx={lastPoint.x} cy={lastPoint.y} r={4.5} fill={resolvedColor} stroke={theme.surface} strokeWidth={2} />
        {/* X labels */}
        {data.length === 1 ? (
          <SvgText x={points[0].x} y={height - 4} fontSize={9} fill={theme.textTertiary} textAnchor="middle">
            {data[0].label}
          </SvgText>
        ) : (
          <>
            <SvgText x={points[0].x} y={height - 4} fontSize={9} fill={theme.textTertiary} textAnchor="start">
              {data[0].label}
            </SvgText>
            <SvgText x={lastPoint.x} y={height - 4} fontSize={9} fill={theme.textTertiary} textAnchor="end">
              {data[data.length - 1].label}
            </SvgText>
          </>
        )}
      </Svg>
      {data.length > 1 && (
        <Text style={[styles.latest, { color: theme.textSecondary }]}>
          {t('chart.latestSample', { label: data[data.length - 1].label })}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginBottom: spacing.md },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginBottom: spacing.sm },
  title: { ...typography.headline, flex: 1 },
  badge: {
    ...typography.footnote,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    borderRadius: radius.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    overflow: 'hidden',
  },
  emptyPanel: { borderRadius: radius.lg, borderWidth: 1, padding: spacing.lg },
  empty: { ...typography.callout, lineHeight: 20 },
  latest: { ...typography.footnote, marginTop: spacing.xs, fontWeight: '600' },
});
