// Minimal ambient declarations for Cloudflare Workers bindings referenced by
// `backend/src/index.ts` when root tests import Worker routes. Kept outside
// `backend/src` so `backend/tsconfig.json` continues using `@cloudflare/workers-types`.
interface D1Result<T = unknown> {
  success?: boolean;
  meta: { changes?: number };
  results?: T[];
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = unknown>(): Promise<D1Result<T>>;
  all<T = unknown>(): Promise<{ results: T[] }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

interface R2Object {
  key: string;
  size: number;
}

interface R2ObjectBody {
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob | null, options?: unknown): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: unknown;
}

interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
  noRetry(): void;
}
