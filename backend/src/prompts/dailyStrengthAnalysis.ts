import type { ChatMessage } from '../services/gemini';
import { escapePromptData } from './escapePromptData';

type TrainingGoal = 'hypertrophy' | 'strength' | 'powerbuilding' | 'fat_loss_maintenance' | 'technique' | 'recovery' | 'unknown';

export interface DailyStrengthAnalysisData {
  session: {
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    perceivedGoal?: TrainingGoal;
    notes?: string;
    currentPhase?: string;
    weekNumber?: number;
  };
  exercises: Array<{
    nameEn: string;
    nameZh: string;
    category?: string;
    liftFamily?: string;
    role: string;
    muscleGroups?: string[];
    sets: Array<{
      setNumber: number;
      plannedWeight?: number;
      actualWeight?: number;
      plannedReps?: number;
      actualReps?: number;
      plannedRpe?: number;
      actualRpe?: number;
      rir?: number;
      completed: boolean;
      isWarmup?: boolean;
      notes?: string;
    }>;
  }>;
  history?: Array<{
    date: string;
    exerciseNameEn: string;
    exerciseNameZh: string;
    topWeight?: number;
    topReps?: number;
    avgRpe?: number;
    setsCompleted?: number;
    setsTotal?: number;
    notes?: string;
  }>;
  recovery?: {
    sleepQuality?: string;
    soreness?: string;
    stress?: string;
    painNotes?: string;
  };
  formAnalyses?: Array<{
    exerciseNameEn: string;
    exerciseNameZh: string;
    liftFamily: string;
    setNumber?: number | null;
    weightKg?: number | null;
    repCount: number;
    velocityLossPct?: number | null;
    firstRepMcvMs?: number | null;
    lastRepMcvMs?: number | null;
    suggestedRpe?: number | null;
    actualRpeAtSave?: number | null;
    depthPassRate?: number | null;
    avgTorsoLeanDeg?: number | null;
    flagSummary?: Record<string, number>;
  }>;
  recentNutrition?: {
    todayDayType?: string;
    todayCalories?: number;
    todayCalorieTarget?: number;
    todayProtein?: number;
    todayProteinTarget?: number;
    todayCarbs?: number;
    todayCarbTarget?: number;
    todayFat?: number;
    todayFatTarget?: number;
    todayFatFloor?: number;
    avg3dCalorieDelta?: number;
    lowFatDaysLast3?: number;
    recentTags?: string[];
  };
}

const formatNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '?';
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
};

