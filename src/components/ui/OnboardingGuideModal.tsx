import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import { Button } from '@/src/components/ui/Button';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  ONBOARDING_STEPS,
  TOTAL_ONBOARDING_STEPS,
  type OnboardingStepKey,
  type OnboardingStepTone,
} from '@/src/lib/onboardingSteps';
import { useAuthStore } from '@/src/stores/useAuthStore';
import { useOnboardingStore } from '@/src/stores/useOnboardingStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

interface HighlightItem {
  title: string;
  description: string;
}

interface StyleParams {
  theme: ColorPalette;
  isDark: boolean;
  isCompact: boolean;
  isDesktop: boolean;
  isTablet: boolean;
  modalPaddingH: number;
}

function getToneColor(theme: ColorPalette, tone: OnboardingStepTone): string {
  switch (tone) {
    case 'success':
      return theme.success;
    case 'danger':
      return theme.danger;
    default:
      return theme.primary;
  }
}

function StepVectorIcon({
  stepKey,
  color,
  size = 24,
}: {
  stepKey: OnboardingStepKey;
  color: string;
  size?: number;
}) {
  const svgProps = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none' as const,
  };

  const common = {
    stroke: color,
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  switch (stepKey) {
    case 'welcome':
      // Minimalist barbell with plates
      return (
        <Svg {...svgProps}>
          <Path d="M4 12h16" {...common} />
          <Path d="M4 9.5v5" {...common} />
          <Path d="M20 9.5v5" {...common} />
          <Path d="M6.75 8.5v7" {...common} />
          <Path d="M17.25 8.5v7" {...common} />
        </Svg>
      );
    case 'profile':
      // Shield with checkmark (guardrails + baseline)
      return (
        <Svg {...svgProps}>
          <Path
            d="M12 3l7 2.8v5.5c0 4.4-2.9 8.2-7 9.7-4.1-1.5-7-5.3-7-9.7V5.8L12 3z"
            {...common}
          />
          <Path d="M9.2 11.9l2.1 2.1 3.9-4.2" {...common} />
        </Svg>
      );
    case 'programs':
      // Calendar grid with check indicator
      return (
        <Svg {...svgProps}>
          <Rect x={3.5} y={5.5} width={17} height={14.5} rx={2.5} {...common} />
          <Path d="M8 3.5v3" {...common} />
          <Path d="M16 3.5v3" {...common} />
          <Path d="M3.5 9.5h17" {...common} />
          <Path d="M8.25 15.3l2.1 2.1 4-4.3" {...common} />
        </Svg>
      );
    case 'recording':
      // Precision RPE gauge dial with indicator needle
      return (
        <Svg {...svgProps}>
          <Path d="M4.5 16a7.5 7.5 0 1 1 15 0" {...common} />
          <Path d="M12 16L16 11.4" {...common} />
          <Circle cx={12} cy={16} r={1.2} {...common} />
          <Path d="M12 8.5v1.4" {...common} />
          <Path d="M6.9 11.1l1 1" {...common} />
          <Path d="M17.1 11.1l-1 1" {...common} />
          <Path d="M8.5 19.5h7" {...common} />
        </Svg>
      );
    case 'formCheck':
      // Barbell velocity waveform + upward vector arrow (VBT)
      return (
        <Svg {...svgProps}>
          <Path
            d="M3.5 14.5h2.3l1.4-4 2 8 1.7-5.6 1.5 3.8 1.3-2h2.3"
            {...common}
          />
          <Path d="M20 13.5V6.4" {...common} />
          <Path d="M18 8.4l2-2 2 2" {...common} />
        </Svg>
      );
    case 'nutritionAnalytics':
      // Rising strength trend line + milestone node
      return (
        <Svg {...svgProps}>
          <Path d="M4 20h16" {...common} />
          <Path d="M5.5 15.8L9.7 11.7L12.7 14.1L18.8 7.9" {...common} />
          <Circle cx={18.8} cy={7.9} r={1.6} {...common} />
        </Svg>
      );
    case 'aiSync':
    default:
      // Cloud outline with clean sync arrows
      return (
        <Svg {...svgProps}>
          <Path
            d="M7.5 18h9.2a4.2 4.2 0 0 0 .6-8.35A5.5 5.5 0 0 0 6.8 8.3 3.9 3.9 0 0 0 7.5 18z"
            {...common}
          />
          <Path d="M9.6 11.9h4.6" {...common} />
          <Path d="M12.9 10.4L14.3 11.9L12.9 13.4" {...common} />
          <Path d="M14.4 14.1H9.8" {...common} />
          <Path d="M11.2 12.6L9.8 14.1L11.2 15.6" {...common} />
        </Svg>
      );
  }
}

