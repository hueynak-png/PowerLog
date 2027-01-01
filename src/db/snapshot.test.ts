import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/src/db/database', () => ({
  createDatabaseSnapshotBackup: jest.fn(),
  exportDatabaseSnapshot: jest.fn(),
  getDatabase: jest.fn(),
  loadSqlJs: () => require('sql.js/dist/sql-asm.js')(),
  replaceDatabaseSnapshot: jest.fn(),
}));
jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs from 'sql.js';
import { exportDatabaseSnapshot, getDatabase } from './database';
import {
  exportLocalSnapshot,
  getLocalSnapshotMeta,
  restoreSnapshotBytes,
  validateDatabaseSnapshot,
} from './snapshot';

const snapshot = new Uint8Array([1, 2, 3, 4]);
const mockExportDatabaseSnapshot = jest.mocked(exportDatabaseSnapshot);
const mockGetDatabase = jest.mocked(getDatabase);

describe('local snapshot metadata', () => {
  beforeEach(() => {
    mockExportDatabaseSnapshot.mockResolvedValue(snapshot);
    mockGetDatabase.mockResolvedValue({
      getFirstAsync: jest.fn<() => Promise<unknown>>().mockResolvedValue({ version: 11 }),
    } as any);
  });

  it('uses the actual schema_version value instead of a fixed value', async () => {
    const meta = await getLocalSnapshotMeta();

    expect(meta.schemaVersion).toBe(11);
    expect(meta.sizeBytes).toBe(snapshot.byteLength);
    expect(meta.sha256).toHaveLength(64);
    expect(mockGetDatabase).toHaveBeenCalledTimes(1);
    expect(await exportLocalSnapshot()).toBe(snapshot);
  });

  it('fails safely when schema_version is missing', async () => {
    mockGetDatabase.mockResolvedValue({
      getFirstAsync: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
    } as any);

    await expect(getLocalSnapshotMeta()).rejects.toThrow('schema version is missing or invalid');
  });

  it('fails safely when schema_version is invalid', async () => {
    mockGetDatabase.mockResolvedValue({
      getFirstAsync: jest.fn<() => Promise<unknown>>().mockResolvedValue({ version: 'not-a-version' }),
    } as any);

    await expect(getLocalSnapshotMeta()).rejects.toThrow('schema version is missing or invalid');
  });
});

describe('downloaded snapshot validation', () => {
  const createSnapshot = async (tableNames: string[], schemaVersion = 11): Promise<Uint8Array> => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    for (const tableName of tableNames) {
      if (tableName === 'schema_version') {
        db.run('CREATE TABLE schema_version (version INTEGER NOT NULL)');
        db.run('INSERT INTO schema_version (version) VALUES (?)', [schemaVersion]);
      } else {
        db.run(`CREATE TABLE ${tableName} (id TEXT)`);
      }
    }
    const bytes = db.export();
    db.close();
    return bytes;
  };

  it('accepts a valid snapshot with the real profile table name', async () => {
    const bytes = await createSnapshot(['schema_version', 'profile', 'workout_sessions']);

    await expect(validateDatabaseSnapshot(bytes, 11)).resolves.toEqual({ schemaVersion: 11 });
  });

  it('rejects profiles when the required profile table is absent', async () => {
    const bytes = await createSnapshot(['schema_version', 'profiles', 'workout_sessions']);

    await expect(validateDatabaseSnapshot(bytes, 11)).rejects.toThrow('missing required table(s): profile');
  });

  it('rejects a snapshot missing any required core table', async () => {
    const bytes = await createSnapshot(['schema_version', 'profile']);

    await expect(validateDatabaseSnapshot(bytes, 11)).rejects.toThrow('missing required table(s): workout_sessions');
  });

  it('rejects a snapshot with a schema newer than this app supports', async () => {
    const bytes = await createSnapshot(['schema_version', 'profile', 'workout_sessions'], 12);

    await expect(validateDatabaseSnapshot(bytes, 11)).rejects.toThrow('newer database schema');
  });
});

