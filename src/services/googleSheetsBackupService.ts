import type { PowerLogDatabase } from '@/src/db/types';
import {
  getCurrentCycle,
  getCurrentE1rmForLift,
  getLatestBodyweight,
  getMaxes,
  getPrograms,
} from '@/src/repositories';
import { getAthleteCoachProfile } from './athleteCoachContextService';
import {
  getScopedLocalStorageItem,
  isOwnerUser,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

export interface AIProxyStatus {
  configured: boolean;
  provider: string;
  proModel: string;
  flashModel: string;
}

export interface SheetsBackupStatus {
  configured: boolean;
}

export interface SheetsBackupRow {
  sessionId: string;
  date: string;
  programContext: string;
  exerciseName: string;
  role: string;
  setNumber: number;
  plannedWeight: number | null;
  actualWeight: number | null;
  plannedReps: number | null;
  actualReps: number | null;
  plannedRpe: number | null;
  actualRpe: number | null;
  setVolume: number;
  notes: string;
}

export interface SheetsBackupPayload {
  exportedAt: string;
  config: {
    activeProgramName: string;
    currentMicrocycle: string;
    currentWeek: number | null;
    currentDay: number | null;
    currentPhase: string;
    bodyweightKg: number | null;
    squat1RM: number | null;
    bench1RM: number | null;
    deadlift1RM: number | null;
    total1RM: number | null;
    totalSessions: number;
    totalPrograms: number;
    injuryStatus: string;
    blacklistExercises: string;
    rpeDeloadRules: string;
  };
  workoutRows: SheetsBackupRow[];
}

export interface SheetsSyncResult {
  success: boolean;
  syncedAt: string;
  rowsWritten?: number;
  spreadsheetName?: string;
}

const SHEETS_BACKUP_PREFS_KEY = 'ironbase-sheets-backup-prefs-v1';
const SHEETS_KEEPALIVE_MAX_BYTES = 60_000;
const SHEETS_SYNC_TIMEOUT_MS = 30_000;

export function getUtf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export interface SheetsBackupPrefs {
  autoSyncOnWorkoutComplete: boolean;
  lastSyncedAt: string | null;
  lastRowsWritten: number | null;
  lastError: string | null;
}

const DEFAULT_SHEETS_BACKUP_PREFS: SheetsBackupPrefs = {
  autoSyncOnWorkoutComplete: true,
  lastSyncedAt: null,
  lastRowsWritten: null,
  lastError: null,
};

const getDefaultSheetsBackupPrefs = (): SheetsBackupPrefs => ({
  ...DEFAULT_SHEETS_BACKUP_PREFS,
  autoSyncOnWorkoutComplete: isOwnerUser(),
});

interface WorkoutSetQueryRow {
  session_id: string;
  session_date: string;
  session_notes: string | null;
  program_name: string | null;
  week_number: number | null;
  day_number: number | null;
  day_title: string | null;
  name_zh: string | null;
  name_en: string | null;
  exercise_role: string | null;
  set_number: number;
  planned_weight: number | null;
  actual_weight: number | null;
  planned_reps: number | null;
  actual_reps: number | null;
  planned_rpe: number | null;
  actual_rpe: number | null;
  set_notes: string | null;
}

const WORKOUT_SETS_SQL = `
  SELECT
    ws.id AS session_id,
    ws.date AS session_date,
    ws.notes AS session_notes,
    p.name AS program_name,
    pw.week_number AS week_number,
    pd.day_number AS day_number,
    pd.title AS day_title,
    e.name_zh AS name_zh,
    e.name_en AS name_en,
    e.role AS exercise_role,
    wset.set_number AS set_number,
    wset.planned_weight AS planned_weight,
    wset.actual_weight AS actual_weight,
    wset.planned_reps AS planned_reps,
    wset.actual_reps AS actual_reps,
    wset.planned_rpe AS planned_rpe,
    wset.actual_rpe AS actual_rpe,
    wset.notes AS set_notes
  FROM workout_sets wset
  JOIN workout_exercises we ON we.id = wset.workout_exercise_id
  JOIN exercises e ON e.id = we.exercise_id
  JOIN workout_sessions ws ON ws.id = we.workout_session_id
  LEFT JOIN program_days pd ON pd.id = ws.program_day_id
  LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id
  LEFT JOIN programs p ON p.id = pw.program_id
  WHERE wset.completed = 1 AND wset.is_warmup = 0
  ORDER BY ws.date DESC, we.order_index ASC, wset.set_number ASC
`;

const CSV_HEADERS = [
  '日期',
  '周期 / 课次',
  '动作名称',
  '动作类型',
  '组号',
  '计划重量(kg)',
  '实际重量(kg)',
  '计划次数',
  '实际次数',
  '计划RPE',
  '实际RPE',
  '组吨位(kg)',
  '备注',
  'SessionID',
] as const;

export async function getAIProxyStatus(): Promise<AIProxyStatus | null> {
  try {
    const response = await fetch('/api/ai/status', {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) return null;
    return (await response.json()) as AIProxyStatus;
  } catch {
    return null;
  }
}

export async function getGoogleSheetsBackupStatus(): Promise<SheetsBackupStatus> {
  try {
    const response = await fetch('/api/backup/sheets/status', {
      method: 'GET',
      credentials: 'include',
    });
    if (!response.ok) return { configured: false };
    const data = (await response.json()) as { configured?: unknown };
    return { configured: Boolean(data.configured) };
  } catch {
    return { configured: false };
  }
}

export function getSheetsBackupPrefs(): SheetsBackupPrefs {
  const defaults = getDefaultSheetsBackupPrefs();

  try {
    const raw = getScopedLocalStorageItem(SHEETS_BACKUP_PREFS_KEY);
    if (!raw) {
      return { ...defaults };
    }

    const parsed = JSON.parse(raw) as Partial<SheetsBackupPrefs> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...defaults };
    }

    return {
      autoSyncOnWorkoutComplete:
        typeof parsed.autoSyncOnWorkoutComplete === 'boolean'
          ? parsed.autoSyncOnWorkoutComplete
          : defaults.autoSyncOnWorkoutComplete,
      lastSyncedAt:
        typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      lastRowsWritten:
        typeof parsed.lastRowsWritten === 'number' && Number.isFinite(parsed.lastRowsWritten)
          ? parsed.lastRowsWritten
          : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
    };
  } catch {
    return { ...defaults };
  }
}

