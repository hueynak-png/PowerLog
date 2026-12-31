import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import {
  ONBOARDING_STEPS,
  ONBOARDING_STEP_KEYS,
} from '../lib/onboardingSteps';
import { useAuthStore } from './useAuthStore';
import {
  ONBOARDING_STORAGE_KEY,
  TOTAL_ONBOARDING_STEPS,
  useOnboardingStore,
} from './useOnboardingStore';

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

let webStorageData: Record<string, string> = {};
let asyncStorageData: Record<string, string> = {};
let createdWindow = false;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
const originalPlatformOS = Platform.OS;

const setPlatformOS = (os: 'web' | 'ios' | 'android'): void => {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    writable: true,
    value: os,
  });
};

const installLocalStorageStub = (): void => {
  webStorageData = {};

  const stub: StorageLike = {
    getItem: (key) =>
      Object.prototype.hasOwnProperty.call(webStorageData, key) ? webStorageData[key] : null,
    setItem: (key, value) => {
      webStorageData[key] = String(value);
    },
    removeItem: (key) => {
      delete webStorageData[key];
    },
  };

  const g = globalThis as any;
  if (typeof g.window === 'undefined') {
    g.window = { localStorage: stub };
    createdWindow = true;
    return;
  }

  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(g.window, 'localStorage');
  try {
    Object.defineProperty(g.window, 'localStorage', {
      configurable: true,
      writable: true,
      value: stub,
    });
  } catch {
    g.window.localStorage = stub;
  }
};

const restoreLocalStorageStub = (): void => {
  const g = globalThis as any;
  if (createdWindow) {
    delete g.window;
    createdWindow = false;
    originalLocalStorageDescriptor = undefined;
    webStorageData = {};
    return;
  }

  if (g.window) {
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(g.window, 'localStorage', originalLocalStorageDescriptor);
    } else {
      try {
        delete g.window.localStorage;
      } catch {
        // no-op
      }
    }
  }

  originalLocalStorageDescriptor = undefined;
  webStorageData = {};
};

