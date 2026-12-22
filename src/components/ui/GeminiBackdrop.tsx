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
import { radius } from '@/src/theme';

const FALLBACK_CARD_RADIUS = 24;

function resolveCardRadius(): number {
  if (typeof radius === 'number') {
    return radius;
  }

  const tokens = radius as unknown as {
    xl?: number;
    lg?: number;
    md?: number;
    sm?: number;
  };

  return tokens.xl ?? tokens.lg ?? tokens.md ?? tokens.sm ?? FALLBACK_CARD_RADIUS;
}

const CARD_RADIUS = resolveCardRadius();
const INNER_CARD_RADIUS = Math.max(CARD_RADIUS - 1.5, 0);

const LIGHT_AURA = [
  'radial-gradient(ellipse 90% 58% at 18% -10%, rgba(96, 165, 250, 0.22) 0%, rgba(96, 165, 250, 0) 60%)',
  'radial-gradient(ellipse 80% 50% at 84% 2%, rgba(167, 139, 250, 0.16) 0%, rgba(167, 139, 250, 0) 58%)',
  'radial-gradient(ellipse 92% 46% at 52% -14%, rgba(253, 186, 116, 0.14) 0%, rgba(253, 186, 116, 0) 54%)',
  'linear-gradient(180deg, rgba(243, 246, 252, 0.08) 0%, rgba(243, 246, 252, 0.52) 58%, #F3F6FC 100%)',
].join(', ');

const DARK_AURA = [
  'radial-gradient(ellipse 90% 58% at 18% -10%, rgba(59, 130, 246, 0.18) 0%, rgba(59, 130, 246, 0) 60%)',
  'radial-gradient(ellipse 80% 50% at 84% 2%, rgba(139, 92, 246, 0.14) 0%, rgba(139, 92, 246, 0) 58%)',
  'radial-gradient(ellipse 92% 46% at 52% -14%, rgba(236, 72, 153, 0.1) 0%, rgba(236, 72, 153, 0) 54%)',
  'linear-gradient(180deg, rgba(8, 11, 20, 0) 0%, rgba(8, 11, 20, 0.36) 58%, #080B14 100%)',
].join(', ');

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

  const auraStyle = React.useMemo<ViewStyle | undefined>(() => {
    if (Platform.OS !== 'web') {
      return undefined;
    }

    return {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      height: 440,
      backgroundImage: isDark ? DARK_AURA : LIGHT_AURA,
      backgroundRepeat: 'no-repeat',
      backgroundSize: 'cover',
      animation: 'geminiAuraDrift 16s ease-in-out infinite',
      willChange: 'transform, opacity',
      pointerEvents: 'none',
    } as unknown as ViewStyle;
  }, [isDark]);

  return (
    <View style={[styles.backdrop, { backgroundColor: theme.background }, style]}>
      {Platform.OS === 'web' && auraStyle ? (
        <View pointerEvents="none" style={auraStyle} />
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

  const webGlassStyle = React.useMemo<ViewStyle | undefined>(() => {
    if (!isWeb) {
      return undefined;
    }

    if (iridescent) {
      return {
        backdropFilter: 'blur(22px)',
        WebkitBackdropFilter: 'blur(22px)',
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 -1px 0 rgba(255, 255, 255, 0.04), 0 22px 58px rgba(0, 0, 0, 0.38)'
          : 'inset 0 1px 0 rgba(255, 255, 255, 0.72), inset 0 -1px 0 rgba(255, 255, 255, 0.1), 0 20px 52px rgba(31, 41, 55, 0.13)',
      } as unknown as ViewStyle;
    }

    return {
      backdropFilter: 'blur(20px)',
      WebkitBackdropFilter: 'blur(20px)',
      boxShadow: isDark
        ? 'inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 14px 34px rgba(0, 0, 0, 0.26)'
        : 'inset 0 1px 0 rgba(255, 255, 255, 0.68), 0 12px 30px rgba(31, 41, 55, 0.09)',
    } as unknown as ViewStyle;
  }, [iridescent, isDark, isWeb]);

  if (iridescent) {
    return (
      <View
        style={[
          styles.iridescentFrame,
          {
            borderRadius: CARD_RADIUS,
            backgroundColor: isWeb ? undefined : theme.primaryBorder,
          },
          isWeb
            ? ({
                backgroundImage: isDark
                  ? 'linear-gradient(135deg, rgba(96, 165, 250, 0.56), rgba(167, 139, 250, 0.48), rgba(244, 114, 182, 0.42), rgba(96, 165, 250, 0.52))'
                  : 'linear-gradient(135deg, rgba(66, 133, 244, 0.52), rgba(139, 114, 248, 0.46), rgba(217, 101, 112, 0.38), rgba(66, 133, 244, 0.48))',
                backgroundSize: '220% 220%',
                animation: 'geminiPrismShift 10s ease-in-out infinite',
              } as unknown as ViewStyle)
            : null,
          style,
        ]}
      >
        <View
          style={[
            styles.surface,
            {
              backgroundColor: theme.glassSurface,
              borderRadius: INNER_CARD_RADIUS,
              padding,
            },
            webGlassStyle,
          ]}
        >
          <View style={contentStyle}>{children}</View>
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.surface,
        {
          backgroundColor: theme.glassSurface,
          borderColor: theme.glassBorder,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: CARD_RADIUS,
          padding,
        },
        webGlassStyle,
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
  iridescentFrame: {
    padding: 1.5,
  },
  surface: {
    overflow: 'hidden',
  },
});
