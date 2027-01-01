import type {
  CyclePhase,
  PlanAdjustmentHistoryEntry,
  PlanAdjustmentMode,
  PlanAdjustmentScope,
  PlanAdjustmentTriggerSource,
  PlannedSet,
} from '@/src/domain/types';
import type { MuscleRecoveryEntry, MuscleSetLogEntry } from '@/src/lib/muscleRecovery';

export type AdjustmentLiftFamily = 'squat' | 'bench' | 'deadlift' | 'accessory';
export type BigThreeLift = 'squat' | 'bench' | 'deadlift';
export type ReadinessLevel = 'green' | 'yellow' | 'red' | 'fresh' | 'unknown';
export type NextWeekCalibrationMode = 'targeted_load' | 'volume_trim' | 'early_deload';

export interface LiftFamilySignal {
  liftFamily: AdjustmentLiftFamily;
  completedSetCount: number;
  avgRpe: number | null;
  avgRpeDeviation: number | null;
  missedRepSetCount: number;
  hasPain: boolean;
  painNotes: string[];
  sessionCount: number;
  latestTopE1rm: number | null;
  baselineE1rm: number | null;
  e1rmTrendPct: number | null;
}

export interface ProjectedMuscleFatigue {
  date: string;
  entries: MuscleRecoveryEntry[];
  byMuscle: Record<string, number>;
  fatiguedMuscles: string[];
  lowestRecoveryPct: number;
}

export interface MacroTmRecommendation {
  liftType: BigThreeLift;
  currentTm: number;
  recommendedTm: number;
  deltaKg: number;
  deltaPct: number;
  sessionCount28d: number;
  avgRpeDeviation28d: number | null;
  e1rmTrendPct28d: number | null;
  shouldAdjust: boolean;
  reasonZh: string;
  reasonEn: string;
}

export interface PlanAdjustmentSignals {
  programId: string;
  cycleId?: string;
  currentWeek: number;
  currentDay: number;
  currentPhase: CyclePhase;
  referenceDate: string;
  analyzedSessionCount: number;
  hasSufficientData?: boolean;
  recentCompletionRate: number;
  overallAvgRpe: number | null;
  overallAvgRpeDeviation: number | null;
  lastDeloadWeeksAgo: number | null;
  nutritionDeficitActive: boolean;
  consecutiveHighFatigueWeeks: number;
  hasAnyPain: boolean;
  painNotes: string[];
  byLiftFamily: Record<AdjustmentLiftFamily, LiftFamilySignal>;
  byAccessoryExerciseId?: Record<string, LiftFamilySignal>;
  macroByLift: Record<BigThreeLift, LiftFamilySignal>;
  muscleRecoveryByDate: Record<string, ProjectedMuscleFatigue>;
  macroRecommendations: MacroTmRecommendation[];
  readinessLevel: ReadinessLevel;
  recommendedNextWeekMode: NextWeekCalibrationMode;
  reasonCodes: string[];
  headlineZh: string;
  headlineEn: string;
  reasonsZh: string[];
  reasonsEn: string[];
}

export interface UpdateSetOperation {
  kind: 'update_set';
  id: string;
  groupKey: string;
  plannedSetId: string;
  plannedExerciseId: string;
  programDayId: string;
  weekNumber: number;
  dayNumber: number;
  dayTitle: string;
  scheduledDate: string;
  exerciseNameZh: string;
  exerciseNameEn: string;
  liftFamily: AdjustmentLiftFamily;
  setNumber: number;
  setLabel?: string;
  updateBaseLoad?: boolean;
  before: PlannedSet;
  after: PlannedSet;
  factor: number;
  rpeDelta: number;
  reasonZh: string;
  reasonEn: string;
}

export interface RemoveSetOperation {
  kind: 'remove_set';
  id: string;
  groupKey: string;
  plannedSetId: string;
  plannedExerciseId: string;
  programDayId: string;
  weekNumber: number;
  dayNumber: number;
  dayTitle: string;
  scheduledDate: string;
  exerciseNameZh: string;
  exerciseNameEn: string;
  liftFamily: AdjustmentLiftFamily;
  setNumber: number;
  setLabel?: string;
  before: PlannedSet;
  reasonZh: string;
  reasonEn: string;
}