describe('useOnboardingStore', () => {
  beforeEach(() => {
    installLocalStorageStub();
    asyncStorageData = {};

    (AsyncStorage.getItem as jest.Mock).mockImplementation(async (key: string) =>
      Object.prototype.hasOwnProperty.call(asyncStorageData, key) ? asyncStorageData[key] : null
    );
    (AsyncStorage.setItem as jest.Mock).mockImplementation(async (key: string, value: string) => {
      asyncStorageData[key] = String(value);
    });
    (AsyncStorage.removeItem as jest.Mock).mockImplementation(async (key: string) => {
      delete asyncStorageData[key];
    });
    jest.clearAllMocks();

    setPlatformOS('web');
    useAuthStore.getState().clearAuthSession();
    useOnboardingStore.setState({
      isHydrated: false,
      hasCompleted: false,
      isVisible: false,
      currentStep: 0,
      mode: 'first-run',
      hydratedScope: null,
    });
  });

  afterEach(() => {
    setPlatformOS(originalPlatformOS as 'web' | 'ios' | 'android');
    restoreLocalStorageStub();
  });

  it('exports the expected step count and storage key constants', () => {
    expect(TOTAL_ONBOARDING_STEPS).toBe(7);
    expect(ONBOARDING_STORAGE_KEY).toBe('ironbase-onboarding-v2');
    expect(ONBOARDING_STEPS.length).toBe(TOTAL_ONBOARDING_STEPS);
    expect(ONBOARDING_STEP_KEYS).toEqual([
      'welcome',
      'profile',
      'programs',
      'recording',
      'formCheck',
      'nutritionAnalytics',
      'aiSync',
    ]);
  });

  it('auto-shows first-run walkthrough when no completion flag is persisted (web)', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-1',
      email: 'u1@example.com',
      role: 'owner',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();

    const state = useOnboardingStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.hasCompleted).toBe(false);
    expect(state.isVisible).toBe(true);
    expect(state.mode).toBe('first-run');
    expect(state.currentStep).toBe(0);
  });

  it('does not auto-show when completion flag is already persisted (web)', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-1',
      email: 'u1@example.com',
      role: 'owner',
    });
    webStorageData[`${ONBOARDING_STORAGE_KEY}:user-1`] = 'done';

    await useOnboardingStore.getState().hydrateAndAutoShow();

    const state = useOnboardingStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.hasCompleted).toBe(true);
    expect(state.isVisible).toBe(false);
  });

  it('upgrades v1 completion flags by auto-showing the v2 onboarding and persisting completion under v2', async () => {
    const userId = 'user-upgrade';
    useAuthStore.getState().setAuthSession({
      userId,
      email: 'upgrade@example.com',
      role: 'owner',
    });
    webStorageData[`ironbase-onboarding-v1:${userId}`] = 'done';

    await useOnboardingStore.getState().hydrateAndAutoShow();

    let state = useOnboardingStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.hasCompleted).toBe(false);
    expect(state.isVisible).toBe(true);
    expect(state.mode).toBe('first-run');
    expect(state.currentStep).toBe(0);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`]).toBeUndefined();

    await useOnboardingStore.getState().completeOnboarding();

    state = useOnboardingStore.getState();
    expect(state.hasCompleted).toBe(true);
    expect(state.isVisible).toBe(false);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`]).toBe('done');
    // Legacy v1 flag is left untouched
    expect(webStorageData[`ironbase-onboarding-v1:${userId}`]).toBe('done');
  });

  it('preserves an active replay modal when hydration resolves afterwards', async () => {
    const userId = 'user-replay';
    useAuthStore.getState().setAuthSession({
      userId,
      email: 'replay@example.com',
      role: 'owner',
    });
    webStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`] = 'done';

    const hydration = useOnboardingStore.getState().hydrateAndAutoShow();
    // Open the replay modal before hydration resolves
    useOnboardingStore.getState().openTutorial(3);

    await hydration;

    const state = useOnboardingStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.hydratedScope).toBe(`${ONBOARDING_STORAGE_KEY}:${userId}`);
    expect(state.hasCompleted).toBe(true);
    expect(state.isVisible).toBe(true);
    expect(state.mode).toBe('replay');
    expect(state.currentStep).toBe(3);
  });

  it('is idempotent per hydrated user when hydrateAndAutoShow is called repeatedly', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-1',
      email: 'u1@example.com',
      role: 'owner',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();
    useOnboardingStore.getState().goToStep(3);

    // Calling hydrateAndAutoShow again for the same hydrated user should not reset step/visibility
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().currentStep).toBe(3);
    expect(useOnboardingStore.getState().isVisible).toBe(true);

    // After dismissing, calling hydrateAndAutoShow again for the same user stays closed
    await useOnboardingStore.getState().dismissOnboarding();
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
  });

  it('supports native AsyncStorage persistence with scoped key', async () => {
    setPlatformOS('ios');
    useAuthStore.getState().setAuthSession({
      userId: 'native-user',
      email: 'native@example.com',
      role: 'member',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(AsyncStorage.getItem).toHaveBeenCalledWith(`${ONBOARDING_STORAGE_KEY}:native-user`);
    expect(useOnboardingStore.getState().isVisible).toBe(true);

    await useOnboardingStore.getState().completeOnboarding();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(
      `${ONBOARDING_STORAGE_KEY}:native-user`,
      'done'
    );
    expect(asyncStorageData[`${ONBOARDING_STORAGE_KEY}:native-user`]).toBe('done');
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isVisible).toBe(false);

    // Simulate fresh cold start for the same native user
    useOnboardingStore.setState({
      isHydrated: false,
      hasCompleted: false,
      isVisible: false,
      currentStep: 0,
      mode: 'first-run',
      hydratedScope: null,
    });
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isVisible).toBe(false);
  });

  it('opens replay tutorial at clamped chapter index', () => {
    useOnboardingStore.getState().openTutorial(4);
    let state = useOnboardingStore.getState();
    expect(state.isVisible).toBe(true);
    expect(state.mode).toBe('replay');
    expect(state.currentStep).toBe(4);

    useOnboardingStore.getState().openTutorial(-3);
    expect(useOnboardingStore.getState().currentStep).toBe(0);

    useOnboardingStore.getState().openTutorial(99);
    expect(useOnboardingStore.getState().currentStep).toBe(TOTAL_ONBOARDING_STEPS - 1);

    useOnboardingStore.getState().openTutorial(Number.NaN);
    expect(useOnboardingStore.getState().currentStep).toBe(0);
  });

  it('advances, rewinds, clamps goToStep, and completes on last nextStep', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-steps',
      email: null,
      role: 'owner',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().currentStep).toBe(0);

    // prevStep clamps >= 0
    useOnboardingStore.getState().prevStep();
    expect(useOnboardingStore.getState().currentStep).toBe(0);

    await useOnboardingStore.getState().nextStep();
    expect(useOnboardingStore.getState().currentStep).toBe(1);

    useOnboardingStore.getState().goToStep(4);
    expect(useOnboardingStore.getState().currentStep).toBe(4);

    useOnboardingStore.getState().prevStep();
    expect(useOnboardingStore.getState().currentStep).toBe(3);

    // goToStep clamps to [0, TOTAL_ONBOARDING_STEPS - 1]
    useOnboardingStore.getState().goToStep(100);
    expect(useOnboardingStore.getState().currentStep).toBe(TOTAL_ONBOARDING_STEPS - 1);

    useOnboardingStore.getState().goToStep(-5);
    expect(useOnboardingStore.getState().currentStep).toBe(0);

    // Advancing from the last step completes onboarding and persists 'done'
    useOnboardingStore.getState().goToStep(TOTAL_ONBOARDING_STEPS - 1);
    await useOnboardingStore.getState().nextStep();

    const state = useOnboardingStore.getState();
    expect(state.hasCompleted).toBe(true);
    expect(state.isVisible).toBe(false);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-steps`]).toBe('done');
  });

  it('dismissOnboarding marks first-run as done, but closes replay without mutating completion', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-dismiss',
      email: null,
      role: 'owner',
    });

    // 1) Replay dismiss before completion does NOT mark completed
    useOnboardingStore.getState().openTutorial(2);
    await useOnboardingStore.getState().dismissOnboarding();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(false);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-dismiss`]).toBeUndefined();

    // 2) First-run dismiss DOES persist 'done' and set hasCompleted: true
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().isVisible).toBe(true);
    expect(useOnboardingStore.getState().mode).toBe('first-run');

    await useOnboardingStore.getState().dismissOnboarding();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-dismiss`]).toBe('done');

    // 3) Replay after completion keeps hasCompleted: true on dismiss
    useOnboardingStore.getState().openTutorial(1);
    expect(useOnboardingStore.getState().isVisible).toBe(true);
    expect(useOnboardingStore.getState().mode).toBe('replay');
    await useOnboardingStore.getState().dismissOnboarding();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
  });

  it('resetOnboarding clears persisted flag and resets hydration/completion state', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-reset',
      email: null,
      role: 'owner',
    });

    await useOnboardingStore.getState().completeOnboarding();
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-reset`]).toBe('done');
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isHydrated).toBe(true);

    await useOnboardingStore.getState().resetOnboarding();
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-reset`]).toBeUndefined();
    expect(useOnboardingStore.getState().hasCompleted).toBe(false);
    expect(useOnboardingStore.getState().isHydrated).toBe(false);

    // Next hydrateAndAutoShow should auto-show again
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().isVisible).toBe(true);
    expect(useOnboardingStore.getState().mode).toBe('first-run');
  });

  it('isolates onboarding completion state per authenticated user', async () => {
    useAuthStore.getState().setAuthSession({
      userId: 'user-a',
      email: 'a@example.com',
      role: 'owner',
    });
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().isVisible).toBe(true);

    await useOnboardingStore.getState().completeOnboarding();
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-a`]).toBe('done');

    // Switch to user-b: should auto-show independently
    useAuthStore.getState().setAuthSession({
      userId: 'user-b',
      email: 'b@example.com',
      role: 'member',
    });
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().hasCompleted).toBe(false);
    expect(useOnboardingStore.getState().isVisible).toBe(true);
    expect(useOnboardingStore.getState().mode).toBe('first-run');
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:user-b`]).toBeUndefined();

    // Switch back to user-a: still completed, does not auto-show
    useAuthStore.getState().setAuthSession({
      userId: 'user-a',
      email: 'a@example.com',
      role: 'owner',
    });
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isVisible).toBe(false);
  });

  it('dismissForSession temporarily hides first-run modal without persisting completion so remaining steps are not lost', async () => {
    const userId = 'user-quick-action';
    useAuthStore.getState().setAuthSession({
      userId,
      email: 'qa@example.com',
      role: 'owner',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();
    await useOnboardingStore.getState().nextStep(); // Step 2 (index 1, profile -> Go to Settings)
    expect(useOnboardingStore.getState().currentStep).toBe(1);
    expect(useOnboardingStore.getState().mode).toBe('first-run');

    // Earlier-step inline quick action dismisses only for the active session
    useOnboardingStore.getState().dismissForSession();

    let state = useOnboardingStore.getState();
    expect(state.isVisible).toBe(false);
    expect(state.hasCompleted).toBe(false);
    expect(state.currentStep).toBe(1);
    expect(state.mode).toBe('first-run');
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`]).toBeUndefined();

    // Within the same hydrated session, route changes re-calling hydrateAndAutoShow keep it hidden
    await useOnboardingStore.getState().hydrateAndAutoShow();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(false);

    // On a subsequent cold start / fresh app session, first-run onboarding still auto-shows
    useOnboardingStore.setState({
      isHydrated: false,
      hasCompleted: false,
      isVisible: false,
      currentStep: 0,
      mode: 'first-run',
      hydratedScope: null,
    });
    await useOnboardingStore.getState().hydrateAndAutoShow();
    state = useOnboardingStore.getState();
    expect(state.isVisible).toBe(true);
    expect(state.hasCompleted).toBe(false);
    expect(state.mode).toBe('first-run');

    // Final step CTA or explicit Skip still permanently completes onboarding
    await useOnboardingStore.getState().completeOnboarding();
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(webStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`]).toBe('done');
  });

  it('dismissForSession does not write to native AsyncStorage and preserves replay completion state', async () => {
    setPlatformOS('ios');
    const userId = 'native-quick-action';
    useAuthStore.getState().setAuthSession({
      userId,
      email: 'native-qa@example.com',
      role: 'member',
    });

    await useOnboardingStore.getState().hydrateAndAutoShow();
    useOnboardingStore.getState().goToStep(2);
    useOnboardingStore.getState().dismissForSession();

    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(asyncStorageData[`${ONBOARDING_STORAGE_KEY}:${userId}`]).toBeUndefined();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(false);
    expect(useOnboardingStore.getState().currentStep).toBe(2);

    // After permanent completion, replay + dismissForSession keeps hasCompleted: true
    await useOnboardingStore.getState().completeOnboarding();
    useOnboardingStore.getState().openTutorial(4);
    useOnboardingStore.getState().dismissForSession();
    expect(useOnboardingStore.getState().isVisible).toBe(false);
    expect(useOnboardingStore.getState().hasCompleted).toBe(true);
    expect(useOnboardingStore.getState().currentStep).toBe(4);
  });
});
