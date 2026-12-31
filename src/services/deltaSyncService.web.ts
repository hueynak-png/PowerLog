import type { PowerLogDatabase } from '@/src/db/types';
import {
  getActiveUserId,
  getScopedLocalStorageItem,
  removeScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

import { getWebClientId } from './syncService.web';

const DELTA_STATE_KEY = 'ironbase-delta-sync-state-v1';
const API_BASE = '/api/sync/delta';
const DELTA_TIMEOUT_MS = 12_000;
// Safety cap for a single drain (200 ops/page -> 100k ops) so a misbehaving server cannot loop us
// forever. Hitting it never skips ops: the cursor only advances to the highest seq actually
// received and the next cycle continues from there.
const MAX_PULL_PAGES = 500;
// Remote ops SQLite rejects (typically a missing FK parent) are retried on later cycles.
const APPLY_RETRY_PASSES = 3;
const MAX_DEFERRED_OPS = 200;
const MAX_DEFERRED_ATTEMPTS = 10;
const ROW_LOOKUP_CHUNK = 200;
const PUSH_BATCH_SIZE = 200;

export const DELTA_TRACKED_TABLES = [
  'profile',
  'exercises',
  'workout_sessions',
  'workout_exercises',
  'workout_sets',
  'set_form_analyses',
  'bodyweight_entries',
  'nutrition_entries',
  'nutrition_presets',
  'nutrition_target_history',
  'maxes',
  'rest_days',
  'weekly_reviews',
  'program_day_reschedules',
] as const;

export type DeltaTableName = (typeof DELTA_TRACKED_TABLES)[number];

const DELTA_TABLE_PRIMARY_KEY: Record<DeltaTableName, string> = {
  profile: 'id',
  exercises: 'id',
  workout_sessions: 'id',
  workout_exercises: 'id',
  workout_sets: 'id',
  set_form_analyses: 'id',
  bodyweight_entries: 'id',
  nutrition_entries: 'id',
  nutrition_presets: 'id',
  nutrition_target_history: 'id',
  maxes: 'id',
  rest_days: 'date',
  weekly_reviews: 'id',
  program_day_reschedules: 'id',
};

/**
 * Exact SQLite column allowlists matching src/db/schema.ts.
 * Prevents unknown/malicious payload fields from being interpolated into SQL.
 */
export const DELTA_TABLE_COLUMNS: Record<DeltaTableName, readonly string[]> = {
  profile: [
    'id',
    'name',
    'preferred_unit',
    'default_session_duration',
    'preferred_training_days_per_week',
    'last_settings_saved_at',
    'protein_target_grams',
    'calorie_target',
    'nutrition_goal',
    'nutrition_cycling_mode',
    'nutrition_rollover_mode',
    'fat_target_grams',
    'carb_target_grams',
    'training_day_calorie_boost_pct',
    'target_weekly_weight_rate_pct',
    'estimated_tdee',
    'tdee_updated_at',
  ],
  exercises: [
    'id',
    'name_en',
    'name_zh',
    'category',
    'lift_family',
    'role',
    'muscle_groups',
    'equipment',
    'is_custom',
  ],
  workout_sessions: [
    'id',
    'program_day_id',
    'date',
    'started_at',
    'ended_at',
    'duration_seconds',
    'completion_rate',
    'total_volume',
    'notes',
    'ai_summary_status',
    'ai_summary_json',
  ],
  workout_exercises: [
    'id',
    'workout_session_id',
    'exercise_id',
    'planned_exercise_id',
    'order_index',
    'notes',
  ],
  workout_sets: [
    'id',
    'workout_exercise_id',
    'set_number',
    'set_label',
    'planned_weight',
    'actual_weight',
    'planned_reps',
    'actual_reps',
    'planned_rep_range',
    'planned_rpe',
    'actual_rpe',
    'planned_percent',
    'completed',
    'is_warmup',
    'notes',
  ],
  set_form_analyses: [
    'id',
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
  ],
  bodyweight_entries: ['id', 'date', 'bodyweight', 'notes'],
  nutrition_entries: [
    'id',
    'date',
    'status_tags',
    'notes',
    'ai_tags',
    'food_items_json',
    'total_calories',
    'total_protein',
    'total_carbs',
    'total_fat',
    'updated_at',
    'day_type_override',
    'is_partial_log',
    'resolved_calorie_target',
    'resolved_protein_target',
    'resolved_carb_target',
    'resolved_fat_target',
  ],
  nutrition_presets: ['id', 'name', 'food_items_json', 'created_at', 'updated_at'],
  nutrition_target_history: [
    'id',
    'source',
    'reason',
    'previous_targets_json',
    'next_targets_json',
    'created_at',
  ],
  maxes: ['id', 'lift_type', 'one_rm', 'source', 'date', 'notes'],
  rest_days: ['date', 'reason', 'created_at'],
  weekly_reviews: ['id', 'period_start', 'period_end', 'generated_at', 'status', 'review_json'],
  program_day_reschedules: [
    'id',
    'program_id',
    'program_day_id',
    'from_date',
    'to_date',
    'operation_type',
    'affected_count',
    'created_at',
  ],
};

const UPSERT_ORDER = DELTA_TRACKED_TABLES;

const DELETE_ORDER: readonly DeltaTableName[] = [
  'set_form_analyses',
  'workout_sets',
  'workout_exercises',
  'workout_sessions',
  'exercises',
  'bodyweight_entries',
  'nutrition_entries',
  'nutrition_presets',
  'nutrition_target_history',
  'maxes',
  'rest_days',
  'weekly_reviews',
  'program_day_reschedules',
  'profile',
];

export interface DeltaOpInput {
  id: string;
  tableName: DeltaTableName;
  rowId: string;
  opType: 'upsert' | 'delete';
  payload: Record<string, unknown> | null;
  updatedAt: string;
}

export interface RemoteDeltaOp extends DeltaOpInput {
  seq: number;
  clientId?: string;
  createdAt?: string;
}

export interface DeferredDeltaOp extends RemoteDeltaOp {
  attempts: number;
}

export interface PersistedDeltaState {
  initialized: boolean;
  lastSeq: number;
  fingerprints: Record<DeltaTableName, Record<string, string>>;
  /** Remote ops pulled earlier that could not be applied yet; retried every cycle. Omitted when empty. */
  deferredOps?: DeferredDeltaOp[];
  /**
   * Set when a restore/overwrite re-baselined while the cloud was unreachable: the next sync first
   * jumps the cursor to the cloud head so superseded remote ops are never replayed. Omitted when false.
   */
  pendingCursorAdvance?: boolean;
}

export interface DeltaRowKey {
  tableName: DeltaTableName;
  rowId: string;
}

export interface CapturedTableState {
  rowsByTable: Record<DeltaTableName, Record<string, Record<string, unknown>>>;
  fingerprints: Record<DeltaTableName, Record<string, string>>;
  unavailableTables?: ReadonlySet<DeltaTableName>;
}

export interface ApplyDeltaResult {
  appliedUpserts: number;
  appliedDeletes: number;
  appliedTotal: number;
  skippedOwnOps: number;
  /** Rows written by remote ops; their post-apply fingerprints become the new baseline. */
  appliedRows: DeltaRowKey[];
  /** Winning remote ops that still failed after every retry pass (e.g. missing FK parent). */
  failedOps: RemoteDeltaOp[];
}

export interface DeltaPullResult {
  ops: RemoteDeltaOp[];
  /** Highest seq actually received: the only value that is safe to persist as the next cursor. */
  syncedSeq: number;
  /** Cloud head reported by the server (informational; it may include ops not pulled yet). */
  latestSeq: number;
  /** True when the drain stopped before the server reported the end of the log. */
  hasMore: boolean;
}

export interface DeltaSyncCycleResult {
  pulledOps: number;
  appliedRemoteOps: number;
  pushedOps: number;
  /** Cursor persisted by this cycle. */
  latestSeq: number;
  /** True when more remote ops remain to be pulled by a following cycle. */
  hasMore: boolean;
  /** Remote ops kept for retry because they could not be applied yet. */
  deferredOps: number;
}

const createEmptyTableRecords = <T>(): Record<DeltaTableName, Record<string, T>> =>
  Object.fromEntries(DELTA_TRACKED_TABLES.map((table) => [table, {}])) as Record<
    DeltaTableName,
    Record<string, T>
  >;

const generateOpId = (): string => {
  const cryptoApi =
    typeof globalThis !== 'undefined'
      ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
      : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Fallback below
    }
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

export const canonicalRowFingerprint = (
  row: Record<string, unknown>,
  columns: readonly string[],
): string => {
  const ordered: Record<string, unknown> = {};
  for (const col of columns) {
    const val = row[col];
    ordered[col] = val === undefined ? null : val;
  }
  return JSON.stringify(ordered);
};

const isDeferredDeltaOp = (value: unknown): value is DeferredDeltaOp => {
  if (!value || typeof value !== 'object') return false;
  const op = value as Partial<DeferredDeltaOp>;
  return (
    typeof op.id === 'string' &&
    typeof op.rowId === 'string' &&
    typeof op.seq === 'number' &&
    typeof op.updatedAt === 'string' &&
    (op.opType === 'upsert' || op.opType === 'delete') &&
    typeof op.tableName === 'string' &&
    (DELTA_TRACKED_TABLES as readonly string[]).includes(op.tableName)
  );
};

export const loadPersistedDeltaState = (): PersistedDeltaState => {
  const raw = getScopedLocalStorageItem(DELTA_STATE_KEY);
  if (!raw) {
    return { initialized: false, lastSeq: 0, fingerprints: createEmptyTableRecords<string>() };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDeltaState> & {
      rowHashes?: PersistedDeltaState['fingerprints'];
    };
    const fingerprints = createEmptyTableRecords<string>();
    const storedFingerprints = parsed.rowHashes ?? parsed.fingerprints;
    for (const table of DELTA_TRACKED_TABLES) {
      const storedTable = storedFingerprints?.[table];
      if (storedTable && typeof storedTable === 'object' && !Array.isArray(storedTable)) {
        fingerprints[table] = storedTable as Record<string, string>;
      }
    }
    const deferredOps = Array.isArray(parsed.deferredOps)
      ? parsed.deferredOps.filter(isDeferredDeltaOp).map((op) => ({
        ...op,
        attempts: Number.isFinite(op.attempts) ? op.attempts : 0,
      }))
      : [];
    return {
      initialized: Boolean(parsed.initialized),
      lastSeq:
        typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) && parsed.lastSeq >= 0
          ? parsed.lastSeq
          : 0,
      fingerprints,
      ...(deferredOps.length > 0 ? { deferredOps } : {}),
      ...(parsed.pendingCursorAdvance === true ? { pendingCursorAdvance: true } : {}),
    };
  } catch {
    return { initialized: false, lastSeq: 0, fingerprints: createEmptyTableRecords<string>() };
  }
};

