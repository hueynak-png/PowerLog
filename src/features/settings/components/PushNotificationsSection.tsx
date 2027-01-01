import React, { useEffect, useMemo, useState } from 'react';
import {
  Platform,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/src/components/ui/Button';
import {
  detectAppLocale,
  detectBrowserTimezone,
  fetchPushConfig,
  getCurrentBrowserSubscription,
  getWebPushEnvironment,
  savePushPreferences,
  sendTestWebPush,
  subscribeDeviceToWebPush,
  syncPushReminderContextFromDb,
  unsubscribeDeviceFromWebPush,
  type PushConfigData,
  type PushPreferences,
  type WebPushEnvironment,
} from '@/src/services/webPushService';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type BadgeTone = 'default' | 'primary' | 'success' | 'warning' | 'danger';

interface FeedbackState {
  tone: 'success' | 'error';
  message: string;
}

const PREFERENCE_KEYS: ReadonlyArray<keyof PushPreferences> = [
  'enabled',
  'timezone',
  'locale',
  'nutritionMorningEnabled',
  'nutritionMorningTime',
  'nutritionNoonEnabled',
  'nutritionNoonTime',
  'nutritionEveningEnabled',
  'nutritionEveningTime',
  'nutritionBedtimeEnabled',
  'nutritionBedtimeTime',
  'workoutReminderEnabled',
  'workoutReminderTime',
  'workoutReminderOnlyPlanned',
  'restTimerEnabled',
];

const arePreferencesEqual = (
  a: PushPreferences | null | undefined,
  b: PushPreferences | null | undefined,
): boolean => {
  if (!a || !b) return a === b;
  for (const key of PREFERENCE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
};

const countActiveReminders = (preferences: PushPreferences | null | undefined): number => {
  if (!preferences || !preferences.enabled) return 0;
  let count = 0;
  if (preferences.nutritionMorningEnabled) count += 1;
  if (preferences.nutritionNoonEnabled) count += 1;
  if (preferences.nutritionEveningEnabled) count += 1;
  if (preferences.nutritionBedtimeEnabled) count += 1;
  if (preferences.workoutReminderEnabled) count += 1;
  if (preferences.restTimerEnabled) count += 1;
  return count;
};

const toErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.length > 0) return error;
  return '';
};

const createDefaultPreferences = (
  timezone: string,
  locale: PushPreferences['locale'],
): PushPreferences => ({
  enabled: true,
  timezone,
  locale,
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
});

// ---------------------------------------------------------------------------
// Small presentational pieces
// ---------------------------------------------------------------------------

interface CalloutProps {
  tone: 'info' | 'warning' | 'danger';
  text: string;
}

function Callout({ tone, text }: CalloutProps) {
  const theme = useThemeColors();

  const palette = {
    info: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
      color: theme.primary,
    },
    warning: {
      backgroundColor: theme.warningSoft,
      borderColor: theme.warningBorder,
      color: theme.warning,
    },
    danger: {
      backgroundColor: theme.dangerSoft,
      borderColor: theme.dangerBorder,
      color: theme.danger,
    },
  }[tone];

  return (
    <View
      style={[
        styles.callout,
        {
          backgroundColor: palette.backgroundColor,
          borderColor: palette.borderColor,
        },
      ]}
    >
      <Text style={[styles.calloutText, { color: palette.color }]}>{text}</Text>
    </View>
  );
}

interface SettingSwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}

function SettingSwitch({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
}: SettingSwitchProps) {
  const theme = useThemeColors();

  return (
    <Switch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      trackColor={{ false: theme.borderStrong, true: theme.primary }}
      thumbColor="#FFFFFF"
      ios_backgroundColor={theme.borderStrong}
    />
  );
}

// ---------------------------------------------------------------------------
// Web implementation
// ---------------------------------------------------------------------------

