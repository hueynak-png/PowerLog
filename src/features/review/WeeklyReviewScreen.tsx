import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, type Href } from 'expo-router';

import { Button, Card, GeminiBackdrop, SafeAreaView, ScreenTransition, SectionHeader } from '@/src/components/ui';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import {
  getAllWeeklyReviews,
  getLatestBodyweight,
  getLatestWeeklyReview,
  getNutritionByDateRange,
  getProfile,
  saveWeeklyReview,
  deleteWeeklyReview,
} from '@/src/repositories';
import { getWorkoutsByDateRange } from '@/src/repositories/workoutRepository';
import { getBodyweightByDateRange } from '@/src/repositories/analyticsRepository';
import { getAllExercises, getWorkoutExercises, getWorkoutSets } from '@/src/repositories';
import { isAIConfigured, requestWeeklyReview, type WeeklyReviewResponse } from '@/src/services/aiService';
import type { NutritionEntry, Profile, WeeklyReview } from '@/src/domain/types';
import { getStatusTagLabel, resolveNutritionTargets } from '@/src/lib/nutrition';
import { WeeklyNutritionSummaryCard } from '@/src/features/review/components/WeeklyNutritionSummaryCard';
import { spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

interface Props {
  initialPeriod?: { start: string; end: string };
}

const SUGGESTION_TYPE_LABELS_ZH: Record<string, string> = {
  main_lift: '主项',
  accessory: '辅助',
  recovery: '恢复',
  nutrition: '营养',
  volume: '容量',
  intensity: '强度',
  fatigue: '疲劳',
  technique: '技术',
  deload: '减载',
  progression: '进阶',
};

const SUGGESTION_TYPE_LABELS_EN: Record<string, string> = {
  main_lift: 'Main Lift',
  accessory: 'Accessory',
  recovery: 'Recovery',
  nutrition: 'Nutrition',
  volume: 'Volume',
  intensity: 'Intensity',
  fatigue: 'Fatigue',
  technique: 'Technique',
  deload: 'Deload',
  progression: 'Progression',
};

function formatSuggestionType(type: string, isZh: boolean): string {
  const key = type.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (isZh) {
    return SUGGESTION_TYPE_LABELS_ZH[key] ?? type;
  }
  return SUGGESTION_TYPE_LABELS_EN[key] ?? type.replace(/_/g, ' ');
}

function resolveLatestBodyweightValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value && typeof value === 'object' && 'bodyweight' in value) {
    const candidate = (value as { bodyweight?: unknown }).bodyweight;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return null;
}

function formatPeriodRange(start: string, end: string): string {
  const parseDate = (value: string) => {
    const parts = value.split('-');
    if (parts.length !== 3) return null;
    const [y, m, d] = parts;
    if (!y || !m || !d) return null;
    return { y, m, d };
  };
  const s = parseDate(start);
  const e = parseDate(end);
  if (!s || !e) return `${start} → ${end}`;

  const currentYear = String(new Date().getFullYear());

  if (s.y === e.y && s.y === currentYear) {
    return `${s.m}-${s.d} → ${e.m}-${e.d}`;
  }
  if (s.y !== e.y) {
    return `${s.y.slice(-2)}/${s.m}/${s.d} → ${e.y.slice(-2)}/${e.m}/${e.d}`;
  }
  return `${s.y.slice(-2)}/${s.m}/${s.d} → ${e.m}/${e.d}`;
}

