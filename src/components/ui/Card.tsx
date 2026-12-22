import React from 'react';
import { View, StyleProp, ViewStyle } from 'react-native';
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

function getCardVariantStyle(variant: CardVariant, theme: ThemeColors): ViewStyle {
  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: theme.borderLight,
    shadowColor: theme.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 1,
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
      };
    case 'elevated':
    case 'glass':
      return {
        ...base,
        backgroundColor: theme.surfaceRaised,
        borderColor: theme.borderLight,
        shadowColor: theme.shadowMedium,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 1,
        shadowRadius: 16,
        elevation: 2,
      };
    case 'coach':
      return {
        ...base,
        backgroundColor: theme.coachSoft,
        borderColor: theme.coachBorder,
        shadowOpacity: 0,
        elevation: 0,
      };
    case 'tonal':
      return {
        ...base,
        backgroundColor: theme.surfaceMuted,
        borderColor: theme.borderLight,
        shadowOpacity: 0,
        elevation: 0,
      };
    case 'default':
    default:
      return base;
  }
}

export function Card({ children, style, padding = spacing.lg, variant = 'default', testID }: CardProps) {
  const theme = useThemeColors();
  const variantStyle = getCardVariantStyle(variant, theme);

  return (
    <View style={[variantStyle, { padding }, style]} testID={testID}>
      {children}
    </View>
  );
}
