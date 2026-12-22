import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, GeminiBackdrop, NumberField } from '@/src/components/ui';
import type { BodyweightEntry, LiftType } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { addBodyweightEntry, getBodyweightByDate, getLatestBodyweight, updateBodyweightEntry } from '@/src/repositories';
import { showAlert } from '@/src/lib/alert';
import { formatLocalDate } from '@/src/lib/date';
import { useSettingsStore } from '@/src/stores/useSettingsStore';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { AboutAndVersionSection, AppearanceSection } from './components/AppearanceAndAboutSection';
import AthleteCoachSSOTSection from './components/AthleteCoachSSOTSection';
import { CloudAndSyncSection } from './components/CloudAndSyncSection';
import { CollapsibleSettingsCard } from './components/CollapsibleSettingsCard';

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const profile = useSettingsStore((state) => state.profile);
  const maxes = useSettingsStore((state) => state.maxes);
  const loadSettings = useSettingsStore((state) => state.loadSettings);
  const getMaxForLift = useSettingsStore((state) => state.getMaxForLift);
  const updateMax = useSettingsStore((state) => state.updateMax);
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
    if (!db || value === null) return;
    await updateMax(db, liftType, value);
  };

  const handleSaveBodyweight = async () => {
    if (!db || bodyweightValue === null) return;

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

  return (
    <GeminiBackdrop>
    <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: spacing.dockBottomInset + 24 + insets.bottom }]} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: insets.top }]}>
          <Text style={styles.eyebrow}>{t('settings.controlRoom')}</Text>
          <View style={styles.titleRow}>
            <Text style={styles.title}>{t('nav.settings')}</Text>
            <Pressable
              style={styles.langToggle}
              onPress={() => i18n.changeLanguage(i18n.language === 'zh-CN' ? 'en' : 'zh-CN')}
              accessibilityLabel={t('settingsExtras.switchLanguage')}
            >
              <Text style={styles.langToggleText}>{i18n.language === 'zh-CN' ? 'EN' : '中'}</Text>
            </Pressable>
          </View>
          <Text style={styles.subtitle}>{t('settingsExtras.heroSubtitle')}</Text>
        </View>

        <AppearanceSection />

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
          <Button title={t('settings.saveSettings')} onPress={handleSave} loading={isSaving} fullWidth />
          {lastSavedAt ? <Text style={styles.savedText}>{t('settings.lastSaved', { date: new Date(lastSavedAt).toLocaleString(i18n.language) })}</Text> : null}
          {saveError ? <Text style={styles.errorText}>{t('settings.saveFailed')}: {saveError}</Text> : null}
        </CollapsibleSettingsCard>

        <CollapsibleSettingsCard
          title={t('settings.bodyweight')}
          summary={latestBodyweight ? `${latestBodyweight.bodyweight} kg · ${new Date(latestBodyweight.date).toLocaleDateString(i18n.language)}` : t('common.noData')}
          badge={latestBodyweight ? `${latestBodyweight.bodyweight} kg` : t('common.noData')}
          badgeTone={latestBodyweight ? 'default' : 'warning'}
        >
          <Text style={styles.cardText}>
            {t('settingsExtras.latest')}: {latestBodyweight ? `${latestBodyweight.bodyweight} kg · ${new Date(latestBodyweight.date).toLocaleDateString(i18n.language)}` : t('common.noData')}
          </Text>
          <NumberField label={t('settings.bodyweight')} value={bodyweightValue} onChangeValue={setBodyweightValue} step={0.5} min={20} unit="kg" />
          <Button
            title={t('settings.saveBodyweight')}
            onPress={handleSaveBodyweight}
            disabled={bodyweightValue === null}
            loading={isSavingBodyweight}
            size="md"
            fullWidth
          />
        </CollapsibleSettingsCard>

        <AthleteCoachSSOTSection
          db={db}
          onMigrated={async () => {
            await loadSettings(db);
            const entry = await getLatestBodyweight(db).catch(() => null);
            setLatestBodyweight(entry);
            setBodyweightValue(entry?.bodyweight ?? null);
          }}
        />
        <CloudAndSyncSection db={db} />
        <AboutAndVersionSection />
      </ScrollView>
    </SafeAreaView>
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
      padding: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.sm,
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
      paddingBottom: spacing.sm,
    },
    eyebrow: {
      ...typography.overline,
      color: theme.textSecondary,
      marginBottom: spacing.xs,
    },
    title: {
      ...typography.largeTitle,
      color: theme.textPrimary,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    langToggle: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    langToggleText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '800',
      fontSize: 12,
    },
    subtitle: {
      ...typography.body,
      color: theme.textSecondary,
      marginTop: spacing.xs,
      lineHeight: 22,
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
