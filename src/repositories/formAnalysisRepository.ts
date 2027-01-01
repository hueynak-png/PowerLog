import type { PowerLogDatabase } from '@/src/db/types';
import type {
  FormAiFeedback,
  FormLiftFamily,
  FormRepMetric,
  PeriodicFormLiftTrend,
  SetFormAnalysisRecord,
} from '@/src/domain/types';
import { formatLocalDate } from '@/src/lib/date';
import generateId from '@/src/lib/uuid';

interface SetFormAnalysisRow {
  id: string;
  workout_set_id: string | null;
  workout_session_id: string | null;
  exercise_id: string | null;
  exercise_name_en: string;
  exercise_name_zh: string;
  lift_family: FormLiftFamily;
  analyzed_at: string;
  analyzed_date: string;
  source: SetFormAnalysisRecord['source'];
  weight_kg: number | null;
  rep_count: number;
  velocity_loss_pct: number | null;
  calibrated: number;
  first_rep_mcv_ms: number | null;
  last_rep_mcv_ms: number | null;
  suggested_rpe: number | null;
  actual_rpe_at_save: number | null;
  depth_pass_rate: number | null;
  avg_torso_lean_deg: number | null;
  max_bar_drift_norm: number | null;
  flag_summary_json: string | null;
  reps_json: string | null;
  ai_feedback_json: string | null;
  tracking_mode?: string | null;
  avg_confidence?: number | null;
  warnings_json?: string | null;
}

export type SaveSetFormAnalysisInput = Omit<
  SetFormAnalysisRecord,
  'id' | 'analyzedAt' | 'analyzedDate'
> & {
  analyzedAt?: string;
  analyzedDate?: string;
};

const WRITE_COLUMNS = [
  'workout_set_id',
  'workout_session_id',
  'exercise_id',
  'exercise_name_en',
  'exercise_name_zh',
  'lift_family',
  'analyzed_at',
  'analyzed_date',
  'source',
  'weight_kg',
  'rep_count',
  'velocity_loss_pct',
  'calibrated',
  'first_rep_mcv_ms',
  'last_rep_mcv_ms',
  'suggested_rpe',
  'actual_rpe_at_save',
  'depth_pass_rate',
  'avg_torso_lean_deg',
  'max_bar_drift_norm',
  'flag_summary_json',
  'reps_json',
  'ai_feedback_json',
  'tracking_mode',
  'avg_confidence',
  'warnings_json',
] as const;

const INSERT_SQL = `INSERT INTO set_form_analyses (id, ${WRITE_COLUMNS.join(', ')})
  VALUES (${new Array(WRITE_COLUMNS.length + 1).fill('?').join(', ')})`;

const UPDATE_SQL = `UPDATE set_form_analyses
  SET ${WRITE_COLUMNS.map((column) => `${column} = ?`).join(', ')}
  WHERE id = ?`;

const safeParseJson = (raw: string | null | undefined): unknown => {
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const parseFlagSummary = (raw: string | null | undefined): Record<string, number> => {
  const parsed = safeParseJson(raw);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const summary: Record<string, number> = {};

  for (const [flag, count] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof count === 'number' && Number.isFinite(count)) {
      summary[flag] = count;
    }
  }

  return summary;
};

const parseReps = (raw: string | null | undefined): FormRepMetric[] => {
  const parsed = safeParseJson(raw);
  return Array.isArray(parsed) ? (parsed as FormRepMetric[]) : [];
};

const parseAiFeedback = (raw: string | null | undefined): FormAiFeedback | null => {
  const parsed = safeParseJson(raw);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  return parsed as FormAiFeedback;
};

const parseWarnings = (raw: string | null | undefined): string[] => {
  const parsed = safeParseJson(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is string => typeof item === 'string');
};

