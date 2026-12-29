import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';

jest.mock('@/src/repositories', () => ({
  getCurrentCycle: jest.fn(async () => null),
  getCurrentE1rmForLift: jest.fn(async () => null),
  getLatestBodyweight: jest.fn(async () => null),
  getMaxes: jest.fn(async () => []),
  getPrograms: jest.fn(async () => []),
}));

jest.mock('./athleteCoachContextService', () => ({
  getAthleteCoachProfile: jest.fn(() => ({
    injuryStatus: '',
    blacklistExercises: '',
    rpeDeloadRules: '',
  })),
}));

import {
  getUtf8ByteLength,
  syncBackupToGoogleSheets,
} from './googleSheetsBackupService';

const createMockDb = (notes: string): PowerLogDatabase =>
  ({
    execAsync: jest.fn(async () => undefined),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })),
    getFirstAsync: jest.fn(async () => ({ count: 1 })),
    getAllAsync: jest.fn(async () => [
      {
        session_id: 'session-1',
        session_date: '2026-07-24',
        session_notes: notes,
        program_name: '测试计划',
        week_number: 1,
        day_number: 1,
        day_title: '深蹲日',
        name_zh: '高杠深蹲',
        name_en: 'High Bar Squat',
        exercise_role: 'main',
        set_number: 1,
        planned_weight: 140,
        actual_weight: 140,
        planned_reps: 5,
        actual_reps: 5,
        planned_rpe: 8,
        actual_rpe: 8,
        set_notes: null,
      },
    ]),
  }) as unknown as PowerLogDatabase;

describe('googleSheetsBackupService', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('computes accurate UTF-8 byte lengths for ASCII and Chinese strings', () => {
    expect(getUtf8ByteLength('abc')).toBe(3);
    expect(getUtf8ByteLength('深蹲')).toBe(6);
    expect(getUtf8ByteLength('深'.repeat(22_000))).toBe(66_000);
  });

  it('enables keepalive without an abort signal for payloads under 60,000 UTF-8 bytes', async () => {
    const fetchMock = jest.fn(async () =>
      new Response(
        JSON.stringify({ success: true, syncedAt: '2026-07-24T00:00:00.000Z', rowsWritten: 1 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const result = await syncBackupToGoogleSheets(createMockDb('简短训练备注'));

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.keepalive).toBe(true);
    expect(init.signal).toBeUndefined();
  });

  it('disables keepalive and attaches a 30s abort signal for Chinese payloads >= 60,000 UTF-8 bytes even when body.length < 55,000', async () => {
    // 22,000 Chinese chars => ~22,000 UTF-16 code units (< 55,000), but >= 66,000 UTF-8 bytes (>= 60,000)
    const chineseNotes = '训'.repeat(22_000);
    const fetchMock = jest.fn(async () =>
      new Response(
        JSON.stringify({ success: true, syncedAt: '2026-07-24T00:00:00.000Z', rowsWritten: 1 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const result = await syncBackupToGoogleSheets(createMockDb(chineseNotes));

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = init.body as string;
    expect(body.length).toBeLessThan(55_000);
    expect(getUtf8ByteLength(body)).toBeGreaterThanOrEqual(60_000);
    expect(init.keepalive).toBe(false);
    expect(init.signal).toBeDefined();
    expect(init.signal?.aborted).toBe(false);
  });

  it('aborts non-keepalive Google Sheets backup requests after 30 seconds', async () => {
    jest.useFakeTimers();
    const chineseNotes = '训'.repeat(22_000);
    let capturedSignal: AbortSignal | undefined;

    const fetchMock = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener('abort', () => {
            reject(new Error('Request aborted'));
          });
        }),
    );
    global.fetch = fetchMock as unknown as typeof global.fetch;

    const promise = syncBackupToGoogleSheets(createMockDb(chineseNotes));

    // Flush microtasks so buildSheetsBackupPayload resolves and fetch is invoked
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    jest.advanceTimersByTime(30_000);

    await expect(promise).rejects.toThrow('Request aborted');
    expect(capturedSignal?.aborted).toBe(true);
  });
});
