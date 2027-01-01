import type {
  FormAiFeedback,
  FormLiftFamily,
  NutritionCyclingMode,
  NutritionDayType,
  NutritionGoal,
  NutritionMealType,
  NutritionParseConfidence,
  NutritionRolloverMode,
  PeriodicFormLiftTrend,
} from '@/src/domain/types';
import type {
  NormalizedDailyAnalysis,
  NormalizedDailyAnalysisLegacy,
  NormalizedDailyAnalysisV2,
  NormalizedWeeklyReview,
} from '@/src/lib/aiReportNormalizer';

export interface AIStreamProgress {
  chars: number;
  model?: string;
  delta?: string;
}

export interface AIRequestOptions {
  timeout?: number;
  stream?: boolean;
  onStreamProgress?: (progress: AIStreamProgress) => void;
  signal?: AbortSignal;
}

export interface AIResponse<T = unknown> {
  success: boolean;
  data: T;
  model?: string;
}

export interface AdaptiveTdeeSummary {
  confidence?: string;
  estimatedTdee?: number | null;
  weeklyWeightChangePct?: number | null;
  targetWeeklyWeightRatePct?: number | null;
  sampleDays?: number;
  [key: string]: unknown;
}

export interface WeeklyReviewNutritionTargets {
  proteinTarget?: number;
  calorieTarget?: number;
  fatTarget?: number;
  carbTarget?: number;
  proteinTargetGrams?: number;
  calorieTargetCalories?: number;
  fatTargetGrams?: number;
  carbTargetGrams?: number;
  trainingDayCalorieBoostPct?: number;
  nutritionGoal?: NutritionGoal;
  nutritionCyclingMode?: NutritionCyclingMode;
  nutritionRolloverMode?: NutritionRolloverMode;
  targetWeeklyWeightRatePct?: number;
  estimatedTdee?: number;
  [key: string]: unknown;
}

export interface WeeklyReviewNutritionEntry {
  date: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  statusTags?: string[];
  dayType?: NutritionDayType;
  isPartialLog?: boolean;
}

export interface RecentNutritionSummary {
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
}

export type RecentNutrition = RecentNutritionSummary;

type DailyStrengthAnalysisDataV2OrLegacy =
  | NormalizedDailyAnalysisV2
  | NormalizedDailyAnalysisLegacy;

export interface DailyStrengthAnalysisResponse {
  success: boolean;
  data: NormalizedDailyAnalysis | DailyStrengthAnalysisDataV2OrLegacy;
}

export interface NutritionTagsRequest {
  notes: string;
  statusTags: string[];
  bodyweight?: number;
}

export interface NutritionTagsResponse {
  success: boolean;
  data: { tags: string[] };
}

export interface NutritionParseItem {
  nameZh: string;
  nameEn: string;
  serving: string;
  quantity: number;
  unitCalories: number;
  unitProtein: number;
  unitCarbs: number;
  unitFat: number;
  mealType?: NutritionMealType;
  grams?: number;
  confidence?: NutritionParseConfidence;
}

export interface NutritionParseExistingItem {
  id: string;
  nameZh: string;
  nameEn?: string;
  serving: string;
  quantity: number;
  totalCalories: number;
  totalProtein: number;
  totalCarbs: number;
  totalFat: number;
}

export interface NutritionParseUpdate {
  targetId: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  serving?: string;
  quantity?: number;
  reason?: string;
}

export interface NutritionParseRequest {
  text?: string;
  imageBase64?: string;
  imageMimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  locale?: 'zh' | 'en';
  bodyweight?: number;
  proteinTarget?: number;
  calorieTarget?: number;
  existingItems?: NutritionParseExistingItem[];
}

export interface NutritionParseResponse {
  success: boolean;
  data: {
    items: NutritionParseItem[];
    updates?: NutritionParseUpdate[];
    removeIds?: string[];
    suggestedTags?: string[];
    mealType?: NutritionMealType;
    confidence?: NutritionParseConfidence;
  };
  model?: string;
}

export type NutritionCoachStatus =
  | 'on_track'
  | 'adjust_today'
  | 'recover_gently'
  | 'protect_floor';

export interface NutritionCoachMealAction {
  timing: string;
  suggestion: string;
  approxMacros: string;
}

export interface NutritionCoachData {
  headline: string;
  status: NutritionCoachStatus;
  diagnosis: string;
  mealActionPlan: NutritionCoachMealAction[];
  tomorrowGuidance: string;
  guardrailReminder?: string;
}

