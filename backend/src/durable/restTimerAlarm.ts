import type { Env } from '../index';
import { deliverRestTimerById } from '../services/pushScheduler';

export interface RestTimerDurableStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface RestTimerDurableState {
  storage: RestTimerDurableStorage;
}

export interface RestTimerDurableStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface RestTimerDurableNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): RestTimerDurableStub;
}

interface StoredPendingTimer {
  timerId: string;
  fireAtMs: number;
}

const PENDING_TIMER_KEY = 'pendingTimer';

/**
 * Per-user Durable Object providing sub-second Alarm scheduling for rest timers.
 * Works alongside the D1 `push_rest_timers` table and Cron safety waves;
 * `deliverRestTimerById` uses an atomic SQL CAS update so even if both the DO
 * alarm and Cron fire near the same instant, only one notification is sent.
 */
export class RestTimerAlarmDO {
  constructor(
    private readonly state: RestTimerDurableState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/schedule') {
      let body: { timerId?: unknown; fireAtMs?: unknown };
      try {
        body = (await request.json()) as { timerId?: unknown; fireAtMs?: unknown };
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const timerId = typeof body.timerId === 'string' ? body.timerId.trim() : '';
      const fireAtMs = typeof body.fireAtMs === 'number' && Number.isFinite(body.fireAtMs)
        ? Math.round(body.fireAtMs)
        : NaN;

      if (!timerId || !Number.isFinite(fireAtMs)) {
        return new Response(JSON.stringify({ error: 'timerId and fireAtMs are required' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const alarmTime = Math.max(Date.now() + 50, fireAtMs);
      await this.state.storage.put<StoredPendingTimer>(PENDING_TIMER_KEY, {
        timerId,
        fireAtMs,
      });
      await this.state.storage.setAlarm(alarmTime);

      return new Response(JSON.stringify({ ok: true, timerId, alarmTime }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (request.method === 'POST' && url.pathname === '/cancel') {
      await this.state.storage.delete(PENDING_TIMER_KEY);
      await this.state.storage.deleteAlarm();
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async alarm(): Promise<void> {
    const pending = await this.state.storage.get<StoredPendingTimer>(PENDING_TIMER_KEY);
    if (!pending?.timerId) return;

    await this.state.storage.delete(PENDING_TIMER_KEY);
    try {
      await deliverRestTimerById(this.env, pending.timerId, { maxLeadMs: 5_000 });
    } catch {
      // D1 Cron safety wave remains active if transient alarm delivery fails before CAS.
    }
  }
}

export const scheduleRestTimerAlarm = async (
  env: Env,
  userId: string,
  timerId: string,
  fireAtMs: number,
): Promise<boolean> => {
  const ns = env.REST_TIMER_DO;
  if (!ns || !userId) return false;
  try {
    const id = ns.idFromName(userId);
    const stub = ns.get(id);
    const res = await stub.fetch('https://rest-timer-do/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timerId, fireAtMs }),
    });
    return res.ok;
  } catch {
    return false;
  }
};

export const cancelRestTimerAlarm = async (
  env: Env,
  userId: string,
): Promise<boolean> => {
  const ns = env.REST_TIMER_DO;
  if (!ns || !userId) return false;
  try {
    const id = ns.idFromName(userId);
    const stub = ns.get(id);
    const res = await stub.fetch('https://rest-timer-do/cancel', {
      method: 'POST',
    });
    return res.ok;
  } catch {
    return false;
  }
};
