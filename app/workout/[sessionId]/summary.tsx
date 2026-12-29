import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Button } from '@/src/components/ui/Button';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import { WorkoutSummaryScreen as WorkoutSummaryFeatureScreen } from '@/src/features/workout/WorkoutSummaryScreen';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export default function WorkoutSummaryScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string | string[] }>();
  const resolvedSessionId = Array.isArray(sessionId) ? sessionId[0] : sessionId;
  const db = useDatabase();
  const loadWorkout = useActiveWorkoutStore((state) => state.loadWorkout);
  const session = useActiveWorkoutStore((state) => state.session);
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
      requestSeqRef.current += 1;
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    let mounted = true;
    const seq = ++requestSeqRef.current;
    setIsLoading(true);
    setLoadError(null);

    loadWorkout(db, resolvedSessionId, () => mounted && requestSeqRef.current === seq)
      .catch((err) => {
        console.error('[WorkoutSummaryScreen] loadWorkout failed:', err);
        if (mounted && requestSeqRef.current === seq) {
          setLoadError(err instanceof Error ? err.message : t('route.summaryNotFound'));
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
  }, [db, loadWorkout, resolvedSessionId, t]));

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
        <Text style={styles.loadingText}>{t('route.loadingSummary')}</Text>
      </SafeAreaView>
    );
  }

  if (loadError || !session || session.id !== resolvedSessionId) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.centered}>
        <Text style={styles.loadingText}>{loadError || t('route.summaryNotFound')}</Text>
        <View style={styles.errorAction}>
          <Button
            onPress={() => router.replace('/')}
            title={t('route.goToHome')}
          />
        </View>
      </SafeAreaView>
    );
  }

  return <WorkoutSummaryFeatureScreen />;
}

function createStyles(theme: ColorPalette) {
  return StyleSheet.create({
    centered: { alignItems: 'center', backgroundColor: theme.background, flex: 1, justifyContent: 'center', padding: spacing.lg },
    errorAction: { marginTop: spacing.lg },
    loadingText: { ...typography.callout, color: theme.textSecondary, marginTop: spacing.md, textAlign: 'center' },
  });
}
