import { Hono } from 'hono';
import { z } from 'zod';

import type { Env } from '../index';
import { AIValidationError, createAIHandler } from '../lib/aiHandler';
import { buildDailyStrengthAnalysisPrompt } from '../prompts/dailyStrengthAnalysis';
import { buildWorkoutSuggestionPrompt, buildNutritionTagsPrompt } from '../prompts/workoutSuggestion';
import { buildNutritionParsePrompt } from '../prompts/nutritionParse';
import { buildNutritionCoachPrompt } from '../prompts/nutritionCoach';
import type { NutritionCoachPromptInput } from '../prompts/nutritionCoach';
import { buildWeeklyReviewPrompt } from '../prompts/weeklyReview';
import { buildPlanGenerationPrompt } from '../prompts/planGeneration';
import { buildPlanParsePrompt } from '../prompts/planParse';
import { buildFatigueAdjustmentPrompt } from '../prompts/fatigueAdjustment';
import { buildFormAnalysisPrompt } from '../prompts/formAnalysis';
import {
  createGeminiProvider,
  DEFAULT_GEMINI_FLASH_MODEL,
  DEFAULT_GEMINI_PRO_MODEL,
} from '../services/gemini';
import type { ChatMessage } from '../services/gemini';

const createFlashProvider = (apiKey: string, env: Env) =>
  createGeminiProvider(apiKey, {
    baseUrl: env.GEMINI_API_BASE_URL,
    model: env.GEMINI_FLASH_MODEL ?? DEFAULT_GEMINI_FLASH_MODEL,
    fallbackModels: ['gemini-4-hydrogen', 'gemini-flash-latest'],
    tier: 'flash',
    timeoutMs: 35_000,
    totalTimeoutMs: 55_000,
  });

const createProProvider = (
  apiKey: string,
  env: Env,
  timeouts: { timeoutMs?: number; totalTimeoutMs?: number } = {},
) =>
  createGeminiProvider(apiKey, {
    baseUrl: env.GEMINI_API_BASE_URL,
    model: env.GEMINI_PRO_MODEL ?? DEFAULT_GEMINI_PRO_MODEL,
    fallbackModel: env.GEMINI_FLASH_MODEL ?? DEFAULT_GEMINI_FLASH_MODEL,
    fallbackModels: ['gemini-4-hydrogen', 'gemini-3.1-pro-preview'],
    tier: 'pro',
    timeoutMs: timeouts.timeoutMs ?? 50_000,
    totalTimeoutMs: timeouts.totalTimeoutMs ?? 85_000,
  });

export const aiRoutes = new Hono<{ Bindings: Env }>();

// --- Schemas ---

const dailyStrengthAnalysisSchema = z.object({
  session: z.object({
    durationSeconds: z.number(),
    totalVolume: z.number(),
    completionRate: z.number(),
    perceivedGoal: z.enum(['hypertrophy', 'strength', 'powerbuilding', 'fat_loss_maintenance', 'technique', 'recovery', 'unknown']).optional(),
    notes: z.string().max(2000).optional(),
    currentPhase: z.string().max(40).optional(),
    weekNumber: z.number().int().positive().max(100).optional(),
  }),
  exercises: z.array(z.object({
    nameEn: z.string().max(120),
    nameZh: z.string().max(120),
    category: z.string().max(40).optional(),
    liftFamily: z.string().max(40).optional(),
    role: z.string().max(40),
    muscleGroups: z.array(z.string().max(60)).max(20).optional(),
    sets: z.array(z.object({
      setNumber: z.number(),
      plannedWeight: z.number().optional(),
      actualWeight: z.number().optional(),
      plannedReps: z.number().optional(),
      actualReps: z.number().optional(),
      plannedRpe: z.number().optional(),
      actualRpe: z.number().optional(),
      rir: z.number().optional(),
      completed: z.boolean(),
      isWarmup: z.boolean().optional(),
      notes: z.string().max(500).optional(),
    })).max(50),
  })).max(50),
  history: z.array(z.object({
    date: z.string().max(30),
    exerciseNameEn: z.string().max(120),
    exerciseNameZh: z.string().max(120),
    topWeight: z.number().optional(),
    topReps: z.number().optional(),
    avgRpe: z.number().optional(),
    setsCompleted: z.number().optional(),
    setsTotal: z.number().optional(),
    notes: z.string().max(500).optional(),
  })).max(100).optional(),
  formAnalyses: z.array(z.object({
    exerciseNameEn: z.string().max(120),
    exerciseNameZh: z.string().max(120),
    liftFamily: z.string().max(40),
    setNumber: z.number().nullable().optional(),
    weightKg: z.number().nullable().optional(),
    repCount: z.number(),
    velocityLossPct: z.number().nullable().optional(),
    firstRepMcvMs: z.number().nullable().optional(),
    lastRepMcvMs: z.number().nullable().optional(),
    suggestedRpe: z.number().nullable().optional(),
    actualRpeAtSave: z.number().nullable().optional(),
    depthPassRate: z.number().nullable().optional(),
    avgTorsoLeanDeg: z.number().nullable().optional(),
    trackingMode: z.string().max(40).nullable().optional(),
    avgConfidence: z.number().min(0).max(100).nullable().optional(),
    warnings: z.array(z.string().max(120)).max(10).optional(),
    flagSummary: z.record(z.string().max(64), z.number()).refine(
      (obj) => Object.keys(obj).length <= 32,
      { message: 'flagSummary has too many entries' },
    ).optional(),
  })).max(50).optional(),
  recovery: z.object({
    sleepQuality: z.string().max(120).optional(),
    soreness: z.string().max(120).optional(),
    stress: z.string().max(120).optional(),
    painNotes: z.string().max(500).optional(),
  }).optional(),
  recentNutrition: z.object({
    todayDayType: z.string().max(30).optional(),
    todayCalories: z.number().optional(),
    todayCalorieTarget: z.number().optional(),
    todayProtein: z.number().optional(),
    todayProteinTarget: z.number().optional(),
    todayCarbs: z.number().optional(),
    todayCarbTarget: z.number().optional(),
    todayFat: z.number().optional(),
    todayFatTarget: z.number().optional(),
    todayFatFloor: z.number().optional(),
    avg3dCalorieDelta: z.number().optional(),
    lowFatDaysLast3: z.number().optional(),
    recentTags: z.array(z.string().max(50)).max(20).optional(),
  }).optional(),
  athleteContext: z.string().max(8000).optional(),
});

