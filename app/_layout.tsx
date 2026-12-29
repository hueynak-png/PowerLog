import { useFonts } from 'expo-font';
import Head from 'expo-router/head';
import { Stack, useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import 'react-native-reanimated';

import { useColorScheme } from '@/components/useColorScheme';
import { WebAccessGate } from '@/src/features/auth/WebAccessGate';
import { OnboardingGuideModal } from '@/src/components/ui/OnboardingGuideModal';
import { PwaUpdateBanner } from '@/src/components/ui/PwaUpdateBanner';
import '@/src/i18n';
import { useAppStore } from '@/src/stores/useAppStore';
import { initAI } from '@/src/services/aiService';
import { initializeAutoSync } from '@/src/services/autoSyncService';
import { initializePushContextSync } from '@/src/services/webPushService';

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  // Ensure that reloading on `/modal` keeps a back button present.
  initialRouteName: '(tabs)',
};

type ServiceWorkerMessage = {
  data?: {
    type?: unknown;
    url?: unknown;
  };
};

type ServiceWorkerLike = {
  addEventListener?: (type: 'message', listener: (event: ServiceWorkerMessage) => void) => void;
  removeEventListener?: (type: 'message', listener: (event: ServiceWorkerMessage) => void) => void;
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
  const router =
    typeof useRouter === 'function'
      ? useRouter()
      : ({ push: () => undefined } as unknown as ReturnType<typeof useRouter>);

  useEffect(() => {
    void initialize();
    void initAI();
  }, [initialize]);

  // WebAccessGate only mounts this component after session authentication.
  useEffect(() => initializeAutoSync(), []);
  useEffect(() => initializePushContextSync(), []);

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    if (typeof navigator === 'undefined') return undefined;
    if (!('serviceWorker' in navigator)) return undefined;

    const serviceWorker = (navigator as unknown as { serviceWorker?: ServiceWorkerLike }).serviceWorker;
    if (!serviceWorker || typeof serviceWorker.addEventListener !== 'function') return undefined;

    const onSwMessage = (event: ServiceWorkerMessage) => {
      const data = event?.data;
      if (!data || data.type !== 'powerlog:navigate' || typeof data.url !== 'string') return;

      const url = data.url;
      if (
        url.charAt(0) !== '/' ||
        url.includes('//') ||
        url.includes('\\') ||
        /\s/.test(url)
      ) {
        return;
      }

      router.push(url as Href);
    };

    serviceWorker.addEventListener('message', onSwMessage);

    return () => {
      serviceWorker.removeEventListener?.('message', onSwMessage);
    };
  }, [router]);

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
          <Stack.Screen
            name="achievements"
            options={{ headerShown: false, animation: 'slide_from_right' }}
          />
          <Stack.Screen
            name="form-check"
            options={{ headerShown: false, animation: 'slide_from_bottom' }}
          />
        </Stack>
        <PwaUpdateBanner />
        <OnboardingGuideModal />
      </View>
    </>
  );
}
