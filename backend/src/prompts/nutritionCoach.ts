import {
  COACH_TONE_RULE_ZH,
  JSON_ONLY_RULE_EN,
  JSON_ONLY_RULE_ZH,
  capItems,
  escapePromptData,
  formatDelta,
  roundTo,
} from './_shared';

/**
 * Prompts for the on-demand Flash nutrition coach endpoint (/nutrition-coach).
 * Provider: Google AI Studio (Gemini Flash)
 *
 * The backend already computes today's targets, rollover deltas and the weekly
 * energy budget. The model only interprets those numbers and proposes concrete,
 * immediately actionable meal adjustments — never punitive next-day crash dieting.
 */

export interface NutritionCoachPromptInput {
  date: string;
  locale?: string;
  goal: 'cut' | 'recomp' | 'maintain' | 'bulk';
  dayType: 'rest' | 'training' | 'heavy';
  cyclingMode: 'flat' | 'training_rest' | 'intensity_tiered';
  rolloverMode: 'off' | 'gentle_weekly';
  bodyweightKg?: number;
  todayTotals: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  };
  todayTargets: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    fatFloor: number;
    fatSoftCap: number;
  };
  breakdown: {
    baseAvgCalories: number;
    dayTypeDeltaKcal: number;
    rolloverDeltaKcal: number;
    priorCumulativeDeviationKcal: number;
    guardrailsTriggered: string[];
  };
  weeklyBudget: {
    weeklyBudgetCalories: number;
    weeklyConsumedCalories: number;
    weeklyRemainingCalories: number;
  };
  todayTrainingSummary?: {
    programDayTitle?: string;
    hasCompletedWorkout?: boolean;
    hasActiveWorkout?: boolean;
    completedVolume?: number;
    isDeloadWeek?: boolean;
  };
  recentDays?: Array<{
    date: string;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    dayType?: string;
    statusTags?: string[];
    isPartialLog?: boolean;
  }>;
  adaptiveTdee?: {
    confidence: string;
    estimatedTdee?: number | null;
    weeklyWeightChangePct?: number | null;
    targetWeeklyWeightRatePct?: number | null;
  };
  userQuestion?: string;
  athleteContext?: string;
}

type BiLabel = { zh: string; en: string };

const GOAL_LABELS: Record<NutritionCoachPromptInput['goal'], BiLabel> = {
  cut: { zh: '减脂', en: 'cut (fat loss)' },
  recomp: { zh: '重组（减脂增肌）', en: 'recomp' },
  maintain: { zh: '维持', en: 'maintain' },
  bulk: { zh: '增肌', en: 'bulk (gain)' }
};

const DAY_TYPE_LABELS: Record<NutritionCoachPromptInput['dayType'], BiLabel> = {
  rest: { zh: '休息日（rest）', en: 'rest day' },
  training: { zh: '训练日（training）', en: 'training day' },
  heavy: { zh: '大重量训练日（heavy）', en: 'heavy training day' }
};

const CYCLING_MODE_LABELS: Record<NutritionCoachPromptInput['cyclingMode'], BiLabel> = {
  flat: { zh: '均等（flat）', en: 'flat' },
  training_rest: { zh: '训练日/休息日循环（training_rest）', en: 'training/rest cycling' },
  intensity_tiered: { zh: '强度分级循环（intensity_tiered）', en: 'intensity-tiered cycling' }
};

const ROLLOVER_MODE_LABELS: Record<NutritionCoachPromptInput['rolloverMode'], BiLabel> = {
  off: { zh: '关闭（off）', en: 'off' },
  gentle_weekly: { zh: '温和周结转（gentle_weekly）', en: 'gentle weekly rollover' }
};

