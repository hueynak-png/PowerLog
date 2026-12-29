import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { Tabs, useRouter, useSegments, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { darkColors, lightColors } from '@/src/theme/colors';
import { GlassTabBar } from '@/src/components/ui/GlassTabBar';
import { DesktopSidebar } from '@/src/components/ui/DesktopSidebar';
import { CommandPaletteModal } from '@/src/components/ui/CommandPaletteModal';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';

export default function TabLayout() {
  const { t } = useTranslation();
  const colorScheme = useColorScheme();
  const themeColors = colorScheme === 'dark' ? darkColors : lightColors;
  const router = useRouter();
  const segments = useSegments();
  const { isDesktop, isWeb } = useResponsiveLayout();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const activeTabName =
    segments[0] === '(tabs)' && typeof segments[1] === 'string' && segments[1].length > 0
      ? segments[1]
      : 'index';

  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWeb]);

  const handleSelectDesktopTab = useCallback(
    (tabName: string) => {
      const target = tabName === 'index' ? '/(tabs)' : `/(tabs)/${tabName}`;
      router.navigate(target as Href);
    },
    [router],
  );

  const renderTabBar = useCallback(
    (props: React.ComponentProps<typeof GlassTabBar>) =>
      isDesktop ? null : <GlassTabBar {...props} />,
    [isDesktop],
  );

  return (
    <View style={{ flex: 1, flexDirection: isDesktop ? 'row' : 'column' }}>
      {isDesktop ? (
        <DesktopSidebar
          activeTabName={activeTabName}
          onSelectTab={handleSelectDesktopTab}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        />
      ) : null}

      <View style={{ flex: 1, minWidth: 0 }}>
        <Tabs
          tabBar={renderTabBar}
          screenOptions={{
            sceneStyle: { backgroundColor: 'transparent' },
            headerStyle: {
              backgroundColor: themeColors.background,
            },
            headerTitleStyle: {
              color: themeColors.textPrimary,
              fontWeight: '700',
            },
            headerShadowVisible: false,
            headerShown: false,
          }}>
          <Tabs.Screen
            name="index"
            options={{
              title: t('nav.home'),
            }}
          />
          <Tabs.Screen
            name="program"
            options={{
              title: t('nav.program'),
            }}
          />
          <Tabs.Screen
            name="form-check"
            options={{
              title: t('nav.formCheck'),
            }}
          />
          <Tabs.Screen
            name="analytics"
            options={{
              title: t('nav.analytics'),
            }}
          />
          <Tabs.Screen
            name="calendar"
            options={{
              title: t('nav.calendar'),
            }}
          />
          <Tabs.Screen
            name="settings"
            options={{
              href: null,
              title: t('nav.settings'),
            }}
          />
          <Tabs.Screen
            name="workout"
            options={{
              href: null,
              title: t('nav.workout'),
            }}
          />
        </Tabs>
      </View>

      {Platform.OS === 'web' ? (
        <CommandPaletteModal
          visible={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
        />
      ) : null}
    </View>
  );
}
