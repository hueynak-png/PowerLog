/**
 * Single source of truth for IronBase onboarding steps.
 * Shared by `useOnboardingStore`, `OnboardingGuideModal`, and
 * `GuideAndTutorialSection`. Kept free of React Native/Expo imports so store
 * unit tests remain lightweight and isolated.
 */

/** Unique identifier for each onboarding step. */
export type OnboardingStepKey =
  | 'welcome'
  | 'profile'
  | 'programs'
  | 'recording'
  | 'formCheck'
  | 'nutritionAnalytics'
  | 'aiSync';

/** Visual tone applied to a step in the onboarding UI. */
export type OnboardingStepTone = 'primary' | 'success' | 'danger';

/** Routes that a step's action button may navigate to. */
export type OnboardingActionRoute =
  | '/(tabs)/settings'
  | '/(tabs)/program'
  | '/(tabs)/form-check'
  | '/(tabs)/analytics';

/** Configuration for a single onboarding step. */
export interface OnboardingStepConfig {
  /** Stable identifier for the step. */
  key: OnboardingStepKey;
  /** Visual tone used when rendering the step. */
  tone: OnboardingStepTone;
  /** Optional route navigated to by the step's action button. */
  actionRoute?: OnboardingActionRoute;
}

/** Ordered list of all onboarding steps. Order defines the guided flow. */
export const ONBOARDING_STEPS: readonly OnboardingStepConfig[] = [
  { key: 'welcome', tone: 'primary' },
  { key: 'profile', tone: 'primary', actionRoute: '/(tabs)/settings' },
  { key: 'programs', tone: 'primary', actionRoute: '/(tabs)/program' },
  { key: 'recording', tone: 'danger' },
  { key: 'formCheck', tone: 'primary', actionRoute: '/(tabs)/form-check' },
  { key: 'nutritionAnalytics', tone: 'success', actionRoute: '/(tabs)/analytics' },
  { key: 'aiSync', tone: 'primary', actionRoute: '/(tabs)/settings' },
];

/** Ordered list of onboarding step keys, derived from `ONBOARDING_STEPS`. */
export const ONBOARDING_STEP_KEYS: readonly OnboardingStepKey[] = ONBOARDING_STEPS.map(
  (step) => step.key
);

/** Total number of onboarding steps. */
export const TOTAL_ONBOARDING_STEPS = ONBOARDING_STEPS.length;