const workoutSuggestionSchema = z.object({
  exerciseNameEn: z.string().max(120),
  exerciseNameZh: z.string().max(120),
  exerciseRole: z.string().max(40),
  completedSets: z.array(z.object({
    setNumber: z.number(),
    weight: z.number(),
    reps: z.number(),
    rpe: z.number(),
  })).max(50),
  plannedWeight: z.number().optional(),
  plannedReps: z.number().optional(),
  plannedRpe: z.number().optional(),
  currentPhase: z.string().max(40).optional(),
  athleteContext: z.string().max(8000).optional(),
});

const fatigueAdjustmentPreviewSetSchema = z.object({
  plannedSetId: z.string().min(1).max(128),
  weekNumber: z.number().optional(),
  weekPhase: z.string().max(40).optional(),
  dayNumber: z.number().optional(),
  scheduledDate: z.string().max(30).optional(),
  exerciseName: z.string().max(120).optional(),
  liftFamily: z.string().max(40).optional(),
  role: z.string().max(40).optional(),
  setLabel: z.string().max(64).optional(),
  targetReps: z.number().optional(),
  targetRepRange: z.string().max(32).optional(),
  targetLoad: z.number().optional(),
  targetRpe: z.number().optional(),
  targetPercent: z.number().optional(),
});

const fatigueAdjustmentSchema = z.object({
  programId: z.string().max(128).optional(),
  templateKey: z.string().max(128).optional(),
  strategy: z.string().max(120).optional(),
  adjustmentWindow: z.object({
    startDate: z.string().max(30).optional(),
    endDate: z.string().max(30).optional(),
    startWeek: z.number().optional(),
    weeksToAdjust: z.number().optional(),
  }).optional(),
  userMaxes: z.object({
    squat: z.number().optional(),
    bench: z.number().optional(),
    deadlift: z.number().optional(),
  }).optional(),
  fatigueSignals: z.object({
    recentCompletionRate: z.number().optional(),
    recentRpeDeviation: z.number().optional(),
    lastDeloadWeeksAgo: z.number().optional(),
    avgRpe: z.number().optional(),
    painNotes: z.string().max(500).optional(),
  }).optional(),
  liftTrends: z.array(z.object({
    liftFamily: z.string().max(40),
    currentE1rm: z.number().nonnegative().max(2000).optional(),
    deltaPct: z.number().min(-100).max(500).optional(),
    trend: z.enum(['up', 'flat', 'down', 'unknown']),
  })).max(10).optional(),
  muscleRecoverySummary: z.array(z.object({
    muscleGroup: z.string().max(60),
    readinessPct: z.number().min(0).max(100),
    status: z.string().max(40),
  })).max(20).optional(),
  consecutiveFatigueWeeks: z.number().int().min(0).max(52).optional(),
  deterministicOpsSummary: z.array(z.string().max(240)).max(30).optional(),
  recentInterventionOutcomes: z.array(z.object({
    appliedAt: z.string().max(40),
    triggerType: z.string().max(60),
    summary: z.string().max(240),
    rpeDeviationBefore: z.number().nullable().optional(),
    rpeDeviationAfter: z.number().nullable().optional(),
    verdict: z.enum(['improved', 'unchanged', 'worsened', 'pending']).optional(),
  })).max(10).optional(),
  plannedSetsPreview: z.array(fatigueAdjustmentPreviewSetSchema).max(120).optional(),
  previewSets: z.array(fatigueAdjustmentPreviewSetSchema).max(120).optional(),
  athleteContext: z.string().max(8000).optional(),
}).refine(
  (data) => {
    const sets =
      (data.plannedSetsPreview && data.plannedSetsPreview.length > 0
        ? data.plannedSetsPreview
        : undefined) ??
      data.previewSets ??
      [];
    return sets.length >= 1 && sets.length <= 120;
  },
  {
    message: 'plannedSetsPreview or previewSets must contain at least 1 item',
    path: ['plannedSetsPreview'],
  },
).transform(({ previewSets, plannedSetsPreview, ...rest }) => ({
  ...rest,
  plannedSetsPreview:
    plannedSetsPreview && plannedSetsPreview.length > 0
      ? plannedSetsPreview
      : (previewSets ?? []),
}));

const nutritionTagsSchema = z.object({
  notes: z.string().max(2000),
  statusTags: z.array(z.string().max(64)).max(30),
  bodyweight: z.number().optional(),
});

const BASE64_PATTERN = /^[A-Za-z0-9+/=\s]+$/;

const nutritionParseExistingItemSchema = z.object({
  id: z.string().trim().min(1).max(80),
  nameZh: z.string().trim().max(80),
  nameEn: z.string().trim().max(80).optional(),
  serving: z.string().trim().max(40),
  quantity: z.number().min(0.05).max(50),
  totalCalories: z.number().min(0).max(15000),
  totalProtein: z.number().min(0).max(1000),
  totalCarbs: z.number().min(0).max(2000),
  totalFat: z.number().min(0).max(1000),
});

const nutritionParseSchema = z.object({
  text: z.string().trim().max(600).optional(),
  imageBase64: z
    .string()
    .trim()
    .max(1_600_000)
    .transform((val) => val.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '').replace(/\s+/g, ''))
    .refine((val) => val.length === 0 || BASE64_PATTERN.test(val), {
      message: 'Invalid base64 image payload',
    })
    .optional(),
  imageMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
  locale: z.enum(['zh', 'en']).optional(),
  bodyweight: z.number().min(20).max(300).optional(),
  proteinTarget: z.number().min(20).max(500).optional(),
  calorieTarget: z.number().min(500).max(10000).optional(),
  existingItems: z.array(nutritionParseExistingItemSchema).max(30).optional(),
}).refine(
  (data) => Boolean((data.text && data.text.length > 0) || (data.imageBase64 && data.imageBase64.length > 0)),
  { message: 'Either text or imageBase64 is required' },
);

