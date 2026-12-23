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

const LIGHT_AMBIENT_GLOW =
  'radial-gradient(ellipse 88% 54% at 50% -14%, rgba(219, 234, 254, 0.72) 0%, rgba(219, 234, 254, 0) 70%)';

const DARK_AMBIENT_GLOW =
  'radial-gradient(ellipse 88% 54% at 50% -14%, rgba(37, 99, 235, 0.18) 0%, rgba(37, 99, 235, 0) 70%)';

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
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  const glowStyle = React.useMemo<ViewStyle | undefined>(() => {
    if (Platform.OS !== 'web') {
      return undefined;
    }

    return {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      height: 360,
      backgroundImage: isDark ? DARK_AMBIENT_GLOW : LIGHT_AMBIENT_GLOW,
      backgroundRepeat: 'no-repeat',
      backgroundSize: 'cover',
      pointerEvents: 'none',
    } as unknown as ViewStyle;
  }, [isDark]);

  return (
    <View style={[styles.backdrop, { backgroundColor: theme.background }, style]}>
      {Platform.OS === 'web' && glowStyle ? (
        <View pointerEvents="none" style={glowStyle} />
      ) : null}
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
  padding = 18,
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
        ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 14px 36px rgba(0, 0, 0, 0.42)'
        : '0 10px 30px rgba(15, 23, 42, 0.055), 0 2px 6px rgba(15, 23, 42, 0.03)',
    } as unknown as ViewStyle;
  }, [isDark, isWeb]);

  return (
    <View
      style={[
        styles.surface,
        {
          backgroundColor: theme.surface,
          borderColor: iridescent ? theme.primaryBorder : theme.borderLight,
          borderWidth: 1,
          borderRadius: radius.island,
          padding,
          shadowColor: theme.shadow,
          shadowOffset: { width: 0, height: 8 },
          shadowOpacity: 1,
          shadowRadius: 24,
          elevation: 2,
        },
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
