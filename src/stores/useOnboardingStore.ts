import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { create } from 'zustand';

import { TOTAL_ONBOARDING_STEPS } from '@/src/lib/onboardingSteps';
import {
  getScopedLocalStorageItem,
  removeScopedLocalStorageItem,
  scopedStorageKey,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

export { TOTAL_ONBOARDING_STEPS };
export const ONBOARDING_STORAGE_KEY = 'ironbase-onboarding-v2';

const DONE_VALUE = 'done';

export type OnboardingMode = 'first-run' | 'replay';

export interface OnboardingState {
  isHydrated: boolean;
  hasCompleted: boolean;
  isVisible: boolean;
  currentStep: number;
  mode: OnboardingMode;
  hydratedScope: string | null;
  hydrateAndAutoShow: () => Promise<void>;
  openTutorial: (step?: number) => void;
  nextStep: () => Promise<void>;
  prevStep: () => void;
  goToStep: (step: number) => void;
  completeOnboarding: () => Promise<void>;
  dismissOnboarding: () => Promise<void>;
  dismissForSession: () => void;
  resetOnboarding: () => Promise<void>;
}

const clampStep = (step: number): number => {
  if (!Number.isFinite(step)) {
    return 0;
  }
  return Math.min(TOTAL_ONBOARDING_STEPS - 1, Math.max(0, Math.trunc(step)));
};

async function readPersistedCompletion(scopeKey: string): Promise<boolean> {
  try {
    if (Platform.OS === 'web') {
      return getScopedLocalStorageItem(ONBOARDING_STORAGE_KEY) === DONE_VALUE;
    }
    const stored = await AsyncStorage.getItem(scopeKey);
    return stored === DONE_VALUE;
  } catch {
    return false;
  }
}

async function persistCompletion(scopeKey: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      setScopedLocalStorageItem(ONBOARDING_STORAGE_KEY, DONE_VALUE);
      return;
    }
    await AsyncStorage.setItem(scopeKey, DONE_VALUE);
  } catch {
    // Ignore storage failures (e.g. quota exceeded or private browsing).
  }
}

async function clearPersistedCompletion(scopeKey: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      removeScopedLocalStorageItem(ONBOARDING_STORAGE_KEY);
      return;
    }
    await AsyncStorage.removeItem(scopeKey);
  } catch {
    // Ignore storage failures.
  }
}

let inFlightHydration: { scope: string; promise: Promise<void> } | null = null;

export const useOnboardingStore = create<OnboardingState>((set, get) => ({
  isHydrated: false,
  hasCompleted: false,
  isVisible: false,
  currentStep: 0,
  mode: 'first-run',
  hydratedScope: null,

  hydrateAndAutoShow: async () => {
    const scope = scopedStorageKey(ONBOARDING_STORAGE_KEY);
    const current = get();
    if (current.isHydrated && current.hydratedScope === scope) {
      return;
    }

    if (inFlightHydration && inFlightHydration.scope === scope) {
      return inFlightHydration.promise;
    }

    const promise = (async () => {
      const done = await readPersistedCompletion(scope);
      // Ignore stale result if the active user changed while awaiting AsyncStorage.
      if (scopedStorageKey(ONBOARDING_STORAGE_KEY) !== scope) {
        return;
      }

      const latest = get();
      if (latest.isVisible && latest.mode === 'replay') {
        set({
          isHydrated: true,
          hydratedScope: scope,
          hasCompleted: done,
          isVisible: true,
          mode: 'replay',
          currentStep: latest.currentStep,
        });
        return;
      }

      if (done) {
        set({
          isHydrated: true,
          hydratedScope: scope,
          hasCompleted: true,
          isVisible: false,
        });
      } else {
        set({
          isHydrated: true,
          hydratedScope: scope,
          hasCompleted: false,
          isVisible: true,
          mode: 'first-run',
          currentStep: 0,
        });
      }
    })();

    inFlightHydration = { scope, promise };
    try {
      await promise;
    } finally {
      if (inFlightHydration?.promise === promise) {
        inFlightHydration = null;
      }
    }
  },

  openTutorial: (step = 0) => {
    set({
      isVisible: true,
      mode: 'replay',
      currentStep: clampStep(step),
    });
  },

  nextStep: async () => {
    const { currentStep } = get();
    if (currentStep >= TOTAL_ONBOARDING_STEPS - 1) {
      await get().completeOnboarding();
      return;
    }
    set({ currentStep: clampStep(currentStep + 1) });
  },

  prevStep: () => {
    set((state) => ({
      currentStep: Math.max(0, state.currentStep - 1),
    }));
  },

  goToStep: (step: number) => {
    set({ currentStep: clampStep(step) });
  },

  completeOnboarding: async () => {
    const scope = scopedStorageKey(ONBOARDING_STORAGE_KEY);
    set({
      hasCompleted: true,
      isVisible: false,
      isHydrated: true,
      hydratedScope: scope,
    });
    await persistCompletion(scope);
  },

  dismissOnboarding: async () => {
    const { mode } = get();
    if (mode === 'first-run') {
      const scope = scopedStorageKey(ONBOARDING_STORAGE_KEY);
      set({
        hasCompleted: true,
        isVisible: false,
        isHydrated: true,
        hydratedScope: scope,
      });
      await persistCompletion(scope);
      return;
    }

    set({ isVisible: false });
  },

  dismissForSession: () => {
    set({ isVisible: false });
  },

  resetOnboarding: async () => {
    const scope = scopedStorageKey(ONBOARDING_STORAGE_KEY);
    inFlightHydration = null;
    set({
      hasCompleted: false,
      isHydrated: false,
      isVisible: false,
      currentStep: 0,
      mode: 'first-run',
      hydratedScope: null,
    });
    await clearPersistedCompletion(scope);
  },
}));
