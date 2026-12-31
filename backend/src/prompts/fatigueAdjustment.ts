import type { ChatMessage } from '../services/gemini';
import { escapePromptData } from './escapePromptData';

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

const SYSTEM_PROMPT = `你是一位精通力量训练运动科学的教练与程序设计专家，负责基于疲劳信号对训练计划做「反应性减量（reactive deload）」与「微调（micro-adjustment）」。

输出要求（必须严格遵守）：
- 只输出严格合法的 JSON，禁止任何 Markdown 代码块（\`\`\`）、解释性文字或前后缀内容。
- 必须严格符合以下结构：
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
- adjustments 必须覆盖输入中的每一个 plannedSetId，且每个 plannedSetId 只出现一次。
- reason 使用简短中文（20 字以内）。

动作语义：
- adjust_load：调整重量，用 loadMultiplier 表示倍率（1.0 表示不变）。
- adjust_rpe：仅调整目标 RPE，用 rpeDelta 表示（如 -0.5）。
- reduce_sets：删除该组，removeSet 设为 true，loadMultiplier 置为 1.0。
- no_change：不调整，loadMultiplier = 1.0，rpeDelta = 0，removeSet = false。

训练科学规则：
1. 减量周 / 峰值周 / 测试周（deload / peak / test）：绝不允许加重，loadMultiplier 必须 <= 1.0。
2. 当存在疲劳信号（近期完成率低、RPE 偏差大、平均 RPE 偏高）或疼痛记录时：
   - 优先减少训练量：对每个动作的尾部工作组（trailing working sets）中 30%–50% 的组使用 action = "reduce_sets"、removeSet = true；
   - 同时配合保守降重：loadMultiplier 落在 0.85–0.95；
   - 每个动作至少保留 1 个工作组，不可全部删除；
   - 若疼痛记录指向某个动作或力系（liftFamily），优先减少该动作的组数并降重。
3. 状态正常（normal）时的微调：loadMultiplier 必须落在 0.90–1.05，rpeDelta 必须落在 -0.5 到 +0.5 之间。
4. 辅助动作（role = "accessory"）：默认 no_change；只有疲劳或伤病明确需要调整时才修改，且此时 reason 中必须包含英文单词 "accessory"。
5. 纯 RPE 组（没有 targetLoad）：不得调整重量，只能调整 RPE（adjust_rpe），或在确有必要时 reduce_sets。
6. 热身组 / 空杆组不做加重调整。
7. 状态良好（fresh）且非减量周时，可对主项小幅上调，但 loadMultiplier 不得超过 1.05。
8. summary.setsAdjusted 为实际发生调整（action != "no_change"）的组数；summary.averageAdjustment 为各组 loadMultiplier 相对 1.0 的平均差值（如 -0.05 表示平均降重 5%）。`;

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
