import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Button } from '@/src/components/ui/Button';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { WorkoutDetailScreen } from '@/src/features/workout/WorkoutDetailScreen';
import { WorkoutRecordingScreen } from '@/src/features/workout/WorkoutRecordingScreen';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export default function WorkoutSessionScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string | string[] }>();
  const resolvedSessionId = Array.isArray(sessionId) ? sessionId[0] : sessionId;
  const db = useDatabase();
  const loadWorkout = useActiveWorkoutStore((state) => state.loadWorkout);
  const session = useActiveWorkoutStore((state) => state.session);
  const isActive = useActiveWorkoutStore((state) => state.isActive);
  const startTimerFrom = useTimerStore((state) => state.startFrom);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const { t } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  useFocusEffect(useCallback(() => {
    if (!db) {
      return;
    }

    if (!resolvedSessionId) {
      setIsLoading(false);
      return;
    }

    let mounted = true;
    const seq = ++requestSeqRef.current;
    setIsLoading(true);
    setLoadError(null);

    loadWorkout(db, resolvedSessionId, () => mounted && requestSeqRef.current === seq)
      .then(() => {
        const loaded = useActiveWorkoutStore.getState().session;
        if (
          mounted &&
          requestSeqRef.current === seq &&
          loaded &&
          !loaded.endedAt &&
          loaded.id === resolvedSessionId
        ) {
          startTimerFrom(loaded.startedAt);
          useTimerStore.getState().hydrateRest();
        }
      })
      .catch((err) => {
        console.error('[WorkoutSessionScreen] loadWorkout failed:', err);
        if (mounted && requestSeqRef.current === seq) {
          setLoadError(err instanceof Error ? err.message : t('route.workoutNotFound'));
        }
      })
      .finally(() => {
        if (mounted && requestSeqRef.current === seq) {
          setIsLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [db, loadWorkout, resolvedSessionId, startTimerFrom, t]));

  useEffect(() => () => {
    if (!db) return;
    const state = useActiveWorkoutStore.getState();
    if (!state.isActive || Boolean(state.session?.endedAt)) {
      void state.hydrateActiveWorkout(db).catch(() => undefined);
    }
  }, [db]);

  if (isLoading || !db) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.centered}>
        <ActivityIndicator color={theme.primary} />
        <Text style={styles.loadingText}>{t('route.loadingWorkout')}</Text>
      </SafeAreaView>
    );
  }

  if (loadError || !session || session.id !== resolvedSessionId) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.centered}>
        <Text style={styles.loadingText}>{loadError || t('route.workoutNotFound')}</Text>
        <View style={styles.errorAction}>
          <Button
            onPress={() => router.replace('/')}
            title={t('route.goToHome')}
          />
        </View>
      </SafeAreaView>
    );
  }

  if (!isActive) {
    return <WorkoutDetailScreen />;
  }

  return <WorkoutRecordingScreen />;
}

function createStyles(theme: ColorPalette) {
  return StyleSheet.create({
    centered: { alignItems: 'center', backgroundColor: theme.background, flex: 1, justifyContent: 'center', padding: spacing.lg },
    errorAction: { marginTop: spacing.lg },
    loadingText: { ...typography.callout, color: theme.textSecondary, marginTop: spacing.md, textAlign: 'center' },
  });
}
