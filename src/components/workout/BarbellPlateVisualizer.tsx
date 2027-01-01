import React, { useId, useMemo } from 'react';
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Svg, { Defs, Ellipse, G, LinearGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { useReducedMotion } from '@/src/theme/motion';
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
  { kg: 25, color: '#C82820', stroke: '#961A14', height: 96, width: 9.5, textColor: '#FFFFFF', label: '25' },
  { kg: 20, color: '#1A56B8', stroke: '#103B85', height: 96, width: 8.8, textColor: '#FFFFFF', label: '20' },
  { kg: 15, color: '#D49B1A', stroke: '#9E700B', height: 84, width: 8.2, textColor: '#1E293B', label: '15' },
  { kg: 10, color: '#1D7A4C', stroke: '#125333', height: 70, width: 7.5, textColor: '#FFFFFF', label: '10' },
  { kg: 5, color: '#F2F4F8', stroke: '#B4BDCC', height: 50, width: 6.0, textColor: '#0F172A', label: undefined },
  { kg: 2.5, color: '#252A36', stroke: '#0F172A', height: 40, width: 5.0, textColor: '#FFFFFF', label: undefined },
  { kg: 1.25, color: '#9AA4B4', stroke: '#64748B', height: 32, width: 4.2, textColor: '#1E293B', label: undefined },
];

const MAX_PLATES_PER_SIDE = 10;
const EPSILON = 1e-9;
const KNURL_BANDS = [
  { start: 18, end: 54 },
  { start: 68, end: 106 },
] as const;
const FIRST_PLATE_X = 126;
const PLATE_GAP = 1.1;
const PLATE_CENTER_Y = 52;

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

export type EquipmentVisualizerMode = 'barbell' | 'dumbbell' | 'bodyweight';

export type BarbellPlateVisualizerProps = {
  weightKg: number | null;
  barKg?: number;
  equipment?: EquipmentVisualizerMode;
  bodyweightKg?: number | null;
  title?: string;
  subtitle?: string;
  accentColor?: string;
  compact?: boolean;
  isZh?: boolean;
  variant?: 'island' | 'well';
};

function getDumbbellTierColor(weightKg: number): string {
  if (weightKg >= 45) return '#C82820';
  if (weightKg >= 30) return '#1A56B8';
  if (weightKg >= 20) return '#D49B1A';
  return '#1D7A4C';
}

function calculateSingleStackPlates(loadKg: number): IpfPlate[] {
  const safe = Number.isFinite(loadKg) ? Math.max(0, loadKg) : 0;
  const plates: IpfPlate[] = [];
  let remaining = safe;
  for (const plate of IPF_PLATES) {
    while (remaining + EPSILON >= plate.kg && plates.length < 5) {
      plates.push(plate);
      remaining -= plate.kg;
    }
  }
  return plates;
}

type LaidOutPlate = IpfPlate & { x: number; y: number };
type TypeToken = { fontSize?: number; fontWeight?: '400' | '500' | '600' | '700' };

const typeTokens = typography as unknown as Record<string, TypeToken | undefined>;
const footnoteType: TypeToken =
  typeTokens.caption ?? typeTokens.footnote ?? { fontSize: 12, fontWeight: '400' };

