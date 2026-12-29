import type { Env } from '../index';

import {
  isValidVapidConfig,
  sendWebPushNotification,
  type SendWebPushOptions,
  type VapidConfig,
  type WebPushNotificationPayload,
} from '../lib/webPushCrypto';

export interface PushPreferencesRecord {
  enabled: boolean;
  timezone: string;
  locale: 'zh-CN' | 'en';
  nutritionMorningEnabled: boolean;
  nutritionMorningTime: string;
  nutritionNoonEnabled: boolean;
  nutritionNoonTime: string;
  nutritionEveningEnabled: boolean;
  nutritionEveningTime: string;
  nutritionBedtimeEnabled: boolean;
  nutritionBedtimeTime: string;
  workoutReminderEnabled: boolean;
  workoutReminderTime: string;
  workoutReminderOnlyPlanned: boolean;
  restTimerEnabled: boolean;
  updatedAt: string;
}

export interface UpcomingTrainingDayContext {
  date: string;
  title: string;
  programName?: string;
  weekNumber?: number;
  exerciseCount?: number;
  completed?: boolean;
}

export interface NutritionLoggedDayContext {
  itemCount: number;
  totalCalories?: number;
  updatedAt?: string;
}

export interface PushUserContextRecord {
  upcomingTrainingDays: UpcomingTrainingDayContext[];
  completedWorkoutDates: string[];
  nutritionLoggedDates: Record<string, NutritionLoggedDayContext>;
  updatedAt?: string;
}

export interface PushDispatchSummary {
  sent: number;
  failed: number;
  removed: number;
  errors: string[];
}

export const DEFAULT_PUSH_PREFERENCES: Omit<PushPreferencesRecord, 'updatedAt'> = {
  enabled: true,
  timezone: 'Asia/Shanghai',
  locale: 'zh-CN',
  nutritionMorningEnabled: true,
  nutritionMorningTime: '08:30',
  nutritionNoonEnabled: true,
  nutritionNoonTime: '12:30',
  nutritionEveningEnabled: true,
  nutritionEveningTime: '18:30',
  nutritionBedtimeEnabled: true,
  nutritionBedtimeTime: '22:00',
  workoutReminderEnabled: true,
  workoutReminderTime: '17:30',
  workoutReminderOnlyPlanned: true,
  restTimerEnabled: true,
};

const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const asBoolean = (value: unknown, fallback: boolean): boolean => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return fallback;
    if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
      return true;
    }
    if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
      return false;
    }
  }
  return fallback;
};

export const parseHHMMToMinutes = (value: string): number | null => {
  if (typeof value !== 'string') return null;
  const match = HHMM_PATTERN.exec(value.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;

  return hours * 60 + minutes;
};

const asTimeString = (value: unknown, fallback: string): string => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (parseHHMMToMinutes(trimmed) !== null) return trimmed;
  }
  return fallback;
};

export const rowToPushPreferences = (
  row: Record<string, unknown> | null,
): PushPreferencesRecord => {
  if (!row) {
    return { ...DEFAULT_PUSH_PREFERENCES, updatedAt: '' };
  }

  const localeRaw = typeof row.locale === 'string' ? row.locale.trim() : '';
  const locale: 'zh-CN' | 'en' = localeRaw.toLowerCase().startsWith('en') ? 'en' : 'zh-CN';

  const timezoneRaw = typeof row.timezone === 'string' ? row.timezone.trim() : '';

  return {
    enabled: asBoolean(row.enabled, DEFAULT_PUSH_PREFERENCES.enabled),
    timezone: timezoneRaw.length > 0 ? timezoneRaw : DEFAULT_PUSH_PREFERENCES.timezone,
    locale,
    nutritionMorningEnabled: asBoolean(
      row.nutrition_morning_enabled,
      DEFAULT_PUSH_PREFERENCES.nutritionMorningEnabled,
    ),
    nutritionMorningTime: asTimeString(
      row.nutrition_morning_time,
      DEFAULT_PUSH_PREFERENCES.nutritionMorningTime,
    ),
    nutritionNoonEnabled: asBoolean(
      row.nutrition_noon_enabled,
      DEFAULT_PUSH_PREFERENCES.nutritionNoonEnabled,
    ),
    nutritionNoonTime: asTimeString(
      row.nutrition_noon_time,
      DEFAULT_PUSH_PREFERENCES.nutritionNoonTime,
    ),
    nutritionEveningEnabled: asBoolean(
      row.nutrition_evening_enabled,
      DEFAULT_PUSH_PREFERENCES.nutritionEveningEnabled,
    ),
    nutritionEveningTime: asTimeString(
      row.nutrition_evening_time,
      DEFAULT_PUSH_PREFERENCES.nutritionEveningTime,
    ),
    nutritionBedtimeEnabled: asBoolean(
      row.nutrition_bedtime_enabled,
      DEFAULT_PUSH_PREFERENCES.nutritionBedtimeEnabled,
    ),
    nutritionBedtimeTime: asTimeString(
      row.nutrition_bedtime_time,
      DEFAULT_PUSH_PREFERENCES.nutritionBedtimeTime,
    ),
    workoutReminderEnabled: asBoolean(
      row.workout_reminder_enabled,
      DEFAULT_PUSH_PREFERENCES.workoutReminderEnabled,
    ),
    workoutReminderTime: asTimeString(
      row.workout_reminder_time,
      DEFAULT_PUSH_PREFERENCES.workoutReminderTime,
    ),
    workoutReminderOnlyPlanned: asBoolean(
      row.workout_reminder_only_planned,
      DEFAULT_PUSH_PREFERENCES.workoutReminderOnlyPlanned,
    ),
    restTimerEnabled: asBoolean(
      row.rest_timer_enabled,
      DEFAULT_PUSH_PREFERENCES.restTimerEnabled,
    ),
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
  };
};

