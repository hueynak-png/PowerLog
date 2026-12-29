import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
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

import { useColorScheme } from '@/components/useColorScheme';
import {
  Button,
  Card,
  GeminiBackdrop,
  SafeAreaView,
  SectionHeader,
} from '@/src/components/ui';
import {
  AchievementMedalArt,
  MedalShowcaseModal,
  getMedalDesignSpec,
} from '@/src/components/achievements';
import { NavIcon } from '@/src/components/ui/NavIcons';
import {
  ProgressRing,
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
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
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

function statusChipColors(theme: ColorPalette, active: boolean) {
  return {
    backgroundColor: active ? theme.primarySoft : theme.surface,
    borderColor: active ? theme.primaryBorder : theme.border,
  };
}

export function AchievementsScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const db = useDatabase();

  const [evaluation, setEvaluation] = useState<AchievementEvaluationResult | null>(null);
  const [localState, setLocalState] = useState<AchievementLocalState>(() =>
    loadAchievementLocalState()
  );
  const [isLoading, setIsLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedAchievementId, setSelectedAchievementId] = useState<string | null>(null);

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

  const showNextTargets =
    summary !== null &&
    hasLockedMilestones &&
    nextTargets.length > 0 &&
    (summary.totalCompletedSessions > 0 || pinnedLocked.length > 0);

  const showZeroState =
    !isLoading &&
    summary !== null &&
    summary.totalCompletedSessions === 0 &&
    summary.unlockedCount === 0;

  const horizontalPadding = isDesktop
    ? spacing.xxl
    : isTablet
      ? spacing.xl
      : spacing.lg;

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------
  const renderPinButton = (item: EvaluatedAchievement, boxSize: number): React.ReactElement => {
    const isPinned = pinnedIdsSet.has(item.definition.id);
    return (
      <Pressable
        onPress={() => handleTogglePin(item.definition.id)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={
          isPinned ? t('achievements.unpinAction') : t('achievements.pinAction')
        }
        style={({ pressed }) => [
          styles.pinButton,
          {
            width: boxSize,
            height: boxSize,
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

  const renderStat = (
    label: string,
    value: string,
    caption?: string
  ): React.ReactElement => (
    <View style={isWideLayout ? styles.statCellWide : styles.statCellNarrow}>
      <Text style={[styles.statValue, { color: theme.textPrimary }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.statLabel, { color: theme.textTertiary }]} numberOfLines={1}>
        {label}
      </Text>
      {caption ? (
        <Text style={[styles.statCaption, { color: theme.textTertiary }]} numberOfLines={1}>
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

          {!unlocked ? renderPinButton(item, 36) : null}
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

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('achievements.statusFilter.all') },
    { value: 'unlocked', label: t('achievements.statusFilter.unlocked') },
    { value: 'inProgress', label: t('achievements.statusFilter.inProgress') },
  ];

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
                hitSlop={8}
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
                {/* Hero overview strip                               */}
                {/* ------------------------------------------------- */}
                <Card style={styles.heroCard}>
                  <View
                    style={[
                      styles.heroTopRow,
                      isWideLayout && styles.heroTopRowWide,
                    ]}
                  >
                    <View style={styles.heroLeft}>
                      <ProgressRing
                        progress={summary.completionRatio}
                        size={72}
                        strokeWidth={6}
                        color={theme.primary}
                        trackColor={theme.surfaceMuted}
                      >
                        <Text
                          style={[styles.ringLabel, { color: theme.textPrimary }]}
                        >
                          {`${Math.round(summary.completionRatio * 100)}%`}
                        </Text>
                      </ProgressRing>
                      <View style={styles.heroTextStack}>
                        <Text
                          style={[styles.heroCount, { color: theme.textPrimary }]}
                        >
                          {t('achievements.unlockedCount', {
                            unlocked: summary.unlockedCount,
                            total: summary.totalCount,
                          })}
                        </Text>
                        <Text
                          style={[
                            styles.heroSubtitle,
                            { color: theme.textSecondary },
                          ]}
                        >
                          {t('achievements.subtitle')}
                        </Text>
                      </View>
                    </View>

                    <View
                      style={[
                        styles.statStrip,
                        isWideLayout ? styles.statStripWide : styles.statStripNarrow,
                        {
                          borderTopWidth: isWideLayout ? 0 : StyleSheet.hairlineWidth,
                          borderLeftWidth: isWideLayout
                            ? StyleSheet.hairlineWidth
                            : 0,
                          borderColor: theme.divider,
                        },
                      ]}
                    >
                      {renderStat(
                        t('achievements.completedSessions'),
                        `${summary.totalCompletedSessions}`
                      )}
                      {renderStat(
                        t('achievements.totalTonnage'),
                        formatTonnageCompact(summary.totalTonnageKg, t)
                      )}
                      {renderStat(
                        t('achievements.weeklyStreak'),
                        `${summary.currentWeeklyStreak} ${t('achievements.units.weeks')}`,
                        t('achievements.bestStreak', {
                          weeks: summary.bestWeeklyStreak,
                        })
                      )}
                      {renderStat(
                        t('achievements.peakSbd'),
                        summary.peakSbdTotalKg > 0
                          ? `${summary.peakSbdTotalKg} ${t('achievements.units.kg')}`
                          : '—',
                        summary.peakDots > 0
                          ? `DOTS ${Math.round(summary.peakDots)}`
                          : undefined
                      )}
                    </View>
                  </View>
                </Card>

                {/* ------------------------------------------------- */}
                {/* Real empty guidance                               */}
                {/* ------------------------------------------------- */}
                {showZeroState ? (
                  <Card
                    variant="outlined"
                    style={[styles.emptyCard, isWideLayout && styles.emptyCardWide]}
                  >
                    <View style={isWideLayout ? styles.emptyTextColWide : undefined}>
                      <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
                        {t('achievements.emptyTitle')}
                      </Text>
                      <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
                        {t('achievements.emptyBody')}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.emptyCtaWrap,
                        isWideLayout && styles.emptyCtaWrapWide,
                      ]}
                    >
                      <Button
                        title={t('achievements.startWorkoutCta')}
                        onPress={() => router.push('/(tabs)/workout' as Href)}
                        size="md"
                      />
                    </View>
                  </Card>
                ) : null}

                {/* ------------------------------------------------- */}
                {/* Next targets / pinned focus                       */}
                {/* ------------------------------------------------- */}
                {showNextTargets ? (
                  <View style={styles.sectionBlock}>
                    <SectionHeader
                      title={t('achievements.nextTargetsTitle')}
                      subtitle={t('achievements.nextTargetsSubtitle')}
                    />
                    <Card style={styles.cardFlush}>
                      {nextTargets.map((item, index) => {
                        const isPinned = pinnedIdsSet.has(item.definition.id);
                        const clamped = Math.max(0, Math.min(1, item.progress));
                        const progressWidth = `${Math.round(clamped * 100)}%` as DimensionValue;

                        return (
                          <View
                            key={item.definition.id}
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
                                size={48}
                                isDark={isDark}
                                uidPrefix="next"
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

                                <Text
                                  style={[
                                    styles.targetDesc,
                                    { color: theme.textTertiary },
                                  ]}
                                >
                                  {t(item.definition.descriptionKey)}
                                </Text>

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
                                      styles.targetMetaLeft,
                                      { color: theme.textSecondary },
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {`${formatMilestoneValue(item.currentValue, item.definition.unit, t)} / ${formatMilestoneValue(item.targetValue, item.definition.unit, t)}`}
                                  </Text>
                                  <Text
                                    style={[
                                      styles.targetMetaRight,
                                      { color: theme.textTertiary },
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

                            {renderPinButton(item, 44)}
                          </View>
                        );
                      })}
                    </Card>
                  </View>
                ) : null}

                {/* ------------------------------------------------- */}
                {/* Filters                                           */}
                {/* ------------------------------------------------- */}
                <View style={styles.filtersBlock}>
                  <SegmentedSlider
                    testID="achievements-category-tabs"
                    value={categoryFilter}
                    onChange={setCategoryFilter}
                    options={[
                      {
                        value: 'all' as CategoryFilter,
                        label: t('achievements.tabs.all'),
                      },
                      {
                        value: 'strength' as CategoryFilter,
                        label: t('achievements.tabs.strength'),
                      },
                      {
                        value: 'discipline' as CategoryFilter,
                        label: t('achievements.tabs.discipline'),
                      },
                    ]}
                  />

                  <View style={styles.statusRow}>
                    {statusOptions.map((option) => {
                      const active = option.value === statusFilter;
                      return (
                        <Pressable
                          key={option.value}
                          onPress={() => {
                            if (active) return;
                            triggerHapticSelection();
                            setStatusFilter(option.value);
                          }}
                          hitSlop={spacing.xs}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.statusChip,
                            statusChipColors(theme, active),
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusChipText,
                              {
                                color: active
                                  ? theme.primary
                                  : theme.textSecondary,
                                fontWeight: active ? '600' : '500',
                              },
                            ]}
                            numberOfLines={1}
                          >
                            {option.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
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
                          subtitle={`${groupUnlocked} / ${items.length}`}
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

  // Hero
  heroCard: {
    borderRadius: radius.lg,
  },
  heroTopRow: {
    flexDirection: 'column',
  },
  heroTopRowWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heroLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  heroTextStack: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  ringLabel: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroCount: {
    ...typography.title3,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroSubtitle: {
    ...typography.footnote,
    fontWeight: '400',
  },
  statStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  statStripWide: {
    flex: 1,
    flexWrap: 'nowrap',
    marginLeft: spacing.lg,
    paddingLeft: spacing.lg,
    alignItems: 'flex-start',
  },
  statStripNarrow: {
    width: '100%',
    marginTop: spacing.lg,
    paddingTop: spacing.lg,
  },
  statCellNarrow: {
    width: '50%',
    paddingVertical: spacing.xs,
    paddingRight: spacing.md,
  },
  statCellWide: {
    flex: 1,
    minWidth: 0,
    paddingRight: spacing.md,
  },
  statValue: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statLabel: {
    ...typography.caption,
    fontWeight: '400',
  },
  statCaption: {
    ...typography.caption,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
  },

  // Empty guidance
  emptyCard: {
    width: '100%',
    marginTop: spacing.xl,
  },
  emptyCardWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xl,
  },
  emptyTextColWide: {
    flex: 1,
    minWidth: 0,
  },
  emptyFilterCard: {
    maxWidth: 560,
    width: '100%',
    alignSelf: 'center',
    marginTop: spacing.lg,
  },
  emptyTitle: {
    ...typography.headline,
    fontWeight: '600',
  },
  emptyBody: {
    ...typography.footnote,
    fontWeight: '400',
    marginTop: spacing.xs,
  },
  emptyCtaWrap: {
    marginTop: spacing.lg,
    maxWidth: 280,
    width: '100%',
  },
  emptyCtaWrapWide: {
    marginTop: 0,
    width: 'auto',
    minWidth: 148,
    maxWidth: 220,
    flexShrink: 0,
  },

  // Sections
  sectionBlock: {
    marginTop: spacing.xl,
  },
  cardFlush: {
    padding: 0,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },

  // Next target rows
  targetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.md,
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
  targetDesc: {
    ...typography.caption,
    fontWeight: '400',
    marginTop: spacing.xs,
  },
  targetMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
    gap: spacing.sm,
  },
  targetMetaLeft: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  targetMetaRight: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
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

  // Pin affordance
  pinButton: {
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Filters
  filtersBlock: {
    marginTop: spacing.xl,
  },
  statusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  statusChip: {
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
  },
  statusChipText: {
    ...typography.footnote,
  },

  // Catalog groups
  groupBlock: {
    marginTop: spacing.xl,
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
    gap: spacing.md,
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
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  needBodyweightText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
    flexShrink: 1,
  },
  metaValue: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  metaLeft: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  metaRight: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.72,
  },
});
