import { useEffect, useMemo, useRef } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/src/components/ui/Button';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useAuthStore } from '@/src/stores/useAuthStore';
import {
  TOTAL_ONBOARDING_STEPS,
  useOnboardingStore,
} from '@/src/stores/useOnboardingStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

type StepKey = 'welcome' | 'profile' | 'programs' | 'recording' | 'analytics' | 'aiCloud';

interface StepConfig {
  key: StepKey;
  actionRoute?: Href;
  getTint: (theme: ColorPalette) => {
    fg: string;
    bg: string;
    border: string;
  };
}

const STEP_CONFIGS: StepConfig[] = [
  {
    key: 'welcome',
    getTint: (theme) => ({
      fg: theme.primary,
      bg: theme.primarySoft,
      border: theme.primaryBorder,
    }),
  },
  {
    key: 'profile',
    actionRoute: '/(tabs)/settings',
    getTint: (theme) => ({
      fg: theme.accent,
      bg: theme.accentSoft,
      border: theme.accentBorder,
    }),
  },
  {
    key: 'programs',
    actionRoute: '/(tabs)/program',
    getTint: (theme) => ({
      fg: theme.volume,
      bg: theme.primarySoft,
      border: theme.primaryBorder,
    }),
  },
  {
    key: 'recording',
    getTint: (theme) => ({
      fg: theme.warning,
      bg: theme.warningSoft,
      border: theme.warningBorder,
    }),
  },
  {
    key: 'analytics',
    actionRoute: '/(tabs)/analytics',
    getTint: (theme) => ({
      fg: theme.recovery,
      bg: theme.successSoft,
      border: theme.successBorder,
    }),
  },
  {
    key: 'aiCloud',
    actionRoute: '/(tabs)/settings',
    getTint: (theme) => ({
      fg: theme.coach,
      bg: theme.coachSoft,
      border: theme.coachBorder,
    }),
  },
];

interface HighlightItem {
  title: string;
  description: string;
}

function StepVectorIcon({ stepIndex, color }: { stepIndex: number; color: string }) {
  switch (stepIndex) {
    case 0:
      // Welcome: barbell + sparkle command center
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Path
            d="M4 9v6M7 7v10M17 7v10M20 9v6M7 12h10"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M12 3l1.1 2.4L15.5 6.5l-2.4 1.1L12 10l-1.1-2.4L8.5 6.5l2.4-1.1L12 3z"
            fill={color}
          />
        </Svg>
      );
    case 1:
      // 1RM, Bodyweight & SSOT shield + user
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 2.5l7 3v5.6c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V5.5l7-3z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Circle cx={12} cy={10} r={2.3} stroke={color} strokeWidth={1.8} />
          <Path
            d="M8.5 16.2c.8-1.5 2-2.2 3.5-2.2s2.7.7 3.5 2.2"
            stroke={color}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 2:
      // Programs & Calendar
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Rect
            x={3.5}
            y={5}
            width={17}
            height={15.5}
            rx={3}
            stroke={color}
            strokeWidth={1.9}
          />
          <Path
            d="M8 3v3.5M16 3v3.5M3.5 9.5h17"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
          <Path
            d="M8 13.5h3M13 13.5h3M8 16.8h5"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 3:
      // Live Recording, RPE gauge & Pain shield
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Path
            d="M4.5 15.5a7.5 7.5 0 1 1 15 0"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Path
            d="M12 15.5l3.8-4.5"
            stroke={color}
            strokeWidth={2.1}
            strokeLinecap="round"
          />
          <Circle cx={12} cy={15.5} r={1.6} fill={color} />
          <Path
            d="M8 19.5h8"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
        </Svg>
      );
    case 4:
      // Nutrition & Analytics curve
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Path
            d="M4 18.5h16"
            stroke={color}
            strokeWidth={1.9}
            strokeLinecap="round"
          />
          <Path
            d="M5.5 15l4-4.2 3.2 2.4 5.8-6.7"
            stroke={color}
            strokeWidth={2.1}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx={18.5} cy={6.5} r={1.7} fill={color} />
          <Line x1={5.5} y1={18.5} x2={5.5} y2={15} stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        </Svg>
      );
    default:
      // AI Coach & Cloud Sync
      return (
        <Svg width={30} height={30} viewBox="0 0 24 24" fill="none">
          <Path
            d="M7.5 18h9.2a4.2 4.2 0 0 0 .6-8.35A5.5 5.5 0 0 0 6.8 8.3 3.9 3.9 0 0 0 7.5 18z"
            stroke={color}
            strokeWidth={1.9}
            strokeLinejoin="round"
          />
          <Path
            d="M12 10.5l.85 1.85 1.85.85-1.85.85L12 15.9l-.85-1.85-1.85-.85 1.85-.85L12 10.5z"
            fill={color}
          />
        </Svg>
      );
  }
}

