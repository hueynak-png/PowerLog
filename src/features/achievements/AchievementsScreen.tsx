import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import {
  Button,
  Card,
  GeminiBackdrop,
  SafeAreaView,
  SectionHeader,
} from '@/src/components/ui';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import {
  AchievementMedalArt,
  MedalShowcaseModal,
  getMedalDesignSpec,
} from '@/src/components/achievements';
import { NavIcon } from '@/src/components/ui/NavIcons';
import {
  ScreenTransition,
  SegmentedSlider,
} from '@/src/components/ui/MotionPrimitives';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { getAthleteSex } from '@/src/lib/strengthScore';
import {
  ACHIEVEMENT_GROUP_ORDER,
  ACHIEVEMENT_GROUP_TITLE_KEYS,
  loadAchievementLocalState,
  markAchievementsSeen,
  prunePinnedAchievements,
  togglePinnedAchievement,
  type AchievementCategory,
  type AchievementEvaluationResult,
  type AchievementLocalState,
  type EvaluatedAchievement,
} from '@/src/lib/achievements';
import { getEvaluatedAchievements } from '@/src/repositories';
import {
  formatMilestoneDelta,
  formatMilestoneValue,
  formatTonnageCompact,
} from './formatters';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

type CategoryFilter = 'all' | AchievementCategory;
type StatusFilter = 'all' | 'unlocked' | 'inProgress';

type AchievementGroupKey = (typeof ACHIEVEMENT_GROUP_ORDER)[number];

interface GroupBucket {
  group: AchievementGroupKey;
  items: EvaluatedAchievement[];
}

const EMPTY_ACHIEVEMENTS: EvaluatedAchievement[] = [];
const MAX_FOCUS_TARGETS = 3;

