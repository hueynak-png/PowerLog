import { useFonts } from 'expo-font';
import Head from 'expo-router/head';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { View } from 'react-native';
import 'react-native-reanimated';

import { useColorScheme } from '@/components/useColorScheme';
import { WebAccessGate } from '@/src/features/auth/WebAccessGate';
import { PwaUpdateBanner } from '@/src/components/ui/PwaUpdateBanner';
import '@/src/i18n';
import { useAppStore } from '@/src/stores/useAppStore';
import { initAI } from '@/src/services/aiService';
import { initializeAutoSync } from '@/src/services/autoSyncService';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Ensure that reloading on `/modal` keeps a back button present.
  initialRouteName: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <>
      <Head>
        <title>IronBase</title>
      </Head>
      <WebAccessGate>
        <RootLayoutNav />
      </WebAccessGate>
    </>
  );
}

function RootLayoutNav() {
  const colorScheme = useColorScheme();
  const initialize = useAppStore((state) => state.initialize);

  useEffect(() => {
    void initialize();
    void initAI();
  }, [initialize]);

  // WebAccessGate only mounts this component after session authentication.
  useEffect(() => initializeAutoSync(), []);

  return (
    <>
      <View style={{ flex: 1 }}>
        <StatusBar style={colorScheme === 'dark' ? 'light' : 'dark'} />
        <Stack
          screenOptions={{
            contentStyle: { backgroundColor: 'transparent' },
            headerShadowVisible: false,
          }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="workout/[sessionId]"
            options={{ headerShown: false, animation: 'slide_from_bottom' }}
          />
          <Stack.Screen
            name="workout/[sessionId]/summary"
            options={{ headerShown: false, animation: 'fade' }}
          />
          <Stack.Screen
            name="review"
            options={{ headerShown: false, animation: 'slide_from_right' }}
          />
          <Stack.Screen
            name="recovery"
            options={{ headerShown: false, animation: 'slide_from_right' }}
          />
        </Stack>
        <PwaUpdateBanner />
      </View>
    </>
  );
}
