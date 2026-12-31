import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env } from '../index';
import {
  type CloudflareAccessFailureReason,
  verifyCloudflareAccessRequest,
} from '../lib/cloudflareAccess';
import {
  type AuthenticatedUser,
  resolveOrProvisionUser,
} from '../lib/userProvisioning';
import { jsonResponse } from '../lib/webAuth';
import { base64UrlDecode, isAllowedPushEndpointUrl } from '../lib/webPushCrypto';
import {
  cancelRestTimerAlarm,
  scheduleRestTimerAlarm,
} from '../durable/restTimerAlarm';
import {
  DEFAULT_PUSH_PREFERENCES,
  deliverRestTimerById,
  getVapidConfigFromEnv,
  rowToPushPreferences,
  sendPushToUserSubscriptions,
  type PushPreferencesRecord,
} from '../services/pushScheduler';

type AppEnv = { Bindings: Env };
type PushDb = NonNullable<Env['SYNC_DB']> & {
  batch?: (statements: D1PreparedStatement[]) => Promise<unknown>;
};
type Row = Record<string, unknown>;
type MutablePreferences = Omit<PushPreferencesRecord, 'updatedAt'>;

export const pushRoutes = new Hono<AppEnv>();

const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const optionalExecutionCtx = (c: Context<AppEnv>): ExecutionContext | undefined => {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
};

const authErrorResponse = (reason: CloudflareAccessFailureReason): Response =>
  jsonResponse(
    { error: reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason },
    reason === 'forbidden_email' ? 403 : 401,
  );

const requirePushUser = async (
  c: Context<AppEnv>,
): Promise<{ user: AuthenticatedUser; db: PushDb } | Response> => {
  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return authErrorResponse(auth.reason);
  }

  const db = c.env.SYNC_DB;
  if (!db) {
    return jsonResponse({ error: 'Push notification service is temporarily unavailable' }, 503);
  }

  const user = await resolveOrProvisionUser(c.env, auth.email);
  return { user, db };
};

type JsonBodyResult =
  | { ok: true; data: unknown }
  | { ok: false; response: Response };

const MAX_PUSH_BODY_BYTES = 64 * 1024;
const PUSH_RATE_WINDOW_MS = 60_000;
const PUSH_TEST_RATE_OFFSET = 10_000_000_000;
const PUSH_TEST_MAX_PER_WINDOW = 5;
const PUSH_REST_TIMER_RATE_OFFSET = 20_000_000_000;
const PUSH_REST_TIMER_MAX_PER_WINDOW = 20;

const checkAndConsumePushRateLimit = async (
  db: PushDb,
  userId: string,
  namespaceOffset: number,
  maxPerWindow: number,
  nowMs = Date.now(),
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> => {
  const windowMinute = Math.floor(nowMs / PUSH_RATE_WINDOW_MS);
  const windowKey = namespaceOffset + windowMinute;

  try {
    await db
      .prepare(
        'INSERT OR IGNORE INTO ai_rate_windows (user_id, window_start, request_count) VALUES (?, ?, 0)',
      )
      .bind(userId, windowKey)
      .run();

    const updateRes = await db
      .prepare(
        'UPDATE ai_rate_windows SET request_count = request_count + 1 WHERE user_id = ? AND window_start = ? AND request_count < ?',
      )
      .bind(userId, windowKey, maxPerWindow)
      .run();

    if ((updateRes.meta?.changes ?? 0) === 0) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((PUSH_RATE_WINDOW_MS - (nowMs % PUSH_RATE_WINDOW_MS)) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }

    await db
      .prepare(
        'DELETE FROM ai_rate_windows WHERE user_id = ? AND window_start >= ? AND window_start < ?',
      )
      .bind(userId, namespaceOffset, windowKey - 5)
      .run()
      .catch(() => undefined);

    return { allowed: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (/no such table:\s*ai_rate_windows/i.test(message)) {
      return { allowed: true };
    }
    throw error;
  }
};

const readJsonBody = async (request: Request): Promise<JsonBodyResult> => {
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_PUSH_BODY_BYTES) {
    return { ok: false, response: jsonResponse({ error: 'Request body too large' }, 413) };
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, response: jsonResponse({ error: 'Invalid JSON body' }, 400) };
  }

  if (new TextEncoder().encode(text).byteLength > MAX_PUSH_BODY_BYTES) {
    return { ok: false, response: jsonResponse({ error: 'Request body too large' }, 413) };
  }

  if (text.trim().length === 0) {
    return { ok: true, data: undefined };
  }

  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonResponse({ error: 'Invalid JSON body' }, 400) };
  }
};

