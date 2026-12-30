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
const MAX_PULL_PAGES = 10;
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

export interface PersistedDeltaState {
  initialized: boolean;
  lastSeq: number;
  fingerprints: Record<DeltaTableName, Record<string, string>>;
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
}

export interface DeltaSyncCycleResult {
  pulledOps: number;
  appliedRemoteOps: number;
  pushedOps: number;
  latestSeq: number;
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
    return {
      initialized: Boolean(parsed.initialized),
      lastSeq:
        typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) && parsed.lastSeq >= 0
          ? parsed.lastSeq
          : 0,
      fingerprints,
    };
  } catch {
    return { initialized: false, lastSeq: 0, fingerprints: createEmptyTableRecords<string>() };
  }
};

export const savePersistedDeltaState = ({ initialized, lastSeq, fingerprints }: PersistedDeltaState): void => {
  try {
    setScopedLocalStorageItem(DELTA_STATE_KEY, JSON.stringify({ version: 1, initialized, lastSeq, rowHashes: fingerprints }));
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

/**
 * Applies remote delta ops from other clients cleanly using Last-Write-Wins per (tableName, rowId).
 * Any row present in `protectedLocalKeys` (`${tableName}:${rowId}`) that was mutated locally
 * since the last sync baseline is preserved (local wins on same-row simultaneous edit while
 * non-overlapping rows across both devices merge cleanly).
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
    const key = `${op.tableName}:${op.rowId}`;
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
    return { appliedUpserts: 0, appliedDeletes: 0, appliedTotal: 0, skippedOwnOps };
  }

  const upsertsByTable = new Map<DeltaTableName, RemoteDeltaOp[]>();
  const deletesByTable = new Map<DeltaTableName, RemoteDeltaOp[]>();

  for (const op of latestByRow.values()) {
    const targetMap = op.opType === 'delete' ? deletesByTable : upsertsByTable;
    const bucket = targetMap.get(op.tableName) ?? [];
    bucket.push(op);
    targetMap.set(op.tableName, bucket);
  }

  let appliedUpserts = 0;
  let appliedDeletes = 0;

  await runInTransactionIfSupported(db, async () => {
    // 1. Apply upserts in parent-before-child order so FK constraints stay valid.
    for (const table of UPSERT_ORDER) {
      const tableOps = upsertsByTable.get(table);
      if (!tableOps || tableOps.length === 0) continue;
      const allowedColumns = DELTA_TABLE_COLUMNS[table];
      const pkCol = DELTA_TABLE_PRIMARY_KEY[table];

      for (const op of tableOps) {
        const { payload } = op;
        if (!payload || typeof payload !== 'object') continue;
        const presentCols = allowedColumns.filter((col) => col in payload || col === pkCol);
        const updateCols = presentCols.filter((col) => col !== pkCol);
        const pkValue = payload[pkCol] ?? op.rowId;
        const placeholders = presentCols.map(() => '?').join(', ');
        const values = presentCols.map((col) => col === pkCol ? pkValue : payload[col] ?? null);

        try {
          if (updateCols.length === 0) {
            const result = await db.runAsync(`INSERT OR IGNORE INTO ${table} (${pkCol}) VALUES (?)`, [pkValue]);
            appliedUpserts += result.changes;
            continue;
          }

          // SQLite checks NOT NULL constraints on the INSERT before resolving the PK
          // conflict. Update existing rows directly when a partial payload omits fields.
          if (presentCols.length < allowedColumns.length) {
            const result = await db.runAsync(
              `UPDATE ${table} SET ${updateCols.map((col) => `${col} = ?`).join(', ')} WHERE ${pkCol} = ?`,
              [...updateCols.map((col) => payload[col] ?? null), pkValue],
            );
            if (result.changes > 0) {
              appliedUpserts += 1;
              continue;
            }
          }
          await db.runAsync(
            `INSERT INTO ${table} (${presentCols.join(', ')}) VALUES (${placeholders})
             ON CONFLICT(${pkCol}) DO UPDATE SET ${updateCols.map((col) => `${col} = excluded.${col}`).join(', ')}`,
            values,
          );
          appliedUpserts += 1;
        } catch {
          // Skip rows whose parent FK does not exist locally (e.g. parent deleted).
        }
      }
    }

    // 2. Apply deletes in child-before-parent order.
    for (const table of DELETE_ORDER) {
      const tableOps = deletesByTable.get(table);
      if (!tableOps || tableOps.length === 0) continue;
      const pkCol = DELTA_TABLE_PRIMARY_KEY[table];
      for (const op of tableOps) {
        try {
          await db.runAsync(`DELETE FROM ${table} WHERE ${pkCol} = ?`, [op.rowId]);
          appliedDeletes += 1;
        } catch {
          // Ignore individual FK failure if already cascaded.
        }
      }
    }
  });

  return {
    appliedUpserts,
    appliedDeletes,
    appliedTotal: appliedUpserts + appliedDeletes,
    skippedOwnOps,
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

export const pullDeltaOpsFromCloud = async (
  sinceSeq: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ops: RemoteDeltaOp[]; latestSeq: number }> => {
  const allOps: RemoteDeltaOp[] = [];
  let cursor = Math.max(0, Math.floor(sinceSeq));
  let latestSeq = cursor;

  for (let page = 0; page < MAX_PULL_PAGES; page += 1) {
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
    if (!data) break;

    const batch = Array.isArray(data.ops) ? data.ops : [];
    allOps.push(...batch);
    if (typeof data.latestSeq === 'number' && data.latestSeq > latestSeq) {
      latestSeq = data.latestSeq;
    }
    if (typeof data.nextSeq === 'number' && data.nextSeq > cursor) {
      cursor = data.nextSeq;
    }
    if (!data.hasMore || batch.length === 0) break;
  }

  return { ops: allOps, latestSeq };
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

/**
 * Full row-level delta sync cycle:
 * 1. Capture current local rows and diff against saved baseline to identify local dirty rows.
 * 2. Pull remote delta ops since `lastSeq` and apply non-conflicting remote changes.
 * 3. Push local dirty ops (~1 KB JSON) to D1 `sync_delta_ops`.
 * 4. Persist refreshed local fingerprint baseline and updated `lastSeq`.
 */
export const syncDeltaWithCloud = async (
  db: PowerLogDatabase,
  options: { fetchImpl?: typeof fetch; clientId?: string } = {},
): Promise<DeltaSyncCycleResult> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const clientId = options.clientId ?? getWebClientId();
  const prevState = loadPersistedDeltaState();
  const beforeCapture = await captureTableState(db);
  const localDirtyOps = diffFingerprintsToOps(prevState, beforeCapture);
  const protectedLocalKeys = new Set(
    localDirtyOps.map((op) => `${op.tableName}:${op.rowId}`),
  );

  // 1. Pull remote ops since last known seq.
  const pulled = await pullDeltaOpsFromCloud(prevState.lastSeq, fetchImpl);
  let latestSeq = Math.max(prevState.lastSeq, pulled.latestSeq);

  // 2. Merge remote ops into local SQLite cleanly.
  const applyRes = await applyRemoteDeltaOps(
    db,
    pulled.ops,
    clientId,
    protectedLocalKeys,
  );

  // 3. Push local dirty ops (if baseline was already initialized and rows changed).
  let pushedOps = 0;
  if (localDirtyOps.length > 0) {
    const pushRes = await pushDeltaOpsToCloud(localDirtyOps, clientId, fetchImpl);
    pushedOps = pushRes.accepted;
    if (pushRes.latestSeq > latestSeq) {
      latestSeq = pushRes.latestSeq;
    }
  }

  // 4. Refresh baseline fingerprints from the post-merge DB state.
  const afterCapture =
    applyRes.appliedTotal > 0 ? await captureTableState(db) : beforeCapture;
  for (const table of afterCapture.unavailableTables ?? []) {
    afterCapture.fingerprints[table] = prevState.fingerprints[table];
  }

  savePersistedDeltaState({
    initialized: true,
    lastSeq: latestSeq,
    fingerprints: afterCapture.fingerprints,
  });

  return {
    pulledOps: pulled.ops.length,
    appliedRemoteOps: applyRes.appliedTotal,
    pushedOps,
    latestSeq,
  };
};

/**
 * Resets the local delta baseline to match the current DB (used after full cloud snapshot restore
 * or initial cloud backup) and advances `lastSeq` to the cloud's latest sequence number.
 */
export const resetDeltaSyncBaseline = async (
  db: PowerLogDatabase,
  options: { advanceRemoteCursor?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<void> => {
  const userId = getActiveUserId();
  let lastSeq = loadPersistedDeltaState().lastSeq;
  const capture = await captureTableState(db);
  if (options.advanceRemoteCursor !== false) {
    try {
      const pulled = await pullDeltaOpsFromCloud(lastSeq, options.fetchImpl ?? fetch);
      lastSeq = pulled.latestSeq;
    } catch {
      // Keep the previous cursor if the cloud head cannot be fetched.
    }
  }
  if (getActiveUserId() !== userId) return;
  savePersistedDeltaState({
    initialized: true,
    lastSeq,
    fingerprints: capture.fingerprints,
  });
};