function formatKg(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

export function BarbellPlateVisualizer({
  weightKg,
  barKg = 20,
  equipment = 'barbell',
  title,
  subtitle,
  accentColor,
  compact = false,
  isZh = false,
  variant = 'well',
}: BarbellPlateVisualizerProps) {
  const scheme = useColorScheme() ?? 'light';
  const isDark = scheme === 'dark';
  const isWeb = Platform.OS === 'web';
  const reducedMotion = useReducedMotion();
  const theme = useThemeColors();
  const textColor = theme.textPrimary;
  const mutedColor = theme.textSecondary;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const shaftGradId = `shaft-${uid}`;
  const sleeveGradId = `sleeve-${uid}`;
  const dbHeadGradId = `db-head-${uid}`;
  const accent = accentColor ?? '#C82820';

  const plateKeyPrefix = `${equipment}-${weightKg ?? 'none'}`;
  const getPlateAnimProps = (idx: number): Record<string, unknown> =>
    isWeb && !reducedMotion
      ? {
          style: {
            animation: 'ironbasePlateSlide 380ms cubic-bezier(0.32, 0.72, 0, 1) both',
            animationDelay: `${idx * 42}ms`,
          },
        }
      : {};

  const result = useMemo(
    () => (equipment === 'barbell' && weightKg != null ? calculateIpfPlates(weightKg, barKg) : null),
    [equipment, weightKg, barKg],
  );

  const dipAddedKg = useMemo(() => {
    if (equipment !== 'bodyweight' || weightKg == null || weightKg <= 0) return 0;
    return Math.round(weightKg * 4) / 4;
  }, [equipment, weightKg]);

  const dipPlates = useMemo(
    () => (equipment === 'bodyweight' ? calculateSingleStackPlates(dipAddedKg) : []),
    [equipment, dipAddedKg],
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
    if (equipment === 'dumbbell') {
      if (weightKg == null) {
        return isZh ? '输入单手重量预览哑铃' : 'Enter weight per dumbbell';
      }
      const pairKg = Math.round(weightKg * 2 * 10) / 10;
      return isZh
        ? `单手 ${formatKg(weightKg)} kg · 双手合计 ${formatKg(pairKg)} kg`
        : `${formatKg(weightKg)} kg each · ${formatKg(pairKg)} kg pair`;
    }
    if (equipment === 'bodyweight') {
      if (weightKg == null) {
        return isZh ? '自重 / 负重引体' : 'Bodyweight / Weighted';
      }
      if (dipAddedKg > 0) {
        const dipChain = dipPlates.map((plate) => formatKg(plate.kg)).join(' + ');
        if (dipChain) {
          return isZh ? `外挂配片: ${dipChain} kg` : `Added plates: ${dipChain} kg`;
        }
        return isZh ? `外挂 +${formatKg(dipAddedKg)} kg` : `Added +${formatKg(dipAddedKg)} kg`;
      }
      return isZh ? '纯自重（无外挂）' : 'Bodyweight only';
    }
    if (weightKg == null) {
      return isZh ? '输入重量以预览配片' : 'Enter a weight to preview plates';
    }
    if (laidOut.length === 0) {
      return isZh ? `空杆 ${formatKg(barKg)} kg` : `Bar only ${formatKg(barKg)} kg`;
    }
    const chain = laidOut.map((plate) => formatKg(plate.kg)).join(' + ');
    return isZh ? `单边: ${chain} kg` : `Per side: ${chain} kg`;
  })();

  const barLabel =
    equipment === 'dumbbell'
      ? isZh
        ? '哑铃单侧标重'
        : 'Per dumbbell'
      : equipment === 'bodyweight'
        ? isZh
          ? '负重腰带配片'
          : 'Dip belt load'
        : isZh
          ? `含 ${formatKg(barKg)}kg 赛杆`
          : `Incl. ${formatKg(barKg)}kg bar`;

  const dbWeight = weightKg ?? 25;
  const dbRatio = Math.min(1, Math.max(0, (dbWeight - 5) / 45));
  const dbHeadH = Math.round(54 + dbRatio * 28);
  const dbHeadW = Math.round(30 + dbRatio * 16);
  const dbTierColor = getDumbbellTierColor(dbWeight);
  const dbHeadY = PLATE_CENTER_Y - dbHeadH / 2;
  const dbCapH = Math.round(dbHeadH * 0.62);
  const dbCapY = PLATE_CENTER_Y - dbCapH / 2;
  const leftHeadX = 120 - dbHeadW;
  const leftCapX = leftHeadX - 3.5;
  const rightHeadX = 200;
  const rightCapX = rightHeadX + dbHeadW;
  const dbKnurlX = [132, 138, 144, 150, 156, 162, 168, 174, 180, 186];

  const containerStyle: ViewStyle =
    variant === 'island'
      ? {
          backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: isDark ? theme.border : theme.borderLight,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          ...(!isDark && !isWeb
            ? {
                shadowColor: theme.shadow,
                shadowOffset: { width: 0, height: 6 },
                shadowOpacity: 1,
                shadowRadius: 18,
                elevation: 1,
              }
            : {}),
          ...(isWeb
            ? ({
                boxShadow: isDark
                  ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065)'
                  : '0 6px 18px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.025)',
              } as unknown as ViewStyle)
            : {}),
        }
      : {
          backgroundColor: theme.surfaceMuted,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: theme.borderLight,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
        };

  return (
    <View style={[styles.container, containerStyle]}>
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
                {equipment === 'bodyweight' ? (
                  dipAddedKg > 0 ? (
                    <>
                      +{formatKg(dipAddedKg)}
                      <Text style={styles.unit}> kg</Text>
                    </>
                  ) : (
                    isZh ? '自重' : 'BW'
                  )
                ) : (
                  <>
                    {formatKg(weightKg)}
                    <Text style={styles.unit}> kg</Text>
                  </>
                )}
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

      <Svg
        width="100%"
        height={compact ? (equipment === 'dumbbell' ? 68 : 78) : 112}
        viewBox="0 0 320 112"
      >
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
          <LinearGradient id={dbHeadGradId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={isDark ? '#545F75' : '#4A5468'} />
            <Stop offset="0.28" stopColor={isDark ? '#343D4F' : '#2C3445'} />
            <Stop offset="0.68" stopColor={isDark ? '#1E2431' : '#1A202E'} />
            <Stop offset="1" stopColor={isDark ? '#0E121B' : '#10141F'} />
          </LinearGradient>
        </Defs>

        {equipment === 'dumbbell' ? (
          <React.Fragment>
            {/* Floating ground shadows under both monolithic heads */}
            <Ellipse
              cx={leftHeadX + dbHeadW / 2}
              cy={102}
              rx={dbHeadW * 0.72}
              ry={4.5}
              fill={isDark ? 'rgba(0,0,0,0.44)' : 'rgba(15,23,42,0.10)'}
            />
            <Ellipse
              cx={rightHeadX + dbHeadW / 2}
              cy={102}
              rx={dbHeadW * 0.72}
              ry={4.5}
              fill={isDark ? 'rgba(0,0,0,0.44)' : 'rgba(15,23,42,0.10)'}
            />

            {/* Contoured chrome knurled handle */}
            <Rect x={120} y={48} width={80} height={8} rx={4} fill={`url(#${sleeveGradId})`} />
            <Rect
              x={124}
              y={48.8}
              width={72}
              height={1.3}
              rx={0.65}
              fill={isDark ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.82)'}
            />
            {dbKnurlX.map((kx) => (
              <Rect
                key={kx}
                x={kx}
                y={49}
                width={1.8}
                height={6}
                rx={0.5}
                fill={isDark ? 'rgba(15,23,42,0.34)' : 'rgba(15,23,42,0.18)'}
              />
            ))}

            {/* Sleek tapered steel neck collars */}
            <Rect x={118} y={44} width={4.5} height={16} rx={1.8} fill={`url(#${shaftGradId})`} />
            <Rect x={197.5} y={44} width={4.5} height={16} rx={1.8} fill={`url(#${shaftGradId})`} />

            {/* Left solid monolithic cast urethane head */}
            <Rect
              x={leftHeadX}
              y={dbHeadY}
              width={dbHeadW}
              height={dbHeadH}
              rx={9}
              fill={`url(#${dbHeadGradId})`}
              stroke={isDark ? '#475569' : '#1E293B'}
              strokeWidth={1}
            />
            {/* Top specular sheen across monolithic body */}
            <Rect
              x={leftHeadX + 5}
              y={dbHeadY + 2.5}
              width={dbHeadW - 10}
              height={2.2}
              rx={1.1}
              fill="rgba(255,255,255,0.20)"
            />
            {/* Flush inlaid tier accent stripe near inner shoulder */}
            <Rect
              x={leftHeadX + dbHeadW - 5.5}
              y={dbHeadY + 6}
              width={2.6}
              height={dbHeadH - 12}
              rx={1.3}
              fill={dbTierColor}
            />
            <SvgText
              x={leftHeadX + (dbHeadW - 3) / 2}
              y={PLATE_CENTER_Y + 4.5}
              fontSize={12.5}
              fontWeight="700"
              fill="#FFFFFF"
              textAnchor="middle"
            >
              {formatKg(dbWeight)}
            </SvgText>
            <Rect x={leftCapX} y={dbCapY} width={3.5} height={dbCapH} rx={1.8} fill={`url(#${sleeveGradId})`} />

            {/* Right solid monolithic cast urethane head */}
            <Rect
              x={rightHeadX}
              y={dbHeadY}
              width={dbHeadW}
              height={dbHeadH}
              rx={9}
              fill={`url(#${dbHeadGradId})`}
              stroke={isDark ? '#475569' : '#1E293B'}
              strokeWidth={1}
            />
            <Rect
              x={rightHeadX + 5}
              y={dbHeadY + 2.5}
              width={dbHeadW - 10}
              height={2.2}
              rx={1.1}
              fill="rgba(255,255,255,0.20)"
            />
            <Rect
              x={rightHeadX + 2.9}
              y={dbHeadY + 6}
              width={2.6}
              height={dbHeadH - 12}
              rx={1.3}
              fill={dbTierColor}
            />
            <SvgText
              x={rightHeadX + (dbHeadW + 3) / 2}
              y={PLATE_CENTER_Y + 4.5}
              fontSize={12.5}
              fontWeight="700"
              fill="#FFFFFF"
              textAnchor="middle"
            >
              {formatKg(dbWeight)}
            </SvgText>
            <Rect x={rightCapX} y={dbCapY} width={3.5} height={dbCapH} rx={1.8} fill={`url(#${sleeveGradId})`} />
          </React.Fragment>
        ) : equipment === 'bodyweight' ? (
          <React.Fragment>
            <Ellipse
              cx={160}
              cy={102}
              rx={88}
              ry={4.5}
              fill={isDark ? 'rgba(0,0,0,0.42)' : 'rgba(15,23,42,0.09)'}
            />
            {/* Pull-up overhead steel bar */}
            <Rect x={56} y={16} width={208} height={7} rx={3.5} fill={`url(#${sleeveGradId})`} />
            <Rect x={92} y={16} width={28} height={7} rx={2} fill={isDark ? '#2A3346' : '#334155'} />
            <Rect x={200} y={16} width={28} height={7} rx={2} fill={isDark ? '#2A3346' : '#334155'} />
            {/* Dip belt chrome chain links */}
            <Rect x={158.5} y={23} width={3} height={18} rx={1.5} fill={`url(#${shaftGradId})`} />
            <Rect x={155.5} y={38} width={9} height={7} rx={2.5} fill={`url(#${sleeveGradId})`} stroke="#64748B" strokeWidth={0.8} />
            {/* Hanging IPF calibrated plates */}
            {dipPlates.length > 0 ? (
              (() => {
                const totalW = dipPlates.reduce((sum, p) => sum + p.width + 1.5, -1.5);
                let cx = 160 - totalW / 2;
                return dipPlates.map((p, idx) => {
                  const px = cx;
                  cx += p.width + 1.5;
                  const ph = Math.min(54, Math.round(p.height * 0.56));
                  const py = 43;
                  return (
                    <G key={`${plateKeyPrefix}-dip-${p.kg}-${idx}`} {...getPlateAnimProps(idx)}>
                      <Rect x={px} y={py} width={p.width} height={ph} rx={2} fill={p.color} stroke={p.stroke} strokeWidth={0.9} />
                      <Rect x={px + 1} y={py + 3} width={1.4} height={ph - 6} rx={0.7} fill="rgba(255,255,255,0.24)" />
                      {p.label ? (
                        <SvgText
                          x={px + p.width / 2}
                          y={py + ph / 2 + 2.5}
                          fontSize={6.5}
                          fontWeight="700"
                          fill={p.textColor}
                          textAnchor="middle"
                        >
                          {p.label}
                        </SvgText>
                      ) : null}
                    </G>
                  );
                });
              })()
            ) : (
              <Rect x={144} y={48} width={32} height={32} rx={16} fill={`url(#${dbHeadGradId})`} stroke={accent} strokeWidth={1.5} />
            )}
          </React.Fragment>
        ) : (
          <React.Fragment>
        <Ellipse
          cx={166}
          cy={104}
          rx={116}
          ry={4.5}
          fill={isDark ? 'rgba(0,0,0,0.42)' : 'rgba(15,23,42,0.09)'}
        />

        {/* Authentic slim Olympic chrome sleeve (50mm scale) */}
        <Rect x={122} y={48.2} width={190} height={7.6} rx={3.8} fill={`url(#${sleeveGradId})`} />
        <Rect
          x={124}
          y={49}
          width={186}
          height={1.1}
          rx={0.55}
          fill={isDark ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.72)'}
        />

        {/* Authentic slim 29mm Olympic steel shaft */}
        <Rect x={8} y={49.7} width={114} height={4.6} rx={2.3} fill={`url(#${shaftGradId})`} />
        <Rect
          x={9}
          y={50.2}
          width={112}
          height={0.8}
          rx={0.4}
          fill={isDark ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.62)'}
        />

        {KNURL_BANDS.map((band) => {
          const tickCount = Math.floor((band.end - band.start) / 3);
          return (
            <React.Fragment key={`knurl-${band.start}`}>
              <Rect
                x={band.start}
                y={49.7}
                width={band.end - band.start}
                height={4.6}
                rx={1.4}
                fill={isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.06)'}
              />
              {Array.from({ length: tickCount }).map((_, index) => {
                const tickX = band.start + 1.5 + index * 3;
                const lightTick = index % 2 === 0;
                return (
                  <Rect
                    key={`${band.start}-tick-${index}`}
                    x={tickX}
                    y={50.1}
                    width={lightTick ? 0.9 : 0.6}
                    height={3.8}
                    rx={0.3}
                    fill={
                      lightTick
                        ? isDark
                          ? 'rgba(255,255,255,0.22)'
                          : 'rgba(15,23,42,0.20)'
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

        {/* Machined sleeve shoulder flange (true proportional 75mm) */}
        <Rect
          x={118}
          y={44}
          width={7}
          height={16}
          rx={2}
          fill={isDark ? '#3B4459' : '#6B7686'}
          stroke={isDark ? '#56627A' : '#4B5568'}
          strokeWidth={0.7}
        />
        <Rect x={118.8} y={45} width={1.2} height={14} rx={0.6} fill="rgba(255,255,255,0.34)" />
        <Rect x={123.9} y={45} width={0.9} height={14} rx={0.45} fill="rgba(0,0,0,0.22)" />

        {laidOut.map((plate, index) => (
          <G key={`${plateKeyPrefix}-plate-${plate.kg}-${index}`} {...getPlateAnimProps(index)}>
            <Rect
              x={plate.x + plate.width}
              y={plate.y + 2}
              width={1.3}
              height={plate.height - 4}
              fill="rgba(0,0,0,0.20)"
            />
            <Rect
              x={plate.x}
              y={plate.y}
              width={plate.width}
              height={plate.height}
              rx={1.8}
              fill={plate.color}
              stroke={plate.stroke}
              strokeWidth={0.8}
            />
            <Rect
              x={plate.x + 0.9}
              y={plate.y + 2}
              width={1.3}
              height={plate.height - 4}
              rx={0.65}
              fill="rgba(255,255,255,0.24)"
            />
            <Rect
              x={plate.x + 1.8}
              y={plate.y + plate.height - 2}
              width={Math.max(0, plate.width - 2.6)}
              height={1.2}
              rx={0.6}
              fill="rgba(0,0,0,0.16)"
            />
            {plate.label ? (
              <SvgText
                x={plate.x + plate.width / 2}
                y={PLATE_CENTER_Y + 2.4}
                fontSize={6.2}
                fontWeight="700"
                fill={plate.textColor}
                textAnchor="middle"
              >
                {plate.label}
              </SvgText>
            ) : null}
          </G>
        ))}

        {/* Compact competition lock collar (true proportional scale) */}
        <G key={`${plateKeyPrefix}-collar`} {...getPlateAnimProps(laidOut.length)}>
          <Rect
            x={collarX}
            y={43.5}
            width={8.5}
            height={17}
            rx={2.2}
            fill={isDark ? '#2A3142' : '#3B4459'}
            stroke={isDark ? '#56627A' : '#4A556B'}
            strokeWidth={0.7}
          />
          <Rect
            x={collarX + 0.9}
            y={44.4}
            width={1.1}
            height={15.2}
            rx={0.55}
            fill="rgba(255,255,255,0.20)"
          />
          <Rect
            x={collarX + 2.7}
            y={48.8}
            width={3.1}
            height={6.4}
            rx={1.5}
            fill={isDark ? '#D7DFEA' : '#EEF2F7'}
            stroke="#8B96A8"
            strokeWidth={0.45}
          />
          <Rect x={collarX + 5.1} y={45} width={3.1} height={3.1} rx={1} fill={accent} />
        </G>
          </React.Fragment>
        )}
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
  container: {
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
    fontSize: 12,
    fontWeight: '500',
  },
  pill: {
    borderRadius: radius.xs,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  pillText: {
    fontSize: 11,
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
