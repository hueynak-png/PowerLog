import type { ChatMessage } from '../services/gemini';

type NutritionEntry = {
  date: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  statusTags?: string[];
};

type NutritionTargets = {
  proteinTarget?: number;
  calorieTarget?: number;
};

type FormAnalysisSummaryRow = {
  liftFamily: string;
  exerciseNameEn: string;
  exerciseNameZh: string;
  analyzedSets: number;
  totalReps: number;
  avgWeightKg: number | null;
  avgVelocityLossPct: number | null;
  avgLastRepMcvMs: number | null;
  firstHalfAvgVlPct: number | null;
  secondHalfAvgVlPct: number | null;
  depthPassRate: number | null;
  avgTorsoLeanDeg: number | null;
  avgRpeDelta: number | null;
  topFlags: Array<{ flag: string; count: number }>;
};

type MuscleGroupSetSummary = {
  muscle: string;
  sets: number;
};

type MainLiftEntry = {
  nameEn: string;
  nameZh: string;
  topWeight: number;
  topReps: number;
  avgRpe: number;
  role?: string;
  workingSets?: number;
  plannedRpe?: number;
};

export type WeeklyReviewInput = {
  sessions: Array<{
    date: string;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    mainLifts: Array<MainLiftEntry>;
  }>;
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries?: Array<{
    date: string;
    totalCalories?: number;
    totalProtein?: number;
    totalCarbs?: number;
    totalFat?: number;
    statusTags?: string[];
  }>;
  nutritionTargets?: {
    proteinTarget?: number;
    calorieTarget?: number;
  };
  currentPhase?: string;
  weekNumber?: number;
  muscleGroupSets?: MuscleGroupSetSummary[];
  formAnalysisSummary?: Array<{
    liftFamily: string;
    exerciseNameEn: string;
    exerciseNameZh: string;
    analyzedSets: number;
    totalReps: number;
    avgWeightKg: number | null;
    avgVelocityLossPct: number | null;
    avgLastRepMcvMs: number | null;
    firstHalfAvgVlPct: number | null;
    secondHalfAvgVlPct: number | null;
    depthPassRate: number | null;
    avgTorsoLeanDeg: number | null;
    avgRpeDelta: number | null;
    topFlags: Array<{ flag: string; count: number }>;
  }>;
};

/**
 * Format the weekly nutrition section of the user prompt.
 */
const formatNutritionSection = (
  entries?: NutritionEntry[],
  targets?: NutritionTargets
): string => {
  const lines: string[] = [];

  if (targets && (targets.proteinTarget || targets.calorieTarget)) {
    const targetParts: string[] = [];
    if (targets.proteinTarget) targetParts.push(`蛋白质 ${targets.proteinTarget}g`);
    if (targets.calorieTarget) targetParts.push(`热量 ${targets.calorieTarget}kcal`);
    lines.push(`营养目标：${targetParts.join(' / ')}`);
  }

  if (!entries || entries.length === 0) {
    lines.push('本周无营养记录');
    return lines.join('\n');
  }

  lines.push(`记录天数：${entries.length} 天`);

  lines.push(
    entries
      .map((e) => {
        const parts: string[] = [];
        if (typeof e.totalCalories === 'number') parts.push(`热量 ${Math.round(e.totalCalories)}kcal`);
        if (typeof e.totalProtein === 'number') parts.push(`蛋白 ${Math.round(e.totalProtein)}g`);
        if (typeof e.totalCarbs === 'number') parts.push(`碳水 ${Math.round(e.totalCarbs)}g`);
        if (typeof e.totalFat === 'number') parts.push(`脂肪 ${Math.round(e.totalFat)}g`);
        const detail = parts.length > 0 ? parts.join(' | ') : '无宏量营养数据';
        const tags = e.statusTags && e.statusTags.length > 0 ? ` | 标签：${e.statusTags.join('、')}` : '';
        return `${e.date}：${detail}${tags}`;
      })
      .join('\n')
  );

  const proteinEntries = entries.filter((e) => typeof e.totalProtein === 'number');
  if (proteinEntries.length > 0) {
    const totalProtein = proteinEntries.reduce((sum, e) => sum + (e.totalProtein ?? 0), 0);
    const avgProtein = totalProtein / proteinEntries.length;
    let summary = `日均蛋白：${Math.round(avgProtein)}g（${proteinEntries.length}/${entries.length} 天有蛋白记录）`;
    if (targets?.proteinTarget) {
      const hitDays = proteinEntries.filter(
        (e) => (e.totalProtein ?? 0) >= (targets.proteinTarget as number)
      ).length;
      summary += ` | 蛋白达标天数：${hitDays}/${proteinEntries.length} 天（目标 ${targets.proteinTarget}g）`;
    }
    lines.push(summary);
  }

  const calorieEntries = entries.filter((e) => typeof e.totalCalories === 'number');
  if (calorieEntries.length > 0 && targets?.calorieTarget) {
    const hitDays = calorieEntries.filter(
      (e) => (e.totalCalories ?? 0) <= (targets.calorieTarget as number)
    ).length;
    lines.push(`热量不超标天数：${hitDays}/${calorieEntries.length} 天（目标 ${targets.calorieTarget}kcal）`);
  }

  return lines.join('\n');
};

