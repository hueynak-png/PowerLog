import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';

import type {
  PlanAdjustmentHistoryEntry,
  PlanAdjustmentMode,
  PlanAdjustmentScope,
  PlanAdjustmentStatus,
  PlanAdjustmentTriggerSource,
} from '@/src/domain/types';
import generateId from '@/src/lib/uuid';

interface PlanAdjustmentHistoryRow {
  id: string;
  program_id: string;
  cycle_id: string | null;
  scope: string | null;
  trigger_source: string | null;
  mode: string | null;
  status: string | null;
  summary_text: string;
  reason_codes_json: string | null;
  operations_json: string | null;
  created_at: string;
  rolled_back_at: string | null;
}

const PLAN_ADJUSTMENT_SCOPES: ReadonlySet<PlanAdjustmentScope> = new Set([
  'intra_week',
  'next_week',
  'macro_tm',
  'insert_deload',
]);

const PLAN_ADJUSTMENT_TRIGGER_SOURCES: ReadonlySet<PlanAdjustmentTriggerSource> = new Set([
  'post_workout',
  'weekly_review',
  'manual_program',
]);

const PLAN_ADJUSTMENT_MODES: ReadonlySet<PlanAdjustmentMode> = new Set([
  'targeted_load',
  'volume_trim',
  'early_deload',
  'macro_tm',
  'insert_deload',
  'ai_enhanced',
]);

const PLAN_ADJUSTMENT_STATUSES: ReadonlySet<PlanAdjustmentStatus> = new Set([
  'applied',
  'rolled_back',
]);

const isPlanAdjustmentScope = (value: unknown): value is PlanAdjustmentScope =>
  typeof value === 'string' && PLAN_ADJUSTMENT_SCOPES.has(value as PlanAdjustmentScope);

const isPlanAdjustmentTriggerSource = (value: unknown): value is PlanAdjustmentTriggerSource =>
  typeof value === 'string' &&
  PLAN_ADJUSTMENT_TRIGGER_SOURCES.has(value as PlanAdjustmentTriggerSource);

const isPlanAdjustmentMode = (value: unknown): value is PlanAdjustmentMode =>
  typeof value === 'string' && PLAN_ADJUSTMENT_MODES.has(value as PlanAdjustmentMode);

const isPlanAdjustmentStatus = (value: unknown): value is PlanAdjustmentStatus =>
  typeof value === 'string' && PLAN_ADJUSTMENT_STATUSES.has(value as PlanAdjustmentStatus);

const toPlanAdjustmentHistoryEntry = (row: PlanAdjustmentHistoryRow): PlanAdjustmentHistoryEntry => {
  const entry: PlanAdjustmentHistoryEntry = {
    id: row.id,
    programId: row.program_id,
    scope: isPlanAdjustmentScope(row.scope) ? row.scope : 'intra_week',
    triggerSource: isPlanAdjustmentTriggerSource(row.trigger_source)
      ? row.trigger_source
      : 'manual_program',
    mode: isPlanAdjustmentMode(row.mode) ? row.mode : 'targeted_load',
    status: isPlanAdjustmentStatus(row.status) ? row.status : 'applied',
    summaryText: row.summary_text,
    reasonCodesJson: row.reason_codes_json ?? '[]',
    operationsJson: row.operations_json ?? '[]',
    createdAt: row.created_at,
  };

  if (row.cycle_id != null) {
    entry.cycleId = row.cycle_id;
  }

  if (row.rolled_back_at != null) {
    entry.rolledBackAt = row.rolled_back_at;
  }

  return entry;
};

export const addPlanAdjustmentHistory = async (
  db: SQLiteDatabase,
  entry: Omit<PlanAdjustmentHistoryEntry, 'id' | 'createdAt' | 'status'> & {
    id?: string;
    createdAt?: string;
    status?: PlanAdjustmentStatus;
  },
): Promise<PlanAdjustmentHistoryEntry> => {
  const stored: PlanAdjustmentHistoryEntry = {
    ...entry,
    id: entry.id ?? generateId(),
    status: entry.status ?? 'applied',
    createdAt: entry.createdAt ?? new Date().toISOString(),
  };

  await db.runAsync(
    'INSERT INTO plan_adjustment_history (id, program_id, cycle_id, scope, trigger_source, mode, status, summary_text, reason_codes_json, operations_json, created_at, rolled_back_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      stored.id,
      stored.programId,
      stored.cycleId ?? null,
      stored.scope,
      stored.triggerSource,
      stored.mode,
      stored.status,
      stored.summaryText,
      stored.reasonCodesJson,
      stored.operationsJson,
      stored.createdAt,
      stored.rolledBackAt ?? null,
    ],
  );

  return stored;
};

export const getPlanAdjustmentHistoryById = async (
  db: SQLiteDatabase,
  id: string,
): Promise<PlanAdjustmentHistoryEntry | null> => {
  const row = await db.getFirstAsync<PlanAdjustmentHistoryRow>(
    'SELECT * FROM plan_adjustment_history WHERE id = ? LIMIT 1',
    [id],
  );

  return row ? toPlanAdjustmentHistoryEntry(row) : null;
};

export const getPlanAdjustmentHistoryForProgram = async (
  db: SQLiteDatabase,
  programId: string,
  limit = 15,
): Promise<PlanAdjustmentHistoryEntry[]> => {
  const target = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;

  if (target <= 0) {
    return [];
  }

  const rows = await db.getAllAsync<PlanAdjustmentHistoryRow>(
    'SELECT * FROM plan_adjustment_history WHERE program_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    [programId, target],
  );

  return rows.map(toPlanAdjustmentHistoryEntry);
};

export const getLatestAppliedPlanAdjustment = async (
  db: SQLiteDatabase,
  programId: string,
  scope?: PlanAdjustmentScope,
): Promise<PlanAdjustmentHistoryEntry | null> => {
  const params: string[] = [programId];
  let query =
    "SELECT * FROM plan_adjustment_history WHERE program_id = ? AND status = 'applied'";

  if (scope !== undefined) {
    query += ' AND scope = ?';
    params.push(scope);
  }

  query += ' ORDER BY created_at DESC, rowid DESC LIMIT 1';

  const row = await db.getFirstAsync<PlanAdjustmentHistoryRow>(query, params);

  return row ? toPlanAdjustmentHistoryEntry(row) : null;
};

export const markPlanAdjustmentRolledBack = async (
  db: SQLiteDatabase,
  id: string,
  rolledBackAt?: string,
): Promise<void> => {
  await db.runAsync(
    "UPDATE plan_adjustment_history SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?",
    [rolledBackAt ?? new Date().toISOString(), id],
  );
};

export const deletePlanAdjustmentHistory = async (db: SQLiteDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM plan_adjustment_history WHERE id = ?', [id]);
};