const nutritionCoachSchema = z.object({
  date: z.string().min(1).max(30),
  locale: z.string().max(20).optional(),
  goal: z.enum(['cut', 'recomp', 'maintain', 'bulk']),
  dayType: z.enum(['rest', 'training', 'heavy']),
  cyclingMode: z.enum(['flat', 'training_rest', 'intensity_tiered']),
  rolloverMode: z.enum(['off', 'gentle_weekly']),
  bodyweightKg: z.number().min(20).max(400).optional(),
  todayTotals: z.object({
    calories: z.number().min(0).max(30000),
    protein: z.number().min(0).max(1500),
    carbs: z.number().min(0).max(4000),
    fat: z.number().min(0).max(1500),
  }),
  todayTargets: z.object({
    calories: z.number().min(0).max(30000),
    protein: z.number().min(0).max(1500),
    carbs: z.number().min(0).max(4000),
    fat: z.number().min(0).max(1500),
    fatFloor: z.number().min(0).max(1500),
    fatSoftCap: z.number().min(0).max(1500),
  }),
  breakdown: z.object({
    baseAvgCalories: z.number(),
    dayTypeDeltaKcal: z.number(),
    rolloverDeltaKcal: z.number(),
    priorCumulativeDeviationKcal: z.number(),
    guardrailsTriggered: z.array(z.string().max(80)).max(20),
  }),
  weeklyBudget: z.object({
    weeklyBudgetCalories: z.number(),
    weeklyConsumedCalories: z.number(),
    weeklyRemainingCalories: z.number(),
  }),
  todayTrainingSummary: z.object({
    programDayTitle: z.string().max(160).optional(),
    hasCompletedWorkout: z.boolean().optional(),
    hasActiveWorkout: z.boolean().optional(),
    completedVolume: z.number().min(0).max(1_000_000).optional(),
    isDeloadWeek: z.boolean().optional(),
  }).optional(),
  recentDays: z.array(z.object({
    date: z.string().min(1).max(30),
    calories: z.number().min(0).max(30000),
    protein: z.number().min(0).max(1500),
    carbs: z.number().min(0).max(4000),
    fat: z.number().min(0).max(1500),
    dayType: z.string().max(30).optional(),
    statusTags: z.array(z.string().max(50)).max(20).optional(),
    isPartialLog: z.boolean().optional(),
  })).max(14).optional(),
  adaptiveTdee: z.object({
    confidence: z.string().max(40),
    estimatedTdee: z.number().nullable().optional(),
    weeklyWeightChangePct: z.number().nullable().optional(),
    targetWeeklyWeightRatePct: z.number().nullable().optional(),
  }).optional(),
  userQuestion: z.string().max(300).optional(),
  athleteContext: z.string().max(8000).optional(),
});

const weeklyReviewSchema = z.object({
  sessions: z.array(z.object({
    date: z.string().max(30),
    durationSeconds: z.number(),
    totalVolume: z.number(),
    completionRate: z.number(),
    mainLifts: z.array(z.object({
      nameEn: z.string().max(120),
      nameZh: z.string().max(120),
      topWeight: z.number(),
      topReps: z.number(),
      avgRpe: z.number(),
      role: z.string().max(40).optional(),
      workingSets: z.number().int().nonnegative().max(100).optional(),
      plannedRpe: z.number().min(1).max(10).optional(),
    })).max(40),
  })).max(60),
  bodyweightEntries: z.array(z.object({
    date: z.string().max(30),
    bodyweight: z.number(),
  })).max(120),
  nutritionEntries: z.array(z.object({
    date: z.string().max(30),
    totalCalories: z.number().min(0).max(20000).optional(),
    totalProtein: z.number().min(0).max(1000).optional(),
    totalCarbs: z.number().min(0).max(3000).optional(),
    totalFat: z.number().min(0).max(1000).optional(),
    statusTags: z.array(z.string().max(50)).max(20).optional(),
    dayType: z.enum(['rest', 'training', 'heavy']).optional(),
    isPartialLog: z.boolean().optional(),
  })).max(60).optional(),
  nutritionTargets: z.object({
    proteinTarget: z.number().min(20).max(500).optional(),
    calorieTarget: z.number().min(500).max(10000).optional(),
    fatTarget: z.number().min(0).max(1000).optional(),
    fatFloor: z.number().min(0).max(1000).optional(),
    carbTarget: z.number().min(0).max(3000).optional(),
    goal: z.string().max(40).optional(),
    cyclingMode: z.string().max(40).optional(),
    rolloverMode: z.string().max(40).optional(),
    trainingDayCalories: z.number().min(0).max(20000).optional(),
    restDayCalories: z.number().min(0).max(20000).optional(),
    weeklyBudgetCalories: z.number().min(0).max(100000).optional(),
  }).optional(),
  adaptiveTdeeSummary: z.object({
    confidence: z.string().max(40),
    estimatedTdee: z.number().nullable().optional(),
    currentBaseCalorieTarget: z.number().optional(),
    recommendedCalorieTarget: z.number().nullable().optional(),
    recommendedDeltaKcal: z.number().optional(),
    avgValidDailyCalories: z.number().nullable().optional(),
    completeNutritionDays: z.number().optional(),
    weightDaysCount: z.number().optional(),
    weeklyWeightChangeKg: z.number().nullable().optional(),
    weeklyWeightChangePct: z.number().nullable().optional(),
    targetWeeklyWeightRatePct: z.number().nullable().optional(),
    reasonCode: z.string().max(60).optional(),
  }).optional(),
  muscleGroupSets: z.array(z.object({
    muscle: z.string().max(60),
    sets: z.number().nonnegative().max(200),
  })).max(30).optional(),
  formAnalysisSummary: z.array(z.object({
    liftFamily: z.enum(['squat', 'bench', 'deadlift', 'generic']),
    exerciseNameEn: z.string().max(120),
    exerciseNameZh: z.string().max(120),
    analyzedSets: z.number().int().nonnegative(),
    totalReps: z.number().int().nonnegative(),
    avgWeightKg: z.number().nullable(),
    avgVelocityLossPct: z.number().nullable(),
    avgLastRepMcvMs: z.number().nullable(),
    firstHalfAvgVlPct: z.number().nullable(),
    secondHalfAvgVlPct: z.number().nullable(),
    depthPassRate: z.number().nullable(),
    avgTorsoLeanDeg: z.number().nullable(),
    avgRpeDelta: z.number().nullable(),
    topFlags: z.array(z.object({
      flag: z.string().max(64),
      count: z.number().int().nonnegative(),
    })).max(10),
  })).max(20).optional(),
  currentPhase: z.string().max(40).optional(),
  weekNumber: z.number().optional(),
  unifiedWeeklyDecision: z.object({
    primaryCause: z.enum([
      'fatigue',
      'fueling_deficit',
      'recovery_mismatch',
      'ready_to_progress',
      'insufficient_data',
    ]),
    headline: z.string().max(240),
    rationale: z.string().max(600),
    nutritionAdherencePct: z.number().min(0).max(200).nullable().optional(),
    avgMuscleReadinessPct: z.number().min(0).max(100).nullable().optional(),
  }).optional(),
  interventionOutcomes: z.array(z.object({
    appliedAt: z.string().max(40),
    triggerType: z.string().max(60),
    summary: z.string().max(240),
    verdict: z.enum(['improved', 'unchanged', 'worsened', 'pending']).optional(),
  })).max(10).optional(),
  athleteContext: z.string().max(8000).optional(),
});

