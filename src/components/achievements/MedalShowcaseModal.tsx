/**
 * MedalShowcaseModal — top-layer floating 3D medal inspection overlay.
 *
 * Presents a single Strength Milestone as a machined-metal medal floating over
 * a dark frosted backdrop (Apple Fitness Awards style). The medal can be
 * flipped to reveal its reverse engraving, locked milestones can be pinned to
 * the "next up" dock, and a compact detail card below the stage surfaces the
 * earned date / recorded value (unlocked) or the remaining delta (locked).
 */

import { useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useColorScheme } from '@/components/useColorScheme';
import { NavIcon } from '@/src/components/ui/NavIcons';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  formatMilestoneDelta,
  formatMilestoneValue,
} from '@/src/features/achievements/formatters';
import type { EvaluatedAchievement } from '@/src/lib/achievements';
import { Medal3DStage } from './Medal3DStage';
import { getMedalDesignSpec } from './medalThemes';
import { useThemeColors, radius, spacing, typography } from '@/src/theme';

export interface MedalShowcaseModalProps {
  /** Achievement to inspect; when `null` the overlay renders nothing. */
  achievement: EvaluatedAchievement | null;
  /** Visibility flag for the modal. */
  visible: boolean;
  /** Dismiss handler (backdrop press, close button, hardware back, Escape). */
  onClose: () => void;
  /** Whether the inspected (locked) milestone is currently pinned. */
  isPinned?: boolean;
  /** Toggle pin state for a locked milestone. */
  onTogglePin?: (id: string) => void;
}

type MedalFacing = 'front' | 'back';

/** Minimal structural typing for the web keydown payload (no DOM lib needed). */
interface WebKeyEvent {
  key?: string;
  preventDefault?: () => void;
}

interface WebKeyTarget {
  addEventListener?: (
    type: string,
    listener: (event: WebKeyEvent) => void,
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (event: WebKeyEvent) => void,
  ) => void;
}

/** `backdropFilter` is web-only and absent from the RN style typings. */
const WEB_BACKDROP_STYLE: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
      } as unknown as ViewStyle)
    : undefined;