const toSetFormAnalysisRecord = (row: SetFormAnalysisRow): SetFormAnalysisRecord => ({
  id: row.id,
  workoutSetId: row.workout_set_id,
  workoutSessionId: row.workout_session_id,
  exerciseId: row.exercise_id,
  exerciseNameEn: row.exercise_name_en,
  exerciseNameZh: row.exercise_name_zh,
  liftFamily: row.lift_family,
  analyzedAt: row.analyzed_at,
  analyzedDate: row.analyzed_date,
  source: row.source,
  weightKg: row.weight_kg,
  repCount: row.rep_count,
  velocityLossPct: row.velocity_loss_pct,
  calibrated: Boolean(row.calibrated),
  firstRepMcvMs: row.first_rep_mcv_ms,
  lastRepMcvMs: row.last_rep_mcv_ms,
  suggestedRpe: row.suggested_rpe,
  actualRpeAtSave: row.actual_rpe_at_save,
  depthPassRate: row.depth_pass_rate,
  avgTorsoLeanDeg: row.avg_torso_lean_deg,
  maxBarDriftNorm: row.max_bar_drift_norm,
  flagSummary: parseFlagSummary(row.flag_summary_json),
  reps: parseReps(row.reps_json),
  aiFeedback: parseAiFeedback(row.ai_feedback_json),
  trackingMode: row.tracking_mode ?? null,
  avgConfidence: typeof row.avg_confidence === 'number' && Number.isFinite(row.avg_confidence)
    ? row.avg_confidence
    : null,
  warnings: parseWarnings(row.warnings_json),
});

const buildWriteParams = (record: SetFormAnalysisRecord): Array<string | number | null> => [
  record.workoutSetId ?? null,
  record.workoutSessionId ?? null,
  record.exerciseId ?? null,
  record.exerciseNameEn,
  record.exerciseNameZh,
  record.liftFamily,
  record.analyzedAt,
  record.analyzedDate,
  record.source,
  record.weightKg ?? null,
  record.repCount,
  record.velocityLossPct ?? null,
  record.calibrated ? 1 : 0,
  record.firstRepMcvMs ?? null,
  record.lastRepMcvMs ?? null,
  record.suggestedRpe ?? null,
  record.actualRpeAtSave ?? null,
  record.depthPassRate ?? null,
  record.avgTorsoLeanDeg ?? null,
  record.maxBarDriftNorm ?? null,
  JSON.stringify(record.flagSummary ?? {}),
  JSON.stringify(record.reps ?? []),
  record.aiFeedback ? JSON.stringify(record.aiFeedback) : null,
  record.trackingMode ?? null,
  typeof record.avgConfidence === 'number' && Number.isFinite(record.avgConfidence)
    ? record.avgConfidence
    : null,
  JSON.stringify(record.warnings ?? []),
];

export const saveSetFormAnalysis = async (
  db: PowerLogDatabase,
  input: SaveSetFormAnalysisInput,
): Promise<SetFormAnalysisRecord> => {
  const existingRow = input.workoutSetId
    ? await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM set_form_analyses WHERE workout_set_id = ? LIMIT 1',
        [input.workoutSetId],
      )
    : null;

  const saved: SetFormAnalysisRecord = {
    ...input,
    id: existingRow?.id ?? generateId(),
    analyzedAt: input.analyzedAt ?? new Date().toISOString(),
    analyzedDate: input.analyzedDate ?? formatLocalDate(new Date()),
    trackingMode: input.trackingMode ?? null,
    avgConfidence:
      typeof input.avgConfidence === 'number' && Number.isFinite(input.avgConfidence)
        ? input.avgConfidence
        : null,
    warnings: Array.isArray(input.warnings) ? input.warnings : [],
  };

  const params = buildWriteParams(saved);

  if (existingRow) {
    await db.runAsync(UPDATE_SQL, [...params, saved.id]);
  } else {
    await db.runAsync(INSERT_SQL, [saved.id, ...params]);
  }

  return saved;
};

export const updateSetFormAnalysisAiFeedback = async (
  db: PowerLogDatabase,
  id: string,
  aiFeedback: FormAiFeedback,
): Promise<void> => {
  await db.runAsync('UPDATE set_form_analyses SET ai_feedback_json = ? WHERE id = ?', [
    JSON.stringify(aiFeedback),
    id,
  ]);
};

export const getFormAnalysisBySetId = async (
  db: PowerLogDatabase,
  workoutSetId: string,
): Promise<SetFormAnalysisRecord | null> => {
  const row = await db.getFirstAsync<SetFormAnalysisRow>(
    'SELECT * FROM set_form_analyses WHERE workout_set_id = ? LIMIT 1',
    [workoutSetId],
  );

  return row ? toSetFormAnalysisRecord(row) : null;
};