const formAnalysisSchema = z.object({
  exercise: z.object({
    nameEn: z.string().min(1).max(120),
    nameZh: z.string().max(120),
    liftFamily: z.enum(['squat', 'bench', 'deadlift', 'generic']),
    weightKg: z.number().nonnegative().max(1000).optional(),
    plannedReps: z.number().int().positive().max(100).optional(),
    plannedRpe: z.number().min(1).max(10).optional(),
  }),
  report: z.object({
    activeSide: z.enum(['left', 'right']),
    durationMs: z.number().nonnegative(),
    fps: z.number().positive(),
    repCount: z.number().int().nonnegative().max(100),
    velocityLossPct: z.number().nullable(),
    suggestedRpe: z.number().nullable(),
    firstRepMcvMs: z.number().nullable(),
    lastRepMcvMs: z.number().nullable(),
    depthPassRate: z.number().nullable(),
    avgTorsoLeanDeg: z.number().nullable(),
    maxBarDriftNorm: z.number().nullable(),
    flagSummary: z.record(z.string().max(64), z.number().finite()).refine(
      (obj) => Object.keys(obj).length <= 32,
      { message: 'flagSummary has too many entries' },
    ),
    avgConfidence: z.number(),
    calibrated: z.boolean(),
    reps: z.array(
      z.record(
        z.string().max(64),
        z.union([
          z.string().max(200),
          z.number().finite(),
          z.boolean(),
          z.null(),
          z.array(z.string().max(64)).max(20),
        ]),
      ).refine((obj) => Object.keys(obj).length <= 32, {
        message: 'Rep entry has too many fields',
      }),
    ).max(50),
    warnings: z.array(z.string().max(300)).max(20),
  }),
  keyframes: z.array(z.object({
    tag: z.enum(['setup', 'bottom', 'sticking_point', 'lockout']),
    timestampMs: z.number().nonnegative(),
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    imageBase64: z.string().min(16).max(450_000),
  })).max(3).optional(),
  userNotes: z.string().max(500).optional(),
  locale: z.enum(['zh', 'en']).optional(),
  athleteContext: z.string().max(12000).optional(),
});

// --- Helpers ---

const VALID_NUTRITION_TAGS = [
  'low',
  'normal',
  'high',
  'high_protein',
  'dining_out',
  'alcohol',
  'irregular',
] as const;

const VALID_MEAL_TYPES = [
  'breakfast',
  'lunch',
  'dinner',
  'snack',
  'pre_workout',
  'post_workout',
] as const;

const VALID_ITEM_CONFIDENCE = ['high', 'medium', 'low'] as const;

const MAX_ITEM_GRAMS = 5000;