export interface WeeklyReviewResponse {
  success: boolean;
  data: Omit<NormalizedWeeklyReview, 'schemaVersion' | 'deloadRecommendation'> & {
    schemaVersion?: 1 | 2;
    deloadRecommendation: {
      needed: boolean;
      level?: 'none' | 'local_reduce' | 'reactive_deload';
      reasoning: string;
      prescription?: string;
    };
  };
}

export interface DailyStrengthAnalysisRequest {
  session: {
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    perceivedGoal?: 'hypertrophy' | 'strength' | 'powerbuilding' | 'fat_loss_maintenance' | 'technique' | 'recovery' | 'unknown';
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
    trackingMode?: string | null;
    avgConfidence?: number | null;
    warnings?: string[];
  }>;
  recentNutrition?: RecentNutrition;
  athleteContext?: string;
}

export interface NutritionCoachRequest {
  date: string;
  locale?: string;
  goal: NutritionGoal;
  dayType: NutritionDayType;
  cyclingMode: NutritionCyclingMode;
  rolloverMode: NutritionRolloverMode;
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
    dayType?: NutritionDayType;
    statusTags?: string[];
    isPartialLog?: boolean;
  }>;
  adaptiveTdee?: AdaptiveTdeeSummary;
  userQuestion?: string;
  athleteContext?: string;
}

export interface WeeklyReviewUnifiedDecision {
  primaryCause:
    | 'fatigue'
    | 'fueling_deficit'
    | 'recovery_mismatch'
    | 'ready_to_progress'
    | 'insufficient_data';
  headline: string;
  rationale: string;
  nutritionAdherencePct?: number | null;
  avgMuscleReadinessPct?: number | null;
}

export interface WeeklyReviewInterventionOutcome {
  appliedAt: string;
  triggerType: string;
  summary: string;
  verdict?: 'improved' | 'unchanged' | 'worsened' | 'pending';
}

export interface WeeklyReviewRequest {
  sessions: Array<{
    date: string;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    mainLifts: Array<{
      nameEn: string;
      nameZh: string;
      topWeight: number;
      topReps: number;
      avgRpe: number;
      role?: string;
      workingSets?: number;
      plannedRpe?: number;
    }>;
  }>;
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries?: WeeklyReviewNutritionEntry[];
  nutritionTargets?: WeeklyReviewNutritionTargets;
  currentPhase?: string;
  weekNumber?: number;
  muscleGroupSets?: Array<{ muscle: string; sets: number }>;
  formAnalysisSummary?: PeriodicFormLiftTrend[];
  adaptiveTdeeSummary?: AdaptiveTdeeSummary;
  unifiedWeeklyDecision?: WeeklyReviewUnifiedDecision;
  interventionOutcomes?: WeeklyReviewInterventionOutcome[];
}

export interface PlanGenerationRequest {
  goalType: 'hypertrophy' | 'strength' | 'maintenance' | 'powerbuilding';
  experienceLevel?: 'beginner' | 'intermediate' | 'advanced';
  trainingDaysPerWeek: number;
  maxSessionDuration: number;
  durationWeeks: number;
  includesDeload: boolean;
  squatMax?: number | null;
  benchMax?: number | null;
  deadliftMax?: number | null;
  unknownMaxes?: boolean;
  skipBigThree?: boolean;
  weakPoints?: string[];
  availableEquipment?: string[];
  limitations?: string[];
  volumeTolerance?: 'low' | 'medium' | 'high';
  intensityPreference?: 'conservative' | 'moderate' | 'aggressive';
  progressionStyle?: 'rpe' | 'percentage' | 'double_progression';
  currentBodyweight?: number;
  avoidExercises?: string[];
  includeExercises?: string[];
  blacklistExercises?: string[];
  weeklyVolumeBounds?: { min?: number; max?: number };
  locale?: 'zh-CN' | 'en';
}