const buildNutritionCoachSystemPrompt = (en: boolean): string =>
  en
    ? `You are PowerLog (IronBase)'s dynamic Nutrition Coach. Interpret the pre-computed today's targets, remaining macros, breakdown, and weekly budget, and output an immediately actionable plan to close out today's eating.

Hard rules:
1. Never recommend a punitive 1:1 next-day crash diet ("eat half tomorrow", "one meal", 24h fast). Spread overshoots gently over upcoming days using the weekly budget and training-day carbs first.
2. Three strict guardrails: Protein lock (never cut protein); Fat floor (never below fatFloor; any reduction only above fatSoftCap); Training-day carbs first (cut from fat/snacks, not training carbs).
3. Use system-computed targets/balances verbatim; never invent missing numbers.
4. Give 1–3 concrete everyday meal actions in mealActionPlan (rice, noodles, chicken breast, beef shank, eggs, tofu, milk, yogurt, veggies, whey, oats, bread, bananas) with portions (g/ml/bowl/piece) and approxMacros.
5. ${JSON_ONLY_RULE_EN} All text in English.

status: on_track | adjust_today | recover_gently (overshoot spread over days) | protect_floor (guardrail active).
Schema:
{"headline":"<=24 words","status":"on_track | adjust_today | recover_gently | protect_floor","diagnosis":"<=100 words referencing day type, macros, weekly budget","mealActionPlan":[{"timing":"tonight/post-workout/next meal","suggestion":"specific foods + portions","approxMacros":"about +35g protein / +50g carbs / +8g fat"}],"tomorrowGuidance":"<=80 words","guardrailReminder":"mandatory if guardrailsTriggered non-empty"}
Tone: numbers-forward, concise, zero generic filler.`
    : `你是 PowerLog（IronBase）的营养动态教练（Nutrition Coach）。解读系统已算好的今日目标、剩余宏量、调整拆解与本周能量池，给出今天可立刻执行的收口/补救方案。

硬规则：
1. 严禁建议 1:1 次日惩罚性断崖节食（如明天少吃一半、只吃一餐、24h 代偿断食）。超额应温和分摊到未来数日（优先用本周能量池与训练日碳水消化）。
2. 三大底线：蛋白锁定（绝不削减蛋白）；脂肪底线（不得低于系统 fatFloor，仅可回收 fatSoftCap 之上空间）；训练日碳水优先（优先从脂肪与非必要加餐回收）。
3. 算术完全以输入为准，严禁编造缺失数字；mealActionPlan 给出 1–3 条日常可立刻执行方案（中餐常见食材如米饭、面条、鸡胸肉、牛腱、鸡蛋、豆腐、牛奶/酸奶、蔬菜或蛋白粉/燕麦等），写明份量（g/ml/个/碗）与大致宏量。
4. ${JSON_ONLY_RULE_ZH} ${COACH_TONE_RULE_ZH} 全部使用简体中文；若 guardrailsTriggered 非空，必须填写 guardrailReminder 说明如何保底线。

status：on_track（无风险）| adjust_today（今日餐次内可调）| recover_gently（已超额需温和分摊）| protect_floor（护栏触发，保底线优先）。
输出 JSON 结构：
{"headline":"≤24字结论","status":"on_track | adjust_today | recover_gently | protect_floor","diagnosis":"≤100字精准诊断","mealActionPlan":[{"timing":"今晚/练后/下餐","suggestion":"具体食物与份量","approxMacros":"约 +35g 蛋白 / +50g 碳水 / +8g 脂肪"}],"tomorrowGuidance":"≤80字明日温和衔接","guardrailReminder":"触发护栏时必填"}`;

const isEnglishLocale = (locale?: string): boolean =>
  typeof locale === 'string' && locale.trim().toLowerCase().startsWith('en');

const pickLabel = (label: BiLabel, en: boolean): string => (en ? label.en : label.zh);

const toNumber = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const fmtNum = (value: number | null | undefined, digits = 1): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return String(roundTo(value, digits));
};

const fmtSigned = (value: number | null | undefined, digits = 0): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return formatDelta(value, '', digits);
};

