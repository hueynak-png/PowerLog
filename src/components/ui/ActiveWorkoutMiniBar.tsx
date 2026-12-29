import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { usePathname, useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { getPersistedActiveSessionId, useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';

export interface ActiveWorkoutMiniBarProps {
  bottomOffset: number;
  reduceTransparency?: boolean;
}

/**
 * Formats a duration in seconds as `mm:ss` (or `h:mm:ss` when >= 1 hour).
 */
function formatClock(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Apple HIG Liquid Glass floating live-workout bar.
 * Sits cleanly above `GlassTabBar` on every main tab while a workout is running,
 * showing the program day, live set progress, elapsed time and rest countdown.
 */
export function ActiveWorkoutMiniBar({
  bottomOffset,
  reduceTransparency = false,
}: ActiveWorkoutMiniBarProps) {
  const db = useDatabase();
  const router = useRouter();
  const pathname = usePathname();
  const { isTablet } = useResponsiveLayout();
  const { i18n } = useTranslation();
  const colorScheme = useColorScheme();
  const theme = useThemeColors();
  const reducedMotion = useReducedMotion();

  const isWeb = Platform.OS === 'web';
  const isDark = colorScheme === 'dark';
  const isZh = (i18n?.language ?? '').startsWith('zh');

  const isViewingWorkout = pathname.startsWith('/workout/');
  const isRedundantRoute =
    pathname === '/' ||
    pathname === '/index' ||
    pathname === '/(tabs)' ||
    pathname === '/workout' ||
    isViewingWorkout;

  const session = useActiveWorkoutStore((s) => s.session);
  const isActive = useActiveWorkoutStore((s) => s.isActive);
  const exercises = useActiveWorkoutStore((s) => s.exercises);
  const hydrateActiveWorkout = useActiveWorkoutStore((s) => s.hydrateActiveWorkout);

  const elapsedSeconds = useTimerStore((s) => s.elapsedSeconds);
  const isTimerRunning = useTimerStore((s) => s.isRunning);
  const restRemainingSec = useTimerStore((s) => s.restRemainingSec);
  const startFrom = useTimerStore((s) => s.startFrom);
  const hydrateRest = useTimerStore((s) => s.hydrateRest);

  const [programTitle, setProgramTitle] = React.useState<string | null>(null);
  const inFlightRef = React.useRef(false);
  const sessionId = session?.id;

  // Compute set progress locally so the Zustand selector stays referentially stable.
  const { setsCompleted, setsTotal } = React.useMemo(
    () => ({
      setsTotal: exercises.reduce((acc, ex) => acc + ex.sets.length, 0),
      setsCompleted: exercises.reduce(
        (acc, ex) => acc + ex.sets.filter((s) => s.completed).length,
        0,
      ),
    }),
    [exercises],
  );

  // Tabs can stay mounted behind workout routes, which also use the store.
  React.useEffect(() => {
    if (!db || isActive || isViewingWorkout || inFlightRef.current) return;
    if (!getPersistedActiveSessionId() && sessionId) return;

    inFlightRef.current = true;
    void hydrateActiveWorkout(db)
      .catch(() => undefined)
      .finally(() => {
        inFlightRef.current = false;
      });
  }, [db, isActive, isViewingWorkout, sessionId, hydrateActiveWorkout]);

  // Keep both the elapsed timer and the rest countdown ticking while active.
  React.useEffect(() => {
    if (!isActive || !session || session.endedAt) return;
    if (!isTimerRunning) {
      startFrom(session.startedAt);
    }
    hydrateRest();
  }, [isActive, session, isTimerRunning, startFrom, hydrateRest]);

  // Resolve a concise program day title for the pill.
  const programDayId = session?.programDayId ?? null;

  React.useEffect(() => {
    if (!db || !programDayId) {
      setProgramTitle(null);
      return;
    }

    let cancelled = false;

    const resolveTitle = async () => {
      try {
        const row = await db.getFirstAsync<{ title: string | null; day_number: number | null }>(
          'SELECT title, day_number FROM program_days WHERE id = ? LIMIT 1',
          [programDayId],
        );

        if (cancelled) return;

        if (!row) {
          setProgramTitle(null);
          return;
        }

        if (row.title && row.title.trim().length > 0) {
          setProgramTitle(row.title.trim());
        } else if (row.day_number != null) {
          setProgramTitle(isZh ? `第 ${row.day_number} 天` : `Day ${row.day_number}`);
        } else {
          setProgramTitle(null);
        }
      } catch {
        if (!cancelled) {
          setProgramTitle(null);
        }
      }
    };

    void resolveTitle();

    return () => {
      cancelled = true;
    };
  }, [db, programDayId, isZh]);

  const clockText = formatClock(elapsedSeconds);

  const metaLine = React.useMemo(() => {
    const resting = restRemainingSec !== null;

    if (setsTotal > 0) {
      const setsPart = isZh ? `${setsCompleted}/${setsTotal} 组` : `${setsCompleted}/${setsTotal} sets`;
      if (resting) {
        return `${clockText} · ${setsPart}`;
      }
      return isZh ? `已完成 ${setsPart} · 点此继续` : `${setsPart} · Tap to resume`;
    }

    if (resting) {
      return `${clockText} · ${isZh ? '点此继续' : 'Tap to resume'}`;
    }

    return isZh ? '点此继续训练' : 'Tap to resume';
  }, [clockText, isZh, restRemainingSec, setsCompleted, setsTotal]);

  if (!isActive || !session || session.endedAt || isRedundantRoute) {
    return null;
  }

  const activeSessionId = session.id;
  const title = programTitle || (isZh ? '训练进行中' : 'Active Workout');

  const isResting = restRemainingSec !== null && restRemainingSec > 0;
  const dotColor = isResting ? theme.success : theme.primary;

  const borderColor = isResting
    ? isDark
      ? 'rgba(52, 211, 153, 0.36)'
      : 'rgba(5, 150, 105, 0.28)'
    : isDark
      ? 'rgba(96, 165, 250, 0.32)'
      : 'rgba(29, 78, 216, 0.22)';

  const surfaceBg = reduceTransparency
    ? theme.surface
    : isDark
      ? 'rgba(20, 26, 40, 0.88)'
      : 'rgba(255, 255, 255, 0.92)';

  const restBadgeBg = isDark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(5, 150, 105, 0.12)';
  const elapsedBadgeBg = isDark ? 'rgba(96, 165, 250, 0.16)' : 'rgba(29, 78, 216, 0.10)';

  const restBadgeLabel =
    restRemainingSec === null
      ? null
      : restRemainingSec > 0
        ? isZh
          ? `休息 ${formatClock(restRemainingSec)}`
          : `Rest ${formatClock(restRemainingSec)}`
        : isZh
          ? '休息结束'
          : 'Rest done';

  const webGlassStyle = isWeb
    ? ({
        ...(reduceTransparency
          ? {}
          : {
              backdropFilter: 'blur(24px) saturate(180%)',
              WebkitBackdropFilter: 'blur(24px) saturate(180%)',
            }),
        boxShadow: isDark
          ? '0 8px 22px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
          : '0 6px 18px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)',
        cursor: 'pointer',
      } as any)
    : null;

  const webTransitionStyle = isWeb
    ? ({
        transition: reducedMotion
          ? 'none'
          : `transform ${MOTION_DURATION.press}ms ${MOTION_EASE.spring}, opacity ${MOTION_DURATION.press}ms ease`,
      } as any)
    : null;

  const nativeShadowStyle = isWeb
    ? null
    : {
        shadowColor: isDark ? '#000000' : '#0B1020',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: isDark ? 0.42 : 0.14,
        shadowRadius: 14,
        elevation: 4,
      };

  const handlePress = () => {
    triggerHapticSelection();
    router.push(`/workout/${activeSessionId}` as Href);
  };

  return (
    <View pointerEvents="box-none" style={styles.root}>
      <View
        pointerEvents="box-none"
        style={[styles.shadowWrapper, { bottom: bottomOffset }, nativeShadowStyle]}
      >
        <Pressable
          onPress={handlePress}
          testID="active-workout-mini-bar"
          accessibilityRole="button"
          accessibilityLabel={isZh ? '返回进行中的训练' : 'Return to active workout'}
          style={({ pressed }) => [
            styles.pill,
            isTablet ? styles.pillTablet : null,
            {
              backgroundColor: surfaceBg,
              borderColor,
            },
            webGlassStyle,
            webTransitionStyle,
            pressed && !reducedMotion ? { transform: [{ scale: 0.97 }] } : null,
            pressed ? { opacity: 0.94 } : null,
          ]}
        >
          {!isWeb && !reduceTransparency ? (
            <BlurView
              intensity={70}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          ) : null}

          <View style={styles.left}>
            <View style={styles.statusHalo}>
              <View style={[styles.statusHaloFill, { backgroundColor: dotColor }]} />
              <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
            </View>

            <View style={styles.textColumn}>
              <Text
                numberOfLines={1}
                style={[styles.title, { color: theme.textPrimary }]}
              >
                {title}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.meta, { color: theme.textSecondary }]}
              >
                {metaLine}
              </Text>
            </View>
          </View>

          <View style={styles.right}>
            {restBadgeLabel ? (
              <View style={[styles.badge, { backgroundColor: restBadgeBg }]}>
                <Text style={[styles.badgeText, { color: theme.success }]}>
                  {restBadgeLabel}
                </Text>
              </View>
            ) : (
              <View style={[styles.badge, { backgroundColor: elapsedBadgeBg }]}>
                <Text style={[styles.badgeText, { color: theme.primary }]}>
                  {clockText}
                </Text>
              </View>
            )}

            <Text style={[styles.chevron, { color: theme.textTertiary }]}>›</Text>
          </View>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  shadowWrapper: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    borderRadius: radius.lg,
  },
  pill: {
    width: '100%',
    height: 48,
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  pillTablet: {
    maxWidth: 480,
  },
  left: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusHalo: {
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusHaloFill: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radius.full,
    opacity: 0.18,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: radius.full,
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
  },
  meta: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '400',
    marginTop: 1,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  badge: {
    height: 26,
    paddingHorizontal: 9,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  chevron: {
    fontSize: 17,
    lineHeight: 20,
    fontWeight: '700',
  },
});