export interface UpdateWeekPhaseOperation {
  kind: 'update_week_phase';
  id: string;
  groupKey: string;
  programWeekId: string;
  weekNumber: number;
  beforePhase: CyclePhase;
  afterPhase: CyclePhase;
  beforeFocus?: string;
  afterFocus?: string;
  reasonZh: string;
  reasonEn: string;
}

export interface UpdateMaxOperation {
  kind: 'update_max';
  id: string;
  groupKey: string;
  liftType: BigThreeLift;
  beforeOneRm: number;
  afterOneRm: number;
  deltaKg: number;
  deltaPct: number;
  createdMaxId?: string;
  reasonZh: string;
  reasonEn: string;
}

export interface ShiftedWeekRecord {
  programWeekId: string;
  fromWeekNumber: number;
  toWeekNumber: number;
}

export interface ShiftedDayRecord {
  programDayId: string;
  fromDate?: string;
  toDate?: string;
}

export interface InsertDeloadWeekOperation {
  kind: 'insert_deload_week';
  id: string;
  groupKey: string;
  programId: string;
  insertAfterWeekNumber: number;
  sourceWeekNumber: number;
  newWeekNumber: number;
  loadMultiplier: number;
  rpeDelta: number;
  previousDurationWeeks: number;
  shiftedWeeks: ShiftedWeekRecord[];
  shiftedDays: ShiftedDayRecord[];
  insertedWeekId?: string;
  insertedDayIds?: string[];
  insertedExerciseIds?: string[];
  insertedSetIds?: string[];
  reasonZh: string;
  reasonEn: string;
}

export type PlanAdjustmentOperation =
  | UpdateSetOperation
  | RemoveSetOperation
  | UpdateWeekPhaseOperation
  | UpdateMaxOperation
  | InsertDeloadWeekOperation;

export interface PlanAdjustmentProposal {
  scope: PlanAdjustmentScope;
  mode: PlanAdjustmentMode;
  triggerSource: PlanAdjustmentTriggerSource;
  programId: string;
  cycleId?: string;
  readinessLevel: ReadinessLevel;
  shouldPrompt: boolean;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  reasonCodes: string[];
  signals: PlanAdjustmentSignals;
  operations: PlanAdjustmentOperation[];
  usedAi: boolean;
  aiNoteZh?: string;
  aiNoteEn?: string;
}

export interface PlanAdjustmentOptions {
  referenceDate?: string;
  triggerSource?: PlanAdjustmentTriggerSource;
  plateIncrementKg?: number;
  benchIncrementKg?: number;
  useAi?: boolean;
  recentWindowDays?: number;
  macroWindowDays?: number;
  signals?: PlanAdjustmentSignals;
}

export interface ApplyPlanAdjustmentResult {
  historyEntry: PlanAdjustmentHistoryEntry;
  appliedOperationIds: string[];
  appliedCount: number;
  affectedExerciseIds: string[];
}

export interface RollbackPlanAdjustmentResult {
  historyId: string;
  rolledBackCount: number;
  rolledBackAt: string;
  affectedExerciseIds: string[];
}

export interface CompletedSessionMetaInput {
  sessionId: string;
  programDayId?: string | null;
  weekNumber?: number | null;
  date: string;
  startedAt: string;
  endedAt?: string | null;
  completionRate?: number | null;
  notes?: string | null;
}

export interface CompletedSessionSetInput {
  sessionId: string;
  exerciseId?: string | null;
  date: string;
  startedAt: string;
  weekNumber?: number | null;
  liftFamily: string;
  role?: string | null;
  plannedReps?: number | null;
  actualReps?: number | null;
  plannedRpe?: number | null;
  actualRpe?: number | null;
  actualWeight?: number | null;
  setNotes?: string | null;
  exerciseNotes?: string | null;
  sessionNotes?: string | null;
}

export interface AnalyzeFatigueSignalsInput {
  programId: string;
  cycleId?: string;
  currentWeek: number;
  currentDay: number;
  currentPhase: CyclePhase;
  referenceDate: string;
  recentSessions: CompletedSessionMetaInput[];
  recentSets: CompletedSessionSetInput[];
  macroSets: CompletedSessionSetInput[];
  muscleEntries7d: MuscleSetLogEntry[];
  upcomingScheduledDates: string[];
  programWeeks: Array<{ weekNumber: number; phase: CyclePhase }>;
  nutritionDeficitActive: boolean;
  currentMaxes: Partial<Record<BigThreeLift, number>>;
  plateIncrementKg?: number;
  benchIncrementKg?: number;
}