function PushNotificationsSectionWeb() {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';

  const detectedTimezone = useMemo(() => detectBrowserTimezone(), []);
  const detectedLocale = useMemo(() => detectAppLocale(), []);

  const defaultPreferences = useMemo(
    () => createDefaultPreferences(detectedTimezone, detectedLocale),
    [detectedTimezone, detectedLocale],
  );

  const [env, setEnv] = useState<WebPushEnvironment>(() => getWebPushEnvironment());
  const [config, setConfig] = useState<PushConfigData | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [subscribed, setSubscribed] = useState(false);

  const [preferences, setPreferences] = useState<PushPreferences>(defaultPreferences);
  const [draft, setDraft] = useState<PushPreferences>(defaultPreferences);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  // -------------------------------------------------------------------------
  // Initial status
  // -------------------------------------------------------------------------

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const nextEnv = getWebPushEnvironment();
      if (!cancelled) {
        setEnv(nextEnv);
      }

      try {
        const [browserSubscription, nextConfig] = await Promise.all([
          getCurrentBrowserSubscription(),
          fetchPushConfig(),
        ]);

        if (cancelled) return;

        setSubscribed(Boolean(browserSubscription));
        setConfigLoaded(true);

        if (nextConfig) {
          setConfig(nextConfig);
          if (nextConfig.preferences && typeof nextConfig.preferences === 'object') {
            const mergedPrefs: PushPreferences = {
              ...defaultPreferences,
              ...nextConfig.preferences,
            };
            setPreferences(mergedPrefs);
            setDraft(mergedPrefs);
          }
        }
      } catch (error) {
        if (!cancelled) {
          setConfigLoaded(true);
          setFeedback({
            tone: 'error',
            message:
              error instanceof Error && error.message
                ? error.message
                : t('pushNotifications.loadFailed', {
                    defaultValue: '暂时无法读取推送设置，请稍后重试。',
                  }),
          });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, []);

  // -------------------------------------------------------------------------
  // Derived state
  // -------------------------------------------------------------------------

  const serverConfigured = Boolean(config?.configured && config?.vapidPublicKey);
  const subscriptionCount = config?.subscriptionCount ?? 0;
  const needsIosHomeScreenInstall = env.needsIosHomeScreenInstall;
  const isPermissionDenied = env.permission === 'denied';
  const isCurrentDeviceSubscribed = subscribed;

  const dirty = useMemo(
    () => !arePreferencesEqual(draft, preferences),
    [draft, preferences],
  );

  const activeReminderCount = useMemo(
    () => countActiveReminders(preferences),
    [preferences],
  );

  let badge: string;
  let badgeTone: BadgeTone;

  if (configLoaded && !serverConfigured) {
    badge = t('settings.push.badgeUnconfigured');
    badgeTone = 'warning';
  } else if (needsIosHomeScreenInstall) {
    badge = t('settings.push.badgeAddToHome');
    badgeTone = 'warning';
  } else if (isPermissionDenied) {
    badge = t('settings.push.badgeBlocked');
    badgeTone = 'danger';
  } else if (isCurrentDeviceSubscribed && preferences.enabled) {
    badge = t('settings.push.badgeActive', { count: subscriptionCount });
    badgeTone = 'success';
  } else if (subscriptionCount > 0 && !isCurrentDeviceSubscribed) {
    badge = t('settings.push.badgeOtherDevices', { count: subscriptionCount });
    badgeTone = 'primary';
  } else {
    badge = t('settings.push.badgeOff');
    badgeTone = 'default';
  }

  let summary: string;
  if (configLoaded && !serverConfigured) {
    summary = t('settings.push.serverUnconfiguredSummary');
  } else if (needsIosHomeScreenInstall) {
    summary = t('settings.push.iosInstallSummary');
  } else if (isPermissionDenied) {
    summary = t('settings.push.deniedSummary');
  } else if (isCurrentDeviceSubscribed && preferences.enabled) {
    summary = t('settings.push.activeSummary', { count: activeReminderCount });
  } else {
    summary = t('settings.push.disabledSummary');
  }

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  const updateDraft = (patch: Partial<PushPreferences>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const applySubscriptionCount = (count?: number) => {
    if (typeof count !== 'number') return;
    setConfig((prev) => (prev ? { ...prev, subscriptionCount: count } : prev));
  };

  const handleEnable = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);

    try {
      const result = await subscribeDeviceToWebPush();

      if (result.ok) {
        setSubscribed(true);
        applySubscriptionCount(result.subscriptionCount);
        if (result.preferences) {
          setPreferences(result.preferences);
          setDraft(result.preferences);
        }
        setFeedback({
          tone: 'success',
          message: t('settings.push.deviceEnabled'),
        });
      } else {
        const code = result.code;
        const message =
          code === 'ios_install_required'
            ? t('settings.push.iosInstallSummary')
            : code === 'permission_denied'
              ? t('settings.push.deniedSummary')
              : code === 'server_unconfigured'
                ? t('settings.push.serverUnconfiguredSummary')
                : t('settings.push.actionFailed', {
                    message: result.error ?? '',
                  });
        setFeedback({ tone: 'error', message });
      }

      setEnv(getWebPushEnvironment());
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: t('settings.push.actionFailed', {
          message: toErrorMessage(error),
        }),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);

    try {
      const result = await unsubscribeDeviceFromWebPush();

      if (result.ok) {
        setSubscribed(false);
        applySubscriptionCount(result.subscriptionCount);
        setFeedback({
          tone: 'success',
          message: t('settings.push.deviceDisabled'),
        });
      } else {
        setFeedback({
          tone: 'error',
          message: t('settings.push.actionFailed', {
            message: result.error ?? '',
          }),
        });
      }

      setEnv(getWebPushEnvironment());
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: t('settings.push.actionFailed', {
          message: toErrorMessage(error),
        }),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setFeedback(null);

    try {
      const result = await sendTestWebPush();

      if (result.sent > 0) {
        setFeedback({
          tone: 'success',
          message: t('settings.push.testSent', { count: result.sent }),
        });
      } else {
        const detail = result.errors[0] ?? '';
        setFeedback({
          tone: 'error',
          message: t('settings.push.actionFailed', { message: detail }),
        });
      }
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: t('settings.push.actionFailed', {
          message: toErrorMessage(error),
        }),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);

    try {
      const saved = await savePushPreferences({
        ...draft,
        timezone: detectedTimezone,
        locale: detectedLocale,
      });

      setPreferences(saved);
      setDraft(saved);
      setFeedback({
        tone: 'success',
        message: t('settings.push.saved'),
      });

      void syncPushReminderContextFromDb(true).catch(() => undefined);
    } catch (error) {
      setFeedback({
        tone: 'error',
        message: t('settings.push.actionFailed', {
          message: toErrorMessage(error),
        }),
      });
    } finally {
      setSaving(false);
    }
  };

  // -------------------------------------------------------------------------
  // Web <input type="time"> factory
  // -------------------------------------------------------------------------

  const webInputStyle = useMemo<React.CSSProperties>(
    () => ({
      backgroundColor: theme.surfaceMuted,
      color: theme.textPrimary,
      border: `1px solid ${theme.border}`,
      borderRadius: radius.md,
      padding: `${spacing.sm}px ${spacing.md}px`,
      fontSize: 16,
      fontWeight: 600,
      fontVariantNumeric: 'tabular-nums',
      fontFamily: 'inherit',
      colorScheme: isDark ? 'dark' : 'light',
      outline: 'none',
      minWidth: 112,
      minHeight: 44,
      boxSizing: 'border-box',
      transition: 'border-color 160ms ease, background-color 160ms ease',
    }),
    [theme, isDark],
  );

  const renderTimeInput = (
    value: string,
    onValueChange: (next: string) => void,
    disabled: boolean,
    accessibilityLabel: string,
  ) => {
    const inputProps: React.InputHTMLAttributes<HTMLInputElement> = {
      type: 'time',
      value,
      disabled,
      'aria-label': accessibilityLabel,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const next = event.target.value;
        if (next) {
          onValueChange(next);
        }
      },
      style: {
        ...webInputStyle,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
      },
    };

    return React.createElement('input', inputProps);
  };

  // -------------------------------------------------------------------------
  // Reminder rows
  // -------------------------------------------------------------------------

  const masterEnabled = draft.enabled;

  const nutritionRows: Array<{
    key: string;
    label: string;
    enabled: boolean;
    time: string;
    onToggle: (value: boolean) => void;
    onTimeChange: (value: string) => void;
  }> = [
    {
      key: 'morning',
      label: t('settings.push.nutritionMorning'),
      enabled: draft.nutritionMorningEnabled,
      time: draft.nutritionMorningTime,
      onToggle: (value) => updateDraft({ nutritionMorningEnabled: value }),
      onTimeChange: (value) => updateDraft({ nutritionMorningTime: value }),
    },
    {
      key: 'noon',
      label: t('settings.push.nutritionNoon'),
      enabled: draft.nutritionNoonEnabled,
      time: draft.nutritionNoonTime,
      onToggle: (value) => updateDraft({ nutritionNoonEnabled: value }),
      onTimeChange: (value) => updateDraft({ nutritionNoonTime: value }),
    },
    {
      key: 'evening',
      label: t('settings.push.nutritionEvening'),
      enabled: draft.nutritionEveningEnabled,
      time: draft.nutritionEveningTime,
      onToggle: (value) => updateDraft({ nutritionEveningEnabled: value }),
      onTimeChange: (value) => updateDraft({ nutritionEveningTime: value }),
    },
    {
      key: 'bedtime',
      label: t('settings.push.nutritionBedtime'),
      enabled: draft.nutritionBedtimeEnabled,
      time: draft.nutritionBedtimeTime,
      onToggle: (value) => updateDraft({ nutritionBedtimeEnabled: value }),
      onTimeChange: (value) => updateDraft({ nutritionBedtimeTime: value }),
    },
  ];

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <CollapsibleSettingsCard
      title={t('settings.push.title')}
      summary={summary}
      badge={badge}
      badgeTone={badgeTone}
    >
      {/* ---- Callouts ------------------------------------------------------ */}
      {needsIosHomeScreenInstall ? (
        <Callout tone="info" text={t('settings.push.iosInstallGuide')} />
      ) : null}

      {isPermissionDenied ? (
        <Callout tone="danger" text={t('settings.push.deniedGuide')} />
      ) : null}

      {configLoaded && !serverConfigured ? (
        <Callout tone="warning" text={t('settings.push.serverUnconfiguredGuide')} />
      ) : null}

      {/* ---- Primary device controls --------------------------------------- */}
      <View style={styles.deviceBlock}>
        {isCurrentDeviceSubscribed ? (
          <View style={styles.buttonRow}>
            <Button
              title={t('settings.push.sendTest')}
              variant="primary"
              size="md"
              loading={testing}
              disabled={busy || loading || saving}
              onPress={handleTest}
              style={styles.buttonHalf}
              testID="push-send-test"
            />
            <Button
              title={t('settings.push.disableDevice')}
              variant="secondary"
              size="md"
              loading={busy}
              disabled={busy || loading || testing || saving}
              onPress={handleDisable}
              style={styles.buttonHalf}
              testID="push-disable-device"
            />
          </View>
        ) : (
          <Button
            title={t('settings.push.enableDevice')}
            variant="primary"
            size="lg"
            fullWidth
            loading={busy}
            disabled={
              needsIosHomeScreenInstall ||
              !env.supported ||
              !serverConfigured ||
              busy ||
              loading ||
              testing ||
              saving
            }
            onPress={handleEnable}
            testID="push-enable-device"
          />
        )}

        {feedback ? (
          <Text
            style={[
              styles.feedback,
              {
                color:
                  feedback.tone === 'success' ? theme.success : theme.danger,
              },
            ]}
          >
            {feedback.message}
          </Text>
        ) : null}
      </View>

      {/* ---- Reminder schedule --------------------------------------------- */}
      {serverConfigured ? (
        <>
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />

          {/* Master toggle */}
          <View style={styles.row}>
            <View style={styles.rowLeft}>
              <Text style={[styles.rowLabel, { color: theme.textPrimary }]}>
                {t('settings.push.masterToggle')}
              </Text>
            </View>
            <View style={styles.rowRight}>
              <SettingSwitch
                value={draft.enabled}
                onValueChange={(value) => updateDraft({ enabled: value })}
                accessibilityLabel={t('settings.push.masterToggle')}
              />
            </View>
          </View>

          {/* Group 1 — Nutrition */}
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />
          <View style={styles.group}>
            <Text
              style={[styles.groupTitle, { color: theme.textTertiary }]}
            >
              {t('settings.push.nutritionGroup')}
            </Text>

            {nutritionRows.map((row) => {
              const rowDisabled = !masterEnabled;
              const timeDisabled = !masterEnabled || !row.enabled;

              return (
                <View key={row.key} style={styles.row}>
                  <View style={styles.rowLeft}>
                    <Text
                      style={[
                        styles.rowLabel,
                        {
                          color: rowDisabled
                            ? theme.textTertiary
                            : theme.textPrimary,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {row.label}
                    </Text>
                  </View>

                  <View style={styles.rowRight}>
                    {renderTimeInput(
                      row.time,
                      row.onTimeChange,
                      timeDisabled,
                      row.label,
                    )}
                    <SettingSwitch
                      value={row.enabled}
                      onValueChange={row.onToggle}
                      disabled={rowDisabled}
                      accessibilityLabel={row.label}
                    />
                  </View>
                </View>
              );
            })}
          </View>

          {/* Group 2 — Workout plan */}
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />
          <View style={styles.group}>
            <Text
              style={[styles.groupTitle, { color: theme.textTertiary }]}
            >
              {t('settings.push.workoutGroup')}
            </Text>

            <View style={styles.row}>
              <View style={styles.rowLeft}>
                <Text
                  style={[
                    styles.rowLabel,
                    {
                      color: masterEnabled
                        ? theme.textPrimary
                        : theme.textTertiary,
                    },
                  ]}
                >
                  {t('settings.push.workoutReminder')}
                </Text>
              </View>

              <View style={styles.rowRight}>
                {renderTimeInput(
                  draft.workoutReminderTime,
                  (value) => updateDraft({ workoutReminderTime: value }),
                  !masterEnabled || !draft.workoutReminderEnabled,
                  t('settings.push.workoutReminder'),
                )}
                <SettingSwitch
                  value={draft.workoutReminderEnabled}
                  onValueChange={(value) =>
                    updateDraft({ workoutReminderEnabled: value })
                  }
                  disabled={!masterEnabled}
                  accessibilityLabel={t('settings.push.workoutReminder')}
                />
              </View>
            </View>

            <View style={styles.row}>
              <View style={styles.rowLeft}>
                <Text
                  style={[
                    styles.rowLabel,
                    {
                      color:
                        masterEnabled && draft.workoutReminderEnabled
                          ? theme.textPrimary
                          : theme.textTertiary,
                    },
                  ]}
                >
                  {t('settings.push.onlyWhenPlanned')}
                </Text>
              </View>

              <View style={styles.rowRight}>
                <SettingSwitch
                  value={draft.workoutReminderOnlyPlanned}
                  onValueChange={(value) =>
                    updateDraft({ workoutReminderOnlyPlanned: value })
                  }
                  disabled={!masterEnabled || !draft.workoutReminderEnabled}
                  accessibilityLabel={t('settings.push.onlyWhenPlanned')}
                />
              </View>
            </View>
          </View>

          {/* Group 3 — Rest timer */}
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />
          <View style={styles.group}>
            <Text
              style={[styles.groupTitle, { color: theme.textTertiary }]}
            >
              {t('settings.push.restGroup')}
            </Text>

            <View style={styles.row}>
              <View style={styles.rowLeft}>
                <Text
                  style={[
                    styles.rowLabel,
                    {
                      color: masterEnabled
                        ? theme.textPrimary
                        : theme.textTertiary,
                    },
                  ]}
                >
                  {t('settings.push.restTimerReminder')}
                </Text>
                <Text
                  style={[styles.rowHint, { color: theme.textTertiary }]}
                >
                  {t('settings.push.restTimerHint')}
                </Text>
              </View>

              <View style={styles.rowRight}>
                <SettingSwitch
                  value={draft.restTimerEnabled}
                  onValueChange={(value) =>
                    updateDraft({ restTimerEnabled: value })
                  }
                  disabled={!masterEnabled}
                  accessibilityLabel={t('settings.push.restTimerReminder')}
                />
              </View>
            </View>
          </View>

          {/* Footer — timezone, save, android tip */}
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />
          <View style={styles.footer}>
            <Text style={[styles.metaText, { color: theme.textSecondary }]}>
              {t('settings.push.timezoneLabel', { tz: detectedTimezone })}
            </Text>

            <Button
              title={t('settings.push.savePreferences')}
              variant="primary"
              size="md"
              fullWidth
              loading={saving}
              disabled={!dirty || saving || loading || busy || testing}
              onPress={handleSave}
              testID="push-save-preferences"
            />

            <Text style={[styles.tipText, { color: theme.textTertiary }]}>
              {t('settings.push.androidTip')}
            </Text>
          </View>
        </>
      ) : null}
    </CollapsibleSettingsCard>
  );
}

// ---------------------------------------------------------------------------
// Public export (web-only)
// ---------------------------------------------------------------------------

export function PushNotificationsSection() {
  if (Platform.OS !== 'web') {
    return null;
  }

  return <PushNotificationsSectionWeb />;
}

export default PushNotificationsSection;

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  callout: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  calloutText: {
    ...typography.footnote,
    lineHeight: 20,
  },
  deviceBlock: {
    gap: spacing.sm,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  buttonHalf: {
    flex: 1,
  },
  feedback: {
    ...typography.footnote,
    lineHeight: 19,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  group: {
    gap: spacing.xs,
  },
  groupTitle: {
    ...typography.caption,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginBottom: spacing.xs,
  },
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  rowLeft: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  rowLabel: {
    ...typography.subhead,
    fontWeight: '500',
  },
  rowHint: {
    ...typography.caption,
    lineHeight: 17,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
  },
  footer: {
    gap: spacing.sm,
  },
  metaText: {
    ...typography.caption,
    lineHeight: 17,
  },
  tipText: {
    ...typography.caption,
    lineHeight: 17,
  },
});