export function WeeklyReviewScreen({ initialPeriod }: Props) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language?.startsWith('zh') ?? true;
  const router = useRouter();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [isLoading, setIsLoading] = useState(false);
  const [review, setReview] = useState<WeeklyReviewResponse['data'] | null>(null);
  const [period, setPeriod] = useState<{ start: string; end: string } | null>(null);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [savedReviews, setSavedReviews] = useState<WeeklyReview[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null);
  const [periodNutrition, setPeriodNutrition] = useState<NutritionEntry[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [latestBodyweightKg, setLatestBodyweightKg] = useState<number | null>(null);

  const getDefaultPeriod = (): { start: string; end: string } => {
    const now = new Date();
    const end = now.toISOString().slice(0, 10);
    const startDate = new Date(now);
    startDate.setDate(now.getDate() - 6);
    return { start: startDate.toISOString().slice(0, 10), end };
  };

  const activePeriod = initialPeriod || period || getDefaultPeriod();
  const showEmptyState = !showHistory && !review && !isLoading;

  // Load saved reviews list
  useEffect(() => {
    if (!db) return;
    getAllWeeklyReviews(db).then(setSavedReviews);
  }, [db]);

  // Load latest review on mount (only when no initialPeriod)
  useEffect(() => {
    if (!db || initialPeriod) return;
    let mounted = true;
    getLatestWeeklyReview(db).then((saved) => {
      if (!mounted || !saved) return;
      try {
        setReview(JSON.parse(saved.reviewJson) as WeeklyReviewResponse['data']);
        setPeriod({ start: saved.periodStart, end: saved.periodEnd });
        setGeneratedAt(saved.generatedAt);
      } catch {
        // Skip malformed review
      }
    });
    return () => { mounted = false; };
  }, [db, initialPeriod]);

  // Load nutrition data for the active period (best-effort, independent of review loading)
  useEffect(() => {
    if (!db) return;
    let mounted = true;
    Promise.all([
      getNutritionByDateRange(db, activePeriod.start, activePeriod.end).catch(() => [] as NutritionEntry[]),
      getProfile(db).catch(() => null),
      getLatestBodyweight(db).catch(() => null),
    ])
      .then(([nutritionEntries, profileData, bodyweightValue]) => {
        if (!mounted) return;
        setPeriodNutrition(nutritionEntries);
        setProfile(profileData);
        setLatestBodyweightKg(resolveLatestBodyweightValue(bodyweightValue));
      })
      .catch(() => {
        // Nutrition summary is best-effort; never block review history loading
      });
    return () => { mounted = false; };
  }, [db, activePeriod.start, activePeriod.end]);

  const handleGenerateReview = useCallback(async () => {
    if (!db) return;
    if (!isAIConfigured()) {
      showAlert(t('review.aiNotConfigured'), t('common.aiNotConfiguredSetup'));
      return;
    }

    setIsLoading(true);
    try {
      const periodStart = activePeriod.start;
      const periodEnd = activePeriod.end;

      const workouts = await getWorkoutsByDateRange(db, periodStart, periodEnd);

      if (workouts.length === 0) {
        showAlert(t('review.noData'), t('reviewExtras.noWorkoutsInRange'));
        setIsLoading(false);
        return;
      }

      const allExercises = await getAllExercises(db);
      const exerciseById = new Map(allExercises.map((item) => [item.id, item]));

      const sessions = await Promise.all(workouts.map(async (w) => {
        const exercises = await getWorkoutExercises(db, w.id);
        const mainLifts: Array<{ nameEn: string; nameZh: string; topWeight: number; topReps: number; avgRpe: number }> = [];

        for (const ex of exercises) {
          const sets = await getWorkoutSets(db, ex.id);
          const completed = sets.filter((s) => s.completed && !s.isWarmup && s.actualWeight && s.actualReps);
          if (completed.length === 0) continue;
          const topSet = completed.reduce((a, b) => ((a.actualWeight ?? 0) > (b.actualWeight ?? 0) ? a : b));
          const rpeSets = completed.filter((s) => typeof s.actualRpe === 'number' && s.actualRpe > 0);
          const avgRpe =
            rpeSets.length > 0
              ? rpeSets.reduce((sum, s) => sum + (s.actualRpe ?? 0), 0) / rpeSets.length
              : 0;
          const exerciseMeta = exerciseById.get(ex.exerciseId);
          mainLifts.push({
            nameEn: exerciseMeta?.nameEn ?? ex.exerciseId,
            nameZh: exerciseMeta?.nameZh || exerciseMeta?.nameEn || ex.exerciseId,
            topWeight: topSet.actualWeight ?? 0,
            topReps: topSet.actualReps ?? 0,
            avgRpe: Math.round(avgRpe * 10) / 10,
          });
        }

        const rawCompletion = w.completionRate ?? 0;
        return {
          date: w.date,
          durationSeconds: w.durationSeconds ?? 0,
          totalVolume: w.totalVolume ?? 0,
          completionRate: rawCompletion > 1 ? rawCompletion / 100 : rawCompletion,
          mainLifts,
        };
      }));

      const [bw, nutritionRows] = await Promise.all([
        getBodyweightByDateRange(db, periodStart, periodEnd),
        getNutritionByDateRange(db, periodStart, periodEnd).catch(() => [] as NutritionEntry[]),
      ]);
      const bodyweightEntries = bw.map((e) => ({ date: e.date, bodyweight: e.bodyweight }));

      const fallbackBodyweight = bodyweightEntries[bodyweightEntries.length - 1]?.bodyweight ?? null;
      const targets = resolveNutritionTargets(
        profile,
        latestBodyweightKg ?? fallbackBodyweight,
      );

      const res = await requestWeeklyReview({
        sessions,
        bodyweightEntries,
        nutritionTargets: {
          proteinTarget: targets.proteinTarget,
          calorieTarget: targets.calorieTarget,
        },
        ...(nutritionRows.length > 0
          ? {
              nutritionEntries: nutritionRows.map((entry) => ({
                date: entry.date,
                totalCalories: entry.totalCalories,
                totalProtein: entry.totalProtein,
                totalCarbs: entry.totalCarbs,
                totalFat: entry.totalFat,
                statusTags: entry.statusTags.map((tag) => getStatusTagLabel(tag, isZh)),
              })),
            }
          : {}),
      });
      setPeriodNutrition(nutritionRows);
      setReview(res.data);
      setPeriod({ start: periodStart, end: periodEnd });
      const saved = await saveWeeklyReview(db, {
        periodStart,
        periodEnd,
        status: 'generated',
        reviewJson: JSON.stringify(res.data),
      });
      setGeneratedAt(saved.generatedAt);
      setViewingHistoryId(null);
      // Refresh history list
      getAllWeeklyReviews(db).then(setSavedReviews);
    } catch (err) {
      showAlert(t('common.error'), err instanceof Error ? err.message : t('reviewExtras.failedToGenerate'));
    } finally {
      setIsLoading(false);
    }
  }, [db, activePeriod, t, profile, latestBodyweightKg, isZh]);

  const handleViewHistoryReview = useCallback(async (id: string) => {
    if (!db) return;
    const saved = await getLatestWeeklyReview(db); // We use this via DB for the specific id
    // Need to get by id
    const all = await getAllWeeklyReviews(db);
    const found = all.find((r) => r.id === id);
    if (!found) return;
    try {
      const data = JSON.parse(found.reviewJson) as WeeklyReviewResponse['data'];
      setReview(data);
      setPeriod({ start: found.periodStart, end: found.periodEnd });
      setGeneratedAt(found.generatedAt);
      setViewingHistoryId(id);
      setShowHistory(false);
    } catch {
      // Skip malformed
    }
  }, [db]);

  const handleDeleteReview = useCallback(async (reviewItem: WeeklyReview) => {
    if (!db) return;
    const periodLabel = `${reviewItem.periodStart} → ${reviewItem.periodEnd}`;
    confirmAction(
      t('review.deleteReport'),
      t('review.deleteReportConfirm', { period: periodLabel }),
      async () => {
        await deleteWeeklyReview(db, reviewItem.id);
        const updated = savedReviews.filter((r) => r.id !== reviewItem.id);
        setSavedReviews(updated);
        // If deleting the currently-viewed review, clear it and load latest
        if (viewingHistoryId === reviewItem.id || (!viewingHistoryId && review && period?.start === reviewItem.periodStart)) {
          const latest = updated.length > 0 ? updated[0] : null;
          if (latest) {
            try {
              setReview(JSON.parse(latest.reviewJson) as WeeklyReviewResponse['data']);
              setPeriod({ start: latest.periodStart, end: latest.periodEnd });
              setGeneratedAt(latest.generatedAt);
            } catch {
              setReview(null);
              setPeriod(null);
              setGeneratedAt(null);
            }
          } else {
            setReview(null);
            setPeriod(null);
            setGeneratedAt(null);
          }
          setViewingHistoryId(null);
        }
      },
    );
  }, [db, savedReviews, viewingHistoryId, review, period, t]);

  const handleBackToLatest = useCallback(async () => {
    if (!db) return;
    const latest = await getLatestWeeklyReview(db);
    if (latest) {
      try {
        setReview(JSON.parse(latest.reviewJson) as WeeklyReviewResponse['data']);
        setPeriod({ start: latest.periodStart, end: latest.periodEnd });
        setGeneratedAt(latest.generatedAt);
      } catch {
        setReview(null);
        setPeriod(null);
        setGeneratedAt(null);
      }
    } else {
      setReview(null);
      setPeriod(null);
      setGeneratedAt(null);
    }
    setViewingHistoryId(null);
  }, [db]);

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="push">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
      <View style={[styles.navBar, { paddingTop: insets.top }]}>
        <Pressable
          style={styles.backButton}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as Href))}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
        >
          <Text style={styles.backButtonText}>‹ {t('common.back')}</Text>
        </Pressable>
        <Text style={styles.navTitle} numberOfLines={1}>
          {t('home.weeklyReview')}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View>
          <Text style={styles.title}>{t('review.weeklyReview')}</Text>
          <Text style={styles.subtitle}>
            {period ? t('reviewExtras.aiAnalysisPeriod', { start: period.start, end: period.end }) : t('reviewExtras.aiPoweredAnalysis')}
          </Text>
          {generatedAt ? <Text style={styles.generatedText}>{t('reviewExtras.savedReview')} {new Date(generatedAt).toLocaleString()}</Text> : null}
        </View>

        {/* Weekly nutrition & protein adherence summary */}
        <View style={styles.nutritionSummaryCard}>
          <WeeklyNutritionSummaryCard
            entries={periodNutrition}
            profile={profile}
            latestBodyweightKg={latestBodyweightKg}
            totalDays={7}
            isZh={isZh}
          />
        </View>

        {/* Back to Latest button when viewing historical report */}
        {viewingHistoryId && (
          <Button title={t('review.backToLatest')} onPress={handleBackToLatest} variant="secondary" size="sm" />
        )}

        {/* Empty state when no review exists for the current period */}
        {showEmptyState && (
          <Card variant="outlined" style={styles.card}>
            <Text style={styles.emptyStateTitle}>
              {t('review.noReviewYetTitle', { defaultValue: '暂无周报' })}
            </Text>
            <Text style={styles.emptyText}>
              {t('reviewExtras.noReviewGeneratedYet', {
                defaultValue: `还没有为 ${activePeriod.start} → ${activePeriod.end} 生成周报。生成 AI 周报，或先从日历选择日期范围。`,
                start: activePeriod.start,
                end: activePeriod.end,
              })}
            </Text>
            <View style={styles.emptyStateActions}>
              <Button
                title={t('review.generateReview', { defaultValue: t('review.generateWeeklyReview') })}
                onPress={handleGenerateReview}
                size="md"
                disabled={!db}
              />
              <Button
                title={t('review.selectFromCalendar')}
                onPress={() => router.push('/(tabs)/calendar' as Href)}
                variant="secondary"
                size="md"
              />
            </View>
          </Card>
        )}

        {/* Generate button when no review loaded or in custom period mode */}
        {!showEmptyState && (!review || initialPeriod) && !isLoading && (
          <Button
            title={initialPeriod ? t('review.generateReviewForPeriod', { start: activePeriod.start, end: activePeriod.end }) : t('review.generateWeeklyReview')}
            onPress={handleGenerateReview}
            disabled={!db}
          />
        )}

        {/* Select from Calendar button */}
        {!showEmptyState && !isLoading && (
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title={t('review.selectFromCalendar')}
              onPress={() => router.push('/(tabs)/calendar' as Href)}
              variant="secondary"
              size="md"
            />
          </View>
        )}

        {isLoading && (
          <Card style={styles.card}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('review.analyzing')}</Text>
          </Card>
        )}

        {review && (
          <>
            <SectionHeader title={t('review.summary')} />
            <Card style={styles.card}>
              <Text style={styles.bodyText}>{review.weekSummary}</Text>
            </Card>

            <SectionHeader title={t('review.liftAnalysis')} />
            {review.liftAnalysis.map((lift) => (
              <Card key={lift.lift} style={styles.card}>
                <View style={styles.liftRow}>
                  <Text style={styles.liftName}>{lift.lift}</Text>
                  <Text style={[styles.trend, lift.trend === 'up' && styles.trendUp, lift.trend === 'down' && styles.trendDown]}>
                    {lift.trend === 'up' ? '↑' : lift.trend === 'down' ? '↓' : '→'}
                  </Text>
                </View>
                <Text style={styles.bodyText}>{lift.assessment}</Text>
              </Card>
            ))}

            {review.fatigueSigns.length > 0 && (
              <>
                <SectionHeader title={t('reviewExtras.fatigueSigns')} />
                <Card style={styles.card}>
                  {review.fatigueSigns.map((s, i) => <Text key={i} style={styles.bullet}>• {s}</Text>)}
                </Card>
              </>
            )}

            <SectionHeader title={t('review.suggestions')} />
            <Card style={styles.card}>
              {review.suggestions.map((s, i) => (
                <View key={i} style={styles.suggestionRow}>
                  <Text style={styles.suggestionType}>{formatSuggestionType(s.type, isZh)}</Text>
                  <Text style={styles.bodyText}>{s.content}</Text>
                </View>
              ))}
            </Card>

            <SectionHeader title={t('review.deload')} />
            <Card style={styles.card}>
              <Text style={[styles.deloadStatus, review.deloadRecommendation.needed && styles.deloadNeeded]}>
                {review.deloadRecommendation.needed ? t('review.deloadRecommended') : t('review.noDeloadNeeded')}
              </Text>
              <Text style={styles.bodyText}>{review.deloadRecommendation.reasoning}</Text>
            </Card>

            <SectionHeader title={t('review.nextWeekFocus')} />
            <Card style={styles.card}>
              <Text style={styles.bodyText}>{review.nextWeekFocus}</Text>
            </Card>

            <Button title={t('review.generateNewReview')} onPress={handleGenerateReview} variant="secondary" />
          </>
        )}

        {/* Report History Section */}
        <View style={{ marginTop: spacing.xl }}>
          <View style={styles.segmentRow}>
            <Pressable
              style={[styles.segment, !showHistory && styles.segmentActive]}
              onPress={() => setShowHistory(false)}
            >
              <Text style={[styles.segmentText, !showHistory && styles.segmentTextActive]}>
                {t('review.weeklyReview')}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.segment, showHistory && styles.segmentActive]}
              onPress={() => setShowHistory(true)}
            >
              <Text style={[styles.segmentText, showHistory && styles.segmentTextActive]}>
                {t('review.reportHistory')}
              </Text>
            </Pressable>
          </View>

          {showHistory && (
            <View style={{ marginTop: spacing.md }}>
              {savedReviews.length === 0 ? (
                <Card variant="tonal" style={styles.card}>
                  <Text style={styles.emptyText}>{t('review.noSavedReports')}</Text>
                </Card>
              ) : (
                savedReviews.map((item) => (
                  <Card key={item.id} variant="outlined" style={styles.historyCard}>
                    <View style={styles.historyRow}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          style={styles.historyPeriod}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.82}
                        >
                          {formatPeriodRange(item.periodStart, item.periodEnd)}
                        </Text>
                        <Text style={styles.historyDate} numberOfLines={1}>{formatDate(item.generatedAt)}</Text>
                      </View>
                      <View style={styles.historyActions}>
                        <Button
                          title={t('review.viewReport')}
                          size="sm"
                          variant="secondary"
                          onPress={() => handleViewHistoryReview(item.id)}
                        />
                        <Button
                          title={t('review.deleteReport')}
                          size="sm"
                          variant="dangerSoft"
                          onPress={() => handleDeleteReview(item)}
                        />
                      </View>
                    </View>
                  </Card>
                ))
              )}
            </View>
          )}
        </View>
      </ScrollView>
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