describe('restoreSnapshotBytes unified pipeline', () => {
  const incomingBytes = new Uint8Array([9, 8, 7]);
  const originalBytes = new Uint8Array([1, 2, 3]);

  it('validates incoming bytes before creating a backup or entering runReplacement', async () => {
    const runReplacementSpy = jest.fn();
    const runReplacement = <T,>(fn: () => Promise<T>): Promise<T> => {
      runReplacementSpy();
      return fn();
    };
    const createPreRestoreBackup = jest.fn(async () => ({ backupId: 'b1', createdAt: 'now' }));
    const replaceLocalSnapshot = jest.fn(async () => undefined);

    await expect(
      restoreSnapshotBytes(incomingBytes, {
        supportedSchemaVersion: 22,
        runReplacement,
        validateDatabaseSnapshot: async () => {
          throw new Error('Database snapshot is missing required table(s): profile.');
        },
        exportLocalSnapshot: async () => originalBytes,
        createPreRestoreBackup,
        replaceLocalSnapshot,
        validateLocalDatabaseSnapshot: async () => ({ schemaVersion: 22 }),
      }),
    ).rejects.toThrow('missing required table(s): profile');

    expect(runReplacementSpy).not.toHaveBeenCalled();
    expect(createPreRestoreBackup).not.toHaveBeenCalled();
    expect(replaceLocalSnapshot).not.toHaveBeenCalled();
  });

  it('backs up, replaces, validates live DB, invokes onValidated, and rolls back on failure', async () => {
    const events: string[] = [];
    const onValidated = jest.fn(() => {
      events.push('onValidated');
    });

    const result = await restoreSnapshotBytes(incomingBytes, {
      supportedSchemaVersion: 22,
      runReplacement: async (fn) => {
        events.push('quiesce-start');
        const out = await fn();
        events.push('quiesce-end');
        return out;
      },
      validateDatabaseSnapshot: async () => {
        events.push('validate-incoming');
        return { schemaVersion: 22 };
      },
      exportLocalSnapshot: async () => {
        events.push('export-original');
        return originalBytes;
      },
      createPreRestoreBackup: async (snap) => {
        expect(snap).toBe(originalBytes);
        events.push('backup');
        return { backupId: 'pre-backup-1', createdAt: '2026-12-31T00:00:00Z' };
      },
      replaceLocalSnapshot: async (bytes) => {
        expect(bytes).toBe(incomingBytes);
        events.push('replace');
      },
      validateLocalDatabaseSnapshot: async () => {
        events.push('validate-local');
        return { schemaVersion: 22 };
      },
      onValidated,
    });

    expect(result).toEqual({
      backupId: 'pre-backup-1',
      createdAt: '2026-12-31T00:00:00Z',
      schemaVersion: 22,
    });
    expect(events).toEqual([
      'validate-incoming',
      'quiesce-start',
      'export-original',
      'backup',
      'replace',
      'validate-local',
      'onValidated',
      'quiesce-end',
    ]);

    // Rollback on post-validation failure must restore originalBytes and skip onValidated.
    const replacedWith: Uint8Array[] = [];
    const onValidated2 = jest.fn<() => void>();
    let localChecks = 0;
    await expect(
      restoreSnapshotBytes(incomingBytes, {
        supportedSchemaVersion: 22,
        runReplacement: (fn) => fn(),
        validateDatabaseSnapshot: async () => ({ schemaVersion: 22 }),
        exportLocalSnapshot: async () => originalBytes,
        createPreRestoreBackup: async () => ({ backupId: 'pre-backup-2', createdAt: 'now' }),
        replaceLocalSnapshot: async (b) => {
          replacedWith.push(b);
        },
        validateLocalDatabaseSnapshot: async () => {
          localChecks += 1;
          if (localChecks === 1) throw new Error('corrupt after replace');
          return { schemaVersion: 22 };
        },
        onValidated: onValidated2,
      }),
    ).rejects.toThrow('corrupt after replace');

    expect(replacedWith).toEqual([incomingBytes, originalBytes]);
    expect(onValidated2).not.toHaveBeenCalled();
  });

  it('skips pre-restore backup and still recovers when allowMissingOriginal is true and live DB export throws', async () => {
    const createPreRestoreBackup = jest.fn(async (snap?: Uint8Array) => {
      if (!snap) throw new Error('No local database snapshot found.');
      return { backupId: 'should-not-run', createdAt: 'now' };
    });
    const replaceLocalSnapshot = jest.fn(async () => undefined);

    const result = await restoreSnapshotBytes(incomingBytes, {
      supportedSchemaVersion: 22,
      allowMissingOriginal: true,
      runReplacement: (fn) => fn(),
      validateDatabaseSnapshot: async () => ({ schemaVersion: 22 }),
      exportLocalSnapshot: async () => {
        throw new Error('No local database snapshot found.');
      },
      createPreRestoreBackup,
      replaceLocalSnapshot,
      validateLocalDatabaseSnapshot: async () => ({ schemaVersion: 22 }),
    });

    expect(createPreRestoreBackup).not.toHaveBeenCalled();
    expect(replaceLocalSnapshot).toHaveBeenCalledWith(incomingBytes);
    expect(result.backupId).toBe('none');
    expect(result.schemaVersion).toBe(22);
    expect(typeof result.createdAt).toBe('string');
  });
});