const invalidRequestBody = (details: unknown): Response =>
  jsonResponse({ error: 'Invalid request body', details }, 400);

const asRow = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;

const isValidHHMM = (value: string): boolean => HHMM_PATTERN.test(value);

const isValidTimezone = (value: string): boolean => {
  if (value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const isValidRelativeUrl = (value: string): boolean => {
  if (value.length === 0 || value.length > 256) return false;
  if (!value.startsWith('/')) return false;
  if (value.startsWith('//')) return false;
  if (/[\u0000-\u001f\u007f\\\s]/.test(value)) return false;
  return true;
};

const isValidHttpsEndpoint = (value: string): boolean => isAllowedPushEndpointUrl(value);

const isValidP256dh = (value: string): boolean => {
  try {
    const bytes = base64UrlDecode(value);
    return bytes.length === 65 && bytes[0] === 0x04;
  } catch {
    return false;
  }
};

const isValidAuthSecret = (value: string): boolean => {
  try {
    return base64UrlDecode(value).length === 16;
  } catch {
    return false;
  }
};

const localeSchema = z.enum(['zh-CN', 'en']);

const timezoneSchema = z
  .string()
  .max(64)
  .refine(isValidTimezone, { message: 'Invalid IANA timezone' });

const hhmmSchema = z
  .string()
  .refine(isValidHHMM, { message: 'Time must use HH:MM (24-hour) format' });

const relativeUrlSchema = z
  .string()
  .max(256)
  .refine(isValidRelativeUrl, {
    message: 'URL must be a relative same-origin path starting with /',
  });

const p256dhSchema = z
  .string()
  .max(256)
  .refine(isValidP256dh, {
    message: 'p256dh must decode to a 65-byte uncompressed P-256 public key',
  });

const authSecretSchema = z
  .string()
  .max(64)
  .refine(isValidAuthSecret, {
    message: 'auth must decode to a 16-byte secret',
  });

const subscriptionBodySchema = z.object({
  endpoint: z
    .string()
    .max(2048)
    .refine(isValidHttpsEndpoint, { message: 'Endpoint must be a valid https:// URL' }),
  keys: z.object({
    p256dh: p256dhSchema,
    auth: authSecretSchema,
  }),
  platform: z.string().max(256).optional(),
  userAgent: z.string().max(1024).optional(),
  timezone: timezoneSchema.optional(),
  locale: localeSchema.optional(),
});

const deleteSubscriptionBodySchema = z.object({
  endpoint: z.string().min(1).max(2048).optional(),
});

const preferencesUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  timezone: timezoneSchema.optional(),
  locale: localeSchema.optional(),
  nutritionMorningEnabled: z.boolean().optional(),
  nutritionMorningTime: hhmmSchema.optional(),
  nutritionNoonEnabled: z.boolean().optional(),
  nutritionNoonTime: hhmmSchema.optional(),
  nutritionEveningEnabled: z.boolean().optional(),
  nutritionEveningTime: hhmmSchema.optional(),
  nutritionBedtimeEnabled: z.boolean().optional(),
  nutritionBedtimeTime: hhmmSchema.optional(),
  workoutReminderEnabled: z.boolean().optional(),
  workoutReminderTime: hhmmSchema.optional(),
  workoutReminderOnlyPlanned: z.boolean().optional(),
  restTimerEnabled: z.boolean().optional(),
});

const dateSchema = z
  .string()
  .regex(DATE_PATTERN, { message: 'Date must use YYYY-MM-DD format' });

const upcomingTrainingDaySchema = z.object({
  date: dateSchema,
  title: z.string().max(120),
  programName: z.string().max(120).optional(),
  weekNumber: z.number().int().optional(),
  exerciseCount: z.number().int().optional(),
  completed: z.boolean().optional(),
});

const nutritionLoggedDaySchema = z.object({
  itemCount: z.number().int().min(0),
  totalCalories: z.number().nonnegative().optional(),
  updatedAt: z.string().max(64).optional(),
});

const nutritionLoggedDatesSchema = z
  .record(z.string(), nutritionLoggedDaySchema)
  .refine(
    (value) => {
      const keys = Object.keys(value);
      if (keys.length > 31) return false;
      return keys.every((key) => DATE_PATTERN.test(key));
    },
    {
      message:
        'nutritionLoggedDates must use YYYY-MM-DD keys and contain at most 31 entries',
    },
  );