const sanitizeNutritionParseResponse = (
  content: unknown,
  requestData?: z.infer<typeof nutritionParseSchema>,
) => {
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const toClampedMacro = (v: unknown, max: number): number => {
    if (v == null || v === '') return 0;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(max, n);
  };

  const toOptionalMealType = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const normalized = v.trim().toLowerCase();
    if (!normalized) return undefined;
    return (VALID_MEAL_TYPES as readonly string[]).includes(normalized) ? normalized : undefined;
  };

  const toOptionalConfidence = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const normalized = v.trim().toLowerCase();
    if (!normalized) return undefined;
    return (VALID_ITEM_CONFIDENCE as readonly string[]).includes(normalized) ? normalized : undefined;
  };

  const toOptionalGrams = (v: unknown): number | undefined => {
    if (v == null || v === '') return undefined;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    const rounded = round1(Math.min(MAX_ITEM_GRAMS, n));
    return rounded > 0 ? rounded : undefined;
  };

  const obj = (content && typeof content === 'object' ? content : {}) as Record<string, unknown>;

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems
    .flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return [];
      const r = raw as Record<string, unknown>;

      const nameZh = typeof r.nameZh === 'string' ? r.nameZh.trim().slice(0, 60) : '';
      const nameEn = typeof r.nameEn === 'string' ? r.nameEn.trim().slice(0, 60) : '';
      if (!nameZh && !nameEn) return [];
      const zh = nameZh || nameEn;
      const en = nameEn || nameZh;

      const servingRaw = typeof r.serving === 'string' ? r.serving.trim().slice(0, 30) : '';
      const serving = servingRaw || '1份';

      let quantity =
        r.quantity == null || r.quantity === ''
          ? 1
          : typeof r.quantity === 'number'
            ? r.quantity
            : Number(r.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) quantity = 1;
      quantity = Math.round(Math.min(20, Math.max(0.1, quantity)) * 100) / 100;

      const unitProtein = round1(toClampedMacro(r.unitProtein, 500));
      const unitCarbs = round1(toClampedMacro(r.unitCarbs, 500));
      const unitFat = round1(toClampedMacro(r.unitFat, 500));

      const rawCalories =
        r.unitCalories == null || r.unitCalories === ''
          ? 0
          : typeof r.unitCalories === 'number'
            ? r.unitCalories
            : Number(r.unitCalories);
      const unitCalories =
        Number.isFinite(rawCalories) && rawCalories > 0
          ? Math.min(5000, Math.round(rawCalories))
          : Math.min(5000, Math.round(unitProtein * 4 + unitCarbs * 4 + unitFat * 9));

      const item: Record<string, unknown> = {
        nameZh: zh,
        nameEn: en,
        serving,
        quantity,
        unitCalories,
        unitProtein,
        unitCarbs,
        unitFat,
      };

      const mealType = toOptionalMealType(r.mealType);
      if (mealType) item.mealType = mealType;

      const grams = toOptionalGrams(r.grams);
      if (grams !== undefined) item.grams = grams;

      const confidence = toOptionalConfidence(r.confidence);
      if (confidence) item.confidence = confidence;

      return [item];
    })
    .slice(0, 12);

  const existingById = new Map(
    (requestData?.existingItems ?? []).map((item) => [item.id, item]),
  );

  const toOptionalClampedNumber = (v: unknown, max: number): number | undefined => {
    if (v == null || v === '') return undefined;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.min(max, n);
  };

  const rawUpdates = Array.isArray(obj.updates) ? obj.updates : [];
  const seenUpdateIds = new Set<string>();
  const updates: Array<Record<string, unknown>> = [];
  for (const raw of rawUpdates) {
    if (updates.length >= 12) break;
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const targetId = typeof r.targetId === 'string' ? r.targetId.trim() : '';
    if (!targetId || seenUpdateIds.has(targetId)) continue;
    const existing = existingById.get(targetId);
    if (!existing) continue;

    const totalProteinRaw = toOptionalClampedNumber(r.totalProtein, 1000);
    const totalCarbsRaw = toOptionalClampedNumber(r.totalCarbs, 2000);
    const totalFatRaw = toOptionalClampedNumber(r.totalFat, 1000);
    const totalCaloriesRaw = toOptionalClampedNumber(r.totalCalories, 15000);
    const quantityRaw = toOptionalClampedNumber(r.quantity, 20);
    const servingRaw =
      typeof r.serving === 'string' ? r.serving.trim().slice(0, 30) : '';
    const reasonRaw =
      typeof r.reason === 'string' ? r.reason.trim().slice(0, 60) : '';

    const hasMacroEdit =
      totalProteinRaw !== undefined ||
      totalCarbsRaw !== undefined ||
      totalFatRaw !== undefined ||
      totalCaloriesRaw !== undefined;
    const hasPortionEdit =
      (quantityRaw !== undefined && quantityRaw > 0) || servingRaw.length > 0;

    if (!hasMacroEdit && !hasPortionEdit) continue;

    const update: Record<string, unknown> = { targetId };
    if (totalProteinRaw !== undefined) update.totalProtein = round1(totalProteinRaw);
    if (totalCarbsRaw !== undefined) update.totalCarbs = round1(totalCarbsRaw);
    if (totalFatRaw !== undefined) update.totalFat = round1(totalFatRaw);

    if (totalCaloriesRaw !== undefined) {
      update.totalCalories = Math.round(totalCaloriesRaw);
    } else if (hasMacroEdit) {
      const nextP = totalProteinRaw ?? existing.totalProtein;
      const nextC = totalCarbsRaw ?? existing.totalCarbs;
      const nextF = totalFatRaw ?? existing.totalFat;
      const derivedCal = Math.max(
        0,
        Math.round(
          existing.totalCalories +
            (nextP - existing.totalProtein) * 4 +
            (nextC - existing.totalCarbs) * 4 +
            (nextF - existing.totalFat) * 9,
        ),
      );
      update.totalCalories = Math.min(15000, derivedCal);
    }

    if (servingRaw.length > 0) update.serving = servingRaw;
    if (quantityRaw !== undefined && quantityRaw > 0) {
      update.quantity = Math.round(Math.min(20, Math.max(0.1, quantityRaw)) * 10000) / 10000;
    }
    if (reasonRaw.length > 0) update.reason = reasonRaw;

    seenUpdateIds.add(targetId);
    updates.push(update);
  }

  const rawRemoveIds = Array.isArray(obj.removeIds) ? obj.removeIds : [];
  const removeIds: string[] = [];
  for (const rawId of rawRemoveIds) {
    if (removeIds.length >= 12) break;
    if (typeof rawId !== 'string') continue;
    const trimmed = rawId.trim();
    if (!trimmed || seenUpdateIds.has(trimmed) || removeIds.includes(trimmed)) continue;
    if (!existingById.has(trimmed)) continue;
    removeIds.push(trimmed);
  }

  const rawTags = Array.isArray(obj.suggestedTags) ? obj.suggestedTags : [];
  const suggestedTags: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string') continue;
    if (!(VALID_NUTRITION_TAGS as readonly string[]).includes(tag)) continue;
    if (suggestedTags.includes(tag)) continue;
    suggestedTags.push(tag);
    if (suggestedTags.length >= 3) break;
  }

  return { items, updates, removeIds, suggestedTags };
};

const VALID_COACH_STATUSES = [
  'on_track',
  'adjust_today',
  'recover_gently',
  'protect_floor',
] as const;

type NutritionCoachAction = {
  timing: string;
  suggestion: string;
  approxMacros?: string;
};

const sanitizeNutritionCoachResponse = (
  content: unknown,
  requestData?: z.infer<typeof nutritionCoachSchema>,
) => {
  const obj =
    content && typeof content === 'object' && !Array.isArray(content)
      ? (content as Record<string, unknown>)
      : {};

  const toBoundedString = (value: unknown, max: number): string => {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    return trimmed.length > max ? trimmed.slice(0, max).trim() : trimmed;
  };

  const isEn =
    typeof requestData?.locale === 'string' &&
    requestData.locale.trim().toLowerCase().startsWith('en');

  const headline =
    toBoundedString(obj.headline, 160) || (isEn ? 'Nutrition status assessed' : '今日营养状态已评估');

  const statusRaw = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : '';
  const status = (VALID_COACH_STATUSES as readonly string[]).includes(statusRaw)
    ? statusRaw
    : 'on_track';

  const diagnosis = toBoundedString(obj.diagnosis, 800);

  const rawPlan = Array.isArray(obj.mealActionPlan) ? obj.mealActionPlan : [];
  const mealActionPlan: NutritionCoachAction[] = [];
  for (const raw of rawPlan) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;

    const suggestion = toBoundedString(r.suggestion, 400);
    if (!suggestion) continue;

    const timing =
      toBoundedString(r.timing, 60) || (isEn ? 'Today' : '今日剩余餐次');

    const action: NutritionCoachAction = { timing, suggestion };

    const approxMacros = toBoundedString(r.approxMacros, 200);
    if (approxMacros) action.approxMacros = approxMacros;

    mealActionPlan.push(action);
    if (mealActionPlan.length >= 4) break;
  }

  const tomorrowGuidance = toBoundedString(obj.tomorrowGuidance, 500);
  const guardrailReminder = toBoundedString(obj.guardrailReminder, 300);

  const result: Record<string, unknown> = {
    headline,
    status,
    diagnosis,
    mealActionPlan,
    tomorrowGuidance,
  };
  if (guardrailReminder) result.guardrailReminder = guardrailReminder;

  return result;
};

const buildNutritionCoachMessages = (
  input: z.infer<typeof nutritionCoachSchema>,
): ChatMessage[] => {
  const { systemPrompt, userPrompt } = buildNutritionCoachPrompt(
    input as unknown as NutritionCoachPromptInput,
  );
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
};

// --- Routes ---