export const savePersistedDeltaState = ({
  initialized,
  lastSeq,
  fingerprints,
  deferredOps,
  pendingCursorAdvance,
}: PersistedDeltaState): void => {
  try {
    setScopedLocalStorageItem(DELTA_STATE_KEY, JSON.stringify({
      version: 1,
      initialized,
      lastSeq,
      rowHashes: fingerprints,
      ...(deferredOps && deferredOps.length > 0 ? { deferredOps } : {}),
      ...(pendingCursorAdvance ? { pendingCursorAdvance: true } : {}),
    }));
  } catch {
    // Best-effort persistence (quota or SSR).
  }
};

export const clearPersistedDeltaState = (): void => {
  try {
    removeScopedLocalStorageItem(DELTA_STATE_KEY);
  } catch {
    // Best effort
  }
};

export const captureTableState = async (
  db: PowerLogDatabase,
): Promise<CapturedTableState> => {
  const rowsByTable = createEmptyTableRecords<Record<string, unknown>>();
  const fingerprints = createEmptyTableRecords<string>();
  const unavailableTables = new Set<DeltaTableName>();

  for (const table of DELTA_TRACKED_TABLES) {
    const pkCol = DELTA_TABLE_PRIMARY_KEY[table];
    const columns = DELTA_TABLE_COLUMNS[table];
    let rows: Record<string, unknown>[];
    try {
      rows = await db.getAllAsync<Record<string, unknown>>(
        `SELECT ${columns.join(', ')} FROM ${table}`,
      );
    } catch (error) {
      if (!(error instanceof Error) || !/no such (table|column):/i.test(error.message)) throw error;
      unavailableTables.add(table);
      continue;
    }
    for (const row of rows) {
      const rowId = String(row[pkCol] ?? '');
      if (!rowId) continue;
      rowsByTable[table][rowId] = row;
      fingerprints[table][rowId] = canonicalRowFingerprint(row, columns);
    }
  }

  return unavailableTables.size > 0
    ? { rowsByTable, fingerprints, unavailableTables }
    : { rowsByTable, fingerprints };
};

