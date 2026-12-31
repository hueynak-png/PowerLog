import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import type { PowerLogDatabase } from '@/src/db/types';
import type {
  CyclePhase,
  PlanAdjustmentHistoryEntry,
  PlanAdjustmentScope,
  PlanAdjustmentTriggerSource,
} from '@/src/domain/types';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { getLatestAppliedPlanAdjustment } from '@/src/repositories/planAdjustmentRepository';
import { getFuturePlannedSetsWithContext } from '@/src/repositories/programRepository';
import { isAIConfigured } from '@/src/services/aiService';
import {
  applyPlanAdjustmentProposal,
  enhanceProposalWithAi,
  evaluateInsertDeloadWeek,
  evaluateIntraWeekAdjustment,
  evaluateMacroTmAdjustment,
  evaluateNextWeekAdjustment,
  rollbackPlanAdjustment,
  type ApplyPlanAdjustmentResult,
  type BigThreeLift,
  type NextWeekCalibrationMode,
  type PlanAdjustmentOperation,
  type PlanAdjustmentProposal,
  type ReadinessLevel,
  type RollbackPlanAdjustmentResult,
} from '@/src/services/planAdjustment';
import { radius, spacing, useThemeColors, type ColorPalette } from '@/src/theme';

export interface PlanAdjustmentModalProps {
  visible: boolean;
  db: PowerLogDatabase | null;
  programId: string | null;
  isZh: boolean;
  initialScope?: PlanAdjustmentScope;
  triggerSource?: PlanAdjustmentTriggerSource;
  initialProposal?: PlanAdjustmentProposal | null;
  allowScopeSwitch?: boolean;
  onClose: () => void;
  onApplied?: (result: ApplyPlanAdjustmentResult) => void;
  onRolledBack?: (result: RollbackPlanAdjustmentResult) => void;
}

const TOUCH_MIN_HEIGHT = 44;
const BIG_THREE_LIFTS: readonly BigThreeLift[] = ['squat', 'bench', 'deadlift'];

const SCOPE_OPTIONS: ReadonlyArray<{
  value: PlanAdjustmentScope;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 'intra_week', labelZh: '本周剩余', labelEn: 'This Week' },
  { value: 'next_week', labelZh: '下周校准', labelEn: 'Next Week' },
  { value: 'macro_tm', labelZh: '大周期 TM', labelEn: 'Macro TM' },
  { value: 'insert_deload', labelZh: '插入减载周', labelEn: '+ Deload' },
];

const NEXT_WEEK_MODE_OPTIONS: ReadonlyArray<{
  value: NextWeekCalibrationMode;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 'targeted_load', labelZh: '精准微调', labelEn: 'Targeted' },
  { value: 'volume_trim', labelZh: '减量保强度', labelEn: 'Trim Vol' },
  { value: 'early_deload', labelZh: '切换减载周', labelEn: 'Deload Wk' },
];

const PHASE_LABELS_ZH: Record<CyclePhase, string> = {
  entry: '适应期',
  accumulation: '累积期',
  intensification: '强化期',
  deload: '减载期',
  peak: '冲顶期',
  test: '测试期',
  maintenance: '维持期',
};

const PHASE_LABELS_EN: Record<CyclePhase, string> = {
  entry: 'Entry',
  accumulation: 'Accumulation',
  intensification: 'Intensification',
  deload: 'Deload',
  peak: 'Peak',
  test: 'Test',
  maintenance: 'Maintenance',
};

const LIFT_LABELS_ZH: Record<BigThreeLift, string> = {
  squat: '深蹲',
  bench: '卧推',
  deadlift: '硬拉',
};

const LIFT_LABELS_EN: Record<BigThreeLift, string> = {
  squat: 'Squat',
  bench: 'Bench',
  deadlift: 'Deadlift',
};

const formatPhaseLabel = (phase: CyclePhase, isZh: boolean): string =>
  isZh ? (PHASE_LABELS_ZH[phase] ?? phase) : (PHASE_LABELS_EN[phase] ?? phase);

const formatKg = (value: number): string => {
  const fixed = value.toFixed(2);
  return fixed.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
};

