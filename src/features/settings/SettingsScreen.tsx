import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { type Href, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import {
  Button,
  GeminiBackdrop,
  NumberField,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
} from '@/src/components/ui';
import type { BodyweightEntry, LiftType } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { addBodyweightEntry, getBodyweightByDate, getLatestBodyweight, updateBodyweightEntry } from '@/src/repositories';
import { showAlert } from '@/src/lib/alert';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useSettingsStore } from '@/src/stores/useSettingsStore';
import { useThemeStore } from '@/src/stores/useThemeStore';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { AboutAndVersionSection, AppearanceSection } from './components/AppearanceAndAboutSection';
import AthleteCoachSSOTSection from './components/AthleteCoachSSOTSection';
import {
  AccessSecurityCard,
  CloudAndSyncSection,
  MediaPipeCacheCard,
} from './components/CloudAndSyncSection';
import { CollapsibleSettingsCard } from './components/CollapsibleSettingsCard';
import { GuideAndTutorialSection } from './components/GuideAndTutorialSection';
import { PushNotificationsSection } from './components/PushNotificationsSection';

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const db = useDatabase();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme), [theme]);

  const themeMode = useThemeStore((state) => state.mode);
  const setThemeMode = useThemeStore((state) => state.setMode);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const handleMobileBack = useCallback(() => {
    triggerHapticSelection();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.navigate('/(tabs)' as Href);
    }
  }, [router]);

  const profile = useSettingsStore((state) => state.profile);
  const maxes = useSettingsStore((state) => state.maxes);
  const loadSettings = useSettingsStore((state) => state.loadSettings);
  const getMaxForLift = useSettingsStore((state) => state.getMaxForLift);
  const updateMax = useSettingsStore((state) => state.updateMax);
  const clearMax = useSettingsStore((state) => state.clearMax);
  const updateProfile = useSettingsStore((state) => state.updateProfile);

  const [squat, setSquat] = useState<number | null>(null);
  const [bench, setBench] = useState<number | null>(null);
  const [deadlift, setDeadlift] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(60);
  const [isSaving, setIsSaving] = useState(false);
  const [latestBodyweight, setLatestBodyweight] = useState<BodyweightEntry | null>(null);
  const [bodyweightValue, setBodyweightValue] = useState<number | null>(null);
  const [isSavingBodyweight, setIsSavingBodyweight] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(profile?.lastSettingsSavedAt ?? null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setSquat(getMaxForLift('squat')?.oneRm ?? null);
    setBench(getMaxForLift('bench')?.oneRm ?? null);
    setDeadlift(getMaxForLift('deadlift')?.oneRm ?? null);
    setDuration(profile?.defaultSessionDuration ?? 60);
    setLastSavedAt(profile?.lastSettingsSavedAt ?? null);
  }, [getMaxForLift, maxes, profile?.defaultSessionDuration, profile?.lastSettingsSavedAt]);

  useEffect(() => {
    if (!db) return;

    let mounted = true;
    getLatestBodyweight(db)
      .then((entry) => {
        if (!mounted) return;
        setLatestBodyweight(entry);
        setBodyweightValue(entry?.bodyweight ?? null);
      })
      .catch(() => undefined);

    return () => {
      mounted = false;
    };
  }, [db]);

  const saveLiftMax = async (liftType: LiftType, value: number | null) => {
    if (!db) return;
    if (value === null) {
      if (getMaxForLift(liftType)) {
        await clearMax(db, liftType);
      }
      return;
    }
    await updateMax(db, liftType, value);
  };

  const handleSaveBodyweight = async () => {
    if (!db || bodyweightValue === null) return;
    triggerHapticSelection();

    setIsSavingBodyweight(true);
    try {
      const today = formatLocalDate(new Date());
      const existingToday = await getBodyweightByDate(db, today);
      if (existingToday) {
        await updateBodyweightEntry(db, existingToday.id, { bodyweight: bodyweightValue, date: today });
      } else {
        await addBodyweightEntry(db, { bodyweight: bodyweightValue, date: today });
      }
      const entry = await getLatestBodyweight(db);
      setLatestBodyweight(entry);
      setBodyweightValue(entry?.bodyweight ?? null);
    } catch (error) {
      showAlert(t('common.error'), error instanceof Error ? error.message : t('settings.failedToSave'));
    } finally {
      setIsSavingBodyweight(false);
    }
  };

  const handleSave = async () => {
    if (!db) return;
    triggerHapticSelection();

    setIsSaving(true);
    setSaveError(null);

    try {
      const savedAt = new Date().toISOString();
      await Promise.all([
        saveLiftMax('squat', squat),
        saveLiftMax('bench', bench),
        saveLiftMax('deadlift', deadlift),
        updateProfile(db, {
          ...(duration !== null ? { defaultSessionDuration: duration } : {}),
          lastSettingsSavedAt: savedAt,
        }),
      ]);

      setLastSavedAt(savedAt);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : t('settings.failedToSave'));
    } finally {
      setIsSaving(false);
    }
  };

  if (!db) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loading')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const isZh = i18n.language?.startsWith('zh');
  const durationUnit = isZh ? '分钟' : 'min';
  const nextThemeMode = themeMode === 'system' ? 'light' : themeMode === 'light' ? 'dark' : 'system';
  const themeModeLabel = isZh
    ? { system: '自动', light: '浅色', dark: '深色' }[themeMode]
    : { system: 'Auto', light: 'Light', dark: 'Dark' }[themeMode];

  const webPillShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.05)'
          : '0 1px 3px rgba(15, 23, 42, 0.04)',
      } as unknown as ViewStyle)
    : undefined;

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              isWideLayout && {
                maxWidth: 840,
                width: '100%',
                alignSelf: 'center',
              },
              {
                paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                paddingBottom:
                  (isDesktop ? spacing.xxl : spacing.dockBottomInset + 24) + insets.bottom,
              },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {/* Open A2 Frameless Large Title Header */}
            <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
              {!isDesktop ? (
                <Pressable
                  onPress={handleMobileBack}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.back')}
                  testID="settings-mobile-back"
                  style={({ pressed }) => [styles.mobileBackBtn, pressed && styles.pillPressed]}
                >
                  <Text style={styles.mobileBackText}>{`‹ ${t('common.back')}`}</Text>
                </Pressable>
              ) : null}
              <View style={styles.titleRow}>
                <Text style={styles.title}>{t('nav.settings')}</Text>
                <View style={styles.headerPills}>
                  <Pressable
                    style={({ pressed }) => [
                      styles.headerPill,
                      webPillShadow,
                      pressed && styles.pillPressed,
                    ]}
                    onPress={() => {
                      triggerHapticSelection();
                      setThemeMode(nextThemeMode);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={
                      isZh
                        ? `切换外观主题（当前：${themeModeLabel}）`
                        : `Switch theme (${themeModeLabel})`
                    }
                  >
                    <Svg width={14} height={14} viewBox="0 0 24 24">
                      {themeMode === 'dark' ? (
                        <Path
                          d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"
                          stroke={theme.textPrimary}
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                      ) : themeMode === 'light' ? (
                        <>
                          <Circle
                            cx={12}
                            cy={12}
                            r={4.2}
                            stroke={theme.textPrimary}
                            strokeWidth={2}
                            fill="none"
                          />
                          <Path
                            d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
                            stroke={theme.textPrimary}
                            strokeWidth={2}
                            strokeLinecap="round"
                            fill="none"
                          />
                        </>
                      ) : (
                        <Path
                          d="M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9zm0 16V5a7 7 0 0 1 0 14z"
                          fill={theme.textPrimary}
                        />
                      )}
                    </Svg>
                    <Text style={styles.headerPillText}>{themeModeLabel}</Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [
                      styles.headerPill,
                      styles.langPill,
                      webPillShadow,
                      pressed && styles.pillPressed,
                    ]}
                    onPress={() => {
                      triggerHapticSelection();
                      void i18n.changeLanguage(isZh ? 'en' : 'zh-CN');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('settingsExtras.switchLanguage')}
                  >
                    <Text style={[styles.headerPillText, styles.langPillText]}>
                      {isZh ? 'EN' : '中文'}
                    </Text>
                  </Pressable>
                </View>
              </View>
              <Text style={styles.subtitle}>{t('settingsExtras.heroSubtitle')}</Text>
            </View>

            {/* Group 1: Athlete & Training Profile */}
            <View style={styles.sectionGroup}>
              <SectionHeader title={isZh ? '运动员与训练档案' : 'Athlete & Training Profile'} />

              <CollapsibleSettingsCard
                title={isZh ? '三大项 1RM 与训练偏好' : t('settings.oneRMSettings')}
                summary={`${squat ?? '—'} / ${bench ?? '—'} / ${deadlift ?? '—'} kg · ${duration ?? 60} ${durationUnit}`}
                badge={
                  squat != null || bench != null || deadlift != null
                    ? isZh
                      ? '已配置'
                      : 'Set'
                    : isZh
                      ? '未设置'
                      : 'Unset'
                }
                badgeTone="primary"
              >
                <NumberField label={t('settingsExtras.squat1RM')} value={squat} onChangeValue={setSquat} step={2.5} min={0} unit="kg" />
                <NumberField label={t('settingsExtras.bench1RM')} value={bench} onChangeValue={setBench} step={2.5} min={0} unit="kg" />
                <NumberField label={t('settingsExtras.deadlift1RM')} value={deadlift} onChangeValue={setDeadlift} step={2.5} min={0} unit="kg" />
                <NumberField
                  label={t('settingsExtras.defaultSessionDuration')}
                  value={duration}
                  onChangeValue={setDuration}
                  step={5}
                  min={30}
                  max={180}
                  unit={durationUnit}
                />
                <View style={isWideLayout ? styles.cardButtonWrap : undefined}>
                  <Button title={t('settings.saveSettings')} onPress={handleSave} loading={isSaving} fullWidth />
                </View>
                {lastSavedAt ? <Text style={styles.savedText}>{t('settings.lastSaved', { date: new Date(lastSavedAt).toLocaleString(i18n.language) })}</Text> : null}
                {saveError ? <Text style={styles.errorText}>{t('settings.saveFailed')}: {saveError}</Text> : null}
              </CollapsibleSettingsCard>

              <CollapsibleSettingsCard
                title={t('settings.bodyweight')}
                summary={latestBodyweight ? `${latestBodyweight.bodyweight} kg · ${parseLocalDate(latestBodyweight.date).toLocaleDateString(i18n.language)}` : t('common.noData')}
                badge={latestBodyweight ? `${latestBodyweight.bodyweight} kg` : t('common.noData')}
                badgeTone={latestBodyweight ? 'default' : 'warning'}
              >
                <Text style={styles.cardText}>
                  {t('settingsExtras.latest')}: {latestBodyweight ? `${latestBodyweight.bodyweight} kg · ${parseLocalDate(latestBodyweight.date).toLocaleDateString(i18n.language)}` : t('common.noData')}
                </Text>
                <NumberField label={t('settings.bodyweight')} value={bodyweightValue} onChangeValue={setBodyweightValue} step={0.5} min={20} unit="kg" />
                <View style={isWideLayout ? styles.cardButtonWrap : undefined}>
                  <Button
                    title={t('settings.saveBodyweight')}
                    onPress={handleSaveBodyweight}
                    disabled={bodyweightValue === null}
                    loading={isSavingBodyweight}
                    size="md"
                    fullWidth
                  />
                </View>
              </CollapsibleSettingsCard>

              <AthleteCoachSSOTSection db={db} part="ssot" />
            </View>

            {/* Group 2: Sync & Daily Reminders */}
            <View style={styles.sectionGroup}>
              <SectionHeader title={isZh ? '同步与日常提醒' : 'Sync & Daily Reminders'} />
              <CloudAndSyncSection db={db} includeSystemCards={false} />
              <PushNotificationsSection />
            </View>

            {/* Group 3: Appearance & System */}
            <View style={styles.sectionGroup}>
              <SectionHeader title={isZh ? '外观与系统管理' : 'Appearance & System'} />
              <AppearanceSection />
              <AccessSecurityCard />
              <MediaPipeCacheCard />
            </View>

            {/* Group 4: Help, Migration & Version */}
            <View style={styles.sectionGroup}>
              <SectionHeader title={isZh ? '帮助、迁移与版本' : 'Help, Migration & Version'} />
              <GuideAndTutorialSection />
              <AthleteCoachSSOTSection
                db={db}
                part="migration"
                onMigrated={async () => {
                  await loadSettings(db);
                  const entry = await getLatestBodyweight(db).catch(() => null);
                  setLatestBodyweight(entry);
                  setBodyweightValue(entry?.bodyweight ?? null);
                }}
              />
              <AboutAndVersionSection />
            </View>
      </ScrollView>
          {!isDesktop ? <ScrollCollapseHeader title={t('nav.settings')} scrollY={scrollY} /> : null}
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: 'transparent',
    },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.xl,
    },
    sectionGroup: {
      gap: spacing.sm,
    },
    cardButtonWrap: {
      maxWidth: 480,
      width: '100%',
      alignSelf: 'flex-start',
    },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
    },
    loadingText: {
      ...typography.subhead,
      color: theme.textSecondary,
    },
    hero: {
      paddingBottom: 2,
    },
    mobileBackBtn: {
      alignSelf: 'flex-start',
      minHeight: 32,
      paddingRight: spacing.sm,
      paddingVertical: 4,
      marginBottom: 2,
      justifyContent: 'center',
    },
    mobileBackText: {
      ...typography.callout,
      color: theme.primary,
      fontWeight: '600',
    },
    title: {
      ...typography.largeTitle,
      color: theme.textPrimary,
      flexShrink: 1,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    headerPills: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 0,
    },
    headerPill: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs + 2,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.border,
    },
    headerPillText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    langPill: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
    },
    langPillText: {
      color: theme.primary,
    },
    pillPressed: {
      opacity: 0.72,
    },
    subtitle: {
      ...typography.subhead,
      color: theme.textSecondary,
      marginTop: 2,
      lineHeight: 20,
    },
    cardText: {
      ...typography.body,
      color: theme.textSecondary,
    },
    savedText: {
      ...typography.footnote,
      color: theme.success,
      textAlign: 'center',
    },
    errorText: {
      ...typography.footnote,
      color: theme.danger,
      textAlign: 'center',
    },
  });