/**
 * POST /ai/fatigue-adjustment
 * Adjust upcoming sets based on fatigue signals.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/fatigue-adjustment', createAIHandler({
  schema: fatigueAdjustmentSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildFatigueAdjustmentPrompt,
  chatOptions: { temperature: 0.2, maxTokens: 8192 },
  envKey: 'GEMINI_API_KEY',
}));

aiRoutes.post('/daily-strength-analysis', createAIHandler({
  schema: dailyStrengthAnalysisSchema,
  createProvider: createProProvider,
  buildPrompt: buildDailyStrengthAnalysisPrompt,
  chatOptions: { temperature: 0.45, maxTokens: 8192 },
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/workout-suggestion
 * Get AI suggestion during workout for next set.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/workout-suggestion', createAIHandler({
  schema: workoutSuggestionSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildWorkoutSuggestionPrompt,
  chatOptions: { temperature: 0.45, maxTokens: 2048 },
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/nutrition-tags
 * Generate AI tags for nutrition entry.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/nutrition-tags', createAIHandler({
  schema: nutritionTagsSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildNutritionTagsPrompt,
  chatOptions: { temperature: 0.35, maxTokens: 2048 },
  transformResponse: (content) => ({ tags: content }),
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/nutrition-parse
 * Parse free-form meal descriptions into structured food items.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/nutrition-parse', createAIHandler({
  schema: nutritionParseSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildNutritionParsePrompt,
  chatOptions: { temperature: 0.2, maxTokens: 4096 },
  transformResponse: sanitizeNutritionParseResponse,
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/nutrition-coach
 * Interpret system-computed nutrition targets/rollover/weekly budget and
 * propose immediately actionable meal adjustments for today.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/nutrition-coach', createAIHandler({
  schema: nutritionCoachSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildNutritionCoachMessages,
  chatOptions: { temperature: 0.35, maxTokens: 2048 },
  transformResponse: sanitizeNutritionCoachResponse,
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/weekly-review
 * Generate weekly training review and suggestions.
 * Provider: Google AI Studio (Gemini Pro with Flash fallback)
 */
aiRoutes.post('/weekly-review', createAIHandler({
  schema: weeklyReviewSchema,
  createProvider: createProProvider,
  buildPrompt: buildWeeklyReviewPrompt,
  chatOptions: { temperature: 0.6, maxTokens: 8192 },
  envKey: 'GEMINI_API_KEY',
}));