export const buildNutritionCoachPrompt = (
  input: NutritionCoachPromptInput
): { systemPrompt: string; userPrompt: string } => {
  const en = isEnglishLocale(input.locale);
  const systemPrompt = buildNutritionCoachSystemPrompt(en);

  const sep = en ? ': ' : '：';
  const t = (zh: string, eng: string): string => (en ? eng : zh);
  const boolText = (value: boolean): string => (value ? t('是', 'yes') : t('否', 'no'));

  const sections: string[] = [];

  const totals = input.todayTotals ?? { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const targets =
    input.todayTargets ??
    ({ calories: 0, protein: 0, carbs: 0, fat: 0, fatFloor: 0, fatSoftCap: 0 } as const);
  const breakdown =
    input.breakdown ??
    ({
      baseAvgCalories: 0,
      dayTypeDeltaKcal: 0,
      rolloverDeltaKcal: 0,
      priorCumulativeDeviationKcal: 0,
      guardrailsTriggered: []
    } as const);
  const weeklyBudget =
    input.weeklyBudget ??
    ({ weeklyBudgetCalories: 0, weeklyConsumedCalories: 0, weeklyRemainingCalories: 0 } as const);

  // ---------------------------------------------------------------------------
  // Header: date / language / bodyweight / goal + day type / cycling / rollover
  // ---------------------------------------------------------------------------
  const headerFirstLine: string[] = [
    `${t('日期', 'Date')}${sep}${input.date}`,
    `${t('语言', 'Language')}${sep}${en ? 'English' : '简体中文'}`
  ];

  if (typeof input.bodyweightKg === 'number' && Number.isFinite(input.bodyweightKg)) {
    headerFirstLine.push(
      `${t('体重', 'Bodyweight')}${sep}${fmtNum(input.bodyweightKg, 1)} kg`
    );
  }

  headerFirstLine.push(
    `${t('目标', 'Goal')}${sep}${pickLabel(GOAL_LABELS[input.goal], en)}`
  );

  const headerSecondLine: string[] = [
    `${t('今日日型', 'Day type')}${sep}${pickLabel(DAY_TYPE_LABELS[input.dayType], en)}`,
    `${t('碳水循环模式', 'Carb cycling mode')}${sep}${pickLabel(
      CYCLING_MODE_LABELS[input.cyclingMode],
      en
    )}`,
    `${t('结转模式', 'Rollover mode')}${sep}${pickLabel(
      ROLLOVER_MODE_LABELS[input.rolloverMode],
      en
    )}`
  ];

  sections.push(`${headerFirstLine.join(' | ')}\n${headerSecondLine.join(' | ')}`);

  // ---------------------------------------------------------------------------
  // Today intake vs targets (remaining grams + fat guardrail)
  // ---------------------------------------------------------------------------
  const termCalories = t('热量', 'calories');
  const termProtein = t('蛋白', 'protein');
  const termCarbs = t('碳水', 'carbs');
  const termFat = t('脂肪', 'fat');

  const remainingCalories = roundTo(toNumber(targets.calories) - toNumber(totals.calories), 0);
  const remainingProtein = roundTo(toNumber(targets.protein) - toNumber(totals.protein), 1);
  const remainingCarbs = roundTo(toNumber(targets.carbs) - toNumber(totals.carbs), 1);
  const remainingFat = roundTo(toNumber(targets.fat) - toNumber(totals.fat), 1);

  const remainingNote = en ? ' (negative = already over)' : '（负数表示已超出）';

  const intakeLines: string[] = [
    `${t('今日已摄入', 'Consumed today')}${sep}${termCalories} ${fmtNum(
      totals.calories,
      0
    )} kcal | ${termProtein} ${fmtNum(totals.protein, 1)} g | ${termCarbs} ${fmtNum(
      totals.carbs,
      1
    )} g | ${termFat} ${fmtNum(totals.fat, 1)} g`,
    `${t('今日目标', 'Today targets')}${sep}${termCalories} ${fmtNum(
      targets.calories,
      0
    )} kcal | ${termProtein} ${fmtNum(targets.protein, 1)} g | ${termCarbs} ${fmtNum(
      targets.carbs,
      1
    )} g | ${termFat} ${fmtNum(targets.fat, 1)} g`,
    `${t('今日剩余', 'Remaining today')}${sep}${termCalories} ${fmtSigned(
      remainingCalories,
      0
    )} kcal | ${termProtein} ${fmtSigned(remainingProtein, 1)} g | ${termCarbs} ${fmtSigned(
      remainingCarbs,
      1
    )} g | ${termFat} ${fmtSigned(remainingFat, 1)} g${remainingNote}`
  ];

  const fatNow = toNumber(totals.fat);
  const fatFloor = toNumber(targets.fatFloor);
  const fatSoftCap = toNumber(targets.fatSoftCap);
  const fatToFloor = roundTo(Math.max(0, fatFloor - fatNow), 1);
  const fatRoomToSoftCap = roundTo(Math.max(0, fatSoftCap - fatNow), 1);

  const fatNotes: string[] = [];
  if (fatNow < fatFloor) {
    fatNotes.push(
      t(
        '当前低于脂肪底线，后续餐次优先补足脂肪',
        'currently below the fat floor — prioritize fat in remaining meals'
      )
    );
  }
  if (fatNow > fatSoftCap) {
    fatNotes.push(
      t(
        '已超脂肪软上限，后续脂肪需收敛',
        'above the fat soft cap — keep remaining fat tight'
      )
    );
  }
  const fatNoteSuffix = fatNotes.length > 0 ? ` | ${fatNotes.join(en ? '; ' : '；')}` : '';

  const fatGuardrailLine = en
    ? `Fat guardrail: fatFloor ${fmtNum(fatFloor, 1)} g / fatSoftCap ${fmtNum(
        fatSoftCap,
        1
      )} g | consumed ${fmtNum(fatNow, 1)} g (need ≥ +${fmtNum(
        fatToFloor,
        1
      )} g to reach the floor; at most +${fmtNum(
        fatRoomToSoftCap,
        1
      )} g before the soft cap) | today fat target ${fmtNum(targets.fat, 1)} g${fatNoteSuffix}`
    : `脂肪护栏：脂肪底线 fatFloor ${fmtNum(fatFloor, 1)} g / 脂肪软上限 fatSoftCap ${fmtNum(
        fatSoftCap,
        1
      )} g | 已摄入 ${fmtNum(fatNow, 1)} g（距底线还需 ≥ ${fmtNum(
        fatToFloor,
        1
      )} g；距软上限最多可再 +${fmtNum(fatRoomToSoftCap, 1)} g）| 今日脂肪目标 ${fmtNum(
        targets.fat,
        1
      )} g${fatNoteSuffix}`;

  const proteinLockLine = en
    ? `Protein lock: today protein target ${fmtNum(
        targets.protein,
        1
      )} g, remaining ${fmtSigned(remainingProtein, 1)} g (negative = already over)`
    : `蛋白锁定：今日蛋白目标 ${fmtNum(
        targets.protein,
        1
      )} g，剩余 ${fmtSigned(remainingProtein, 1)} g（负数表示已超出）`;

  intakeLines.push(fatGuardrailLine, proteinLockLine);

  sections.push(
    `${t('今日已摄入 vs 今日目标（含剩余与脂肪底线）', 'Today intake vs targets (with remaining and fat floor)')}\n${intakeLines.join('\n')}`
  );

  // ---------------------------------------------------------------------------
  // Adjustment breakdown
  // ---------------------------------------------------------------------------
  const guardrails = (breakdown.guardrailsTriggered ?? []).filter(
    (g): g is string => typeof g === 'string' && g.trim().length > 0
  );

  const breakdownLines: string[] = [
    `${t('基础日均热量', 'Base average')}${sep}${fmtNum(breakdown.baseAvgCalories, 0)} kcal`,
    `${t('日型调整', 'Day-type delta')}${sep}${fmtSigned(breakdown.dayTypeDeltaKcal, 0)} kcal`,
    `${t('结转调整', 'Rollover delta')}${sep}${fmtSigned(breakdown.rolloverDeltaKcal, 0)} kcal`,
    `${t('此前累计偏差', 'Prior deviation')}${sep}${fmtSigned(breakdown.priorCumulativeDeviationKcal, 0)} kcal`,
    `${t('护栏触发', 'Guardrails')}${sep}${
      guardrails.length > 0 ? guardrails.join(en ? ', ' : '、') : t('无', 'none')
    }`
  ];

  sections.push(
    `${t('调整拆解（系统已计算，勿重算）', 'Adjustment breakdown (system-computed)')}\n${breakdownLines.join('\n')}`
  );

  // ---------------------------------------------------------------------------
  // Weekly energy budget
  // ---------------------------------------------------------------------------
  const weeklyBudgetCalories = toNumber(weeklyBudget.weeklyBudgetCalories);
  const weeklyConsumedCalories = toNumber(weeklyBudget.weeklyConsumedCalories);
  const weeklyRemainingCalories = toNumber(weeklyBudget.weeklyRemainingCalories);

  const weeklyUsedPct =
    weeklyBudgetCalories > 0
      ? roundTo((weeklyConsumedCalories / weeklyBudgetCalories) * 100, 0)
      : null;

  const weeklyLines: string[] = [
    `${t('周预算', 'Weekly budget')}${sep}${fmtNum(weeklyBudgetCalories, 0)} kcal`,
    `${t('本周已摄入', 'Consumed this week')}${sep}${fmtNum(weeklyConsumedCalories, 0)} kcal`,
    `${t('本周剩余', 'Remaining this week')}${sep}${fmtSigned(weeklyRemainingCalories, 0)} kcal${
      weeklyUsedPct !== null ? `（${t('已用', 'used')} ${weeklyUsedPct}%）` : ''
    }`
  ];

  sections.push(`${t('本周能量池', 'Weekly energy budget')}\n${weeklyLines.join('\n')}`);

  // ---------------------------------------------------------------------------
  // Today training summary
  // ---------------------------------------------------------------------------
  const trainingSummary = input.todayTrainingSummary;
  const trainingLines: string[] = [];

  if (trainingSummary) {
    if (trainingSummary.programDayTitle && trainingSummary.programDayTitle.trim().length > 0) {
      trainingLines.push(
        `${t('计划日标题', 'Program day')}${sep}${escapePromptData(trainingSummary.programDayTitle, 160)}`
      );
    }
    if (typeof trainingSummary.hasCompletedWorkout === 'boolean') {
      trainingLines.push(
        `${t('已完成训练', 'Workout completed')}${sep}${boolText(trainingSummary.hasCompletedWorkout)}`
      );
    }
    if (typeof trainingSummary.hasActiveWorkout === 'boolean') {
      trainingLines.push(
        `${t('进行中训练', 'Workout in progress')}${sep}${boolText(trainingSummary.hasActiveWorkout)}`
      );
    }
    if (
      typeof trainingSummary.completedVolume === 'number' &&
      Number.isFinite(trainingSummary.completedVolume)
    ) {
      trainingLines.push(
        `${t('完成容量', 'Completed volume')}${sep}${fmtNum(trainingSummary.completedVolume, 0)} kg`
      );
    }
    if (typeof trainingSummary.isDeloadWeek === 'boolean') {
      trainingLines.push(
        `${t('减载周', 'Deload week')}${sep}${boolText(trainingSummary.isDeloadWeek)}`
      );
    }
  }

  sections.push(
    `${t('今日训练概况', 'Today training summary')}\n${
      trainingLines.length > 0
        ? trainingLines.join('\n')
        : t('无今日训练数据', 'No training summary provided')
    }`
  );

  // ---------------------------------------------------------------------------
  // Recent days
  // ---------------------------------------------------------------------------
  const { items: recentDays } = capItems((input.recentDays ?? []).filter(Boolean), 14);

  const recentLines = recentDays.map((day) => {
    const parts: string[] = [
      `${termCalories} ${fmtNum(day.calories, 0)} kcal`,
      `${termProtein} ${fmtNum(day.protein, 1)} g`,
      `${termCarbs} ${fmtNum(day.carbs, 1)} g`,
      `${termFat} ${fmtNum(day.fat, 1)} g`
    ];

    if (typeof day.dayType === 'string' && day.dayType.trim().length > 0) {
      parts.push(`${t('日型', 'day type')} ${escapePromptData(day.dayType, 30)}`);
    }

    const tags = (day.statusTags ?? [])
      .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
      .map((tag) => escapePromptData(tag, 50));
    if (tags.length > 0) {
      parts.push(`${t('标签', 'tags')} ${tags.join(en ? ', ' : '、')}`);
    }

    if (day.isPartialLog) {
      parts.push(t('部分记录', 'partial log'));
    }

    return `${day.date}${sep}${parts.join(' | ')}`;
  });

  sections.push(
    `${t('近几日记录', 'Recent days')}\n${
      recentLines.length > 0
        ? recentLines.join('\n')
        : t('无近几日记录', 'No recent days provided')
    }`
  );

  // ---------------------------------------------------------------------------
  // Adaptive TDEE overview
  // ---------------------------------------------------------------------------
  const tdee = input.adaptiveTdee;
  const tdeeLines: string[] = [];
  const insufficient = t('数据不足', 'insufficient data');

  const formatRatePct = (value: number | null | undefined): string => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return insufficient;
    return `${fmtSigned(value, 2)}%`;
  };

  if (tdee) {
    const confidence = escapePromptData(tdee.confidence ?? '', 40);
    tdeeLines.push(
      `${t('置信度', 'Confidence')}${sep}${confidence.length > 0 ? confidence : t('未知', 'unknown')}`
    );
    tdeeLines.push(
      `${t('估算 TDEE', 'Estimated TDEE')}${sep}${
        typeof tdee.estimatedTdee === 'number' && Number.isFinite(tdee.estimatedTdee)
          ? `${fmtNum(tdee.estimatedTdee, 0)} kcal`
          : insufficient
      }`
    );
    tdeeLines.push(
      `${t('周体重变化率', 'Weekly weight change')}${sep}${formatRatePct(tdee.weeklyWeightChangePct)}`
    );
    tdeeLines.push(
      `${t('目标周变化率', 'Target weekly rate')}${sep}${formatRatePct(tdee.targetWeeklyWeightRatePct)}`
    );
  }

  sections.push(
    `${t('自适应 TDEE 概览', 'Adaptive TDEE overview')}\n${
      tdeeLines.length > 0 ? tdeeLines.join('\n') : t('无自适应 TDEE 数据', 'No adaptive TDEE data')
    }`
  );

  // ---------------------------------------------------------------------------
  // User question
  // ---------------------------------------------------------------------------
  const question = escapePromptData(input.userQuestion ?? '', 300);
  if (question.length > 0) {
    sections.push(`${t('用户问题', 'User question')}\n${question}`);
  }

  // ---------------------------------------------------------------------------
  // Athlete context (SSOT)
  // ---------------------------------------------------------------------------
  const athleteContext = escapePromptData(input.athleteContext ?? '', 4000);
  if (athleteContext.length > 0) {
    sections.push(
      `${t('运动员档案与安全红线（SSOT，最高优先级）', 'Athlete context & safety redlines (SSOT, highest priority)')}\n${athleteContext}`
    );
  }

  sections.push(
    en
      ? 'Return raw JSON only, exactly matching the system schema.'
      : '请严格按系统提示的 JSON 结构仅输出纯 JSON。'
  );

  return {
    systemPrompt,
    userPrompt: sections.join('\n\n')
  };
};
