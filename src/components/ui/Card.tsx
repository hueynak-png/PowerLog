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
          ? 'inset 0 1px 0 rgba(255,255,255,0.06), 0 8px 24px rgba(0,0,0,0.34)'
          : '0 6px 20px rgba(15,23,42,0.055), 0 1px 3px rgba(15,23,42,0.03)',
      } as unknown as ViewStyle)
    : {};

  const elevatedWebShadow: ViewStyle = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.075), 0 14px 36px rgba(0,0,0,0.44)'
          : '0 10px 28px rgba(15,23,42,0.075), 0 2px 6px rgba(15,23,42,0.035)',
      } as unknown as ViewStyle)
    : {};

  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.bento,
    borderWidth: 1,
    borderColor: theme.borderLight,
    shadowColor: theme.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 1,
    shadowRadius: 18,
    elevation: 1,
    ...defaultWebShadow,
  };

  switch (variant) {
    case 'outlined':
      return {
        ...base,
        shadowOpacity: 0,
        elevation: 0,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: theme.surface,
        ...(isWeb ? ({ boxShadow: 'none' } as unknown as ViewStyle) : {}),
      };
    case 'elevated':
    case 'glass':
      return {
        ...base,
        backgroundColor: theme.surface,
        borderColor: theme.borderLight,
        shadowColor: theme.shadowMedium,
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 1,
        shadowRadius: 24,
        elevation: 2,
        ...elevatedWebShadow,
      };
    case 'coach':
      return {
        ...base,
        backgroundColor: theme.coachSoft,
        borderColor: theme.coachBorder,
        shadowOpacity: 0,
        elevation: 0,
        ...(isWeb ? ({ boxShadow: 'none' } as unknown as ViewStyle) : {}),
      };
    case 'tonal':
      return {
        ...base,
        borderRadius: radius.well,
        backgroundColor: theme.surfaceMuted,
        borderColor: theme.borderLight,
        shadowOpacity: 0,
        elevation: 0,
        ...(isWeb ? ({ boxShadow: 'none' } as unknown as ViewStyle) : {}),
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