function createStyles(theme: ReturnType<typeof useThemeColors>) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    navBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.sm,
      paddingBottom: spacing.sm,
      backgroundColor: 'transparent',
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
    },
    backButton: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
    },
    backButtonText: {
      ...typography.body,
      color: theme.primary,
      fontWeight: '600',
    },
    navTitle: {
      flex: 1,
      ...typography.headline,
      color: theme.textPrimary,
      textAlign: 'center',
      paddingRight: spacing.lg,
    },
    content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset },
    title: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.xs, marginBottom: spacing.lg },
    generatedText: { ...typography.footnote, color: theme.textTertiary, marginBottom: spacing.md },
    nutritionSummaryCard: { marginBottom: spacing.md },
    card: { marginBottom: spacing.md },
    loadingText: { ...typography.callout, color: theme.textSecondary, textAlign: 'center', marginTop: spacing.sm },
    bodyText: { ...typography.callout, color: theme.textPrimary, lineHeight: 20 },
    liftRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs },
    liftName: { ...typography.headline, color: theme.textPrimary },
    trend: { ...typography.title2, color: theme.textSecondary },
    trendUp: { color: theme.success },
    trendDown: { color: theme.danger },
    bullet: { ...typography.callout, color: theme.textPrimary, lineHeight: 22 },
    suggestionRow: { marginBottom: spacing.sm, borderBottomWidth: 1, borderBottomColor: theme.borderLight, paddingBottom: spacing.sm },
    suggestionType: { ...typography.caption, color: theme.primary, fontWeight: '700', textTransform: 'uppercase', marginBottom: 2 },
    deloadStatus: { ...typography.headline, color: theme.success, marginBottom: spacing.xs },
    deloadNeeded: { color: theme.warning },
    emptyStateTitle: { ...typography.headline, color: theme.textPrimary, marginBottom: spacing.xs },
    emptyStateActions: { marginTop: spacing.md, gap: spacing.sm },
    // History section styles
    segmentRow: { flexDirection: 'row', backgroundColor: theme.surfaceSecondary, borderRadius: 10, padding: 3 },
    segment: { flex: 1, paddingVertical: spacing.sm, alignItems: 'center', borderRadius: 8 },
    segmentActive: { backgroundColor: theme.primary },
    segmentText: { ...typography.footnote, color: theme.textSecondary, fontWeight: '600' },
    segmentTextActive: { color: theme.primaryText },
    emptyText: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
    historyCard: { marginBottom: spacing.sm },
    historyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    historyPeriod: { ...typography.headline, color: theme.textPrimary },
    historyDate: { ...typography.footnote, color: theme.textTertiary, marginTop: 2 },
    historyActions: { flexDirection: 'row', gap: spacing.xs },
  });
}