const formatDelta = (value: number, unit = ''): string => {
  if (!Number.isFinite(value)) return '?';
  const rounded = Number(value.toFixed(1));
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${formatNumber(rounded)}${unit}`;
};

const formatSet = (set: DailyStrengthAnalysisData['exercises'][number]['sets'][number]): string => {
  const planned = [
    typeof set.plannedWeight === 'number' ? `${formatNumber(set.plannedWeight)}kg` : '?kg',
    typeof set.plannedReps === 'number' ? `${set.plannedReps}次` : '?次',
    typeof set.plannedRpe === 'number' ? `RPE${formatNumber(set.plannedRpe)}` : 'RPE?',
  ].join(' × ');
  const actual = [
    typeof set.actualWeight === 'number' ? `${formatNumber(set.actualWeight)}kg` : '?kg',
    typeof set.actualReps === 'number' ? `${set.actualReps}次` : '?次',
    typeof set.actualRpe === 'number' ? `RPE${formatNumber(set.actualRpe)}` : 'RPE?',
    typeof set.rir === 'number' ? `RIR${formatNumber(set.rir)}` : 'RIR?',
  ].join(' × ');
  return `第${set.setNumber}组${set.isWarmup ? '[热身]' : ''}: 计划 ${planned} | 实际 ${actual} | ${set.completed ? '完成' : '未完成'}${set.notes ? ` | 备注: ${set.notes}` : ''}`;
};

export const formatFormAnalysesSection = (
  formAnalyses?: DailyStrengthAnalysisData['formAnalyses'],
): string => {
  if (!formAnalyses || formAnalyses.length === 0) return '';

  return formAnalyses
    .map((item) => {
      const zh = item.exerciseNameZh?.trim();
      const en = item.exerciseNameEn?.trim();
      const name = zh && en && zh !== en ? `${zh} (${en})` : zh || en || '未知动作';
      const setLabel = typeof item.setNumber === 'number' ? ` 第${item.setNumber}组` : '';
      const load = `${typeof item.weightKg === 'number' ? `${formatNumber(item.weightKg)}kg` : '?kg'}×${item.repCount}次`;
      const parts: string[] = [`${name}${setLabel}: ${load}`];

      const firstMcv = item.firstRepMcvMs;
      const lastMcv = item.lastRepMcvMs;
      if (typeof firstMcv === 'number' && typeof lastMcv === 'number') {
        parts.push(`首/末次MCV ${formatNumber(firstMcv)}/${formatNumber(lastMcv)}m/s`);
      } else if (typeof firstMcv === 'number') {
        parts.push(`首次MCV ${formatNumber(firstMcv)}m/s`);
      } else if (typeof lastMcv === 'number') {
        parts.push(`末次MCV ${formatNumber(lastMcv)}m/s`);
      }

      if (typeof item.velocityLossPct === 'number') {
        parts.push(`VL ${formatNumber(item.velocityLossPct)}%`);
      }

      if (typeof item.suggestedRpe === 'number' && typeof item.actualRpeAtSave === 'number') {
        parts.push(`建议RPE${formatNumber(item.suggestedRpe)} vs 实际RPE${formatNumber(item.actualRpeAtSave)}`);
      } else if (typeof item.suggestedRpe === 'number') {
        parts.push(`建议RPE${formatNumber(item.suggestedRpe)}`);
      } else if (typeof item.actualRpeAtSave === 'number') {
        parts.push(`实际RPE${formatNumber(item.actualRpeAtSave)}`);
      }

      if (typeof item.depthPassRate === 'number') {
        const depthPct = item.depthPassRate <= 1 ? item.depthPassRate * 100 : item.depthPassRate;
        parts.push(`深度达标率${Math.round(depthPct)}%`);
      }

      if (typeof item.avgTorsoLeanDeg === 'number') {
        parts.push(`前倾角${formatNumber(item.avgTorsoLeanDeg)}°`);
      }

      if (item.flagSummary) {
        const flags = Object.entries(item.flagSummary)
          .filter(([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0)
          .map(([key, count]) => `${key}×${count}`);
        if (flags.length > 0) {
          parts.push(`flags ${flags.join(', ')}`);
        }
      }

      return parts.join(' | ');
    })
    .join('\n');
};

const buildMacroLine = (
  label: string,
  actual?: number,
  target?: number,
  unit = 'g',
): string | null => {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) return null;
  const parts: string[] = [`摄入 ${formatNumber(actual)}${unit}`];
  if (typeof target === 'number' && Number.isFinite(target)) {
    parts.push(`目标 ${formatNumber(target)}${unit}`);
    parts.push(`偏差 ${formatDelta(actual - target, unit)}`);
  } else {
    parts.push('目标未提供');
  }
  return `- ${label}：${parts.join('，')}`;
};

export const formatRecentNutritionSection = (
  nutrition?: DailyStrengthAnalysisData['recentNutrition'],
): string => {
  if (!nutrition) return '';

  const lines: string[] = [];

  const dayType = nutrition.todayDayType?.trim();
  if (dayType) {
    lines.push(`- 今日日型：${dayType}`);
  }

  if (typeof nutrition.todayCalories === 'number' && Number.isFinite(nutrition.todayCalories)) {
    const parts: string[] = [`摄入 ${formatNumber(nutrition.todayCalories)} kcal`];
    if (typeof nutrition.todayCalorieTarget === 'number' && Number.isFinite(nutrition.todayCalorieTarget)) {
      parts.push(`目标 ${formatNumber(nutrition.todayCalorieTarget)} kcal`);
      const delta = nutrition.todayCalories - nutrition.todayCalorieTarget;
      parts.push(`偏差 ${formatDelta(delta, ' kcal')}`);
      if (nutrition.todayCalorieTarget > 0) {
        const pct = Math.round((delta / nutrition.todayCalorieTarget) * 100);
        parts.push(`${formatDelta(pct, '%')}`);
      }
    } else {
      parts.push('目标未提供');
    }
    lines.push(`- 热量：${parts.join('，')}`);
  }

  const proteinLine = buildMacroLine('蛋白', nutrition.todayProtein, nutrition.todayProteinTarget);
  if (proteinLine) lines.push(proteinLine);

  const carbsLine = buildMacroLine('碳水', nutrition.todayCarbs, nutrition.todayCarbTarget);
  if (carbsLine) lines.push(carbsLine);

  const fatParts: string[] = [];
  if (typeof nutrition.todayFat === 'number' && Number.isFinite(nutrition.todayFat)) {
    fatParts.push(`摄入 ${formatNumber(nutrition.todayFat)}g`);
    if (typeof nutrition.todayFatTarget === 'number' && Number.isFinite(nutrition.todayFatTarget)) {
      fatParts.push(`目标 ${formatNumber(nutrition.todayFatTarget)}g`);
      fatParts.push(`偏差 ${formatDelta(nutrition.todayFat - nutrition.todayFatTarget, 'g')}`);
    } else {
      fatParts.push('目标未提供');
    }
  }
  if (typeof nutrition.todayFatFloor === 'number' && Number.isFinite(nutrition.todayFatFloor)) {
    fatParts.push(`生理底线 ${formatNumber(nutrition.todayFatFloor)}g`);
    if (typeof nutrition.todayFat === 'number' && Number.isFinite(nutrition.todayFat)) {
      fatParts.push(nutrition.todayFat < nutrition.todayFatFloor ? '低于底线' : '高于底线');
    }
  }
  if (fatParts.length > 0) {
    lines.push(`- 脂肪：${fatParts.join('，')}`);
  }

  if (typeof nutrition.avg3dCalorieDelta === 'number' && Number.isFinite(nutrition.avg3dCalorieDelta)) {
    lines.push(`- 近 3 日均热量偏差：${formatDelta(nutrition.avg3dCalorieDelta, ' kcal')}/日`);
  }

  if (typeof nutrition.lowFatDaysLast3 === 'number' && Number.isFinite(nutrition.lowFatDaysLast3)) {
    lines.push(`- 近 3 日脂肪低于底线天数：${formatNumber(nutrition.lowFatDaysLast3)} 天`);
  }

  const tags = (nutrition.recentTags || [])
    .map((tag) => (typeof tag === 'string' ? escapePromptData(tag, 50) : ''))
    .filter((tag) => tag.length > 0);
  if (tags.length > 0) {
    lines.push(`- 外食/饮酒标签：${tags.join('、')}`);
  }

  if (lines.length === 0) return '';

  return `[近期营养与能量状态]\n${lines.join('\n')}`;
};

export const buildDailyStrengthAnalysisPrompt = (data: DailyStrengthAnalysisData): ChatMessage[] => {
  const currentPhase = data.session.currentPhase ? escapePromptData(data.session.currentPhase, 40) || '未提供' : '未提供';
  const weekNumber = typeof data.session.weekNumber === 'number' ? `第${data.session.weekNumber}周` : '未提供';

  const sessionInfo = [
    `- 训练时长：${Math.round(data.session.durationSeconds / 60)} 分钟`,
    `- 总容量：${Math.round(data.session.totalVolume)} kg`,
    `- 完成率：${Math.round(data.session.completionRate * 100)}%`,
    `- 当前周期阶段：${currentPhase}`,
    `- 训练周次：${weekNumber}`,
    data.session.perceivedGoal
      ? `- 用户/系统标记目标：${data.session.perceivedGoal}`
      : '- 用户未明确标记训练目标，请结合周期阶段、动作结构、强度和容量识别目标',
    ...(data.session.notes ? [`- 训练备注：${escapePromptData(data.session.notes, 2000)}`] : []),
  ].join('\n');

  const exerciseSection = data.exercises
    .map((exercise) => {
      const header = `${escapePromptData(exercise.nameZh, 120)} (${escapePromptData(exercise.nameEn, 120)}) [role=${escapePromptData(exercise.role, 40)}${exercise.liftFamily ? `, family=${escapePromptData(exercise.liftFamily, 40)}` : ''}${exercise.category ? `, category=${escapePromptData(exercise.category, 40)}` : ''}]`;
      const muscleGroups = `目标肌群：${exercise.muscleGroups?.map((m) => escapePromptData(m, 60)).join('、') || '未知'}`;
      return `${header}\n${muscleGroups}\n${exercise.sets.map(formatSet).join('\n')}`;
    })
    .join('\n\n');

  const historySection = data.history && data.history.length > 0
    ? data.history
        .map((item) => `${escapePromptData(item.date, 30)} ${escapePromptData(item.exerciseNameZh, 120)} (${escapePromptData(item.exerciseNameEn, 120)})：最高 ${item.topWeight ?? '?'}kg × ${item.topReps ?? '?'}次，平均RPE ${item.avgRpe ?? '?'}，完成 ${item.setsCompleted ?? '?'}/${item.setsTotal ?? '?'}${item.notes ? `，备注：${escapePromptData(item.notes, 500)}` : ''}`)
        .join('\n')
    : '暂无历史训练数据，请使用通用力量训练原则做保守判断。';

  const formAnalysesSection = formatFormAnalysesSection(data.formAnalyses);

  const recoverySection = data.recovery
    ? `睡眠：${data.recovery.sleepQuality ? escapePromptData(data.recovery.sleepQuality, 120) : '未知'}；酸痛：${data.recovery.soreness ? escapePromptData(data.recovery.soreness, 120) : '未知'}；压力：${data.recovery.stress ? escapePromptData(data.recovery.stress, 120) : '未知'}；疼痛/不适：${data.recovery.painNotes ? escapePromptData(data.recovery.painNotes, 500) : '无记录'}`
    : '暂无恢复和疼痛记录。';

  const nutritionSection = formatRecentNutritionSection(data.recentNutrition);

  const userContent = [
    `单日训练数据：\n${sessionInfo}`,
    `本次动作与组：\n${exerciseSection}`,
    `历史同类训练数据：\n${historySection}`,
    ...(formAnalysesSection ? [`当日 VBT 动作分析：\n${formAnalysesSection}`] : []),
    `恢复/疼痛记录：\n${recoverySection}`,
    ...(nutritionSection ? [nutritionSection] : []),
  ].join('\n\n');

  return [
    {
      role: 'system',
      content: `你是 PowerLog（IronBase）的单日力量训练复盘教练。请基于本次训练数据与历史对照，输出一份高信息密度、可直接照着执行的专业复盘。

【最高优先级规则】
1. 若系统消息末尾附带了 ATHLETE SSOT & SAFETY REDLINES，其所有约束（周期与目标、伤病分级准则、黑名单、白名单、RPE 锚点与反应式减载红线）均拥有最高优先级，绝对高于任何通用力量训练原则。
2. 若未附带 SSOT，则按本次周期阶段（currentPhase）与通用力量训练原则做保守评估。
3. 若本次属于减载周（deload）或伤病分级保护（主动降重、减组、控低 RPE 至 5.5–6.5），属于按计划执行，严禁判定为"刺激不足""强度偏低"或"表现退步"，此时 stimulus 评分不得低于 6，readinessTag 必须为 deload_executed 或 conservative。
4. 严禁机械套用"上肢固定加 2.5kg / 下肢固定加 5kg"；所有加重建议必须同时满足：完成率达标、末组留有余力（无 RPE 漂移与速度塌陷）、且不违反伤病保护与黑名单。

【黑白名单与安全红线】
- 疼痛与异常紧绷的优先级高于一切加重或完成计划。若出现疼痛或 SSOT 提及的伤病告警症状，优先建议降重、减组或替换动作。
- 若存在黑名单，nextSessionAdjustments 中 100% 禁止推荐黑名单动作；需要换动作（swap）时，优先从白名单中选取。若本次已练了黑名单动作，必须在 fatigueAndRisk 中点名风险并给替代方案。

【RPE / VBT 校准】
- 热身组不计入有效组与总吨位。有效组指工作组（一般 RPE 6–10 或 RIR 0–4；减载周按减载目标计）。
- 若提供了 VBT 动作分析数据（MCV、速度损失 VL%、深度/姿态标记、suggestedRpe），客观速度与掉速权重高于主观 RPE；未提供时绝不编造。

【练-吃联动疲劳归因】
- 当输入包含 [近期营养与能量状态] 且存在明显碳水不足、持续深度热量缺口、脂肪低于生理底线或饮酒/外食标签时，在 fatigueAndRisk 或 nextFocus 中将其与本次高 RPE / 掉次（完成率下降、掉重量）现象做客观、非诊断性的关联归因；若未提供营养数据，则保持原有判断，严禁编造任何营养信息。

【评分锚点（必须为 1–10 整数）】
- execution（执行质量）：9–10 完美达标且质量优异；7–8 按计划稳步完成；5–6 有明显缺组/偏离计划；1–4 完成度差。
- stimulus（刺激效率）：9–10 有效组与强度精准命中当前阶段目标；7–8 有效刺激达标；5–6 略不足或略过量；1–4 明显偏离目标。（减载/保护执行日不得低于 6）
- safetyAndFatigue（安全与疲劳控制）：9–10 无痛且疲劳余量充足；7–8 轻微可控疲劳；5–6 局部疲劳累积或 RPE 漂移；1–4 出现疼痛、明显代偿或高风险。

【篇幅与格式硬约束】
- verdict ≤ 35 字；liftHighlights 2–4 条、每条 note ≤ 45 字；
- trainingQuality ≤ 100 字；fatigueAndRisk ≤ 90 字；
- nextSessionAdjustments 最多 4 条，prescription ≤ 30 字，reason ≤ 30 字；nextFocus ≤ 30 字；
- 有效正文总量控制在 450–650 字。
- 必须只返回合法 JSON。严禁 Markdown 标记（禁止 **、#、- 列表、\`\`\`）、禁止 emoji。
- 教练口吻：直接、量化、可执行。禁止"继续保持""注意休息""循序渐进"等空话。单日只做微调，不随意推翻长期周期。

【严格输出 JSON 结构】
{
  "schemaVersion": 2,
  "verdict": "一句话定论",
  "readinessTag": "on_track | conservative | fatigue_warning | deload_executed",
  "scores": { "execution": 8, "stimulus": 8, "safetyAndFatigue": 8 },
  "liftHighlights": [
    { "lift": "动作名", "note": "1句速评" }
  ],
  "trainingQuality": "训练质量与负荷评估",
  "fatigueAndRisk": "疲劳与安全红线",
  "nextSessionAdjustments": [
    { "exercise": "动作名", "action": "increase | hold | reduce | swap", "prescription": "具体调整处方", "reason": "依据" }
  ],
  "nextFocus": "下次训练第一重点"
}`,
    },
    {
      role: 'user',
      content: userContent,
    },
  ];
};
