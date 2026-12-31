import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import { Button } from '@/src/components/ui/Button';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  ONBOARDING_STEP_KEYS,
  TOTAL_ONBOARDING_STEPS,
} from '@/src/lib/onboardingSteps';
import { useOnboardingStore } from '@/src/stores/useOnboardingStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

type RpeRowKey = 'rpe10' | 'rpe89' | 'rpe7' | 'rpe6';

interface RpeRowConfig {
  key: RpeRowKey;
  getBadgeColors: (theme: ColorPalette) => {
    fg: string;
    bg: string;
    border: string;
  };
}

const RPE_ROWS: RpeRowConfig[] = [
  {
    key: 'rpe10',
    getBadgeColors: (theme) => ({
      fg: theme.rpeHigh,
      bg: theme.dangerSoft,
      border: theme.dangerBorder,
    }),
  },
  {
    key: 'rpe89',
    getBadgeColors: (theme) => ({
      fg: theme.rpeMedium,
      bg: theme.warningSoft,
      border: theme.warningBorder,
    }),
  },
  {
    key: 'rpe7',
    getBadgeColors: (theme) => ({
      fg: theme.primary,
      bg: theme.primarySoft,
      border: theme.primaryBorder,
    }),
  },
  {
    key: 'rpe6',
    getBadgeColors: (theme) => ({
      fg: theme.rpeLow,
      bg: theme.successSoft,
      border: theme.successBorder,
    }),
  },
];

export function GuideAndTutorialSection() {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const openTutorial = useOnboardingStore((state) => state.openTutorial);
  const styles = useMemo(() => createStyles(theme), [theme]);

  const handleOpenStep = (stepIndex: number) => {
    triggerHapticSelection();
    openTutorial(stepIndex);
  };

  return (
    <CollapsibleSettingsCard
      title={t('onboarding.settingsCardTitle')}
      summary={t('onboarding.settingsCardSummary')}
      badge={t('onboarding.settingsCardBadge', { count: TOTAL_ONBOARDING_STEPS })}
      badgeTone="primary"
    >
      <Button
        title={t('onboarding.replayWalkthrough')}
        variant="primary"
        size="md"
        style={styles.replayButton}
        onPress={() => handleOpenStep(0)}
        testID="replay-onboarding-button"
      />

      <View style={styles.sectionBlock}>
        <Text style={styles.sectionLabel}>{t('onboarding.quickJumpTitle')}</Text>
        <View style={styles.chipsWrap}>
          {ONBOARDING_STEP_KEYS.map((key, index) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              onPress={() => handleOpenStep(index)}
              testID={`onboarding-chapter-chip-${index}`}
              style={({ pressed }) => [
                styles.chapterChip,
                pressed && styles.chipPressed,
              ]}
            >
              <Text style={styles.chapterChipIndex}>
                {String(index + 1).padStart(2, '0')}
              </Text>
              <Text style={styles.chapterChipLabel}>
                {t(`onboarding.steps.${key}.chipLabel`)}
              </Text>
              <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                <Path
                  d="M9 6l6 6-6 6"
                  stroke={theme.textTertiary}
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.rpeBlock}>
        <View style={styles.rpeHeader}>
          <Text style={styles.rpeTitle}>{t('onboarding.rpeGuideTitle')}</Text>
          <Text style={styles.rpeSubtitle}>{t('onboarding.rpeGuideSubtitle')}</Text>
        </View>

        <View style={styles.rpeTable}>
          {RPE_ROWS.map((row, index) => {
            const badgeColors = row.getBadgeColors(theme);
            const isLast = index === RPE_ROWS.length - 1;
            return (
              <View
                key={row.key}
                style={[
                  styles.rpeRow,
                  !isLast && {
                    borderBottomWidth: 1,
                    borderBottomColor: theme.divider,
                  },
                ]}
              >
                <View style={styles.rpeRowLeft}>
                  <View
                    style={[
                      styles.rpePill,
                      {
                        backgroundColor: badgeColors.bg,
                        borderColor: badgeColors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.rpePillText, { color: badgeColors.fg }]}>
                      {t(`onboarding.rpeRows.${row.key}.rpe`)}
                    </Text>
                  </View>
                  <Text style={styles.rirText}>
                    {t(`onboarding.rpeRows.${row.key}.rir`)}
                  </Text>
                </View>

                <View style={styles.rpeRowRight}>
                  <Text style={styles.zoneTitle}>
                    {t(`onboarding.rpeRows.${row.key}.zone`)}
                  </Text>
                  <Text style={styles.zoneDesc}>
                    {t(`onboarding.rpeRows.${row.key}.desc`)}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    </CollapsibleSettingsCard>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    replayButton: {
      width: '100%',
      maxWidth: 360,
      alignSelf: 'flex-start',
    },
    sectionBlock: {
      gap: spacing.sm,
    },
    sectionLabel: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '500',
    },
    chipsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    chapterChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    chipPressed: {
      opacity: 0.74,
      backgroundColor: theme.surfaceMuted,
    },
    chapterChipIndex: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    chapterChipLabel: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    rpeBlock: {
      borderTopWidth: 1,
      borderTopColor: theme.divider,
      paddingTop: spacing.lg,
      gap: spacing.md,
    },
    rpeHeader: {
      gap: spacing.xs,
    },
    rpeTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    rpeSubtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '400',
    },
    rpeTable: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    rpeRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
    },
    rpeRowLeft: {
      minWidth: 96,
      alignItems: 'flex-start',
      gap: spacing.xs,
      flexShrink: 0,
    },
    rpePill: {
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    rpePillText: {
      ...typography.caption,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    rirText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    rpeRowRight: {
      flex: 1,
      gap: spacing.xs,
    },
    zoneTitle: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    zoneDesc: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '400',
    },
  });
