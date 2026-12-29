import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline, Text as SvgText } from 'react-native-svg';

import { Card } from '@/src/components/ui/Card';
import type { FormLiftFamily, SetFormAnalysisRecord } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { getRecentSetFormAnalyses } from '@/src/repositories/formAnalysisRepository';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';

export interface FormHistoryAndComparePanelProps {
  liftFamily: FormLiftFamily;
  refreshToken: number;
  locale: 'zh' | 'en';
}

type CompareMode = 'overlay' | 'side';

function buildRepVelocitySeries(record: SetFormAnalysisRecord): number[] {
  if (!Array.isArray(record.reps) || record.reps.length === 0) return [];
  return record.reps.map((r) => {
    if (typeof r.meanConcentricVelocityMs === 'number' && Number.isFinite(r.meanConcentricVelocityMs)) {
      return r.meanConcentricVelocityMs;
    }
    return 0;
  });
}

function buildComparisonSvgPoints(
  record: SetFormAnalysisRecord,
  cx: number,
  widthSpan: number,
  topY: number,
  bottomY: number,
): string {
  const reps = record.reps ?? [];
  const driftNorm = record.maxBarDriftNorm ?? 0.04;
  const repsCount = Math.max(1, reps.length);
  const pts: string[] = [];
  const samples = 24;
  for (let i = 0; i <= samples; i += 1) {
    const u = i / samples;
    const isAsc = u > 0.5;
    const phase = isAsc ? 1 - (u - 0.5) * 2 : u * 2;
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * phase);
    const y = topY + ease * (bottomY - topY);
    const driftPx =
      Math.min(widthSpan * 0.35, Math.max(4, driftNorm * 220)) *
      Math.sin(Math.PI * ease) *
      (isAsc ? 1.2 : 0.7) *
      (repsCount % 2 === 0 ? -1 : 1);
    pts.push(`${(cx + driftPx).toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

export function FormHistoryAndComparePanel({
  liftFamily,
  refreshToken,
  locale,
}: FormHistoryAndComparePanelProps) {
  const db = useDatabase();
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const isZh = locale === 'zh';

  const [history, setHistory] = useState<SetFormAnalysisRecord[]>([]);
  const [slotAId, setSlotAId] = useState<string | null>(null);
  const [slotBId, setSlotBId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState<CompareMode>('overlay');
  const loadSeqRef = useRef(0);

  const loadHistory = useCallback(async () => {
    if (!db) return;
    const seq = ++loadSeqRef.current;
    try {
      const rows = await getRecentSetFormAnalyses(db, 20, liftFamily);
      if (seq !== loadSeqRef.current) return;
      setHistory(rows);
      setSlotAId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : (rows[0]?.id ?? null)));
      setSlotBId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : (rows[1]?.id ?? null)));
    } catch {
      if (seq === loadSeqRef.current) setHistory([]);
    }
  }, [db, liftFamily]);

  useFocusEffect(
    useCallback(() => {
      void loadHistory();
    }, [loadHistory, refreshToken]),
  );

  const slotA = useMemo(() => history.find((r) => r.id === slotAId) ?? null, [history, slotAId]);
  const slotB = useMemo(() => history.find((r) => r.id === slotBId) ?? null, [history, slotBId]);

  if (history.length === 0) {
    return (
      <Card>
        <Text style={styles.sectionTitle}>
          {isZh ? '动作分析历史库与对比' : 'Form Analysis History & Compare'}
        </Text>
        <Text style={styles.emptyText}>
          {isZh
            ? '完成至少一次视频或摄像头分析后，历史报告会自动沉淀在此，支持任选两条进行双轨叠合/分屏对比。'
            : 'Saved video and camera analyses will appear here for side-by-side & overlay trajectory comparison.'}
        </Text>
      </Card>
    );
  }

  const mcvA = slotA?.firstRepMcvMs ?? slotA?.lastRepMcvMs ?? null;
  const mcvB = slotB?.firstRepMcvMs ?? slotB?.lastRepMcvMs ?? null;
  const mcvDelta = mcvA != null && mcvB != null ? Math.round((mcvA - mcvB) * 100) / 100 : null;
  const vlDelta =
    slotA?.velocityLossPct != null && slotB?.velocityLossPct != null
      ? Math.round((slotA.velocityLossPct - slotB.velocityLossPct) * 10) / 10
      : null;

  return (
    <Card>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.sectionTitle}>
            {isZh ? `动作分析历史库（${history.length} 条）` : `Form History (${history.length})`}
          </Text>
          <Text style={styles.subtitle}>
            {isZh ? '任选两条记录进行 A / B 轨迹叠合或分屏对比' : 'Pick any two sets for A/B trajectory comparison'}
          </Text>
        </View>
        {slotA && slotB ? (
          <View style={styles.modeToggle}>
            <Pressable
              onPress={() => setCompareMode('overlay')}
              style={[styles.modeBtn, compareMode === 'overlay' && styles.modeBtnActive]}
              accessibilityRole="button"
            >
              <Text style={[styles.modeBtnText, compareMode === 'overlay' && styles.modeBtnTextActive]}>
                {isZh ? '叠合' : 'Overlay'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setCompareMode('side')}
              style={[styles.modeBtn, compareMode === 'side' && styles.modeBtnActive]}
              accessibilityRole="button"
            >
              <Text style={[styles.modeBtnText, compareMode === 'side' && styles.modeBtnTextActive]}>
                {isZh ? '分屏' : 'Split'}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {/* Visual Trajectory & VBT Delta Comparison Canvas */}
      {slotA && slotB ? (
        <View style={styles.compareBox}>
          <Svg width="100%" height={180} viewBox="0 0 340 180">
            {compareMode === 'side' ? (
              <>
                <Line x1={170} y1={12} x2={170} y2={168} stroke={colors.divider} strokeWidth={1} />
                <Line x1={85} y1={28} x2={85} y2={160} stroke={colors.border} strokeDasharray="4 4" />
                <Line x1={255} y1={28} x2={255} y2={160} stroke={colors.border} strokeDasharray="4 4" />
                <Polyline
                  points={buildComparisonSvgPoints(slotA, 85, 130, 38, 148)}
                  fill="none"
                  stroke={colors.primary}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
                <Polyline
                  points={buildComparisonSvgPoints(slotB, 255, 130, 38, 148)}
                  fill="none"
                  stroke={colors.success}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
                <Circle cx={85} cy={38} r={5} fill={colors.primary} />
                <Circle cx={255} cy={38} r={5} fill={colors.success} />
                <SvgText x={85} y={18} textAnchor="middle" fill={colors.primary} fontSize={12} fontWeight="700">
                  {`A · ${slotA.weightKg ? `${slotA.weightKg}kg` : slotA.analyzedDate.slice(5)}`}
                </SvgText>
                <SvgText x={255} y={18} textAnchor="middle" fill={colors.success} fontSize={12} fontWeight="700">
                  {`B · ${slotB.weightKg ? `${slotB.weightKg}kg` : slotB.analyzedDate.slice(5)}`}
                </SvgText>
              </>
            ) : (
              <>
                <Line x1={170} y1={28} x2={170} y2={160} stroke={colors.border} strokeDasharray="4 4" />
                <Polyline
                  points={buildComparisonSvgPoints(slotA, 170, 220, 38, 148)}
                  fill="none"
                  stroke={colors.primary}
                  strokeWidth={3.2}
                  strokeLinecap="round"
                />
                <Polyline
                  points={buildComparisonSvgPoints(slotB, 170, 220, 38, 148)}
                  fill="none"
                  stroke={colors.success}
                  strokeWidth={2.6}
                  strokeDasharray="6 4"
                  strokeLinecap="round"
                />
                <Circle cx={170} cy={38} r={5} fill={colors.primary} />
                <SvgText x={170} y={18} textAnchor="middle" fill={colors.textPrimary} fontSize={12} fontWeight="700">
                  {`A (${slotA.analyzedDate.slice(5)}, 实线) vs B (${slotB.analyzedDate.slice(5)}, 虚线)`}
                </SvgText>
              </>
            )}
          </Svg>

          <View style={styles.deltaRow}>
            <View style={styles.deltaTile}>
              <Text style={styles.deltaLabel}>{isZh ? '向心速度 MCV' : 'MCV (m/s)'}</Text>
              <Text style={styles.deltaValue}>
                {mcvA != null && mcvB != null ? `${mcvA.toFixed(2)} vs ${mcvB.toFixed(2)}` : '—'}
              </Text>
              {mcvDelta != null ? (
                <Text
                  style={[
                    styles.deltaSub,
                    { color: mcvDelta >= 0 ? colors.success : colors.warning },
                  ]}
                >
                  {`${mcvDelta >= 0 ? '+' : ''}${mcvDelta.toFixed(2)} m/s`}
                </Text>
              ) : null}
            </View>

            <View style={styles.deltaTile}>
              <Text style={styles.deltaLabel}>{isZh ? '速度衰减 VL%' : 'VL%'}</Text>
              <Text style={styles.deltaValue}>
                {slotA.velocityLossPct != null && slotB.velocityLossPct != null
                  ? `${slotA.velocityLossPct.toFixed(1)}% vs ${slotB.velocityLossPct.toFixed(1)}%`
                  : '—'}
              </Text>
              {vlDelta != null ? (
                <Text style={styles.deltaSub}>{`${vlDelta >= 0 ? '+' : ''}${vlDelta.toFixed(1)}%`}</Text>
              ) : null}
            </View>

            <View style={styles.deltaTile}>
              <Text style={styles.deltaLabel}>{isZh ? '深度达标' : 'Depth Pass'}</Text>
              <Text style={styles.deltaValue}>
                {slotA.depthPassRate != null && slotB.depthPassRate != null
                  ? `${Math.round(slotA.depthPassRate * 100)}% vs ${Math.round(slotB.depthPassRate * 100)}%`
                  : `${slotA.repCount} vs ${slotB.repCount} reps`}
              </Text>
              <Text style={styles.deltaSub}>
                {`RPE ${slotA.suggestedRpe ?? '—'} vs ${slotB.suggestedRpe ?? '—'}`}
              </Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* History List */}
      <ScrollView horizontal={false} style={styles.historyList}>
        {history.slice(0, 8).map((item) => {
          const isA = item.id === slotAId;
          const isB = item.id === slotBId;
          const vels = buildRepVelocitySeries(item);
          const avgVel =
            vels.filter((v) => v > 0).length > 0
              ? (
                  vels.filter((v) => v > 0).reduce((s, v) => s + v, 0) /
                  vels.filter((v) => v > 0).length
                ).toFixed(2)
              : null;

          return (
            <View key={item.id} style={styles.historyRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.historyTitle} numberOfLines={1}>
                  {`${isZh ? item.exerciseNameZh : item.exerciseNameEn}${item.weightKg ? ` · ${item.weightKg} kg` : ''} × ${item.repCount}`}
                </Text>
                <Text style={styles.historyMeta} numberOfLines={1}>
                  {[
                    item.analyzedDate,
                    avgVel ? `MCV ${avgVel} m/s` : null,
                    item.velocityLossPct != null ? `VL ${item.velocityLossPct.toFixed(1)}%` : null,
                    item.suggestedRpe != null ? `RPE ${item.suggestedRpe}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              <View style={styles.slotBtns}>
                <Pressable
                  onPress={() => setSlotAId(item.id)}
                  style={[styles.slotPill, isA && styles.slotPillA]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.slotPillText, isA && styles.slotPillTextActive]}>A</Text>
                </Pressable>
                <Pressable
                  onPress={() => setSlotBId(item.id)}
                  style={[styles.slotPill, isB && styles.slotPillB]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.slotPillText, isB && styles.slotPillTextActive]}>B</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </ScrollView>
    </Card>
  );
}