export const getVapidConfigFromEnv = (env: Env): VapidConfig | null => {
  const rawEnv = env as unknown as Record<string, string | undefined>;

  const publicKey = rawEnv.VAPID_PUBLIC_KEY?.trim();
  const privateKey = rawEnv.VAPID_PRIVATE_KEY?.trim();
  const adminEmail = rawEnv.ADMIN_EMAIL?.trim();
  const subject =
    rawEnv.VAPID_SUBJECT?.trim() ||
    (adminEmail ? `mailto:${adminEmail}` : 'mailto:admin@ironbase.rackhex.com');

  if (!publicKey || !privateKey) return null;

  const config: Partial<VapidConfig> = { subject, publicKey, privateKey };
  return isValidVapidConfig(config) ? config : null;
};

export const getUserLocalTimeParts = (
  nowMs: number,
  timezone: string,
): { localDate: string; minutesOfDay: number; hhmm: string } => {
  const buildFormatter = (tz: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = buildFormatter(timezone).formatToParts(new Date(nowMs));
  } catch {
    parts = buildFormatter('Asia/Shanghai').formatToParts(new Date(nowMs));
  }

  const values: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = part.value;
    }
  }

  const year = values.year ?? '1970';
  const month = values.month ?? '01';
  const day = values.day ?? '01';
  let hour = values.hour ?? '00';
  if (hour === '24') hour = '00';
  const minute = values.minute ?? '00';

  const localDate = `${year}-${month}-${day}`;
  const hourNumber = Number(hour);
  const minuteNumber = Number(minute);
  const safeHours = Number.isFinite(hourNumber) ? hourNumber : 0;
  const safeMinutes = Number.isFinite(minuteNumber) ? minuteNumber : 0;
  const minutesOfDay = safeHours * 60 + safeMinutes;
  const hhmm = `${String(safeHours).padStart(2, '0')}:${String(safeMinutes).padStart(2, '0')}`;

  return { localDate, minutesOfDay, hhmm };
};

