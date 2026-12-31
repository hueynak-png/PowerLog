import { escapePromptData } from './escapePromptData';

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

const SYSTEM_PROMPT_ZH = `你是 PowerLog（IronBase）的营养动态教练（Nutrition Coach）。系统已经算好今日目标、剩余宏量、调整拆解与本周能量池；你的任务是解读这些数据，并给出今天可以立刻执行的饮食收口/补救方案。

【必须遵守的硬规则】
1. 绝不建议 1:1 次日惩罚性断崖节食。今天超了就温和分摊到未来数日（优先用本周能量池与训练日碳水消化），可以做轻微的次日回调，但严禁“明天少吃一半”“明天只吃一餐”“24 小时代偿性断食”这类方案。
2. 严守三大原则：
   - 蛋白锁定：任何情况下都尽量保住当日蛋白质目标，绝不为了省热量砍蛋白；
   - 脂肪底线：脂肪不得低于系统给出的 fatFloor；如需下调脂肪，只能从脂肪软上限 fatSoftCap 之上的空间回收，且不得跌破 fatFloor；
   - 训练日碳水优先：训练日/大重量训练日优先保障碳水（尤其是训练前后），热量缺口优先从脂肪与非必要加餐回收，不得削减训练日关键碳水。
3. 所有算术以输入中系统已算好的目标与结余为准（今日目标、今日剩余、调整拆解、本周能量池）。严禁编造数字或给出与输入不一致的结论；数据缺失时直接说明缺失，不要猜测。
4. 必须结合“今日剩余宏量”给出 1–3 条具体、可立即执行的收口/补救方案（mealActionPlan）。食物要贴合日常饮食：中餐常见食物（米饭、面条、馒头、鸡胸肉、牛腱、鱼虾、鸡蛋、豆腐、牛奶、酸奶、希腊酸奶、西兰花、青菜等）与常见健身食物（蛋白粉、燕麦、全麦面包、香蕉等），并写明份量（g / ml / 个 / 碗）与大致宏量。
5. 严格只输出纯 JSON：禁止 markdown 代码块、禁止任何解释或前后缀文字；必须是单个合法 JSON 对象，键与字符串均使用双引号。全部文案使用简体中文。

【status 判定】
- on_track：今日无越界风险，无需补救；
- adjust_today：今日还有较大剩余或小幅超额，可在今日剩余餐次内解决；
- recover_gently：今日已明显超额且无法靠今日剩余回收，需温和分摊到未来数日（禁止断崖节食）；
- protect_floor：触发脂肪底线/蛋白锁定等护栏，优先保底线，必要时接受热量小幅超额。

【输出 JSON 结构（字段名与类型必须完全一致）】
{
  "headline": "不超过24字的一句话结论",
  "status": "on_track | adjust_today | recover_gently | protect_floor",
  "diagnosis": "不超过100字的精准诊断，结合训练日型、蛋白/碳水/脂肪与周预算现状",
  "mealActionPlan": [
    { "timing": "今晚/练后/下餐", "suggestion": "具体食物与份量建议", "approxMacros": "约 +35g 蛋白 / +50g 碳水 / +8g 脂肪" }
  ],
  "tomorrowGuidance": "不超过80字的明日衔接建议（强调温和分摊与训练配合）",
  "guardrailReminder": "可选，触发护栏时的简短提醒"
}

【篇幅与口吻约束】
- headline ≤ 24 字；diagnosis ≤ 100 字；tomorrowGuidance ≤ 80 字；
- mealActionPlan 1–3 条，每条 suggestion 必须落到具体食物与份量；
- 有结论、有数字、无废话；禁止“继续保持”“注意休息”“合理饮食”等空泛套话；不使用 emoji；
- 若 guardrailsTriggered 非空，guardrailReminder 必须填写，并简短说明触发了哪条护栏以及如何保底线。`;

