import React from 'react';
import { Pressable, Text, StyleSheet, ActivityIndicator, Platform, ViewStyle, TextStyle, StyleProp } from 'react-native';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerSoft' | 'accent';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  size?: ButtonSize;
  style?: StyleProp<ViewStyle>;
  fullWidth?: boolean;
  testID?: string;
}

const heights: Record<ButtonSize, number> = { sm: 40, md: 44, lg: 52 };

export function Button({ title, onPress, variant = 'primary', disabled, loading, size = 'lg', style, fullWidth, testID }: ButtonProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const isDisabled = disabled || loading;
  const showDisabledStyle = isDisabled && !loading;

  const primaryBg = isDark ? '#F8FAFC' : '#0F172A';
  const primaryTextColor = isDark ? '#080A0F' : '#FFFFFF';

  const variantStyles: Record<ButtonVariant, ViewStyle> = {
    primary: {
      backgroundColor: primaryBg,
      borderRadius: radius.full,
      borderWidth: 0,
    },
    secondary: {
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: radius.full,
    },
    ghost: {
      backgroundColor: 'transparent',
      borderRadius: radius.full,
    },
    accent: {
      backgroundColor: theme.accent,
      borderRadius: radius.full,
      borderWidth: 0,
    },
    danger: {
      backgroundColor: theme.danger,
      borderRadius: radius.full,
      borderWidth: 0,
    },
    dangerSoft: {
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      borderRadius: radius.full,
    },
  };

  const webMotionStyle: ViewStyle | undefined = isWeb
    ? ({
        transition:
          'transform 180ms cubic-bezier(0.28, 1.08, 0.42, 1), opacity 180ms ease, background-color 280ms cubic-bezier(0.32, 0.72, 0, 1)',
        cursor: isDisabled ? 'not-allowed' : 'pointer',
      } as unknown as ViewStyle)
    : undefined;

  const primaryWebStyle: ViewStyle | undefined =
    variant === 'primary' && isWeb && !showDisabledStyle
      ? ({
          boxShadow: isDark
            ? '0 6px 18px rgba(0, 0, 0, 0.36)'
            : '0 6px 18px rgba(15, 23, 42, 0.16)',
        } as unknown as ViewStyle)
      : undefined;

  const textVariantStyles: Record<ButtonVariant, TextStyle> = {
    primary: { color: primaryTextColor },
    secondary: { color: theme.textPrimary },
    ghost: { color: theme.textPrimary },
    accent: { color: isDark ? '#080A0F' : '#FFFFFF' },
    danger: { color: '#FFFFFF' },
    dangerSoft: { color: theme.danger },
  };

  const indicatorColor =
    variant === 'primary'
      ? primaryTextColor
      : variant === 'danger'
        ? '#FFFFFF'
        : variant === 'accent'
          ? isDark
            ? '#080A0F'
            : '#FFFFFF'
          : variant === 'dangerSoft'
            ? theme.danger
            : theme.textPrimary;

  const disabledStyle: ViewStyle | undefined = showDisabledStyle
    ? {
        backgroundColor: variant === 'ghost' ? 'transparent' : theme.disabledBg,
        borderWidth: 1,
        borderColor: theme.disabledBorder,
      }
    : undefined;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      testID={testID}
      hitSlop={size === 'sm' ? { top: 4, bottom: 4, left: 4, right: 4 } : undefined}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled || loading), busy: Boolean(loading) }}
      style={({ pressed }) => [
        styles.base,
        { minHeight: heights[size] },
        size === 'sm' && { paddingHorizontal: spacing.md },
        size === 'md' && { paddingHorizontal: 14 },
        variantStyles[variant],
        webMotionStyle,
        primaryWebStyle,
        fullWidth && styles.fullWidth,
        pressed && !isDisabled && styles.pressed,
        disabledStyle,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={indicatorColor} />
      ) : (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.82}
          style={[styles.text, textSizeStyles[size], { color: showDisabledStyle ? theme.disabledText : textVariantStyles[variant].color }]}
        >
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  fullWidth: { width: '100%' },
  text: { ...typography.headline, textAlign: 'center' },
  pressed: { opacity: 0.86, transform: [{ scale: 0.968 }] },
});

const textSizeStyles: Record<ButtonSize, TextStyle> = {
  sm: { ...typography.footnote, fontWeight: '700' },
  md: { ...typography.subhead, fontWeight: '700' },
  lg: { ...typography.headline },
};
