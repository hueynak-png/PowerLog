import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import { Button } from '@/src/components/ui/Button';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useOnboardingStore } from '@/src/stores/useOnboardingStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';
import { CollapsibleSettingsCard } from './CollapsibleSettingsCard';

const CHAPTER_KEYS = [
  'welcome',
  'profile',
  'programs',
  'recording',
  'analytics',
  'aiCloud',
] as const;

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
      badge={t('onboarding.settingsCardBadge')}
      badgeTone="primary"
    >
      <Button
        title={t('onboarding.replayWalkthrough')}
        variant="primary"
        size="md"
        fullWidth
        onPress={() => handleOpenStep(0)}
        testID="replay-onboarding-button"
      />

      <View style={styles.sectionBlock}>
        <Text style={styles.sectionLabel}>{t('onboarding.quickJumpTitle')}</Text>
        <View style={styles.chipsWrap}>
          {CHAPTER_KEYS.map((key, index) => (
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
              <Text style={styles.chapterChipIndex}>{index + 1}</Text>
              <Text style={styles.chapterChipLabel}>
                {t(`onboarding.steps.${key}.chipLabel`)}
              </Text>
              <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                <Path
                  d="M9 6l6 6-6 6"
                  stroke={theme.textTertiary}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.rpeCard}>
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
                    borderBottomWidth: StyleSheet.hairlineWidth,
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
    sectionBlock: {
      gap: spacing.sm,
    },
    sectionLabel: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '700',
    },
    chipsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs + 2,
    },
    chapterChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      borderRadius: radius.full,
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
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    chapterChipLabel: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    rpeCard: {
      borderRadius: radius.lg,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.sm + 2,
    },
    rpeHeader: {
      gap: 2,
    },
    rpeTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    rpeSubtitle: {
      ...typography.caption,
      color: theme.textSecondary,
      lineHeight: 17,
    },
    rpeTable: {
      gap: 0,
    },
    rpeRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      paddingVertical: spacing.sm + 2,
    },
    rpeRowLeft: {
      width: 86,
      alignItems: 'flex-start',
      gap: 4,
      flexShrink: 0,
    },
    rpePill: {
      borderRadius: radius.full,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    rpePillText: {
      ...typography.caption,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    rirText: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '700',
      paddingLeft: 2,
      fontVariant: ['tabular-nums'],
    },
    rpeRowRight: {
      flex: 1,
      gap: 2,
    },
    zoneTitle: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    zoneDesc: {
      ...typography.caption,
      color: theme.textSecondary,
      lineHeight: 17,
    },
  });
