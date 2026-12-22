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
  const base: ViewStyle = {
    backgroundColor: theme.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: theme.borderLight,
    shadowColor: theme.shadow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 12,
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
        backgroundColor: isWeb ? theme.glassSurface : theme.surface,
        ...(isWeb
          ? ({
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
            } as unknown as ViewStyle)
          : {}),
      };
    case 'elevated':
    case 'glass':
      return {
        ...base,
        backgroundColor: isWeb ? theme.glassSurface : theme.surfaceRaised,
        borderColor: isWeb ? theme.glassBorder : theme.borderLight,
        shadowColor: theme.shadowMedium,
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 1,
        shadowRadius: 24,
        elevation: 2,
        ...(isWeb
          ? ({
              backdropFilter: 'blur(22px)',
              WebkitBackdropFilter: 'blur(22px)',
              boxShadow: isDark
                ? 'inset 0 1px 0 rgba(255,255,255,0.14), 0 14px 36px rgba(0,0,0,0.34)'
                : 'inset 0 1px 0 rgba(255,255,255,0.92), 0 12px 32px rgba(25,103,210,0.08)',
            } as unknown as ViewStyle)
          : {}),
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
  const isDark = useColorScheme() === 'dark';
  const variantStyle = getCardVariantStyle(variant, theme, isDark);

  return (
    <View style={[variantStyle, { padding }, style]} testID={testID}>
      {children}
    </View>
  );
}