/**
 * POST /ai/form-analysis
 * Analyze a captured lifting form report (metrics + optional keyframes).
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/form-analysis', createAIHandler({
  schema: formAnalysisSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildFormAnalysisPrompt,
  chatOptions: { temperature: 0.3, maxTokens: 2048 },
  envKey: 'GEMINI_API_KEY',
}));

// --- Plan Generation ---

const planGenerationSchema = z.object({
  goalType: z.enum(['hypertrophy', 'strength', 'maintenance', 'powerbuilding']),
  experienceLevel: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
  trainingDaysPerWeek: z.number().int().min(1).max(14),
  maxSessionDuration: z.number().min(10).max(360),
  durationWeeks: z.number().int().min(1).max(52),
  includesDeload: z.boolean(),
  squatMax: z.number().nonnegative().max(1000).nullable().optional(),
  benchMax: z.number().nonnegative().max(1000).nullable().optional(),
  deadliftMax: z.number().nonnegative().max(1000).nullable().optional(),
  unknownMaxes: z.boolean().optional(),
  skipBigThree: z.boolean().optional(),
  weakPoints: z.array(z.string().max(120)).max(30).optional(),
  availableEquipment: z.array(z.string().max(120)).max(40).optional(),
  limitations: z.array(z.string().max(200)).max(30).optional(),
  volumeTolerance: z.enum(['low', 'medium', 'high']).optional(),
  intensityPreference: z.enum(['conservative', 'moderate', 'aggressive']).optional(),
  progressionStyle: z.enum(['rpe', 'percentage', 'double_progression']).optional(),
  currentBodyweight: z.number().positive().max(400).optional(),
  avoidExercises: z.array(z.string().max(120)).max(60).optional(),
  includeExercises: z.array(z.string().max(120)).max(60).optional(),
  blacklistExercises: z.array(z.string().max(120)).max(30).optional(),
  weeklyVolumeBounds: z.object({
    min: z.number().int().min(1).max(200).optional(),
    max: z.number().int().min(1).max(200).optional(),
  }).optional(),
  athleteContext: z.string().max(8000).optional(),
  locale: z.enum(['zh-CN', 'en']).optional(),
});

const VALID_PROGRAM_TYPES = new Set(['strength', 'hypertrophy', 'powerbuilding', 'maintenance']);
const VALID_PHASES = new Set(['entry', 'accumulation', 'intensification', 'deload', 'peak', 'test', 'maintenance']);
const VALID_ROLES = new Set(['competition', 'variation', 'accessory']);
const VALID_CATEGORIES = new Set(['barbell', 'dumbbell', 'cable', 'machine', 'bodyweight']);
const VALID_LIFT_FAMILIES = new Set(['squat', 'bench', 'deadlift', 'upper', 'lower', 'accessory', 'core']);
const REST_DAY_RE = /\b(rest|off|recovery)\b|休息|恢复日/i;

type NormalizedPlanSet = {
  setNumber: number;
  setLabel?: string;
  targetReps?: number;
  targetRepRange?: string;
  targetLoad?: number;
  targetRpe?: number;
  targetPercent?: number;
  restSeconds?: number;
  notes?: string;
};

export const sanitizeGeneratedPlanResponse = (
  content: unknown,
  requestData: z.infer<typeof planGenerationSchema>,
) => {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new AIValidationError('AI 返回的计划格式异常，请点击重试。');
  }

  const raw = content as Record<string, unknown>;

  const hasPositiveMax =
    (typeof requestData.squatMax === 'number' && requestData.squatMax > 0) ||
    (typeof requestData.benchMax === 'number' && requestData.benchMax > 0) ||
    (typeof requestData.deadliftMax === 'number' && requestData.deadliftMax > 0);
  const effectiveUnknownMaxes = Boolean(requestData.unknownMaxes) || !hasPositiveMax;

  const rawWeeks = raw.weeks;
  if (!Array.isArray(rawWeeks) || rawWeeks.length === 0) {
    throw new AIValidationError('AI 未能返回有效的训练周数据，请点击重试。');
  }

  const toTrimmedString = (value: unknown): string =>
    typeof value === 'string' ? value.trim() : '';

  const toOptionalTrimmedString = (value: unknown): string | undefined => {
    const trimmedValue = toTrimmedString(value);
    return trimmedValue.length > 0 ? trimmedValue : undefined;
  };

  const toFiniteNumber = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;

  const toPositiveInt = (val: unknown, min: number, max: number): number | undefined => {
    const n = toFiniteNumber(val);
    if (n === undefined) return undefined;
    const rounded = Math.round(n);
    if (rounded < min || rounded > max) return undefined;
    return rounded;
  };

  const toFiniteInRange = (val: unknown, min: number, max: number): number | undefined => {
    const n = toFiniteNumber(val);
    if (n === undefined || n < min || n > max) return undefined;
    return n;
  };

  const parseFirstRepNumber = (repRange: unknown): number | undefined => {
    if (typeof repRange !== 'string') return undefined;
    const match = repRange.match(/\d+/);
    if (!match) return undefined;
    const parsed = Number(match[0]);
    if (!Number.isFinite(parsed)) return undefined;
    const rounded = Math.round(parsed);
    if (rounded < 1 || rounded > 100) return undefined;
    return rounded;
  };

  const weeks: Array<Record<string, unknown>> = [];
  const usedWeekNumbers = new Set<number>();
  let lastWeekNumber = 0;

  for (let weekIdx = 0; weekIdx < rawWeeks.length; weekIdx++) {
    const rawWeek = rawWeeks[weekIdx];
    if (!rawWeek || typeof rawWeek !== 'object' || Array.isArray(rawWeek)) {
      throw new AIValidationError(`第 ${weekIdx + 1} 周缺少训练日数据，计划不完整，请点击重试。`);
    }

    const week = rawWeek as Record<string, unknown>;
    const rawDays = week.days;
    if (!Array.isArray(rawDays) || rawDays.length === 0) {
      throw new AIValidationError(`第 ${weekIdx + 1} 周缺少训练日数据，计划不完整，请点击重试。`);
    }

    const candidateWeekNumber = toPositiveInt(week.weekNumber, 1, 200);
    let weekNumber = weekIdx + 1;
    if (
      candidateWeekNumber !== undefined &&
      !usedWeekNumbers.has(candidateWeekNumber) &&
      candidateWeekNumber > lastWeekNumber
    ) {
      weekNumber = candidateWeekNumber;
    }
    while (usedWeekNumbers.has(weekNumber)) weekNumber += 1;
    usedWeekNumbers.add(weekNumber);
    lastWeekNumber = weekNumber;

    const phaseRaw = typeof week.phase === 'string' ? week.phase.trim().toLowerCase() : '';
    const phase = VALID_PHASES.has(phaseRaw) ? phaseRaw : 'accumulation';
    const focus = toTrimmedString(week.focus);

    const days: Array<Record<string, unknown>> = [];

    for (const rawDay of rawDays) {
      if (!rawDay || typeof rawDay !== 'object' || Array.isArray(rawDay)) {
        throw new AIValidationError(`第 ${weekNumber} 周存在格式异常的训练日数据，请点击重试。`);
      }

      const day = rawDay as Record<string, unknown>;
      const rawExercises = day.exercises;

      if (!Array.isArray(rawExercises) || rawExercises.length === 0) {
        const restProbe = `${toTrimmedString(day.title)} ${toTrimmedString(day.mainFocus)}`.trim();
        if (REST_DAY_RE.test(restProbe)) continue;
        throw new AIValidationError(
          `第 ${weekNumber} 周某训练日缺少动作列表（可能因生成被截断），请点击重试。`,
        );
      }

      const exercises: Array<Record<string, unknown>> = [];

      for (const rawExercise of rawExercises) {
        if (!rawExercise || typeof rawExercise !== 'object' || Array.isArray(rawExercise)) {
          throw new AIValidationError(`第 ${weekNumber} 周存在缺少名称的异常动作，请点击重试。`);
        }

        const ex = rawExercise as Record<string, unknown>;

        const exerciseNameEn =
          toOptionalTrimmedString(ex.exerciseNameEn) ??
          toOptionalTrimmedString(ex.exerciseName) ??
          toOptionalTrimmedString(ex.nameEn);
        if (!exerciseNameEn) {
          throw new AIValidationError(`第 ${weekNumber} 周存在缺少名称的异常动作，请点击重试。`);
        }

        const exerciseNameZh = toOptionalTrimmedString(ex.exerciseNameZh);
        const variation = toOptionalTrimmedString(ex.variation);

        const roleRaw = typeof ex.role === 'string' ? ex.role.trim().toLowerCase() : '';
        const role = VALID_ROLES.has(roleRaw) ? roleRaw : 'accessory';

        const categoryRaw = typeof ex.category === 'string' ? ex.category.trim().toLowerCase() : '';
        const category = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : undefined;

        const liftFamilyRaw = typeof ex.liftFamily === 'string' ? ex.liftFamily.trim().toLowerCase() : '';
        const liftFamily = VALID_LIFT_FAMILIES.has(liftFamilyRaw) ? liftFamilyRaw : undefined;

        const equipmentRaw = typeof ex.equipment === 'string' ? ex.equipment.trim().toLowerCase() : '';
        const equipment = VALID_CATEGORIES.has(equipmentRaw) ? equipmentRaw : undefined;

        let muscleGroups: string[] | undefined;
        if (Array.isArray(ex.muscleGroups)) {
          const normalizedMuscles = ex.muscleGroups
            .map((muscle) => toTrimmedString(muscle))
            .filter((muscle) => muscle.length > 0);
          if (normalizedMuscles.length > 0) muscleGroups = normalizedMuscles;
        }

        const targetRepRange = toOptionalTrimmedString(ex.targetRepRange) ?? null;

        let normalizedSets: NormalizedPlanSet[] | undefined;
        const rawSets = ex.sets;
        if (Array.isArray(rawSets) && rawSets.length > 0) {
          normalizedSets = rawSets
            .filter((s) => Boolean(s) && typeof s === 'object' && !Array.isArray(s))
            .map((s, idx) => {
              const set = s as Record<string, unknown>;
              return {
                setNumber: toPositiveInt(set.setNumber, 1, 100) ?? idx + 1,
                setLabel: toOptionalTrimmedString(set.setLabel),
                targetReps: toPositiveInt(set.targetReps, 1, 100),
                targetRepRange: toOptionalTrimmedString(set.targetRepRange),
                targetLoad: effectiveUnknownMaxes
                  ? undefined
                  : toFiniteInRange(set.targetLoad, 0.5, 1000),
                targetRpe: toFiniteInRange(set.targetRpe, 5, 10),
                targetPercent: effectiveUnknownMaxes
                  ? undefined
                  : toFiniteInRange(set.targetPercent, 30, 110),
                restSeconds: toPositiveInt(set.restSeconds, 15, 600),
                notes: toOptionalTrimmedString(set.notes),
              };
            });
        }

        const targetSets = normalizedSets ? normalizedSets.length : (toPositiveInt(ex.targetSets, 1, 20) ?? 3);
        const targetReps =
          toPositiveInt(ex.targetReps, 1, 100) ??
          parseFirstRepNumber(targetRepRange) ??
          normalizedSets?.[0]?.targetReps ??
          8;

        const exercise: Record<string, unknown> = {
          exerciseNameEn,
          exerciseNameZh,
          variation,
          role,
          category,
          liftFamily,
          equipment,
          muscleGroups,
          targetSets,
          targetReps,
          targetRepRange,
          targetRpe: toFiniteInRange(ex.targetRpe, 5, 10) ?? null,
          targetPercent: effectiveUnknownMaxes
            ? null
            : (toFiniteInRange(ex.targetPercent, 30, 110) ?? null),
          targetLoad: effectiveUnknownMaxes
            ? null
            : (toFiniteInRange(ex.targetLoad, 0.5, 1000) ?? null),
          restSeconds: toPositiveInt(ex.restSeconds, 15, 600),
          notes: toTrimmedString(ex.notes),
        };
        if (normalizedSets) exercise.sets = normalizedSets;

        exercises.push(exercise);
      }

      const dayNumber = days.length + 1;
      days.push({
        dayNumber,
        title: toTrimmedString(day.title) || `Day ${dayNumber}`,
        mainFocus: toTrimmedString(day.mainFocus) || 'upper',
        estimatedDuration:
          toPositiveInt(day.estimatedDuration, 15, 240) ?? requestData.maxSessionDuration,
        exercises,
      });
    }

    if (days.length === 0) {
      throw new AIValidationError(`第 ${weekNumber} 周没有有效训练日，请点击重试。`);
    }

    weeks.push({
      weekNumber,
      phase,
      focus,
      days,
    });
  }

  const typeRaw = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  const type = VALID_PROGRAM_TYPES.has(typeRaw) ? typeRaw : requestData.goalType;

  // Deterministic Athlete Policy Preflight post-validation
  const policyWarnings: string[] = [];
  const blacklistRules = (requestData.blacklistExercises ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const volumeBounds = requestData.weeklyVolumeBounds;

  for (const wk of weeks) {
    const wkNum = typeof wk.weekNumber === 'number' ? wk.weekNumber : 0;
    const wkDays = Array.isArray(wk.days) ? (wk.days as Array<Record<string, unknown>>) : [];
    let weeklyWorkingSets = 0;

    for (const day of wkDays) {
      const dayNum = typeof day.dayNumber === 'number' ? day.dayNumber : 0;
      const dayExercises = Array.isArray(day.exercises)
        ? (day.exercises as Array<Record<string, unknown>>)
        : [];

      for (const ex of dayExercises) {
        const nameEn = typeof ex.exerciseNameEn === 'string' ? ex.exerciseNameEn : '';
        const nameZh = typeof ex.exerciseNameZh === 'string' ? ex.exerciseNameZh : '';
        const setsArr = Array.isArray(ex.sets) ? (ex.sets as NormalizedPlanSet[]) : null;
        if (setsArr && setsArr.length > 0) {
          weeklyWorkingSets += setsArr.filter(
            (s) => !s.setLabel || !/warm[\s-]?up|热身/i.test(s.setLabel),
          ).length;
        } else if (typeof ex.targetSets === 'number' && Number.isFinite(ex.targetSets)) {
          weeklyWorkingSets += ex.targetSets;
        }

        if (blacklistRules.length > 0) {
          const nameEnLower = nameEn.toLowerCase();
          const nameZhLower = nameZh.toLowerCase();
          for (const rule of blacklistRules) {
            const ruleLower = rule.toLowerCase();
            if (
              (nameEnLower && nameEnLower.includes(ruleLower)) ||
              (nameZhLower && nameZhLower.includes(ruleLower))
            ) {
              policyWarnings.push(
                `Blacklisted exercise "${nameEn || nameZh}" matched rule "${rule}" (Week ${wkNum}, Day ${dayNum})`,
              );
            }
          }
        }
      }
    }

    if (volumeBounds) {
      if (volumeBounds.min != null && weeklyWorkingSets < volumeBounds.min) {
        policyWarnings.push(
          `Week ${wkNum} working sets (${weeklyWorkingSets}) below minimum bound (${volumeBounds.min})`,
        );
      }
      if (volumeBounds.max != null && weeklyWorkingSets > volumeBounds.max) {
        policyWarnings.push(
          `Week ${wkNum} working sets (${weeklyWorkingSets}) exceed maximum bound (${volumeBounds.max})`,
        );
      }
    }
  }

  return {
    name: toTrimmedString(raw.name) || 'Training Plan',
    type,
    description: toTrimmedString(raw.description),
    weeks,
    policyWarnings,
  };
};

/**
 * POST /ai/generate-plan
 * Generate a complete training program using Google AI Studio (Gemini Pro).
 */
aiRoutes.post('/generate-plan', createAIHandler({
  schema: planGenerationSchema,
  createProvider: (apiKey, env) =>
    createProProvider(apiKey, env, { timeoutMs: 90_000, totalTimeoutMs: 115_000 }),
  buildPrompt: buildPlanGenerationPrompt,
  chatOptions: { temperature: 0.55, maxTokens: 24576 },
  rejectTruncated: true,
  transformResponse: sanitizeGeneratedPlanResponse,
  envKey: 'GEMINI_API_KEY',
}));

// --- Plan Parsing ---

const planParseSchema = z.object({
  planText: z.string().min(10).max(30_000),
});

/**
 * POST /ai/parse-plan
 * Parse a free-text training plan into structured JSON.
 * Provider: Google AI Studio (Gemini Flash)
 */
aiRoutes.post('/parse-plan', createAIHandler({
  schema: planParseSchema,
  createProvider: createFlashProvider,
  buildPrompt: buildPlanParsePrompt,
  chatOptions: { temperature: 0.1, maxTokens: 8192 },
  envKey: 'GEMINI_API_KEY',
}));
