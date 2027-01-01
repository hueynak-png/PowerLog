import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path } from 'react-native-svg';

import {
  Button,
  GeminiGlassCard,
  TextField,
} from '@/src/components/ui';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import { getFoodStep } from '@/src/data/foodDatabase';
import type { FoodItem } from '@/src/data/foodDatabase';
import type { PowerLogDatabase } from '@/src/db/types';
import type {
  NutritionDayType,
  NutritionEntry,
  NutritionFoodLogItem,
  NutritionPreset,
  Profile,
} from '@/src/domain/types';
import {
  DynamicNutritionPanel,
  getDayTypeBadgeMeta,
} from '@/src/features/home/components/DynamicNutritionPanel';
import { FoodPickerSheet } from '@/src/features/home/components/FoodPickerSheet';
import { NutritionTargetSheet } from '@/src/features/home/components/NutritionTargetSheet';
import {
  isAIConfigured,
  requestNutritionCoach,
  requestNutritionParse,
  requestNutritionTags,
  type NutritionCoachData,
} from '@/src/services/aiService';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import {
  buildWeeklyTrainingNutritionContext,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';
import { resolveNutritionTargetsForDate } from '@/src/services/nutritionTargetsFacade';
import {
  triggerHapticSelection,
  triggerHapticSuccess,
} from '@/src/lib/haptics';
import { confirmAction } from '@/src/lib/alert';
import {
  compressWebImageFile,
  ImageCompressionError,
  type CompressedImageResult,
} from '@/src/lib/imageCompression';
import {
  applyAiMealParseResult,
  applyFoodItemMacroEdit,
  buildNutritionNotesForAI,
  calculateFoodTotals,
  calculateProteinPerKg,
  clampFoodQuantity,
  computeNutritionInsights,
  extractRecentFoods,
  foodItemToLogItem,
  getStatusTagLabel,
  gramAmountFromQuantity,
  normalizeStatusTag,
  normalizeStatusTags,
  NUTRITION_STATUS_TAG_DEFS,
  parseAiTagsSafely,
  parseServingBaseUnit,
  quantityFromGramAmount,
  toggleStatusTag,
} from '@/src/lib/nutrition';
import type { NutritionStatusTagId } from '@/src/lib/nutrition';
import {
  deleteNutritionPreset,
  getNutritionPresets,
  saveNutritionPreset,
  updateNutritionEntry,
  upsertNutritionByDate,
} from '@/src/repositories/nutritionRepository';
import { updateProfile } from '@/src/repositories/profileRepository';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { MOTION_DURATION } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface TodayNutritionCardProps {
  db: PowerLogDatabase | null;
  todayDate: string; // 本地 YYYY-MM-DD（由 formatLocalDate 生成）
  initialEntry: NutritionEntry | null;
  recentEntries: NutritionEntry[];
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  weeklyTrainingContext?: WeeklyTrainingNutritionContext | null;
  adaptiveTdee?: AdaptiveTdeeResult | null;
  isZh: boolean;
  onEntrySaved: (entry: NutritionEntry) => void;
  onProfileUpdated: (profile: Profile) => void;
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

const formatMacro = (value: number): string => {
  const safe = Number.isFinite(value) ? value : 0;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

const formatQuantity = (value: number): string => {
  const safe = Number.isFinite(value) ? value : 0;
  const rounded = Math.round(safe * 100) / 100;
  return String(rounded);
};

const parseNumericInput = (raw: string): number => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return 0;

  let normalized = trimmed.replace(/[^0-9.,-]/g, '');
  if (normalized.length === 0) return 0;

  if (normalized.includes(',') && normalized.includes('.')) {
    normalized = normalized.replace(/,/g, '');
  } else {
    normalized = normalized.replace(/,/g, '.');
  }

  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const parseNonNegativeInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const cleaned = trimmed.replace(',', '.');
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const formatSignedDelta = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${formatted}` : formatted;
};

const GRAM_QUICK_VALUES: readonly number[] = [100, 150, 200, 250];
const ML_QUICK_VALUES: readonly number[] = [150, 250, 350, 500];
const SERVING_QUICK_VALUES: readonly number[] = [0.5, 1, 2, 3, 4];

/* -------------------------------------------------------------------------- */
/* Web-only smooth progress transition + reduced-motion guard                 */
/* -------------------------------------------------------------------------- */

const FILL_TRANSITION =
  'width 280ms cubic-bezier(0.22, 1, 0.36, 1), background-color 220ms ease';

interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

const getMatchMedia = (): ((query: string) => MediaQueryListLike) | null => {
  if (Platform.OS !== 'web') return null;

  const scope = globalThis as unknown as {
    matchMedia?: (query: string) => MediaQueryListLike;
  };

  if (typeof scope.matchMedia !== 'function') return null;
  return scope.matchMedia.bind(globalThis);
};

const readPrefersReducedMotion = (): boolean => {
  const matchMediaFn = getMatchMedia();
  if (!matchMediaFn) return false;

  try {
    const result = matchMediaFn('(prefers-reduced-motion: reduce)');
    return result.matches === true;
  } catch {
    return false;
  }
};

const usePrefersReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState<boolean>(() => readPrefersReducedMotion());

  useEffect(() => {
    const matchMediaFn = getMatchMedia();
    if (!matchMediaFn) return undefined;

    let mql: MediaQueryListLike;
    try {
      mql = matchMediaFn('(prefers-reduced-motion: reduce)');
    } catch {
      return undefined;
    }

    const handler = () => setReduced(mql.matches === true);

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
      return () => {
        mql.removeEventListener?.('change', handler);
      };
    }

    if (typeof mql.addListener === 'function') {
      mql.addListener(handler);
      return () => {
        mql.removeListener?.(handler);
      };
    }

    return undefined;
  }, []);

  return reduced;
};

/* -------------------------------------------------------------------------- */

interface LastAiAddedBatch {
  previousItems: NutritionFoodLogItem[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  deltaCalories: number;
  deltaProtein: number;
  deltaFat: number;
  fromPhoto?: boolean;
  reason?: string;
}

export const TodayNutritionCard = React.memo(function TodayNutritionCard({
  db,
  todayDate,
  initialEntry,
  recentEntries,
  profile,
  latestBodyweightKg,
  weeklyTrainingContext,
  adaptiveTdee,
  isZh,
  onEntrySaved,
  onProfileUpdated,
}: TodayNutritionCardProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [expanded, setExpanded] = useState(false);
  const [foodItems, setFoodItems] = useState<NutritionFoodLogItem[]>(() =>
    initialEntry?.foodItems ? initialEntry.foodItems.map((item) => ({ ...item })) : [],
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(() =>
    initialEntry?.statusTags ? normalizeStatusTags(initialEntry.statusTags) : [],
  );
  const [nutritionNotes, setNutritionNotes] = useState(initialEntry?.notes ?? '');
  const [aiTags, setAiTags] = useState<string[]>(() =>
    initialEntry?.aiTags ? [...initialEntry.aiTags] : [],
  );
  const [dayTypeOverride, setDayTypeOverride] = useState<NutritionDayType | undefined>(
    () => initialEntry?.dayTypeOverride,
  );
  const [isPartialLog, setIsPartialLog] = useState<boolean>(() =>
    Boolean(initialEntry?.isPartialLog),
  );
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);
  const [coachData, setCoachData] = useState<NutritionCoachData | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [showFoodPicker, setShowFoodPicker] = useState(false);
  const [showTargetSheet, setShowTargetSheet] = useState(false);

  /* --- AI one-line meal parsing --- */
  const [mealInput, setMealInput] = useState('');
  const [isParsingMeal, setIsParsingMeal] = useState(false);
  const [mealParseError, setMealParseError] = useState<string | null>(null);
  const [lastAiAdded, setLastAiAdded] = useState<LastAiAddedBatch | null>(null);
  const [attachedPhoto, setAttachedPhoto] = useState<CompressedImageResult | null>(null);
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);

  /* --- inline quantity & optional macro editor --- */
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [showMacroEditor, setShowMacroEditor] = useState(false);
  const [editProtein, setEditProtein] = useState('');
  const [editCarbs, setEditCarbs] = useState('');
  const [editFat, setEditFat] = useState('');
  const [editCalories, setEditCalories] = useState('');
  const [macroCaloriesManual, setMacroCaloriesManual] = useState(false);

  /* --- meal presets --- */
  const [presets, setPresets] = useState<NutritionPreset[]>([]);
  const [showPresetInput, setShowPresetInput] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetNotice, setPresetNotice] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const todayDateRef = useRef(todayDate);
  const foodItemsRef = useRef(foodItems);
  foodItemsRef.current = foodItems;
  const lastSyncKeyRef = useRef('');
  const lastSyncedDateRef = useRef(todayDate);
  const isDirtyRef = useRef(false);
  const editRevisionRef = useRef(0);
  const aiRequestIdRef = useRef(0);
  const isParsingMealRef = useRef(false);
  const parseRequestSeqRef = useRef(0);
  const isSavingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const prefersReducedMotion = usePrefersReducedMotion();

  const fillTransitionStyle = useMemo<ViewStyle | null>(() => {
    if (Platform.OS !== 'web' || prefersReducedMotion) return null;
    return { transition: FILL_TRANSITION } as unknown as ViewStyle;
  }, [prefersReducedMotion]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    todayDateRef.current = todayDate;
  }, [todayDate]);

  /* ------------------------- external data sync -------------------------- */

  const syncKey = `${todayDate}:${initialEntry?.id ?? 'none'}:${
    initialEntry?.updatedAt ?? 'none'
  }`;

  useEffect(() => {
    if (lastSyncKeyRef.current === syncKey) return;
    const dateChanged = lastSyncedDateRef.current !== todayDate;
    if (isDirtyRef.current && !dateChanged) return;

    lastSyncKeyRef.current = syncKey;
    lastSyncedDateRef.current = todayDate;
    isDirtyRef.current = false;

    setFoodItems(
      initialEntry?.foodItems ? initialEntry.foodItems.map((item) => ({ ...item })) : [],
    );
    setSelectedTags(initialEntry?.statusTags ? normalizeStatusTags(initialEntry.statusTags) : []);
    setNutritionNotes(initialEntry?.notes ?? '');
    setAiTags(initialEntry?.aiTags ? [...initialEntry.aiTags] : []);
    setDayTypeOverride(initialEntry?.dayTypeOverride);
    setIsPartialLog(Boolean(initialEntry?.isPartialLog));
    if (dateChanged) {
      setCoachData(null);
      setCoachError(null);
    }
    setIsDirty(false);
    setSaveError(null);
    setJustSaved(false);
    setAiError(null);
    setEditingItemId(null);
    setShowMacroEditor(false);
    setLastAiAdded(null);
    setAttachedPhoto(null);
  }, [initialEntry, syncKey, todayDate]);

  useEffect(() => {
    if (!justSaved) return undefined;
    const timer = setTimeout(() => setJustSaved(false), 2400);
    return () => clearTimeout(timer);
  }, [justSaved]);

  useEffect(() => {
    if (!lastAiAdded) return undefined;
    const timer = setTimeout(() => setLastAiAdded(null), 9000);
    return () => clearTimeout(timer);
  }, [lastAiAdded]);

  useEffect(() => {
    if (!presetNotice) return undefined;
    const timer = setTimeout(() => setPresetNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [presetNotice]);

  /* --------------------------- presets loading --------------------------- */

  useEffect(() => {
    if (!db) {
      setPresets([]);
      return undefined;
    }

    let cancelled = false;

    const run = async () => {
      try {
        const list = await getNutritionPresets(db);
        if (!cancelled && Array.isArray(list)) {
          setPresets(list);
        }
      } catch {
        if (!cancelled) setPresets([]);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [db]);

  /* ------------------------------ derived -------------------------------- */

  const totals = useMemo(() => calculateFoodTotals(foodItems), [foodItems]);

  const insightEntries = useMemo(() => {
    if (!initialEntry) return recentEntries;
    const exists = recentEntries.some((entry) => entry.id === initialEntry.id);
    return exists ? recentEntries : [initialEntry, ...recentEntries];
  }, [initialEntry, recentEntries]);

  const effectiveWeeklyContext = useMemo<WeeklyTrainingNutritionContext>(() => {
    const baseContext =
      weeklyTrainingContext ??
      buildWeeklyTrainingNutritionContext(
        todayDate,
        [{ date: todayDate, hasExplicitRestDay: false, manualOverride: dayTypeOverride }],
        profile?.preferredTrainingDaysPerWeek ?? 4,
      );

    const existingToday = baseContext.days[todayDate];
    if (!existingToday) {
      return baseContext;
    }

    const nextEffectiveDayType = dayTypeOverride ?? existingToday.autoDayType;
    const nextReasonCode = dayTypeOverride ? 'manual_override' : existingToday.reasonCode;
    if (
      existingToday.effectiveDayType === nextEffectiveDayType &&
      existingToday.reasonCode === nextReasonCode
    ) {
      return baseContext;
    }

    return {
      ...baseContext,
      days: {
        ...baseContext.days,
        [todayDate]: {
          ...existingToday,
          effectiveDayType: nextEffectiveDayType,
          reasonCode: nextReasonCode,
        },
      },
    };
  }, [dayTypeOverride, profile?.preferredTrainingDaysPerWeek, todayDate, weeklyTrainingContext]);

  const resolvedForToday = useMemo(
    () =>
      resolveNutritionTargetsForDate({
        date: todayDate,
        profile,
        latestBodyweightKg,
        weeklyTrainingContext: effectiveWeeklyContext,
        weekNutritionEntries: insightEntries,
        todayActualCalories: totals.calories,
        preferPersistedSnapshot: false,
      }),
    [effectiveWeeklyContext, insightEntries, latestBodyweightKg, profile, todayDate, totals.calories],
  );

  const dynamicPlan = resolvedForToday.dynamicPlan;

  const dayTypeBadge = useMemo(
    () => getDayTypeBadgeMeta(dynamicPlan.dayType, dynamicPlan.cyclingMode, isZh),
    [dynamicPlan.cyclingMode, dynamicPlan.dayType, isZh],
  );

  const targets = useMemo(
    () => ({
      proteinTarget: resolvedForToday.proteinTarget,
      calorieTarget: resolvedForToday.calorieTarget,
      isAutoProtein: resolvedForToday.isAutoProtein,
      isAutoCalories: resolvedForToday.isAutoCalories,
    }),
    [
      resolvedForToday.calorieTarget,
      resolvedForToday.isAutoCalories,
      resolvedForToday.isAutoProtein,
      resolvedForToday.proteinTarget,
    ],
  );

  const proteinRatio =
    targets.proteinTarget > 0 ? totals.protein / targets.proteinTarget : 0;
  const proteinHit = proteinRatio >= 1;

  const calorieTargetRounded = Math.max(0, Math.round(targets.calorieTarget));
  const calorieRatio =
    calorieTargetRounded > 0 ? totals.calories / calorieTargetRounded : 0;
  const caloriePct = Math.round(calorieRatio * 100);
  const calorieOverKcal = Math.max(
    0,
    Math.round(totals.calories) - calorieTargetRounded,
  );
  const isCalorieOver = calorieRatio > 1.1 && calorieOverKcal > 0;
  const isCalorieInTargetZone = calorieRatio >= 0.9 && calorieRatio <= 1.05;

  const carbsTargetRounded = Math.max(
    0,
    Math.round(dynamicPlan.effectiveTargets.carbs),
  );
  const fatTargetRounded = Math.max(
    0,
    Math.round(dynamicPlan.effectiveTargets.fat),
  );
  const proteinTargetRounded = Math.max(0, Math.round(targets.proteinTarget));

  const carbsRatio =
    carbsTargetRounded > 0 ? totals.carbs / carbsTargetRounded : 0;
  const fatRatio = fatTargetRounded > 0 ? totals.fat / fatTargetRounded : 0;
  const isFatBelowFloor =
    totals.calories > 0 && totals.fat < dynamicPlan.effectiveTargets.fatFloor;
  const isFatAboveSoftCap =
    totals.fat > dynamicPlan.effectiveTargets.fatSoftCap;

  const insights = useMemo(
    () => computeNutritionInsights(insightEntries, todayDate),
    [insightEntries, todayDate],
  );

  const recentFoods = useMemo(() => extractRecentFoods(insightEntries, 12), [insightEntries]);

  const canRequestAi =
    isAIConfigured() && (foodItems.length > 0 || nutritionNotes.trim().length > 0);

  const hasLoggedMacros =
    totals.calories > 0 || totals.protein > 0 || totals.carbs > 0 || totals.fat > 0;

  const emptySummaryText = useMemo(() => {
    if (selectedTags.length > 0) {
      const labels = selectedTags.map((tag) => getStatusTagLabel(tag, isZh));
      const first = labels.slice(0, 2).join(isZh ? '、' : ', ');
      const extra = labels.length > 2 ? ` +${labels.length - 2}` : '';
      return `${first}${extra}`;
    }

    return t('home.nutritionEmptySummary');
  }, [isZh, selectedTags, t]);

  const collapsedMacroCells = useMemo(
    () => [
      {
        key: 'protein',
        label: isZh ? '蛋白质' : 'Protein',
        value: Math.round(totals.protein),
        target: proteinTargetRounded,
        ratio: Math.min(1, Math.max(0, proteinRatio)),
        barColor: proteinHit ? theme.success : theme.primary,
        statusCue: proteinHit ? '✓' : null,
        statusColor: theme.success,
      },
      {
        key: 'carbs',
        label: isZh ? '碳水' : 'Carbs',
        value: Math.round(totals.carbs),
        target: carbsTargetRounded,
        ratio: Math.min(1, Math.max(0, carbsRatio)),
        barColor: theme.primary,
        statusCue: null,
        statusColor: theme.textSecondary,
      },
      {
        key: 'fat',
        label: isZh ? '脂肪' : 'Fat',
        value: Math.round(totals.fat),
        target: fatTargetRounded,
        ratio: Math.min(1, Math.max(0, fatRatio)),
        barColor:
          isFatBelowFloor || isFatAboveSoftCap ? theme.warning : theme.primary,
        statusCue: isFatBelowFloor
          ? isZh
            ? '低'
            : 'Low'
          : isFatAboveSoftCap
            ? isZh
              ? '高'
              : 'High'
            : null,
        statusColor: theme.warning,
      },
    ],
    [
      carbsRatio,
      carbsTargetRounded,
      fatRatio,
      fatTargetRounded,
      isFatAboveSoftCap,
      isFatBelowFloor,
      isZh,
      proteinHit,
      proteinRatio,
      proteinTargetRounded,
      theme.primary,
      theme.success,
      theme.textSecondary,
      theme.warning,
      totals.carbs,
      totals.fat,
      totals.protein,
    ],
  );

  const headerAccessibilitySummary = hasLoggedMacros
    ? isZh
      ? `${Math.round(totals.calories)} / ${calorieTargetRounded} 千卡，蛋白质 ${Math.round(totals.protein)}/${proteinTargetRounded}克，碳水 ${Math.round(totals.carbs)}/${carbsTargetRounded}克，脂肪 ${Math.round(totals.fat)}/${fatTargetRounded}克`
      : `${Math.round(totals.calories)} / ${calorieTargetRounded} kcal, Protein ${Math.round(totals.protein)}/${proteinTargetRounded}g, Carbs ${Math.round(totals.carbs)}/${carbsTargetRounded}g, Fat ${Math.round(totals.fat)}/${fatTargetRounded}g`
    : emptySummaryText;

  const hasBodyweightMeta =
    latestBodyweightKg != null && latestBodyweightKg > 0;
  const hasStreakMeta = !isDirty && insights.streakDays >= 2;
  const showHeaderMetaRow = hasBodyweightMeta || hasStreakMeta;

  const clampedCalorieFill = Math.min(1, Math.max(0, calorieRatio));
  const calorieBarColor = isCalorieOver ? theme.warning : theme.primary;

  /* ------------------------------ helpers -------------------------------- */

  const markDirty = useCallback(() => {
    editRevisionRef.current += 1;
    isDirtyRef.current = true;
    setIsDirty(true);
    setJustSaved(false);
  }, []);

  const mergeFoodItem = useCallback(
    (incoming: NutritionFoodLogItem) => {
      setFoodItems((prev) => {
        const incomingKey = incoming.foodId ?? incoming.id;
        const existingIndex = prev.findIndex(
          (item) => (item.foodId ?? item.id) === incomingKey,
        );

        if (existingIndex === -1) {
          return [...prev, { ...incoming }];
        }

        return prev.map((item, index) => {
          if (index !== existingIndex) return item;
          const step = getFoodStep(item.foodId);
          const nextQuantity = clampFoodQuantity(
            item.quantity + incoming.quantity,
            step,
            20,
          );
          return { ...item, quantity: nextQuantity };
        });
      });
      markDirty();
    },
    [markDirty],
  );

  const mergeSuggestedTags = useCallback(
    (current: string[], suggested: readonly string[]): string[] => {
      const normalizedCurrent = normalizeStatusTags(current);
      const intakeSelected = normalizedCurrent.some(
        (tag) => NUTRITION_STATUS_TAG_DEFS.find((def) => def.id === tag)?.group === 'intake',
      );

      const additions: string[] = [];
      let intakeAdded = false;

      for (const raw of suggested) {
        if (typeof raw !== 'string') continue;
        const tag = normalizeStatusTag(raw);
        if (tag.length === 0) continue;

        const def = NUTRITION_STATUS_TAG_DEFS.find((entry) => entry.id === tag);
        if (def?.group === 'intake') {
          if (intakeSelected || intakeAdded) continue;
          intakeAdded = true;
        }

        if (normalizedCurrent.includes(tag) || additions.includes(tag)) continue;
        additions.push(tag);
      }

      if (additions.length === 0) return normalizedCurrent;
      return normalizeStatusTags([...normalizedCurrent, ...additions]);
    },
    [],
  );

  /* ------------------------------ handlers ------------------------------- */

  const handleToggleExpanded = useCallback(() => {
    triggerHapticSelection();
    setExpanded((prev) => !prev);
  }, []);

  const handleAddCatalogFood = useCallback(
    (food: FoodItem) => {
      mergeFoodItem(foodItemToLogItem(food, 1));
    },
    [mergeFoodItem],
  );

  const handleAddRecentFood = useCallback(
    (item: NutritionFoodLogItem) => {
      mergeFoodItem({ ...item, quantity: 1 });
    },
    [mergeFoodItem],
  );

  const handleCreateCustomFood = useCallback(
    (item: NutritionFoodLogItem) => {
      mergeFoodItem(item);
    },
    [mergeFoodItem],
  );

  const handleClearFoods = useCallback(() => {
    if (foodItems.length === 0) return;
    triggerHapticSelection();
    setFoodItems([]);
    setEditingItemId(null);
    setShowMacroEditor(false);
    setLastAiAdded(null);
    markDirty();
  }, [foodItems.length, markDirty]);

  const handleCopyYesterday = useCallback(() => {
    if (insights.yesterdayFoods.length === 0) return;
    const copied = insights.yesterdayFoods.map((item) => ({ ...item }));
    setFoodItems(copied);
    setEditingItemId(null);
    setShowMacroEditor(false);
    setLastAiAdded(null);
    markDirty();
    triggerHapticSuccess();
  }, [insights.yesterdayFoods, markDirty]);

  const handleRemoveFood = useCallback(
    (itemId: string) => {
      triggerHapticSelection();
      setFoodItems((prev) => prev.filter((item) => item.id !== itemId));
      setEditingItemId((prev) => (prev === itemId ? null : prev));
      markDirty();
    },
    [markDirty],
  );

  const handleAdjustQuantity = useCallback(
    (itemId: string, direction: 1 | -1) => {
      const currentItem = foodItems.find((item) => item.id === itemId);
      if (!currentItem) return;

      const step = getFoodStep(currentItem.foodId);
      const nextQuantity = clampFoodQuantity(
        currentItem.quantity + direction * step,
        step,
        20,
      );
      if (nextQuantity === currentItem.quantity) return;

      triggerHapticSelection();
      markDirty();
      setFoodItems((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          const itemStep = getFoodStep(item.foodId);
          const clamped = clampFoodQuantity(
            item.quantity + direction * itemStep,
            itemStep,
            20,
          );
          return { ...item, quantity: clamped };
        }),
      );
    },
    [foodItems, markDirty],
  );

  /* ------------------------ inline quantity & macro editing -------------- */

  const populateMacroDraft = useCallback((item: NutritionFoodLogItem) => {
    setEditProtein(formatMacro(item.unitProtein * item.quantity));
    setEditCarbs(formatMacro(item.unitCarbs * item.quantity));
    setEditFat(formatMacro(item.unitFat * item.quantity));
    setEditCalories(String(Math.round(item.unitCalories * item.quantity)));
    setMacroCaloriesManual(false);
  }, []);

  const handleToggleEditQuantity = useCallback(
    (item: NutritionFoodLogItem) => {
      triggerHapticSelection();

      if (editingItemId === item.id) {
        setEditingItemId(null);
        setShowMacroEditor(false);
        return;
      }

      const base = parseServingBaseUnit(item.serving);
      setEditAmount(
        base
          ? String(gramAmountFromQuantity(item.quantity, base.amount))
          : formatQuantity(item.quantity),
      );
      populateMacroDraft(item);
      setShowMacroEditor(false);
      setEditingItemId(item.id);
    },
    [editingItemId, populateMacroDraft],
  );

  const handleCommitQuantity = useCallback(
    (item: NutritionFoodLogItem, rawValue: number | string) => {
      const base = parseServingBaseUnit(item.serving);
      const value =
        typeof rawValue === 'number' ? rawValue : parseNumericInput(rawValue);

      if (!Number.isFinite(value) || value <= 0) return;

      const nextQuantity = base
        ? quantityFromGramAmount(value, base.amount)
        : clampFoodQuantity(value, 0.1, 20);

      if (!Number.isFinite(nextQuantity) || nextQuantity <= 0) return;

      setFoodItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id ? { ...entry, quantity: nextQuantity } : entry,
        ),
      );
      markDirty();
      setEditingItemId(null);
      setShowMacroEditor(false);
      triggerHapticSelection();
    },
    [markDirty],
  );

  const handleToggleMacroEditor = useCallback(
    (item: NutritionFoodLogItem) => {
      triggerHapticSelection();
      setShowMacroEditor((prev) => {
        if (!prev) {
          populateMacroDraft(item);
        }
        return !prev;
      });
    },
    [populateMacroDraft],
  );

  const handleMacroFieldChange = useCallback(
    (field: 'protein' | 'carbs' | 'fat', text: string) => {
      const nextP = field === 'protein' ? text : editProtein;
      const nextC = field === 'carbs' ? text : editCarbs;
      const nextF = field === 'fat' ? text : editFat;

      if (field === 'protein') setEditProtein(text);
      else if (field === 'carbs') setEditCarbs(text);
      else setEditFat(text);

      if (!macroCaloriesManual) {
        const p = parseNonNegativeInput(nextP) ?? 0;
        const c = parseNonNegativeInput(nextC) ?? 0;
        const f = parseNonNegativeInput(nextF) ?? 0;
        setEditCalories(String(Math.round(p * 4 + c * 4 + f * 9)));
      }
    },
    [editCarbs, editFat, editProtein, macroCaloriesManual],
  );

  const handleMacroCaloriesChange = useCallback((text: string) => {
    setEditCalories(text);
    setMacroCaloriesManual(true);
  }, []);

  const handleCommitMacroEdit = useCallback(
    (item: NutritionFoodLogItem) => {
      const p = parseNonNegativeInput(editProtein);
      const c = parseNonNegativeInput(editCarbs);
      const f = parseNonNegativeInput(editFat);
      if (p === null && c === null && f === null) return;

      const totalProtein = p ?? 0;
      const totalCarbs = c ?? 0;
      const totalFat = f ?? 0;
      const parsedCal = parseNonNegativeInput(editCalories);
      const totalCalories =
        macroCaloriesManual && parsedCal !== null
          ? Math.round(parsedCal)
          : Math.round(totalProtein * 4 + totalCarbs * 4 + totalFat * 9);

      setFoodItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id
            ? applyFoodItemMacroEdit(entry, {
                totalProtein,
                totalCarbs,
                totalFat,
                totalCalories,
              })
            : entry,
        ),
      );
      markDirty();
      setEditingItemId(null);
      setShowMacroEditor(false);
      triggerHapticSuccess();
    },
    [editCalories, editCarbs, editFat, editProtein, macroCaloriesManual, markDirty],
  );

  /* ------------------------- web photo selection ------------------------- */

  const handleOpenPhotoPicker = useCallback(() => {
    triggerHapticSelection();
    const input = fileInputRef.current;
    if (!input) return;
    input.value = '';
    input.click();
  }, []);

  const handleRemoveAttachedPhoto = useCallback(() => {
    triggerHapticSelection();
    setAttachedPhoto(null);
  }, []);

  const handleWebPhotoSelected = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
      const input = event.target;
      const file = input?.files?.[0];
      if (input) {
        input.value = '';
      }
      if (!file) return;

      setIsCompressingPhoto(true);
      setMealParseError(null);

      try {
        const compressed = await compressWebImageFile(file);
        if (!isMountedRef.current) return;
        setAttachedPhoto(compressed);
        triggerHapticSelection();
      } catch (error) {
        if (!isMountedRef.current) return;
        if (error instanceof ImageCompressionError) {
          switch (error.code) {
            case 'NOT_AN_IMAGE':
              setMealParseError(
                isZh
                  ? '请选择图片文件（JPG / PNG / WebP / HEIC）。'
                  : 'Please choose an image file (JPG / PNG / WebP / HEIC).',
              );
              break;
            case 'FILE_TOO_LARGE':
              setMealParseError(
                isZh
                  ? '图片超过 25 MB，请换一张再试。'
                  : 'Image exceeds 25 MB — please try another.',
              );
              break;
            case 'DECODE_FAILED':
              setMealParseError(
                isZh
                  ? '图片解析失败，请换一张照片或改用相册图片。'
                  : 'Could not decode the image — try another photo or pick from gallery.',
              );
              break;
            default:
              setMealParseError(
                isZh
                  ? '读取照片失败，请重试。'
                  : 'Failed to read the photo — please try again.',
              );
          }
        } else {
          setMealParseError(
            isZh
              ? '读取照片失败，请重试。'
              : 'Failed to read the photo — please try again.',
          );
        }
      } finally {
        if (isMountedRef.current) {
          setIsCompressingPhoto(false);
        }
      }
    },
    [isZh],
  );

  /* --------------------------- AI meal parsing --------------------------- */

  const handleMealInputChange = useCallback((text: string) => {
    setMealInput(text);
    setMealParseError(null);
  }, []);

  const handleParseMeal = useCallback(async () => {
    if (isParsingMealRef.current) return;
    const text = mealInput.trim();
    if (isParsingMeal || isCompressingPhoto) return;
    if (text.length === 0 && attachedPhoto === null) return;
    if (!isAIConfigured()) return;

    isParsingMealRef.current = true;
    const seq = ++parseRequestSeqRef.current;
    const capturedDate = todayDateRef.current;
    const photoSnapshot = attachedPhoto;

    triggerHapticSelection();
    setIsParsingMeal(true);
    setMealParseError(null);

    try {
      const currentSnapshot = foodItemsRef.current;
      const existingItemsPayload =
        currentSnapshot.length > 0
          ? currentSnapshot.slice(0, 30).map((item) => ({
              id: item.id,
              nameZh: item.nameZh || item.nameEn,
              ...(item.nameEn ? { nameEn: item.nameEn } : {}),
              serving: item.serving,
              quantity: item.quantity,
              totalCalories: Math.round(item.unitCalories * item.quantity),
              totalProtein: Math.round(item.unitProtein * item.quantity * 10) / 10,
              totalCarbs: Math.round(item.unitCarbs * item.quantity * 10) / 10,
              totalFat: Math.round(item.unitFat * item.quantity * 10) / 10,
            }))
          : undefined;

      const response = await requestNutritionParse({
        text: text.length > 0 ? text : undefined,
        imageBase64: photoSnapshot?.base64,
        imageMimeType: photoSnapshot?.mimeType,
        locale: isZh ? 'zh' : 'en',
        bodyweight: latestBodyweightKg ?? undefined,
        proteinTarget: targets.proteinTarget,
        calorieTarget: targets.calorieTarget,
        ...(existingItemsPayload ? { existingItems: existingItemsPayload } : {}),
      });

      if (
        !isMountedRef.current ||
        parseRequestSeqRef.current !== seq ||
        todayDateRef.current !== capturedDate
      ) {
        return;
      }

      const latestItems = foodItemsRef.current;
      const previousItemsSnapshot = latestItems.map((item) => ({ ...item }));
      const applied = applyAiMealParseResult(latestItems, {
        items: response?.data?.items,
        updates: response?.data?.updates,
        removeIds: response?.data?.removeIds,
      });

      if (
        applied.addedCount === 0 &&
        applied.updatedCount === 0 &&
        applied.removedCount === 0
      ) {
        setMealParseError(
          photoSnapshot
            ? isZh
              ? '未在照片中识别到清晰食物或营养表，请补一句说明或换张更清晰的照片。'
              : 'No clear food or nutrition label detected in the photo — add a note or try a clearer shot.'
            : isZh
              ? '未识别到具体食物或调整项，可换个说法或手动编辑。'
              : 'No foods or adjustments recognized — try rephrasing or edit manually.',
        );
        return;
      }

      setFoodItems(applied.nextItems);

      const suggestedRaw = response?.data?.suggestedTags;
      const suggested = Array.isArray(suggestedRaw)
        ? suggestedRaw.filter((tag): tag is string => typeof tag === 'string')
        : [];

      if (suggested.length > 0) {
        setSelectedTags((prev) => mergeSuggestedTags(prev, suggested));
      }

      markDirty();
      setMealInput('');
      setAttachedPhoto(null);
      setMealParseError(null);
      setLastAiAdded({
        previousItems: previousItemsSnapshot,
        addedCount: applied.addedCount,
        updatedCount: applied.updatedCount,
        removedCount: applied.removedCount,
        deltaCalories: applied.deltaCalories,
        deltaProtein: applied.deltaProtein,
        deltaFat: applied.deltaFat,
        fromPhoto: Boolean(photoSnapshot),
        reason: applied.reasons[0],
      });
      triggerHapticSuccess();
    } catch {
      if (isMountedRef.current) {
        setMealParseError(
          isZh
            ? 'AI 解析暂不可用，可稍后重试或手动添加。'
            : 'AI parsing is unavailable right now — try again or add manually.',
        );
      }
    } finally {
      isParsingMealRef.current = false;
      if (isMountedRef.current) {
        setIsParsingMeal(false);
      }
    }
  }, [
    attachedPhoto,
    isCompressingPhoto,
    isParsingMeal,
    isZh,
    latestBodyweightKg,
    markDirty,
    mealInput,
    mergeSuggestedTags,
    targets.calorieTarget,
    targets.proteinTarget,
  ]);

  const handleUndoAiMeal = useCallback(() => {
    if (!lastAiAdded) return;
    triggerHapticSelection();
    setFoodItems(lastAiAdded.previousItems.map((item) => ({ ...item })));
    setLastAiAdded(null);
    markDirty();
  }, [lastAiAdded, markDirty]);

  /* ------------------------------ presets -------------------------------- */

  const handleTogglePresetInput = useCallback(() => {
    triggerHapticSelection();
    setShowPresetInput((prev) => !prev);
  }, []);

  const handleSavePreset = useCallback(async () => {
    const name = presetName.trim();
    if (!db || name.length === 0 || foodItems.length === 0) return;

    try {
      const snapshot = foodItems.map((item) => ({ ...item }));
      const saved = await saveNutritionPreset(db, { name, foodItems: snapshot });

      if (!isMountedRef.current) return;

      if (saved && typeof saved.id === 'string') {
        setPresets((prev) => [saved, ...prev.filter((preset) => preset.id !== saved.id)]);
      }

      setPresetName('');
      setShowPresetInput(false);
      setPresetNotice(isZh ? `已保存套餐「${name}」` : `Preset “${name}” saved`);
      triggerHapticSuccess();
    } catch {
      if (isMountedRef.current) {
        setPresetNotice(isZh ? '套餐保存失败，请稍后重试。' : 'Failed to save preset.');
      }
    }
  }, [db, foodItems, isZh, presetName]);

  const handleApplyPreset = useCallback(
    (items: NutritionFoodLogItem[]) => {
      if (items.length === 0) return;
      for (const item of items) {
        mergeFoodItem({ ...item });
      }
    },
    [mergeFoodItem],
  );

  const handleDeletePreset = useCallback(
    async (presetId: string): Promise<void> => {
      if (!db) return;
      const performDelete = async (): Promise<void> => {
        try {
          await deleteNutritionPreset(db, presetId);
          if (isMountedRef.current) {
            setPresets((prev) => prev.filter((preset) => preset.id !== presetId));
          }
        } catch {
          /* ignore */
        }
      };
      confirmAction('删除常用餐食', '确定删除这条常用餐食预设吗？', () => {
        void performDelete();
      });
    },
    [db],
  );

  /* ------------------------------ tags / notes --------------------------- */

  const handleToggleTag = useCallback(
    (tagId: NutritionStatusTagId) => {
      triggerHapticSelection();
      setSelectedTags((prev) => toggleStatusTag(prev, tagId));
      markDirty();
    },
    [markDirty],
  );

  const handleNotesChange = useCallback(
    (text: string) => {
      setNutritionNotes(text);
      markDirty();
    },
    [markDirty],
  );

  const handleRemoveAiTag = useCallback(
    (tag: string) => {
      triggerHapticSelection();
      setAiTags((prev) => prev.filter((item) => item !== tag));
      markDirty();
    },
    [markDirty],
  );

  const handleSaveTargets = useCallback(
    async (nextTargets: Partial<Profile>) => {
      if (!db) {
        throw new Error('Database unavailable');
      }
      const updated = await updateProfile(db, nextTargets);
      onProfileUpdated(updated);
    },
    [db, onProfileUpdated],
  );

  const handleCycleDayTypeOverride = useCallback(() => {
    triggerHapticSelection();
    const sequence: Array<NutritionDayType | undefined> =
      dynamicPlan.cyclingMode === 'intensity_tiered'
        ? [undefined, 'training', 'heavy', 'rest']
        : [undefined, 'training', 'rest'];
    setDayTypeOverride((prev) => {
      const idx = sequence.indexOf(prev);
      return sequence[(idx + 1) % sequence.length];
    });
    markDirty();
  }, [dynamicPlan.cyclingMode, markDirty]);

  const handleTogglePartialLog = useCallback(() => {
    triggerHapticSelection();
    setIsPartialLog((prev) => !prev);
    markDirty();
  }, [markDirty]);

  const handleRequestCoach = useCallback(
    async (bypassCache = false) => {
      if (coachLoading) return;
      if (!isAIConfigured()) {
        setCoachError(
          isZh
            ? 'AI 服务尚未配置，请先在设置中完成连接。'
            : 'AI service is not configured yet.',
        );
        return;
      }

      triggerHapticSelection();
      setCoachLoading(true);
      setCoachError(null);

      try {
        const todayCtx = effectiveWeeklyContext.days[todayDate];
        const recentDays = insightEntries
          .filter((entry) => entry.date <= todayDate)
          .slice(0, 7)
          .map((entry) => {
            const m = calculateFoodTotals(entry.foodItems ?? []);
            const cal =
              typeof entry.totalCalories === 'number' && entry.totalCalories > 0
                ? entry.totalCalories
                : m.calories;
            const pro =
              typeof entry.totalProtein === 'number' && entry.totalProtein > 0
                ? entry.totalProtein
                : m.protein;
            const carb =
              typeof entry.totalCarbs === 'number' && entry.totalCarbs > 0
                ? entry.totalCarbs
                : m.carbs;
            const fat =
              typeof entry.totalFat === 'number' && entry.totalFat > 0
                ? entry.totalFat
                : m.fat;
            return {
              date: entry.date,
              calories: cal,
              protein: pro,
              carbs: carb,
              fat,
              dayType:
                entry.dayTypeOverride ??
                effectiveWeeklyContext.days[entry.date]?.effectiveDayType,
              statusTags: (entry.statusTags ?? []).map((tag) =>
                getStatusTagLabel(tag, isZh),
              ),
              isPartialLog: Boolean(entry.isPartialLog),
            };
          });

        const res = await requestNutritionCoach(
          {
            date: todayDate,
            locale: isZh ? 'zh-CN' : 'en',
            goal: dynamicPlan.goal,
            dayType: dynamicPlan.dayType,
            cyclingMode: dynamicPlan.cyclingMode,
            rolloverMode: dynamicPlan.rolloverMode,
            bodyweightKg:
              latestBodyweightKg != null && latestBodyweightKg > 0
                ? latestBodyweightKg
                : undefined,
            todayTotals: totals,
            todayTargets: {
              calories: dynamicPlan.effectiveTargets.calories,
              protein: dynamicPlan.effectiveTargets.protein,
              carbs: dynamicPlan.effectiveTargets.carbs,
              fat: dynamicPlan.effectiveTargets.fat,
              fatFloor: dynamicPlan.effectiveTargets.fatFloor,
              fatSoftCap: dynamicPlan.effectiveTargets.fatSoftCap,
            },
            breakdown: {
              baseAvgCalories: dynamicPlan.breakdown.baseAvgCalories,
              dayTypeDeltaKcal: dynamicPlan.breakdown.dayTypeDeltaKcal,
              rolloverDeltaKcal: dynamicPlan.breakdown.rolloverDeltaKcal,
              priorCumulativeDeviationKcal:
                dynamicPlan.breakdown.priorCumulativeDeviationKcal,
              guardrailsTriggered: dynamicPlan.breakdown.guardrailsTriggered,
            },
            weeklyBudget: {
              weeklyBudgetCalories: dynamicPlan.weeklyBudget.weeklyBudgetCalories,
              weeklyConsumedCalories: dynamicPlan.weeklyBudget.weeklyConsumedCalories,
              weeklyRemainingCalories: dynamicPlan.weeklyBudget.weeklyRemainingCalories,
            },
            todayTrainingSummary: todayCtx
              ? {
                  programDayTitle: todayCtx.programDayTitle,
                  hasCompletedWorkout: todayCtx.hasCompletedWorkout,
                  hasActiveWorkout: todayCtx.hasActiveWorkout,
                  completedVolume: todayCtx.completedVolume,
                  isDeloadWeek: effectiveWeeklyContext.isDeloadWeek,
                }
              : undefined,
            recentDays,
            adaptiveTdee: adaptiveTdee
              ? {
                  confidence: adaptiveTdee.confidence,
                  estimatedTdee: adaptiveTdee.estimatedTdee,
                  weeklyWeightChangePct: adaptiveTdee.weeklyWeightChangePct,
                  targetWeeklyWeightRatePct: adaptiveTdee.targetWeeklyWeightRatePct,
                }
              : undefined,
          },
          { bypassCache },
        );

        if (!isMountedRef.current) return;
        setCoachData(res.data);
      } catch (err) {
        if (!isMountedRef.current) return;
        setCoachError(
          err instanceof Error
            ? err.message
            : isZh
              ? 'AI 营养教练暂不可用，请稍后重试。'
              : 'AI nutrition coach is unavailable right now.',
        );
      } finally {
        if (isMountedRef.current) setCoachLoading(false);
      }
    },
    [
      adaptiveTdee,
      coachLoading,
      dynamicPlan,
      effectiveWeeklyContext,
      insightEntries,
      isZh,
      latestBodyweightKg,
      todayDate,
      totals,
    ],
  );

  const handleDismissCoach = useCallback(() => {
    setCoachData(null);
    setCoachError(null);
  }, []);

  /* ------------------------------- AI tags ------------------------------- */

  const requestAiTags = useCallback(
    async (
      aiInput: string,
      tagsSnapshot: string[],
    ): Promise<string[]> => {
      const response = await requestNutritionTags({
        notes: aiInput,
        statusTags: tagsSnapshot.map((tag) => getStatusTagLabel(tag, isZh)),
        bodyweight: latestBodyweightKg ?? undefined,
      });

      const rawTags = (
        response as { data?: { tags?: unknown } } | null
      )?.data?.tags;
      return parseAiTagsSafely(rawTags);
    },
    [isZh, latestBodyweightKg],
  );

  const analyzeSavedEntryInBackground = useCallback(
    async (
      database: PowerLogDatabase,
      savedEntry: NutritionEntry,
      aiInput: string,
      tagsSnapshot: string[],
    ) => {
      const requestId = ++aiRequestIdRef.current;
      setAiError(null);
      setIsAnalyzing(true);

      try {
        const parsed = await requestAiTags(aiInput, tagsSnapshot);
        if (requestId !== aiRequestIdRef.current) return;

        const nextUpdatedAt = new Date().toISOString();
        await updateNutritionEntry(database, savedEntry.id, {
          aiTags: parsed,
          updatedAt: nextUpdatedAt,
        });

        if (
          !isMountedRef.current ||
          todayDateRef.current !== savedEntry.date ||
          requestId !== aiRequestIdRef.current
        ) {
          return;
        }

        const enriched: NutritionEntry = {
          ...savedEntry,
          aiTags: parsed,
          updatedAt: nextUpdatedAt,
        };
        lastSyncKeyRef.current = `${savedEntry.date}:${savedEntry.id}:${nextUpdatedAt}`;
        setAiTags(parsed);
        onEntrySaved(enriched);
      } catch {
        if (isMountedRef.current && requestId === aiRequestIdRef.current) {
          setAiError(
            isZh
              ? 'AI 分析暂不可用，不影响本地保存。'
              : 'AI analysis is unavailable right now — your local save is unaffected.',
          );
        }
      } finally {
        if (isMountedRef.current && requestId === aiRequestIdRef.current) {
          setIsAnalyzing(false);
        }
      }
    },
    [isZh, onEntrySaved, requestAiTags],
  );

  const handleAnalyze = useCallback(async () => {
    if (!canRequestAi || isAnalyzing) return;
    triggerHapticSelection();

    const aiInput = buildNutritionNotesForAI(
      nutritionNotes,
      foodItems,
      totals,
      isZh,
    );
    if (aiInput.trim().length === 0) return;

    const requestId = ++aiRequestIdRef.current;
    setAiError(null);
    setIsAnalyzing(true);

    try {
      const parsed = await requestAiTags(aiInput, selectedTags);
      if (!isMountedRef.current || requestId !== aiRequestIdRef.current) return;
      setAiTags(parsed);
      markDirty();
    } catch {
      if (isMountedRef.current && requestId === aiRequestIdRef.current) {
        setAiError(
          isZh
            ? 'AI 分析暂不可用，不影响本地保存。'
            : 'AI analysis is unavailable right now — your local save is unaffected.',
        );
      }
    } finally {
      if (isMountedRef.current && requestId === aiRequestIdRef.current) {
        setIsAnalyzing(false);
      }
    }
  }, [
    canRequestAi,
    foodItems,
    isAnalyzing,
    isZh,
    markDirty,
    nutritionNotes,
    requestAiTags,
    selectedTags,
    totals,
  ]);

  /* -------------------------------- save --------------------------------- */

  const handleSave = useCallback(async () => {
    if (!db) {
      setSaveError(isZh ? '数据库尚未就绪。' : 'Database is not ready yet.');
      return;
    }
    if (isSavingRef.current || isSaving) return;
    isSavingRef.current = true;

    const revisionAtSave = editRevisionRef.current;
    setIsSaving(true);
    setSaveError(null);
    setJustSaved(false);

    try {
      const trimmedNotes = nutritionNotes.trim();
      const saved = await upsertNutritionByDate(db, {
        date: todayDate,
        statusTags: selectedTags,
        notes: trimmedNotes.length > 0 ? trimmedNotes : undefined,
        foodItems,
        totalCalories: totals.calories,
        totalProtein: totals.protein,
        totalCarbs: totals.carbs,
        totalFat: totals.fat,
        aiTags,
        dayTypeOverride,
        isPartialLog,
        resolvedCalorieTarget: dynamicPlan.effectiveTargets.calories,
        resolvedProteinTarget: dynamicPlan.effectiveTargets.protein,
        resolvedCarbTarget: dynamicPlan.effectiveTargets.carbs,
        resolvedFatTarget: dynamicPlan.effectiveTargets.fat,
      });

      lastSyncKeyRef.current = `${todayDate}:${saved.id}:${
        saved.updatedAt ?? 'none'
      }`;
      lastSyncedDateRef.current = todayDate;
      if (editRevisionRef.current === revisionAtSave) {
        isDirtyRef.current = false;
        setIsDirty(false);
        setJustSaved(true);
      }
      setSaveError(null);
      setLastAiAdded(null);
      triggerHapticSuccess();
      onEntrySaved(saved);

      const aiInput = buildNutritionNotesForAI(
        nutritionNotes,
        foodItems,
        totals,
        isZh,
      );

      if (isAIConfigured() && aiInput.trim().length > 0) {
        void analyzeSavedEntryInBackground(
          db,
          saved,
          aiInput,
          selectedTags,
        );
      }
    } catch {
      setSaveError(
        isZh
          ? '保存失败，请稍后重试。'
          : 'Failed to save. Please try again.',
      );
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  }, [
    aiTags,
    analyzeSavedEntryInBackground,
    dayTypeOverride,
    db,
    dynamicPlan.effectiveTargets.calories,
    dynamicPlan.effectiveTargets.carbs,
    dynamicPlan.effectiveTargets.fat,
    dynamicPlan.effectiveTargets.protein,
    foodItems,
    isPartialLog,
    isSaving,
    isZh,
    nutritionNotes,
    onEntrySaved,
    selectedTags,
    todayDate,
    totals,
  ]);

  const saveButtonTitle = isZh ? '保存今日营养' : "Save Today's Nutrition";

  const mealPlaceholder = attachedPhoto
    ? isZh
      ? '补充说明（可选）…'
      : 'Optional note…'
    : isZh
      ? '拍照或输入饮食…'
      : 'Photo or describe meal…';

  const parseButtonDisabled =
    isParsingMeal || isCompressingPhoto || (mealInput.trim().length === 0 && !attachedPhoto);

  const compressedPhotoKb = attachedPhoto
    ? Math.max(1, Math.round(attachedPhoto.sizeBytes / 1024))
    : 0;

  /* -------------------------------- render ------------------------------- */

  return (
    <>
      <GeminiGlassCard padding={16} style={styles.sectionBlock}>
        {/* ------------------------------ header ------------------------------ */}
        <Pressable
          onPress={handleToggleExpanded}
          style={({ pressed }) => [
            styles.headerContainer,
            pressed && styles.headerPressed,
          ]}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            isZh
              ? `今日营养，${headerAccessibilitySummary}`
              : `Today's nutrition, ${headerAccessibilitySummary}`
          }
        >
          <View style={styles.headerTopRow}>
            <View style={styles.headerTitleGroup}>
              <View style={styles.titleRow}>
                <Text style={styles.titleText} numberOfLines={1}>
                  {t('home.todaysNutrition')}
                </Text>
                <View
                  style={[
                    styles.dayTypeTag,
                    dayTypeBadge.tone === 'primary'
                      ? {
                          backgroundColor: theme.primarySoft,
                          borderColor: theme.primaryBorder,
                        }
                      : dayTypeBadge.tone === 'success'
                        ? {
                            backgroundColor: theme.successSoft,
                            borderColor: theme.successBorder,
                          }
                        : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.dayTypeTagText,
                      dayTypeBadge.tone === 'primary'
                        ? { color: theme.primary }
                        : dayTypeBadge.tone === 'success'
                          ? { color: theme.success }
                          : null,
                    ]}
                    numberOfLines={1}
                  >
                    {dayTypeBadge.label}
                  </Text>
                </View>
                {isDirty ? (
                  <View
                    style={[
                      styles.badge,
                      {
                        backgroundColor: theme.warningSoft,
                        borderColor: theme.warningBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.badgeText, { color: theme.warning }]}
                      numberOfLines={1}
                    >
                      {isZh ? '未保存' : 'Unsaved'}
                    </Text>
                  </View>
                ) : null}
              </View>

              {showHeaderMetaRow ? (
                <View style={styles.headerMetaRow}>
                  {hasBodyweightMeta ? (
                    <Text style={styles.headerMetaText} numberOfLines={1}>
                      {isZh
                        ? `体重 ${formatMacro(latestBodyweightKg)} kg`
                        : `${formatMacro(latestBodyweightKg)} kg`}
                    </Text>
                  ) : null}
                  {hasBodyweightMeta && hasStreakMeta ? (
                    <Text style={styles.headerMetaDot} aria-hidden>
                      ·
                    </Text>
                  ) : null}
                  {hasStreakMeta ? (
                    <Text style={styles.headerStreakText} numberOfLines={1}>
                      {isZh
                        ? `连续 ${insights.streakDays} 天`
                        : `${insights.streakDays}d streak`}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

            <View style={styles.headerActionControl}>
              <Text style={styles.headerActionText} numberOfLines={1}>
                {expanded
                  ? isZh
                    ? '收起'
                    : 'Collapse'
                  : isZh
                    ? '记录'
                    : 'Log'}
              </Text>
              <View style={[styles.arrowWrap, expanded && styles.arrowExpanded]}>
                <Svg width={12} height={12} viewBox="0 0 12 12">
                  <Path
                    d="M2.5 4.5L6 8L9.5 4.5"
                    stroke={theme.textSecondary}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </Svg>
              </View>
            </View>
          </View>

          {!expanded ? (
            hasLoggedMacros ? (
              <View style={styles.collapsedTelemetry}>
                <View style={styles.collapsedCalorieBlock}>
                  <View style={styles.collapsedCalorieRow}>
                    <View style={styles.collapsedCalorieMain}>
                      <Text
                        style={styles.collapsedCalorieValue}
                        numberOfLines={1}
                      >
                        {Math.round(totals.calories)}
                      </Text>
                      <Text
                        style={styles.collapsedCalorieUnit}
                        numberOfLines={1}
                      >
                        {`/ ${calorieTargetRounded} kcal`}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.collapsedCalorieStatus,
                        {
                          color: isCalorieOver
                            ? theme.warning
                            : isCalorieInTargetZone
                              ? theme.success
                              : theme.textSecondary,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {isCalorieOver
                        ? isZh
                          ? `超出 +${calorieOverKcal}`
                          : `+${calorieOverKcal} over`
                        : `${caloriePct}%`}
                    </Text>
                  </View>

                  <View style={styles.collapsedCalorieTrack}>
                    {clampedCalorieFill > 0 ? (
                      <View
                        style={[
                          styles.collapsedBarFill,
                          {
                            flex: clampedCalorieFill,
                            backgroundColor: calorieBarColor,
                          },
                        ]}
                      />
                    ) : null}
                    <View style={{ flex: Math.max(0, 1 - clampedCalorieFill) }} />
                  </View>
                </View>

                <View style={styles.collapsedMacroGrid}>
                  {collapsedMacroCells.map((cell) => (
                    <View key={cell.key} style={styles.collapsedMacroCol}>
                      <View style={styles.collapsedMacroHeader}>
                        <Text
                          style={styles.collapsedMacroLabel}
                          numberOfLines={1}
                        >
                          {cell.label}
                        </Text>
                        {cell.statusCue ? (
                          <Text
                            style={[
                              styles.collapsedMacroCue,
                              { color: cell.statusColor },
                            ]}
                            numberOfLines={1}
                          >
                            {cell.statusCue}
                          </Text>
                        ) : null}
                      </View>

                      <Text
                        style={styles.collapsedMacroValue}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.84}
                      >
                        {cell.value}
                        <Text style={styles.collapsedMacroTarget}>
                          {`/${cell.target}g`}
                        </Text>
                      </Text>

                      <View style={styles.collapsedMacroTrack}>
                        {cell.ratio > 0 ? (
                          <View
                            style={[
                              styles.collapsedBarFill,
                              {
                                flex: cell.ratio,
                                backgroundColor: cell.barColor,
                              },
                            ]}
                          />
                        ) : null}
                        <View style={{ flex: Math.max(0, 1 - cell.ratio) }} />
                      </View>
                    </View>
                  ))}
                </View>
              </View>
            ) : (
              <View style={styles.collapsedEmptyRow}>
                <Text style={styles.collapsedEmptyText} numberOfLines={1}>
                  {emptySummaryText}
                </Text>
                {calorieTargetRounded > 0 ? (
                  <Text style={styles.collapsedEmptyTarget} numberOfLines={1}>
                    {isZh
                      ? `目标 ${calorieTargetRounded} kcal`
                      : `Target ${calorieTargetRounded} kcal`}
                  </Text>
                ) : null}
              </View>
            )
          ) : null}
        </Pressable>

        {/* ------------------------------ expanded ---------------------------- */}
        <AnimatedAccordion
          expanded={expanded}
          openDuration={MOTION_DURATION.accordionOpen}
          closeDuration={MOTION_DURATION.accordionClose}
          contentStyle={styles.expandedBody}
        >
          {/* A. Daily targets progress (dynamic four-macro + training coupling) */}
          <View style={styles.well}>
            <Text style={styles.eyebrow} numberOfLines={1}>
              {isZh ? '今日目标进度' : 'Daily Targets'}
            </Text>

            <DynamicNutritionPanel
              isZh={isZh}
              totals={totals}
              dynamicPlan={dynamicPlan}
              latestBodyweightKg={latestBodyweightKg}
              isPartialLog={isPartialLog}
              onCycleDayTypeOverride={handleCycleDayTypeOverride}
              onTogglePartialLog={handleTogglePartialLog}
              onOpenTargetSheet={() => {
                triggerHapticSelection();
                setShowTargetSheet(true);
              }}
              coachLoading={coachLoading}
              coachError={coachError}
              coachData={coachData}
              onRequestCoach={handleRequestCoach}
              onDismissCoach={handleDismissCoach}
            />

            {insights.loggedDaysLast7 > 0 ? (
              <Text style={styles.insightLine} numberOfLines={2}>
                {isZh
                  ? `近 7 天已记 ${insights.loggedDaysLast7} 天${
                      insights.avgProteinLast7
                        ? ` · 均蛋白 ${insights.avgProteinLast7}g`
                        : ''
                    }`
                  : `Logged ${insights.loggedDaysLast7} days in the last 7${
                      insights.avgProteinLast7
                        ? ` · avg protein ${insights.avgProteinLast7}g`
                        : ''
                    }`}
              </Text>
            ) : null}
          </View>

          {/* B. Logged foods */}
          <View>
            <View style={styles.blockHeader}>
              <Text style={styles.blockTitle} numberOfLines={1}>
                {isZh
                  ? `已记录食物 (${foodItems.length})`
                  : `Logged Foods (${foodItems.length})`}
              </Text>

              {foodItems.length > 0 ? (
                <View style={styles.blockHeaderActions}>
                  <Pressable
                    onPress={handleTogglePresetInput}
                    style={({ pressed }) => [
                      styles.presetHeaderButton,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showPresetInput }}
                    accessibilityLabel={
                      isZh ? '把当前食物存为套餐' : 'Save current foods as preset'
                    }
                  >
                    <Text style={styles.presetHeaderButtonText} numberOfLines={1}>
                      {showPresetInput
                        ? isZh
                          ? '取消'
                          : 'Cancel'
                        : isZh
                          ? '存为套餐'
                          : 'Save Preset'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={handleClearFoods}
                    style={({ pressed }) => [
                      styles.clearButton,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={
                      isZh ? '清空已记录食物' : 'Clear logged foods'
                    }
                  >
                    <Text style={styles.clearButtonText} numberOfLines={1}>
                      {isZh ? '清空' : 'Clear'}
                    </Text>
                  </Pressable>
                </View>
              ) : insights.yesterdayFoods.length > 0 ? (
                <Pressable
                  onPress={handleCopyYesterday}
                  style={({ pressed }) => [
                    styles.copyButton,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh
                      ? `沿用昨日 ${insights.yesterdayFoods.length} 项食物`
                      : `Copy ${insights.yesterdayFoods.length} foods from previous day`
                  }
                >
                  <Text style={styles.copyButtonText} numberOfLines={1}>
                    {isZh
                      ? `沿用昨日 (${insights.yesterdayFoods.length}项)`
                      : `Copy Previous (${insights.yesterdayFoods.length})`}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {showPresetInput && foodItems.length > 0 ? (
              <View style={styles.presetInputRow}>
                <TextInput
                  testID="preset-name-input"
                  value={presetName}
                  onChangeText={setPresetName}
                  placeholder={
                    isZh ? '套餐名，如：练后蛋白餐' : 'Preset name, e.g. Post-workout meal'
                  }
                  placeholderTextColor={theme.textTertiary}
                  style={styles.presetInput}
                  returnKeyType="done"
                  autoCorrect={false}
                  onSubmitEditing={() => {
                    void handleSavePreset();
                  }}
                  accessibilityLabel={isZh ? '套餐名称' : 'Preset name'}
                />
                <Pressable
                  testID="preset-save-button"
                  onPress={() => {
                    void handleSavePreset();
                  }}
                  disabled={presetName.trim().length === 0}
                  style={({ pressed }) => [
                    styles.presetSaveButton,
                    presetName.trim().length === 0 && styles.presetSaveButtonDisabled,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '保存套餐' : 'Save preset'}
                >
                  <Text style={styles.presetSaveButtonText} numberOfLines={1}>
                    {isZh ? '保存' : 'Save'}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {presetNotice ? (
              <Text
                style={styles.presetNotice}
                numberOfLines={2}
                accessibilityLiveRegion="polite"
              >
                {presetNotice}
              </Text>
            ) : null}

            {foodItems.length > 0 ? (
              <View style={styles.foodList}>
                {foodItems.map((item) => {
                  const displayName = isZh
                    ? item.nameZh || item.nameEn
                    : item.nameEn || item.nameZh;
                  const calories = Math.round(
                    item.unitCalories * item.quantity,
                  );
                  const protein = formatMacro(
                    item.unitProtein * item.quantity,
                  );
                  const carbs = formatMacro(item.unitCarbs * item.quantity);
                  const fat = formatMacro(item.unitFat * item.quantity);

                  const baseUnit = parseServingBaseUnit(item.serving);
                  const quantityPillLabel = baseUnit
                    ? `${gramAmountFromQuantity(item.quantity, baseUnit.amount)}${baseUnit.unit}`
                    : `×${formatQuantity(item.quantity)}`;
                  const isEditing = editingItemId === item.id;
                  const quickValues = baseUnit
                    ? baseUnit.unit === 'ml'
                      ? ML_QUICK_VALUES
                      : GRAM_QUICK_VALUES
                    : SERVING_QUICK_VALUES;
                  const unitSuffix = baseUnit
                    ? baseUnit.unit
                    : isZh
                      ? '份'
                      : '×';

                  return (
                    <View key={item.id} style={styles.foodCard}>
                      <View style={styles.foodTopRow}>
                        <Text
                          style={styles.foodName}
                          numberOfLines={1}
                        >
                          {displayName}
                        </Text>

                        {item.isCustom ? (
                          <View style={styles.customBadge}>
                            <Text
                              style={styles.customBadgeText}
                              numberOfLines={1}
                            >
                              {isZh ? '自定义' : 'Custom'}
                            </Text>
                          </View>
                        ) : null}

                        <Text
                          style={styles.foodCalories}
                          numberOfLines={1}
                        >
                          {calories} kcal
                        </Text>
                      </View>

                      <Text style={styles.foodMeta}>
                        {item.serving} · P{protein} C{carbs} F{fat}
                      </Text>

                      <View style={styles.foodBottomRow}>
                        <View style={styles.stepper}>
                          <Pressable
                            onPress={() =>
                              handleAdjustQuantity(item.id, -1)
                            }
                            style={({ pressed }) => [
                              styles.stepperButton,
                              pressed && styles.pressed,
                            ]}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={
                              isZh
                                ? `减少 ${displayName} 份量`
                                : `Decrease ${displayName} quantity`
                            }
                          >
                            <Text style={styles.stepperButtonText}>−</Text>
                          </Pressable>

                          <Pressable
                            onPress={() => handleToggleEditQuantity(item)}
                            style={({ pressed }) => [
                              styles.stepperQty,
                              styles.stepperQtyEditable,
                              pressed && styles.pressed,
                            ]}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityState={{ expanded: isEditing }}
                            accessibilityLabel={
                              isZh
                                ? `${displayName} 份量 ${quantityPillLabel}，点击编辑`
                                : `${displayName} quantity ${quantityPillLabel}, tap to edit`
                            }
                          >
                            <Text
                              style={styles.stepperQtyText}
                              numberOfLines={1}
                            >
                              {quantityPillLabel}
                            </Text>
                          </Pressable>

                          <Pressable
                            onPress={() =>
                              handleAdjustQuantity(item.id, 1)
                            }
                            style={({ pressed }) => [
                              styles.stepperButton,
                              pressed && styles.pressed,
                            ]}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={
                              isZh
                                ? `增加 ${displayName} 份量`
                                : `Increase ${displayName} quantity`
                            }
                          >
                            <Text style={styles.stepperButtonText}>+</Text>
                          </Pressable>

                          <Pressable
                            onPress={() => handleRemoveFood(item.id)}
                            style={({ pressed }) => [
                              styles.removeButton,
                              pressed && styles.pressed,
                            ]}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityLabel={
                              isZh
                                ? `移除 ${displayName}`
                                : `Remove ${displayName}`
                            }
                          >
                            <Text style={styles.removeButtonText}>×</Text>
                          </Pressable>
                        </View>
                      </View>

                      {isEditing ? (
                        <View style={styles.qtyEditor}>
                          <View style={styles.qtyEditorRow}>
                            <TextInput
                              testID={`qty-input-${item.id}`}
                              value={editAmount}
                              onChangeText={setEditAmount}
                              keyboardType="decimal-pad"
                              style={styles.qtyEditorInput}
                              placeholder={baseUnit ? baseUnit.unit : unitSuffix}
                              placeholderTextColor={theme.textTertiary}
                              returnKeyType="done"
                              onSubmitEditing={() =>
                                handleCommitQuantity(item, editAmount)
                              }
                              accessibilityLabel={
                                isZh ? '输入新的份量' : 'Enter new quantity'
                              }
                            />
                            <Text style={styles.qtyEditorUnit} numberOfLines={1}>
                              {unitSuffix}
                            </Text>
                            <Pressable
                              onPress={() =>
                                handleCommitQuantity(item, editAmount)
                              }
                              style={({ pressed }) => [
                                styles.qtyEditorConfirm,
                                pressed && styles.pressed,
                              ]}
                              accessibilityRole="button"
                              accessibilityLabel={isZh ? '确定份量' : 'Confirm quantity'}
                            >
                              <Text
                                style={styles.qtyEditorConfirmText}
                                numberOfLines={1}
                              >
                                {isZh ? '确定' : 'OK'}
                              </Text>
                            </Pressable>
                          </View>

                          <View style={styles.qtyQuickRow}>
                            {quickValues.map((value) => (
                              <Pressable
                                key={`quick-${value}`}
                                onPress={() => handleCommitQuantity(item, value)}
                                style={({ pressed }) => [
                                  styles.qtyQuickButton,
                                  pressed && styles.pressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={
                                  baseUnit
                                    ? `${value}${baseUnit.unit}`
                                    : isZh
                                      ? `${value} 份`
                                      : `${value} servings`
                                }
                              >
                                <Text
                                  style={styles.qtyQuickButtonText}
                                  numberOfLines={1}
                                >
                                  {baseUnit ? `${value}${baseUnit.unit}` : `×${value}`}
                                </Text>
                              </Pressable>
                            ))}
                          </View>

                          <Pressable
                            testID={`macro-editor-toggle-${item.id}`}
                            onPress={() => handleToggleMacroEditor(item)}
                            style={({ pressed }) => [
                              styles.macroDisclosureRow,
                              pressed && styles.pressed,
                            ]}
                            hitSlop={4}
                            accessibilityRole="button"
                            accessibilityState={{ expanded: showMacroEditor }}
                            accessibilityLabel={
                              isZh
                                ? `微调 ${displayName} 营养素`
                                : `Fine-tune macros for ${displayName}`
                            }
                          >
                            <Text style={styles.macroDisclosureLabel} numberOfLines={1}>
                              {isZh ? '微调营养素' : 'Fine-tune macros'}
                            </Text>
                            <View style={styles.macroDisclosureRight}>
                              {!showMacroEditor ? (
                                <Text
                                  style={styles.macroDisclosureHint}
                                  numberOfLines={1}
                                >
                                  {isZh ? '蛋白 · 碳水 · 脂肪' : 'P · C · F'}
                                </Text>
                              ) : null}
                              <View
                                style={[
                                  styles.arrowWrap,
                                  showMacroEditor && styles.arrowExpanded,
                                ]}
                              >
                                <Svg width={12} height={12} viewBox="0 0 12 12">
                                  <Path
                                    d="M2.5 4.5L6 8L9.5 4.5"
                                    stroke={theme.textSecondary}
                                    strokeWidth={1.75}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    fill="none"
                                  />
                                </Svg>
                              </View>
                            </View>
                          </Pressable>

                          {showMacroEditor ? (
                            <View style={styles.macroEditorBody}>
                              <View style={styles.macroInputGrid}>
                                <View style={styles.macroInputCol}>
                                  <Text
                                    style={styles.macroInputLabel}
                                    numberOfLines={1}
                                  >
                                    {isZh ? '蛋白质 (g)' : 'Protein (g)'}
                                  </Text>
                                  <TextInput
                                    testID={`macro-protein-input-${item.id}`}
                                    value={editProtein}
                                    onChangeText={(val) =>
                                      handleMacroFieldChange('protein', val)
                                    }
                                    keyboardType="decimal-pad"
                                    style={styles.macroInput}
                                    placeholder="0"
                                    placeholderTextColor={theme.textTertiary}
                                    returnKeyType="done"
                                    onSubmitEditing={() =>
                                      handleCommitMacroEdit(item)
                                    }
                                    accessibilityLabel={
                                      isZh ? '蛋白质克数' : 'Protein grams'
                                    }
                                  />
                                </View>

                                <View style={styles.macroInputCol}>
                                  <Text
                                    style={styles.macroInputLabel}
                                    numberOfLines={1}
                                  >
                                    {isZh ? '碳水 (g)' : 'Carbs (g)'}
                                  </Text>
                                  <TextInput
                                    testID={`macro-carbs-input-${item.id}`}
                                    value={editCarbs}
                                    onChangeText={(val) =>
                                      handleMacroFieldChange('carbs', val)
                                    }
                                    keyboardType="decimal-pad"
                                    style={styles.macroInput}
                                    placeholder="0"
                                    placeholderTextColor={theme.textTertiary}
                                    returnKeyType="done"
                                    onSubmitEditing={() =>
                                      handleCommitMacroEdit(item)
                                    }
                                    accessibilityLabel={
                                      isZh ? '碳水克数' : 'Carbs grams'
                                    }
                                  />
                                </View>

                                <View style={styles.macroInputCol}>
                                  <Text
                                    style={styles.macroInputLabel}
                                    numberOfLines={1}
                                  >
                                    {isZh ? '脂肪 (g)' : 'Fat (g)'}
                                  </Text>
                                  <TextInput
                                    testID={`macro-fat-input-${item.id}`}
                                    value={editFat}
                                    onChangeText={(val) =>
                                      handleMacroFieldChange('fat', val)
                                    }
                                    keyboardType="decimal-pad"
                                    style={styles.macroInput}
                                    placeholder="0"
                                    placeholderTextColor={theme.textTertiary}
                                    returnKeyType="done"
                                    onSubmitEditing={() =>
                                      handleCommitMacroEdit(item)
                                    }
                                    accessibilityLabel={
                                      isZh ? '脂肪克数' : 'Fat grams'
                                    }
                                  />
                                </View>
                              </View>

                              <View style={styles.macroCalorieRow}>
                                <View style={styles.macroCalorieInputWrap}>
                                  <Text
                                    style={styles.macroInputLabel}
                                    numberOfLines={1}
                                  >
                                    {isZh ? '热量' : 'Calories'}
                                  </Text>
                                  <TextInput
                                    testID={`macro-calories-input-${item.id}`}
                                    value={editCalories}
                                    onChangeText={handleMacroCaloriesChange}
                                    keyboardType="decimal-pad"
                                    style={styles.macroCalorieInput}
                                    placeholder="0"
                                    placeholderTextColor={theme.textTertiary}
                                    returnKeyType="done"
                                    onSubmitEditing={() =>
                                      handleCommitMacroEdit(item)
                                    }
                                    accessibilityLabel={
                                      isZh ? '热量千卡' : 'Calories kcal'
                                    }
                                  />
                                  <Text
                                    style={styles.qtyEditorUnit}
                                    numberOfLines={1}
                                  >
                                    {macroCaloriesManual
                                      ? 'kcal'
                                      : isZh
                                        ? 'kcal · 自动'
                                        : 'kcal · auto'}
                                  </Text>
                                </View>

                                <Pressable
                                  testID={`macro-editor-apply-${item.id}`}
                                  onPress={() => handleCommitMacroEdit(item)}
                                  style={({ pressed }) => [
                                    styles.qtyEditorConfirm,
                                    pressed && styles.pressed,
                                  ]}
                                  accessibilityRole="button"
                                  accessibilityLabel={
                                    isZh ? '应用营养素微调' : 'Apply macro adjustment'
                                  }
                                >
                                  <Text
                                    style={styles.qtyEditorConfirmText}
                                    numberOfLines={1}
                                  >
                                    {isZh ? '应用' : 'Apply'}
                                  </Text>
                                </Pressable>
                              </View>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            {/* AI one-line meal logging */}
            {isAIConfigured() ? (
              <View style={styles.aiMealSection}>
                <Text style={styles.aiMealTitle} numberOfLines={1}>
                  {isZh ? 'AI 一句话记饮食' : 'AI Quick Log'}
                </Text>

                <View style={styles.aiMealRow}>
                  {Platform.OS === 'web' ? (
                    <Pressable
                      testID="ai-meal-photo-button"
                      onPress={handleOpenPhotoPicker}
                      hitSlop={4}
                      disabled={isCompressingPhoto || isParsingMeal}
                      style={({ pressed }) => [
                        styles.photoButton,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isZh
                          ? '拍照或从相册选图，自动识别营养成分'
                          : 'Take or pick a photo to recognize nutrition'
                      }
                    >
                      {isCompressingPhoto ? (
                        <ActivityIndicator size="small" color={theme.textSecondary} />
                      ) : (
                        <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
                          <Path
                            d="M5 6h2.4l1.1-2h7l1.1 2H19a1 1 0 011 1v11a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1z"
                            stroke={theme.textSecondary}
                            strokeWidth={1.6}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <Circle
                            cx={12}
                            cy={12.5}
                            r={3.2}
                            stroke={theme.textSecondary}
                            strokeWidth={1.6}
                          />
                        </Svg>
                      )}
                    </Pressable>
                  ) : null}

                  <TextInput
                    testID="ai-meal-parse-input"
                    value={mealInput}
                    onChangeText={handleMealInputChange}
                    placeholder={mealPlaceholder}
                    placeholderTextColor={theme.textTertiary}
                    style={styles.aiMealInput}
                    returnKeyType="done"
                    autoCorrect={false}
                    editable={!isParsingMeal}
                    onSubmitEditing={() => {
                      void handleParseMeal();
                    }}
                    accessibilityLabel={isZh ? 'AI 一句话记饮食' : 'AI quick meal log'}
                  />

                  <Pressable
                    testID="ai-meal-parse-button"
                    onPress={() => {
                      void handleParseMeal();
                    }}
                    disabled={parseButtonDisabled}
                    style={({ pressed }) => [
                      styles.aiMealButton,
                      parseButtonDisabled && styles.aiMealButtonDisabled,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={isZh ? 'AI 解析' : 'AI Parse'}
                  >
                    {isParsingMeal ? (
                      <ActivityIndicator size="small" color={theme.primary} />
                    ) : null}
                    <Text style={styles.aiMealButtonText} numberOfLines={1}>
                      {isParsingMeal
                        ? isZh
                          ? '解析中…'
                          : 'Parsing…'
                        : isZh
                          ? 'AI 解析'
                          : 'AI Parse'}
                    </Text>
                  </Pressable>
                </View>

                {attachedPhoto ? (
                  <View style={styles.photoPreviewBar}>
                    <View style={styles.photoThumbWrap}>
                      <Image
                        source={{ uri: attachedPhoto.previewDataUrl }}
                        style={styles.photoThumb}
                      />
                      <Pressable
                        testID="ai-meal-photo-remove"
                        onPress={handleRemoveAttachedPhoto}
                        hitSlop={6}
                        style={({ pressed }) => [
                          styles.photoRemoveButton,
                          pressed && styles.pressed,
                        ]}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isZh ? '移除已选照片' : 'Remove selected photo'
                        }
                      >
                        <Text style={styles.photoRemoveText}>×</Text>
                      </Pressable>
                    </View>

                    <View style={styles.photoPreviewInfo}>
                      <View style={styles.photoPreviewRow}>
                        <Text style={styles.photoPreviewTitle} numberOfLines={1}>
                          {isZh ? '已选 1 张照片' : '1 photo selected'}
                        </Text>
                        <View style={styles.photoSizeBadge}>
                          <Text style={styles.photoSizeBadgeText} numberOfLines={1}>
                            {isZh
                              ? `已压缩 ${compressedPhotoKb} KB`
                              : `Compressed ${compressedPhotoKb} KB`}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.photoPreviewHint} numberOfLines={1}>
                        {isZh
                          ? '自动识别营养成分表或餐盘 · 不占本地存储'
                          : 'Auto-reads labels or plates · no local storage'}
                      </Text>
                    </View>
                  </View>
                ) : null}

                {mealParseError ? (
                  <Text
                    style={styles.aiMealHint}
                    numberOfLines={3}
                    accessibilityLiveRegion="polite"
                  >
                    {mealParseError}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {/* AI batch undo banner */}
            {lastAiAdded ? (
              <View style={styles.aiAddedBanner}>
                <Text style={styles.aiAddedText} numberOfLines={2}>
                  {lastAiAdded.updatedCount === 0 && lastAiAdded.removedCount === 0
                    ? lastAiAdded.fromPhoto
                      ? isZh
                        ? `✨ 识图添加 ${lastAiAdded.addedCount} 项（+${lastAiAdded.deltaCalories} kcal · +${formatMacro(
                            lastAiAdded.deltaProtein,
                          )}g 蛋白）`
                        : `✨ Photo added ${lastAiAdded.addedCount} item${
                            lastAiAdded.addedCount === 1 ? '' : 's'
                          } (+${lastAiAdded.deltaCalories} kcal · +${formatMacro(
                            lastAiAdded.deltaProtein,
                          )}g protein)`
                      : isZh
                        ? `AI 已添加 ${lastAiAdded.addedCount} 项（+${lastAiAdded.deltaCalories} kcal · +${formatMacro(
                            lastAiAdded.deltaProtein,
                          )}g 蛋白）`
                        : `AI added ${lastAiAdded.addedCount} item${
                            lastAiAdded.addedCount === 1 ? '' : 's'
                          } (+${lastAiAdded.deltaCalories} kcal · +${formatMacro(
                            lastAiAdded.deltaProtein,
                          )}g protein)`
                    : (() => {
                        const parts: string[] = [];
                        if (lastAiAdded.updatedCount > 0) {
                          parts.push(
                            isZh
                              ? `调整 ${lastAiAdded.updatedCount} 项`
                              : `updated ${lastAiAdded.updatedCount}`,
                          );
                        }
                        if (lastAiAdded.removedCount > 0) {
                          parts.push(
                            isZh
                              ? `移除 ${lastAiAdded.removedCount} 项`
                              : `removed ${lastAiAdded.removedCount}`,
                          );
                        }
                        if (lastAiAdded.addedCount > 0) {
                          parts.push(
                            isZh
                              ? `添加 ${lastAiAdded.addedCount} 项`
                              : `added ${lastAiAdded.addedCount}`,
                          );
                        }
                        const actionSummary = parts.join(isZh ? '、' : ', ');
                        const macroDetail =
                          lastAiAdded.deltaFat !== 0
                            ? isZh
                              ? ` · 脂肪 ${formatSignedDelta(lastAiAdded.deltaFat)}g`
                              : ` · Fat ${formatSignedDelta(lastAiAdded.deltaFat)}g`
                            : lastAiAdded.deltaProtein !== 0
                              ? isZh
                                ? ` · 蛋白 ${formatSignedDelta(lastAiAdded.deltaProtein)}g`
                                : ` · Protein ${formatSignedDelta(lastAiAdded.deltaProtein)}g`
                              : '';
                        return isZh
                          ? `AI 已${actionSummary}（${formatSignedDelta(
                              lastAiAdded.deltaCalories,
                            )} kcal${macroDetail}）`
                          : `AI ${actionSummary} (${formatSignedDelta(
                              lastAiAdded.deltaCalories,
                            )} kcal${macroDetail})`;
                      })()}
                </Text>
                <Pressable
                  testID="ai-meal-undo-button"
                  onPress={handleUndoAiMeal}
                  style={({ pressed }) => [
                    styles.aiAddedUndoButton,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? '撤销本次 AI 操作' : 'Undo last AI meal action'
                  }
                >
                  <Text style={styles.aiAddedUndoText} numberOfLines={1}>
                    {isZh ? '撤销' : 'Undo'}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <Pressable
              onPress={() => {
                triggerHapticSelection();
                setShowFoodPicker(true);
              }}
              style={({ pressed }) => [
                styles.addFoodButton,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '添加食物' : 'Add food'}
            >
              <Text style={styles.addFoodButtonText} numberOfLines={1}>
                {isZh ? '+ 添加食物' : '+ Add Food'}
              </Text>
            </Pressable>
          </View>

          {/* C. Status tags */}
          <View style={styles.tagsSection}>
            <Text style={styles.eyebrow} numberOfLines={1}>
              {isZh ? '摄入感受与恢复状态' : 'Intake & Recovery'}
            </Text>

            <View style={styles.chipWrap}>
              {NUTRITION_STATUS_TAG_DEFS.map((def) => {
                const selected = selectedTags.includes(def.id);
                const label = getStatusTagLabel(def.id, isZh);

                return (
                  <Pressable
                    key={def.id}
                    onPress={() => handleToggleTag(def.id)}
                    style={({ pressed }) => [
                      styles.tagChip,
                      selected && styles.tagChipSelected,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={label}
                  >
                    <Text
                      style={[
                        styles.tagChipText,
                        selected && styles.tagChipTextSelected,
                      ]}
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* D. Notes + AI tags */}
          <View>
            <TextField
              label={t('common.notes')}
              value={nutritionNotes}
              onChangeText={handleNotesChange}
              placeholder={
                isZh
                  ? '记录今天的饮食感受…'
                  : 'Note how you ate today…'
              }
            />

            {aiTags.length > 0 || isAIConfigured() ? (
              <View style={styles.aiSection}>
                <View style={styles.aiHeader}>
                  <Text style={styles.aiHeaderTitle} numberOfLines={1}>
                    {t('home.aiTags')}
                  </Text>

                  {canRequestAi ? (
                    <Pressable
                      onPress={handleAnalyze}
                      disabled={isAnalyzing}
                      style={({ pressed }) => [
                        styles.analyzeButton,
                        pressed && styles.pressed,
                        isAnalyzing && styles.analyzeButtonDisabled,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isZh ? '重新分析营养标签' : 'Analyze nutrition tags'
                      }
                    >
                      {isAnalyzing ? (
                        <ActivityIndicator
                          size="small"
                          color={theme.primary}
                        />
                      ) : null}
                      <Text
                        style={styles.analyzeButtonText}
                        numberOfLines={1}
                      >
                        {isAnalyzing
                          ? isZh
                            ? '分析中…'
                            : 'Analyzing…'
                          : isZh
                            ? '重新分析'
                            : 'Analyze'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                {aiTags.length > 0 ? (
                  <View style={styles.aiTagsWrap}>
                    {aiTags.map((tag) => (
                      <View key={tag} style={styles.aiTagChip}>
                        <Text style={styles.aiTagText} numberOfLines={1}>
                          {tag}
                        </Text>
                        <Pressable
                          onPress={() => handleRemoveAiTag(tag)}
                          style={({ pressed }) => [
                            styles.aiTagRemove,
                            pressed && styles.pressed,
                          ]}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={
                            isZh
                              ? `移除标签 ${tag}`
                              : `Remove tag ${tag}`
                          }
                        >
                          <Text style={styles.aiTagRemoveText}>×</Text>
                        </Pressable>
                      </View>
                    ))}
                  </View>
                ) : (
                  <Text style={styles.aiHint} numberOfLines={2}>
                    {isZh
                      ? '保存后会自动生成 AI 营养标签。'
                      : 'AI nutrition tags will appear after you save.'}
                  </Text>
                )}

                {aiError ? (
                  <Text
                    style={styles.aiError}
                    numberOfLines={3}
                    accessibilityLiveRegion="polite"
                  >
                    {aiError}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>

          {/* E. Save feedback + button */}
          <View>
            {saveError ? (
              <Text
                style={[styles.saveFeedback, styles.saveFeedbackError]}
                numberOfLines={3}
                accessibilityLiveRegion="polite"
              >
                {saveError}
              </Text>
            ) : justSaved ? (
              <Text
                style={[styles.saveFeedback, styles.saveFeedbackSuccess]}
                numberOfLines={1}
                accessibilityLiveRegion="polite"
              >
                {isZh ? '已保存 ✓' : 'Saved ✓'}
              </Text>
            ) : null}

            <Button
              title={saveButtonTitle}
              onPress={handleSave}
              loading={isSaving}
              fullWidth
              size="md"
              disabled={!db || isSaving}
              testID="save-nutrition-button"
            />
          </View>
        </AnimatedAccordion>
      </GeminiGlassCard>

      {/* ------------------------------ sheets ------------------------------- */}
      <FoodPickerSheet
        visible={showFoodPicker}
        isZh={isZh}
        selectedItems={foodItems}
        recentFoods={recentFoods}
        onAddCatalogFood={handleAddCatalogFood}
        onAddRecentFood={handleAddRecentFood}
        onCreateCustomFood={handleCreateCustomFood}
        onClose={() => setShowFoodPicker(false)}
        presets={presets}
        onApplyPreset={handleApplyPreset}
        onDeletePreset={handleDeletePreset}
      />

      <NutritionTargetSheet
        visible={showTargetSheet}
        isZh={isZh}
        profile={profile}
        latestBodyweightKg={latestBodyweightKg}
        weeklyTrainingContext={effectiveWeeklyContext}
        onSaveTargets={handleSaveTargets}
        onClose={() => setShowTargetSheet(false)}
      />

      {Platform.OS === 'web'
        ? React.createElement('input', {
            ref: fileInputRef,
            type: 'file',
            accept: 'image/*',
            'aria-hidden': true,
            tabIndex: -1,
            style: {
              position: 'fixed',
              top: -9999,
              left: -9999,
              width: 1,
              height: 1,
              opacity: 0,
              pointerEvents: 'none',
            },
            onChange: handleWebPhotoSelected,
          })
        : null}
    </>
  );
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    sectionBlock: {
      marginBottom: 0,
    },

    /* Header ------------------------------------------------------------- */
    headerContainer: {
      minHeight: 44,
      justifyContent: 'center',
    },
    headerPressed: {
      opacity: 0.86,
      transform: [{ scale: 0.996 }],
    },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    headerTitleGroup: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    titleRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
      minWidth: 0,
    },
    titleText: {
      ...typography.headline,
      fontWeight: '600',
      color: theme.textPrimary,
      flexShrink: 1,
    },
    dayTypeTag: {
      minHeight: 22,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    dayTypeTagText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    badge: {
      minHeight: 22,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    badgeText: {
      ...typography.caption,
      fontWeight: '500',
    },
    headerMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    headerMetaText: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    headerMetaDot: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    headerStreakText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    headerActionControl: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      flexShrink: 0,
    },
    headerActionText: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    arrowWrap: {
      width: 14,
      height: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    arrowExpanded: {
      transform: [{ rotate: '180deg' }],
    },

    /* Collapsed Telemetry ------------------------------------------------ */
    collapsedTelemetry: {
      marginTop: spacing.md,
      gap: spacing.md,
    },
    collapsedCalorieBlock: {
      gap: spacing.sm,
    },
    collapsedCalorieRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    collapsedCalorieMain: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.xs,
      flexShrink: 1,
      minWidth: 0,
    },
    collapsedCalorieValue: {
      fontSize: 22,
      lineHeight: 26,
      fontWeight: '700',
      letterSpacing: -0.3,
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    collapsedCalorieUnit: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    collapsedCalorieStatus: {
      ...typography.footnote,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    collapsedCalorieTrack: {
      height: 4,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
    },
    collapsedBarFill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    collapsedMacroGrid: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
    },
    collapsedMacroCol: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    collapsedMacroHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    collapsedMacroLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    collapsedMacroCue: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '600',
    },
    collapsedMacroValue: {
      ...typography.callout,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    collapsedMacroTarget: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    collapsedMacroTrack: {
      height: 3,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
    },
    collapsedEmptyRow: {
      marginTop: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    collapsedEmptyText: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      flex: 1,
      minWidth: 0,
    },
    collapsedEmptyTarget: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },

    /* Expanded ----------------------------------------------------------- */
    expandedBody: {
      paddingTop: spacing.md,
      gap: spacing.lg,
    },

    /* Progress well ------------------------------------------------------ */
    well: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      borderWidth: 0,
      padding: spacing.lg,
      gap: spacing.md,
    },
    wellHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    eyebrow: {
      ...typography.overline,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    targetsButton: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    targetsButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    progressSection: {
      gap: spacing.xs,
    },
    progressLabelRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    progressLabelLeft: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 1,
      minWidth: 0,
    },
    progressLabel: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
      flexShrink: 1,
    },
    perKgBadge: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      flexShrink: 0,
    },
    perKgBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    progressStatus: {
      ...typography.caption,
      fontWeight: '600',
      flexShrink: 0,
      fontVariant: ['tabular-nums'],
    },
    progressStatusHit: {
      color: theme.success,
    },
    progressStatusRemaining: {
      color: theme.textSecondary,
    },
    trackProtein: {
      height: 8,
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      overflow: 'hidden',
    },
    trackCalorie: {
      height: 6,
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    macroRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    macroCard: {
      flex: 1,
      minWidth: 0,
      backgroundColor: theme.surface,
      borderRadius: radius.sm,
      borderWidth: 0,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      alignItems: 'center',
    },
    macroLabel: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      marginBottom: 2,
    },
    macroValue: {
      ...typography.subhead,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    insightLine: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },

    /* Logged foods ------------------------------------------------------- */
    blockHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    blockHeaderActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 0,
    },
    blockTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    clearButton: {
      minHeight: 32,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    clearButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    presetHeaderButton: {
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    presetHeaderButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.primary,
    },
    copyButton: {
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    copyButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.primary,
    },

    /* Preset inline input ------------------------------------------------ */
    presetInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    presetInput: {
      flex: 1,
      minWidth: 0,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.callout,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    presetSaveButton: {
      minHeight: 40,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    presetSaveButtonDisabled: {
      opacity: 0.5,
    },
    presetSaveButtonText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.primaryText,
    },
    presetNotice: {
      ...typography.caption,
      color: theme.success,
      fontWeight: '500',
      marginBottom: spacing.sm,
    },

    foodList: {
      gap: spacing.sm,
    },
    foodCard: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      gap: spacing.xs,
    },
    foodTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    foodName: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    customBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      flexShrink: 0,
    },
    customBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    foodCalories: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textSecondary,
      flexShrink: 0,
      fontVariant: ['tabular-nums'],
    },
    foodBottomRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      marginTop: 2,
    },
    foodMeta: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    stepper: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexShrink: 0,
    },
    stepperButton: {
      width: 32,
      height: 32,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    stepperButtonText: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    stepperQty: {
      minWidth: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepperQtyEditable: {
      minWidth: 48,
      minHeight: 32,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    stepperQtyText: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    removeButton: {
      width: 32,
      height: 32,
      marginLeft: spacing.sm,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.dangerBorder,
    },
    removeButtonText: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: '600',
      color: theme.danger,
    },

    /* Inline quantity editor -------------------------------------------- */
    qtyEditor: {
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      gap: spacing.sm,
    },
    qtyEditorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    qtyEditorInput: {
      minWidth: 88,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.callout,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    qtyEditorUnit: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
      flexShrink: 0,
    },
    qtyEditorConfirm: {
      marginLeft: 'auto',
      minHeight: 40,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    qtyEditorConfirmText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.primaryText,
    },
    qtyQuickRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    qtyQuickButton: {
      minHeight: 34,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    qtyQuickButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroDisclosureRow: {
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      minHeight: 36,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    macroDisclosureLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    macroDisclosureRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    macroDisclosureHint: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    macroEditorBody: {
      gap: spacing.sm,
      paddingTop: spacing.xs,
    },
    macroInputGrid: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    macroInputCol: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    macroInputLabel: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    macroInput: {
      minHeight: 40,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroCalorieRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    macroCalorieInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    macroCalorieInput: {
      width: 78,
      minHeight: 40,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },

    /* AI one-line meal --------------------------------------------------- */
    aiMealSection: {
      marginTop: spacing.sm,
      gap: spacing.xs,
    },
    aiMealTitle: {
      ...typography.overline,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    aiMealRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    photoButton: {
      width: 38,
      height: 38,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    photoPreviewBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.xs,
      padding: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    photoThumbWrap: {
      width: 46,
      height: 46,
      position: 'relative',
      overflow: 'visible',
      flexShrink: 0,
    },
    photoThumb: {
      width: 46,
      height: 46,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
    },
    photoRemoveButton: {
      position: 'absolute',
      top: -6,
      right: -6,
      width: 20,
      height: 20,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.dangerBorder,
    },
    photoRemoveText: {
      fontSize: 13,
      lineHeight: 15,
      fontWeight: '600',
      color: theme.danger,
    },
    photoPreviewInfo: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    photoPreviewRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    photoPreviewTitle: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textPrimary,
      flexShrink: 1,
    },
    photoSizeBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.xs,
      backgroundColor: theme.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
      flexShrink: 0,
    },
    photoSizeBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    photoPreviewHint: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    aiMealInput: {
      flex: 1,
      minWidth: 0,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.callout,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    aiMealButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      flexShrink: 0,
    },
    aiMealButtonDisabled: {
      opacity: 0.55,
    },
    aiMealButtonText: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.primary,
    },
    aiMealHint: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    aiAddedBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
    },
    aiAddedText: {
      flex: 1,
      minWidth: 0,
      ...typography.caption,
      fontWeight: '500',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    aiAddedUndoButton: {
      minHeight: 30,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    aiAddedUndoText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.success,
    },

    addFoodButton: {
      marginTop: spacing.sm,
      minHeight: 44,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: theme.primaryBorder,
      backgroundColor: theme.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    addFoodButtonText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.primary,
    },

    /* Status tags -------------------------------------------------------- */
    tagsSection: {
      gap: spacing.sm,
    },
    chipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    tagChip: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    tagChipSelected: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    tagChipText: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    tagChipTextSelected: {
      color: theme.primary,
      fontWeight: '600',
    },

    /* AI tags ------------------------------------------------------------ */
    aiSection: {
      marginTop: spacing.md,
      gap: spacing.sm,
    },
    aiHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    aiHeaderTitle: {
      ...typography.overline,
      fontWeight: '500',
      color: theme.textTertiary,
      flex: 1,
      minWidth: 0,
    },
    analyzeButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      flexShrink: 0,
    },
    analyzeButtonDisabled: {
      opacity: 0.6,
    },
    analyzeButtonText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.primary,
    },
    aiTagsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    aiTagChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      maxWidth: '100%',
      paddingLeft: spacing.md,
      paddingRight: 4,
      minHeight: 32,
      borderRadius: radius.sm,
      backgroundColor: theme.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.accentBorder,
    },
    aiTagText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.accent,
      flexShrink: 1,
    },
    aiTagRemove: {
      width: 26,
      height: 26,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
    },
    aiTagRemoveText: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: '600',
      color: theme.accent,
    },
    aiHint: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    aiError: {
      ...typography.caption,
      color: theme.warning,
      fontWeight: '500',
    },

    /* Save feedback ------------------------------------------------------ */
    saveFeedback: {
      ...typography.footnote,
      fontWeight: '500',
      textAlign: 'center',
      marginBottom: spacing.sm,
    },
    saveFeedbackSuccess: {
      color: theme.success,
    },
    saveFeedbackError: {
      color: theme.danger,
    },

    /* Pressed ------------------------------------------------------------ */
    pressed: {
      opacity: 0.72,
      transform: [{ scale: 0.96 }],
    },
  });

export default TodayNutritionCard;
