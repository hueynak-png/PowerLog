-- 0004_web_push_reminders.sql
-- Per-user Web Push subscriptions, reminder preferences, lightweight context,
-- rest timer push jobs, and daily delivery deduplication.

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  platform TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_success_at TEXT,
  last_error TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS push_preferences (
  user_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  nutrition_morning_enabled INTEGER NOT NULL DEFAULT 1,
  nutrition_morning_time TEXT NOT NULL DEFAULT '08:30',
  nutrition_noon_enabled INTEGER NOT NULL DEFAULT 1,
  nutrition_noon_time TEXT NOT NULL DEFAULT '12:30',
  nutrition_evening_enabled INTEGER NOT NULL DEFAULT 1,
  nutrition_evening_time TEXT NOT NULL DEFAULT '18:30',
  nutrition_bedtime_enabled INTEGER NOT NULL DEFAULT 1,
  nutrition_bedtime_time TEXT NOT NULL DEFAULT '22:00',
  workout_reminder_enabled INTEGER NOT NULL DEFAULT 1,
  workout_reminder_time TEXT NOT NULL DEFAULT '17:30',
  workout_reminder_only_planned INTEGER NOT NULL DEFAULT 1,
  rest_timer_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS push_user_context (
  user_id TEXT PRIMARY KEY,
  upcoming_training_days_json TEXT NOT NULL DEFAULT '[]',
  completed_workout_dates_json TEXT NOT NULL DEFAULT '[]',
  nutrition_logged_dates_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS push_rest_timers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  fire_at_ms INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '/',
  tag TEXT NOT NULL DEFAULT 'rest-timer',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_push_rest_timers_pending_fire ON push_rest_timers(status, fire_at_ms);
CREATE INDEX IF NOT EXISTS idx_push_rest_timers_user_status ON push_rest_timers(user_id, status);

CREATE TABLE IF NOT EXISTS push_delivery_log (
  user_id TEXT NOT NULL,
  reminder_key TEXT NOT NULL,
  local_date TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (user_id, reminder_key, local_date),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_push_delivery_log_date ON push_delivery_log(local_date);