export const diffFingerprintsToOps = (
  prevState: PersistedDeltaState,
  currentState: CapturedTableState,
  nowIso: string = new Date().toISOString(),
): DeltaOpInput[] => {
  // On first run before a baseline is established, do not emit synthetic bulk ops;
  // callers will record the initial baseline cleanly after pulling remote ops.
  if (!prevState.initialized) return [];

  const ops: DeltaOpInput[] = [];

  for (const table of UPSERT_ORDER) {
    const prevTable = prevState.fingerprints[table] ?? {};
    const currTable = currentState.fingerprints[table] ?? {};
    const columns = DELTA_TABLE_COLUMNS[table];

    for (const [rowId, currFp] of Object.entries(currTable)) {
      if (prevTable[rowId] !== currFp) {
        const rawRow = currentState.rowsByTable[table][rowId];
        const cleanPayload: Record<string, unknown> = {};
        for (const col of columns) {
          cleanPayload[col] = rawRow[col] === undefined ? null : rawRow[col];
        }
        ops.push({
          id: generateOpId(),
          tableName: table,
          rowId,
          opType: 'upsert',
          payload: cleanPayload,
          updatedAt: nowIso,
        });
      }
    }
  }

  for (const table of DELETE_ORDER) {
    if (currentState.unavailableTables?.has(table)) continue;
    const prevTable = prevState.fingerprints[table] ?? {};
    const currTable = currentState.fingerprints[table] ?? {};

    for (const rowId of Object.keys(prevTable)) {
      if (!(rowId in currTable)) {
        ops.push({
          id: generateOpId(),
          tableName: table,
          rowId,
          opType: 'delete',
          payload: null,
          updatedAt: nowIso,
        });
      }
    }
  }

  return ops;
};

