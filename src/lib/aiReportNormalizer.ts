/**
 * aiReportNormalizer.ts
 *
 * 严格、零崩溃、向前兼容的 AI 报告归一化层：
 * - 既兼容 v1 旧缓存（DailyStrengthAnalysis 旧结构），也兼容 v2 新模板。
 * - 供 WorkoutSummaryScreen.tsx 与 WeeklyReviewScreen.tsx 共用。
 * - 纯函数、无 React/React Native 依赖，便于单元测试。
 */

/* -------------------------------------------------------------------------- */
/*                                 工具函数                                    */
/* -------------------------------------------------------------------------- */

/**
 * 清洗意外的 Markdown 标记：
 * - 非字符串返回空串
 * - 去除首尾空白、``` 代码围栏、**加粗** / __加粗__ 标记、行首 "# " 标题符号
 */
export const stripAccidentalMarkdown = (text: unknown): string => {
  if (typeof text !== 'string') return '';

  let result = text;

  // 1. 独立成行的代码围栏（``` 或 ```json 等）
  result = result.replace(/^[ \t]*```[A-Za-z0-9_+-]*[ \t]*\r?$/gm, '');
  // 2. 剩余的行内 / 残留 ``` 标记
  result = result.replace(/```[A-Za-z0-9_+-]*/g, '');

  // 3. **加粗** / __加粗__ ，保留内部文本
  result = result.replace(/\*\*([\s\S]*?)\*\*/g, '$1');
  result = result.replace(/__([\s\S]*?)__/g, '$1');
  // 4. 残留的加粗符号
  result = result.replace(/\*\*|__/g, '');

  // 5. 行首标题符号（"# 标题" / "## 标题" ...）
  result = result
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]*#+[ \t]+/, ''))
    .join('\n');

  return result.trim();
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asRecord = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};

const parseJsonObject = (raw: string): Record<string, unknown> | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const attempts: string[] = [trimmed];
  const cleaned = stripAccidentalMarkdown(trimmed);
  if (cleaned && cleaned !== trimmed) attempts.push(cleaned);
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const extracted = cleaned.slice(firstBrace, lastBrace + 1);
    if (extracted && !attempts.includes(extracted)) attempts.push(extracted);
  }

  for (const candidate of attempts) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isRecord(parsed)) return parsed;
    } catch {
      // 继续尝试下一种候选文本
    }
  }

  return null;
};

const parseMaybeJsonObject = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw === 'string') return parseJsonObject(raw);
  return isRecord(raw) ? raw : null;
};

const DEFAULT_SCORE = 7;

/**
 * 评分钳制：
 * - 缺省 / 非法值 → 默认 7
 * - 模型误返回 11–100 → Math.round(v / 10)
 * - 最终钳制到 1..10 的整数
 */
const clampScore = (value: unknown): number => {
  let numeric: number | null = null;

  if (typeof value === 'number' && Number.isFinite(value)) {
    numeric = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) numeric = parsed;
  }

  if (numeric === null) return DEFAULT_SCORE;

  let scaled = numeric;
  if (scaled >= 11 && scaled <= 100) {
    scaled = scaled / 10;
  }

  const rounded = Math.round(scaled);
  if (!Number.isFinite(rounded)) return DEFAULT_SCORE;

  return Math.min(10, Math.max(1, rounded));
};

const toFiniteNumber = (value: unknown, fallback: number): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};

/**
 * 将输入宽松解析为有限数字；无法解析时返回 null。
 */
const toFiniteNumberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

/**
 * 范围校验后的整数取值：不在 [min, max] 内或非有限数字时返回 undefined。
 */
const pickRangedInt = (
  value: unknown,
  min: number,
  max: number,
): number | undefined => {
  const numeric = toFiniteNumberOrNull(value);
  if (numeric === null) return undefined;
  const rounded = Math.round(numeric);
  if (!Number.isFinite(rounded)) return undefined;
  if (rounded < min || rounded > max) return undefined;
  return rounded;
};

/**
 * 范围校验后的小数取值（按指定小数位四舍五入）：不在 [min, max] 内时返回 undefined。
 */
const pickRangedDecimal = (
  value: unknown,
  min: number,
  max: number,
  decimals: number,
): number | undefined => {
  const numeric = toFiniteNumberOrNull(value);
  if (numeric === null) return undefined;
  if (numeric < min || numeric > max) return undefined;
  const factor = 10 ** decimals;
  const rounded = Math.round(numeric * factor) / factor;
  if (!Number.isFinite(rounded)) return undefined;
  if (rounded < min || rounded > max) return undefined;
  return rounded;
};

const toStringArray = (value: unknown): string[] => {
  if (typeof value === 'string') {
    const cleaned = stripAccidentalMarkdown(value);
    return cleaned ? [cleaned] : [];
  }

  if (!Array.isArray(value)) return [];

  const out: string[] = [];
  for (const item of value) {
    const cleaned = stripAccidentalMarkdown(item);
    if (cleaned) out.push(cleaned);
  }
  return out;
};

const pickEnum = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T => {
  if (typeof value === 'string') {
    const candidate = value.trim() as T;
    if ((allowed as readonly string[]).includes(candidate)) return candidate;
  }
  return fallback;
};

const toBoolean = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0;
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase();
    return lowered === 'true' || lowered === '1' || lowered === 'yes';
  }
  return false;
};

/* -------------------------------------------------------------------------- */
/*                              单日复盘类型定义                                */
/* -------------------------------------------------------------------------- */

export type DailyReadinessTag =
  | 'on_track'
  | 'conservative'
  | 'fatigue_warning'
  | 'deload_executed';

export type DailyAdjustmentAction = 'increase' | 'hold' | 'reduce' | 'swap';

export interface NormalizedDailyAnalysisV2 {
  schemaVersion: 2;
  verdict: string;
  readinessTag: DailyReadinessTag;
  scores: { execution: number; stimulus: number; safetyAndFatigue: number };
  liftHighlights: Array<{ lift: string; note: string }>;
  trainingQuality: string;
  fatigueAndRisk: string;
  nextSessionAdjustments: Array<{
    exercise: string;
    action: DailyAdjustmentAction;
    prescription: string;
    reason: string;
  }>;
  nextFocus: string;
}

export interface NormalizedDailyAnalysisLegacy {
  schemaVersion: 1;
  oneLineConclusion: string;
  completionAnalysis: string;
  stimulusAnalysis: string;
  intensityAnalysis: string;
  fatigueAndRiskAnalysis: string;
  goalMatchAnalysis: string;
  nextSessionAdjustments: Array<{
    exercise: string;
    recommendation: string;
    reason: string;
  }>;
  scores: {
    completion: number;
    stimulusEffectiveness: number;
    intensityRationality: number;
    fatigueControl: number;
    exerciseStructure: number;
  };
  structuredSummary: {
    identifiedGoal: string;
    effectiveSets: number;
    mainStimulus: string[];
    keyRisks: string[];
    nextFocus: string;
    libraryNote: string;
  };
}

export type NormalizedDailyAnalysis =
  | NormalizedDailyAnalysisV2
  | NormalizedDailyAnalysisLegacy;

const DAILY_READINESS_TAGS = [
  'on_track',
  'conservative',
  'fatigue_warning',
  'deload_executed',
] as const;

const DAILY_ADJUSTMENT_ACTIONS = ['increase', 'hold', 'reduce', 'swap'] as const;

/* -------------------------------------------------------------------------- */
/*                              单日复盘归一化                                  */
/* -------------------------------------------------------------------------- */

const isDailyV2Candidate = (obj: Record<string, unknown>): boolean => {
  if (obj.schemaVersion === 2) return true;
  const scoresRaw = asRecord(obj.scores);
  return (
    (typeof obj.verdict === 'string' && scoresRaw.execution !== undefined) ||
    typeof obj.trainingQuality === 'string' ||
    Array.isArray(obj.liftHighlights)
  );
};

const isDailyV1Candidate = (obj: Record<string, unknown>): boolean =>
  obj.oneLineConclusion !== undefined ||
  obj.completionAnalysis !== undefined ||
  obj.structuredSummary !== undefined;

const normalizeDailyV2 = (
  obj: Record<string, unknown>,
): NormalizedDailyAnalysisV2 => {
  const scoresRaw = asRecord(obj.scores);

  const liftHighlightsRaw = Array.isArray(obj.liftHighlights)
    ? obj.liftHighlights
    : [];
  const liftHighlights: NormalizedDailyAnalysisV2['liftHighlights'] = [];
  for (const item of liftHighlightsRaw) {
    const record = asRecord(item);
    const lift = stripAccidentalMarkdown(record.lift);
    const note = stripAccidentalMarkdown(record.note);
    if (!lift && !note) continue;
    liftHighlights.push({ lift, note });
  }

  const adjustmentsRaw = Array.isArray(obj.nextSessionAdjustments)
    ? obj.nextSessionAdjustments
    : [];
  const nextSessionAdjustments: NormalizedDailyAnalysisV2['nextSessionAdjustments'] =
    [];
  for (const item of adjustmentsRaw) {
    const record = asRecord(item);
    const exercise = stripAccidentalMarkdown(record.exercise);
    const prescription = stripAccidentalMarkdown(record.prescription);
    const reason = stripAccidentalMarkdown(record.reason);
    if (!exercise && !prescription && !reason) continue;
    nextSessionAdjustments.push({
      exercise,
      action: pickEnum(record.action, DAILY_ADJUSTMENT_ACTIONS, 'hold'),
      prescription,
      reason,
    });
  }

  return {
    schemaVersion: 2,
    verdict: stripAccidentalMarkdown(obj.verdict),
    readinessTag: pickEnum(obj.readinessTag, DAILY_READINESS_TAGS, 'on_track'),
    scores: {
      execution: clampScore(scoresRaw.execution),
      stimulus: clampScore(scoresRaw.stimulus),
      safetyAndFatigue: clampScore(scoresRaw.safetyAndFatigue),
    },
    liftHighlights,
    trainingQuality: stripAccidentalMarkdown(obj.trainingQuality),
    fatigueAndRisk: stripAccidentalMarkdown(obj.fatigueAndRisk),
    nextSessionAdjustments,
    nextFocus: stripAccidentalMarkdown(obj.nextFocus),
  };
};

const normalizeDailyV1 = (
  obj: Record<string, unknown>,
): NormalizedDailyAnalysisLegacy => {
  const scoresRaw = asRecord(obj.scores);
  const summaryRaw = asRecord(obj.structuredSummary);

  const adjustmentsRaw = Array.isArray(obj.nextSessionAdjustments)
    ? obj.nextSessionAdjustments
    : [];
  const nextSessionAdjustments: NormalizedDailyAnalysisLegacy['nextSessionAdjustments'] =
    [];
  for (const item of adjustmentsRaw) {
    const record = asRecord(item);
    const exercise = stripAccidentalMarkdown(record.exercise);
    const recommendation = stripAccidentalMarkdown(record.recommendation);
    const reason = stripAccidentalMarkdown(record.reason);
    if (!exercise && !recommendation && !reason) continue;
    nextSessionAdjustments.push({ exercise, recommendation, reason });
  }

  const effectiveSetsRaw = toFiniteNumber(summaryRaw.effectiveSets, 0);

  return {
    schemaVersion: 1,
    oneLineConclusion: stripAccidentalMarkdown(obj.oneLineConclusion),
    completionAnalysis: stripAccidentalMarkdown(obj.completionAnalysis),
    stimulusAnalysis: stripAccidentalMarkdown(obj.stimulusAnalysis),
    intensityAnalysis: stripAccidentalMarkdown(obj.intensityAnalysis),
    fatigueAndRiskAnalysis: stripAccidentalMarkdown(obj.fatigueAndRiskAnalysis),
    goalMatchAnalysis: stripAccidentalMarkdown(obj.goalMatchAnalysis),
    nextSessionAdjustments,
    scores: {
      completion: clampScore(scoresRaw.completion),
      stimulusEffectiveness: clampScore(scoresRaw.stimulusEffectiveness),
      intensityRationality: clampScore(scoresRaw.intensityRationality),
      fatigueControl: clampScore(scoresRaw.fatigueControl),
      exerciseStructure: clampScore(scoresRaw.exerciseStructure),
    },
    structuredSummary: {
      identifiedGoal: stripAccidentalMarkdown(summaryRaw.identifiedGoal),
      effectiveSets: Math.max(0, Math.round(effectiveSetsRaw)),
      mainStimulus: toStringArray(summaryRaw.mainStimulus),
      keyRisks: toStringArray(summaryRaw.keyRisks),
      nextFocus: stripAccidentalMarkdown(summaryRaw.nextFocus),
      libraryNote: stripAccidentalMarkdown(summaryRaw.libraryNote),
    },
  };
};

export const normalizeDailyStrengthAnalysis = (
  raw: unknown,
): NormalizedDailyAnalysis | null => {
  const obj = parseMaybeJsonObject(raw);
  if (!obj) return null;

  if (isDailyV2Candidate(obj)) {
    return normalizeDailyV2(obj);
  }

  if (isDailyV1Candidate(obj)) {
    return normalizeDailyV1(obj);
  }

  return null;
};

/* -------------------------------------------------------------------------- */
/*                                 周报类型定义                                 */
/* -------------------------------------------------------------------------- */

export type WeeklyDeloadLevel = 'none' | 'local_reduce' | 'reactive_deload';

export interface NormalizedNutritionCalibrationTargets {
  calorieTarget?: number;
  proteinTarget?: number;
  fatTarget?: number;
  carbTarget?: number;
  trainingDayCalorieBoostPct?: number;
}

export interface NormalizedNutritionCalibration {
  needed: boolean;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
  summaryDeltaText?: string;
  proposedTargets?: NormalizedNutritionCalibrationTargets;
}

export interface NormalizedWeeklyReview {
  schemaVersion: 1 | 2;
  weekSummary: string;
  liftAnalysis: Array<{
    lift: string;
    assessment: string;
    trend: 'up' | 'stable' | 'down';
  }>;
  volumeTrend: 'increasing' | 'stable' | 'decreasing';
  volumeAndMuscleCheck?: string;
  bodyCompAndNutrition?: string;
  fatigueSigns: string[];
  suggestions: Array<{ type: string; content: string }>;
  deloadRecommendation: {
    needed: boolean;
    level: WeeklyDeloadLevel;
    reasoning: string;
    prescription?: string;
  };
  nutritionCalibration?: NormalizedNutritionCalibration;
  nextWeekFocus: string;
}

const WEEKLY_LIFT_TRENDS = ['up', 'stable', 'down'] as const;
const WEEKLY_VOLUME_TRENDS = ['increasing', 'stable', 'decreasing'] as const;
const WEEKLY_DELOAD_LEVELS = [
  'none',
  'local_reduce',
  'reactive_deload',
] as const;
const NUTRITION_CALIBRATION_CONFIDENCES = ['high', 'medium', 'low'] as const;

/* -------------------------------------------------------------------------- */
/*                                周报归一化                                   */
/* -------------------------------------------------------------------------- */

const normalizeNutritionCalibration = (
  raw: unknown,
): NormalizedNutritionCalibration | undefined => {
  if (!isRecord(raw)) return undefined;

  const needed = toBoolean(raw.needed);
  const confidence = pickEnum(
    raw.confidence,
    NUTRITION_CALIBRATION_CONFIDENCES,
    'low',
  );
  const reasoning = stripAccidentalMarkdown(raw.reasoning);
  const summaryDeltaText = stripAccidentalMarkdown(raw.summaryDeltaText);

  const proposedTargets: NormalizedNutritionCalibrationTargets = {};

  if (isRecord(raw.proposedTargets)) {
    const targetsRaw = raw.proposedTargets;

    const calorieTarget = pickRangedInt(targetsRaw.calorieTarget, 800, 8000);
    if (calorieTarget !== undefined) proposedTargets.calorieTarget = calorieTarget;

    const proteinTarget = pickRangedInt(targetsRaw.proteinTarget, 40, 400);
    if (proteinTarget !== undefined) proposedTargets.proteinTarget = proteinTarget;

    const fatTarget = pickRangedInt(targetsRaw.fatTarget, 20, 250);
    if (fatTarget !== undefined) proposedTargets.fatTarget = fatTarget;

    const carbTarget = pickRangedInt(targetsRaw.carbTarget, 0, 1000);
    if (carbTarget !== undefined) proposedTargets.carbTarget = carbTarget;

    const trainingDayCalorieBoostPct = pickRangedDecimal(
      targetsRaw.trainingDayCalorieBoostPct,
      0,
      0.3,
      2,
    );
    if (trainingDayCalorieBoostPct !== undefined) {
      proposedTargets.trainingDayCalorieBoostPct = trainingDayCalorieBoostPct;
    }
  }

  const hasProposedTargets = Object.keys(proposedTargets).length > 0;

  // 仅当 reasoning 非空或存在有效 proposedTargets 时才挂载
  if (!reasoning && !hasProposedTargets) return undefined;

  return {
    needed,
    confidence,
    reasoning,
    ...(summaryDeltaText ? { summaryDeltaText } : {}),
    ...(hasProposedTargets ? { proposedTargets } : {}),
  };
};

export const normalizeWeeklyReview = (
  raw: unknown,
): NormalizedWeeklyReview | null => {
  const obj = parseMaybeJsonObject(raw);
  if (!obj) return null;

  const weekSummary = stripAccidentalMarkdown(obj.weekSummary);

  const liftAnalysisRaw = Array.isArray(obj.liftAnalysis)
    ? obj.liftAnalysis
    : [];
  const liftAnalysis: NormalizedWeeklyReview['liftAnalysis'] = [];
  for (const item of liftAnalysisRaw) {
    const record = asRecord(item);
    const lift = stripAccidentalMarkdown(record.lift);
    const assessment = stripAccidentalMarkdown(record.assessment);
    if (!lift && !assessment) continue;
    liftAnalysis.push({
      lift,
      assessment,
      trend: pickEnum(record.trend, WEEKLY_LIFT_TRENDS, 'stable'),
    });
  }

  const volumeTrend = pickEnum(
    obj.volumeTrend,
    WEEKLY_VOLUME_TRENDS,
    'stable',
  );

  const volumeAndMuscleCheck = stripAccidentalMarkdown(
    obj.volumeAndMuscleCheck,
  );
  const bodyCompAndNutrition = stripAccidentalMarkdown(
    obj.bodyCompAndNutrition,
  );
  const fatigueSigns = toStringArray(obj.fatigueSigns);

  const suggestionsRaw = Array.isArray(obj.suggestions) ? obj.suggestions : [];
  const suggestions: NormalizedWeeklyReview['suggestions'] = [];
  for (const item of suggestionsRaw) {
    const record = asRecord(item);
    const type = stripAccidentalMarkdown(record.type);
    const content = stripAccidentalMarkdown(record.content);
    if (!type && !content) continue;
    suggestions.push({ type, content });
  }

  const deloadRaw = asRecord(obj.deloadRecommendation);
  const needed = toBoolean(deloadRaw.needed);
  const level = pickEnum(
    deloadRaw.level,
    WEEKLY_DELOAD_LEVELS,
    needed ? 'reactive_deload' : 'none',
  );
  const reasoning = stripAccidentalMarkdown(deloadRaw.reasoning);
  const prescription = stripAccidentalMarkdown(deloadRaw.prescription);

  const deloadRecommendation: NormalizedWeeklyReview['deloadRecommendation'] = {
    needed,
    level,
    reasoning,
    ...(prescription ? { prescription } : {}),
  };

  const nutritionCalibration = normalizeNutritionCalibration(
    obj.nutritionCalibration,
  );

  const nextWeekFocus = stripAccidentalMarkdown(obj.nextWeekFocus);

  const schemaVersion: 1 | 2 =
    obj.schemaVersion === 2 ||
    Boolean(volumeAndMuscleCheck || bodyCompAndNutrition || prescription)
      ? 2
      : 1;

  if (!weekSummary && liftAnalysis.length === 0 && suggestions.length === 0) {
    return null;
  }

  return {
    schemaVersion,
    weekSummary,
    liftAnalysis,
    volumeTrend,
    ...(volumeAndMuscleCheck ? { volumeAndMuscleCheck } : {}),
    ...(bodyCompAndNutrition ? { bodyCompAndNutrition } : {}),
    fatigueSigns,
    suggestions,
    deloadRecommendation,
    ...(nutritionCalibration ? { nutritionCalibration } : {}),
    nextWeekFocus,
  };
};