const contextBodySchema = z.object({
  timezone: timezoneSchema.optional(),
  locale: localeSchema.optional(),
  upcomingTrainingDays: z.array(upcomingTrainingDaySchema).max(31),
  completedWorkoutDates: z.array(dateSchema).max(60),
  nutritionLoggedDates: nutritionLoggedDatesSchema,
});

const createRestTimerBodySchema = (nowMs: number) =>
  z.object({
    fireAtMs: z
      .number()
      .int()
      .refine(
        (value) => value >= nowMs - 30_000 && value <= nowMs + 60 * 60 * 1000,
        {
          message:
            'fireAtMs must be within 5 seconds in the past and 1 hour in the future',
        },
      ),
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(240),
    url: relativeUrlSchema.optional(),
    sessionId: z.string().max(120).optional(),
    tag: z.string().max(64).optional(),
  });

const countSubscriptions = async (db: PushDb, userId: string): Promise<number> => {
  const row = asRow(
    await db
      .prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?')
      .bind(userId)
      .first(),
  );
  const count = Number(row?.count ?? 0);
  return Number.isFinite(count) ? count : 0;
};

const loadPreferences = async (
  db: PushDb,
  userId: string,
): Promise<PushPreferencesRecord> => {
  const row = asRow(
    await db
      .prepare('SELECT * FROM push_preferences WHERE user_id = ?')
      .bind(userId)
      .first(),
  );
  return rowToPushPreferences(row);
};

const mergePreferences = (
  current: PushPreferencesRecord,
  patch: Partial<MutablePreferences>,
): MutablePreferences => ({
  enabled: patch.enabled ?? current.enabled,
  timezone: patch.timezone ?? current.timezone,
  locale: patch.locale ?? current.locale,
  nutritionMorningEnabled:
    patch.nutritionMorningEnabled ?? current.nutritionMorningEnabled,
  nutritionMorningTime: patch.nutritionMorningTime ?? current.nutritionMorningTime,
  nutritionNoonEnabled: patch.nutritionNoonEnabled ?? current.nutritionNoonEnabled,
  nutritionNoonTime: patch.nutritionNoonTime ?? current.nutritionNoonTime,
  nutritionEveningEnabled:
    patch.nutritionEveningEnabled ?? current.nutritionEveningEnabled,
  nutritionEveningTime: patch.nutritionEveningTime ?? current.nutritionEveningTime,
  nutritionBedtimeEnabled:
    patch.nutritionBedtimeEnabled ?? current.nutritionBedtimeEnabled,
  nutritionBedtimeTime: patch.nutritionBedtimeTime ?? current.nutritionBedtimeTime,
  workoutReminderEnabled:
    patch.workoutReminderEnabled ?? current.workoutReminderEnabled,
  workoutReminderTime: patch.workoutReminderTime ?? current.workoutReminderTime,
  workoutReminderOnlyPlanned:
    patch.workoutReminderOnlyPlanned ?? current.workoutReminderOnlyPlanned,
  restTimerEnabled: patch.restTimerEnabled ?? current.restTimerEnabled,
});