export const sendPushToUserSubscriptions = async (
  env: Env,
  userId: string,
  payload: WebPushNotificationPayload,
  options: SendWebPushOptions = {},
): Promise<PushDispatchSummary> => {
  const summary: PushDispatchSummary = { sent: 0, failed: 0, removed: 0, errors: [] };

  const vapid = getVapidConfigFromEnv(env);
  if (!vapid) {
    summary.errors.push('VAPID not configured');
    return summary;
  }

  const db = env.SYNC_DB;
  if (!db) {
    summary.errors.push('SYNC_DB not configured');
    return summary;
  }

  const result = await db
    .prepare('SELECT id, endpoint, p256dh, auth, failure_count FROM push_subscriptions WHERE user_id = ?')
    .bind(userId)
    .all();

  const rows = (result.results ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return summary;

  const nowIso = new Date().toISOString();

  await Promise.all(
    rows.map(async (row) => {
      const id = String(row.id ?? '');
      const failureCount = Number(row.failure_count ?? 0);
      const endpoint = String(row.endpoint ?? '');
      const p256dh = String(row.p256dh ?? '');
      const auth = String(row.auth ?? '');

      const res = await sendWebPushNotification(
        { endpoint, p256dh, auth },
        payload,
        vapid,
        options,
      );

      if (res.ok) {
        await db
          .prepare(
            'UPDATE push_subscriptions SET last_success_at = ?, last_error = NULL, failure_count = 0, updated_at = ? WHERE id = ?',
          )
          .bind(nowIso, nowIso, id)
          .run();
        summary.sent += 1;
        return;
      }

      const errorMessage = res.error ?? `Web push failed with status ${res.status}`;

      if (res.gone || failureCount + 1 >= 10) {
        await db
          .prepare('DELETE FROM push_subscriptions WHERE id = ?')
          .bind(id)
          .run();
        summary.removed += 1;
        summary.failed += 1;
        summary.errors.push(errorMessage);
        return;
      }

      await db
        .prepare(
          'UPDATE push_subscriptions SET failure_count = failure_count + 1, last_error = ?, updated_at = ? WHERE id = ?',
        )
        .bind(errorMessage, nowIso, id)
        .run();
      summary.failed += 1;
      summary.errors.push(errorMessage);
    }),
  );

  return summary;
};

export const deliverRestTimerById = async (
  env: Env,
  timerId: string,
  options: {
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    fetchImpl?: typeof fetch;
    maxLeadMs?: number;
  } = {},
): Promise<{ delivered: boolean; reason: string; sent?: number }> => {
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxLeadMs = options.maxLeadMs ?? 26_000;

  const db = env.SYNC_DB;
  if (!db) return { delivered: false, reason: 'no_database' };

  const rowResult = await db
    .prepare('SELECT * FROM push_rest_timers WHERE id = ?')
    .bind(timerId)
    .first();

  const row = (rowResult ?? null) as Record<string, unknown> | null;
  if (!row) return { delivered: false, reason: 'not_pending' };

  if (String(row.status ?? '') !== 'pending') {
    return { delivered: false, reason: 'not_pending' };
  }

  const userId = String(row.user_id ?? '');
  const fireAtMs = Number(row.fire_at_ms);

  const prefRowResult = await db
    .prepare('SELECT enabled, rest_timer_enabled FROM push_preferences WHERE user_id = ?')
    .bind(userId)
    .first();
  const prefRow = (prefRowResult ?? null) as Record<string, unknown> | null;

  if (prefRow) {
    const enabled = Number(prefRow.enabled ?? 1);
    const restTimerEnabled = Number(prefRow.rest_timer_enabled ?? 1);
    if (enabled === 0 || restTimerEnabled === 0) {
      const cancelIso = new Date(now()).toISOString();
      await db
        .prepare(
          "UPDATE push_rest_timers SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
        )
        .bind(cancelIso, timerId)
        .run();
      return { delivered: false, reason: 'disabled' };
    }
  }

  const delayMs = fireAtMs - now();
  if (delayMs < -120_000) {
    const cancelIso = new Date(now()).toISOString();
    await db
      .prepare(
        "UPDATE push_rest_timers SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
      )
      .bind(cancelIso, timerId)
      .run();
    return { delivered: false, reason: 'expired' };
  }
  if (delayMs > maxLeadMs) {
    return { delivered: false, reason: 'too_early' };
  }

  if (delayMs > 50) {
    await sleep(delayMs);
  }

  const currentNow = now();
  const claimThreshold =
    (options.sleep ? Math.max(currentNow, fireAtMs) : currentNow) + 1500;
  const claimIso = new Date(currentNow).toISOString();

  const claimResult = await db
    .prepare(
      "UPDATE push_rest_timers SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND fire_at_ms <= ?",
    )
    .bind(claimIso, claimIso, timerId, claimThreshold)
    .run();

  if ((claimResult.meta?.changes ?? 0) !== 1) {
    return { delivered: false, reason: 'already_claimed_or_rescheduled' };
  }

  const title = String(row.title ?? '休息结束');
  const body = String(row.body ?? '休息时间到了，开始下一组吧！');
  const url = String(row.url ?? '/');
  const tag = String(row.tag ?? 'rest-timer');
  const sessionId = row.session_id ?? null;

  const summary = await sendPushToUserSubscriptions(
    env,
    userId,
    {
      title,
      body,
      url,
      tag,
      renotify: true,
      icon: '/pwa/icon-192.png?v=2',
      badge: '/pwa/icon-192.png?v=2',
      data: { type: 'rest_timer', sessionId, url },
    },
    {
      ttl: 300,
      urgency: 'high',
      topic: 'rest-timer',
      fetchImpl: options.fetchImpl,
    },
  );

  return { delivered: true, reason: 'sent', sent: summary.sent };
};

export const processDueRestTimersWave = async (
  env: Env,
  options: {
    windowMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ processed: number; delivered: number }> => {
  const db = env.SYNC_DB;
  if (!db) return { processed: 0, delivered: 0 };

  const windowMs = options.windowMs ?? 22_000;
  const now = options.now ?? (() => Date.now());

  const result = await db
    .prepare(
      "SELECT id FROM push_rest_timers WHERE status = 'pending' AND fire_at_ms <= ? ORDER BY fire_at_ms ASC LIMIT 50",
    )
    .bind(now() + windowMs)
    .all();

  const rows = (result.results ?? []) as Array<Record<string, unknown>>;
  const timerIds = rows
    .map((row) => String(row.id ?? ''))
    .filter((id) => id.length > 0);

  if (timerIds.length === 0) return { processed: 0, delivered: 0 };

  const settled = await Promise.allSettled(
    timerIds.map((timerId) =>
      deliverRestTimerById(env, timerId, {
        maxLeadMs: windowMs + 2000,
        now,
        sleep: options.sleep,
        fetchImpl: options.fetchImpl,
      }),
    ),
  );

  let delivered = 0;
  for (const entry of settled) {
    if (entry.status === 'fulfilled' && entry.value.delivered) {
      delivered += 1;
    }
  }

  return { processed: timerIds.length, delivered };
};

type ReminderSlotKey =
  | 'nutrition_morning'
  | 'nutrition_noon'
  | 'nutrition_evening'
  | 'nutrition_bedtime'
  | 'workout_pre_offwork';

const parseJsonArray = <T,>(raw: unknown): T[] => {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
};

const parseNutritionDates = (
  raw: unknown,
): Record<string, NutritionLoggedDayContext> => {
  if (typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (trimmed.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, NutritionLoggedDayContext>;
    }
    return {};
  } catch {
    return {};
  }
};

const buildDailyReminderPayload = (
  slotKey: ReminderSlotKey,
  locale: 'zh-CN' | 'en',
  localDate: string,
  nutritionLoggedDates: Record<string, NutritionLoggedDayContext>,
  todayPlan?: UpcomingTrainingDayContext,
): WebPushNotificationPayload => {
  const url = slotKey === 'workout_pre_offwork' ? '/workout' : '/';
  const common = {
    url,
    tag: slotKey,
    renotify: true,
    icon: '/pwa/icon-192.png?v=2',
    badge: '/pwa/icon-192.png?v=2',
  };

  if (slotKey === 'nutrition_morning') {
    return locale === 'en'
      ? {
          ...common,
          title: 'Breakfast Nutrition Reminder',
          body: 'Good morning! Log your breakfast to stay on top of calories and protein.',
        }
      : {
          ...common,
          title: '早餐营养提醒',
          body: '早安！吃完早餐顺手记录一下热量和蛋白质吧。',
        };
  }

  if (slotKey === 'nutrition_noon') {
    return locale === 'en'
      ? {
          ...common,
          title: 'Lunch Nutrition Reminder',
          body: 'Lunchtime! Log your meal so you can balance your macros for dinner.',
        }
      : {
          ...common,
          title: '午餐营养提醒',
          body: '午饭时间到，记得记录午餐摄入，方便晚餐配平营养。',
        };
  }

  if (slotKey === 'nutrition_evening') {
    return locale === 'en'
      ? {
          ...common,
          title: 'Dinner Nutrition Reminder',
          body: "Don't forget to log dinner and check your remaining protein and calorie targets.",
        }
      : {
          ...common,
          title: '晚餐营养提醒',
          body: '晚饭别忘了打卡记录，看看今天的蛋白质和热量还差多少。',
        };
  }

  if (slotKey === 'nutrition_bedtime') {
    const todayNutrition = nutritionLoggedDates[localDate];
    if (locale === 'en') {
      return {
        ...common,
        title: 'Bedtime Nutrition Check-In',
        body:
          todayNutrition && todayNutrition.totalCalories
            ? `${Math.round(todayNutrition.totalCalories)} kcal logged today — add any late snacks before bed.`
            : 'No nutrition logged today yet — take 30 seconds to wrap up your log.',
      };
    }
    return {
      ...common,
      title: '睡前营养复盘',
      body:
        todayNutrition && todayNutrition.totalCalories
          ? `今日已记录 ${Math.round(todayNutrition.totalCalories)} kcal，睡前确认是否还有加餐未补录。`
          : '今天还没有营养记录，睡前花 30 秒补录一下吧。',
    };
  }

  // workout_pre_offwork
  if (todayPlan) {
    const programPrefix = todayPlan.programName ? `${todayPlan.programName} · ` : '';
    if (locale === 'en') {
      const exerciseSuffix = todayPlan.exerciseCount
        ? ` (${todayPlan.exerciseCount} exercises)`
        : '';
      return {
        ...common,
        title: 'Workout Planned Today',
        body: `${programPrefix}${todayPlan.title}${exerciseSuffix} — get ready after work!`,
      };
    }
    const exerciseSuffix = todayPlan.exerciseCount
      ? `（${todayPlan.exerciseCount}个动作）`
      : '';
    return {
      ...common,
      title: '今天有训练计划',
      body: `${programPrefix}${todayPlan.title}${exerciseSuffix}，下班后别忘了练！`,
    };
  }

  return locale === 'en'
    ? {
        ...common,
        title: 'Pre-Workout Reminder',
        body: 'Wrapping up work soon — check your training plan and get ready to lift!',
      }
    : {
        ...common,
        title: '下班前训练提醒',
        body: '快下班了，看看今天的训练安排，准备好去力量房了吗？',
      };
};

export const processDailyReminders = async (
  env: Env,
  options: {
    now?: () => number;
    fetchImpl?: typeof fetch;
    graceMinutes?: number;
  } = {},
): Promise<{ evaluatedUsers: number; sentCount: number; skippedCount: number }> => {
  const db = env.SYNC_DB;
  if (!db) {
    return { evaluatedUsers: 0, sentCount: 0, skippedCount: 0 };
  }

  const graceMinutes = options.graceMinutes ?? 4;
  const now = options.now ?? (() => Date.now());
  const nowMs = now();
  const nowIso = new Date(nowMs).toISOString();

  const result = await db
    .prepare(
      `SELECT p.*, c.upcoming_training_days_json, c.completed_workout_dates_json, c.nutrition_logged_dates_json
       FROM push_preferences p
       LEFT JOIN push_user_context c ON c.user_id = p.user_id
       WHERE COALESCE(p.enabled, 1) = 1
         AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = p.user_id)`,
    )
    .all();

  const rows = (result.results ?? []) as Array<Record<string, unknown>>;

  let evaluatedUsers = 0;
  let sentCount = 0;
  let skippedCount = 0;

  const evaluateUserRow = async (
    row: Record<string, unknown>,
  ): Promise<{ sent: number; skipped: number }> => {
    let userSent = 0;
    let userSkipped = 0;

    const userId = String(row.user_id ?? '');
    if (userId.length === 0) return { sent: 0, skipped: 0 };

    const prefs = rowToPushPreferences(row);
    if (!prefs.enabled) return { sent: 0, skipped: 0 };

    const { localDate, minutesOfDay } = getUserLocalTimeParts(nowMs, prefs.timezone);

    const upcomingTrainingDays = parseJsonArray<UpcomingTrainingDayContext>(
      row.upcoming_training_days_json,
    );
    const completedWorkoutDates = parseJsonArray<string>(row.completed_workout_dates_json);
    const nutritionLoggedDates = parseNutritionDates(row.nutrition_logged_dates_json);

    const slots: Array<{
      key: ReminderSlotKey;
      enabled: boolean;
      time: string;
    }> = [
      {
        key: 'nutrition_morning',
        enabled: prefs.nutritionMorningEnabled,
        time: prefs.nutritionMorningTime,
      },
      {
        key: 'nutrition_noon',
        enabled: prefs.nutritionNoonEnabled,
        time: prefs.nutritionNoonTime,
      },
      {
        key: 'nutrition_evening',
        enabled: prefs.nutritionEveningEnabled,
        time: prefs.nutritionEveningTime,
      },
      {
        key: 'nutrition_bedtime',
        enabled: prefs.nutritionBedtimeEnabled,
        time: prefs.nutritionBedtimeTime,
      },
      {
        key: 'workout_pre_offwork',
        enabled: prefs.workoutReminderEnabled,
        time: prefs.workoutReminderTime,
      },
    ];

    for (const slot of slots) {
      if (!slot.enabled) continue;

      const targetMin = parseHHMMToMinutes(slot.time);
      if (targetMin === null) continue;

      const inWindow =
        minutesOfDay >= targetMin && minutesOfDay <= targetMin + graceMinutes;
      if (!inWindow) continue;

      let todayPlan: UpcomingTrainingDayContext | undefined;

      if (slot.key === 'workout_pre_offwork') {
        if (completedWorkoutDates.includes(localDate)) {
          userSkipped += 1;
          continue;
        }

        todayPlan = upcomingTrainingDays.find(
          (day) => day.date === localDate && !day.completed,
        );

        if (prefs.workoutReminderOnlyPlanned && !todayPlan) {
          userSkipped += 1;
          continue;
        }
      }

      const payload = buildDailyReminderPayload(
        slot.key,
        prefs.locale,
        localDate,
        nutritionLoggedDates,
        todayPlan,
      );

      // Atomic claim prevents duplicate delivery across overlapping cron ticks.
      const insertResult = await db
        .prepare(
          'INSERT OR IGNORE INTO push_delivery_log (user_id, reminder_key, local_date, sent_at) VALUES (?, ?, ?, ?)',
        )
        .bind(userId, slot.key, localDate, nowIso)
        .run();

      if ((insertResult.meta?.changes ?? 0) !== 1) {
        userSkipped += 1;
        continue;
      }

      const summary = await sendPushToUserSubscriptions(env, userId, payload, {
        ttl: 3600,
        urgency: 'normal',
        fetchImpl: options.fetchImpl,
      });

      if (summary.sent > 0) {
        userSent += summary.sent;
      } else {
        // Release the delivery lock on total failure so subsequent minute ticks
        // within the grace window can retry delivery automatically.
        await db
          .prepare(
            'DELETE FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ? AND sent_at = ?',
          )
          .bind(userId, slot.key, localDate, nowIso)
          .run()
          .catch(() => undefined);
      }
    }

    return { sent: userSent, skipped: userSkipped };
  };

  // Process users in bounded concurrent batches instead of serial iteration.
  const CONCURRENCY_BATCH_SIZE = 10;
  for (let i = 0; i < rows.length; i += CONCURRENCY_BATCH_SIZE) {
    const batch = rows.slice(i, i + CONCURRENCY_BATCH_SIZE);
    evaluatedUsers += batch.length;
    const settled = await Promise.allSettled(batch.map((row) => evaluateUserRow(row)));
    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        sentCount += entry.value.sent;
        skippedCount += entry.value.skipped;
      }
    }
  }

  return { evaluatedUsers, sentCount, skippedCount };
};

