import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Rect, Text as SvgText, Line } from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

interface BarData {
  label: string;
  value: number;
  color?: string;
}

interface BarChartProps {
  data: BarData[];
  title: string;
  height?: number;
}

export function BarChart({ data, title, height = 140 }: BarChartProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = useTranslation();

  if (data.length === 0) {
    return (
      <View style={styles.container}>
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

  const width = 320;
  const padding = { top: 20, right: 8, bottom: 24, left: 8 };
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;
  const maxVal = Math.max(...data.map((d) => d.value), 1);
  const peakIndex = data.reduce(
    (peak, d, i, arr) => (d.value > arr[peak].value ? i : peak),
    0
  );
  const barWidth = Math.min(32, (chartW / data.length) * 0.7);
  const gap = (chartW - barWidth * data.length) / (data.length + 1);

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>{title}</Text>
        <Text style={styles.badge}>{t('chart.peak', { value: Math.round(maxVal).toLocaleString() })}</Text>
      </View>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        <Line x1={padding.left} y1={padding.top} x2={padding.left + chartW} y2={padding.top} stroke={theme.divider} strokeWidth={1} strokeDasharray="4 6" />
        <Line x1={padding.left} y1={padding.top + chartH} x2={padding.left + chartW} y2={padding.top + chartH} stroke={theme.divider} strokeWidth={1} />
        {data.map((d, i) => {
          const barH = (d.value / maxVal) * chartH;
          const x = padding.left + gap + i * (barWidth + gap);
          const y = padding.top + chartH - barH;
          const isPeak = i === peakIndex;
          return (
            <React.Fragment key={d.label}>
              <Rect x={x} y={y} width={barWidth} height={barH} rx={6} fill={d.color ?? (isPeak ? theme.accent : theme.primary)} />
              <SvgText x={x + barWidth / 2} y={Math.max(y - 5, 11)} fontSize={9} fill={theme.textSecondary} textAnchor="middle" fontWeight="700">
                {Math.round(d.value)}
              </SvgText>
              <SvgText x={x + barWidth / 2} y={height - 5} fontSize={9.5} fill={theme.textTertiary} textAnchor="middle">
                {d.label.length > 6 ? `${d.label.slice(0, 5)}…` : d.label}
              </SvgText>
            </React.Fragment>
          );
        })}
      </Svg>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: { marginBottom: spacing.md },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginBottom: spacing.sm },
    title: { ...typography.headline, color: theme.textPrimary, flex: 1, minWidth: 0 },
    badge: { ...typography.footnote, color: theme.textSecondary, fontWeight: '800', fontVariant: ['tabular-nums'], backgroundColor: theme.surfaceMuted, borderRadius: radius.full, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, overflow: 'hidden', flexShrink: 0 },
    emptyPanel: { backgroundColor: theme.surfaceMuted, borderRadius: radius.lg, borderWidth: 1, borderColor: theme.borderLight, padding: spacing.lg },
    empty: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
  });