const runInTransactionIfSupported = async <T>(
  db: PowerLogDatabase,
  fn: () => Promise<T>,
): Promise<T> => {
  if (typeof db.withBatchAsync === 'function') {
    return db.withBatchAsync(fn);
  }
  return fn();
};

const deltaRowKey = (tableName: string, rowId: string): string => `${tableName}:${rowId}`;

/** Returns how many rows count as applied; throws when SQLite rejects the write (e.g. FK). */
const applyUpsertOp = async (db: PowerLogDatabase, op: RemoteDeltaOp): Promise<number> => {
  const { payload } = op;
  if (!payload || typeof payload !== 'object') return 0;
  const table = op.tableName;
  const allowedColumns = DELTA_TABLE_COLUMNS[table];
  const pkCol = DELTA_TABLE_PRIMARY_KEY[table];
  const presentCols = allowedColumns.filter((col) => col in payload || col === pkCol);
  const updateCols = presentCols.filter((col) => col !== pkCol);
  const pkValue = payload[pkCol] ?? op.rowId;

  if (updateCols.length === 0) {
    const result = await db.runAsync(`INSERT OR IGNORE INTO ${table} (${pkCol}) VALUES (?)`, [pkValue]);
    return result.changes;
  }

  // SQLite checks NOT NULL constraints on the INSERT before resolving the PK
  // conflict. Update existing rows directly when a partial payload omits fields.
  if (presentCols.length < allowedColumns.length) {
    const result = await db.runAsync(
      `UPDATE ${table} SET ${updateCols.map((col) => `${col} = ?`).join(', ')} WHERE ${pkCol} = ?`,
      [...updateCols.map((col) => payload[col] ?? null), pkValue],
    );
    if (result.changes > 0) return 1;
  }

  const placeholders = presentCols.map(() => '?').join(', ');
  const values = presentCols.map((col) => (col === pkCol ? pkValue : payload[col] ?? null));
  await db.runAsync(
    `INSERT INTO ${table} (${presentCols.join(', ')}) VALUES (${placeholders})
     ON CONFLICT(${pkCol}) DO UPDATE SET ${updateCols.map((col) => `${col} = excluded.${col}`).join(', ')}`,
    values,
  );
  return 1;
};

const applyDeleteOp = async (db: PowerLogDatabase, op: RemoteDeltaOp): Promise<number> => {
  await db.runAsync(`DELETE FROM ${op.tableName} WHERE ${DELTA_TABLE_PRIMARY_KEY[op.tableName]} = ?`, [op.rowId]);
  return 1;
};

/**
 * Applies remote delta ops from other clients cleanly using Last-Write-Wins per (tableName, rowId).
 * Any row present in `protectedLocalKeys` (`${tableName}:${rowId}`) that was mutated locally
 * since the last sync baseline is preserved (local wins on same-row simultaneous edit while
 * non-overlapping rows across both devices merge cleanly).
 *
 * Writes SQLite rejects (typically a missing FK parent) are retried in later passes inside the
 * same transaction. Ops that still fail are returned in `failedOps` so the caller can defer them
 * instead of silently dropping them while the cursor moves past their seq.
 */
