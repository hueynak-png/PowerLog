import * as React from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';

export type GeminiSparkleProps = {
  size?: number;
  style?: StyleProp<ViewStyle>;
};

export function GeminiSparkle({ size = 24, style }: GeminiSparkleProps) {
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';
  const id = React.useId();
  const gradientId = React.useMemo(
    () => `gemini-sparkle-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [id],
  );

  const startColor = isDark ? '#60A5FA' : '#4285F4';
  const middleColor = isDark ? '#A78BFA' : '#8B72F8';
  const endColor = isDark ? '#F472B6' : '#D96570';

  return (
    <View style={[styles.sparkle, { width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Defs>
          <LinearGradient
            id={gradientId}
            x1="4"
            y1="2"
            x2="20"
            y2="22"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor={startColor} />
            <Stop offset="0.52" stopColor={middleColor} />
            <Stop offset="1" stopColor={endColor} />
          </LinearGradient>
        </Defs>
        <Path
          d="M12 1 C12.6 7.4 16.6 11.4 23 12 C16.6 12.6 12.6 16.6 12 23 C11.4 16.6 7.4 12.6 1 12 C7.4 11.4 11.4 7.4 12 1 Z"
          fill={`url(#${gradientId})`}
        />
      </Svg>
    </View>
  );
}

export type GeminiBackdropProps = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
};

export function GeminiBackdrop({ children, style }: GeminiBackdropProps) {
  const theme = useThemeColors();

  return (
    <View style={[styles.backdrop, { backgroundColor: theme.background }, style]}>
      {children}
    </View>
  );
}

export type GeminiGlassCardProps = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  iridescent?: boolean;
  padding?: number;
};

export function GeminiGlassCard({
  children,
  style,
  contentStyle,
  iridescent = false,
  padding = spacing.lg,
}: GeminiGlassCardProps) {
  const theme = useThemeColors();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';
  const isWeb = Platform.OS === 'web';

  const webShadowStyle = React.useMemo<ViewStyle | undefined>(() => {
    if (!isWeb) {
      return undefined;
    }

    return {
      boxShadow: isDark
        ? 'inset 0 1px 0 rgba(255,255,255,0.06), 0 4px 16px rgba(0,0,0,0.24)'
        : '0 2px 12px rgba(15,23,42,0.045), 0 1px 2px rgba(15,23,42,0.025)',
    } as unknown as ViewStyle;
  }, [isDark, isWeb]);

  const nativeShadowStyle = React.useMemo<ViewStyle | undefined>(() => {
    if (isWeb) {
      return undefined;
    }

    return {
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 2,
    };
  }, [isWeb, theme.shadow]);

  return (
    <View
      style={[
        styles.surface,
        {
          backgroundColor: theme.surface,
          borderColor: iridescent ? theme.primaryBorder : theme.border,
          borderWidth: 1,
          borderRadius: radius.xl,
          padding,
        },
        nativeShadowStyle,
        webShadowStyle,
        style,
      ]}
    >
      <View style={contentStyle}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  sparkle: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    flex: 1,
  },
  surface: {
    overflow: 'hidden',
  },
});