export function OnboardingGuideModal() {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const { isDesktop, isTablet, isCompact, isWeb } = useResponsiveLayout();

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
  const dismissForSession = useOnboardingStore((state) => state.dismissForSession);

  const bodyScrollRef = useRef<ScrollView>(null);
  const chapterStripScrollRef = useRef<ScrollView>(null);
  const chapterStripWidthRef = useRef(0);
  const chipLayoutsRef = useRef<
    Partial<Record<OnboardingStepKey, { x: number; width: number }>>
  >({});

  const safeStepIndex = Math.min(TOTAL_ONBOARDING_STEPS - 1, Math.max(0, currentStep));
  const isLastStep = safeStepIndex === TOTAL_ONBOARDING_STEPS - 1;
  const modalPaddingH = isCompact ? spacing.lg : spacing.xl;

  const handleDismiss = useCallback(() => {
    triggerHapticSelection();
    void dismissOnboarding();
  }, [dismissOnboarding]);

  const handleNext = useCallback(() => {
    triggerHapticSelection();
    void nextStep();
  }, [nextStep]);

  const handlePrev = useCallback(() => {
    triggerHapticSelection();
    prevStep();
  }, [prevStep]);

  const handleJumpStep = useCallback(
    (index: number) => {
      triggerHapticSelection();
      goToStep(index);
    },
    [goToStep]
  );

  const scrollActiveChipIntoView = useCallback((stepIndex: number, animated: boolean) => {
    const step = ONBOARDING_STEPS[stepIndex];
    const layout = step ? chipLayoutsRef.current[step.key] : undefined;
    const viewportW = chapterStripWidthRef.current;

    if (!layout || viewportW <= 0 || !chapterStripScrollRef.current) {
      return;
    }

    const targetX = Math.max(0, Math.round(layout.x - (viewportW - layout.width) / 2));
    chapterStripScrollRef.current.scrollTo({ x: targetX, animated });
  }, []);

  const styles = useMemo(
    () =>
      createStyles({
        theme,
        isDark,
        isCompact,
        isDesktop,
        isTablet,
        modalPaddingH,
      }),
    [theme, isDark, isCompact, isDesktop, isTablet, modalPaddingH]
  );

  useEffect(() => {
    void hydrateAndAutoShow();
  }, [hydrateAndAutoShow, userId]);

  useEffect(() => {
    if (isVisible) {
      bodyScrollRef.current?.scrollTo({ y: 0, animated: false });
    }
  }, [currentStep, isVisible]);

  useEffect(() => {
    if (!isVisible || mode !== 'replay') {
      return;
    }

    scrollActiveChipIntoView(safeStepIndex, true);

    const timeout = setTimeout(() => {
      scrollActiveChipIntoView(safeStepIndex, true);
    }, 50);

    return () => clearTimeout(timeout);
  }, [isVisible, mode, safeStepIndex, scrollActiveChipIntoView]);

  useEffect(() => {
    if (!isWeb || !isVisible || typeof window === 'undefined') {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        handleDismiss();
        return;
      }
      if (event.key === 'ArrowLeft') {
        if (safeStepIndex > 0) {
          event.preventDefault();
          handlePrev();
        }
        return;
      }
      if (event.key === 'ArrowRight') {
        if (!isLastStep) {
          event.preventDefault();
          handleNext();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWeb, isVisible, safeStepIndex, isLastStep, handleDismiss, handlePrev, handleNext]);

  if (!isVisible) {
    return null;
  }

  const activeStep = ONBOARDING_STEPS[safeStepIndex];
  const stepKey: OnboardingStepKey = activeStep?.key ?? 'welcome';
  const stepTone: OnboardingStepTone = activeStep?.tone ?? 'primary';
  const actionRoute = activeStep?.actionRoute;
  const toneColor = getToneColor(theme, stepTone);

  const rawHighlights = t(`onboarding.steps.${stepKey}.highlights`, {
    returnObjects: true,
  });
  const highlights: HighlightItem[] = Array.isArray(rawHighlights)
    ? (rawHighlights as HighlightItem[])
    : [];

  const ctaLabel = actionRoute ? t(`onboarding.steps.${stepKey}.cta`) : null;

  const handleQuickAction = () => {
    if (!actionRoute) return;
    triggerHapticSelection();
    const target = actionRoute;
    if (mode === 'first-run' && isLastStep) {
      void completeOnboarding();
    } else {
      dismissForSession();
    }
    router.push(target as Href);
  };

  const webBackdropStyle: ViewStyle | undefined = isWeb
    ? ({
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
      } as unknown as ViewStyle)
    : undefined;

  const webCardStyle: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? '0 8px 24px rgba(0, 0, 0, 0.28)'
          : '0 12px 32px rgba(15, 23, 42, 0.12)',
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
          onPress={mode === 'replay' ? handleDismiss : undefined}
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: theme.overlay },
            webBackdropStyle,
          ]}
        />

        <View style={[styles.card, webCardStyle]}>
          {/* Sticky Top Bar */}
          <View style={styles.topBar}>
            <View style={styles.stepBadge}>
              <Text style={styles.stepBadgeText}>
                {t('onboarding.stepBadge', {
                  current: safeStepIndex + 1,
                  total: TOTAL_ONBOARDING_STEPS,
                })}
              </Text>
            </View>

            <View style={styles.segmentsRow} accessibilityRole="tablist">
              {ONBOARDING_STEPS.map((item, idx) => {
                const active = idx === safeStepIndex;
                const segmentColor =
                  idx === safeStepIndex
                    ? theme.primary
                    : idx < safeStepIndex
                      ? theme.primaryBorder
                      : theme.borderStrong;
                return (
                  <Pressable
                    key={item.key}
                    accessibilityRole="tab"
                    accessibilityLabel={t('onboarding.chapterLabel', { index: idx + 1 })}
                    accessibilityState={{ selected: active }}
                    onPress={() => handleJumpStep(idx)}
                    testID={`onboarding-segment-${item.key}`}
                    style={styles.segmentWrapper}
                  >
                    <View style={[styles.segmentBar, { backgroundColor: segmentColor }]} />
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={handleDismiss}
              testID="onboarding-dismiss-button"
              style={({ pressed }) => [styles.dismissButton, pressed && styles.pressed]}
            >
              <Text style={styles.dismissText}>
                {mode === 'first-run' ? t('onboarding.skip') : t('onboarding.close')}
              </Text>
            </Pressable>
          </View>

          {/* Replay Chapter Strip */}
          {mode === 'replay' ? (
            <View style={styles.chapterStripWrap}>
              <ScrollView
                ref={chapterStripScrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chapterStripContent}
                onLayout={(e) => {
                  chapterStripWidthRef.current = e.nativeEvent.layout.width;
                  if (isVisible && mode === 'replay') {
                    scrollActiveChipIntoView(safeStepIndex, false);
                  }
                }}
              >
                {ONBOARDING_STEPS.map((item, idx) => {
                  const selected = idx === safeStepIndex;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => handleJumpStep(idx)}
                      testID={`onboarding-replay-chip-${item.key}`}
                      onLayout={(e) => {
                        chipLayoutsRef.current[item.key] = {
                          x: e.nativeEvent.layout.x,
                          width: e.nativeEvent.layout.width,
                        };
                        if (isVisible && mode === 'replay' && idx === safeStepIndex) {
                          scrollActiveChipIntoView(safeStepIndex, false);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.chapterChip,
                        selected ? styles.chapterChipActive : styles.chapterChipInactive,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.chapterChipText,
                          selected
                            ? styles.chapterChipTextActive
                            : styles.chapterChipTextInactive,
                        ]}
                      >
                        {`${idx + 1}. ${t(`onboarding.steps.${item.key}.chipLabel`)}`}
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
              <View style={styles.eyebrowRow}>
                <StepVectorIcon stepKey={stepKey} color={toneColor} size={24} />
                <Text style={styles.eyebrowText}>
                  {t('onboarding.chapterLabel', { index: safeStepIndex + 1 })}
                </Text>
              </View>

              <Text style={styles.title}>{t(`onboarding.steps.${stepKey}.title`)}</Text>
              <Text style={styles.subtitle}>{t(`onboarding.steps.${stepKey}.subtitle`)}</Text>
            </View>

            {highlights.length > 0 ? (
              <View style={styles.highlightsList}>
                {highlights.map((item, idx) => (
                  <View
                    key={`${stepKey}-highlight-${idx}`}
                    style={[
                      styles.highlightRow,
                      idx > 0 ? styles.highlightRowDivided : null,
                    ]}
                  >
                    <Text style={[styles.highlightIndex, { color: toneColor }]}>
                      {String(idx + 1).padStart(2, '0')}
                    </Text>
                    <View style={styles.highlightTextWrap}>
                      <Text style={styles.highlightTitle}>{item.title}</Text>
                      <Text style={styles.highlightDesc}>{item.description}</Text>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {ctaLabel && actionRoute ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleQuickAction}
                testID={`onboarding-cta-${stepKey}`}
                style={({ pressed }) => [styles.quickAction, pressed && styles.pressed]}
              >
                <Text style={styles.quickActionText}>{ctaLabel}</Text>
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <Path
                    d="M5 12h14M13 6l6 6-6 6"
                    stroke={theme.primary}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
              </Pressable>
            ) : null}
          </ScrollView>

          {/* Sticky Footer */}
          <View style={styles.footer}>
            <View style={styles.footerRow}>
              {safeStepIndex > 0 ? (
                <Button
                  title={t('onboarding.back')}
                  variant="secondary"
                  size="md"
                  onPress={handlePrev}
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

            {isDesktop && isWeb ? (
              <Text style={styles.keyboardHint}>{t('onboarding.keyboardHint')}</Text>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = ({
  theme,
  isDark,
  isCompact,
  isDesktop,
  isTablet,
  modalPaddingH,
}: StyleParams) =>
  StyleSheet.create({
    overlayRoot: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: isCompact ? spacing.lg : spacing.xl,
      paddingVertical: spacing.xl,
    },
    card: {
      width: '100%',
      maxWidth: isDesktop ? 560 : isTablet ? 520 : 440,
      maxHeight: '88%',
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: isDark ? theme.borderStrong : theme.borderLight,
      backgroundColor: theme.surface,
      overflow: 'hidden',
      shadowColor: isDark ? theme.shadow : theme.shadowMedium,
      shadowOffset: { width: 0, height: isDark ? 8 : 12 },
      shadowOpacity: 1,
      shadowRadius: isDark ? 12 : 20,
      elevation: isDark ? 6 : 12,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: modalPaddingH,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
    },
    stepBadge: {
      borderRadius: radius.xs,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepBadgeText: {
      ...typography.caption,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      color: theme.textSecondary,
    },
    segmentsRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
    },
    segmentWrapper: {
      flex: 1,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    segmentBar: {
      width: '100%',
      height: 4,
      borderRadius: radius.xs,
    },
    dismissButton: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dismissText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    chapterStripWrap: {
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
      paddingVertical: spacing.sm,
    },
    chapterStripContent: {
      paddingHorizontal: modalPaddingH,
      gap: spacing.sm,
      alignItems: 'center',
    },
    chapterChip: {
      borderRadius: radius.sm,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      minHeight: isDesktop ? 40 : 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chapterChipActive: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    chapterChipInactive: {
      backgroundColor: theme.surfaceSecondary,
      borderColor: theme.border,
    },
    chapterChipText: {
      ...typography.caption,
      fontVariant: ['tabular-nums'],
    },
    chapterChipTextActive: {
      fontWeight: '600',
      color: theme.primary,
    },
    chapterChipTextInactive: {
      fontWeight: '500',
      color: theme.textSecondary,
    },
    bodyScroll: {
      flexShrink: 1,
    },
    bodyContent: {
      paddingHorizontal: modalPaddingH,
      paddingTop: spacing.lg,
      paddingBottom: spacing.lg,
      gap: spacing.lg,
    },
    heroBlock: {
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    eyebrowRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    eyebrowText: {
      ...typography.caption,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      color: theme.textTertiary,
    },
    title: {
      ...typography.title2,
      fontWeight: '700',
      color: theme.textPrimary,
    },
    subtitle: {
      ...typography.subhead,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    highlightsList: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    highlightRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    highlightRowDivided: {
      borderTopWidth: 1,
      borderTopColor: theme.divider,
    },
    highlightIndex: {
      width: 24,
      ...typography.caption,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      lineHeight: 20,
    },
    highlightTextWrap: {
      flex: 1,
      gap: spacing.xs,
    },
    highlightTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    highlightDesc: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    quickAction: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.md,
      borderWidth: 1,
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    quickActionText: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.primary,
    },
    footer: {
      paddingHorizontal: modalPaddingH,
      paddingVertical: spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.divider,
      backgroundColor: theme.surface,
      gap: spacing.sm,
    },
    footerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    nextButton: {
      flex: 1,
    },
    keyboardHint: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      textAlign: 'center',
    },
    pressed: {
      opacity: 0.76,
    },
  });
