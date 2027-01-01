import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AnimatedSheet, Button, NumberField } from '@/src/components/ui';
import { useColorScheme } from '@/components/useColorScheme';
import type {
  NutritionCyclingMode,
  NutritionDayType,
  NutritionGoal,
  NutritionRolloverMode,
  Profile,
} from '@/src/domain/types';
import {
  calculateProteinPerKg,
  DEFAULT_WEEKLY_WEIGHT_RATE_PCT,
} from '@/src/lib/nutrition';
import type { WeeklyTrainingNutritionContext } from '@/src/lib/nutritionContext';
import {
  buildMacroDayPlan,
  isAutoTrainingBoostEnabled,
  summarizeAutoBoostForWeek,
  type MacroDayPlan,
} from '@/src/lib/nutritionDynamicEngine';
import { resolveBaselineNutritionTargets } from '@/src/services/nutritionTargetsFacade';
import {
  triggerHapticSelection,
  triggerHapticSuccess,
  triggerHapticWarning,
} from '@/src/lib/haptics';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface NutritionTargetSheetProps {
  visible: boolean;
  isZh: boolean;
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  weeklyTrainingContext?: WeeklyTrainingNutritionContext | null;
  /** Preferred save callback. Accepts a `Partial<Profile>` patch. */
  onSaveTargets?: (targets: Partial<Profile>) => Promise<void>;
  /** Alias kept for callers that use the shorter name. */
  onSave?: (targets: Partial<Profile>) => Promise<void>;
  onClose: () => void;
}

type TargetMode = 'auto' | 'custom';
type SubMode = 'auto' | 'custom';
type BoostKey = 'auto' | '6' | '10' | '14';

interface SegmentOption<T extends string> {
  key: T;
  label: string;
  testID?: string;
}

interface BoostPreset {
  key: BoostKey;
  pct: number;
  label: string;
}

const GOAL_OPTIONS: ReadonlyArray<{
  key: NutritionGoal;
  i18nKey: string;
  zhFallback: string;
  enFallback: string;
}> = [
  { key: 'cut', i18nKey: 'nutrition.goalCut', zhFallback: '减脂', enFallback: 'Cut' },
  { key: 'recomp', i18nKey: 'nutrition.goalRecomp', zhFallback: '重组', enFallback: 'Recomp' },
  { key: 'maintain', i18nKey: 'nutrition.goalMaintain', zhFallback: '维持', enFallback: 'Maintain' },
  { key: 'bulk', i18nKey: 'nutrition.goalBulk', zhFallback: '增肌', enFallback: 'Bulk' },
];

const buildBoostPresets = (isZh: boolean): ReadonlyArray<BoostPreset> => [
  { key: 'auto', pct: 0, label: isZh ? '自动' : 'Auto' },
  { key: '6', pct: 0.06, label: '+6%' },
  { key: '10', pct: 0.1, label: '+10%' },
  { key: '14', pct: 0.14, label: '+14%' },
];

const BOOST_PCT_BY_KEY: Record<BoostKey, number> = {
  auto: 0,
  '6': 0.06,
  '10': 0.1,
  '14': 0.14,
};

const MANUAL_BOOST_PCTS: ReadonlyArray<number> = [0.06, 0.1, 0.14];

const PROTEIN_MIN = 40;
const PROTEIN_MAX = 400;
const CALORIE_MIN = 1000;
const CALORIE_MAX = 6000;
const FAT_MIN = 25;
const FAT_MAX = 200;
const CARB_MIN = 0;
const CARB_MAX = 900;

const isPositiveFinite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const normalizeTargetValue = (
  value: number | null | undefined,
  min: number,
  max: number,
): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) return null;
  return rounded;
};

/**
 * Snaps a persisted manual boost percentage onto the 6% / 10% / 14% presets.
 * Non-positive or non-finite values mean "auto" (0).
 */
const snapBoostPct = (value: number | null | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  let best = MANUAL_BOOST_PCTS[0];
  for (const pct of MANUAL_BOOST_PCTS) {
    if (Math.abs(pct - value) < Math.abs(best - value)) best = pct;
  }
  return best;
};

const boostKeyFor = (pct: number): BoostKey => {
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return 'auto';
  let bestKey: BoostKey = '10';
  let bestDiff = Number.POSITIVE_INFINITY;
  const keys: ReadonlyArray<BoostKey> = ['6', '10', '14'];
  for (const key of keys) {
    const diff = Math.abs(BOOST_PCT_BY_KEY[key] - pct);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestKey = key;
    }
  }
  return bestKey;
};

/** Formats a fractional boost (0.085) as a compact percent ("8.5", "10"). */
const formatBoostPct = (pct: number): string => {
  if (!Number.isFinite(pct) || pct <= 0) return '0';
  const percent = Math.round(pct * 1000) / 10;
  return String(percent);
};

const formatInt = (value: number): string => {
  const rounded = Math.round(Number.isFinite(value) ? value : 0);
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return rounded < 0 ? `-${digits}` : digits;
};

const formatWeeklyRate = (ratePct: number, isZh: boolean): string => {
  const suffix = isZh ? '%/周' : '%/wk';
  if (!Number.isFinite(ratePct) || ratePct === 0) return `0${suffix}`;
  const sign = ratePct > 0 ? '+' : '-';
  const magnitude = Math.abs(ratePct);
  const text = Number.isInteger(magnitude)
    ? String(magnitude)
    : String(Math.round(magnitude * 100) / 100);
  return `${sign}${text}${suffix}`;
};

