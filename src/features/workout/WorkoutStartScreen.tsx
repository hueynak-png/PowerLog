import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/src/i18n';
import { ActivityIndicator, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { ScreenTransition } from '@/src/components/ui/MotionPrimitives';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { SectionHeader } from '@/src/components/ui/SectionHeader';
import type { WorkoutSession } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { deleteWorkoutSession, getRecentWorkouts } from '@/src/repositories/workoutRepository';
import {
  clearPersistedActiveSession,
  getPersistedActiveSession,
  useActiveWorkoutStore,
} from '@/src/stores/useActiveWorkoutStore';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { useThemeColors } from '@/src/theme/colors';

const formatDate = (date: string): string =>
  new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(date));

export function WorkoutStartScreen() {
  const { t } = useTranslation();
  const db = useDatabase();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);
  const activeSession = useActiveWorkoutStore((state) => state.session);
  const [recentWorkouts, setRecentWorkouts] = useState<WorkoutSession[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isStarting, setIsStarting] = useState(false);
  const [customDate, setCustomDate] = useState('');
  const [persistedSessionId, setPersistedSessionId] = useState<string | null>(() => getPersistedActiveSession());

  useEffect(() => {
    setPersistedSessionId(getPersistedActiveSession());
  }, [activeSession?.id]);

  useEffect(() => {
    if (!db) {
      return;
    }

    let mounted = true;
    setIsLoading(true);
    getRecentWorkouts(db, 3)
      .then((workouts) => {
        if (mounted) {
          setRecentWorkouts(workouts);
        }
      })
      .finally(() => {
        if (mounted) {
          setIsLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [db]);

  const handleStartWorkout = useCallback(async (date?: string) => {
    if (!db) {
      return;
    }

    setIsStarting(true);
    try {
      await startWorkout(db, date);
      const sessionId = useActiveWorkoutStore.getState().session?.id ?? activeSession?.id;
      if (sessionId) {
        router.push(`/workout/${sessionId}` as Href);
      }
    } finally {
      setIsStarting(false);
    }
  }, [activeSession?.id, db, router, startWorkout]);

  const handleStartPastWorkout = () => {
    if (!customDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
      showAlert(t('common.invalidDate'), t('common.invalidDateFormat'));
      return;
    }
    void handleStartWorkout(customDate);
  };

  const handleDeleteWorkout = useCallback(async (session: WorkoutSession) => {
    if (!db) return;
    confirmAction(
      t('common.deleteWorkout'),
      t('common.deleteWorkoutConfirm', { date: session.date }),
      async () => {
        await deleteWorkoutSession(db, session.id);
        setRecentWorkouts((prev) => prev.filter((w) => w.id !== session.id));
      },
    );
  }, [db, t]);

  const handleAbandonSession = useCallback(() => {
    if (!db || !persistedSessionId) {
      return;
    }

    confirmAction(
      t('workout.abandonSession'),
      t('workout.abandonSessionConfirm'),
      async () => {
        await deleteWorkoutSession(db, persistedSessionId);
        clearPersistedActiveSession();
        setPersistedSessionId(null);
      },
    );
  }, [db, persistedSessionId, t]);

  const webDateInputStyle = useMemo(
    () => ({
      ...typography.body,
      color: theme.textPrimary,
      backgroundColor: theme.surface,
      borderRadius: radius.md,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      width: '100%',
      boxSizing: 'border-box',
    }) as Record<string, unknown>,
    [theme],
  );

  const lastWorkout = recentWorkouts[0];

  return (
    <ScreenTransition variant="push">
      <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.safeArea, { backgroundColor: theme.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.hero, { paddingTop: insets.top }]}>
          <Text style={[styles.eyebrow, { color: theme.textSecondary }]}>{t('workout.trainingDeck')}</Text>
          <Text style={[styles.title, { color: theme.textPrimary }]}>{t('workout.readyToLift')}</Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>{t('workout.startFastResumeClean')}</Text>
        </View>

        {persistedSessionId && (
          <Card variant="coach" style={styles.resumeCard}>
            <View style={styles.cardTopRow}>
              <View style={[styles.liveDot, { backgroundColor: theme.success }]} />
              <Text style={[styles.resumeEyebrow, { color: theme.coach }]}>{t('workout.sessionInProgress')}</Text>
            </View>
            <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>{t('workout.pickUpWhereLeftOff')}</Text>
            <Text style={[styles.lastWorkout, { color: theme.textSecondary }]}>{t('workout.unfinishedWorkout')}</Text>
            <View style={styles.resumeActions}>
              <View style={styles.resumePrimary}>
                <Button
                  title={t('workout.resumeWorkout')}
                  onPress={() => router.push(`/workout/${persistedSessionId}` as Href)}
                  fullWidth
                />
              </View>
              <Button
                title={t('workout.abandonSession')}
                variant="dangerSoft"
                size="md"
                onPress={handleAbandonSession}
              />
            </View>
          </Card>
        )}

        <Card variant="elevated" style={styles.startCard}>
          <View style={styles.cardTopRow}>
            <Text style={[styles.cardKicker, { color: theme.textSecondary }]}>{t('common.today')}</Text>
            <Text
              style={[
                styles.statusPill,
                { color: theme.recovery, backgroundColor: theme.successSoft },
              ]}
            >
              {t('common.offlineReady')}
            </Text>
          </View>
          <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>{t('home.startTodaysWorkout')}</Text>
          {isLoading ? (
            <ActivityIndicator color={theme.primary} style={styles.loader} />
          ) : lastWorkout ? (
            <Text style={[styles.lastWorkout, { color: theme.textSecondary }]}>
              {t('home.lastLoggedSession', { date: formatDate(lastWorkout.date) })}
            </Text>
          ) : (
            <Text style={[styles.lastWorkout, { color: theme.textSecondary }]}>{t('home.noWorkoutsRecorded')}</Text>
          )}
          <Button title={t('workout.startTodaysWorkout')} onPress={() => void handleStartWorkout()} loading={isStarting} disabled={!db} fullWidth />
        </Card>

        <Card variant="tonal" style={styles.startCard}>
          <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>{t('workout.logPastWorkout')}</Text>
          <Text style={[styles.lastWorkout, { color: theme.textSecondary }]}>{t('workout.backfillTraining')}</Text>
          {Platform.OS === 'web' ? (
            React.createElement('input', {
              type: 'date',
              value: customDate,
              onChange: (e: any) => setCustomDate(e.target.value),
              placeholder: t('settingsExtras.yyyyMMDD'),
              'aria-label': t('workout.pastWorkoutDate'),
              style: webDateInputStyle,
            })
          ) : (
            <TextInput
              style={[
                styles.dateInput,
                { color: theme.textPrimary, backgroundColor: theme.surface, borderColor: theme.borderLight },
              ]}
              value={customDate}
              onChangeText={setCustomDate}
              placeholder={t('settingsExtras.yyyyMMDD')}
              placeholderTextColor={theme.textTertiary}
              accessibilityLabel={t('workout.pastWorkoutDate')}
            />
          )}
          <Button title={t('workout.startPastWorkout')} onPress={handleStartPastWorkout} variant="secondary" disabled={!db || !customDate} />
        </Card>

        {recentWorkouts.length > 1 && (
          <View>
            <SectionHeader title={t('workout.recent')} subtitle={t('workout.completedSessions')} />
            {recentWorkouts.slice(1).map((workout) => (
              <Card key={workout.id} variant="outlined" style={styles.recentCard}>
                <View style={styles.recentRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.recentDate, { color: theme.textPrimary }]}>{formatDate(workout.date)}</Text>
                    <Text style={[styles.recentMeta, { color: theme.textSecondary }]}>
                      {t('workout.completionSummary', {
                        percent: Math.round((workout.completionRate ?? 0) * 100),
                        volume: Math.round(workout.totalVolume ?? 0).toLocaleString(),
                      })}
                    </Text>
                  </View>
                  <Button title={t('common.delete')} size="sm" variant="dangerSoft" onPress={() => void handleDeleteWorkout(workout)} />
                </View>
              </Card>
            ))}
          </View>
        )}
      </ScrollView>
      </SafeAreaView>
    </ScreenTransition>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset, gap: spacing.lg },
  hero: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
  eyebrow: { ...typography.overline },
  title: { ...typography.largeTitle, marginTop: spacing.sm, maxWidth: 320 },
  subtitle: { ...typography.body, marginTop: spacing.sm, lineHeight: 22 },
  startCard: { gap: spacing.md, borderRadius: radius.xl },
  resumeCard: { gap: spacing.md, borderRadius: radius.xl },
  resumeActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  resumePrimary: { flex: 1 },
  cardTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  cardKicker: { ...typography.overline },
  statusPill: { ...typography.caption, fontWeight: '800', borderRadius: radius.full, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, overflow: 'hidden' },
  resumeEyebrow: { ...typography.overline },
  liveDot: { width: 10, height: 10, borderRadius: 5, marginRight: spacing.xs },
  cardTitle: { ...typography.title3 },
  lastWorkout: { ...typography.callout },
  loader: { alignSelf: 'flex-start' },
  recentCard: { marginBottom: spacing.sm },
  recentRow: { flexDirection: 'row', alignItems: 'center' },
  recentDate: { ...typography.headline },
  recentMeta: { ...typography.footnote, marginTop: spacing.xs },
  dateInput: {
    ...typography.body,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
  },
});
