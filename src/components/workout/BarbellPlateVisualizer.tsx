import React, { useId, useMemo } from 'react';
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { radius, spacing, typography } from '@/src/theme';

export type IpfPlate = {
  kg: number;
  color: string;
  stroke: string;
  height: number;
  width: number;
};

export type IpfPlateLoad = {
  plates: IpfPlate[];
  perSideKg: number;
  actualTotalKg: number;
  remainderKg: number;
};

const IPF_PLATES: readonly IpfPlate[] = [
  { kg: 25, color: '#C82820', stroke: '#961A14', height: 70, width: 13 },
  { kg: 20, color: '#1A56B8', stroke: '#103B85', height: 70, width: 12 },
  { kg: 15, color: '#D49B1A', stroke: '#9E700B', height: 62, width: 11 },
  { kg: 10, color: '#1D7A4C', stroke: '#125333', height: 54, width: 10 },
  { kg: 5, color: '#F2F4F8', stroke: '#B4BDCC', height: 44, width: 8 },
  { kg: 2.5, color: '#252A36', stroke: '#0F172A', height: 36, width: 7 },
  { kg: 1.25, color: '#9AA4B4', stroke: '#64748B', height: 28, width: 6 },
];

const MAX_PLATES_PER_SIDE = 10;
const EPSILON = 1e-9;
const KNURL_X: readonly number[] = [18, 30, 42, 54, 66, 78, 90, 102];
const FIRST_PLATE_X = 135;
const PLATE_GAP = 2;
const PLATE_CENTER_Y = 44;

export function calculateIpfPlates(totalKg: number, barKg = 20): IpfPlateLoad {
  const safeBar = Number.isFinite(barKg) ? Math.max(0, barKg) : 20;
  const safeTotal = Number.isFinite(totalKg) ? Math.max(0, totalKg) : 0;
  const perSideKg = Math.max(0, (safeTotal - safeBar) / 2);
  const plates: IpfPlate[] = [];
  let remaining = perSideKg;

  for (const plate of IPF_PLATES) {
    while (remaining + EPSILON >= plate.kg && plates.length < MAX_PLATES_PER_SIDE) {
      plates.push(plate);
      remaining -= plate.kg;
    }
  }

  const loadedPerSide = plates.reduce((sum, plate) => sum + plate.kg, 0);

  return {
    plates,
    perSideKg,
    actualTotalKg: safeBar + loadedPerSide * 2,
    remainderKg: Math.max(0, remaining),
  };
}

export type BarbellPlateVisualizerProps = {
  weightKg: number | null;
  barKg?: number;
  title?: string;
  subtitle?: string;
  accentColor?: string;
  compact?: boolean;
  isZh?: boolean;
};

type LaidOutPlate = IpfPlate & { x: number; y: number };
type TypeToken = { fontSize?: number; fontWeight?: '400' | '500' | '600' | '700' };

const WEB_BLUR: ViewStyle | undefined =
  Platform.OS === 'web' ? ({ backdropFilter: 'blur(12px)' } as unknown as ViewStyle) : undefined;

const typeTokens = typography as unknown as Record<string, TypeToken | undefined>;
const footnoteType: TypeToken =
  typeTokens.caption ?? typeTokens.footnote ?? typeTokens.small ?? { fontSize: 10, fontWeight: '500' };