export const applyRemoteDeltaOps = async (
  db: PowerLogDatabase,
  ops: readonly RemoteDeltaOp[],
  localClientId: string,
  protectedLocalKeys: ReadonlySet<string> = new Set(),
): Promise<ApplyDeltaResult> => {
  let skippedOwnOps = 0;
  const latestByRow = new Map<string, RemoteDeltaOp>();

  for (const op of ops) {
    if (op.clientId && op.clientId === localClientId) {
      skippedOwnOps += 1;
      continue;
    }
    if (!DELTA_TABLE_COLUMNS[op.tableName]) continue;
    const key = deltaRowKey(op.tableName, op.rowId);
    if (protectedLocalKeys.has(key)) continue;

    const existing = latestByRow.get(key);
    if (
      !existing ||
      op.updatedAt > existing.updatedAt ||
      (op.updatedAt === existing.updatedAt && op.seq > existing.seq)
    ) {
      latestByRow.set(key, op);
    }
  }

  if (latestByRow.size === 0) {
    return { appliedUpserts: 0, appliedDeletes: 0, appliedTotal: 0, skippedOwnOps, appliedRows: [], failedOps: [] };
  }

  const winners = [...latestByRow.values()];
  // Upserts run parent-before-child and deletes child-before-parent so FK constraints stay valid.
  let pendingUpserts = UPSERT_ORDER.flatMap((table) =>
    winners.filter((op) => op.tableName === table && op.opType !== 'delete'));
  let pendingDeletes = DELETE_ORDER.flatMap((table) =>
    winners.filter((op) => op.tableName === table && op.opType === 'delete'));

  let appliedUpserts = 0;
  let appliedDeletes = 0;
  const appliedRows: DeltaRowKey[] = [];

  await runInTransactionIfSupported(db, async () => {
    for (let pass = 0; pass < APPLY_RETRY_PASSES; pass += 1) {
      const failedUpserts: RemoteDeltaOp[] = [];
      const failedDeletes: RemoteDeltaOp[] = [];

      for (const op of pendingUpserts) {
        try {
          appliedUpserts += await applyUpsertOp(db, op);
          appliedRows.push({ tableName: op.tableName, rowId: op.rowId });
        } catch {
          failedUpserts.push(op);
        }
      }
      for (const op of pendingDeletes) {
        try {
          appliedDeletes += await applyDeleteOp(db, op);
          appliedRows.push({ tableName: op.tableName, rowId: op.rowId });
        } catch {
          failedDeletes.push(op);
        }
      }

      const progressed =
        failedUpserts.length + failedDeletes.length < pendingUpserts.length + pendingDeletes.length;
      pendingUpserts = failedUpserts;
      pendingDeletes = failedDeletes;
      if (!progressed || pendingUpserts.length + pendingDeletes.length === 0) break;
    }
  });

  return {
    appliedUpserts,
    appliedDeletes,
    appliedTotal: appliedUpserts + appliedDeletes,
    skippedOwnOps,
    appliedRows,
    failedOps: [...pendingUpserts, ...pendingDeletes],
  };
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> => {
  if (typeof AbortController === 'undefined') {
    return fetchImpl(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DELTA_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Drains remote ops after `sinceSeq` page by page until the server reports the end of the log.
 * `syncedSeq` only ever advances to the highest seq actually received; when the drain stops
 * early (safety cap or a page that makes no progress) `hasMore` stays true and the caller must
 * persist `syncedSeq`, never the reported cloud head, so no unpulled op is ever skipped.
 */
export const pullDeltaOpsFromCloud = async (
  sinceSeq: number,
  fetchImpl: typeof fetch = fetch,
  options: { maxPages?: number } = {},
): Promise<DeltaPullResult> => {
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? MAX_PULL_PAGES));
  const startSeq = Math.max(0, Math.floor(sinceSeq));
  const allOps: RemoteDeltaOp[] = [];
  let cursor = startSeq;
  let reportedHead: number | null = null;
  let hasMore = false;

  for (let page = 0; page < maxPages; page += 1) {
    const response = await fetchWithTimeout(
      `${API_BASE}/pull?sinceSeq=${cursor}&limit=200`,
      { credentials: 'same-origin' },
      fetchImpl,
    );
    if (!response.ok) {
      throw new Error(`Delta pull failed (HTTP ${response.status})`);
    }
    const json = (await response.json()) as {
      data?: {
        ops?: RemoteDeltaOp[];
        nextSeq?: number;
        latestSeq?: number;
        hasMore?: boolean;
      };
    };
    const data = json.data;
    if (!data) {
      hasMore = false;
      break;
    }

    const batch = Array.isArray(data.ops) ? data.ops : [];
    allOps.push(...batch);
    if (typeof data.latestSeq === 'number' && Number.isFinite(data.latestSeq)) {
      reportedHead = Math.max(reportedHead ?? 0, data.latestSeq);
    }

    const previousCursor = cursor;
    for (const op of batch) {
      if (typeof op.seq === 'number' && Number.isFinite(op.seq) && op.seq > cursor) cursor = op.seq;
    }
    hasMore = Boolean(data.hasMore);
    if (!hasMore) break;
    if (cursor <= previousCursor) break; // No progress: stop, keep hasMore so nothing is skipped.
  }

  // The cloud log restarted below our cursor (e.g. server data reset): resume from its head so
  // new ops are not hidden behind a stale, higher cursor.
  const serverWasReset =
    !hasMore && allOps.length === 0 && reportedHead !== null && reportedHead < startSeq;
  const syncedSeq = serverWasReset ? (reportedHead as number) : cursor;

  return { ops: allOps, syncedSeq, latestSeq: reportedHead ?? syncedSeq, hasMore };
};

/**
 * Reads the cloud log head (`latestSeq`) with a single `limit=1` page instead of draining the log.
 * Only used to deliberately skip every op currently in the cloud (restore / forced overwrite).
 */
const fetchDeltaHead = async (sinceSeq: number, fetchImpl: typeof fetch): Promise<number> => {
  const response = await fetchWithTimeout(
    `${API_BASE}/pull?sinceSeq=${Math.max(0, Math.floor(sinceSeq))}&limit=1`,
    { credentials: 'same-origin' },
    fetchImpl,
  );
  if (!response.ok) {
    throw new Error(`Delta head lookup failed (HTTP ${response.status})`);
  }
  const json = (await response.json()) as { data?: { latestSeq?: number } };
  const head = json.data?.latestSeq;
  if (typeof head !== 'number' || !Number.isFinite(head) || head < 0) {
    throw new Error('Delta head lookup returned no latestSeq');
  }
  return Math.floor(head);
};

export const pushDeltaOpsToCloud = async (
  ops: readonly DeltaOpInput[],
  clientId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accepted: number; latestSeq: number }> => {
  if (ops.length === 0) {
    return { accepted: 0, latestSeq: 0 };
  }

  let totalAccepted = 0;
  let latestSeq = 0;

  for (let i = 0; i < ops.length; i += PUSH_BATCH_SIZE) {
    const chunk = ops.slice(i, i + PUSH_BATCH_SIZE);
    const response = await fetchWithTimeout(
      `${API_BASE}/push`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-PowerLog-Client-Id': clientId,
        },
        body: JSON.stringify({ ops: chunk }),
      },
      fetchImpl,
    );
    if (!response.ok) {
      throw new Error(`Delta push failed (HTTP ${response.status})`);
    }
    const json = (await response.json()) as {
      data?: { accepted?: number; latestSeq?: number };
    };
    totalAccepted += Number(json.data?.accepted ?? chunk.length);
    const seq = Number(json.data?.latestSeq ?? 0);
    if (seq > latestSeq) latestSeq = seq;
  }

  return { accepted: totalAccepted, latestSeq };
};