export function AchievementsScreen() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const db = useDatabase();

  const lang = i18n?.resolvedLanguage ?? i18n?.language ?? 'en';
  const isZh = lang.toLowerCase().startsWith('zh');

  const [evaluation, setEvaluation] = useState<AchievementEvaluationResult | null>(null);
  const [localState, setLocalState] = useState<AchievementLocalState>(() =>
    loadAchievementLocalState()
  );
  const [isLoading, setIsLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedAchievementId, setSelectedAchievementId] = useState<string | null>(null);
  const [lifetimeStatsExpanded, setLifetimeStatsExpanded] = useState(false);

  // ---------------------------------------------------------------------------
  // Data loading + seen reconciliation (Scheme B: no unlock spam)
  // ---------------------------------------------------------------------------
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;

      const run = async () => {
        if (!db) {
          if (!cancelled) setIsLoading(false);
          return;
        }

        if (!cancelled) setIsLoading(true);

        try {
          const next = await getEvaluatedAchievements(db, {
            athleteSex: getAthleteSex(),
          });
          if (cancelled) return;

          setEvaluation(next);

          const baseline = loadAchievementLocalState();
          setLocalState(baseline);

          const unlockedIds = next.achievements
            .filter((item) => item.unlocked)
            .map((item) => item.definition.id);

          markAchievementsSeen(unlockedIds);
          const cleaned = prunePinnedAchievements(new Set(unlockedIds));
          if (!cancelled) {
            setLocalState(cleaned);
          }
        } catch {
          // Preserve the last known evaluation when the read fails.
        } finally {
          if (!cancelled) setIsLoading(false);
        }
      };

      void run();

      return () => {
        cancelled = true;
      };
    }, [db])
  );

  const handleTogglePin = useCallback((id: string) => {
    triggerHapticSelection();
    setLocalState(togglePinnedAchievement(id));
  }, []);

  const handleToggleLifetimeStats = useCallback(() => {
    triggerHapticSelection();
    setLifetimeStatsExpanded((prev) => !prev);
  }, []);

  // ---------------------------------------------------------------------------
  // Derived data
  // ---------------------------------------------------------------------------
  const achievements = evaluation?.achievements ?? EMPTY_ACHIEVEMENTS;
  const summary = evaluation?.summary ?? null;

  const selectedAchievement = useMemo(
    () =>
      achievements.find((a) => a.definition.id === selectedAchievementId) ?? null,
    [achievements, selectedAchievementId]
  );

  const pinnedIdsSet = useMemo(
    () => new Set(localState.pinnedIds),
    [localState.pinnedIds]
  );

  const lockedById = useMemo(() => {
    const map = new Map<string, EvaluatedAchievement>();
    for (const item of achievements) {
      if (!item.unlocked) {
        map.set(item.definition.id, item);
      }
    }
    return map;
  }, [achievements]);

  const pinnedLocked = useMemo(() => {
    const list: EvaluatedAchievement[] = [];
    for (const id of localState.pinnedIds) {
      const found = lockedById.get(id);
      if (found) list.push(found);
    }
    return list.slice(0, MAX_FOCUS_TARGETS);
  }, [localState.pinnedIds, lockedById]);

  const nextTargets = useMemo(() => {
    const combined: EvaluatedAchievement[] = [];
    const seen = new Set<string>();

    const push = (item: EvaluatedAchievement) => {
      if (combined.length >= MAX_FOCUS_TARGETS) return;
      const id = item.definition.id;
      if (seen.has(id)) return;
      seen.add(id);
      combined.push(item);
    };

    for (const item of pinnedLocked) {
      push(item);
    }

    for (const item of summary?.nextMilestones ?? []) {
      if (combined.length >= MAX_FOCUS_TARGETS) break;
      if (!item.unlocked) {
        push(item);
      }
    }

    return combined;
  }, [pinnedLocked, summary]);

  const hasLockedMilestones = useMemo(
    () => achievements.some((item) => !item.unlocked),
    [achievements]
  );

  const matchesStatus = useCallback(
    (item: EvaluatedAchievement) => {
      if (statusFilter === 'unlocked') return item.unlocked;
      if (statusFilter === 'inProgress') return !item.unlocked;
      return true;
    },
    [statusFilter]
  );

  const visibleGroups = useMemo<GroupBucket[]>(() => {
    const buckets: GroupBucket[] = [];

    for (const group of ACHIEVEMENT_GROUP_ORDER) {
      const items = achievements.filter(
        (item) =>
          item.definition.group === group &&
          (categoryFilter === 'all' || item.definition.category === categoryFilter) &&
          matchesStatus(item)
      );

      if (items.length > 0) {
        buckets.push({ group, items });
      }
    }

    return buckets;
  }, [achievements, categoryFilter, matchesStatus]);

  const allUnlocked = useMemo(
    () => achievements.length > 0 && achievements.every((item) => item.unlocked),
    [achievements]
  );

  const showActiveHeroTargets =
    summary !== null &&
    hasLockedMilestones &&
    nextTargets.length > 0 &&
    (summary.totalCompletedSessions > 0 || pinnedLocked.length > 0);

  const horizontalPadding = isDesktop
    ? spacing.xxl
    : isTablet
      ? spacing.xl
      : spacing.lg;

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------
  const renderPinButton = (
    item: EvaluatedAchievement,
    testID?: string
  ): React.ReactElement => {
    const isPinned = pinnedIdsSet.has(item.definition.id);
    return (
      <Pressable
        testID={testID}
        onPress={() => handleTogglePin(item.definition.id)}
        hitSlop={spacing.xs}
        accessibilityRole="button"
        accessibilityLabel={
          isPinned ? t('achievements.unpinAction') : t('achievements.pinAction')
        }
        accessibilityState={{ selected: isPinned }}
        style={({ pressed }) => [
          styles.pinButton,
          {
            backgroundColor: pressed ? theme.surfacePressed : 'transparent',
          },
        ]}
      >
        <NavIcon
          name="pin"
          size={16}
          focused={isPinned}
          color={isPinned ? theme.primary : theme.textTertiary}
        />
      </Pressable>
    );
  };

  const renderLifetimeStat = (
    label: string,
    value: string,
    caption?: string,
    columnIndex = 0
  ): React.ReactElement => (
    <View
      style={[
        isWideLayout ? styles.lifetimeCellWide : styles.lifetimeCellNarrow,
        isWideLayout &&
          columnIndex > 0 && {
            borderLeftWidth: StyleSheet.hairlineWidth,
            borderLeftColor: theme.divider,
            paddingLeft: spacing.lg,
          },
      ]}
    >
      <Text style={[styles.lifetimeLabel, { color: theme.textTertiary }]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.lifetimeValue, { color: theme.textPrimary }]} numberOfLines={1}>
        {value}
      </Text>
      {caption ? (
        <Text style={[styles.lifetimeCaption, { color: theme.textSecondary }]} numberOfLines={1}>
          {caption}
        </Text>
      ) : null}
    </View>
  );

  const renderMilestoneCell = (
    item: EvaluatedAchievement,
    extraStyle?: StyleProp<ViewStyle>
  ): React.ReactElement => {
    const unlocked = item.unlocked;
    const clampedProgress = Math.max(0, Math.min(1, item.progress));
    const progressWidth = `${Math.round(clampedProgress * 100)}%` as DimensionValue;
    const needsBodyweight = !unlocked && item.missingRequirement === 'bodyweight';

    return (
      <View key={item.definition.id} style={[styles.cell, extraStyle]}>
        <View style={styles.cellInner}>
          <Pressable
            style={({ pressed }) => [
              styles.cellTapArea,
              pressed && styles.pressed,
            ]}
            onPress={() => {
              triggerHapticSelection();
              setSelectedAchievementId(item.definition.id);
            }}
            testID={`milestone-item-${item.definition.id}`}
            accessibilityRole="button"
          >
            <AchievementMedalArt
              spec={getMedalDesignSpec(item.definition.id)}
              unlocked={unlocked}
              mode="flat"
              size={52}
              isDark={isDark}
              uidPrefix="grid"
            />

            <View style={styles.cellBody}>
              <View style={styles.itemTitleRow}>
                <Text
                  style={[
                    styles.itemTitle,
                    { color: unlocked ? theme.textPrimary : theme.textSecondary },
                  ]}
                >
                  {t(item.definition.titleKey)}
                </Text>
                {item.definition.tagKey ? (
                  <View
                    style={[
                      styles.tagBadge,
                      {
                        backgroundColor: unlocked ? theme.successSoft : theme.surfaceMuted,
                        borderColor: unlocked ? theme.successBorder : theme.borderLight,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.tagBadgeText,
                        { color: unlocked ? theme.success : theme.textSecondary },
                      ]}
                    >
                      {t(item.definition.tagKey)}
                    </Text>
                  </View>
                ) : null}
              </View>

              <Text style={[styles.itemDesc, { color: theme.textTertiary }]}>
                {t(item.definition.descriptionKey)}
              </Text>

              {!unlocked ? (
                <View style={[styles.progressTrack, { backgroundColor: theme.surfaceMuted }]}>
                  <View
                    style={[
                      styles.progressFill,
                      { backgroundColor: theme.primary, width: progressWidth },
                    ]}
                  />
                </View>
              ) : null}

              <View style={styles.itemMetaRow}>
                {unlocked ? (
                  <>
                    <Text
                      style={[styles.achievedText, { color: theme.success }]}
                      numberOfLines={1}
                    >
                      {`✓ ${t('achievements.achievedOn', { date: item.achievedDate ?? '—' })}`}
                    </Text>
                    <Text
                      style={[styles.metaValue, { color: theme.textSecondary }]}
                      numberOfLines={1}
                    >
                      {formatMilestoneValue(item.currentValue, item.definition.unit, t)}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text
                      style={[
                        needsBodyweight ? styles.needBodyweightText : styles.metaLeft,
                        { color: needsBodyweight ? theme.warning : theme.textSecondary },
                      ]}
                      numberOfLines={1}
                    >
                      {needsBodyweight
                        ? t('achievements.status.needBodyweight')
                        : `${formatMilestoneValue(item.currentValue, item.definition.unit, t)} / ${formatMilestoneValue(item.targetValue, item.definition.unit, t)}`}
                    </Text>
                    <Text
                      style={[styles.metaRight, { color: theme.textTertiary }]}
                      numberOfLines={1}
                    >
                      {t('achievements.remaining', {
                        delta: formatMilestoneDelta(
                          item.currentValue,
                          item.targetValue,
                          item.definition.unit,
                          t
                        ),
                      })}
                    </Text>
                  </>
                )}
              </View>
            </View>
          </Pressable>

          {!unlocked
            ? renderPinButton(item, `milestone-pin-${item.definition.id}`)
            : null}
        </View>
      </View>
    );
  };

  const renderGroupItems = (items: EvaluatedAchievement[]) => {
    if (!isWideLayout) {
      return items.map((item, index) =>
        renderMilestoneCell(
          item,
          index > 0
            ? {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: theme.divider,
              }
            : undefined
        )
      );
    }

    const rows: Array<{ left: EvaluatedAchievement; right: EvaluatedAchievement | null }> = [];
    let pending: { left: EvaluatedAchievement; right: EvaluatedAchievement | null } | null = null;

    for (const item of items) {
      if (pending === null) {
        pending = { left: item, right: null };
      } else {
        pending.right = item;
        rows.push(pending);
        pending = null;
      }
    }
    if (pending !== null) {
      rows.push(pending);
    }

    return rows.map((row, rowIndex) => (
      <View
        key={`row-${rowIndex}`}
        style={[
          styles.gridRow,
          rowIndex > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: theme.divider,
          },
        ]}
      >
        {renderMilestoneCell(row.left, [
          styles.cellGrid,
          {
            borderRightWidth: StyleSheet.hairlineWidth,
            borderRightColor: theme.divider,
          },
        ])}
        {row.right ? (
          renderMilestoneCell(row.right, [styles.cellGrid])
        ) : (
          <View style={styles.cellGrid} />
        )}
      </View>
    ));
  };

  const categoryOptions: Array<{ value: CategoryFilter; label: string }> = [
    { value: 'all', label: t('achievements.tabs.all') },
    { value: 'strength', label: t('achievements.tabs.strength') },
    { value: 'discipline', label: t('achievements.tabs.discipline') },
  ];

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('achievements.statusFilter.all') },
    { value: 'unlocked', label: t('achievements.statusFilter.unlocked') },
    { value: 'inProgress', label: t('achievements.statusFilter.inProgress') },
  ];

  const lifetimeToggleLabel = isZh ? '生涯累计统计' : 'Lifetime Stats';
  const lifetimeToggleHint = lifetimeStatsExpanded
    ? isZh
      ? '收起'
      : 'Hide'
    : isZh
      ? '展开'
      : 'Show';

  const hasActiveStreak = (summary?.currentWeeklyStreak ?? 0) > 0;
  const hasBestStreak = (summary?.bestWeeklyStreak ?? 0) > 0;
  const streakStatusLabel = hasActiveStreak
    ? isZh
      ? '节律保持中'
      : 'Active'
    : hasBestStreak
      ? isZh
        ? '待续接'
        : 'Paused'
      : isZh
        ? '待开启'
        : 'Not started';

  const streakGuidance = hasActiveStreak
    ? isZh
      ? '每周 ≥ 2 次有效训练维持连续周数'
      : '2+ sessions/wk keeps your streak alive'
    : hasBestStreak
      ? isZh
        ? '本周完成 2 次有效训练即可续接连胜'
        : 'Log 2 sessions this week to restart'
      : isZh
        ? '每周完成 2 次有效训练开启周节律'
        : 'Complete 2+ sessions/wk to start a streak';

  const chevronStyle: ViewStyle = {
    transform: [{ rotate: lifetimeStatsExpanded ? '180deg' : '0deg' }],
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  return (
    <GeminiBackdrop>
      <ScreenTransition variant="push">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
          <View
            style={[
              styles.navBar,
              { paddingTop: insets.top, borderBottomColor: theme.divider },
            ]}
          >
            <View
              style={[
                styles.navBarInner,
                { paddingHorizontal: horizontalPadding },
                isWideLayout && styles.navBarInnerWide,
              ]}
            >
              <Pressable
                onPress={() =>
                  router.canGoBack()
                    ? router.back()
                    : router.replace('/(tabs)/analytics' as Href)
                }
                style={styles.backButton}
                hitSlop={spacing.sm}
                accessibilityRole="button"
                accessibilityLabel={t('common.back')}
              >
                <Text style={[styles.backButtonText, { color: theme.primary }]}>
                  {`‹ ${t('common.back')}`}
                </Text>
              </Pressable>
              <Text
                style={[styles.navTitle, { color: theme.textPrimary }]}
                numberOfLines={1}
                accessibilityRole="header"
              >
                {t('achievements.title')}
              </Text>
              <View style={styles.navSpacer} />
            </View>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[
              styles.scrollContent,
              {
                paddingHorizontal: horizontalPadding,
                paddingBottom: spacing.xxxl + insets.bottom,
              },
              isWideLayout && styles.scrollContentWide,
            ]}
            showsVerticalScrollIndicator={false}
          >
            {isLoading && !summary ? (
              <Card variant="outlined" style={styles.loadingCard}>
                <ActivityIndicator color={theme.primary} />
                <Text style={[styles.loadingText, { color: theme.textSecondary }]}>
                  {t('common.loading')}
                </Text>
              </Card>
            ) : summary ? (
              <>
                {/* ------------------------------------------------- */}
                {/* Primary Hero: Weekly Consistency + Next Targets   */}
                {/* ------------------------------------------------- */}
                <Card
                  variant="elevated"
                  radius="xl"
                  padding={0}
                  style={styles.heroCard}
                  testID="achievements-hero"
                >
                  <View
                    style={[
                      styles.heroLayout,
                      isWideLayout && styles.heroLayoutWide,
                    ]}
                  >
                    {/* Weekly Consistency Streak Pillar */}
                    <View
                      testID="achievements-hero-streak"
                      style={[
                        styles.streakColumn,
                        isWideLayout
                          ? [
                              styles.streakColumnWide,
                              { borderRightColor: theme.divider },
                            ]
                          : [
                              styles.streakColumnNarrow,
                              { borderBottomColor: theme.divider },
                            ],
                      ]}
                    >
                      <View style={styles.streakHeaderRow}>
                        <View style={styles.streakLabelWrap}>
                          <NavIcon
                            name="calendar"
                            size={16}
                            color={theme.textSecondary}
                          />
                          <Text
                            style={[
                              styles.streakEyebrow,
                              { color: theme.textSecondary },
                            ]}
                            numberOfLines={1}
                          >
                            {t('achievements.weeklyStreak')}
                          </Text>
                        </View>

                        <View
                          style={[
                            styles.streakStatusBadge,
                            {
                              backgroundColor: hasActiveStreak
                                ? theme.successSoft
                                : theme.surfaceMuted,
                              borderColor: hasActiveStreak
                                ? theme.successBorder
                                : theme.border,
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.streakStatusDot,
                              {
                                backgroundColor: hasActiveStreak
                                  ? theme.success
                                  : theme.textTertiary,
                              },
                            ]}
                          />
                          <Text
                            style={[
                              styles.streakStatusText,
                              {
                                color: hasActiveStreak
                                  ? theme.success
                                  : theme.textSecondary,
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {streakStatusLabel}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.streakMetricRow}>
                        <Text
                          style={[
                            styles.streakMetricNumber,
                            {
                              color: hasActiveStreak
                                ? theme.textPrimary
                                : theme.textSecondary,
                            },
                          ]}
                        >
                          {summary.currentWeeklyStreak}
                        </Text>
                        <Text
                          style={[
                            styles.streakMetricUnit,
                            { color: theme.textSecondary },
                          ]}
                        >
                          {t('achievements.units.weeks')}
                        </Text>
                      </View>

                      {hasBestStreak ? (
                        <Text
                          style={[
                            styles.streakBestText,
                            { color: theme.textSecondary },
                          ]}
                        >
                          {t('achievements.bestStreak', {
                            weeks: summary.bestWeeklyStreak,
                          })}
                        </Text>
                      ) : null}

                      <Text
                        style={[
                          styles.streakGuidance,
                          { color: theme.textTertiary },
                        ]}
                      >
                        {streakGuidance}
                      </Text>
                    </View>

                    {/* Pinned & Closest Next Targets Pillar */}
                    <View
                      testID="achievements-hero-targets"
                      style={styles.targetsColumn}
                    >
                      <View style={styles.targetsHeader}>
                        <View style={styles.targetsHeaderCopy}>
                          <Text
                            style={[
                              styles.targetsTitle,
                              { color: theme.textPrimary },
                            ]}
                          >
                            {t('achievements.nextTargetsTitle')}
                          </Text>
                          <Text
                            style={[
                              styles.targetsSubtitle,
                              { color: theme.textSecondary },
                            ]}
                          >
                            {t('achievements.nextTargetsSubtitle')}
                          </Text>
                        </View>
                      </View>

                      {showActiveHeroTargets ? (
                        <View style={styles.targetsList}>
                          {nextTargets.map((item, index) => {
                            const isPinned = pinnedIdsSet.has(item.definition.id);
                            const clamped = Math.max(0, Math.min(1, item.progress));
                            const progressWidth =
                              `${Math.round(clamped * 100)}%` as DimensionValue;
                            const needsBodyweight =
                              item.missingRequirement === 'bodyweight';

                            return (
                              <View
                                key={item.definition.id}
                                testID={`hero-target-${item.definition.id}`}
                                style={[
                                  styles.targetRow,
                                  index > 0 && {
                                    borderTopWidth: StyleSheet.hairlineWidth,
                                    borderTopColor: theme.divider,
                                  },
                                ]}
                              >
                                <Pressable
                                  style={({ pressed }) => [
                                    styles.targetMain,
                                    pressed && styles.pressed,
                                  ]}
                                  onPress={() => {
                                    triggerHapticSelection();
                                    setSelectedAchievementId(item.definition.id);
                                  }}
                                  accessibilityRole="button"
                                >
                                  <AchievementMedalArt
                                    spec={getMedalDesignSpec(item.definition.id)}
                                    unlocked={item.unlocked}
                                    mode="flat"
                                    size={44}
                                    isDark={isDark}
                                    uidPrefix="hero-next"
                                  />

                                  <View style={styles.targetTextCol}>
                                    <View style={styles.targetTitleRow}>
                                      <Text
                                        style={[
                                          styles.targetTitle,
                                          { color: theme.textPrimary },
                                        ]}
                                      >
                                        {t(item.definition.titleKey)}
                                      </Text>
                                      {isPinned ? (
                                        <View
                                          style={[
                                            styles.pinnedBadge,
                                            {
                                              backgroundColor: theme.primarySoft,
                                              borderColor: theme.primaryBorder,
                                            },
                                          ]}
                                        >
                                          <Text
                                            style={[
                                              styles.pinnedBadgeText,
                                              { color: theme.primary },
                                            ]}
                                          >
                                            {t('achievements.pinnedBadge')}
                                          </Text>
                                        </View>
                                      ) : null}
                                    </View>

                                    <View
                                      style={[
                                        styles.progressTrack,
                                        { backgroundColor: theme.surfaceMuted },
                                      ]}
                                    >
                                      <View
                                        style={[
                                          styles.progressFill,
                                          {
                                            backgroundColor: theme.primary,
                                            width: progressWidth,
                                          },
                                        ]}
                                      />
                                    </View>

                                    <View style={styles.targetMetaRow}>
                                      <Text
                                        style={[
                                          needsBodyweight
                                            ? styles.needBodyweightText
                                            : styles.targetMetaLeft,
                                          {
                                            color: needsBodyweight
                                              ? theme.warning
                                              : theme.textSecondary,
                                          },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {needsBodyweight
                                          ? t('achievements.status.needBodyweight')
                                          : `${formatMilestoneValue(item.currentValue, item.definition.unit, t)} / ${formatMilestoneValue(item.targetValue, item.definition.unit, t)}`}
                                      </Text>
                                      <Text
                                        style={[
                                          styles.targetMetaRight,
                                          { color: theme.textPrimary },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {t('achievements.remaining', {
                                          delta: formatMilestoneDelta(
                                            item.currentValue,
                                            item.targetValue,
                                            item.definition.unit,
                                            t
                                          ),
                                        })}
                                      </Text>
                                    </View>
                                  </View>
                                </Pressable>

                                {renderPinButton(
                                  item,
                                  `hero-pin-${item.definition.id}`
                                )}
                              </View>
                            );
                          })}
                        </View>
                      ) : allUnlocked ? (
                        <View
                          testID="achievements-hero-all-unlocked"
                          style={[
                            styles.heroEmptyBox,
                            { borderTopColor: theme.divider },
                          ]}
                        >
                          <Text
                            style={[
                              styles.emptyTitle,
                              { color: theme.textPrimary },
                            ]}
                          >
                            {t('achievements.allUnlockedTitle')}
                          </Text>
                          <Text
                            style={[
                              styles.emptyBody,
                              { color: theme.textSecondary },
                            ]}
                          >
                            {t('achievements.allUnlockedBody')}
                          </Text>
                        </View>
                      ) : (
                        <View
                          testID="achievements-hero-empty-targets"
                          style={[
                            styles.heroEmptyBox,
                            { borderTopColor: theme.divider },
                          ]}
                        >
                          <Text
                            style={[
                              styles.emptyTitle,
                              { color: theme.textPrimary },
                            ]}
                          >
                            {t('achievements.emptyTitle')}
                          </Text>
                          <Text
                            style={[
                              styles.emptyBody,
                              { color: theme.textSecondary },
                            ]}
                          >
                            {t('achievements.emptyBody')}
                          </Text>
                          <Text
                            style={[
                              styles.emptyHint,
                              { color: theme.textTertiary },
                            ]}
                          >
                            {t('achievements.pinLimitHint')}
                          </Text>
                          <View style={styles.emptyCtaWrap}>
                            <Button
                              title={t('achievements.startWorkoutCta')}
                              onPress={() =>
                                router.push('/(tabs)/workout' as Href)
                              }
                              size="md"
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  </View>
                </Card>

                {/* ------------------------------------------------- */}
                {/* Demoted Secondary Collapsible Lifetime Stats      */}
                {/* ------------------------------------------------- */}
                <Card
                  variant="outlined"
                  padding={0}
                  style={styles.lifetimeCard}
                >
                  <Pressable
                    testID="achievements-lifetime-toggle"
                    onPress={handleToggleLifetimeStats}
                    accessibilityRole="button"
                    accessibilityLabel={lifetimeToggleLabel}
                    accessibilityState={{ expanded: lifetimeStatsExpanded }}
                    style={({ pressed }) => [
                      styles.lifetimeToggle,
                      pressed && { backgroundColor: theme.surfaceMuted },
                      Platform.OS === 'web'
                        ? ({ cursor: 'pointer' } as unknown as ViewStyle)
                        : null,
                    ]}
                  >
                    <View style={styles.lifetimeToggleLeft}>
                      <NavIcon
                        name="achievements"
                        size={16}
                        color={theme.textSecondary}
                      />
                      <Text
                        style={[
                          styles.lifetimeToggleTitle,
                          { color: theme.textSecondary },
                        ]}
                        numberOfLines={1}
                      >
                        {lifetimeToggleLabel}
                      </Text>
                    </View>

                    <View style={styles.lifetimeToggleRight}>
                      <Text
                        style={[
                          styles.lifetimeToggleHint,
                          { color: theme.textTertiary },
                        ]}
                        numberOfLines={1}
                      >
                        {lifetimeToggleHint}
                      </Text>
                      <View style={[styles.chevronWrap, chevronStyle]}>
                        <Svg width={16} height={16} viewBox="0 0 24 24">
                          <Path
                            d="M6 9l6 6 6-6"
                            stroke={theme.textTertiary}
                            strokeWidth={1.75}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            fill="none"
                          />
                        </Svg>
                      </View>
                    </View>
                  </Pressable>

                  <AnimatedAccordion
                    expanded={lifetimeStatsExpanded}
                    unmountOnCollapse
                  >
                    <View
                      testID="achievements-lifetime-stats"
                      style={[
                        styles.lifetimeStatsGrid,
                        isWideLayout
                          ? styles.lifetimeStatsGridWide
                          : styles.lifetimeStatsGridNarrow,
                        { borderTopColor: theme.divider },
                      ]}
                    >
                      {renderLifetimeStat(
                        t('achievements.completionRate'),
                        `${Math.round(summary.completionRatio * 100)}%`,
                        t('achievements.unlockedCount', {
                          unlocked: summary.unlockedCount,
                          total: summary.totalCount,
                        }),
                        0
                      )}
                      {renderLifetimeStat(
                        t('achievements.completedSessions'),
                        `${summary.totalCompletedSessions}`,
                        undefined,
                        1
                      )}
                      {renderLifetimeStat(
                        t('achievements.totalTonnage'),
                        formatTonnageCompact(summary.totalTonnageKg, t),
                        undefined,
                        2
                      )}
                      {renderLifetimeStat(
                        t('achievements.peakSbd'),
                        summary.peakSbdTotalKg > 0
                          ? `${summary.peakSbdTotalKg} ${t('achievements.units.kg')}`
                          : '—',
                        summary.peakDots > 0
                          ? `DOTS ${Math.round(summary.peakDots)}`
                          : undefined,
                        3
                      )}
                    </View>
                  </AnimatedAccordion>
                </Card>

                {/* ------------------------------------------------- */}
                {/* Filters (Canonical SegmentedSliders)              */}
                {/* ------------------------------------------------- */}
                <View style={styles.filtersBlock}>
                  <View
                    style={[
                      styles.filtersRow,
                      isWideLayout && styles.filtersRowWide,
                    ]}
                  >
                    <View style={isWideLayout ? styles.filterSlotWide : undefined}>
                      <SegmentedSlider
                        testID="achievements-category-tabs"
                        value={categoryFilter}
                        onChange={setCategoryFilter}
                        options={categoryOptions}
                        style={styles.segmentedControl}
                      />
                    </View>
                    <View style={isWideLayout ? styles.filterSlotWide : undefined}>
                      <SegmentedSlider
                        testID="achievements-status-tabs"
                        value={statusFilter}
                        onChange={setStatusFilter}
                        options={statusOptions}
                        style={styles.segmentedControl}
                      />
                    </View>
                  </View>

                  <Text
                    style={[
                      styles.catalogSubtitle,
                      { color: theme.textTertiary },
                    ]}
                  >
                    {t('achievements.subtitle')}
                  </Text>
                </View>

                {/* ------------------------------------------------- */}
                {/* Grouped milestone catalog                         */}
                {/* ------------------------------------------------- */}
                {visibleGroups.length === 0 ? (
                  <Card
                    variant="outlined"
                    style={[styles.emptyCard, styles.emptyFilterCard]}
                  >
                    <Text
                      style={[styles.emptyTitle, { color: theme.textPrimary }]}
                    >
                      {statusFilter === 'inProgress' && allUnlocked
                        ? t('achievements.allUnlockedTitle')
                        : t('achievements.emptyTitle')}
                    </Text>
                  </Card>
                ) : (
                  visibleGroups.map(({ group, items }) => {
                    const groupUnlocked = items.filter((item) => item.unlocked).length;

                    return (
                      <View key={group} style={styles.groupBlock}>
                        <SectionHeader
                          title={t(ACHIEVEMENT_GROUP_TITLE_KEYS[group])}
                          trailing={
                            <Text
                              style={[
                                styles.groupCount,
                                { color: theme.textSecondary },
                              ]}
                            >
                              {`${groupUnlocked} / ${items.length}`}
                            </Text>
                          }
                        />
                        <Card style={styles.groupCard}>
                          {renderGroupItems(items)}
                        </Card>
                      </View>
                    );
                  })
                )}
              </>
            ) : null}
          </ScrollView>

          <MedalShowcaseModal
            achievement={selectedAchievement}
            visible={selectedAchievement !== null}
            onClose={() => setSelectedAchievementId(null)}
            isPinned={
              selectedAchievement
                ? pinnedIdsSet.has(selectedAchievement.definition.id)
                : false
            }
            onTogglePin={handleTogglePin}
          />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    width: '100%',
    paddingTop: spacing.lg,
  },
  scrollContentWide: {
    maxWidth: 920,
    alignSelf: 'center',
  },

  // Nav bar
  navBar: {
    borderBottomWidth: 1,
  },
  navBarInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  navBarInnerWide: {
    maxWidth: 920,
    width: '100%',
    alignSelf: 'center',
  },
  backButton: {
    minHeight: 44,
    minWidth: 72,
    justifyContent: 'center',
  },
  backButtonText: {
    ...typography.subhead,
    fontWeight: '500',
  },
  navTitle: {
    ...typography.headline,
    fontWeight: '600',
    flex: 1,
    textAlign: 'center',
  },
  navSpacer: {
    width: 72,
  },

  // Loading
  loadingCard: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxl,
  },
  loadingText: {
    ...typography.footnote,
    fontWeight: '400',
  },

  // Primary Hero: Weekly Consistency Streak + Pinned Next Targets
  heroCard: {
    overflow: 'hidden',
  },
  heroLayout: {
    flexDirection: 'column',
  },
  heroLayoutWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  streakColumn: {
    padding: spacing.lg,
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  streakColumnNarrow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  streakColumnWide: {
    width: 248,
    flexShrink: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    justifyContent: 'flex-start',
  },
  streakHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  streakLabelWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
  },
  streakEyebrow: {
    ...typography.footnote,
    fontWeight: '500',
    flexShrink: 1,
  },
  streakStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    flexShrink: 0,
  },
  streakStatusDot: {
    width: 6,
    height: 6,
    borderRadius: radius.full,
  },
  streakStatusText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  streakMetricRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  streakMetricNumber: {
    ...typography.metric,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  streakMetricUnit: {
    ...typography.subhead,
    fontWeight: '500',
  },
  streakBestText: {
    ...typography.caption,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  streakGuidance: {
    ...typography.caption,
    fontWeight: '400',
  },

  // Hero Next Targets column
  targetsColumn: {
    flex: 1,
    minWidth: 0,
  },
  targetsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  targetsHeaderCopy: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  targetsTitle: {
    ...typography.headline,
    fontWeight: '600',
  },
  targetsSubtitle: {
    ...typography.caption,
    fontWeight: '400',
  },
  targetsList: {
    paddingBottom: spacing.xs,
  },
  targetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  targetMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  targetTextCol: {
    flex: 1,
    minWidth: 0,
  },
  targetTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  targetTitle: {
    ...typography.subhead,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  pinnedBadge: {
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  pinnedBadgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  targetMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
    gap: spacing.sm,
  },
  targetMetaLeft: {
    ...typography.caption,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  targetMetaRight: {
    ...typography.caption,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },

  // Hero empty guidance
  heroEmptyBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.xs,
  },
  emptyCard: {
    width: '100%',
    marginTop: spacing.xl,
  },
  emptyFilterCard: {
    maxWidth: 560,
    width: '100%',
    alignSelf: 'center',
    marginTop: spacing.lg,
  },
  emptyTitle: {
    ...typography.subhead,
    fontWeight: '600',
  },
  emptyBody: {
    ...typography.footnote,
    fontWeight: '400',
  },
  emptyHint: {
    ...typography.caption,
    fontWeight: '400',
    marginTop: spacing.xs,
  },
  emptyCtaWrap: {
    marginTop: spacing.md,
    maxWidth: 260,
    width: '100%',
  },

  // Secondary Collapsible Lifetime Stats Strip
  lifetimeCard: {
    marginTop: spacing.md,
    overflow: 'hidden',
  },
  lifetimeToggle: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  lifetimeToggleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  lifetimeToggleTitle: {
    ...typography.subhead,
    fontWeight: '500',
    flexShrink: 1,
  },
  lifetimeToggleRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  lifetimeToggleHint: {
    ...typography.footnote,
    fontWeight: '500',
  },
  chevronWrap: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lifetimeStatsGrid: {
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  lifetimeStatsGridNarrow: {
    flexWrap: 'wrap',
    rowGap: spacing.md,
  },
  lifetimeStatsGridWide: {
    flexWrap: 'nowrap',
    alignItems: 'flex-start',
  },
  lifetimeCellNarrow: {
    width: '50%',
    paddingRight: spacing.md,
    gap: spacing.xs,
  },
  lifetimeCellWide: {
    flex: 1,
    minWidth: 0,
    paddingRight: spacing.md,
    gap: spacing.xs,
  },
  lifetimeLabel: {
    ...typography.caption,
    fontWeight: '500',
  },
  lifetimeValue: {
    ...typography.headline,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  lifetimeCaption: {
    ...typography.caption,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
  },

  // Progress bars
  progressTrack: {
    height: 6,
    borderRadius: radius.xs,
    overflow: 'hidden',
    marginTop: spacing.sm,
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.xs,
  },

  // Pin affordance (>= 44px gym touch target)
  pinButton: {
    width: 44,
    height: 44,
    minWidth: 44,
    minHeight: 44,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },

  // Filters
  filtersBlock: {
    marginTop: spacing.xl,
    gap: spacing.sm,
  },
  filtersRow: {
    flexDirection: 'column',
    gap: spacing.sm,
  },
  filtersRowWide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  filterSlotWide: {
    flex: 1,
    minWidth: 0,
  },
  segmentedControl: {
    minHeight: 44,
  },
  catalogSubtitle: {
    ...typography.caption,
    fontWeight: '400',
  },

  // Catalog groups
  groupBlock: {
    marginTop: spacing.xl,
  },
  groupCount: {
    ...typography.footnote,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  groupCard: {
    padding: 0,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  gridRow: {
    flexDirection: 'row',
  },
  cell: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
  },
  cellInner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  cellTapArea: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  cellGrid: {
    flex: 1,
    minWidth: 0,
  },
  cellBody: {
    flex: 1,
    minWidth: 0,
  },
  itemTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  itemTitle: {
    ...typography.subhead,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  tagBadge: {
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  tagBadgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  itemDesc: {
    ...typography.caption,
    fontWeight: '400',
    marginTop: spacing.xs,
  },
  itemMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.xs,
    gap: spacing.sm,
  },
  achievedText: {
    ...typography.caption,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  needBodyweightText: {
    ...typography.caption,
    fontWeight: '500',
    flexShrink: 1,
  },
  metaValue: {
    ...typography.caption,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  metaLeft: {
    ...typography.caption,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  metaRight: {
    ...typography.caption,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.72,
  },
});