/**
 * Round a nullable numeric metric to a fixed precision and render it as a string.
 * Returns null when the value is missing / not finite.
 */
const formatMetric = (value: number | null | undefined, digits = 1): string | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return String(Math.round(value * factor) / factor);
};

/**
 * Format the weekly form-analysis / VBT trend section of the user prompt.
 * Returns an empty string when no summary rows are provided.
 */
const formatFormAnalysisSection = (summary?: FormAnalysisSummaryRow[]): string => {
  if (!summary || summary.length === 0) return '';

  return summary
    .map((item) => {
      const metrics: string[] = [];

      metrics.push(`分析组数 ${item.analyzedSets} 组 / 总次数 ${item.totalReps} 次`);

      const avgWeight = formatMetric(item.avgWeightKg, 1);
      if (avgWeight !== null) metrics.push(`平均重量 ${avgWeight}kg`);

      const avgVl = formatMetric(item.avgVelocityLossPct, 1);
      if (avgVl !== null) metrics.push(`平均速度损失 ${avgVl}%`);

      const lastMcv = formatMetric(item.avgLastRepMcvMs, 2);
      if (lastMcv !== null) metrics.push(`末次平均MCV ${lastMcv}m/s`);

      const firstHalfVl = formatMetric(item.firstHalfAvgVlPct, 1);
      const secondHalfVl = formatMetric(item.secondHalfAvgVlPct, 1);
      if (firstHalfVl !== null && secondHalfVl !== null) {
        metrics.push(`前半段VL ${firstHalfVl}% → 后半段VL ${secondHalfVl}%`);
      } else if (firstHalfVl !== null) {
        metrics.push(`前半段VL ${firstHalfVl}%`);
      } else if (secondHalfVl !== null) {
        metrics.push(`后半段VL ${secondHalfVl}%`);
      }

      if (typeof item.depthPassRate === 'number' && Number.isFinite(item.depthPassRate)) {
        // Accept both 0-1 fractions and 0-100 percentages.
        const pct = item.depthPassRate <= 1 ? item.depthPassRate * 100 : item.depthPassRate;
        metrics.push(`深度达标率 ${Math.round(pct)}%`);
      }

      const torsoLean = formatMetric(item.avgTorsoLeanDeg, 1);
      if (torsoLean !== null) metrics.push(`平均躯干前倾 ${torsoLean}°`);

      if (typeof item.avgRpeDelta === 'number' && Number.isFinite(item.avgRpeDelta)) {
        const rounded = Math.round(item.avgRpeDelta * 100) / 100;
        metrics.push(`主观-客观RPE偏差 ${rounded > 0 ? '+' : ''}${rounded}`);
      }

      const liftLabel = item.liftFamily ? `[${item.liftFamily}] ` : '';
      const nameEn = item.exerciseNameEn ? ` / ${item.exerciseNameEn}` : '';
      const header = `- ${liftLabel}${item.exerciseNameZh}${nameEn}：${metrics.join(' | ')}`;

      const flags = (item.topFlags ?? [])
        .filter((f) => f && f.flag)
        .map((f) => `${f.flag}×${f.count}`);

      return flags.length > 0 ? `${header}\n  主要动作问题标记：${flags.join('、')}` : header;
    })
    .join('\n');
};

/**
 * Format the weekly muscle-group effective working-set summary.
 * Sorted by set count descending, e.g. "quads 11组、chest 10组".
 * Returns an empty string when no data is provided.
 */
const formatMuscleGroupSection = (muscleGroupSets?: MuscleGroupSetSummary[]): string => {
  if (!muscleGroupSets || muscleGroupSets.length === 0) return '';

  const sorted = muscleGroupSets
    .filter((m) => m && m.muscle && typeof m.sets === 'number' && Number.isFinite(m.sets))
    .sort((a, b) => b.sets - a.sets);
  if (sorted.length === 0) return '';

  const totalSets = sorted.reduce((sum, m) => sum + m.sets, 0);
  const detail = sorted.map((m) => `${m.muscle} ${Math.round(m.sets)}组`).join('、');
  return `本周有效工作组合计：${Math.round(totalSets)} 组（按肌群：${detail}）`;
};