type FingerprintPatch = Map<DeltaTableName, Map<string, string | null>>;

/** Reads current fingerprints for specific rows (`null` when the row no longer exists). */
const readRowFingerprints = async (
  db: PowerLogDatabase,
  rows: readonly DeltaRowKey[],
): Promise<FingerprintPatch> => {
  const idsByTable = new Map<DeltaTableName, Set<string>>();
  for (const { tableName, rowId } of rows) {
    const ids = idsByTable.get(tableName) ?? new Set<string>();
    ids.add(rowId);
    idsByTable.set(tableName, ids);
  }

  const patch: FingerprintPatch = new Map();
  for (const [table, idSet] of idsByTable) {
    const pkCol = DELTA_TABLE_PRIMARY_KEY[table];
    const columns = DELTA_TABLE_COLUMNS[table];
    const ids = [...idSet];
    const fingerprints = new Map<string, string | null>(ids.map((id) => [id, null]));
    for (let i = 0; i < ids.length; i += ROW_LOOKUP_CHUNK) {
      const chunk = ids.slice(i, i + ROW_LOOKUP_CHUNK);
      const found = await db.getAllAsync<Record<string, unknown>>(
        `SELECT ${columns.join(', ')} FROM ${table} WHERE ${pkCol} IN (${chunk.map(() => '?').join(', ')})`,
        chunk,
      );
      for (const row of found) {
        const rowId = String(row[pkCol] ?? '');
        if (fingerprints.has(rowId)) fingerprints.set(rowId, canonicalRowFingerprint(row, columns));
      }
    }
    patch.set(table, fingerprints);
  }
  return patch;
};

