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

const readPersistedCompletion = (): boolean =>
  getScopedLocalStorageItem(ONBOARDING_STORAGE_KEY) === DONE_VALUE;

const persistCompletion = (): void => {
  setScopedLocalStorageItem(ONBOARDING_STORAGE_KEY, DONE_VALUE);
};

const clearPersistedCompletion = (): void => {
  removeScopedLocalStorageItem(ONBOARDING_STORAGE_KEY);
};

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

    const done = readPersistedCompletion();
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
    persistCompletion();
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
      persistCompletion();
      return;
    }

    set({ isVisible: false });
  },

  dismissForSession: () => {
    set({ isVisible: false });
  },

  resetOnboarding: async () => {
    set({
      hasCompleted: false,
      isVisible: false,
      isHydrated: false,
      currentStep: 0,
      mode: 'first-run',
      hydratedScope: null,
    });
    clearPersistedCompletion();
  },
}));