/**
 * Format one main-lift line of a session: role / working sets / top weight x reps / RPE
 * (plus planned RPE when available).
 */
const formatMainLiftLine = (lift: MainLiftEntry): string => {
  const parts: string[] = [];

  if (lift.role) parts.push(`角色 ${lift.role}`);

  if (typeof lift.workingSets === 'number' && Number.isFinite(lift.workingSets)) {
    parts.push(`有效组 ${Math.round(lift.workingSets)}`);
  }

  parts.push(`${lift.topWeight}kg×${lift.topReps}`);

  const hasActualRpe =
    typeof lift.avgRpe === 'number' && Number.isFinite(lift.avgRpe) && lift.avgRpe > 0;
  const hasPlannedRpe =
    typeof lift.plannedRpe === 'number' && Number.isFinite(lift.plannedRpe) && lift.plannedRpe > 0;

  if (hasActualRpe) {
    parts.push(hasPlannedRpe ? `RPE ${lift.avgRpe}（计划 RPE ${lift.plannedRpe}）` : `RPE ${lift.avgRpe}`);
  } else if (hasPlannedRpe) {
    parts.push(`计划 RPE ${lift.plannedRpe}`);
  }

  const identity =
    lift.nameEn && lift.nameEn !== lift.nameZh ? `${lift.nameZh}（${lift.nameEn}）` : lift.nameZh;

  return `  - ${identity}：${parts.join(' | ')}`;
};

/**
 * Format the weekly bodyweight section, including average and first-to-last delta.
 */
const formatBodyweightSection = (entries: Array<{ date: string; bodyweight: number }>): string => {
  if (!entries || entries.length === 0) return '本周无体重记录';

  const ordered = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const lines = ordered.map((e) => `${e.date}：${e.bodyweight}kg`);

  if (ordered.length >= 2) {
    const first = ordered[0].bodyweight;
    const last = ordered[ordered.length - 1].bodyweight;
    const delta = Math.round((last - first) * 10) / 10;
    const sign = delta > 0 ? '+' : '';
    const avg =
      Math.round((ordered.reduce((sum, e) => sum + e.bodyweight, 0) / ordered.length) * 10) / 10;
    let summary = `周均 ${avg}kg | 首尾变化 ${sign}${delta}kg`;
    if (first !== 0) {
      const pct = Math.round((delta / first) * 1000) / 10;
      summary += `（${sign}${pct}%）`;
    }
    lines.push(summary);
  }

  return lines.join('\n');
};

/**
 * Prompt for weekly training review (v2).
 * Provider: GPT (advanced coaching)
 */