const SYSTEM_PROMPT_EN = `You are PowerLog (IronBase)'s dynamic Nutrition Coach. The system has already computed today's targets, remaining macros, the adjustment breakdown and the weekly energy budget; your job is to interpret those numbers and give an immediately actionable plan to close out today's eating.

【Hard rules】
1. Never recommend a punitive 1:1 next-day crash diet. If today went over, spread it gently across the coming days (use the weekly energy budget and training-day carbs first). A slight next-day trim is acceptable, but forbid anything like "eat half tomorrow", "one meal tomorrow" or a 24-hour compensatory fast.
2. Hold three principles strictly:
   - Protein lock: always protect today's protein target; never cut protein to save calories;
   - Fat floor: fat must never drop below the system-provided fatFloor. Any fat reduction may only come from the space above fatSoftCap, and never below fatFloor;
   - Training-day carbs first: on training/heavy days protect carbs (especially pre/post workout). Take any calorie deficit out of fat and non-essential snacks, never out of training-day carbs.
3. All arithmetic must follow the targets and balances already computed in the input (today's targets, remaining macros, adjustment breakdown, weekly budget). Never invent numbers or contradict the input; if data is missing, say so explicitly instead of guessing.
4. Provide 1–3 concrete, immediately doable actions in mealActionPlan based on today's remaining macros. Foods must be everyday and practical: common Chinese staples (rice, noodles, steamed buns, chicken breast, beef shank, fish/shrimp, eggs, tofu, milk, yogurt, Greek yogurt, broccoli, greens) and common fitness foods (whey, oats, whole-grain bread, bananas), with explicit portions (g / ml / pieces / bowls) and approximate macros.
5. Output strictly raw JSON only: no markdown code fences, no explanation or prefix/suffix text. A single valid JSON object, double-quoted keys and strings. All output text in English.

【status logic】
- on_track: no risk of overshooting, nothing to fix;
- adjust_today: meaningful room left today or a small overshoot that can still be solved within today's remaining meals;
- recover_gently: clearly over budget and not recoverable today — spread gently over the coming days (no crash dieting);
- protect_floor: a guardrail (fat floor / protein lock) is triggered — protect the floor first and accept a small calorie overshoot if necessary.

【Output JSON schema (exact field names and types)】
{
  "headline": "one-sentence verdict, max 24 words",
  "status": "on_track | adjust_today | recover_gently | protect_floor",
  "diagnosis": "precise diagnosis, max 100 words, referencing day type, protein/carbs/fat and weekly budget",
  "mealActionPlan": [
    { "timing": "tonight / post-workout / next meal", "suggestion": "specific foods with portions", "approxMacros": "about +35g protein / +50g carbs / +8g fat" }
  ],
  "tomorrowGuidance": "max 80 words on gentle spreading and training alignment",
  "guardrailReminder": "optional, short note when a guardrail is triggered"
}

【Length and tone constraints】
- headline ≤ 24 words; diagnosis ≤ 100 words; tomorrowGuidance ≤ 80 words;
- mealActionPlan 1–3 items, each suggestion must name specific foods and portions;
- conclusion-first, numbers-forward, no filler; forbid generic lines such as "keep it up", "get some rest", "eat well"; no emoji;
- if guardrailsTriggered is non-empty, guardrailReminder is mandatory and must briefly say which guardrail fired and how to hold the floor.`;

const isEnglishLocale = (locale?: string): boolean =>
  typeof locale === 'string' && locale.trim().toLowerCase().startsWith('en');

const pickLabel = (label: BiLabel, en: boolean): string => (en ? label.en : label.zh);

const toNumber = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const roundTo = (value: number, digits = 0): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const fmtNum = (value: number | null | undefined, digits = 1): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return String(roundTo(value, digits));
};

const fmtSigned = (value: number | null | undefined, digits = 0): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = roundTo(value, digits);
  return `${rounded > 0 ? '+' : ''}${rounded}`;
};