const overlayFingerprints = (
  base: PersistedDeltaState['fingerprints'],
  patch: FingerprintPatch,
): PersistedDeltaState['fingerprints'] => {
  const next = { ...base };
  for (const [table, rows] of patch) {
    const tableFingerprints = { ...(next[table] ?? {}) };
    for (const [rowId, fingerprint] of rows) {
      if (fingerprint === null) delete tableFingerprints[rowId];
      else tableFingerprints[rowId] = fingerprint;
    }
    next[table] = tableFingerprints;
  }
  return next;
};

const nextDeferredOps = (
  previous: readonly DeferredDeltaOp[],
  failed: readonly RemoteDeltaOp[],
): DeferredDeltaOp[] => {
  const attemptsById = new Map(previous.map((op) => [op.id, op.attempts]));
  const kept: DeferredDeltaOp[] = [];
  for (const op of failed) {
    const attempts = (attemptsById.get(op.id) ?? 0) + 1;
    if (attempts > MAX_DEFERRED_ATTEMPTS) {
      console.warn('[deltaSync] Dropping a remote op that still cannot be applied', {
        tableName: op.tableName,
        rowId: op.rowId,
        seq: op.seq,
      });
      continue;
    }
    kept.push({ ...op, attempts });
  }
  kept.sort((a, b) => a.seq - b.seq);
  if (kept.length <= MAX_DEFERRED_OPS) return kept;
  console.warn('[deltaSync] Too many deferred remote ops; dropping the oldest', {
    dropped: kept.length - MAX_DEFERRED_OPS,
  });
  return kept.slice(-MAX_DEFERRED_OPS);
};

/**
 * Full row-level delta sync cycle:
 * 1. Capture local rows and diff against the saved baseline to find local dirty rows.
 * 2. Drain remote ops since `lastSeq`, retry deferred ops and apply non-conflicting remote changes.
 * 3. Persist the advanced cursor plus fingerprints of the rows written by remote ops.
 * 4. Push local dirty ops (~1 KB JSON) to D1 `sync_delta_ops`, then persist them as acknowledged.
 *
 * The baseline is never refreshed wholesale from a capture taken after a network await: rows not
 * touched by remote ops keep their pre-pull fingerprint, so local writes made while the pull or
 * push was in flight stay dirty and are pushed by the next cycle. The cursor only advances to the
 * highest seq actually pulled (never to the push response or server head), so another device's op
 * that lands between our pull and push is pulled next time instead of being skipped; our own
 * pushed ops come back once and are ignored by client id.
 */
