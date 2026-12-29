import React from 'react';
import { Platform, View, StyleProp, ViewStyle } from 'react-native';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { radius } from '@/src/theme/radius';

interface CardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  padding?: number;
  variant?: 'default' | 'outlined' | 'elevated' | 'coach' | 'tonal' | 'glass';
  testID?: string;
}

type CardVariant = NonNullable<CardProps['variant']>;
type ThemeColors = ReturnType<typeof useThemeColors>;

function getCardVariantStyle(variant: CardVariant, theme: ThemeColors, isDark: boolean): ViewStyle {
  const isWeb = Platform.OS === 'web';

  const defaultWebShadow: ViewStyle = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.05), 0 4px 14px rgba(0,0,0,0.22)'
          : '0 2px 10px rgba(15,23,42,0.04), 0 1px 2px rgba(15,23,42,0.025)',
      } as unknown as ViewStyle)
    : {};

  const elevatedWebShadow: ViewStyle = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.065), 0 8px 22px rgba(0,0,0,0.28)'
          : '0 6px 18px rgba(15,23,42,0.06), 0 1px 3px rgba(15,23,42,0.03)',
      } as unknown as ViewStyle)
    : {};

  const noWebShadow: ViewStyle = isWeb ? ({ boxShadow: 'none' } as unknown as ViewStyle) : {};

  const nativeDefaultShadow: ViewStyle = isWeb
    ? {}
    : {
        shadowColor: theme.shadow,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 1,
        shadowRadius: 18,
        elevation: 1,
      };

  const nativeElevatedShadow: ViewStyle = isWeb
    ? {}
    : {
        shadowColor: theme.shadowMedium,
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 1,
        shadowRadius: 24,
        elevation: 2,
      };

  const nativeFlatShadow: ViewStyle = isWeb ? {} : { shadowOpacity: 0, elevation: 0 };

  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: theme.border,
    ...nativeDefaultShadow,
    ...defaultWebShadow,
  };

  switch (variant) {
    case 'outlined':
      return {
        ...base,
        ...nativeFlatShadow,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        ...noWebShadow,
      };
    case 'elevated':
    case 'glass':
      return {
        ...base,
        backgroundColor: theme.surface,
        borderColor: theme.border,
        ...nativeElevatedShadow,
        ...elevatedWebShadow,
      };
    case 'coach':
      return {
        ...base,
        backgroundColor: theme.coachSoft,
        borderColor: theme.coachBorder,
        ...nativeFlatShadow,
        ...noWebShadow,
      };
    case 'tonal':
      return {
        ...base,
        borderRadius: radius.md,
        backgroundColor: theme.surfaceMuted,
        borderColor: theme.borderLight,
        ...nativeFlatShadow,
        ...noWebShadow,
      };
    case 'default':
    default:
      return base;
  }
}

export function Card({ children, style, padding = spacing.lg, variant = 'default', testID }: CardProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const variantStyle = getCardVariantStyle(variant, theme, isDark);

  return (
    <View style={[variantStyle, { padding }, style]} testID={testID}>
      {children}
    </View>
  );
}
