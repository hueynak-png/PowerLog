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

  const variantStyles: Record<ButtonVariant, ViewStyle> = {
    primary: {
      backgroundColor: theme.primary,
      borderRadius: radius.full,
      borderWidth: 0,
    },
    secondary: {
      backgroundColor: isWeb ? theme.glassSurface : theme.surface,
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

  const primaryWebStyle: ViewStyle | undefined =
    variant === 'primary' && isWeb && !showDisabledStyle
      ? ({
          backgroundImage: isDark
            ? 'linear-gradient(135deg, #93C5FD 0%, #C4B5FD 50%, #F0ABFC 100%)'
            : 'linear-gradient(135deg, #1967D2 0%, #4F6AF5 50%, #8B5CF6 100%)',
          backgroundSize: '200% 200%',
          animation: 'geminiPrismShift 9s ease-in-out infinite',
          boxShadow: isDark
            ? '0 8px 22px rgba(138, 180, 248, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.48)'
            : '0 8px 22px rgba(25, 103, 210, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.30)',
        } as unknown as ViewStyle)
      : undefined;

  const secondaryWebStyle: ViewStyle | undefined =
    variant === 'secondary' && isWeb && !showDisabledStyle
      ? ({
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
        } as unknown as ViewStyle)
      : undefined;

  const textVariantStyles: Record<ButtonVariant, TextStyle> = {
    primary: { color: theme.primaryText },
    secondary: { color: theme.textPrimary },
    ghost: { color: theme.textPrimary },
    accent: { color: isDark ? '#080B14' : '#FFFFFF' },
    danger: { color: '#FFFFFF' },
    dangerSoft: { color: theme.danger },
  };

  const indicatorColor =
    variant === 'primary'
      ? theme.primaryText
      : variant === 'danger'
        ? '#FFFFFF'
        : variant === 'accent'
          ? isDark
            ? '#080B14'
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
        variantStyles[variant],
        primaryWebStyle,
        secondaryWebStyle,
        fullWidth && styles.fullWidth,
        pressed && styles.pressed,
        disabledStyle,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={indicatorColor} />
      ) : (
        <Text style={[styles.text, textSizeStyles[size], { color: showDisabledStyle ? theme.disabledText : textVariantStyles[variant].color }]}>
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
  pressed: { opacity: 0.82, transform: [{ scale: 0.99 }] },
});

const textSizeStyles: Record<ButtonSize, TextStyle> = {
  sm: { ...typography.footnote, fontWeight: '700' },
  md: { ...typography.subhead, fontWeight: '700' },
  lg: { ...typography.headline },
};