const upsertPreferences = async (
  db: PushDb,
  userId: string,
  preferences: MutablePreferences,
  updatedAt: string,
): Promise<PushPreferencesRecord> => {
  await db
    .prepare(
      `INSERT INTO push_preferences (
         user_id, enabled, timezone, locale,
         nutrition_morning_enabled, nutrition_morning_time,
         nutrition_noon_enabled, nutrition_noon_time,
         nutrition_evening_enabled, nutrition_evening_time,
         nutrition_bedtime_enabled, nutrition_bedtime_time,
         workout_reminder_enabled, workout_reminder_time,
         workout_reminder_only_planned, rest_timer_enabled, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         enabled = excluded.enabled,
         timezone = excluded.timezone,
         locale = excluded.locale,
         nutrition_morning_enabled = excluded.nutrition_morning_enabled,
         nutrition_morning_time = excluded.nutrition_morning_time,
         nutrition_noon_enabled = excluded.nutrition_noon_enabled,
         nutrition_noon_time = excluded.nutrition_noon_time,
         nutrition_evening_enabled = excluded.nutrition_evening_enabled,
         nutrition_evening_time = excluded.nutrition_evening_time,
         nutrition_bedtime_enabled = excluded.nutrition_bedtime_enabled,
         nutrition_bedtime_time = excluded.nutrition_bedtime_time,
         workout_reminder_enabled = excluded.workout_reminder_enabled,
         workout_reminder_time = excluded.workout_reminder_time,
         workout_reminder_only_planned = excluded.workout_reminder_only_planned,
         rest_timer_enabled = excluded.rest_timer_enabled,
         updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      preferences.enabled ? 1 : 0,
      preferences.timezone,
      preferences.locale,
      preferences.nutritionMorningEnabled ? 1 : 0,
      preferences.nutritionMorningTime,
      preferences.nutritionNoonEnabled ? 1 : 0,
      preferences.nutritionNoonTime,
      preferences.nutritionEveningEnabled ? 1 : 0,
      preferences.nutritionEveningTime,
      preferences.nutritionBedtimeEnabled ? 1 : 0,
      preferences.nutritionBedtimeTime,
      preferences.workoutReminderEnabled ? 1 : 0,
      preferences.workoutReminderTime,
      preferences.workoutReminderOnlyPlanned ? 1 : 0,
      preferences.restTimerEnabled ? 1 : 0,
      updatedAt,
    )
    .run();

  return { ...preferences, updatedAt };
};

const cancelPendingRestTimers = async (
  db: PushDb,
  userId: string,
  updatedAt: string,
): Promise<number> => {
  const result = await db
    .prepare(
      "UPDATE push_rest_timers SET status = 'cancelled', updated_at = ? WHERE user_id = ? AND status = 'pending'",
    )
    .bind(updatedAt, userId)
    .run();
  return result.meta?.changes ?? 0;
};

pushRoutes.get('/config', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const subscriptionCount = await countSubscriptions(db, user.id);
  const preferences = await loadPreferences(db, user.id);

  const timerRow = asRow(
    await db
      .prepare(
        "SELECT id, session_id, fire_at_ms, title, body, url FROM push_rest_timers WHERE user_id = ? AND status = 'pending' AND fire_at_ms > ? ORDER BY fire_at_ms DESC LIMIT 1",
      )
      .bind(user.id, Date.now())
      .first(),
  );

  const activeRestTimer = timerRow
    ? {
        id: String(timerRow.id ?? ''),
        sessionId:
          timerRow.session_id === null || timerRow.session_id === undefined
            ? null
            : String(timerRow.session_id),
        fireAtMs: Number(timerRow.fire_at_ms ?? 0),
        title: String(timerRow.title ?? ''),
        body: String(timerRow.body ?? ''),
        url: String(timerRow.url ?? '/'),
      }
    : null;

  const vapid = getVapidConfigFromEnv(c.env);

  return jsonResponse(
    {
      success: true,
      data: {
        configured: Boolean(vapid),
        vapidPublicKey: vapid?.publicKey ?? null,
        subscriptionCount,
        preferences,
        activeRestTimer,
      },
    },
    200,
  );
});

pushRoutes.post('/subscriptions', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const raw = await readJsonBody(c.req.raw);
  if (!raw.ok) return raw.response;

  const parsed = subscriptionBodySchema.safeParse(raw.data);
  if (!parsed.success) return invalidRequestBody(parsed.error.issues);
  const body = parsed.data;

  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const platform = body.platform?.trim() ?? '';
  const userAgent = body.userAgent?.trim() ?? '';

  await db
    .prepare(
      `INSERT INTO push_subscriptions (
         id, user_id, endpoint, p256dh, auth, platform, user_agent,
         failure_count, last_error, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         platform = excluded.platform,
         updated_at = excluded.updated_at,
         failure_count = 0,
         last_error = NULL`,
    )
    .bind(
      id,
      user.id,
      body.endpoint,
      body.keys.p256dh,
      body.keys.auth,
      platform,
      userAgent,
      nowIso,
      nowIso,
    )
    .run();

  await db
    .prepare(
      'INSERT OR IGNORE INTO push_preferences (user_id, timezone, locale, updated_at) VALUES (?, ?, ?, ?)',
    )
    .bind(
      user.id,
      body.timezone ?? DEFAULT_PUSH_PREFERENCES.timezone,
      body.locale ?? DEFAULT_PUSH_PREFERENCES.locale,
      nowIso,
    )
    .run();

  const subscriptionCount = await countSubscriptions(db, user.id);
  const preferences = await loadPreferences(db, user.id);

  return jsonResponse(
    {
      success: true,
      data: {
        subscribed: true,
        subscriptionCount,
        preferences,
      },
    },
    201,
  );
});

pushRoutes.delete('/subscriptions', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const raw = await readJsonBody(c.req.raw);
  if (!raw.ok) return raw.response;

  const parsed = deleteSubscriptionBodySchema.safeParse(raw.data ?? {});
  if (!parsed.success) return invalidRequestBody(parsed.error.issues);
  const body = parsed.data;

  let removed = 0;
  if (body.endpoint !== undefined) {
    const result = await db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .bind(user.id, body.endpoint)
      .run();
    removed = result.meta?.changes ?? 0;
  } else {
    const result = await db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ?')
      .bind(user.id)
      .run();
    removed = result.meta?.changes ?? 0;
  }

  const subscriptionCount = await countSubscriptions(db, user.id);

  if (subscriptionCount === 0) {
    await db
      .prepare('DELETE FROM push_user_context WHERE user_id = ?')
      .bind(user.id)
      .run();
    await cancelPendingRestTimers(db, user.id, new Date().toISOString());
  }

  return jsonResponse(
    {
      success: true,
      data: { removed, subscriptionCount },
    },
    200,
  );
});

pushRoutes.get('/preferences', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const preferences = await loadPreferences(db, user.id);
  return jsonResponse({ success: true, data: preferences }, 200);
});

pushRoutes.put('/preferences', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const raw = await readJsonBody(c.req.raw);
  if (!raw.ok) return raw.response;

  const parsed = preferencesUpdateSchema.safeParse(raw.data);
  if (!parsed.success) return invalidRequestBody(parsed.error.issues);
  const body = parsed.data;

  const current = await loadPreferences(db, user.id);
  const merged = mergePreferences(current, body);
  const savedPreferences = await upsertPreferences(
    db,
    user.id,
    merged,
    new Date().toISOString(),
  );

  return jsonResponse({ success: true, data: savedPreferences }, 200);
});

pushRoutes.put('/context', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const raw = await readJsonBody(c.req.raw);
  if (!raw.ok) return raw.response;

  const parsed = contextBodySchema.safeParse(raw.data);
  if (!parsed.success) return invalidRequestBody(parsed.error.issues);
  const body = parsed.data;

  const updatedAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO push_user_context (
         user_id, upcoming_training_days_json, completed_workout_dates_json,
         nutrition_logged_dates_json, updated_at
       ) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         upcoming_training_days_json = excluded.upcoming_training_days_json,
         completed_workout_dates_json = excluded.completed_workout_dates_json,
         nutrition_logged_dates_json = excluded.nutrition_logged_dates_json,
         updated_at = excluded.updated_at`,
    )
    .bind(
      user.id,
      JSON.stringify(body.upcomingTrainingDays),
      JSON.stringify(body.completedWorkoutDates),
      JSON.stringify(body.nutritionLoggedDates),
      updatedAt,
    )
    .run();

  if (body.timezone !== undefined || body.locale !== undefined) {
    await db
      .prepare(
        `INSERT INTO push_preferences (user_id, timezone, locale, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           timezone = COALESCE(?, push_preferences.timezone),
           locale = COALESCE(?, push_preferences.locale),
           updated_at = excluded.updated_at`,
      )
      .bind(
        user.id,
        body.timezone ?? DEFAULT_PUSH_PREFERENCES.timezone,
        body.locale ?? DEFAULT_PUSH_PREFERENCES.locale,
        updatedAt,
        body.timezone ?? null,
        body.locale ?? null,
      )
      .run();
  }

  return jsonResponse({ success: true, data: { updatedAt } }, 200);
});