function saveSheetsBackupPrefs(patch: Partial<SheetsBackupPrefs>): SheetsBackupPrefs {
  const next = { ...getSheetsBackupPrefs(), ...patch };

  try {
    setScopedLocalStorageItem(SHEETS_BACKUP_PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors; preferences remain available for this session.
  }

  return next;
}

export function setSheetsAutoSyncEnabled(enabled: boolean): SheetsBackupPrefs {
  return saveSheetsBackupPrefs({ autoSyncOnWorkoutComplete: enabled });
}

export async function buildSheetsBackupPayload(
  db: PowerLogDatabase,
): Promise<SheetsBackupPayload> {
  const [
    programs,
    cycle,
    bodyweight,
    sqCur,
    bnCur,
    dlCur,
    savedMaxes,
    setRows,
    sessionCountRow,
  ] = await Promise.all([
    getPrograms(db),
    getCurrentCycle(db),
    getLatestBodyweight(db),
    getCurrentE1rmForLift(db, 'squat'),
    getCurrentE1rmForLift(db, 'bench'),
    getCurrentE1rmForLift(db, 'deadlift'),
    getMaxes(db),
    db.getAllAsync<WorkoutSetQueryRow>(WORKOUT_SETS_SQL),
    db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM workout_sessions'),
  ]);

  const maxFallback: Partial<Record<'squat' | 'bench' | 'deadlift', number>> = {};
  for (const item of savedMaxes) {
    if (
      (item.liftType === 'squat' || item.liftType === 'bench' || item.liftType === 'deadlift') &&
      maxFallback[item.liftType] == null &&
      Number.isFinite(item.oneRm) &&
      item.oneRm > 0
    ) {
      maxFallback[item.liftType] = item.oneRm;
    }
  }

  const squat1RM = sqCur ?? maxFallback.squat ?? null;
  const bench1RM = bnCur ?? maxFallback.bench ?? null;
  const deadlift1RM = dlCur ?? maxFallback.deadlift ?? null;
  const total1RM =
    squat1RM != null && bench1RM != null && deadlift1RM != null
      ? Math.round((squat1RM + bench1RM + deadlift1RM) * 10) / 10
      : null;

  const activeProgram = cycle ? programs.find((p) => p.id === cycle.programId) : undefined;
  const activeProgramName = activeProgram?.name ?? '未激活计划';
  const currentMicrocycle = cycle
    ? `W${cycle.currentWeek}D${cycle.currentDay} (${cycle.currentPhase})`
    : '自由训练';

  const workoutRows: SheetsBackupRow[] = setRows.map((row) => {
    const programContext =
      row.week_number != null
        ? `W${row.week_number}D${row.day_number ?? ''} ${row.day_title ?? ''}`.trim()
        : '自由训练';
    const exerciseName = row.name_zh || row.name_en || '未命名动作';
    const setVolume = Math.round((row.actual_weight ?? 0) * (row.actual_reps ?? 0) * 10) / 10;
    const notes = [row.set_notes, row.session_notes].filter(Boolean).join(' / ');

    return {
      sessionId: row.session_id,
      date: row.session_date,
      programContext,
      exerciseName,
      role: row.exercise_role ?? '',
      setNumber: row.set_number,
      plannedWeight: row.planned_weight,
      actualWeight: row.actual_weight,
      plannedReps: row.planned_reps,
      actualReps: row.actual_reps,
      plannedRpe: row.planned_rpe,
      actualRpe: row.actual_rpe,
      setVolume,
      notes,
    };
  });

  const athleteSsot = getAthleteCoachProfile();

  return {
    exportedAt: new Date().toISOString(),
    config: {
      activeProgramName,
      currentMicrocycle,
      currentWeek: cycle?.currentWeek ?? null,
      currentDay: cycle?.currentDay ?? null,
      currentPhase: cycle?.currentPhase ?? '',
      bodyweightKg: bodyweight?.bodyweight ?? null,
      squat1RM,
      bench1RM,
      deadlift1RM,
      total1RM,
      totalSessions: sessionCountRow?.count ?? 0,
      totalPrograms: programs.length,
      injuryStatus: athleteSsot.injuryStatus,
      blacklistExercises: athleteSsot.blacklistExercises,
      rpeDeloadRules: athleteSsot.rpeDeloadRules,
    },
    workoutRows,
  };
}

export async function syncBackupToGoogleSheets(
  db: PowerLogDatabase,
): Promise<SheetsSyncResult> {
  try {
    const payload = await buildSheetsBackupPayload(db);
    const body = JSON.stringify(payload);
    const canUseKeepalive = getUtf8ByteLength(body) < SHEETS_KEEPALIVE_MAX_BYTES;
    const controller =
      !canUseKeepalive && typeof AbortController !== 'undefined'
        ? new AbortController()
        : undefined;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), SHEETS_SYNC_TIMEOUT_MS)
      : undefined;

    let response: Response;
    try {
      response = await fetch('/api/backup/sheets', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: canUseKeepalive,
        ...(controller ? { signal: controller.signal } : {}),
      });
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }

    const data = (await response.json().catch(() => ({}))) as Partial<SheetsSyncResult> & {
      error?: string;
    };
    if (!response.ok || !data.success) {
      throw new Error(data.error || `Google 表格备份失败（HTTP ${response.status}）`);
    }

    const result: SheetsSyncResult = {
      success: true,
      syncedAt: data.syncedAt ?? new Date().toISOString(),
      rowsWritten: data.rowsWritten ?? payload.workoutRows.length,
      spreadsheetName: data.spreadsheetName,
    };

    saveSheetsBackupPrefs({
      lastSyncedAt: result.syncedAt,
      lastRowsWritten: result.rowsWritten ?? payload.workoutRows.length,
      lastError: null,
    });

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    saveSheetsBackupPrefs({ lastError: message });
    throw error;
  }
}

export async function triggerAutoSheetsBackupAfterWorkout(
  db: PowerLogDatabase,
): Promise<SheetsSyncResult | null> {
  if (!isOwnerUser()) {
    return null;
  }

  if (!getSheetsBackupPrefs().autoSyncOnWorkoutComplete) {
    return null;
  }

  try {
    const status = await getGoogleSheetsBackupStatus();
    if (!status.configured) {
      return null;
    }

    return await syncBackupToGoogleSheets(db);
  } catch {
    return null;
  }
}

const escapeCsvCell = (value: string | number | null | undefined): string => {
  if (value == null) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

export function buildBackupCsvContent(payload: SheetsBackupPayload): string {
  const lines = [CSV_HEADERS.map(escapeCsvCell).join(',')];
  for (const row of payload.workoutRows) {
    lines.push(
      [
        row.date,
        row.programContext,
        row.exerciseName,
        row.role,
        row.setNumber,
        row.plannedWeight,
        row.actualWeight,
        row.plannedReps,
        row.actualReps,
        row.plannedRpe,
        row.actualRpe,
        row.setVolume,
        row.notes,
        row.sessionId,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}
