import type { ChatMessage } from '../services/gemini';
import { escapePromptData, JSON_ONLY_RULE_ZH } from './_shared';

export interface FatigueAdjustmentPreviewSet {
  plannedSetId: string;
  weekNumber?: number;
  weekPhase?: string;
  dayNumber?: number;
  scheduledDate?: string;
  exerciseName?: string;
  liftFamily?: string;
  role?: string;
  setLabel?: string;
  targetReps?: number;
  targetRepRange?: string;
  targetLoad?: number;
  targetRpe?: number;
  targetPercent?: number;
}

export interface FatigueAdjustmentPromptInput {
  programId?: string;
  templateKey?: string;
  strategy?: string;
  adjustmentWindow?: {
    startDate?: string;
    endDate?: string;
    startWeek?: number;
    weeksToAdjust?: number;
  };
  userMaxes?: {
    squat?: number;
    bench?: number;
    deadlift?: number;
  };
  fatigueSignals?: {
    recentCompletionRate?: number;
    recentRpeDeviation?: number;
    lastDeloadWeeksAgo?: number;
    avgRpe?: number;
    painNotes?: string;
  };
  plannedSetsPreview?: FatigueAdjustmentPreviewSet[];
  previewSets?: FatigueAdjustmentPreviewSet[];
}

const SYSTEM_PROMPT = `你是精通力量训练运动科学的教练与程序设计专家，负责基于疲劳信号对训练计划做「反应性减量（reactive deload）」与「微调（micro-adjustment）」。

输出要求：
- ${JSON_ONLY_RULE_ZH}
- 严格符合以下结构：
{
  "adjustments": [
    {
      "plannedSetId": "string",
      "action": "adjust_load | adjust_rpe | reduce_sets | no_change",
      "loadMultiplier": 0.95,
      "rpeDelta": -0.5,
      "removeSet": false,
      "reason": "简短中文原因"
    }
  ],
  "summary": {
    "overallReadiness": "normal | fatigued | fresh",
    "mainReason": "简短总结",
    "setsAdjusted": 0,
    "averageAdjustment": 0
  }
}
- adjustments 必须覆盖输入中每个 plannedSetId 且只出现一次；reason ≤ 20 字。
- 语义：adjust_load 用 loadMultiplier（1.0=不变）；adjust_rpe 仅调 rpeDelta；reduce_sets 设 removeSet=true、loadMultiplier=1.0；no_change 设 loadMultiplier=1.0、rpeDelta=0、removeSet=false。

规则：
1. 减量/峰值/测试周（deload/peak/test）：严禁加重（loadMultiplier <= 1.0）。
2. 疲劳信号（完成率低、RPE 偏差/均值偏高）或疼痛记录：优先删减各动作尾部工作组 30%–50%（reduce_sets/removeSet=true），配合保守降重（0.85–0.95），每动作至少保留 1 个工作组；疼痛指向部位优先减组降重。
3. normal 状态微调：loadMultiplier ∈ [0.90, 1.05]，rpeDelta ∈ [-0.5, +0.5]。
4. 辅助动作（role="accessory"）：默认 no_change；仅疲劳或伤病明确需要时调整，且 reason 中需说明辅助/伤病/疲劳原因（英文可写 accessory/pain）。
5. 纯 RPE 组（无 targetLoad）：只允许 adjust_rpe 或 reduce_sets；热身/空杆组不加重。
6. fresh 且非减量周：主项可小幅上调，loadMultiplier <= 1.05。
7. summary.setsAdjusted = action != "no_change" 的组数；summary.averageAdjustment = (loadMultiplier - 1.0) 的平均值。`;

const formatWeight = (targetLoad?: number, targetPercent?: number): string => {
  const parts: string[] = [];
  if (targetLoad != null) parts.push(`${targetLoad}kg`);
  if (targetPercent != null) parts.push(`${targetPercent}%1RM`);
  return parts.length > 0 ? parts.join(' ') : '无目标重量(RPE-only)';
};

const formatReps = (targetReps?: number, targetRepRange?: string): string => {
  if (targetReps != null) return `${targetReps}`;
  if (targetRepRange) return targetRepRange;
  return '?';
};

