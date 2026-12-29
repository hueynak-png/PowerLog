import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import i18n from '@/src/i18n';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import { ExerciseDemoModal, ExerciseMediaThumb } from './ExerciseMediaPreview';

const categoryLabelsZh: Record<string, string> = {
  barbell: '杠铃',
  dumbbell: '哑铃',
  machine: '器械',
  cable: '绳索',
  bodyweight: '自重',
  kettlebell: '壶铃',
  band: '弹力带',
  specialty_bar: '特种杠',
  competition: '主项',
  variation: '变式',
  accessory: '辅助',
};

const muscleLabelsZh: Record<string, string> = {
  quads: '股四头肌',
  glutes: '臀部',
  hamstrings: '腘绳肌',
  chest: '胸肌',
  upper_chest: '上胸',
  triceps: '肱三头肌',
  shoulders: '肩部',
  front_delt: '前束',
  side_delt: '中束',
  rear_delt: '后束',
  back: '背部',
  lats: '背阔肌',
  traps: '斜方',
  biceps: '肱二头肌',
  core: '核心',
  abs: '腹肌',
  calves: '小腿',
  forearms: '前臂',
  lower_back: '下背',
  upper_back: '上背',
  adductors: '内收肌',
  abductors: '外展肌',
  hip_flexors: '髋屈肌',
  obliques: '腹斜肌',
};