export const buildWeeklyReviewPrompt = (data: WeeklyReviewInput): ChatMessage[] => {
  const formAnalysisSection = formatFormAnalysisSection(data.formAnalysisSummary);
  const muscleGroupSection = formatMuscleGroupSection(data.muscleGroupSets);

  const sections: string[] = [];

  const headerParts: string[] = [];
  if (data.currentPhase) headerParts.push(`当前阶段：${data.currentPhase}`);
  if (typeof data.weekNumber === 'number' && Number.isFinite(data.weekNumber)) {
    headerParts.push(`第 ${data.weekNumber} 周`);
  }
  if (headerParts.length > 0) sections.push(headerParts.join(' | '));

  const sessionsText =
    data.sessions && data.sessions.length > 0
      ? data.sessions
          .map((s) => {
            const head = `${s.date}：时长 ${Math.round(s.durationSeconds / 60)} 分钟 | 容量 ${Math.round(
              s.totalVolume
            )}kg | 完成率 ${Math.round(s.completionRate * 100)}%`;
            const lifts =
              s.mainLifts && s.mainLifts.length > 0
                ? s.mainLifts.map((l) => formatMainLiftLine(l)).join('\n')
                : '  - 本周该次训练无主项记录';
            return `${head}\n${lifts}`;
          })
          .join('\n\n')
      : '本周无训练记录';

  sections.push(`本周训练记录：\n${sessionsText}`);

  if (muscleGroupSection) {
    sections.push(`肌群周有效组汇总：\n${muscleGroupSection}`);
  }

  sections.push(`体重记录：\n${formatBodyweightSection(data.bodyweightEntries)}`);

  sections.push(
    `本周营养记录：\n${formatNutritionSection(data.nutritionEntries, data.nutritionTargets)}`
  );

  if (formAnalysisSection) {
    sections.push(`动作分析与速度趋势（VBT）：\n${formAnalysisSection}`);
  }

  return [
    {
      role: 'system',
      content: `你是 PowerLog（IronBase）的高级力量训练教练，负责每周训练复盘。请输出一份精悍、量化、可直接指导下一周训练的周报。

【最高优先级规则】
1. 若系统消息末尾附带了 ATHLETE SSOT & SAFETY REDLINES，其约束（阶段与体成分目标、伤病分级准则、黑/白名单、大肌群周有效组预算、RPE 锚点与反应式减载红线）拥有最高优先级，高于一切通用原则。
2. 若未附带 SSOT，则依据传入的 currentPhase、weekNumber 与通用力量训练原则评估。
3. 若本周本身为计划内减载周（deload），容量与强度下降属于预期执行，严禁判为"退步"或"训练不足"。

【动态动作视角（告别 SBD-only）】
- 严禁假设用户只练传统三大项。liftAnalysis 必须动态覆盖本周实际训练的所有主项与核心变式（例如比赛卧推、SSB 深蹲、直腿硬拉、负重引体、上斜哑铃推、过头推举等），3–6 条，lift 名称不得重复。
- weekSummary 必须点明当前周期阶段与周次（若有传入），直给本周结论。

【容量预算 × 营养体成分联动】
- volumeAndMuscleCheck 必须结合本周总容量趋势与各大肌群周有效组（若有 SSOT 预算如 8–14 组/周则逐项核对），判断是否超量或不足。
- bodyCompAndNutrition 必须把体重趋势与蛋白/热量达标率联动分析，回答"当前营养供给是否匹配本周训练强度与体成分目标"；若本周缺少体重或营养记录，简明标注缺口并给出下周记录建议，不得编造数字。

【VBT 客观校准与反应式减载判定】
- 若提供 formAnalysisSummary，必须将同重量下的速度损失（VL%）、末次 MCV、前后半段 VL 漂移、动作标记（topFlags）及主观-客观 RPE 偏差（avgRpeDelta）纳入 liftAnalysis、fatigueSigns 与 deloadRecommendation。
- 触发反应式减载（level = reactive_deload, needed = true）的红线条件（满足任一或组合）：
  a) 主项连续出现 RPE ≥ 8.5 或明显疲劳漂移；
  b) VBT 显示同重量下掉速显著扩大 / 末次速度明显下降；
  c) 伤病部位出现紧绷、疼痛或次日延迟酸胀复发；
  d) 完成率明显滑坡。
- 触发 reactive_deload 时，prescription 必须给出量化处方（优先采用 SSOT 规则，如：有效组削减 40–50%、负荷降低 10–15%、目标 RPE 回调至 5.5–6.5）。仅单动作/单肌群疲劳时使用 local_reduce。

【黑白名单】
- 若存在黑名单，suggestions 中 100% 禁止推荐黑名单动作；换动作优先取白名单。

【篇幅与格式硬约束】
- weekSummary ≤ 110 字；liftAnalysis 每条 assessment ≤ 55 字；
- volumeAndMuscleCheck ≤ 80 字；bodyCompAndNutrition ≤ 80 字；
- fatigueSigns 最多 4 条、每条 ≤ 30 字；deloadRecommendation.reasoning ≤ 70 字；
- suggestions 最多 4 条、每条 ≤ 40 字；nextWeekFocus ≤ 45 字；
- 有效正文总量控制在 650–900 字。
- 必须只返回合法 JSON。严禁 Markdown 标记（禁止 **、#、- 列表、\`\`\`）、禁止 emoji。
- 教练口吻：有结论、有数字、无废话。禁止"继续保持""注意休息""合理饮食"等空泛套话。

【严格输出 JSON 结构】
{
  "schemaVersion": 2,
  "weekSummary": "本周总结",
  "liftAnalysis": [
    { "lift": "动作名", "trend": "up | stable | down", "assessment": "评估" }
  ],
  "volumeTrend": "increasing | stable | decreasing",
  "volumeAndMuscleCheck": "容量与肌群有效组评估",
  "bodyCompAndNutrition": "体重与营养联动评估",
  "fatigueSigns": ["疲劳信号"],
  "deloadRecommendation": {
    "needed": false,
    "level": "none | local_reduce | reactive_deload",
    "reasoning": "判定依据",
    "prescription": "仅 needed=true 时填写具体减载处方"
  },
  "suggestions": [
    { "type": "main_lift | accessory | nutrition | recovery", "content": "建议内容" }
  ],
  "nextWeekFocus": "下周第一重点"
}`
    },
    {
      role: 'user',
      content: sections.join('\n\n')
    }
  ];
};