pushRoutes.post('/rest-timer', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const nowMs = Date.now();
  const rateLimit = await checkAndConsumePushRateLimit(
    db,
    user.id,
    PUSH_REST_TIMER_RATE_OFFSET,
    PUSH_REST_TIMER_MAX_PER_WINDOW,
    nowMs,
  );
  if (!rateLimit.allowed) {
    return jsonResponse(
      {
        error: 'Too many rest timer push requests. Please wait a moment and try again.',
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      },
      429,
      { 'Retry-After': String(rateLimit.retryAfterSeconds) },
    );
  }

  const raw = await readJsonBody(c.req.raw);
  if (!raw.ok) return raw.response;

  const parsed = createRestTimerBodySchema(nowMs).safeParse(raw.data);
  if (!parsed.success) return invalidRequestBody(parsed.error.issues);
  const body = parsed.data;

  const preferences = await loadPreferences(db, user.id);
  if (!preferences.enabled || !preferences.restTimerEnabled) {
    await cancelPendingRestTimers(db, user.id, new Date().toISOString());
    return jsonResponse(
      { success: true, data: { scheduled: false, reason: 'disabled' } },
      200,
    );
  }

  const subscriptionCount = await countSubscriptions(db, user.id);
  if (subscriptionCount === 0) {
    return jsonResponse(
      { success: true, data: { scheduled: false, reason: 'no_subscription' } },
      200,
    );
  }

  const nowIso = new Date().toISOString();

  const id = crypto.randomUUID();
  const effectiveFireAtMs = Math.max(nowMs, body.fireAtMs);
  const url = body.url ?? '/';
  const tag = body.tag && body.tag.trim().length > 0 ? body.tag.trim() : 'rest-timer';
  const sessionId = body.sessionId ?? null;

  const cancelStmt = db
    .prepare(
      "UPDATE push_rest_timers SET status = 'cancelled', updated_at = ? WHERE user_id = ? AND status = 'pending'",
    )
    .bind(nowIso, user.id);

  const insertStmt = db
    .prepare(
      `INSERT INTO push_rest_timers (
         id, user_id, session_id, fire_at_ms, title, body, url, tag,
         status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(
      id,
      user.id,
      sessionId,
      effectiveFireAtMs,
      body.title,
      body.body,
      url,
      tag,
      nowIso,
      nowIso,
    );

  if (typeof db.batch === 'function') {
    await db.batch([cancelStmt, insertStmt]);
  } else {
    await cancelStmt.run();
    await insertStmt.run();
  }

  if (c.env.REST_TIMER_DO) {
    await scheduleRestTimerAlarm(c.env, user.id, id, effectiveFireAtMs);
  }

  if (effectiveFireAtMs - Date.now() <= 12_000) {
    const executionCtx = optionalExecutionCtx(c);
    if (executionCtx) {
      try {
        executionCtx.waitUntil(deliverRestTimerById(c.env, id));
      } catch {
        // ignore execution context scheduling failures
      }
    }
  }

  return jsonResponse(
    {
      success: true,
      data: { scheduled: true, id, fireAtMs: effectiveFireAtMs },
    },
    201,
  );
});

pushRoutes.delete('/rest-timer', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const cancelled = await cancelPendingRestTimers(
    db,
    user.id,
    new Date().toISOString(),
  );

  if (c.env.REST_TIMER_DO) {
    await cancelRestTimerAlarm(c.env, user.id);
  }

  return jsonResponse({ success: true, data: { cancelled } }, 200);
});

pushRoutes.post('/test', async (c) => {
  const ctx = await requirePushUser(c);
  if (ctx instanceof Response) return ctx;
  const { user, db } = ctx;

  const rateLimit = await checkAndConsumePushRateLimit(
    db,
    user.id,
    PUSH_TEST_RATE_OFFSET,
    PUSH_TEST_MAX_PER_WINDOW,
  );
  if (!rateLimit.allowed) {
    return jsonResponse(
      {
        error: 'Too many test push requests. Please wait a moment and try again.',
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      },
      429,
      { 'Retry-After': String(rateLimit.retryAfterSeconds) },
    );
  }

  const vapid = getVapidConfigFromEnv(c.env);
  if (!vapid) {
    return jsonResponse(
      { error: 'Web Push VAPID keys are not configured on the server' },
      503,
    );
  }

  const preferences = await loadPreferences(db, user.id);
  const locale = preferences.locale;

  const payload =
    locale === 'en'
      ? {
          title: 'IronBase Push Test',
          body: 'Web Push is connected! Nutrition, workout plan, and rest timer reminders are ready.',
          url: '/settings',
          tag: 'powerlog-test',
          renotify: true,
        }
      : {
          title: 'IronBase 提醒测试',
          body: '系统消息推送已接通，营养提醒、训练计划和组间休息都能正常送达！',
          url: '/settings',
          tag: 'powerlog-test',
          renotify: true,
        };

  const summary = await sendPushToUserSubscriptions(c.env, user.id, payload, {
    ttl: 120,
    urgency: 'high',
  });

  return jsonResponse({ success: true, data: summary }, 200);
});