export interface ExerciseCardMenuAction {
  id: string;
  label: string;
  icon?: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

export interface ExerciseCardProps {
  exerciseNameEn: string;
  exerciseNameZh: string;
  category?: string;
  muscleGroups?: string[];
  plannedSummary?: string;
  progress?: string;
  isExpanded: boolean;
  onToggle: () => void;
  headerAction?: React.ReactNode;
  menuActions?: ExerciseCardMenuAction[];
  children?: React.ReactNode;
  plannedStatusTone?: 'default' | 'warning' | 'success';
  liftFamily?: string;
}

type Theme = ReturnType<typeof useThemeColors>;

const POPOVER_DURATION = 260;
const POPOVER_WIDTH = 188;

export function ExerciseCard({
  exerciseNameEn,
  exerciseNameZh,
  category,
  muscleGroups,
  plannedSummary,
  progress,
  isExpanded,
  onToggle,
  headerAction,
  menuActions,
  children,
  plannedStatusTone = 'default',
  liftFamily,
}: ExerciseCardProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const [showDemo, setShowDemo] = useState(false);
  const [menuMounted, setMenuMounted] = useState(false);
  const [menuActive, setMenuActive] = useState(false);
  const [anchorPos, setAnchorPos] = useState<{ top: number; right: number }>({ top: 96, right: 20 });

  const menuButtonRef = useRef<View>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuAnim = useRef(new Animated.Value(0)).current;

  const isZh = !!i18n.language?.startsWith('zh');
  const hasMenu = Boolean(menuActions && menuActions.length > 0);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const closeMenu = useCallback(() => {
    setMenuActive(false);
    if (reducedMotion) {
      setMenuMounted(false);
      menuAnim.setValue(0);
      return;
    }
    if (!isWeb) {
      Animated.timing(menuAnim, {
        toValue: 0,
        duration: POPOVER_DURATION,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }).start();
    }
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      setMenuMounted(false);
    }, POPOVER_DURATION);
  }, [isWeb, menuAnim, reducedMotion]);

  const openMenu = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    const windowDims = Dimensions.get('window');
    const applyPosition = (x: number, y: number, width: number, height: number) => {
      const approxHeight = Math.max(120, (menuActions?.length ?? 3) * 44 + 16);
      const rawTop = y + height + 8;
      const clampedTop = Math.max(
        16,
        Math.min(rawTop, Math.max(16, windowDims.height - approxHeight - 24)),
      );
      const rawRight = windowDims.width - (x + width);
      const clampedRight = Math.max(14, Math.min(rawRight, Math.max(14, windowDims.width - POPOVER_WIDTH - 14)));
      setAnchorPos({ top: clampedTop, right: clampedRight });
    };

    const node = menuButtonRef.current as unknown as {
      measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
      getBoundingClientRect?: () => DOMRect;
    } | null;

    if (isWeb && node && typeof node.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        applyPosition(rect.left, rect.top, rect.width, rect.height);
      }
    } else if (node && typeof node.measureInWindow === 'function') {
      node.measureInWindow((x, y, width, height) => {
        if (width > 0 || height > 0) {
          applyPosition(x, y, width, height);
        }
      });
    }

    setMenuMounted(true);
    if (reducedMotion) {
      setMenuActive(true);
      menuAnim.setValue(1);
    } else if (isWeb) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => setMenuActive(true));
        });
      } else {
        setMenuActive(true);
      }
    } else {
      setMenuActive(true);
      menuAnim.setValue(0);
      Animated.timing(menuAnim, {
        toValue: 1,
        duration: POPOVER_DURATION,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
        useNativeDriver: true,
      }).start();
    }
  }, [isWeb, menuActions?.length, menuAnim, reducedMotion]);

  useEffect(() => {
    if (!isWeb || !menuMounted || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeMenu, isWeb, menuMounted]);

  const normalizeTag = (value: string) => value.trim().toLowerCase().replace(/\s+/g, '_');

  const localizeCategory = (value: string) => {
    if (!isZh) return value;
    return categoryLabelsZh[normalizeTag(value)] ?? value;
  };

  const localizeMuscle = (value: string) => {
    if (!isZh) return value;
    const key = normalizeTag(value);
    const translated = t(`muscleGroups.${key}`, { defaultValue: '' }) as string;
    if (translated && translated !== `muscleGroups.${key}`) return translated;
    return muscleLabelsZh[key] ?? value;
  };

  const localizedMuscles = muscleGroups?.map(localizeMuscle) ?? [];

  const hasZh = Boolean(exerciseNameZh?.trim());
  const zhIsPrimary = isZh && hasZh;
  const primaryName = zhIsPrimary ? exerciseNameZh : exerciseNameEn;
  const secondaryName = zhIsPrimary
    ? exerciseNameEn?.trim() !== exerciseNameZh?.trim()
      ? exerciseNameEn
      : ''
    : exerciseNameZh?.trim() !== exerciseNameEn?.trim()
      ? exerciseNameZh
      : '';
  const showSecondary = Boolean(secondaryName?.trim());

  const isAllDone = useMemo(() => {
    if (!progress) return false;
    const match = /^(\d+)\s*\/\s*(\d+)$/.exec(progress.trim());
    if (!match) return false;
    const done = Number(match[1]);
    const total = Number(match[2]);
    return total > 0 && done >= total;
  }, [progress]);

  const planToneStyle =
    plannedStatusTone === 'warning'
      ? styles.planWarning
      : plannedStatusTone === 'success'
        ? styles.planSuccess
        : styles.planDefault;

  const webMenuButtonStyle: ViewStyle | undefined = isWeb
    ? ({
        cursor: 'pointer',
        outlineStyle: 'none',
        transition: reducedMotion
          ? 'none'
          : `transform 220ms ${MOTION_EASE.spring}, background-color 220ms ${MOTION_EASE.smooth}`,
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 12px rgba(0,0,0,0.34)'
          : '0 2px 8px rgba(15,23,42,0.06)',
      } as unknown as ViewStyle)
    : undefined;

  const webPopoverStyle: ViewStyle | undefined = isWeb
    ? ({
        opacity: menuActive ? 1 : 0,
        transform: menuActive ? 'scale(1)' : 'scale(0.92)',
        transformOrigin: 'top right',
        transition: reducedMotion
          ? 'none'
          : `transform ${POPOVER_DURATION}ms ${MOTION_EASE.spring}, opacity ${POPOVER_DURATION}ms ${MOTION_EASE.smooth}`,
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 18px 44px rgba(0,0,0,0.58)'
          : '0 14px 36px rgba(15,23,42,0.14), 0 2px 8px rgba(15,23,42,0.06)',
      } as unknown as ViewStyle)
    : undefined;

  const nativePopoverScale = menuAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1],
  });

  return (
    <View style={styles.section}>
      <View style={styles.headerContainer}>
        <Pressable
          onPress={onToggle}
          style={({ pressed }) => [styles.headerMain, pressed && styles.headerPressed]}
          accessibilityRole="button"
          accessibilityLabel={`${primaryName} ${isExpanded ? t('exerciseCard.collapse') : t('exerciseCard.expand')}`}
        >
          <View style={styles.thumbWrap}>
            <ExerciseMediaThumb
              nameEn={exerciseNameEn}
              liftFamily={liftFamily}
              size={46}
              showPlayBadge
              onPress={() => setShowDemo(true)}
            />
          </View>

          <View style={styles.headerCenter}>
            {(category || muscleGroups?.length) && (
              <View style={styles.metaRow}>
                {category ? <Text style={styles.metaPill}>{localizeCategory(category)}</Text> : null}
                {muscleGroups?.slice(0, 2).map((group) => (
                  <Text key={group} style={styles.musclePill}>
                    {localizeMuscle(group)}
                  </Text>
                ))}
              </View>
            )}

            <Text style={styles.namePrimary} numberOfLines={2}>
              {primaryName}
            </Text>

            {(showSecondary || headerAction) && (
              <View style={styles.nameRow}>
                {showSecondary ? (
                  <Text style={styles.nameSecondary} numberOfLines={1}>
                    {secondaryName}
                  </Text>
                ) : (
                  <View style={styles.nameSpacer} />
                )}
                {headerAction ? <View style={styles.headerAction}>{headerAction}</View> : null}
              </View>
            )}

            {plannedSummary ? <Text style={[styles.plan, planToneStyle]}>{plannedSummary}</Text> : null}
          </View>
        </Pressable>

        <View style={styles.headerControls}>
          {progress ? (
            <Pressable
              onPress={onToggle}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`${primaryName} ${progress}`}
              style={[styles.progressPill, isAllDone && styles.progressPillDone]}
            >
              <Text style={[styles.progressText, isAllDone && styles.progressTextDone]}>{progress}</Text>
              <Text style={[styles.chevron, isAllDone && styles.progressTextDone]}>
                {isExpanded ? '▴' : '▾'}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={onToggle}
              hitSlop={8}
              accessibilityRole="button"
              style={styles.chevronBtn}
            >
              <Text style={styles.chevron}>{isExpanded ? '▴' : '▾'}</Text>
            </Pressable>
          )}

          {hasMenu ? (
            <View ref={menuButtonRef} collapsable={false}>
              <Pressable
                onPress={openMenu}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '更多动作操作' : 'More exercise actions'}
                style={({ pressed }) => [
                  styles.moreButton,
                  webMenuButtonStyle,
                  pressed && styles.moreButtonPressed,
                ]}
              >
                <Text style={styles.moreButtonText}>⋯</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>

      <AnimatedAccordion
        expanded={isExpanded}
        openDuration={360}
        closeDuration={300}
        unmountOnCollapse
        contentStyle={styles.body}
      >
        {children}
      </AnimatedAccordion>

      {hasMenu && menuMounted ? (
        <Modal
          visible={menuMounted}
          transparent
          animationType="none"
          onRequestClose={closeMenu}
          statusBarTranslucent
        >
          <View style={styles.popoverOverlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={closeMenu}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭菜单' : 'Close menu'}
            />

            {isWeb ? (
              <View
                style={[
                  styles.popoverMenu,
                  { top: anchorPos.top, right: anchorPos.right },
                  webPopoverStyle,
                ]}
              >
                {menuActions?.map((action, idx) => (
                  <Pressable
                    key={action.id}
                    disabled={action.disabled}
                    onPress={() => {
                      closeMenu();
                      action.onPress();
                    }}
                    accessibilityRole="menuitem"
                    accessibilityLabel={action.label}
                    style={({ pressed }) => [
                      styles.popoverItem,
                      idx > 0 && styles.popoverItemBorder,
                      action.disabled && styles.popoverItemDisabled,
                      pressed && !action.disabled && styles.popoverItemPressed,
                    ]}
                  >
                    {action.icon ? (
                      <Text
                        style={[
                          styles.popoverIcon,
                          action.destructive && styles.popoverTextDestructive,
                        ]}
                      >
                        {action.icon}
                      </Text>
                    ) : null}
                    <Text
                      style={[
                        styles.popoverLabel,
                        action.destructive && styles.popoverTextDestructive,
                      ]}
                      numberOfLines={1}
                    >
                      {action.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : (
              <Animated.View
                style={[
                  styles.popoverMenu,
                  {
                    top: anchorPos.top,
                    right: anchorPos.right,
                    opacity: menuAnim,
                    transform: [{ scale: nativePopoverScale }],
                  },
                ]}
              >
                {menuActions?.map((action, idx) => (
                  <Pressable
                    key={action.id}
                    disabled={action.disabled}
                    onPress={() => {
                      closeMenu();
                      action.onPress();
                    }}
                    accessibilityRole="menuitem"
                    accessibilityLabel={action.label}
                    style={({ pressed }) => [
                      styles.popoverItem,
                      idx > 0 && styles.popoverItemBorder,
                      action.disabled && styles.popoverItemDisabled,
                      pressed && !action.disabled && styles.popoverItemPressed,
                    ]}
                  >
                    {action.icon ? (
                      <Text
                        style={[
                          styles.popoverIcon,
                          action.destructive && styles.popoverTextDestructive,
                        ]}
                      >
                        {action.icon}
                      </Text>
                    ) : null}
                    <Text
                      style={[
                        styles.popoverLabel,
                        action.destructive && styles.popoverTextDestructive,
                      ]}
                      numberOfLines={1}
                    >
                      {action.label}
                    </Text>
                  </Pressable>
                ))}
              </Animated.View>
            )}
          </View>
        </Modal>
      ) : null}

      <ExerciseDemoModal
        visible={showDemo}
        onClose={() => setShowDemo(false)}
        nameEn={exerciseNameEn}
        nameZh={exerciseNameZh}
        liftFamily={liftFamily}
        muscleTags={localizedMuscles}
      />
    </View>
  );
}

const createStyles = (theme: Theme, isDark: boolean) =>
  StyleSheet.create({
    section: {
      paddingTop: spacing.xs,
      paddingBottom: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    headerContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    headerMain: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingVertical: 4,
    },
    headerPressed: {
      opacity: 0.78,
    },
    thumbWrap: {
      marginRight: spacing.sm + 2,
      marginTop: 2,
    },
    headerCenter: {
      flex: 1,
      minWidth: 0,
    },
    headerControls: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingTop: 2,
      flexShrink: 0,
    },
    metaRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 5,
      marginBottom: 4,
    },
    metaPill: {
      ...typography.caption,
      fontSize: 11,
      color: theme.textPrimary,
      fontWeight: '700',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.xs,
      paddingHorizontal: 8,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    musclePill: {
      ...typography.caption,
      fontSize: 11,
      color: theme.textSecondary,
      fontWeight: '600',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.xs,
      paddingHorizontal: 8,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    namePrimary: {
      fontSize: 20,
      lineHeight: 26,
      fontWeight: '700',
      letterSpacing: -0.3,
      color: theme.textPrimary,
      flexShrink: 1,
    },
    nameSecondary: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginTop: 1,
      flexShrink: 1,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 1,
      gap: spacing.sm,
    },
    nameSpacer: { flex: 1 },
    headerAction: { flexShrink: 0 },
    plan: {
      ...typography.caption,
      marginTop: 3,
      fontWeight: '600',
    },
    planDefault: { color: theme.textTertiary },
    planWarning: { color: theme.warning },
    planSuccess: { color: theme.success },
    progressPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: theme.primarySoft,
      borderRadius: radius.sm,
      paddingHorizontal: 10,
      height: 32,
      justifyContent: 'center',
    },
    progressPillDone: {
      backgroundColor: theme.successSoft,
    },
    progressText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    progressTextDone: {
      color: theme.success,
    },
    chevronBtn: {
      width: 32,
      height: 32,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
    },
    chevron: {
      fontSize: 11,
      color: theme.primary,
      fontWeight: '700',
    },
    moreButton: {
      width: 34,
      height: 34,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 1,
      shadowRadius: 6,
      elevation: 1,
    },
    moreButtonPressed: {
      transform: [{ scale: 0.94 }],
      opacity: 0.85,
    },
    moreButtonText: {
      fontSize: 18,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.textPrimary,
      letterSpacing: 1,
    },
    body: {
      marginTop: spacing.sm + 2,
    },
    popoverOverlay: {
      flex: 1,
    },
    popoverMenu: {
      position: 'absolute',
      width: POPOVER_WIDTH,
      borderRadius: radius.md,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: isDark ? theme.border : theme.borderLight,
      overflow: 'hidden',
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: isDark ? 0.45 : 0.14,
      shadowRadius: 24,
      elevation: 12,
    },
    popoverItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 44,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    popoverItemBorder: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    popoverItemDisabled: {
      opacity: 0.36,
    },
    popoverItemPressed: {
      backgroundColor: theme.surfaceMuted,
    },
    popoverIcon: {
      width: 18,
      textAlign: 'center',
      fontSize: 14,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    popoverLabel: {
      ...typography.subhead,
      fontSize: 14,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
    },
    popoverTextDestructive: {
      color: theme.danger,
    },
  });
