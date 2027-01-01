import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';

import { NavIcon } from './NavIcons';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface SheetHeaderProps {
  title: string;
  kicker?: string;
  subtitle?: string;
  onClose?: () => void;
  closeLabel?: string;
  rightAction?: React.ReactNode;
  showDivider?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SheetHeader({
  title,
  kicker,
  subtitle,
  onClose,
  closeLabel,
  rightAction,
  showDivider = false,
  style,
  testID,
}: SheetHeaderProps) {
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const resolvedCloseLabel = closeLabel ?? (isZh ? '关闭' : 'Close');

  return (
    <View
      style={[styles.container, showDivider && styles.containerDivided, style]}
      testID={testID}
    >
      <View style={styles.titleBlock}>
        {kicker ? (
          <Text style={styles.kicker} numberOfLines={1}>
            {kicker}
          </Text>
        ) : null}
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>

      <View style={styles.actionsRow}>
        {rightAction}
        {onClose ? (
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={resolvedCloseLabel}
            testID={testID ? `${testID}-close` : 'sheet-header-close'}
            style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
          >
            <NavIcon name="close" size={18} color={theme.textSecondary} strokeWidth={1.75} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.md,
    },
    containerDivided: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    titleBlock: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    kicker: {
      ...typography.overline,
      color: theme.textTertiary,
    },
    title: {
      ...typography.title3,
      color: theme.textPrimary,
    },
    subtitle: {
      ...typography.caption,
      color: theme.textSecondary,
    },
    actionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flexShrink: 0,
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: {
      opacity: 0.76,
    },
  });