export interface PlanGenerationResponse {
  success: boolean;
  data: {
    name: string;
    type: string;
    description: string;
    policyWarnings?: string[];
    weeks: Array<{
      weekNumber: number;
      phase: string;
      focus: string;
      days: Array<{
        dayNumber: number;
        title: string;
        mainFocus: string;
        estimatedDuration: number;
        exercises: Array<{
          exerciseNameEn: string;
          exerciseNameZh?: string;
          category?: string;
          liftFamily?: string;
          equipment?: string;
          muscleGroups?: string[];
          role: string;
          variation?: string;
          targetSets: number;
          targetReps: number;
          targetRepRange?: string | null;
          targetRpe: number | null;
          targetPercent: number | null;
          targetLoad?: number | null;
          restSeconds?: number;
          notes: string;
          sets?: Array<{
            setNumber?: number;
            setLabel?: string;
            targetReps?: number;
            targetRepRange?: string | null;
            targetLoad?: number;
            targetRpe?: number;
            targetPercent?: number;
            restSeconds?: number;
            notes?: string;
          }>;
        }>;
      }>;
    }>;
  };
}

export interface FatigueAdjustmentLiftTrend {
  liftFamily: string;
  currentE1rm?: number;
  deltaPct?: number;
  trend: 'up' | 'flat' | 'down' | 'unknown';
}

export interface FatigueAdjustmentMuscleRecovery {
  muscleGroup: string;
  readinessPct: number;
  status: string;
}

export interface FatigueAdjustmentInterventionOutcome {
  appliedAt: string;
  triggerType: string;
  summary: string;
  rpeDeviationBefore?: number | null;
  rpeDeviationAfter?: number | null;
  verdict?: 'improved' | 'unchanged' | 'worsened' | 'pending';
}

export interface FatigueAdjustmentRequest {
  programId: string;
  templateKey?: string;
  strategy: string;
  adjustmentWindow: { startDate: string; endDate: string; startWeek: number; weeksToAdjust: number };
  userMaxes: { squat?: number; bench?: number; deadlift?: number };
  fatigueSignals?: {
    recentCompletionRate?: number;
    recentRpeDeviation?: number;
    lastDeloadWeeksAgo?: number;
    avgRpe?: number;
    painNotes?: string;
  };
  liftTrends?: FatigueAdjustmentLiftTrend[];
  muscleRecoverySummary?: FatigueAdjustmentMuscleRecovery[];
  consecutiveFatigueWeeks?: number;
  deterministicOpsSummary?: string[];
  recentInterventionOutcomes?: FatigueAdjustmentInterventionOutcome[];
  plannedSetsPreview: Array<{
    plannedSetId: string;
    weekNumber: number;
    weekPhase?: string;
    dayNumber: number;
    scheduledDate: string;
    exerciseName: string;
    liftFamily: string;
    role: string;
    setLabel: string;
    targetReps?: number;
    targetRepRange?: string;
    targetLoad?: number;
    targetRpe?: number;
    targetPercent?: number;
  }>;
}

export interface FatigueAdjustmentResponse {
  adjustments: Array<{
    plannedSetId: string;
    action: 'adjust_load' | 'adjust_rpe' | 'reduce_sets' | 'no_change';
    loadMultiplier?: number;
    newTargetLoad?: number;
    rpeDelta?: number;
    removeSet?: boolean;
    reason: string;
  }>;
  summary: {
    overallReadiness: 'normal' | 'fatigued' | 'fresh';
    mainReason: string;
    setsAdjusted: number;
    averageAdjustment: number;
  };
}

export interface PlanParseRequest {
  planText: string;
}

export interface FormAnalysisKeyframePayload {
  tag: 'setup' | 'bottom' | 'sticking_point' | 'lockout';
  timestampMs: number;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  imageBase64: string;
}

export interface FormAnalysisRequest {
  exercise: {
    nameEn: string;
    nameZh: string;
    liftFamily: FormLiftFamily;
    weightKg?: number;
    plannedReps?: number;
    plannedRpe?: number;
  };
  report: {
    activeSide: 'left' | 'right';
    durationMs: number;
    fps: number;
    repCount: number;
    velocityLossPct: number | null;
    suggestedRpe: number | null;
    firstRepMcvMs: number | null;
    lastRepMcvMs: number | null;
    depthPassRate: number | null;
    avgTorsoLeanDeg: number | null;
    maxBarDriftNorm: number | null;
    flagSummary: Record<string, number>;
    avgConfidence: number;
    calibrated: boolean;
    reps: Array<Record<string, unknown>>;
    warnings: string[];
  };
  keyframes?: FormAnalysisKeyframePayload[];
  userNotes?: string;
  locale?: 'zh' | 'en';
}

export interface FormAnalysisResponse {
  success: boolean;
  data: FormAiFeedback;
  model?: string;
}
