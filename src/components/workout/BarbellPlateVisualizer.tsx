import React, { useId, useMemo } from 'react';
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Svg, { Defs, Ellipse, LinearGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { radius, spacing, typography } from '@/src/theme';

export type IpfPlate = {
  kg: number;
  color: string;
  stroke: string;
  height: number;
  width: number;
  textColor: string;
  label?: string;
};

export type IpfPlateLoad = {
  plates: IpfPlate[];
  perSideKg: number;
  actualTotalKg: number;
  remainderKg: number;
};

const IPF_PLATES: readonly IpfPlate[] = [
  { kg: 25, color: '#C82820', stroke: '#961A14', height: 74, width: 15, textColor: '#FFFFFF', label: '25' },
  { kg: 20, color: '#1A56B8', stroke: '#103B85', height: 74, width: 14, textColor: '#FFFFFF', label: '20' },
  { kg: 15, color: '#D49B1A', stroke: '#9E700B', height: 65, width: 13, textColor: '#1E293B', label: '15' },
  { kg: 10, color: '#1D7A4C', stroke: '#125333', height: 56, width: 12, textColor: '#FFFFFF', label: '10' },
  { kg: 5, color: '#F2F4F8', stroke: '#B4BDCC', height: 46, width: 8.5, textColor: '#0F172A', label: undefined },
  { kg: 2.5, color: '#252A36', stroke: '#0F172A', height: 38, width: 7, textColor: '#FFFFFF', label: undefined },
  { kg: 1.25, color: '#9AA4B4', stroke: '#64748B', height: 30, width: 6, textColor: '#1E293B', label: undefined },
];

const MAX_PLATES_PER_SIDE = 10;
const EPSILON = 1e-9;
const KNURL_BANDS = [
  { start: 16, end: 52 },
  { start: 68, end: 104 },
] as const;
const FIRST_PLATE_X = 128;
const PLATE_GAP = 1.8;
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
  const theme = useThemeColors();
  const textColor = theme.textPrimary;
  const mutedColor = theme.textSecondary;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const shaftGradId = `shaft-${uid}`;
  const sleeveGradId = `sleeve-${uid}`;
  const accent = accentColor ?? '#C82820';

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

      <Svg width="100%" height={compact ? 84 : 96} viewBox="0 0 320 96">
        <Defs>
          <LinearGradient id={shaftGradId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={isDark ? '#AAB4C4' : '#EDF1F7'} />
            <Stop offset="0.28" stopColor={isDark ? '#6E7A8C' : '#B8C2D0'} />
            <Stop offset="0.6" stopColor={isDark ? '#3C4658' : '#7E8A9C'} />
            <Stop offset="1" stopColor={isDark ? '#1F2634' : '#5F6B7E'} />
          </LinearGradient>
          <LinearGradient id={sleeveGradId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={isDark ? '#D4DCE8' : '#FFFFFF'} />
            <Stop offset="0.22" stopColor={isDark ? '#9AA6B8' : '#DCE3EC'} />
            <Stop offset="0.52" stopColor={isDark ? '#5B677A' : '#AEB9C7'} />
            <Stop offset="0.82" stopColor={isDark ? '#303A4B' : '#7B8799'} />
            <Stop offset="1" stopColor={isDark ? '#171D2A' : '#536070'} />
          </LinearGradient>
        </Defs>

        <Ellipse
          cx={172}
          cy={87}
          rx={118}
          ry={5}
          fill={isDark ? 'rgba(0,0,0,0.42)' : 'rgba(15,23,42,0.09)'}
        />

        <Rect x={120} y={38} width={196} height={12} rx={6} fill={`url(#${sleeveGradId})`} />
        <Rect
          x={122}
          y={39}
          width={192}
          height={1.2}
          rx={0.6}
          fill={isDark ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.68)'}
        />

        <Rect x={8} y={40} width={112} height={8} rx={4} fill={`url(#${shaftGradId})`} />
        <Rect
          x={9}
          y={40.6}
          width={110}
          height={1}
          rx={0.5}
          fill={isDark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.55)'}
        />

        {KNURL_BANDS.map((band) => {
          const tickCount = Math.floor((band.end - band.start) / 3);
          return (
            <React.Fragment key={`knurl-${band.start}`}>
              <Rect
                x={band.start}
                y={40}
                width={band.end - band.start}
                height={8}
                rx={2}
                fill={isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.05)'}
              />
              {Array.from({ length: tickCount }).map((_, index) => {
                const tickX = band.start + 2 + index * 3;
                const lightTick = index % 2 === 0;
                return (
                  <Rect
                    key={`${band.start}-tick-${index}`}
                    x={tickX}
                    y={40.5}
                    width={lightTick ? 1 : 0.6}
                    height={7}
                    rx={0.3}
                    fill={
                      lightTick
                        ? isDark
                          ? 'rgba(255,255,255,0.20)'
                          : 'rgba(15,23,42,0.18)'
                        : isDark
                          ? 'rgba(0,0,0,0.24)'
                          : 'rgba(255,255,255,0.34)'
                    }
                  />
                );
              })}
            </React.Fragment>
          );
        })}

        <Rect
          x={114}
          y={27}
          width={14}
          height={34}
          rx={4}
          fill={isDark ? '#3B4459' : '#6B7686'}
          stroke={isDark ? '#56627A' : '#4B5568'}
          strokeWidth={0.8}
        />
        <Rect x={114.9} y={28} width={1.6} height={32} rx={0.8} fill="rgba(255,255,255,0.32)" />
        <Rect x={126.6} y={28} width={1.2} height={32} rx={0.6} fill="rgba(0,0,0,0.22)" />

        {laidOut.map((plate, index) => (
          <React.Fragment key={`${plate.kg}-${index}`}>
            <Rect
              x={plate.x + plate.width}
              y={plate.y + 2}
              width={2}
              height={plate.height - 4}
              fill="rgba(0,0,0,0.18)"
            />
            <Rect
              x={plate.x}
              y={plate.y}
              width={plate.width}
              height={plate.height}
              rx={2.5}
              fill={plate.color}
              stroke={plate.stroke}
              strokeWidth={1}
            />
            <Rect
              x={plate.x + 1.1}
              y={plate.y + 2}
              width={1.7}
              height={plate.height - 4}
              rx={0.85}
              fill="rgba(255,255,255,0.22)"
            />
            <Rect
              x={plate.x + 2.4}
              y={plate.y + plate.height - 2.2}
              width={Math.max(0, plate.width - 3.2)}
              height={1.4}
              rx={0.7}
              fill="rgba(0,0,0,0.14)"
            />
            {plate.label ? (
              <SvgText
                x={plate.x + plate.width / 2}
                y={PLATE_CENTER_Y + 3}
                fontSize={7.5}
                fontWeight="800"
                fill={plate.textColor}
                textAnchor="middle"
              >
                {plate.label}
              </SvgText>
            ) : null}
          </React.Fragment>
        ))}

        <Rect
          x={collarX}
          y={27}
          width={12}
          height={34}
          rx={3}
          fill={isDark ? '#2A3142' : '#3B4459'}
          stroke={isDark ? '#56627A' : '#4A556B'}
          strokeWidth={0.8}
        />
        <Rect
          x={collarX + 1}
          y={28.2}
          width={1.5}
          height={31.6}
          rx={0.75}
          fill="rgba(255,255,255,0.18)"
        />
        <Rect
          x={collarX + 3.7}
          y={38.5}
          width={4.6}
          height={11}
          rx={2.3}
          fill={isDark ? '#D7DFEA' : '#EEF2F7'}
          stroke="#8B96A8"
          strokeWidth={0.5}
        />
        <Rect x={collarX + 7.3} y={31} width={4.4} height={4.4} rx={1.4} fill={accent} />
        <Rect
          x={collarX + 7.8}
          y={31.6}
          width={3.4}
          height={1.2}
          rx={0.6}
          fill="rgba(255,255,255,0.38)"
        />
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
