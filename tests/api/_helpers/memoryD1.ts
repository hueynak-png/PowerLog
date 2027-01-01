import fs from 'node:fs';
import path from 'node:path';
import type { SqlJsStatic } from 'sql.js';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

let sqlJsPromise: Promise<SqlJsStatic> | null = null;
const migrationCache = new Map<string, string>();

const DEFAULT_MIGRATIONS = [
  '0001_cloud_sync_v1.sql',
  '0003_multi_user_isolation.sql',
  '0004_web_push_reminders.sql',
  '0005_delta_sync_v2.sql',
];

export const getTestSqlJs = (): Promise<SqlJsStatic> => {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs();
  }
  return sqlJsPromise;
};

const loadMigrationSql = (fileName: string): string => {
  const cached = migrationCache.get(fileName);
  if (cached !== undefined) return cached;
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'backend', 'migrations', fileName),
    'utf8',
  );
  migrationCache.set(fileName, sql);
  return sql;
};

export const createMemoryD1FromSqlJs = (
  sqlJs: SqlJsStatic,
  migrations: readonly string[] = DEFAULT_MIGRATIONS,
): D1Database => {
  const db = new sqlJs.Database();
  db.exec('PRAGMA foreign_keys = ON;');
  for (const file of migrations) {
    db.exec(loadMigrationSql(file));
  }

  const normalizeArgs = (args: unknown[]) =>
    args.map((value) => (value === undefined ? null : value)) as (
      | string
      | number
      | Uint8Array
      | null
    )[];

  const makeStatement = (sql: string, boundArgs: unknown[] = []) => ({
    bind(...args: unknown[]) {
      return makeStatement(sql, args);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = db.prepare(sql);
      try {
        stmt.bind(normalizeArgs(boundArgs));
        if (!stmt.step()) return null;
        const row = stmt.getAsObject() as Record<string, unknown>;
        if (colName !== undefined) {
          return (row[colName] as T) ?? null;
        }
        return row as T;
      } finally {
        stmt.free();
      }
    },
    async all<T = Record<string, unknown>>() {
      const stmt = db.prepare(sql);
      const results: T[] = [];
      try {
        stmt.bind(normalizeArgs(boundArgs));
        while (stmt.step()) {
          results.push(stmt.getAsObject() as T);
        }
        return { results, success: true, meta: {} };
      } finally {
        stmt.free();
      }
    },
    async run() {
      db.run(sql, normalizeArgs(boundArgs));
      return {
        results: [],
        success: true,
        meta: {
          changes: db.getRowsModified(),
        },
      };
    },
    async raw() {
      const stmt = db.prepare(sql);
      const rows: unknown[][] = [];
      try {
        stmt.bind(normalizeArgs(boundArgs));
        while (stmt.step()) {
          rows.push(stmt.get());
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
  });

  return {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: D1PreparedStatement[]) {
      db.exec('BEGIN;');
      try {
        const out = [];
        for (const stmt of statements) {
          out.push(await stmt.run());
        }
        db.exec('COMMIT;');
        return out;
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
};

export const createMemoryD1 = async (
  migrations: readonly string[] = DEFAULT_MIGRATIONS,
): Promise<D1Database> => {
  const sqlJs = await getTestSqlJs();
  return createMemoryD1FromSqlJs(sqlJs, migrations);
};

export const createMemoryR2 = () => {
  const objects = new Map<string, Uint8Array>();
  const customMetadataMap = new Map<string, Record<string, string>>();
  const encoder = new TextEncoder();

  const bucket = {
    async put(
      key: string,
      value: ReadableStream | ArrayBuffer | ArrayBufferView | string,
      options?: { customMetadata?: Record<string, string> },
    ) {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value);
      } else if (ArrayBuffer.isView(value)) {
        bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value.slice(0));
      } else if (typeof value === 'string') {
        bytes = encoder.encode(value);
      } else {
        bytes = new Uint8Array(await new Response(value).arrayBuffer());
      }
      objects.set(key, bytes);
      if (options?.customMetadata) {
        customMetadataMap.set(key, { ...options.customMetadata });
      } else {
        customMetadataMap.delete(key);
      }
      return { key, size: bytes.byteLength, customMetadata: customMetadataMap.get(key) } as unknown as R2Object;
    },
    async get(key: string) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return {
        key,
        size: bytes.byteLength,
        customMetadata: customMetadataMap.get(key),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      } as unknown as R2ObjectBody;
    },
    async delete(key: string | string[]) {
      if (Array.isArray(key)) {
        for (const item of key) objects.delete(item);
      } else {
        objects.delete(key);
      }
    },
  };

  return { bucket: bucket as unknown as R2Bucket, objects };
};

export const createMockAssets = (): Fetcher => ({
  async fetch(input: RequestInfo | URL): Promise<Response> {
    const url =
      typeof input === 'string'
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response('<!doctype html><html><body>IronBase SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/_expo/static/app.js') {
      return new Response('console.log("app");', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      });
    }
    return new Response('Not found', { status: 404 });
  },
});