export const getFormAnalysesBySession = async (
  db: PowerLogDatabase,
  workoutSessionId: string,
): Promise<SetFormAnalysisRecord[]> => {
  const rows = await db.getAllAsync<SetFormAnalysisRow>(
    `SELECT * FROM set_form_analyses
     WHERE workout_session_id = ?
     ORDER BY analyzed_at ASC`,
    [workoutSessionId],
  );

  return rows.map(toSetFormAnalysisRecord);
};

export const getFormAnalysesForSession = getFormAnalysesBySession;

interface MatchedFormAnalysisRow extends SetFormAnalysisRow {
  linked_actual_rpe?: number | null;
  linked_vbt_suggested_rpe?: number | null;
}

/**
 * Returns recent VBT form analyses paired with an independent athlete RPE
 * (either from the linked `workout_sets.actual_rpe` or `actual_rpe_at_save`)
 * for Personal RPE Calibration analytics.
 */
export const getMatchedFormAnalysesForAnalytics = async (
  db: PowerLogDatabase,
  limit = 50,
): Promise<SetFormAnalysisRecord[]> => {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = await db.getAllAsync<MatchedFormAnalysisRow>(
    `SELECT
       sfa.*,
       ws.actual_rpe AS linked_actual_rpe,
       ws.vbt_suggested_rpe AS linked_vbt_suggested_rpe
     FROM set_form_analyses sfa
     LEFT JOIN workout_sets ws ON ws.id = sfa.workout_set_id
     WHERE (sfa.suggested_rpe IS NOT NULL OR ws.vbt_suggested_rpe IS NOT NULL)
       AND (ws.actual_rpe IS NOT NULL OR sfa.actual_rpe_at_save IS NOT NULL)
     ORDER BY sfa.analyzed_at DESC
     LIMIT ?`,
    [safeLimit],
  );

  return rows.map((row) => {
    const record = toSetFormAnalysisRecord(row);
    return {
      ...record,
      suggestedRpe: record.suggestedRpe ?? row.linked_vbt_suggested_rpe ?? null,
      actualRpeAtSave: row.linked_actual_rpe ?? record.actualRpeAtSave ?? null,
    };
  });
};

export const getFormAnalysesByDateRange = async (
  db: PowerLogDatabase,
  startDate: string,
  endDate: string,
): Promise<SetFormAnalysisRecord[]> => {
  const rows = await db.getAllAsync<SetFormAnalysisRow>(
    `SELECT * FROM set_form_analyses
     WHERE analyzed_date >= ? AND analyzed_date <= ?
     ORDER BY analyzed_date ASC, analyzed_at ASC`,
    [startDate, endDate],
  );

  return rows.map(toSetFormAnalysisRecord);
};

export const deleteFormAnalysis = async (db: PowerLogDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM set_form_analyses WHERE id = ?', [id]);
};

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

const average = (values: number[]): number | null => {
  if (values.length === 0) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
};

const roundAverage = (values: number[], decimals: number): number | null => {
  const avg = average(values);
  return avg === null ? null : roundTo(avg, decimals);
};

const collectNumbers = (
  records: SetFormAnalysisRecord[],
  selector: (record: SetFormAnalysisRecord) => number | null | undefined,
): number[] => {
  const values: number[] = [];

  for (const record of records) {
    const value = selector(record);

    if (typeof value === 'number' && Number.isFinite(value)) {
      values.push(value);
    }
  }

  return values;
};

const mostCommonValue = (values: string[]): string => {
  const counts = new Map<string, number>();
  let best = values[0] ?? '';
  let bestCount = 0;

  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);

    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }

  return best;
};