interface PreviewRow {
  key: string;
  label: string;
  plan: MacroDayPlan;
}

type SheetStyles = ReturnType<typeof createStyles>;

interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (key: T) => void;
  styles: SheetStyles;
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  styles,
}: SegmentedControlProps<T>) {
  return (
    <View style={styles.segmentRow} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.key === value;
        return (
          <Pressable
            key={option.key}
            onPress={() => onChange(option.key)}
            style={({ pressed }) => [
              styles.segment,
              selected && styles.segmentSelected,
              pressed && styles.segmentPressed,
            ]}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            testID={option.testID}
          >
            <Text
              style={[styles.segmentText, selected && styles.segmentTextSelected]}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function NutritionTargetSheet({
  visible,
  isZh,
  profile,
  latestBodyweightKg,
  weeklyTrainingContext,
  onSaveTargets,
  onSave,
  onClose,
}: NutritionTargetSheetProps) {
  const colors = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);

  const saveHandler = onSaveTargets ?? onSave;
  const bodyweight = isPositiveFinite(latestBodyweightKg) ? latestBodyweightKg : null;

  const [goal, setGoal] = useState<NutritionGoal>('maintain');
  const [cyclingMode, setCyclingMode] = useState<NutritionCyclingMode>('training_rest');
  const [rolloverMode, setRolloverMode] = useState<NutritionRolloverMode>('gentle_weekly');
  const [boostPct, setBoostPct] = useState<number>(0);
  const [mode, setMode] = useState<TargetMode>('auto');
  const [proteinValue, setProteinValue] = useState<number | null>(null);
  const [calorieValue, setCalorieValue] = useState<number | null>(null);
  const [fatMode, setFatMode] = useState<SubMode>('auto');
  const [fatValue, setFatValue] = useState<number | null>(null);
  const [carbMode, setCarbMode] = useState<SubMode>('auto');
  const [carbValue, setCarbValue] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);

  // Initialize form only on the closed -> open transition so mid-save refreshes
  // never reset the user's pending edits or the saving state.
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!visible || wasVisible) return;

    const resolvedGoal: NutritionGoal = profile?.nutritionGoal ?? 'maintain';
    const resolvedCycling: NutritionCyclingMode =
      profile?.nutritionCyclingMode ?? 'training_rest';
    const resolvedRollover: NutritionRolloverMode =
      profile?.nutritionRolloverMode ?? 'gentle_weekly';

    const { fullTargets: full } = resolveBaselineNutritionTargets({
      profile,
      latestBodyweightKg,
      goal: resolvedGoal,
    });

    const profileFat = profile?.fatTargetGrams;
    const profileCarb = profile?.carbTargetGrams;
    const hasCustomFat = isPositiveFinite(profileFat);
    const hasCustomCarb = isPositiveFinite(profileCarb);

    const hasCustomTargets =
      isPositiveFinite(profile?.proteinTargetGrams) ||
      isPositiveFinite(profile?.calorieTarget) ||
      hasCustomFat ||
      hasCustomCarb;

    setGoal(resolvedGoal);
    setCyclingMode(resolvedCycling);
    setRolloverMode(resolvedRollover);
    setBoostPct(
      isAutoTrainingBoostEnabled(profile)
        ? 0
        : snapBoostPct(profile?.trainingDayCalorieBoostPct),
    );
    setMode(hasCustomTargets ? 'custom' : 'auto');
    setProteinValue(full.proteinTarget);
    setCalorieValue(full.calorieTarget);
    setFatMode(hasCustomFat ? 'custom' : 'auto');
    setFatValue(hasCustomFat ? Math.round(profileFat as number) : full.fatTargetGrams);
    setCarbMode(hasCustomCarb ? 'custom' : 'auto');
    setCarbValue(hasCustomCarb ? Math.round(profileCarb as number) : full.carbTargetGrams);
    setError(null);
    setIsSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  /* ---------------------------------------------------------------------- */
  /* Auto derivation for the current phase goal                             */
  /* ---------------------------------------------------------------------- */

  const autoFull = resolveBaselineNutritionTargets({
    profile: null,
    latestBodyweightKg,
    goal,
  }).fullTargets;

  const goalOptions: ReadonlyArray<SegmentOption<NutritionGoal>> = GOAL_OPTIONS.map(
    (option) => ({
      key: option.key,
      label: String(
        t(option.i18nKey, {
          defaultValue: isZh ? option.zhFallback : option.enFallback,
        }),
      ),
      testID: `nutrition-goal-${option.key}`,
    }),
  );

  const goalLabel =
    goalOptions.find((option) => option.key === goal)?.label ??
    (isZh ? '维持' : 'Maintain');

  const weeklyRatePct = (() => {
    const stored = profile?.targetWeeklyWeightRatePct;
    if (
      profile?.nutritionGoal === goal &&
      typeof stored === 'number' &&
      Number.isFinite(stored)
    ) {
      return stored;
    }
    return DEFAULT_WEEKLY_WEIGHT_RATE_PCT[goal];
  })();

  /* ---------------------------------------------------------------------- */
  /* Effective (preview / save) values                                      */
  /* ---------------------------------------------------------------------- */

  const usingCustom = mode === 'custom';

  const previewProtein =
    usingCustom && isPositiveFinite(proteinValue)
      ? Math.round(proteinValue)
      : autoFull.proteinTarget;
  const previewCalories =
    usingCustom && isPositiveFinite(calorieValue)
      ? Math.round(calorieValue)
      : autoFull.calorieTarget;

  const customFatGrams =
    usingCustom && fatMode === 'custom' && isPositiveFinite(fatValue)
      ? Math.round(fatValue)
      : null;
  const customCarbGrams =
    usingCustom &&
    carbMode === 'custom' &&
    typeof carbValue === 'number' &&
    Number.isFinite(carbValue) &&
    carbValue >= 0
      ? Math.round(carbValue)
      : null;

  const trainingDaysPerWeek = (() => {
    const raw = profile?.preferredTrainingDaysPerWeek;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 4;
    return Math.min(7, Math.max(0, Math.round(raw)));
  })();

  const heavyDaysPerWeek = (() => {
    if (cyclingMode !== 'intensity_tiered' || trainingDaysPerWeek === 0) return 0;
    return Math.min(trainingDaysPerWeek, Math.max(1, Math.round(trainingDaysPerWeek / 2)));
  })();

  const previewBaseline = resolveBaselineNutritionTargets({
    profile: {
      proteinTargetGrams: previewProtein,
      calorieTarget: previewCalories,
      fatTargetGrams: customFatGrams ?? undefined,
      carbTargetGrams: customCarbGrams ?? undefined,
      nutritionGoal: goal,
      nutritionCyclingMode: cyclingMode,
      nutritionRolloverMode: rolloverMode,
      trainingDayCalorieBoostPct: boostPct,
      preferredTrainingDaysPerWeek: trainingDaysPerWeek,
    },
    latestBodyweightKg,
    goal,
    trainingDaysPerWeek,
    heavyDaysPerWeek,
    weeklyTrainingContext,
  });

  const resolvedMacros = previewBaseline.fullTargets;
  const dayCalorieTargets = previewBaseline.dayTypeCalories;

  const fatFloorGrams = resolvedMacros.fatFloorGrams;
  const customProteinPerKg = calculateProteinPerKg(previewProtein, bodyweight);

  const fatBelowFloor =
    usingCustom && customFatGrams !== null && customFatGrams < fatFloorGrams;
  const macroConflict = usingCustom && resolvedMacros.hasMacroCalorieConflict;

  const warnings: Array<{ key: string; text: string }> = [];
  if (fatBelowFloor) {
    warnings.push({
      key: 'fat-floor',
      text: isZh
        ? `脂肪 ${customFatGrams} g 低于生理底线 ≥ ${fatFloorGrams} g，可能与热量目标或恢复冲突。`
        : `Fat ${customFatGrams} g is below the ${fatFloorGrams} g physiological floor and may conflict with your calorie target.`,
    });
  }
  if (macroConflict) {
    const delta = resolvedMacros.macroConflictDeltaKcal;
    const signed = delta > 0 ? `+${delta}` : `${delta}`;
    warnings.push({
      key: 'macro-conflict',
      text: isZh
        ? `4/4/9 宏量合计与目标热量相差 ${signed} kcal，请微调碳水或脂肪。`
        : `4/4/9 macro calories differ from the calorie target by ${signed} kcal — adjust carbs or fat.`,
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Training day / rest day preview                                        */
  /* ---------------------------------------------------------------------- */

  const isAutoBoost = boostPct === 0;

  const autoBoostSummary = summarizeAutoBoostForWeek(
    weeklyTrainingContext,
    profile?.preferredTrainingDaysPerWeek ?? 4,
  );

  const autoBoostHint = (() => {
    if (!isAutoBoost) return null;

    const D_T = autoBoostSummary.trainingDaysPerWeek;
    const D_R = autoBoostSummary.restDaysPerWeek;
    const avgText = formatBoostPct(autoBoostSummary.weeklyAvgBoostPct);
    const minText = formatBoostPct(autoBoostSummary.minTrainingBoostPct);
    const maxText = formatBoostPct(autoBoostSummary.maxTrainingBoostPct);

    let text: string;

    if (autoBoostSummary.isDeloadWeek) {
      text = isZh
        ? '当前为减载周 · 自动收窄上浮至 +4%'
        : 'Deload week · auto boost narrowed to +4%';
    } else if (autoBoostSummary.hasActiveProgramSchedule) {
      if (autoBoostSummary.minTrainingBoostPct !== autoBoostSummary.maxTrainingBoostPct) {
        text = isZh
          ? `按本周课表自动计算（${D_T}练${D_R}休 · 常规 +${minText}% / 重训 +${maxText}%，均 +${avgText}%）`
          : `Auto from this week's schedule (${D_T} training / ${D_R} rest · regular +${minText}% / heavy +${maxText}%, avg +${avgText}%)`;
      } else {
        text = isZh
          ? `按本周课表自动计算（${D_T}练${D_R}休 · 均上浮 +${avgText}%）`
          : `Auto from this week's schedule (${D_T} training / ${D_R} rest · uniform +${avgText}%)`;
      }
    } else {
      text = isZh
        ? `按每周 ${D_T} 练 ${D_R} 休自动匹配 +${avgText}%（开启训练计划后随课表负荷自动微调）`
        : `Auto-matched to ${D_T} training / ${D_R} rest days per week (+${avgText}%); enable a training plan to fine-tune by session load`;
    }

    if (autoBoostSummary.frequencyCapped) {
      text += isZh
        ? ' · 已按高频训练自动限幅保护休息日'
        : ' · capped to protect rest days at high frequency';
    }

    return text;
  })();

  const mapDayType = (dayType: NutritionDayType): NutritionDayType => {
    if (cyclingMode === 'flat') return 'rest';
    if (cyclingMode === 'training_rest' && dayType === 'heavy') return 'training';
    return dayType;
  };

  const buildPreviewPlan = (calories: number, dayType: NutritionDayType): MacroDayPlan =>
    buildMacroDayPlan({
      calories,
      protein: previewProtein,
      bodyweightKg: bodyweight,
      dayType: mapDayType(dayType),
      customFatGrams,
      customCarbGrams,
      baseAvgCaloriesForFloor: previewCalories,
    });

  const previewRows: PreviewRow[] = [];
  if (cyclingMode === 'intensity_tiered') {
    previewRows.push({
      key: 'heavy',
      label: isZh ? '重训日' : 'Heavy',
      plan: buildPreviewPlan(dayCalorieTargets.heavy, 'heavy'),
    });
  }
  previewRows.push({
    key: 'training',
    label: isZh ? '训练日' : 'Training',
    plan: buildPreviewPlan(dayCalorieTargets.training, 'training'),
  });
  previewRows.push({
    key: 'rest',
    label: isZh ? '休息日' : 'Rest',
    plan: buildPreviewPlan(dayCalorieTargets.rest, 'rest'),
  });

  /* ---------------------------------------------------------------------- */
  /* Options                                                                */
  /* ---------------------------------------------------------------------- */

  const cyclingOptions: ReadonlyArray<SegmentOption<NutritionCyclingMode>> = [
    {
      key: 'training_rest',
      label: isZh ? '训练/休息' : 'Train/Rest',
      testID: 'nutrition-cycling-training_rest',
    },
    {
      key: 'intensity_tiered',
      label: isZh ? '三档强度' : '3-Tier',
      testID: 'nutrition-cycling-intensity_tiered',
    },
    {
      key: 'flat',
      label: isZh ? '每日持平' : 'Flat',
      testID: 'nutrition-cycling-flat',
    },
  ];

  const boostPresets = buildBoostPresets(isZh);

  const boostOptions: ReadonlyArray<SegmentOption<BoostKey>> = boostPresets.map(
    (preset) => ({
      key: preset.key,
      label: preset.label,
      testID: `nutrition-boost-${preset.key}`,
    }),
  );

  const rolloverOptions: ReadonlyArray<SegmentOption<NutritionRolloverMode>> = [
    {
      key: 'gentle_weekly',
      label: isZh ? '温和周结转' : 'Gentle weekly',
      testID: 'nutrition-rollover-gentle_weekly',
    },
    {
      key: 'off',
      label: isZh ? '仅记录不回调' : 'Log only',
      testID: 'nutrition-rollover-off',
    },
  ];

  const modeOptions: ReadonlyArray<SegmentOption<TargetMode>> = [
    { key: 'auto', label: isZh ? '自动推荐' : 'Auto', testID: 'nutrition-target-mode-auto' },
    { key: 'custom', label: isZh ? '自定义' : 'Custom', testID: 'nutrition-target-mode-custom' },
  ];

  const fatModeOptions: ReadonlyArray<SegmentOption<SubMode>> = [
    { key: 'auto', label: isZh ? '自动' : 'Auto', testID: 'nutrition-fat-mode-auto' },
    { key: 'custom', label: isZh ? '自定义' : 'Custom', testID: 'nutrition-fat-mode-custom' },
  ];

  const carbModeOptions: ReadonlyArray<SegmentOption<SubMode>> = [
    { key: 'auto', label: isZh ? '自动' : 'Auto', testID: 'nutrition-carb-mode-auto' },
    { key: 'custom', label: isZh ? '自定义' : 'Custom', testID: 'nutrition-carb-mode-custom' },
  ];

  /* ---------------------------------------------------------------------- */
  /* Handlers                                                               */
  /* ---------------------------------------------------------------------- */

  const handleSelectGoal = (next: NutritionGoal) => {
    if (next === goal) return;
    triggerHapticSelection();
    setGoal(next);
    setError(null);
  };

  const handleSelectCycling = (next: NutritionCyclingMode) => {
    if (next === cyclingMode) return;
    triggerHapticSelection();
    setCyclingMode(next);
    setError(null);
  };

  const handleSelectBoost = (key: BoostKey) => {
    const nextPct = BOOST_PCT_BY_KEY[key];
    if (typeof nextPct !== 'number') return;
    triggerHapticSelection();
    setBoostPct(nextPct);
  };

  const handleSelectRollover = (next: NutritionRolloverMode) => {
    if (next === rolloverMode) return;
    triggerHapticSelection();
    setRolloverMode(next);
    setError(null);
  };

  const handleSelectMode = (next: TargetMode) => {
    if (next === mode) return;
    triggerHapticSelection();
    setMode(next);
    if (next === 'custom') {
      setProteinValue((prev) => (isPositiveFinite(prev) ? prev : autoFull.proteinTarget));
      setCalorieValue((prev) => (isPositiveFinite(prev) ? prev : autoFull.calorieTarget));
      setFatValue((prev) => (isPositiveFinite(prev) ? prev : autoFull.fatTargetGrams));
      setCarbValue((prev) =>
        typeof prev === 'number' && Number.isFinite(prev) ? prev : autoFull.carbTargetGrams,
      );
    } else {
      setFatMode('auto');
      setCarbMode('auto');
    }
    setError(null);
  };

  const handleSelectFatMode = (next: SubMode) => {
    if (next === fatMode) return;
    triggerHapticSelection();
    setFatMode(next);
    if (next === 'custom' && !isPositiveFinite(fatValue)) {
      setFatValue(autoFull.fatTargetGrams);
    }
    setError(null);
  };

  const handleSelectCarbMode = (next: SubMode) => {
    if (next === carbMode) return;
    triggerHapticSelection();
    setCarbMode(next);
    if (
      next === 'custom' &&
      !(typeof carbValue === 'number' && Number.isFinite(carbValue))
    ) {
      setCarbValue(autoFull.carbTargetGrams);
    }
    setError(null);
  };

  const handleSave = async () => {
    if (isSaving) return;

    if (!saveHandler) {
      triggerHapticWarning();
      setError(
        isZh ? '保存失败，请稍后重试。' : 'Failed to save your targets. Please try again.',
      );
      return;
    }

    const basePayload: Partial<Profile> = {
      nutritionGoal: goal,
      nutritionCyclingMode: cyclingMode,
      nutritionRolloverMode: rolloverMode,
      trainingDayCalorieBoostPct: boostPct,
      targetWeeklyWeightRatePct: weeklyRatePct,
    };

    let payload: Partial<Profile>;

    if (mode === 'auto') {
      // Switching back to auto explicitly clears persisted custom targets.
      payload = {
        ...basePayload,
        proteinTargetGrams: undefined,
        calorieTarget: undefined,
        fatTargetGrams: undefined,
        carbTargetGrams: undefined,
      };
    } else {
      const protein = normalizeTargetValue(proteinValue, PROTEIN_MIN, PROTEIN_MAX);
      const calories = normalizeTargetValue(calorieValue, CALORIE_MIN, CALORIE_MAX);
      const fat =
        fatMode === 'custom' ? normalizeTargetValue(fatValue, FAT_MIN, FAT_MAX) : undefined;
      const carbs =
        carbMode === 'custom' ? normalizeTargetValue(carbValue, CARB_MIN, CARB_MAX) : undefined;

      const invalidParts: string[] = [];
      if (protein === null || calories === null) {
        invalidParts.push(
          isZh
            ? `蛋白 ${PROTEIN_MIN}–${PROTEIN_MAX} g、热量 ${CALORIE_MIN}–${CALORIE_MAX} kcal`
            : `protein ${PROTEIN_MIN}–${PROTEIN_MAX} g and calories ${CALORIE_MIN}–${CALORIE_MAX} kcal`,
        );
      }
      if (fatMode === 'custom' && fat === null) {
        invalidParts.push(isZh ? `脂肪 ${FAT_MIN}–${FAT_MAX} g` : `fat ${FAT_MIN}–${FAT_MAX} g`);
      }
      if (carbMode === 'custom' && carbs === null) {
        invalidParts.push(
          isZh ? `碳水 ${CARB_MIN}–${CARB_MAX} g` : `carbs ${CARB_MIN}–${CARB_MAX} g`,
        );
      }

      if (invalidParts.length > 0 || protein === null || calories === null) {
        triggerHapticWarning();
        setError(
          isZh
            ? `请填写有效目标：${invalidParts.join('、')}。`
            : `Enter valid targets: ${invalidParts.join(', ')}.`,
        );
        return;
      }

      payload = {
        ...basePayload,
        proteinTargetGrams: protein,
        calorieTarget: calories,
        fatTargetGrams: fat ?? undefined,
        carbTargetGrams: carbs ?? undefined,
      };
    }

    setIsSaving(true);
    setError(null);
    try {
      await saveHandler(payload);
      triggerHapticSuccess();
      onClose();
    } catch {
      triggerHapticWarning();
      setError(
        isZh ? '保存失败，请稍后重试。' : 'Failed to save your targets. Please try again.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const cyclingHint =
    cyclingMode === 'flat'
      ? isZh
        ? '每日目标一致，不做训练日 / 休息日分档。'
        : 'Same target every day — no training / rest split.'
      : cyclingMode === 'intensity_tiered'
        ? isZh
          ? '重训日 / 训练日 / 休息日三档递减，休息日承接差值，周总热量守恒。'
          : 'Heavy / training / rest tiers step down, rest day absorbs the difference — weekly calories conserved.'
        : isZh
          ? '训练日上浮、休息日回落，周总热量守恒。'
          : 'Training days above, rest days below — weekly calories conserved.';

  const bottomPadding = Math.max(insets.bottom, spacing.lg) + spacing.md;

  return (
    <AnimatedSheet
      visible={visible}
      onClose={onClose}
      maxHeight="88%"
      contentStyle={styles.sheetContainer}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPadding }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.headerTopRow}>
            <Text style={styles.title} accessibilityRole="header">
              {isZh ? '营养目标' : 'Nutrition Targets'}
            </Text>
            <Pressable
              onPress={onClose}
              style={({ pressed }) => [
                styles.closeButton,
                pressed && styles.segmentPressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭营养目标' : 'Close nutrition targets'}
              testID="nutrition-target-close"
            >
              <Text style={styles.closeButtonText}>✕</Text>
            </Pressable>
          </View>
          <Text style={styles.subtitle}>
            {isZh
              ? '设定阶段目标、训练联动分档与四维宏量，保存后立即应用到每日推荐。'
              : 'Set your phase goal, training-linked tiers and all four macros — saved values apply immediately.'}
          </Text>
        </View>

        {/* 1. Phase goal -------------------------------------------------- */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{isZh ? '目标阶段' : 'PHASE GOAL'}</Text>
          <SegmentedControl
            options={goalOptions}
            value={goal}
            onChange={handleSelectGoal}
            styles={styles}
          />
          <View style={styles.rateRow}>
            <Text style={styles.rateLabel}>
              {isZh ? '目标周体重速率' : 'Target weekly weight rate'}
            </Text>
            <Text style={styles.rateValue}>{formatWeeklyRate(weeklyRatePct, isZh)}</Text>
          </View>
        </View>

        <View style={styles.sectionDivider} />

        {/* 2. Training-linked cycling ------------------------------------ */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {isZh ? '训练联动分档' : 'TRAINING-LINKED TIERS'}
          </Text>
          <SegmentedControl
            options={cyclingOptions}
            value={cyclingMode}
            onChange={handleSelectCycling}
            styles={styles}
          />
          {cyclingMode !== 'flat' && (
            <View style={styles.subBlock}>
              <Text style={styles.subLabel}>
                {isZh ? '训练日热量上浮' : 'Training day calorie boost'}
              </Text>
              <SegmentedControl
                options={boostOptions}
                value={boostKeyFor(boostPct)}
                onChange={handleSelectBoost}
                styles={styles}
              />
              {isAutoBoost && autoBoostHint !== null && (
                <Text style={styles.autoBoostHint}>{autoBoostHint}</Text>
              )}
            </View>
          )}
          <Text style={styles.sectionHint}>{cyclingHint}</Text>
        </View>

        <View style={styles.sectionDivider} />

        {/* 3. Cross-day adjustment --------------------------------------- */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {isZh ? '跨日动态调节' : 'CROSS-DAY ADJUSTMENT'}
          </Text>
          <SegmentedControl
            options={rolloverOptions}
            value={rolloverMode}
            onChange={handleSelectRollover}
            styles={styles}
          />
          <Text style={styles.sectionHint}>
            {isZh
              ? '锁蛋白 · 保脂肪底线 · 单日封顶 ±12% · 忽略未记全天数'
              : 'Protein locked · fat floor kept · ±12% daily cap · incomplete days ignored'}
          </Text>
        </View>

        <View style={styles.sectionDivider} />

        {/* 4. Calories + four macros ------------------------------------- */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {isZh ? '热量与四维宏量' : 'CALORIES & MACROS'}
          </Text>
          <SegmentedControl
            options={modeOptions}
            value={mode}
            onChange={handleSelectMode}
            styles={styles}
          />

          {mode === 'auto' ? (
            <View style={styles.autoSummary}>
              <Text style={styles.autoSummaryText}>
                {isZh
                  ? `按「${goalLabel}」阶段${bodyweight !== null ? `与当前体重 ${bodyweight} kg` : ''}自动推导：`
                  : `Derived from the “${goalLabel}” phase${bodyweight !== null ? ` and ${bodyweight} kg bodyweight` : ''}:`}
              </Text>
              <Text style={styles.autoSummaryValue}>
                {isZh
                  ? `热量 ${formatInt(autoFull.calorieTarget)} kcal · 蛋白 ${autoFull.proteinTarget} g · 碳水 ${autoFull.carbTargetGrams} g · 脂肪 ${autoFull.fatTargetGrams} g`
                  : `${formatInt(autoFull.calorieTarget)} kcal · protein ${autoFull.proteinTarget} g · carbs ${autoFull.carbTargetGrams} g · fat ${autoFull.fatTargetGrams} g`}
              </Text>
              {bodyweight === null && (
                <Text style={styles.sectionHint}>
                  {isZh
                    ? '未记录体重时使用默认基线（2,400 kcal / 150 g 蛋白），记录体重后自动适配。'
                    : 'No bodyweight logged — defaults to 2,400 kcal / 150 g protein and adapts once a weight is logged.'}
                </Text>
              )}
            </View>
          ) : (
            <View style={styles.customBlock}>
              <NumberField
                label={isZh ? '每日热量目标' : 'Daily calorie target'}
                value={calorieValue}
                onChangeValue={setCalorieValue}
                step={50}
                min={CALORIE_MIN}
                max={CALORIE_MAX}
                unit="kcal"
                testID="nutrition-calorie-target"
              />
              <NumberField
                label={isZh ? '每日蛋白目标' : 'Daily protein target'}
                value={proteinValue}
                onChangeValue={setProteinValue}
                step={5}
                min={PROTEIN_MIN}
                max={PROTEIN_MAX}
                unit="g"
                testID="nutrition-protein-target"
              />
              {customProteinPerKg !== null && (
                <Text style={styles.hintLine}>
                  {isZh
                    ? `约 ${customProteinPerKg} g/kg 体重`
                    : `≈ ${customProteinPerKg} g/kg bodyweight`}
                </Text>
              )}

              <View style={styles.macroBlock}>
                <View style={styles.macroBlockHeader}>
                  <Text style={styles.subLabel}>{isZh ? '脂肪' : 'Fat'}</Text>
                  <Text style={styles.floorValue}>
                    {isZh
                      ? `生理底线 ≥ ${fatFloorGrams} g`
                      : `Floor ≥ ${fatFloorGrams} g`}
                  </Text>
                </View>
                <SegmentedControl
                  options={fatModeOptions}
                  value={fatMode}
                  onChange={handleSelectFatMode}
                  styles={styles}
                />
                <View style={styles.macroBlockBody}>
                  {fatMode === 'custom' ? (
                    <NumberField
                      label={isZh ? '每日脂肪目标' : 'Daily fat target'}
                      value={fatValue}
                      onChangeValue={setFatValue}
                      step={5}
                      min={FAT_MIN}
                      max={FAT_MAX}
                      unit="g"
                      testID="nutrition-fat-target"
                    />
                  ) : (
                    <Text style={styles.hintLine}>
                      {isZh
                        ? `自动 ≈ ${resolvedMacros.fatTargetGrams} g（≥ ${fatFloorGrams} g 底线）`
                        : `Auto ≈ ${resolvedMacros.fatTargetGrams} g (above the ${fatFloorGrams} g floor)`}
                    </Text>
                  )}
                </View>
              </View>

              <View style={styles.macroBlock}>
                <View style={styles.macroBlockHeader}>
                  <Text style={styles.subLabel}>{isZh ? '碳水' : 'Carbs'}</Text>
                  <Text style={styles.floorValue}>
                    {isZh ? '4/4/9 闭环' : '4/4/9 closure'}
                  </Text>
                </View>
                <SegmentedControl
                  options={carbModeOptions}
                  value={carbMode}
                  onChange={handleSelectCarbMode}
                  styles={styles}
                />
                <View style={styles.macroBlockBody}>
                  {carbMode === 'custom' ? (
                    <NumberField
                      label={isZh ? '每日碳水目标' : 'Daily carb target'}
                      value={carbValue}
                      onChangeValue={setCarbValue}
                      step={10}
                      min={CARB_MIN}
                      max={CARB_MAX}
                      unit="g"
                      testID="nutrition-carb-target"
                    />
                  ) : (
                    <Text style={styles.hintLine}>
                      {isZh
                        ? `自动 4/4/9 闭环 ≈ ${resolvedMacros.carbTargetGrams} g`
                        : `Auto 4/4/9 closure ≈ ${resolvedMacros.carbTargetGrams} g`}
                    </Text>
                  )}
                </View>
              </View>

              {warnings.map((warning) => (
                <View
                  key={warning.key}
                  style={styles.warningBar}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  <View style={styles.warningBadge}>
                    <Text style={styles.warningBadgeText}>!</Text>
                  </View>
                  <Text style={styles.warningText}>{warning.text}</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <View style={styles.sectionDivider} />

        {/* 5. Training vs rest preview ----------------------------------- */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {isZh ? '训练日 vs 休息日预览' : 'TRAINING vs REST PREVIEW'}
          </Text>
          <View style={styles.previewTable}>
            <View style={styles.previewHeaderRow}>
              <Text style={[styles.previewHeaderText, styles.previewLabelCell]}>
                {isZh ? '日型' : 'Day'}
              </Text>
              <Text style={[styles.previewHeaderText, styles.previewCell]}>
                {isZh ? '热量 kcal' : 'kcal'}
              </Text>
              <Text style={[styles.previewHeaderText, styles.previewCell]}>
                {isZh ? '蛋白 g' : 'Protein'}
              </Text>
              <Text style={[styles.previewHeaderText, styles.previewCell]}>
                {isZh ? '碳水 g' : 'Carbs'}
              </Text>
              <Text style={[styles.previewHeaderText, styles.previewCell]}>
                {isZh ? '脂肪 g' : 'Fat'}
              </Text>
            </View>
            {previewRows.map((row, index) => (
              <View
                key={row.key}
                style={[
                  styles.previewRow,
                  index === previewRows.length - 1 && styles.previewRowLast,
                ]}
              >
                <Text style={[styles.previewRowLabel, styles.previewLabelCell]} numberOfLines={1}>
                  {row.label}
                </Text>
                <Text style={[styles.previewValue, styles.previewCell]}>
                  {formatInt(row.plan.calories)}
                </Text>
                <Text style={[styles.previewValue, styles.previewCell]}>
                  {row.plan.protein}
                </Text>
                <Text style={[styles.previewValue, styles.previewCell]}>
                  {row.plan.carbs}
                </Text>
                <Text style={[styles.previewValue, styles.previewCell]}>{row.plan.fat}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.previewFootnote}>
            {isZh
              ? `周总热量守恒 · 按每周 ${trainingDaysPerWeek} 个训练日${
                  cyclingMode === 'intensity_tiered' ? `（含 ${heavyDaysPerWeek} 个重训日）` : ''
                }折算`
              : `Weekly calories conserved · based on ${trainingDaysPerWeek} training days/week${
                  cyclingMode === 'intensity_tiered' ? ` (${heavyDaysPerWeek} heavy)` : ''
                }`}
          </Text>
        </View>

        {error !== null && (
          <View
            style={styles.errorBox}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <Button
          title={
            isSaving
              ? isZh
                ? '保存中…'
                : 'Saving…'
              : isZh
                ? '保存目标'
                : 'Save Targets'
          }
          onPress={handleSave}
          fullWidth
          size="md"
          loading={isSaving}
          disabled={isSaving}
          testID="nutrition-target-save"
        />
      </ScrollView>
    </AnimatedSheet>
  );
}

const createStyles = (colors: ColorPalette, isDark: boolean) =>
  StyleSheet.create({
    sheetContainer: {
      maxWidth: 560,
      width: '100%',
      alignSelf: 'center',
    },
    scroll: {
      flexGrow: 0,
    },
    scrollContent: {
      paddingHorizontal: spacing.xl,
      paddingTop: spacing.sm,
    },
    header: {
      marginBottom: spacing.lg,
    },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    closeButton: {
      minWidth: 44,
      minHeight: 44,
      borderRadius: radius.sm,
      backgroundColor: colors.surfaceMuted,
      borderWidth: 1,
      borderColor: colors.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeButtonText: {
      ...typography.subhead,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    title: {
      ...typography.title2,
      color: colors.textPrimary,
    },
    subtitle: {
      ...typography.footnote,
      color: colors.textSecondary,
      marginTop: spacing.xs,
    },
    section: {
      marginBottom: spacing.lg,
    },
    sectionDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.divider,
      marginBottom: spacing.lg,
    },
    sectionTitle: {
      ...typography.caption,
      color: colors.textTertiary,
      fontWeight: '600',
      letterSpacing: 0.6,
      marginBottom: spacing.sm,
    },
    sectionHint: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '400',
      marginTop: spacing.sm,
    },
    segmentRow: {
      flexDirection: 'row',
      backgroundColor: colors.surfaceMuted,
      borderRadius: radius.md,
      padding: spacing.xs,
      borderWidth: 1,
      borderColor: colors.borderLight,
    },
    segment: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
    },
    segmentSelected: {
      backgroundColor: isDark ? colors.surfacePressed : colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
    segmentPressed: {
      opacity: 0.72,
    },
    segmentText: {
      ...typography.subhead,
      fontWeight: '500',
      color: colors.textSecondary,
    },
    segmentTextSelected: {
      color: colors.textPrimary,
      fontWeight: '600',
    },
    rateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: spacing.md,
    },
    rateLabel: {
      ...typography.footnote,
      color: colors.textSecondary,
    },
    rateValue: {
      ...typography.footnote,
      color: colors.textPrimary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    subBlock: {
      marginTop: spacing.md,
      gap: spacing.xs,
    },
    subLabel: {
      ...typography.footnote,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    autoBoostHint: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '400',
      marginTop: spacing.xs,
      fontVariant: ['tabular-nums'],
    },
    customBlock: {
      marginTop: spacing.md,
    },
    hintLine: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: spacing.xs,
      fontVariant: ['tabular-nums'],
    },
    autoSummary: {
      marginTop: spacing.md,
      gap: spacing.xs,
    },
    autoSummaryText: {
      ...typography.footnote,
      color: colors.textSecondary,
    },
    autoSummaryValue: {
      ...typography.subhead,
      color: colors.textPrimary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    macroBlock: {
      marginTop: spacing.lg,
    },
    macroBlockHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.xs,
    },
    macroBlockBody: {
      marginTop: spacing.xs,
    },
    floorValue: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    warningBar: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      backgroundColor: colors.warningSoft,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.warningBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      marginTop: spacing.md,
    },
    warningBadge: {
      width: 18,
      height: 18,
      borderRadius: radius.xs,
      borderWidth: 1,
      borderColor: colors.warning,
      alignItems: 'center',
      justifyContent: 'center',
    },
    warningBadgeText: {
      ...typography.caption,
      color: colors.warning,
      fontWeight: '700',
    },
    warningText: {
      flex: 1,
      ...typography.footnote,
      color: colors.warning,
      fontWeight: '500',
    },
    previewTable: {
      borderRadius: radius.lg,
      backgroundColor: colors.surfaceSecondary,
      borderWidth: 1,
      borderColor: colors.borderLight,
      overflow: 'hidden',
    },
    previewHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.divider,
    },
    previewRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.divider,
    },
    previewRowLast: {
      borderBottomWidth: 0,
    },
    previewLabelCell: {
      flex: 1.15,
      minWidth: 0,
    },
    previewCell: {
      flex: 1,
      textAlign: 'right',
    },
    previewHeaderText: {
      ...typography.caption,
      color: colors.textTertiary,
      fontWeight: '600',
    },
    previewRowLabel: {
      ...typography.footnote,
      color: colors.textPrimary,
      fontWeight: '600',
    },
    previewValue: {
      ...typography.footnote,
      color: colors.textPrimary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    previewFootnote: {
      ...typography.caption,
      color: colors.textSecondary,
      marginTop: spacing.sm,
    },
    errorBox: {
      backgroundColor: colors.dangerSoft,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.dangerBorder,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      marginBottom: spacing.lg,
    },
    errorText: {
      ...typography.footnote,
      color: colors.danger,
      fontWeight: '600',
    },
  });