export const syncDeltaWithCloud = async (
  db: PowerLogDatabase,
  options: { fetchImpl?: typeof fetch; clientId?: string } = {},
): Promise<DeltaSyncCycleResult> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const clientId = options.clientId ?? getWebClientId();
  const userId = getActiveUserId();
  const assertSameUser = (): void => {
    if (getActiveUserId() !== userId) throw new Error('Delta sync aborted: the active user changed.');
  };

  const prevState = loadPersistedDeltaState();
  const beforeCapture = await captureTableState(db);
  const localDirtyOps = diffFingerprintsToOps(prevState, beforeCapture);
  const protectedLocalKeys = new Set(localDirtyOps.map((op) => deltaRowKey(op.tableName, op.rowId)));

  // 1. Pull remote ops since the last cursor (draining every page). After a restore/overwrite that
  //    could not reach the cloud, first jump to the head so superseded ops are never replayed.
  let sinceSeq = prevState.lastSeq;
  if (prevState.pendingCursorAdvance) {
    sinceSeq = await fetchDeltaHead(sinceSeq, fetchImpl);
    assertSameUser();
  }
  const pulled = await pullDeltaOpsFromCloud(sinceSeq, fetchImpl);
  assertSameUser();

  // Rows a remote op would overwrite that changed locally while the pull was in flight are
  // protected as well (local wins, pushed next cycle) instead of being silently overwritten.
  const previousDeferred = prevState.deferredOps ?? [];
  const incomingOps = [...previousDeferred, ...pulled.ops];
  const candidateRows = incomingOps
    .filter((op) =>
      Boolean(DELTA_TABLE_COLUMNS[op.tableName]) &&
      !beforeCapture.unavailableTables?.has(op.tableName) &&
      op.clientId !== clientId &&
      !protectedLocalKeys.has(deltaRowKey(op.tableName, op.rowId)))
    .map((op) => ({ tableName: op.tableName, rowId: op.rowId }));
  for (const [table, rows] of await readRowFingerprints(db, candidateRows)) {
    for (const [rowId, fingerprint] of rows) {
      if (fingerprint !== (beforeCapture.fingerprints[table][rowId] ?? null)) {
        protectedLocalKeys.add(deltaRowKey(table, rowId));
      }
    }
  }

  // 2. Merge deferred + newly pulled remote ops into local SQLite.
  const applyRes = await applyRemoteDeltaOps(db, incomingOps, clientId, protectedLocalKeys);
  const appliedFingerprints = await readRowFingerprints(db, applyRes.appliedRows);
  const deferredOps = nextDeferredOps(previousDeferred, applyRes.failedOps);
  assertSameUser();

  // 3. Remote ops are applied: advance the cursor and baseline only the rows they touched.
  //    Before the first baseline exists, the pre-pull capture becomes the baseline.
  const baseFingerprints = prevState.initialized ? prevState.fingerprints : beforeCapture.fingerprints;
  const pulledFingerprints = overlayFingerprints(baseFingerprints, appliedFingerprints);
  const persist = (fingerprints: PersistedDeltaState['fingerprints']): void =>
    savePersistedDeltaState({
      initialized: true,
      lastSeq: pulled.syncedSeq,
      fingerprints,
      ...(deferredOps.length > 0 ? { deferredOps } : {}),
    });
  persist(pulledFingerprints);

  // 4. Push local dirty ops; once accepted, their pushed values become the baseline.
  let pushedOps = 0;
  if (localDirtyOps.length > 0) {
    const pushRes = await pushDeltaOpsToCloud(localDirtyOps, clientId, fetchImpl);
    pushedOps = pushRes.accepted;
    assertSameUser();
    const acknowledged: FingerprintPatch = new Map();
    for (const op of localDirtyOps) {
      const rows = acknowledged.get(op.tableName) ?? new Map<string, string | null>();
      rows.set(
        op.rowId,
        op.opType === 'delete' ? null : beforeCapture.fingerprints[op.tableName][op.rowId] ?? null,
      );
      acknowledged.set(op.tableName, rows);
    }
    persist(overlayFingerprints(pulledFingerprints, acknowledged));
  }

  return {
    pulledOps: pulled.ops.length,
    appliedRemoteOps: applyRes.appliedTotal,
    pushedOps,
    latestSeq: pulled.syncedSeq,
    hasMore: pulled.hasMore,
    deferredOps: deferredOps.length,
  };
};

/**
 * Resets the local delta baseline to match the current DB (used after a full snapshot restore,
 * a local backup/file restore or a forced cloud overwrite) and, by default, moves `lastSeq` to the
 * cloud head so every remote op currently in the log is skipped (one `limit=1` lookup; the log is
 * never downloaded). If the head cannot be read (offline / sync unavailable) the cursor is kept
 * and `pendingCursorAdvance` is set, so the next sync jumps to the head before pulling anything.
 *
 * The local capture is taken BEFORE awaiting the network: local writes made while the head is
 * being fetched therefore stay outside the baseline and are pushed by the next sync instead of
 * being swallowed. When no database is available (or the capture fails) the baseline is marked
 * uninitialised, so the next sync records a fresh baseline without emitting synthetic bulk ops.
 * Deferred ops are dropped because they belong to the replaced database.
 */
export const resetDeltaSyncBaseline = async (
  db: PowerLogDatabase | null,
  options: { advanceRemoteCursor?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<void> => {
  const userId = getActiveUserId();
  const previous = loadPersistedDeltaState();

  let fingerprints: PersistedDeltaState['fingerprints'] | null = null;
  if (db) {
    try {
      fingerprints = (await captureTableState(db)).fingerprints;
    } catch {
      fingerprints = null;
    }
  }

  let lastSeq = previous.lastSeq;
  let pendingCursorAdvance = false;
  if (options.advanceRemoteCursor !== false) {
    try {
      lastSeq = await fetchDeltaHead(lastSeq, options.fetchImpl ?? fetch);
    } catch {
      pendingCursorAdvance = true;
    }
  }
  if (getActiveUserId() !== userId) return;

  savePersistedDeltaState({
    initialized: fingerprints !== null,
    lastSeq,
    fingerprints: fingerprints ?? createEmptyTableRecords<string>(),
    ...(pendingCursorAdvance ? { pendingCursorAdvance: true } : {}),
  });
};