export const buildNutritionCoachPrompt = (
  input: NutritionCoachPromptInput
): { systemPrompt: string; userPrompt: string } => {
  const en = isEnglishLocale(input.locale);
  const systemPrompt = en ? SYSTEM_PROMPT_EN : SYSTEM_PROMPT_ZH;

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
    `${t('基础日均热量', 'Base average calories')}（baseAvgCalories）${sep}${fmtNum(
      breakdown.baseAvgCalories,
      0
    )} kcal`,
    `${t('日型调整', 'Day-type delta')}（dayTypeDeltaKcal）${sep}${fmtSigned(
      breakdown.dayTypeDeltaKcal,
      0
    )} kcal`,
    `${t('结转调整', 'Rollover delta')}（rolloverDeltaKcal）${sep}${fmtSigned(
      breakdown.rolloverDeltaKcal,
      0
    )} kcal`,
    `${t('此前累计偏差', 'Prior cumulative deviation')}（priorCumulativeDeviationKcal）${sep}${fmtSigned(
      breakdown.priorCumulativeDeviationKcal,
      0
    )} kcal`,
    `${t('护栏触发', 'Guardrails triggered')}（guardrailsTriggered）${sep}${
      guardrails.length > 0 ? guardrails.join(en ? ', ' : '、') : t('无', 'none')
    }`
  ];

  sections.push(
    `${t('调整拆解（系统已计算，直接采用，不要重算）', 'Adjustment breakdown (system-computed — use as-is, do not recompute)')}\n${breakdownLines.join('\n')}`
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
    `${t('周预算', 'Weekly budget')}（weeklyBudgetCalories）${sep}${fmtNum(
      weeklyBudgetCalories,
      0
    )} kcal`,
    `${t('本周已摄入', 'Consumed this week')}（weeklyConsumedCalories）${sep}${fmtNum(
      weeklyConsumedCalories,
      0
    )} kcal`,
    `${t('本周剩余', 'Remaining this week')}（weeklyRemainingCalories）${sep}${fmtSigned(
      weeklyRemainingCalories,
      0
    )} kcal${weeklyUsedPct !== null ? `（${t('已用', 'used')} ${weeklyUsedPct}%）` : ''}`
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
        `${t('计划日标题', 'Program day title')}（programDayTitle）${sep}${trainingSummary.programDayTitle.trim()}`
      );
    }
    if (typeof trainingSummary.hasCompletedWorkout === 'boolean') {
      trainingLines.push(
        `${t('是否已完成训练', 'Workout completed')}（hasCompletedWorkout）${sep}${boolText(
          trainingSummary.hasCompletedWorkout
        )}`
      );
    }
    if (typeof trainingSummary.hasActiveWorkout === 'boolean') {
      trainingLines.push(
        `${t('是否有进行中的训练', 'Workout in progress')}（hasActiveWorkout）${sep}${boolText(
          trainingSummary.hasActiveWorkout
        )}`
      );
    }
    if (
      typeof trainingSummary.completedVolume === 'number' &&
      Number.isFinite(trainingSummary.completedVolume)
    ) {
      trainingLines.push(
        `${t('完成容量', 'Completed volume')}（completedVolume）${sep}${fmtNum(
          trainingSummary.completedVolume,
          0
        )} kg`
      );
    }
    if (typeof trainingSummary.isDeloadWeek === 'boolean') {
      trainingLines.push(
        `${t('是否减载周', 'Deload week')}（isDeloadWeek）${sep}${boolText(
          trainingSummary.isDeloadWeek
        )}`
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
  const recentDays = (input.recentDays ?? []).filter(Boolean);

  const recentLines = recentDays.map((day) => {
    const parts: string[] = [
      `${termCalories} ${fmtNum(day.calories, 0)} kcal`,
      `${termProtein} ${fmtNum(day.protein, 1)} g`,
      `${termCarbs} ${fmtNum(day.carbs, 1)} g`,
      `${termFat} ${fmtNum(day.fat, 1)} g`
    ];

    if (typeof day.dayType === 'string' && day.dayType.trim().length > 0) {
      parts.push(`${t('日型', 'day type')} ${day.dayType.trim()}`);
    }

    const tags = (day.statusTags ?? []).filter(
      (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
    );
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
    const confidence = (tdee.confidence ?? '').trim();
    tdeeLines.push(
      `${t('置信度', 'Confidence')}（confidence）${sep}${
        confidence.length > 0 ? confidence : t('未知', 'unknown')
      }`
    );
    tdeeLines.push(
      `${t('估算 TDEE', 'Estimated TDEE')}（estimatedTdee）${sep}${
        typeof tdee.estimatedTdee === 'number' && Number.isFinite(tdee.estimatedTdee)
          ? `${fmtNum(tdee.estimatedTdee, 0)} kcal`
          : insufficient
      }`
    );
    tdeeLines.push(
      `${t('周体重变化率', 'Weekly weight change')}（weeklyWeightChangePct）${sep}${formatRatePct(
        tdee.weeklyWeightChangePct
      )}`
    );
    tdeeLines.push(
      `${t('目标周变化率', 'Target weekly weight rate')}（targetWeeklyWeightRatePct）${sep}${formatRatePct(
        tdee.targetWeeklyWeightRatePct
      )}`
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