export const cleanupOldPushRecords = async (
  env: Env,
  nowMs: number = Date.now(),
): Promise<void> => {
  const db = env.SYNC_DB;
  if (!db) return;

  const cutoffMs = nowMs - 86_400_000;
  const cutoffIso = new Date(cutoffMs).toISOString();

  await db
    .prepare(
      "DELETE FROM push_rest_timers WHERE (status != 'pending' AND updated_at < ?) OR fire_at_ms < ?",
    )
    .bind(cutoffIso, cutoffMs)
    .run();

  const cutoff14d = new Date(nowMs - 14 * 86_400_000).toISOString().slice(0, 10);

  await db
    .prepare('DELETE FROM push_delivery_log WHERE local_date < ?')
    .bind(cutoff14d)
    .run();
};

export const handleScheduledPush = async (
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  options: {
    singleWave?: boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<void> => {
  if (!env.SYNC_DB) return;
  if (!getVapidConfigFromEnv(env)) return;

  void controller;
  void ctx;

  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const startedAt = now();

  await Promise.allSettled([
    processDailyReminders(env, { now, fetchImpl: options.fetchImpl }),
    processDueRestTimersWave(env, {
      windowMs: 22_000,
      now,
      sleep,
      fetchImpl: options.fetchImpl,
    }),
  ]);

  if (!options.singleWave) {
    const wave2Target = startedAt + 20_000;
    const wait2 = wave2Target - now();
    if (wait2 > 0) await sleep(wait2);

    await processDueRestTimersWave(env, {
      windowMs: 22_000,
      now,
      sleep,
      fetchImpl: options.fetchImpl,
    });

    const wave3Target = startedAt + 40_000;
    const wait3 = wave3Target - now();
    if (wait3 > 0) await sleep(wait3);

    await processDueRestTimersWave(env, {
      windowMs: 19_000,
      now,
      sleep,
      fetchImpl: options.fetchImpl,
    });
  }

  if (new Date(now()).getUTCMinutes() === 0) {
    await cleanupOldPushRecords(env, now());
  }
};