export function MedalShowcaseModal({
  achievement,
  visible,
  onClose,
  isPinned = false,
  onTogglePin,
}: MedalShowcaseModalProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const colorScheme = useColorScheme();

  const [flipTrigger, setFlipTrigger] = useState(0);
  const [facing, setFacing] = useState<MedalFacing>('front');

  const definitionId = achievement?.definition.id ?? null;

  // Always restart the medal face-forward when a different milestone opens.
  useEffect(() => {
    setFacing('front');
  }, [definitionId]);

  // Keyboard dismissal on web.
  useEffect(() => {
    if (!visible || Platform.OS !== 'web') {
      return;
    }

    const target = globalThis as unknown as WebKeyTarget;
    if (typeof target.addEventListener !== 'function') {
      return;
    }

    const handleKeyDown = (event: WebKeyEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault?.();
        onClose();
      }
    };

    target.addEventListener('keydown', handleKeyDown);
    return () => {
      target.removeEventListener?.('keydown', handleKeyDown);
    };
  }, [visible, onClose]);

  if (!achievement) {
    return null;
  }

  const spec = getMedalDesignSpec(achievement.definition.id);
  const unit = achievement.definition.unit;

  const formattedCurrent = formatMilestoneValue(
    achievement.currentValue,
    unit,
    t,
  );
  const formattedTarget = formatMilestoneValue(
    achievement.targetValue,
    unit,
    t,
  );
  const delta = formatMilestoneDelta(
    achievement.currentValue,
    achievement.targetValue,
    unit,
    t,
  );

  const progressPct =
    Math.max(0, Math.min(1, Number.isFinite(achievement.progress) ? achievement.progress : 0)) * 100;
  const progressWidth = `${progressPct}%` as DimensionValue;

  const handleFlip = () => {
    triggerHapticSelection();
    setFlipTrigger((value) => value + 1);
  };

  const handleTogglePin = () => {
    if (!onTogglePin) {
      return;
    }
    triggerHapticSelection();
    onTogglePin(achievement.definition.id);
  };

  const showPinButton = !achievement.unlocked && Boolean(onTogglePin);
  const needsBodyweight =
    !achievement.unlocked && achievement.missingRequirement === 'bodyweight';

  const sheetShadowStyle: ViewStyle = {
    shadowColor: '#000000',
    shadowOpacity: colorScheme === 'dark' ? 0.55 : 0.4,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 18 },
    elevation: 24,
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={[styles.backdrop, WEB_BACKDROP_STYLE]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        <View style={styles.sheet}>
          <View style={styles.sheetContent}>
            {/* Top chrome: engraved serial + circular close */}
            <View style={styles.chromeRow}>
              <Text style={styles.serialCode}>{spec.code}</Text>
              <Pressable
                onPress={onClose}
                style={styles.closeButton}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                testID="medal-showcase-close"
              >
                <Text style={styles.closeIcon}>✕</Text>
              </Pressable>
            </View>

            {/* Floating 3D medal stage */}
            <View style={styles.stageWrap}>
              <Medal3DStage
                spec={spec}
                unlocked={achievement.unlocked}
                size={216}
                isDark={true}
                achievedDate={achievement.achievedDate}
                formattedValue={formattedCurrent}
                progressPct={progressPct}
                verifiedLabel={t('achievements.showcase.verifiedStamp')}
                lockedLabel={t('achievements.showcase.lockedStamp')}
                flipTrigger={flipTrigger}
                onFacingChange={setFacing}
              />
            </View>

            <Text style={styles.dragHint}>
              {t('achievements.showcase.dragHint')}
            </Text>

            {/* Compact action row */}
            <View style={styles.actionRow}>
              <Pressable
                onPress={handleFlip}
                style={[styles.actionButton, styles.flipButton]}
                accessibilityRole="button"
                testID="medal-showcase-flip"
              >
                <Text style={styles.actionLabel}>
                  {facing === 'front'
                    ? t('achievements.showcase.flipToBack')
                    : t('achievements.showcase.flipToFront')}
                </Text>
              </Pressable>

              {showPinButton ? (
                <Pressable
                  onPress={handleTogglePin}
                  style={[styles.actionButton, styles.pinButton]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(isPinned) }}
                  testID="medal-showcase-pin"
                >
                  <NavIcon
                    name="pin"
                    size={15}
                    focused={Boolean(isPinned)}
                    color={isPinned ? '#60A5FA' : '#E2E8F0'}
                  />
                  <Text style={styles.actionLabel}>
                    {isPinned
                      ? t('achievements.unpinAction')
                      : t('achievements.pinAction')}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {/* Bottom detail card */}
            <View
              style={[
                styles.detailCard,
                sheetShadowStyle,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <View
                style={[
                  styles.statusBadge,
                  {
                    backgroundColor: achievement.unlocked
                      ? theme.successSoft
                      : theme.surfaceMuted,
                    borderColor: achievement.unlocked
                      ? theme.successBorder
                      : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.statusText,
                    {
                      color: achievement.unlocked
                        ? theme.success
                        : theme.textSecondary,
                    },
                  ]}
                >
                  {achievement.unlocked
                    ? t('achievements.status.unlocked')
                    : t('achievements.status.locked')}
                </Text>
              </View>

              <Text
                style={[
                  typography.title3,
                  styles.title,
                  { color: theme.textPrimary },
                ]}
              >
                {t(achievement.definition.titleKey)}
              </Text>

              <Text
                style={[
                  typography.footnote,
                  styles.description,
                  { color: theme.textSecondary },
                ]}
              >
                {t(achievement.definition.descriptionKey)}
              </Text>

              <View style={[styles.metrics, { borderTopColor: theme.divider }]}>
                {achievement.unlocked ? (
                  <View style={styles.metricsRow}>
                    <View style={styles.metricColumn}>
                      <Text
                        style={[
                          styles.metricLabel,
                          { color: theme.textTertiary },
                        ]}
                      >
                        {t('achievements.showcase.earnedDateLabel')}
                      </Text>
                      <Text
                        style={[
                          typography.subhead,
                          styles.metricValue,
                          { color: theme.textPrimary },
                        ]}
                      >
                        {achievement.achievedDate ?? '—'}
                      </Text>
                    </View>

                    <View style={styles.metricColumn}>
                      <Text
                        style={[
                          styles.metricLabel,
                          { color: theme.textTertiary },
                        ]}
                      >
                        {t('achievements.showcase.recordedValueLabel')}
                      </Text>
                      <Text
                        style={[
                          typography.subhead,
                          styles.metricValue,
                          { color: theme.textPrimary },
                        ]}
                      >
                        {formattedCurrent}
                      </Text>
                    </View>
                  </View>
                ) : needsBodyweight ? (
                  <Text style={[styles.warningText, { color: theme.warning }]}>
                    {t('achievements.status.needBodyweight')}
                  </Text>
                ) : (
                  <View>
                    <View
                      style={[
                        styles.progressTrack,
                        { backgroundColor: theme.surfaceMuted },
                      ]}
                    >
                      <View
                        style={[
                          styles.progressFill,
                          { backgroundColor: theme.primary, width: progressWidth },
                        ]}
                      />
                    </View>

                    <View style={styles.progressRow}>
                      <Text
                        style={[
                          typography.footnote,
                          styles.progressValue,
                          { color: theme.textPrimary },
                        ]}
                      >
                        {`${formattedCurrent} / ${formattedTarget}`}
                      </Text>
                      <Text
                        style={[
                          typography.footnote,
                          styles.progressRemaining,
                          { color: theme.textSecondary },
                        ]}
                      >
                        {t('achievements.remaining', { delta })}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(8, 10, 15, 0.76)',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xl,
  },
  sheet: {
    width: '100%',
    maxWidth: 440,
    alignItems: 'center',
  },
  sheetContent: {
    width: '100%',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  chromeRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  serialCode: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 1.4,
    color: '#CBD5E1',
    fontVariant: ['tabular-nums'],
  },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  closeIcon: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 18,
  },
  stageWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  dragHint: {
    fontSize: 12,
    color: 'rgba(226,232,240,0.72)',
    marginTop: spacing.sm,
    textAlign: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  actionButton: {
    minHeight: 40,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  flipButton: {
    paddingHorizontal: spacing.lg,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  pinButton: {
    paddingHorizontal: spacing.md,
    gap: spacing.xs,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  actionLabel: {
    color: '#F8FAFC',
    fontWeight: '600',
    fontSize: 13,
  },
  detailCard: {
    width: '100%',
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
    marginTop: spacing.lg,
  },
  statusBadge: {
    alignSelf: 'flex-start',
    borderRadius: radius.xs,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  title: {
    fontWeight: '700',
    marginTop: spacing.sm,
  },
  description: {
    fontWeight: '400',
    marginTop: spacing.xs,
  },
  metrics: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.md,
    paddingTop: spacing.md,
  },
  metricsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  metricColumn: {
    flex: 1,
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  metricValue: {
    fontWeight: '600',
    marginTop: spacing.xs,
    fontVariant: ['tabular-nums'],
  },
  warningText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: radius.xs,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.xs,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  progressValue: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  progressRemaining: {
    fontWeight: '400',
  },
});