export function OnboardingGuideModal() {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';

  const userId = useAuthStore((state) => state.userId);
  const isVisible = useOnboardingStore((state) => state.isVisible);
  const currentStep = useOnboardingStore((state) => state.currentStep);
  const mode = useOnboardingStore((state) => state.mode);
  const hydrateAndAutoShow = useOnboardingStore((state) => state.hydrateAndAutoShow);
  const nextStep = useOnboardingStore((state) => state.nextStep);
  const prevStep = useOnboardingStore((state) => state.prevStep);
  const goToStep = useOnboardingStore((state) => state.goToStep);
  const completeOnboarding = useOnboardingStore((state) => state.completeOnboarding);
  const dismissOnboarding = useOnboardingStore((state) => state.dismissOnboarding);

  const bodyScrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    void hydrateAndAutoShow();
  }, [hydrateAndAutoShow, userId]);

  useEffect(() => {
    if (isVisible) {
      bodyScrollRef.current?.scrollTo({ y: 0, animated: false });
    }
  }, [currentStep, isVisible]);

  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  if (!isVisible) {
    return null;
  }

  const safeStepIndex = Math.min(TOTAL_ONBOARDING_STEPS - 1, Math.max(0, currentStep));
  const stepConfig = STEP_CONFIGS[safeStepIndex];
  const tint = stepConfig.getTint(theme);
  const isLastStep = safeStepIndex === TOTAL_ONBOARDING_STEPS - 1;
  const progressPct = ((safeStepIndex + 1) / TOTAL_ONBOARDING_STEPS) * 100;

  const rawHighlights = t(`onboarding.steps.${stepConfig.key}.highlights`, {
    returnObjects: true,
  });
  const highlights: HighlightItem[] = Array.isArray(rawHighlights)
    ? (rawHighlights as HighlightItem[])
    : [];

  const ctaLabel = stepConfig.actionRoute
    ? t(`onboarding.steps.${stepConfig.key}.cta`)
    : null;

  const handleDismiss = () => {
    triggerHapticSelection();
    void dismissOnboarding();
  };

  const handleNext = () => {
    triggerHapticSelection();
    void nextStep();
  };

  const handlePrev = () => {
    triggerHapticSelection();
    prevStep();
  };

  const handleJumpStep = (index: number) => {
    triggerHapticSelection();
    goToStep(index);
  };

  const handleQuickAction = () => {
    if (!stepConfig.actionRoute) return;
    triggerHapticSelection();
    const target = stepConfig.actionRoute;
    if (mode === 'first-run') {
      void completeOnboarding();
    } else {
      void dismissOnboarding();
    }
    router.push(target);
  };

  const webBackdropStyle: ViewStyle | undefined = isWeb
    ? ({
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
      } as unknown as ViewStyle)
    : undefined;

  const webCardStyle: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 24px 64px rgba(0, 0, 0, 0.62)'
          : '0 24px 60px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06)',
      } as unknown as ViewStyle)
    : undefined;

  return (
    <Modal
      visible={isVisible}
      transparent
      animationType="fade"
      onRequestClose={handleDismiss}
      statusBarTranslucent
    >
      <View style={styles.overlayRoot} testID="onboarding-guide-modal">
        <Pressable
          accessible={false}
          onPress={handleDismiss}
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: theme.overlay },
            webBackdropStyle,
          ]}
        />

        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.surface,
              borderColor: theme.borderLight,
              shadowColor: theme.shadowMedium,
            },
            webCardStyle,
          ]}
        >
          {/* Sticky Top Bar */}
          <View style={styles.topBar}>
            <View
              style={[
                styles.stepBadge,
                {
                  backgroundColor: theme.primarySoft,
                  borderColor: theme.primaryBorder,
                },
              ]}
            >
              <Text style={[styles.stepBadgeText, { color: theme.primary }]}>
                {t('onboarding.stepBadge', {
                  current: safeStepIndex + 1,
                  total: TOTAL_ONBOARDING_STEPS,
                })}
              </Text>
            </View>

            <View style={styles.dotsRow} accessibilityRole="tablist">
              {STEP_CONFIGS.map((item, idx) => {
                const active = idx === safeStepIndex;
                return (
                  <Pressable
                    key={item.key}
                    accessibilityRole="button"
                    accessibilityLabel={t('onboarding.chapterLabel', { index: idx + 1 })}
                    accessibilityState={{ selected: active }}
                    onPress={() => handleJumpStep(idx)}
                    hitSlop={6}
                    style={[
                      styles.dot,
                      {
                        backgroundColor: active ? theme.primary : theme.borderStrong,
                        width: active ? 20 : 7,
                      },
                    ]}
                  />
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={handleDismiss}
              hitSlop={8}
              testID="onboarding-dismiss-button"
              style={({ pressed }) => [
                styles.dismissPill,
                { backgroundColor: theme.surfaceMuted },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.dismissText, { color: theme.textSecondary }]}>
                {mode === 'first-run' ? t('onboarding.skip') : t('onboarding.close')}
              </Text>
            </Pressable>
          </View>

          {/* Slim Progress Bar */}
          <View style={[styles.progressTrack, { backgroundColor: theme.surfaceMuted }]}>
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: theme.primary,
                  width: `${progressPct}%`,
                },
              ]}
            />
          </View>

          {/* Replay Chapter Strip */}
          {mode === 'replay' ? (
            <View style={[styles.chapterStripWrap, { borderBottomColor: theme.divider }]}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chapterStripContent}
              >
                {STEP_CONFIGS.map((item, idx) => {
                  const selected = idx === safeStepIndex;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => handleJumpStep(idx)}
                      style={({ pressed }) => [
                        styles.chapterPill,
                        {
                          backgroundColor: selected ? theme.primarySoft : theme.surfaceMuted,
                          borderColor: selected ? theme.primaryBorder : theme.borderLight,
                        },
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.chapterPillText,
                          { color: selected ? theme.primary : theme.textSecondary },
                        ]}
                      >
                        {idx + 1}. {t(`onboarding.steps.${item.key}.chipLabel`)}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          {/* Scrollable Step Body */}
          <ScrollView
            ref={bodyScrollRef}
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.heroBlock}>
              <View
                style={[
                  styles.iconBadge,
                  {
                    backgroundColor: tint.bg,
                    borderColor: tint.border,
                  },
                ]}
              >
                <StepVectorIcon stepIndex={safeStepIndex} color={tint.fg} />
              </View>

              <Text style={[styles.title, { color: theme.textPrimary }]}>
                {t(`onboarding.steps.${stepConfig.key}.title`)}
              </Text>
              <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
                {t(`onboarding.steps.${stepConfig.key}.subtitle`)}
              </Text>
            </View>

            <View style={styles.highlightsList}>
              {highlights.map((item, idx) => (
                <View
                  key={`${stepConfig.key}-highlight-${idx}`}
                  style={[
                    styles.highlightCard,
                    {
                      backgroundColor: theme.surfaceSecondary,
                      borderColor: theme.borderLight,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.highlightIndex,
                      {
                        backgroundColor: tint.bg,
                        borderColor: tint.border,
                      },
                    ]}
                  >
                    <Text style={[styles.highlightIndexText, { color: tint.fg }]}>
                      {idx + 1}
                    </Text>
                  </View>
                  <View style={styles.highlightTextWrap}>
                    <Text style={[styles.highlightTitle, { color: theme.textPrimary }]}>
                      {item.title}
                    </Text>
                    <Text style={[styles.highlightDesc, { color: theme.textSecondary }]}>
                      {item.description}
                    </Text>
                  </View>
                </View>
              ))}
            </View>

            {ctaLabel && stepConfig.actionRoute ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleQuickAction}
                testID={`onboarding-cta-${stepConfig.key}`}
                style={({ pressed }) => [
                  styles.quickActionLink,
                  {
                    backgroundColor: theme.primarySoft,
                    borderColor: theme.primaryBorder,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.quickActionText, { color: theme.primary }]}>
                  {ctaLabel}
                </Text>
                <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                  <Path
                    d="M5 12h14M13 6l6 6-6 6"
                    stroke={theme.primary}
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
              </Pressable>
            ) : null}
          </ScrollView>

          {/* Sticky Footer */}
          <View
            style={[
              styles.footer,
              {
                borderTopColor: theme.divider,
                backgroundColor: theme.surface,
              },
            ]}
          >
            {safeStepIndex > 0 ? (
              <Button
                title={t('onboarding.back')}
                variant="secondary"
                size="md"
                onPress={handlePrev}
                style={styles.backButton}
                testID="onboarding-prev-button"
              />
            ) : null}
            <Button
              title={
                isLastStep
                  ? mode === 'first-run'
                    ? t('onboarding.getStarted')
                    : t('onboarding.finish')
                  : t('onboarding.next')
              }
              variant="primary"
              size="md"
              onPress={handleNext}
              style={styles.nextButton}
              testID="onboarding-next-button"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: ColorPalette, isDark: boolean) =>
  StyleSheet.create({
    overlayRoot: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.xl,
    },
    card: {
      width: '100%',
      maxWidth: 460,
      maxHeight: '88%',
      borderRadius: radius.xl,
      borderWidth: isDark ? 1 : StyleSheet.hairlineWidth,
      shadowOffset: { width: 0, height: 18 },
      shadowOpacity: 1,
      shadowRadius: 36,
      elevation: 14,
      overflow: 'hidden',
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.lg,
      paddingBottom: spacing.sm + 2,
    },
    stepBadge: {
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 4,
    },
    stepBadgeText: {
      ...typography.caption,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    dotsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      flex: 1,
    },
    dot: {
      height: 7,
      borderRadius: radius.full,
    },
    dismissPill: {
      borderRadius: radius.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
      minHeight: 30,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dismissText: {
      ...typography.caption,
      fontWeight: '700',
    },
    progressTrack: {
      height: 3,
      width: '100%',
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    chapterStripWrap: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      paddingVertical: spacing.sm,
    },
    chapterStripContent: {
      paddingHorizontal: spacing.lg,
      gap: spacing.xs + 2,
      alignItems: 'center',
    },
    chapterPill: {
      borderRadius: radius.sm,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    chapterPillText: {
      ...typography.caption,
      fontWeight: '700',
    },
    bodyScroll: {
      flexShrink: 1,
    },
    bodyContent: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.lg,
      paddingBottom: spacing.md,
      gap: spacing.md,
    },
    heroBlock: {
      alignItems: 'flex-start',
      gap: spacing.xs + 2,
    },
    iconBadge: {
      width: 56,
      height: 56,
      borderRadius: radius.lg,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.xs,
    },
    title: {
      ...typography.title2,
      color: theme.textPrimary,
    },
    subtitle: {
      ...typography.subhead,
      color: theme.textSecondary,
      lineHeight: 21,
    },
    highlightsList: {
      gap: spacing.sm + 2,
    },
    highlightCard: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      padding: spacing.md,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
    },
    highlightIndex: {
      width: 24,
      height: 24,
      borderRadius: radius.xs,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
      flexShrink: 0,
    },
    highlightIndexText: {
      ...typography.caption,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    highlightTextWrap: {
      flex: 1,
      gap: 3,
    },
    highlightTitle: {
      ...typography.subhead,
      fontWeight: '700',
    },
    highlightDesc: {
      ...typography.footnote,
      lineHeight: 19,
    },
    quickActionLink: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs + 2,
      paddingVertical: 11,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.md,
      borderWidth: 1,
      marginTop: spacing.xs,
    },
    quickActionText: {
      ...typography.footnote,
      fontWeight: '700',
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm + 2,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    backButton: {
      flex: 1,
    },
    nextButton: {
      flex: 1.4,
    },
    pressed: {
      opacity: 0.76,
    },
  });