const createStyles = (colors: ColorPalette) =>
  StyleSheet.create({
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    sectionTitle: {
      ...typography.subhead,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    subtitle: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: 2,
    },
    emptyText: {
      ...typography.footnote,
      color: colors.textSecondary,
      marginTop: spacing.xs,
      lineHeight: 19,
    },
    modeToggle: {
      flexDirection: 'row',
      borderRadius: radius.md,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.borderLight,
      padding: 2,
    },
    modeBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.sm,
    },
    modeBtnActive: {
      backgroundColor: colors.primary,
    },
    modeBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    modeBtnTextActive: {
      color: '#FFFFFF',
    },
    compareBox: {
      borderRadius: radius.md,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.borderLight,
      padding: spacing.sm,
      marginBottom: spacing.sm,
      gap: spacing.sm,
    },
    deltaRow: {
      flexDirection: 'row',
      gap: spacing.xs + 2,
    },
    deltaTile: {
      flex: 1,
      borderRadius: radius.sm,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderLight,
      padding: spacing.xs + 2,
      gap: 2,
    },
    deltaLabel: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textTertiary,
    },
    deltaValue: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    deltaSub: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    historyList: {
      maxHeight: 280,
    },
    historyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.divider,
      gap: spacing.sm,
    },
    historyTitle: {
      ...typography.footnote,
      color: colors.textPrimary,
      fontWeight: '700',
    },
    historyMeta: {
      ...typography.caption,
      color: colors.textTertiary,
      marginTop: 2,
      fontVariant: ['tabular-nums'],
    },
    slotBtns: {
      flexDirection: 'row',
      gap: 6,
    },
    slotPill: {
      width: 28,
      height: 28,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    slotPillA: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    slotPillB: {
      backgroundColor: colors.success,
      borderColor: colors.success,
    },
    slotPillText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    slotPillTextActive: {
      color: '#FFFFFF',
    },
  });
