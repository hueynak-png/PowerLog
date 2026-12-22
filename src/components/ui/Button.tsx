import React from 'react';
import { Pressable, Text, StyleSheet, ActivityIndicator, ViewStyle, TextStyle, StyleProp } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { radius } from '@/src/theme/radius';
import { typography } from '@/src/theme/typography';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerSoft';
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

const heights: Record<ButtonSize, number> = { sm: 40, md: 44, lg: 50 };

export function Button({ title, onPress, variant = 'primary', disabled, loading, size = 'lg', style, fullWidth, testID }: ButtonProps) {
  const theme = useThemeColors();
  const isDisabled = disabled || loading;
  const showDisabledStyle = isDisabled && !loading;

  const variantStyles: Record<ButtonVariant, ViewStyle> = {
    primary: {
      backgroundColor: theme.primary,
      shadowColor: theme.primary,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.18,
      shadowRadius: 16,
      elevation: 2,
    },
    secondary: { backgroundColor: theme.primarySoft, borderWidth: 1, borderColor: theme.primaryBorder },
    ghost: { backgroundColor: 'transparent' },
    danger: { backgroundColor: theme.danger },
    dangerSoft: { backgroundColor: theme.dangerSoft, borderWidth: 1, borderColor: theme.dangerBorder },
  };

  const textVariantStyles: Record<ButtonVariant, TextStyle> = {
    primary: { color: '#FFFFFF' },
    secondary: { color: theme.primary },
    ghost: { color: theme.primary },
    danger: { color: '#FFFFFF' },
    dangerSoft: { color: theme.danger },
  };

  const indicatorColor =
    variant === 'primary' || variant === 'danger'
      ? '#FFFFFF'
      : variant === 'dangerSoft'
        ? theme.danger
        : theme.primary;

  const disabledStyle: ViewStyle | undefined = showDisabledStyle
    ? {
        backgroundColor: variant === 'ghost' ? 'transparent' : theme.disabledBg,
        borderWidth: 1,
        borderColor: theme.disabledBorder,
        shadowOpacity: 0,
        elevation: 0,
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
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  fullWidth: { width: '100%' },
  text: { ...typography.headline, textAlign: 'center' },
  pressed: { opacity: 0.7 },
});

const textSizeStyles: Record<ButtonSize, TextStyle> = {
  sm: { ...typography.footnote, fontWeight: '700' },
  md: { ...typography.subhead, fontWeight: '700' },
  lg: { ...typography.headline },
};