const formatSetLine = (
  set: FatigueAdjustmentPreviewSet,
  index: number,
): string => {
  const week = set.weekNumber != null ? `W${set.weekNumber}` : 'W?';
  const phase = set.weekPhase ? ` ${set.weekPhase}` : '';
  const day = set.dayNumber != null ? ` D${set.dayNumber}` : '';
  const date = set.scheduledDate ? ` ${set.scheduledDate}` : '';
  const name = escapePromptData(set.exerciseName ?? '未知动作', 120);
  const taxonomy = [set.liftFamily, set.role].filter(Boolean).map((v) => escapePromptData(String(v), 40)).join('/') || 'unknown';
  const label = set.setLabel ? ` ${escapePromptData(set.setLabel, 64)}` : '';
  const rpe = set.targetRpe != null ? ` @ RPE ${set.targetRpe}` : '';
  const load = formatWeight(set.targetLoad, set.targetPercent);
  const reps = formatReps(set.targetReps, set.targetRepRange ? escapePromptData(set.targetRepRange, 32) : undefined);
  return `${index + 1}. id=${escapePromptData(set.plannedSetId, 128)} | ${week}${phase}${day}${date} | ${name} [${taxonomy}]${label} | ${load} x ${reps}${rpe}`;
};

export const buildFatigueAdjustmentPrompt = (
  input: FatigueAdjustmentPromptInput,
): ChatMessage[] => {
  const sections: string[] = [];

  sections.push('请根据以下上下文对预览组做疲劳微调，并严格按系统要求只输出 JSON。');

  if (input.strategy) {
    sections.push(`[策略]\n${escapePromptData(input.strategy, 120)}`);
  }

  const windowLines: string[] = [];
  const window = input.adjustmentWindow;
  if (window) {
    if (window.startDate) windowLines.push(`起始日期: ${window.startDate}`);
    if (window.endDate) windowLines.push(`结束日期: ${window.endDate}`);
    if (window.startWeek != null) windowLines.push(`起始周: 第${window.startWeek}周`);
    if (window.weeksToAdjust != null) windowLines.push(`调整周数: ${window.weeksToAdjust}`);
  }
  if (windowLines.length > 0) {
    sections.push(`[调整窗口]\n${windowLines.join('\n')}`);
  }

  const maxes = input.userMaxes;
  if (maxes && (maxes.squat != null || maxes.bench != null || maxes.deadlift != null)) {
    const lines: string[] = [];
    if (maxes.squat != null) lines.push(`深蹲(squat): ${maxes.squat}kg`);
    if (maxes.bench != null) lines.push(`卧推(bench): ${maxes.bench}kg`);
    if (maxes.deadlift != null) lines.push(`硬拉(deadlift): ${maxes.deadlift}kg`);
    sections.push(`[用户极限重量]\n${lines.join('\n')}`);
  }

  const signals = input.fatigueSignals;
  if (signals) {
    const lines: string[] = [];
    if (signals.recentCompletionRate != null) {
      lines.push(`近期完成率: ${signals.recentCompletionRate}`);
    }
    if (signals.recentRpeDeviation != null) {
      const dev = signals.recentRpeDeviation;
      lines.push(`近期RPE偏差: ${dev > 0 ? '+' : ''}${dev}`);
    }
    if (signals.lastDeloadWeeksAgo != null) {
      lines.push(`距上次减量周数: ${signals.lastDeloadWeeksAgo}`);
    }
    if (signals.avgRpe != null) {
      lines.push(`平均RPE: ${signals.avgRpe}`);
    }
    if (signals.painNotes) {
      lines.push(`疼痛/不适记录: ${escapePromptData(signals.painNotes, 500)}`);
    }
    if (lines.length > 0) {
      sections.push(`[疲劳信号]\n${lines.join('\n')}`);
    }
  }

  const sets =
    (input.plannedSetsPreview && input.plannedSetsPreview.length > 0
      ? input.plannedSetsPreview
      : undefined) ??
    input.previewSets ??
    [];
  const setLines = sets.map((set, index) => formatSetLine(set, index));
  sections.push(`[待调整组] (共 ${sets.length} 组)\n${setLines.join('\n')}`);

  sections.push(
    '请为上述每个 plannedSetId 输出对应 adjustment，并给出 summary。只输出 JSON，不要任何多余文字。',
  );

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: sections.join('\n\n') },
  ];
};