const formatSignedPct = (pct: number): string => {
  const rounded = Math.round(pct * 10) / 10;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1).replace(/\.0$/, '')}%`;
};

const formatSignedNumber = (val: number): string => {
  const rounded = Math.round(val * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
};

const isNextWeekMode = (mode: string | undefined): mode is NextWeekCalibrationMode =>
  mode === 'targeted_load' || mode === 'volume_trim' || mode === 'early_deload';

const getReadinessStyle = (
  level: ReadinessLevel,
  isZh: boolean,
  theme: ColorPalette,
): { label: string; fg: string; bg: string; border: string } => {
  switch (level) {
    case 'red':
      return {
        label: isZh ? '高疲劳预警' : 'High Fatigue',
        fg: theme.danger,
        bg: theme.dangerSoft,
        border: theme.dangerBorder,
      };
    case 'yellow':
      return {
        label: isZh ? '疲劳关注' : 'Fatigue Watch',
        fg: theme.warning,
        bg: theme.warningSoft,
        border: theme.warningBorder,
      };
    case 'fresh':
      return {
        label: isZh ? '恢复充沛' : 'Fresh',
        fg: theme.primary,
        bg: theme.primarySoft,
        border: theme.primaryBorder,
      };
    case 'green':
    default:
      return {
        label: isZh ? '状态稳定' : 'On Track',
        fg: theme.success,
        bg: theme.successSoft,
        border: theme.successBorder,
      };
  }
};

interface OperationGroup {
  groupKey: string;
  title: string;
  subtitle?: string;
  operations: PlanAdjustmentOperation[];
}

const buildOperationGroups = (
  operations: PlanAdjustmentOperation[],
  isZh: boolean,
): OperationGroup[] => {
  const map = new Map<string, PlanAdjustmentOperation[]>();
  for (const op of operations) {
    const existing = map.get(op.groupKey);
    if (existing) {
      existing.push(op);
    } else {
      map.set(op.groupKey, [op]);
    }
  }

  const groups: OperationGroup[] = [];
  for (const [groupKey, ops] of map.entries()) {
    const first = ops[0];
    let title = groupKey;
    let subtitle: string | undefined;

    if (first.kind === 'update_set' || first.kind === 'remove_set') {
      const exName = isZh
        ? first.exerciseNameZh || first.exerciseNameEn
        : first.exerciseNameEn || first.exerciseNameZh;
      title = `W${first.weekNumber} D${first.dayNumber} · ${exName}`;
      subtitle = first.scheduledDate
        ? `${first.dayTitle} · ${first.scheduledDate}`
        : first.dayTitle;
    } else if (first.kind === 'update_week_phase') {
      title = isZh
        ? `第 ${first.weekNumber} 周阶段调整`
        : `Week ${first.weekNumber} Phase Update`;
    } else if (first.kind === 'update_max') {
      title = isZh
        ? `${LIFT_LABELS_ZH[first.liftType]} 训练最大值 (TM)`
        : `${LIFT_LABELS_EN[first.liftType]} Training Max`;
    } else if (first.kind === 'insert_deload_week') {
      title = isZh
        ? `插入第 ${first.newWeekNumber} 周减载周`
        : `Insert Deload Week ${first.newWeekNumber}`;
      subtitle = isZh
        ? `基于第 ${first.sourceWeekNumber} 周结构生成`
        : `Cloned from Week ${first.sourceWeekNumber}`;
    }

    groups.push({ groupKey, title, subtitle, operations: ops });
  }

  return groups;
};

export function PlanAdjustmentModal({
  visible,
  db,
  programId,
  isZh,
  initialScope = 'intra_week',
  triggerSource = 'manual_program',
  initialProposal = null,
  allowScopeSwitch = true,
  onClose,
  onApplied,
  onRolledBack,
}: PlanAdjustmentModalProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const { width: windowWidth } = useWindowDimensions();
  const isCompactModal = windowWidth < 520;
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const [activeScope, setActiveScope] = useState<PlanAdjustmentScope>(initialScope);
  const [nextWeekMode, setNextWeekMode] = useState<NextWeekCalibrationMode>('targeted_load');
  const [tmOverrides, setTmOverrides] = useState<Partial<Record<BigThreeLift, number>>>({});
  const [proposal, setProposal] = useState<PlanAdjustmentProposal | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [latestApplied, setLatestApplied] = useState<PlanAdjustmentHistoryEntry | null>(null);

  const [loading, setLoading] = useState(false);
  const [aiEnhancing, setAiEnhancing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const syncProposalSelection = useCallback((next: PlanAdjustmentProposal | null) => {
    setProposal(next);
    if (next) {
      setSelectedIds(new Set(next.operations.map((op) => op.id)));
      if (next.scope === 'next_week' && isNextWeekMode(next.mode)) {
        setNextWeekMode(next.mode);
      }
    } else {
      setSelectedIds(new Set());
    }
  }, []);

  const loadLatestApplied = useCallback(async () => {
    if (!db || !programId) {
      setLatestApplied(null);
      return;
    }
    try {
      const latest = await getLatestAppliedPlanAdjustment(db, programId);
      setLatestApplied(latest);
    } catch {
      setLatestApplied(null);
    }
  }, [db, programId]);

  const evaluateScope = useCallback(
    async (
      scope: PlanAdjustmentScope,
      opts?: {
        mode?: NextWeekCalibrationMode;
        overrides?: Partial<Record<BigThreeLift, number>>;
      },
    ) => {
      if (!db || !programId) return;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorMsg(null);
      try {
        let evaluated: PlanAdjustmentProposal;
        if (scope === 'intra_week') {
          evaluated = await evaluateIntraWeekAdjustment(db, programId, { triggerSource });
        } else if (scope === 'next_week') {
          evaluated = await evaluateNextWeekAdjustment(db, programId, opts?.mode, {
            triggerSource,
          });
        } else if (scope === 'macro_tm') {
          const overrideMap = opts?.overrides;
          const hasOverrides = Boolean(overrideMap && Object.keys(overrideMap).length > 0);
          evaluated = await evaluateMacroTmAdjustment(
            db,
            programId,
            hasOverrides ? overrideMap : undefined,
            {
              triggerSource,
              plateIncrementKg: 2.5,
              benchIncrementKg: 1.25,
            },
          );
        } else {
          evaluated = await evaluateInsertDeloadWeek(db, programId, { triggerSource });
        }

        if (seq !== requestSeqRef.current) return;
        syncProposalSelection(evaluated);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : isZh
              ? '加载动态校准方案失败'
              : 'Failed to evaluate plan adjustment',
        );
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [db, programId, triggerSource, isZh, syncProposalSelection],
  );

  // Initialize when modal opens
  useEffect(() => {
    if (!visible) return;
    setActiveScope(initialScope);
    setTmOverrides({});
    setErrorMsg(null);
    setAiEnhancing(false);
    setApplying(false);
    setRollingBack(false);

    void loadLatestApplied();

    if (
      initialProposal &&
      initialProposal.scope === initialScope &&
      initialProposal.programId === programId
    ) {
      syncProposalSelection(initialProposal);
      setLoading(false);
    } else {
      void evaluateScope(initialScope);
    }
  }, [
    visible,
    initialScope,
    initialProposal,
    programId,
    loadLatestApplied,
    evaluateScope,
    syncProposalSelection,
  ]);

  const handleSelectScope = (nextScope: PlanAdjustmentScope) => {
    if (nextScope === activeScope && proposal?.scope === nextScope) return;
    setActiveScope(nextScope);
    if (nextScope === 'macro_tm') {
      void evaluateScope('macro_tm', { overrides: tmOverrides });
    } else if (nextScope === 'next_week') {
      void evaluateScope('next_week');
    } else {
      void evaluateScope(nextScope);
    }
  };

  const handleSelectNextWeekMode = (mode: NextWeekCalibrationMode) => {
    setNextWeekMode(mode);
    void evaluateScope('next_week', { mode });
  };

  const handleStepMacroTm = (lift: BigThreeLift, direction: -1 | 1) => {
    const rec = proposal?.signals.macroRecommendations.find((r) => r.liftType === lift);
    const currentTm = rec?.currentTm ?? 0;
    if (!(currentTm > 0)) return;
    const baseTarget =
      rec && rec.shouldAdjust && rec.recommendedTm > 0 ? rec.recommendedTm : currentTm;
    const activeTarget = tmOverrides[lift] ?? baseTarget;
    const step = lift === 'bench' ? 1.25 : 2.5;
    const nextValue = Math.max(20, Math.round((activeTarget + direction * step) * 100) / 100);
    const nextOverrides: Partial<Record<BigThreeLift, number>> = {
      ...tmOverrides,
      [lift]: nextValue,
    };
    setTmOverrides(nextOverrides);
    void evaluateScope('macro_tm', { overrides: nextOverrides });
  };

  const handleResetMacroTm = () => {
    setTmOverrides({});
    void evaluateScope('macro_tm', { overrides: {} });
  };

  const handleEnhanceWithAi = async () => {
    if (!db || !programId || !proposal) return;
    if (activeScope !== 'intra_week' && activeScope !== 'next_week') return;
    setAiEnhancing(true);
    setErrorMsg(null);
    try {
      const targetWeek =
        activeScope === 'intra_week'
          ? proposal.signals.currentWeek
          : proposal.signals.currentWeek + 1;
      const futureSets = await getFuturePlannedSetsWithContext(db, programId, {
        onlyWeekNumber: targetWeek,
        excludeCompletedDays: true,
      });
      const enhanced = await enhanceProposalWithAi(db, proposal, futureSets);
      syncProposalSelection(enhanced);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isZh
            ? 'AI 教练微调失败，已保留本地规则方案'
            : 'AI coach refinement failed; deterministic proposal preserved',
      );
    } finally {
      setAiEnhancing(false);
    }
  };

  const groups = useMemo(
    () => (proposal ? buildOperationGroups(proposal.operations, isZh) : []),
    [proposal, isZh],
  );

  const toggleGroupSelection = (group: OperationGroup) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = group.operations.every((op) => next.has(op.id));
      for (const op of group.operations) {
        if (allSelected) {
          next.delete(op.id);
        } else {
          next.add(op.id);
        }
      }
      return next;
    });
  };

  const handleToggleAll = () => {
    if (!proposal) return;
    const allCount = proposal.operations.length;
    if (selectedIds.size === allCount) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(proposal.operations.map((op) => op.id)));
    }
  };

  const handleApply = async () => {
    if (!db || !proposal || selectedIds.size === 0 || applying) return;
    setApplying(true);
    setErrorMsg(null);
    try {
      const result = await applyPlanAdjustmentProposal(db, proposal, Array.from(selectedIds));
      await loadLatestApplied();
      onApplied?.(result);
      showAlert(
        isZh ? '已应用计划校准' : 'Plan Adjustment Applied',
        isZh
          ? `已更新 ${result.appliedCount} 项计划变更，可随时在周期页或本弹窗撤销。`
          : `Applied ${result.appliedCount} plan adjustment(s). You can undo anytime.`,
      );
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isZh
            ? '应用计划调整失败'
            : 'Failed to apply plan adjustment',
      );
    } finally {
      setApplying(false);
    }
  };

  const handleRollback = () => {
    if (!db || !latestApplied || rollingBack) return;
    confirmAction(
      isZh ? '撤销上次计划调整' : 'Undo Last Plan Adjustment',
      isZh
        ? `将恢复上次校准前的训练组重量、RPE 或周次结构：\n${latestApplied.summaryText}`
        : `Restore planned sets, RPE, and week structure before the last adjustment:\n${latestApplied.summaryText}`,
      async () => {
        setRollingBack(true);
        setErrorMsg(null);
        try {
          const result = await rollbackPlanAdjustment(db, latestApplied.id);
          await loadLatestApplied();
          onRolledBack?.(result);
          await evaluateScope(activeScope, {
            mode: activeScope === 'next_week' ? nextWeekMode : undefined,
            overrides: activeScope === 'macro_tm' ? tmOverrides : undefined,
          });
        } catch (err) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : isZh
                ? '撤销失败，请稍后重试'
                : 'Rollback failed, please try again',
          );
        } finally {
          setRollingBack(false);
        }
      },
    );
  };

  const signals = proposal?.signals;
  const readiness = getReadinessStyle(proposal?.readinessLevel ?? 'green', isZh, theme);
  const cycleSubtitle = signals
    ? isZh
      ? `第 ${signals.currentWeek} 周 · ${formatPhaseLabel(signals.currentPhase, true)}`
      : `Week ${signals.currentWeek} · ${formatPhaseLabel(signals.currentPhase, false)}`
    : isZh
      ? '读取当前训练周期…'
      : 'Loading active cycle…';

  const completionPct =
    signals && signals.analyzedSessionCount > 0
      ? Math.round(signals.recentCompletionRate * 100)
      : null;

  const rpeDelta = signals?.overallAvgRpeDeviation ?? null;
  const topReasons = signals
    ? (isZh ? signals.reasonsZh : signals.reasonsEn).slice(0, 3)
    : [];

  const canUseAi =
    isAIConfigured() &&
    Boolean(proposal) &&
    !loading &&
    (activeScope === 'intra_week' || activeScope === 'next_week');

  const aiNote = isZh ? proposal?.aiNoteZh : proposal?.aiNoteEn;
  const selectedCount = selectedIds.size;
  const totalCount = proposal?.operations.length ?? 0;
  const canApply = !loading && !applying && selectedCount > 0 && Boolean(proposal);
  const hasManualTmOverrides = Object.keys(tmOverrides).length > 0;
  const hasAnyBaselineTm = Boolean(
    signals?.macroRecommendations.some((r) => r.currentTm > 0),
  );

  const modalWebShadow: ViewStyle | undefined =
    Platform.OS === 'web'
      ? ({
          boxShadow: isDark
            ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 20px 50px rgba(0,0,0,0.48)'
            : '0 20px 48px rgba(15,23,42,0.16), 0 4px 12px rgba(15,23,42,0.08)',
        } as unknown as ViewStyle)
      : undefined;

  const renderScopeButton = (opt: (typeof SCOPE_OPTIONS)[number]) => {
    const active = activeScope === opt.value;
    return (
      <Pressable
        key={opt.value}
        onPress={() => handleSelectScope(opt.value)}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        style={({ pressed }) => [
          styles.segmentButton,
          active && styles.segmentButtonActive,
          pressed && !active && styles.pressed,
        ]}
      >
        <Text
          style={[styles.segmentText, active && styles.segmentTextActive]}
          numberOfLines={1}
        >
          {isZh ? opt.labelZh : opt.labelEn}
        </Text>
      </Pressable>
    );
  };

  const renderOperationLine = (op: PlanAdjustmentOperation) => {
    if (op.kind === 'update_set') {
      const setLabel = op.setLabel || (isZh ? `第 ${op.setNumber} 组` : `Set ${op.setNumber}`);
      const beforeLoad = op.before.targetLoad;
      const afterLoad = op.after.targetLoad;
      const hasLoadDiff =
        typeof beforeLoad === 'number' &&
        typeof afterLoad === 'number' &&
        beforeLoad > 0 &&
        afterLoad > 0 &&
        Math.abs(beforeLoad - afterLoad) >= 0.05;
      const loadDeltaPct =
        hasLoadDiff && beforeLoad ? ((afterLoad - beforeLoad) / beforeLoad) * 100 : null;

      const beforeRpe = op.before.targetRpe;
      const afterRpe = op.after.targetRpe;
      const hasRpeDiff =
        typeof beforeRpe === 'number' &&
        typeof afterRpe === 'number' &&
        Math.abs(beforeRpe - afterRpe) >= 0.05;

      const diffParts: string[] = [];
      if (hasLoadDiff) {
        diffParts.push(
          `${formatKg(beforeLoad)} → ${formatKg(afterLoad)} kg${
            loadDeltaPct !== null ? ` (${formatSignedPct(loadDeltaPct)})` : ''
          }`,
        );
      }
      if (hasRpeDiff) {
        diffParts.push(`RPE ${beforeRpe.toFixed(1)} → ${afterRpe.toFixed(1)}`);
      }
      if (diffParts.length === 0) {
        diffParts.push(
          isZh ? `系数 ${Math.round(op.factor * 100)}%` : `Factor ${Math.round(op.factor * 100)}%`,
        );
      }

      return (
        <View key={op.id} style={styles.opRow}>
          <View style={styles.opMainLine}>
            <Text style={styles.opSetLabel}>{setLabel}</Text>
            <Text style={styles.opDiffValue}>{diffParts.join(' · ')}</Text>
          </View>
          <Text style={styles.opReason}>{isZh ? op.reasonZh : op.reasonEn}</Text>
        </View>
      );
    }

    if (op.kind === 'remove_set') {
      const setLabel = op.setLabel || (isZh ? `第 ${op.setNumber} 组` : `Set ${op.setNumber}`);
      return (
        <View key={op.id} style={styles.opRow}>
          <View style={styles.opMainLine}>
            <Text style={styles.opSetLabel}>{setLabel}</Text>
            <Text style={[styles.opDiffValue, { color: theme.warning }]}>
              {isZh ? '削减该组（保留顶组）' : 'Trim set (keep top set)'}
            </Text>
          </View>
          <Text style={styles.opReason}>{isZh ? op.reasonZh : op.reasonEn}</Text>
        </View>
      );
    }

    if (op.kind === 'update_week_phase') {
      return (
        <View key={op.id} style={styles.opRow}>
          <Text style={styles.opDiffValue}>
            {isZh
              ? `第 ${op.weekNumber} 周阶段：${formatPhaseLabel(op.beforePhase, true)} → ${formatPhaseLabel(op.afterPhase, true)}`
              : `Week ${op.weekNumber} phase: ${formatPhaseLabel(op.beforePhase, false)} → ${formatPhaseLabel(op.afterPhase, false)}`}
          </Text>
          <Text style={styles.opReason}>{isZh ? op.reasonZh : op.reasonEn}</Text>
        </View>
      );
    }

    if (op.kind === 'update_max') {
      const liftLabel = isZh ? LIFT_LABELS_ZH[op.liftType] : LIFT_LABELS_EN[op.liftType];
      return (
        <View key={op.id} style={styles.opRow}>
          <Text style={styles.opDiffValue}>
            {isZh
              ? `${liftLabel} TM：${formatKg(op.beforeOneRm)} → ${formatKg(op.afterOneRm)} kg (${formatSignedPct(op.deltaPct)})`
              : `${liftLabel} TM: ${formatKg(op.beforeOneRm)} → ${formatKg(op.afterOneRm)} kg (${formatSignedPct(op.deltaPct)})`}
          </Text>
          <Text style={styles.opReason}>{isZh ? op.reasonZh : op.reasonEn}</Text>
        </View>
      );
    }

    // insert_deload_week
    const loadPct = Math.round(op.loadMultiplier * 1000) / 10;
    return (
      <View key={op.id} style={styles.opRow}>
        <Text style={styles.opDiffValue}>
          {isZh
            ? `在第 ${op.insertAfterWeekNumber} 周后插入第 ${op.newWeekNumber} 周减载周（${loadPct}% 负荷，RPE ${formatSignedNumber(op.rpeDelta)}）`
            : `Insert Deload Week ${op.newWeekNumber} after Week ${op.insertAfterWeekNumber} (${loadPct}% load, RPE ${formatSignedNumber(op.rpeDelta)})`}
        </Text>
        <Text style={styles.opMetaLine}>
          {isZh
            ? `后续 ${op.shiftedWeeks.length} 周顺延 +1 周 · ${op.shiftedDays.length} 个排期训练日顺延 +7 天 · 周期总长 ${op.previousDurationWeeks} → ${op.previousDurationWeeks + 1} 周`
            : `Shift ${op.shiftedWeeks.length} week(s) +1 · Shift ${op.shiftedDays.length} scheduled day(s) +7d · Total ${op.previousDurationWeeks} → ${op.previousDurationWeeks + 1} wks`}
        </Text>
        <Text style={styles.opReason}>
          {isZh
            ? `基于第 ${op.sourceWeekNumber} 周动作结构生成，保留顶组并精简退阶容量，可随时一键撤销。`
            : `Cloned from Week ${op.sourceWeekNumber} preserving top sets while trimming back-off volume; reversible anytime.`}
        </Text>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={isZh ? '关闭弹窗' : 'Close modal'}
        />

        <View style={[styles.dialog, modalWebShadow]}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerTextWrap}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {isZh ? '动态计划校准' : 'Dynamic Plan Adjustment'}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {cycleSubtitle}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭' : 'Close'}
              style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
            >
              <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                <Path
                  d="M18 6L6 18M6 6l12 12"
                  stroke={theme.textSecondary}
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Pressable>
          </View>

          {/* Scope Segmented Control */}
          {allowScopeSwitch ? (
            <View style={styles.scopeBarWrap}>
              <View style={styles.segmentedTrack} accessibilityRole="tablist">
                {isCompactModal ? (
                  <View style={styles.segmentedGrid}>
                    <View style={styles.segmentedRow}>
                      {renderScopeButton(SCOPE_OPTIONS[0])}
                      {renderScopeButton(SCOPE_OPTIONS[1])}
                    </View>
                    <View style={styles.segmentedRow}>
                      {renderScopeButton(SCOPE_OPTIONS[2])}
                      {renderScopeButton(SCOPE_OPTIONS[3])}
                    </View>
                  </View>
                ) : (
                  <View style={styles.segmentedRow}>
                    {SCOPE_OPTIONS.map(renderScopeButton)}
                  </View>
                )}
              </View>
            </View>
          ) : null}

          {/* Main scrollable body */}
          <ScrollView
            style={styles.scrollBody}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Error banner */}
            {errorMsg ? (
              <View style={styles.errorBanner}>
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <Path
                    d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
                    stroke={theme.danger}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            ) : null}

            {/* Signal Summary Strip */}
            {signals ? (
              <View style={styles.signalStrip}>
                <View style={styles.signalBadgeRow}>
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: readiness.bg, borderColor: readiness.border },
                    ]}
                  >
                    <View style={[styles.statusDot, { backgroundColor: readiness.fg }]} />
                    <Text style={[styles.statusBadgeText, { color: readiness.fg }]}>
                      {readiness.label}
                    </Text>
                  </View>

                  {signals.hasAnyPain ? (
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor: theme.dangerSoft,
                          borderColor: theme.dangerBorder,
                        },
                      ]}
                    >
                      <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                        <Path
                          d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
                          stroke={theme.danger}
                          strokeWidth={1.75}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </Svg>
                      <Text style={[styles.statusBadgeText, { color: theme.danger }]}>
                        {isZh ? '疼痛标记 [PAIN]' : 'Pain Flag'}
                      </Text>
                    </View>
                  ) : null}

                  {signals.nutritionDeficitActive ? (
                    <View
                      style={[
                        styles.statusBadge,
                        {
                          backgroundColor: theme.warningSoft,
                          borderColor: theme.warningBorder,
                        },
                      ]}
                    >
                      <View style={[styles.statusDot, { backgroundColor: theme.warning }]} />
                      <Text style={[styles.statusBadgeText, { color: theme.warning }]}>
                        {isZh ? '热量缺口中' : 'Calorie Deficit'}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.signalMetricsRow}>
                  <View style={styles.signalMetricItem}>
                    <Text style={styles.signalMetricLabel}>
                      {isZh ? '近期完成率' : 'Completion'}
                    </Text>
                    <Text style={styles.signalMetricValue}>
                      {completionPct !== null ? `${completionPct}%` : '—'}
                    </Text>
                  </View>

                  <View style={styles.signalMetricItem}>
                    <Text style={styles.signalMetricLabel}>
                      {isZh ? 'RPE 偏差' : 'RPE Delta'}
                    </Text>
                    <Text style={styles.signalMetricValue}>
                      {rpeDelta !== null ? formatSignedNumber(rpeDelta) : '—'}
                    </Text>
                  </View>

                  <View style={styles.signalMetricItem}>
                    <Text style={styles.signalMetricLabel}>
                      {isZh ? '分析训练课' : 'Sessions'}
                    </Text>
                    <Text style={styles.signalMetricValue}>
                      {`${signals.analyzedSessionCount}`}
                    </Text>
                  </View>
                </View>

                {topReasons.length > 0 ? (
                  <View style={styles.reasonList}>
                    {topReasons.map((reason, idx) => (
                      <View key={`${idx}-${reason}`} style={styles.reasonRow}>
                        <View style={styles.reasonDot} />
                        <Text style={styles.reasonText}>{reason}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Scope-specific controls: next_week mode selector */}
            {activeScope === 'next_week' ? (
              <View style={styles.controlSection}>
                <Text style={styles.sectionLabel}>
                  {isZh ? '下周校准策略' : 'Next-Week Strategy'}
                </Text>
                <View style={styles.segmentedTrack} accessibilityRole="tablist">
                  <View style={styles.segmentedRow}>
                    {NEXT_WEEK_MODE_OPTIONS.map((opt) => {
                      const active = nextWeekMode === opt.value;
                      return (
                        <Pressable
                          key={opt.value}
                          onPress={() => handleSelectNextWeekMode(opt.value)}
                          accessibilityRole="tab"
                          accessibilityState={{ selected: active }}
                          style={({ pressed }) => [
                            styles.segmentButton,
                            active && styles.segmentButtonActive,
                            pressed && !active && styles.pressed,
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              active && styles.segmentTextActive,
                            ]}
                            numberOfLines={1}
                          >
                            {isZh ? opt.labelZh : opt.labelEn}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </View>
            ) : null}

            {/* Scope-specific controls: macro_tm Big-3 steppers */}
            {activeScope === 'macro_tm' && signals ? (
              <View style={styles.controlSection}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={styles.sectionLabel}>
                    {isZh ? '三大项训练最大值 (TM)' : 'Big-3 Training Maxes'}
                  </Text>
                  {hasManualTmOverrides ? (
                    <Pressable
                      onPress={handleResetMacroTm}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.inlineLinkBtn,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.inlineLinkText}>
                        {isZh ? '重置建议' : 'Reset'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                <View style={styles.macroList}>
                  {BIG_THREE_LIFTS.map((lift, index) => {
                    const rec = signals.macroRecommendations.find(
                      (r) => r.liftType === lift,
                    );
                    const currentTm = rec?.currentTm ?? 0;
                    const baseTarget =
                      rec && rec.shouldAdjust && rec.recommendedTm > 0
                        ? rec.recommendedTm
                        : currentTm;
                    const targetTm = tmOverrides[lift] ?? baseTarget;
                    const deltaKg =
                      currentTm > 0 ? Math.round((targetTm - currentTm) * 100) / 100 : 0;
                    const hasChange = Math.abs(deltaKg) >= 0.05;
                    const stepLabel = lift === 'bench' ? '1.25' : '2.5';
                    const canStep = currentTm > 0 && !loading;

                    return (
                      <View
                        key={lift}
                        style={[
                          styles.macroRow,
                          index > 0 && styles.rowDivider,
                        ]}
                      >
                        <View style={styles.macroInfo}>
                          <Text style={styles.macroLiftName}>
                            {isZh ? LIFT_LABELS_ZH[lift] : LIFT_LABELS_EN[lift]}
                          </Text>
                          {currentTm > 0 ? (
                            <View style={styles.macroValuesRow}>
                              <Text style={styles.macroCurrentVal}>
                                {`${formatKg(currentTm)}`}
                              </Text>
                              <Text style={styles.macroArrow}>→</Text>
                              <Text
                                style={[
                                  styles.macroTargetVal,
                                  hasChange && { color: theme.primary },
                                ]}
                              >
                                {`${formatKg(targetTm)} kg`}
                              </Text>
                              {hasChange ? (
                                <Text
                                  style={[
                                    styles.macroDeltaText,
                                    { color: deltaKg > 0 ? theme.success : theme.warning },
                                  ]}
                                >
                                  {`(${deltaKg > 0 ? '+' : ''}${formatKg(deltaKg)})`}
                                </Text>
                              ) : null}
                            </View>
                          ) : (
                            <Text style={styles.macroUnset}>
                              {isZh ? '未录入基准 1RM' : 'No baseline 1RM'}
                            </Text>
                          )}
                        </View>

                        <View style={styles.stepperGroup}>
                          <Pressable
                            onPress={() => handleStepMacroTm(lift, -1)}
                            disabled={!canStep}
                            accessibilityRole="button"
                            accessibilityLabel={`${isZh ? LIFT_LABELS_ZH[lift] : LIFT_LABELS_EN[lift]} -${stepLabel}kg`}
                            style={({ pressed }) => [
                              styles.stepperBtn,
                              !canStep && styles.stepperBtnDisabled,
                              pressed && canStep && styles.pressed,
                            ]}
                          >
                            <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                              <Path
                                d="M5 12h14"
                                stroke={canStep ? theme.textPrimary : theme.disabledText}
                                strokeWidth={1.75}
                                strokeLinecap="round"
                              />
                            </Svg>
                          </Pressable>
                          <Pressable
                            onPress={() => handleStepMacroTm(lift, 1)}
                            disabled={!canStep}
                            accessibilityRole="button"
                            accessibilityLabel={`${isZh ? LIFT_LABELS_ZH[lift] : LIFT_LABELS_EN[lift]} +${stepLabel}kg`}
                            style={({ pressed }) => [
                              styles.stepperBtn,
                              !canStep && styles.stepperBtnDisabled,
                              pressed && canStep && styles.pressed,
                            ]}
                          >
                            <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                              <Path
                                d="M12 5v14M5 12h14"
                                stroke={canStep ? theme.textPrimary : theme.disabledText}
                                strokeWidth={1.75}
                                strokeLinecap="round"
                              />
                            </Svg>
                          </Pressable>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* AI Coach refinement action for intra_week & next_week */}
            {canUseAi ? (
              <View style={styles.aiSection}>
                <Pressable
                  onPress={() => void handleEnhanceWithAi()}
                  disabled={aiEnhancing}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.aiButton,
                    aiEnhancing && styles.aiButtonDisabled,
                    pressed && !aiEnhancing && styles.pressed,
                  ]}
                >
                  {aiEnhancing ? (
                    <ActivityIndicator size="small" color={theme.primary} />
                  ) : (
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3z"
                        stroke={theme.primary}
                        strokeWidth={1.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                  )}
                  <Text style={styles.aiButtonText}>
                    {aiEnhancing
                      ? isZh
                        ? 'AI 教练分析中…'
                        : 'Refining with AI Coach…'
                      : isZh
                        ? 'AI 教练深度微调'
                        : 'Refine with AI Coach'}
                  </Text>
                </Pressable>

                {aiNote ? (
                  <View style={styles.aiNoteBox}>
                    <Text style={styles.aiNoteText}>{aiNote}</Text>
                  </View>
                ) : null}
              </View>
            ) : aiNote ? (
              <View style={styles.aiNoteBox}>
                <Text style={styles.aiNoteText}>{aiNote}</Text>
              </View>
            ) : null}

            {/* Loading state */}
            {loading ? (
              <View style={styles.loadingBlock}>
                <ActivityIndicator color={theme.primary} />
                <Text style={styles.loadingText}>
                  {isZh ? '正在评估近期训练信号与后续计划…' : 'Evaluating training signals & upcoming sets…'}
                </Text>
              </View>
            ) : proposal ? (
              /* Diff Preview Section */
              <View style={styles.diffSection}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={styles.sectionLabel}>
                    {isZh
                      ? `变更预览（已选 ${selectedCount}/${totalCount} 项）`
                      : `Change Preview (${selectedCount}/${totalCount} selected)`}
                  </Text>
                  {groups.length > 0 ? (
                    <Pressable
                      onPress={handleToggleAll}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.inlineLinkBtn,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.inlineLinkText}>
                        {selectedCount === totalCount
                          ? isZh
                            ? '取消全选'
                            : 'Clear All'
                          : isZh
                            ? '全选'
                            : 'Select All'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                {groups.length === 0 ? (
                  <View style={styles.emptyBox}>
                    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M20 6L9 17l-5-5"
                        stroke={theme.success}
                        strokeWidth={1.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                    <Text style={styles.emptyTitle}>
                      {isZh ? proposal.summaryZh : proposal.summaryEn}
                    </Text>
                    <Text style={styles.emptyHint}>
                      {activeScope === 'macro_tm'
                        ? hasAnyBaselineTm
                          ? isZh
                            ? '可使用上方 +/- 步进按钮微调三大项 TM，实时预览后续训练周负荷变化。'
                            : 'Use the +/- steppers above to test Big-3 TM adjustments and preview recalculated sets.'
                          : isZh
                            ? '请先在设置页录入三大项 1RM 基准值，即可在此微调并重算后续训练周重量。'
                            : 'Record Big-3 1RM baselines in Settings first to adjust TMs and recalculate future weeks.'
                        : isZh
                          ? '当前周期执行平稳，无需额外干预；你也可以切换上方范围或下周策略查看其他选项。'
                          : 'Your current plan is on track. Switch scope or strategy above to explore other options.'}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.groupList}>
                    {groups.map((group) => {
                      const selectedInGroup = group.operations.filter((op) =>
                        selectedIds.has(op.id),
                      ).length;
                      const isChecked = selectedInGroup === group.operations.length;

                      return (
                        <View key={group.groupKey} style={styles.groupBlock}>
                          <Pressable
                            onPress={() => toggleGroupSelection(group)}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: isChecked }}
                            style={({ pressed }) => [
                              styles.groupHeader,
                              pressed && styles.pressed,
                            ]}
                          >
                            <View style={styles.checkboxWrap}>
                              <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
                                <Rect
                                  x={3}
                                  y={3}
                                  width={18}
                                  height={18}
                                  rx={4}
                                  fill={isChecked ? theme.primary : 'transparent'}
                                  stroke={isChecked ? theme.primary : theme.borderStrong}
                                  strokeWidth={1.75}
                                />
                                {isChecked ? (
                                  <Path
                                    d="M8 12.5l2.5 2.5L16.5 9"
                                    stroke={theme.primaryText}
                                    strokeWidth={2}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                ) : null}
                              </Svg>
                            </View>

                            <View style={styles.groupTitleWrap}>
                              <Text style={styles.groupTitle} numberOfLines={2}>
                                {group.title}
                              </Text>
                              {group.subtitle ? (
                                <Text style={styles.groupSubtitle} numberOfLines={1}>
                                  {group.subtitle}
                                </Text>
                              ) : null}
                            </View>

                            <Text style={styles.groupCount}>
                              {isZh
                                ? `${selectedInGroup}/${group.operations.length}`
                                : `${selectedInGroup}/${group.operations.length}`}
                            </Text>
                          </Pressable>

                          <View style={styles.opList}>
                            {group.operations.map((op, opIdx) => (
                              <View
                                key={op.id}
                                style={[
                                  styles.opItemWrap,
                                  opIdx > 0 && styles.rowDivider,
                                  !selectedIds.has(op.id) && styles.opItemUnselected,
                                ]}
                              >
                                {renderOperationLine(op)}
                              </View>
                            ))}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}

            {/* Recent Applied Rollback Strip */}
            {latestApplied ? (
              <View style={styles.rollbackStrip}>
                <View style={styles.rollbackInfo}>
                  <View style={styles.rollbackHeaderRow}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M3 7v6h6M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6.36 2.64L3 13"
                        stroke={theme.textSecondary}
                        strokeWidth={1.75}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                    <Text style={styles.rollbackTitle}>
                      {isZh ? '最近已应用调整' : 'Last Applied Adjustment'}
                    </Text>
                  </View>
                  <Text style={styles.rollbackSummary} numberOfLines={2}>
                    {latestApplied.summaryText}
                  </Text>
                </View>

                <Pressable
                  onPress={handleRollback}
                  disabled={rollingBack}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.rollbackButton,
                    rollingBack && styles.buttonDisabled,
                    pressed && !rollingBack && styles.pressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.rollbackButtonText,
                      rollingBack && styles.buttonTextDisabled,
                    ]}
                  >
                    {rollingBack
                      ? isZh
                        ? '撤销中…'
                        : 'Undoing…'
                      : isZh
                        ? '撤销上次调整'
                        : 'Undo last adjustment'}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </ScrollView>

          {/* Sticky Footer */}
          <View style={styles.footer}>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.cancelButton,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.cancelButtonText}>
                {isZh ? '取消' : 'Cancel'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void handleApply()}
              disabled={!canApply}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.applyButton,
                !canApply && styles.applyButtonDisabled,
                pressed && canApply && styles.pressed,
              ]}
            >
              {applying ? (
                <ActivityIndicator size="small" color={theme.primaryText} />
              ) : (
                <Text
                  style={[
                    styles.applyButtonText,
                    !canApply && styles.applyButtonTextDisabled,
                  ]}
                  numberOfLines={1}
                >
                  {isZh
                    ? `应用调整 (${selectedCount} 项)`
                    : `Apply Adjustments (${selectedCount})`}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default PlanAdjustmentModal;

const createStyles = (theme: ColorPalette, isDark: boolean) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: theme.overlay,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.md,
    },
    dialog: {
      width: '100%',
      maxWidth: 680,
      maxHeight: '88%',
      backgroundColor: theme.surface,
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    headerTextWrap: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    headerTitle: {
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    headerSubtitle: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    closeButton: {
      width: TOUCH_MIN_HEIGHT,
      height: TOUCH_MIN_HEIGHT,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceSecondary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      flexShrink: 0,
    },
    scopeBarWrap: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
    },
    segmentedTrack: {
      backgroundColor: isDark ? theme.backgroundElevated : theme.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      padding: spacing.xs,
    },
    segmentedGrid: {
      gap: spacing.xs,
    },
    segmentedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    segmentButton: {
      flex: 1,
      minWidth: 0,
      minHeight: TOUCH_MIN_HEIGHT,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    segmentButtonActive: {
      backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
      borderColor: isDark ? theme.borderStrong : theme.border,
    },
    segmentText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    segmentTextActive: {
      fontWeight: '600',
      color: theme.textPrimary,
    },
    scrollBody: {
      flexShrink: 1,
    },
    scrollContent: {
      padding: spacing.lg,
      gap: spacing.lg,
    },
    errorBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
    },
    errorText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.danger,
    },
    signalStrip: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.md,
    },
    signalBadgeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
    },
    statusDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    statusBadgeText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
    },
    signalMetricsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.lg,
    },
    signalMetricItem: {
      gap: spacing.xs,
      minWidth: 72,
    },
    signalMetricLabel: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    signalMetricValue: {
      fontSize: 16,
      lineHeight: 22,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    reasonList: {
      gap: spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.sm,
    },
    reasonRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    reasonDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
      backgroundColor: theme.textTertiary,
      marginTop: 7,
      flexShrink: 0,
    },
    reasonText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    controlSection: {
      gap: spacing.sm,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    sectionLabel: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    inlineLinkBtn: {
      minHeight: TOUCH_MIN_HEIGHT,
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
    },
    inlineLinkText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.primary,
    },
    macroList: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
    },
    macroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.md,
    },
    rowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    macroInfo: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    macroLiftName: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    macroValuesRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs,
    },
    macroCurrentVal: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    macroArrow: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    macroTargetVal: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroDeltaText: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    macroUnset: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    stepperGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexShrink: 0,
    },
    stepperBtn: {
      minWidth: TOUCH_MIN_HEIGHT,
      minHeight: TOUCH_MIN_HEIGHT,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepperBtnDisabled: {
      backgroundColor: theme.disabledBg,
      borderColor: theme.disabledBorder,
    },
    aiSection: {
      gap: spacing.sm,
    },
    aiButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      minHeight: TOUCH_MIN_HEIGHT,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: spacing.lg,
    },
    aiButtonDisabled: {
      opacity: 0.72,
    },
    aiButtonText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    aiNoteBox: {
      backgroundColor: theme.coachSoft,
      borderRadius: radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.coachBorder,
      padding: spacing.md,
    },
    aiNoteText: {
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    loadingBlock: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.xl,
      gap: spacing.sm,
    },
    loadingText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    diffSection: {
      gap: spacing.sm,
    },
    emptyBox: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      alignItems: 'center',
      gap: spacing.sm,
    },
    emptyTitle: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: theme.textPrimary,
      textAlign: 'center',
    },
    emptyHint: {
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.textSecondary,
      textAlign: 'center',
    },
    groupList: {
      gap: spacing.md,
    },
    groupBlock: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      overflow: 'hidden',
    },
    groupHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: TOUCH_MIN_HEIGHT,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    checkboxWrap: {
      width: 24,
      height: 24,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    groupTitleWrap: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    groupTitle: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    groupSubtitle: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    groupCount: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    opList: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingHorizontal: spacing.md,
    },
    opItemWrap: {
      paddingVertical: spacing.sm,
    },
    opItemUnselected: {
      opacity: 0.45,
    },
    opRow: {
      gap: spacing.xs,
    },
    opMainLine: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    opSetLabel: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    opDiffValue: {
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    opMetaLine: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '500',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    opReason: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    rollbackStrip: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.md,
    },
    rollbackInfo: {
      gap: spacing.xs,
    },
    rollbackHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    rollbackTitle: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    rollbackSummary: {
      fontSize: 12,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    rollbackButton: {
      minHeight: TOUCH_MIN_HEIGHT,
      borderRadius: radius.md,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    rollbackButtonText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    buttonDisabled: {
      backgroundColor: theme.disabledBg,
      borderColor: theme.disabledBorder,
    },
    buttonTextDisabled: {
      color: theme.disabledText,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.lg,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      backgroundColor: theme.surface,
    },
    cancelButton: {
      minHeight: TOUCH_MIN_HEIGHT,
      minWidth: 88,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    cancelButtonText: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    applyButton: {
      flex: 1,
      minHeight: TOUCH_MIN_HEIGHT,
      borderRadius: radius.md,
      backgroundColor: theme.primary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    applyButtonDisabled: {
      backgroundColor: theme.disabledBg,
      borderColor: theme.disabledBorder,
    },
    applyButtonText: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.primaryText,
      fontVariant: ['tabular-nums'],
    },
    applyButtonTextDisabled: {
      color: theme.disabledText,
    },
    pressed: {
      opacity: 0.82,
    },
  });
