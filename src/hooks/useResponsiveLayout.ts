import { Platform, useWindowDimensions } from 'react-native';

export const DESKTOP_BREAKPOINT = 1024;
export const TABLET_BREAKPOINT = 768;

export interface ResponsiveLayout {
  width: number;
  height: number;
  isWeb: boolean;
  isDesktop: boolean;
  isTablet: boolean;
  isCompact: boolean;
}

export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions();
  const isWeb = Platform.OS === 'web';
  const isDesktop = isWeb && width >= DESKTOP_BREAKPOINT;
  const isTablet = isWeb && width >= TABLET_BREAKPOINT && width < DESKTOP_BREAKPOINT;
  return {
    width,
    height,
    isWeb,
    isDesktop,
    isTablet,
    isCompact: !isDesktop && !isTablet,
  };
}