export const aggregateFormTrends = (
  records: SetFormAnalysisRecord[],
): PeriodicFormLiftTrend[] => {
  const groups = new Map<FormLiftFamily, SetFormAnalysisRecord[]>();

  for (const record of records) {
    const existing = groups.get(record.liftFamily);

    if (existing) {
      existing.push(record);
    } else {
      groups.set(record.liftFamily, [record]);
    }
  }

  const trends: PeriodicFormLiftTrend[] = [];

  for (const [liftFamily, groupRecords] of groups) {
    const chronological = [...groupRecords].sort((a, b) =>
      (a.analyzedAt ?? '').localeCompare(b.analyzedAt ?? ''),
    );

    const analyzedSets = groupRecords.length;
    const totalReps = groupRecords.reduce(
      (sum, record) => sum + (record.repCount || record.reps?.length || 0),
      0,
    );

    const avgWeightKg = roundAverage(
      collectNumbers(groupRecords, (record) => record.weightKg),
      1,
    );
    const avgVelocityLossPct = roundAverage(
      collectNumbers(groupRecords, (record) => record.velocityLossPct),
      1,
    );
    const avgLastRepMcvMs = roundAverage(
      collectNumbers(groupRecords, (record) => record.lastRepMcvMs),
      2,
    );
    const depthPassRate = roundAverage(
      collectNumbers(groupRecords, (record) => record.depthPassRate),
      2,
    );
    const avgTorsoLeanDeg = roundAverage(
      collectNumbers(groupRecords, (record) => record.avgTorsoLeanDeg),
      1,
    );

    const rpeDeltas: number[] = [];

    for (const record of groupRecords) {
      if (
        typeof record.actualRpeAtSave === 'number' &&
        typeof record.suggestedRpe === 'number'
      ) {
        rpeDeltas.push(record.actualRpeAtSave - record.suggestedRpe);
      }
    }

    const avgRpeDelta = roundAverage(rpeDeltas, 1);

    const velocityLossOrdered = chronological.filter(
      (record) =>
        typeof record.velocityLossPct === 'number' &&
        Number.isFinite(record.velocityLossPct),
    );

    let firstHalfAvgVlPct: number | null = null;
    let secondHalfAvgVlPct: number | null = null;

    if (velocityLossOrdered.length >= 2) {
      const mid = Math.floor(velocityLossOrdered.length / 2);
      const firstHalf = velocityLossOrdered.slice(0, mid);
      const secondHalf = velocityLossOrdered.slice(mid);

      firstHalfAvgVlPct = roundAverage(
        firstHalf.map((record) => record.velocityLossPct as number),
        1,
      );
      secondHalfAvgVlPct = roundAverage(
        secondHalf.map((record) => record.velocityLossPct as number),
        1,
      );
    }

    const flagCounts = new Map<string, number>();

    for (const record of groupRecords) {
      const summary = record.flagSummary ?? {};

      for (const [flag, count] of Object.entries(summary)) {
        if (typeof count !== 'number' || !Number.isFinite(count)) {
          continue;
        }

        flagCounts.set(flag, (flagCounts.get(flag) ?? 0) + count);
      }
    }

    const topFlags = Array.from(flagCounts.entries())
      .map(([flag, count]) => ({ flag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    trends.push({
      liftFamily,
      exerciseNameEn: mostCommonValue(groupRecords.map((record) => record.exerciseNameEn)),
      exerciseNameZh: mostCommonValue(groupRecords.map((record) => record.exerciseNameZh)),
      analyzedSets,
      totalReps,
      avgWeightKg,
      avgVelocityLossPct,
      avgLastRepMcvMs,
      firstHalfAvgVlPct,
      secondHalfAvgVlPct,
      depthPassRate,
      avgTorsoLeanDeg,
      avgRpeDelta,
      topFlags,
    });
  }

  return trends;
};

export const aggregateFormTrendsByDateRange = async (
  db: PowerLogDatabase,
  startDate: string,
  endDate: string,
): Promise<PeriodicFormLiftTrend[]> => {
  const records = await getFormAnalysesByDateRange(db, startDate, endDate);
  return aggregateFormTrends(records);
};

export const getRecentSetFormAnalyses = async (
  db: PowerLogDatabase,
  limit = 20,
  liftFamily?: FormLiftFamily,
): Promise<SetFormAnalysisRecord[]> => {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = liftFamily
    ? await db.getAllAsync<SetFormAnalysisRow>(
        `SELECT * FROM set_form_analyses
         WHERE lift_family = ?
         ORDER BY analyzed_at DESC
         LIMIT ?`,
        [liftFamily, safeLimit],
      )
    : await db.getAllAsync<SetFormAnalysisRow>(
        `SELECT * FROM set_form_analyses
         ORDER BY analyzed_at DESC
         LIMIT ?`,
        [safeLimit],
      );

  return rows.map(toSetFormAnalysisRecord);
};