function formatKg(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

export function BarbellPlateVisualizer({
  weightKg,
  barKg = 20,
  title,
  subtitle,
  accentColor,
  compact = false,
  isZh = false,
}: BarbellPlateVisualizerProps) {
  const scheme = useColorScheme() ?? 'light';
  const isDark = scheme === 'dark';
  const gradientId = `steel-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const accent = accentColor ?? '#C82820';

  const theme = useThemeColors() as unknown as Record<string, string | undefined>;
  const textColor = theme.text ?? theme.foreground ?? (isDark ? '#F8FAFC' : '#0F172A');
  const mutedColor = theme.textSecondary ?? theme.textMuted ?? theme.muted ?? (isDark ? '#94A3B8' : '#64748B');

  const result = useMemo(
    () => (weightKg == null ? null : calculateIpfPlates(weightKg, barKg)),
    [weightKg, barKg],
  );

  const { laidOut, collarX } = useMemo(() => {
    let cursor = FIRST_PLATE_X;
    const list: LaidOutPlate[] = (result?.plates ?? []).map((plate) => {
      const item: LaidOutPlate = { ...plate, x: cursor, y: PLATE_CENTER_Y - plate.height / 2 };
      cursor += plate.width + PLATE_GAP;
      return item;
    });
    return { laidOut: list, collarX: cursor + PLATE_GAP };
  }, [result]);

  const perSideLabel = (() => {
    if (weightKg == null) {
      return isZh ? '输入重量以预览配片' : 'Enter a weight to preview plates';
    }
    if (laidOut.length === 0) {
      return isZh ? `空杆 ${formatKg(barKg)} kg` : `Bar only ${formatKg(barKg)} kg`;
    }
    const chain = laidOut.map((plate) => formatKg(plate.kg)).join(' + ');
    return isZh ? `单边: ${chain} kg` : `Per side: ${chain} kg`;
  })();

  const barLabel = isZh ? `含 ${formatKg(barKg)}kg 赛杆` : `Incl. ${formatKg(barKg)}kg bar`;

  return (
    <View
      style={[
        styles.well,
        {
          backgroundColor: isDark ? 'rgba(17,20,27,0.55)' : 'rgba(255,255,255,0.68)',
          borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)',
        },
        WEB_BLUR,
      ]}
    >
      {(title || weightKg != null) && (
        <View style={styles.header}>
          {title ? (
            <Text style={[styles.title, { color: textColor }]} numberOfLines={1}>
              {title}
            </Text>
          ) : (
            <View />
          )}
          <View style={styles.headerRight}>
            {weightKg != null && (
              <Text style={[styles.weight, { color: textColor }]}>
                {formatKg(weightKg)}
                <Text style={styles.unit}> kg</Text>
              </Text>
            )}
            {subtitle ? (
              <View style={[styles.pill, { borderColor: `${accent}55`, backgroundColor: `${accent}1A` }]}>
                <Text style={[styles.pillText, { color: accent }]} numberOfLines={1}>
                  {subtitle}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      )}

      <Svg width="100%" height={compact ? 72 : 84} viewBox="0 0 320 88">
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={isDark ? '#9AA4B4' : '#E2E8F0'} />
            <Stop offset="0.35" stopColor={isDark ? '#6B7686' : '#B9C3D0'} />
            <Stop offset="0.62" stopColor={isDark ? '#3B4352' : '#8A95A6'} />
            <Stop offset="1" stopColor={isDark ? '#222835' : '#6B7686'} />
          </LinearGradient>
        </Defs>

        <Rect x={6} y={40} width={116} height={8} rx={4} fill={isDark ? '#3B4352' : '#9AA4B4'} />
        {KNURL_X.map((markX) => (
          <Rect
            key={markX}
            x={markX}
            y={40}
            width={2}
            height={8}
            fill={isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.16)'}
          />
        ))}
        <Rect x={122} y={26} width={10} height={36} rx={3} fill={isDark ? '#4A5262' : '#7C8798'} />
        <Rect x={132} y={36} width={178} height={16} rx={4} fill={`url(#${gradientId})`} />

        {laidOut.map((plate, index) => (
          <React.Fragment key={`${plate.kg}-${index}`}>
            <Rect
              x={plate.x}
              y={plate.y}
              width={plate.width}
              height={plate.height}
              rx={2}
              fill={plate.color}
              stroke={plate.stroke}
              strokeWidth={1}
            />
            <Rect
              x={plate.x + 1.5}
              y={plate.y + 3}
              width={2}
              height={plate.height - 6}
              fill="rgba(255,255,255,0.28)"
            />
          </React.Fragment>
        ))}

        <Rect
          x={collarX}
          y={31}
          width={10}
          height={26}
          rx={2}
          fill={isDark ? '#525C6E' : '#8792A4'}
        />
        <Rect x={collarX + 2} y={33} width={6} height={4} rx={1.5} fill={accent} />
      </Svg>

      <View style={styles.footer}>
        <Text
          style={[styles.footerText, footnoteType, { color: weightKg == null ? mutedColor : textColor }]}
          numberOfLines={1}
        >
          {perSideLabel}
        </Text>
        <Text style={[styles.footerText, footnoteType, { color: mutedColor }]} numberOfLines={1}>
          {barLabel}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  well: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
    gap: spacing.sm,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  title: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  weight: {
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  unit: {
    fontSize: 11,
    fontWeight: '600',
  },
  pill: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  pillText: {
    fontSize: 10,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
    gap: spacing.sm,
  },
  footerText: {
    flexShrink: 1,
  },
});
