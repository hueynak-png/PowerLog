import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import {
  Button,
  GeminiGlassCard,
  ProgressRing,
  TextField,
} from '@/src/components/ui';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import { getFoodStep } from '@/src/data/foodDatabase';
import type { FoodItem } from '@/src/data/foodDatabase';
import type { PowerLogDatabase } from '@/src/db/types';
import type {
  NutritionEntry,
  NutritionFoodLogItem,
  NutritionPreset,
  Profile,
} from '@/src/domain/types';
import { FoodPickerSheet } from '@/src/features/home/components/FoodPickerSheet';
import { NutritionTargetSheet } from '@/src/features/home/components/NutritionTargetSheet';
import {
  isAIConfigured,
  requestNutritionParse,
  requestNutritionTags,
} from '@/src/services/aiService';
import {
  triggerHapticSelection,
  triggerHapticSuccess,
} from '@/src/lib/haptics';
import {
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
  parseAiMealItems,
  parseAiTagsSafely,
  parseServingBaseUnit,
  quantityFromGramAmount,
  resolveNutritionTargets,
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
  ids: string[];
  count: number;
  calories: number;
  protein: number;
}

export function TodayNutritionCard({
  db,
  todayDate,
  initialEntry,
  recentEntries,
  profile,
  latestBodyweightKg,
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

  /* --- inline quantity editor --- */
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');

  /* --- meal presets --- */
  const [presets, setPresets] = useState<NutritionPreset[]>([]);
  const [showPresetInput, setShowPresetInput] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetNotice, setPresetNotice] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const todayDateRef = useRef(todayDate);
  const lastSyncKeyRef = useRef('');
  const lastSyncedDateRef = useRef(todayDate);
  const isDirtyRef = useRef(false);
  const editRevisionRef = useRef(0);
  const aiRequestIdRef = useRef(0);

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
    setIsDirty(false);
    setSaveError(null);
    setJustSaved(false);
    setAiError(null);
    setEditingItemId(null);
    setLastAiAdded(null);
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

  const targets = useMemo(
    () => resolveNutritionTargets(profile, latestBodyweightKg),
    [profile, latestBodyweightKg],
  );

  const proteinRatio =
    targets.proteinTarget > 0 ? totals.protein / targets.proteinTarget : 0;
  const proteinHit = proteinRatio >= 1;
  const proteinPct = Math.round(proteinRatio * 100);
  const proteinRemaining = Math.max(0, targets.proteinTarget - totals.protein);

  const calorieRatio =
    targets.calorieTarget > 0 ? totals.calories / targets.calorieTarget : 0;
  const caloriePct = Math.round(calorieRatio * 100);
  const calorieOverLimit = calorieRatio > 1.1;

  const proteinPerKg = useMemo(
    () => calculateProteinPerKg(totals.protein, latestBodyweightKg),
    [totals.protein, latestBodyweightKg],
  );

  const insightEntries = useMemo(() => {
    if (!initialEntry) return recentEntries;
    const exists = recentEntries.some((entry) => entry.id === initialEntry.id);
    return exists ? recentEntries : [initialEntry, ...recentEntries];
  }, [initialEntry, recentEntries]);

  const insights = useMemo(
    () => computeNutritionInsights(insightEntries, todayDate),
    [insightEntries, todayDate],
  );

  const recentFoods = useMemo(() => extractRecentFoods(insightEntries, 12), [insightEntries]);

  const proteinBarWidth = `${Math.min(100, Math.max(0, proteinRatio * 100))}%` as `${number}%`;
  const calorieBarWidth = `${Math.min(100, Math.max(0, calorieRatio * 100))}%` as `${number}%`;

  const canRequestAi =
    isAIConfigured() && (foodItems.length > 0 || nutritionNotes.trim().length > 0);

  const summaryText = useMemo(() => {
    if (totals.calories > 0 || totals.protein > 0) {
      return `${totals.calories} kcal · ${t('home.protein')} ${totals.protein}/${
        targets.proteinTarget
      }g`;
    }

    if (selectedTags.length > 0) {
      const labels = selectedTags.map((tag) => getStatusTagLabel(tag, isZh));
      const first = labels.slice(0, 2).join(isZh ? '、' : ', ');
      const extra = labels.length > 2 ? ` +${labels.length - 2}` : '';
      return `${first}${extra}`;
    }

    return t('home.nutritionEmptySummary');
  }, [isZh, selectedTags, t, targets.proteinTarget, totals.calories, totals.protein]);

  const statusBadge = useMemo(() => {
    if (isDirty) {
      return {
        text: isZh ? '未保存' : 'Unsaved',
        color: theme.warning,
        backgroundColor: theme.warningSoft,
        borderColor: theme.warningBorder,
      };
    }

    if (insights.streakDays >= 2) {
      return {
        text: isZh ? `连续 ${insights.streakDays} 天` : `${insights.streakDays}d streak`,
        color: theme.success,
        backgroundColor: theme.successSoft,
        borderColor: theme.successBorder,
      };
    }

    return null;
  }, [insights.streakDays, isDirty, isZh, theme]);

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
    setLastAiAdded(null);
    markDirty();
  }, [foodItems.length, markDirty]);

  const handleCopyYesterday = useCallback(() => {
    if (insights.yesterdayFoods.length === 0) return;
    const copied = insights.yesterdayFoods.map((item) => ({ ...item }));
    setFoodItems(copied);
    setEditingItemId(null);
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
      let changed = false;
      setFoodItems((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          const step = getFoodStep(item.foodId);
          const nextQuantity = clampFoodQuantity(
            item.quantity + direction * step,
            step,
            20,
          );
          if (nextQuantity === item.quantity) return item;
          changed = true;
          return { ...item, quantity: nextQuantity };
        }),
      );
      if (changed) {
        triggerHapticSelection();
        markDirty();
      }
    },
    [markDirty],
  );

  /* ------------------------ inline quantity editing ---------------------- */

  const handleToggleEditQuantity = useCallback(
    (item: NutritionFoodLogItem) => {
      triggerHapticSelection();

      if (editingItemId === item.id) {
        setEditingItemId(null);
        return;
      }

      const base = parseServingBaseUnit(item.serving);
      setEditAmount(
        base
          ? String(gramAmountFromQuantity(item.quantity, base.amount))
          : formatQuantity(item.quantity),
      );
      setEditingItemId(item.id);
    },
    [editingItemId],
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
      triggerHapticSelection();
    },
    [markDirty],
  );

  /* --------------------------- AI meal parsing --------------------------- */

  const handleMealInputChange = useCallback((text: string) => {
    setMealInput(text);
    setMealParseError(null);
  }, []);

  const handleParseMeal = useCallback(async () => {
    const text = mealInput.trim();
    if (text.length === 0 || isParsingMeal) return;
    if (!isAIConfigured()) return;

    triggerHapticSelection();
    setIsParsingMeal(true);
    setMealParseError(null);

    try {
      const response = await requestNutritionParse({
        text,
        locale: isZh ? 'zh' : 'en',
        bodyweight: latestBodyweightKg ?? undefined,
        proteinTarget: targets.proteinTarget,
        calorieTarget: targets.calorieTarget,
      });

      if (!isMountedRef.current) return;

      const parsedItems = parseAiMealItems(response?.data?.items);

      if (parsedItems.length === 0) {
        setMealParseError(
          isZh
            ? '未识别到具体食物，可换个说法或手动添加。'
            : 'No foods recognized — try rephrasing or add them manually.',
        );
        return;
      }

      const addedTotals = calculateFoodTotals(parsedItems);
      const addedIds = parsedItems.map((item) => item.id);

      setFoodItems((prev) => [...prev, ...parsedItems]);

      const suggestedRaw = response?.data?.suggestedTags;
      const suggested = Array.isArray(suggestedRaw)
        ? suggestedRaw.filter((tag): tag is string => typeof tag === 'string')
        : [];

      if (suggested.length > 0) {
        setSelectedTags((prev) => mergeSuggestedTags(prev, suggested));
      }

      markDirty();
      setMealInput('');
      setMealParseError(null);
      setLastAiAdded({
        ids: addedIds,
        count: parsedItems.length,
        calories: addedTotals.calories,
        protein: addedTotals.protein,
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
      if (isMountedRef.current) {
        setIsParsingMeal(false);
      }
    }
  }, [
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
    const idsToRemove = new Set(lastAiAdded.ids);
    setFoodItems((prev) => prev.filter((item) => !idsToRemove.has(item.id)));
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
    async (presetId: string) => {
      if (!db) return;
      try {
        await deleteNutritionPreset(db, presetId);
        if (isMountedRef.current) {
          setPresets((prev) => prev.filter((preset) => preset.id !== presetId));
        }
      } catch {
        /* ignore */
      }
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
    async (nextTargets: {
      proteinTargetGrams?: number;
      calorieTarget?: number;
    }) => {
      if (!db) {
        throw new Error('Database unavailable');
      }
      const updated = await updateProfile(db, nextTargets);
      onProfileUpdated(updated);
    },
    [db, onProfileUpdated],
  );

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
    if (isSaving) return;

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
      setIsSaving(false);
    }
  }, [
    aiTags,
    analyzeSavedEntryInBackground,
    db,
    foodItems,
    isSaving,
    isZh,
    nutritionNotes,
    onEntrySaved,
    selectedTags,
    todayDate,
    totals,
  ]);

  const saveButtonTitle = isZh ? '保存今日营养' : "Save Today's Nutrition";

  const mealPlaceholder = isZh
    ? '一句话记饮食：如 200g鸡胸、一碗米饭、两个蛋'
    : 'Describe a meal: e.g. 200g chicken, 1 bowl rice, 2 eggs';

  /* -------------------------------- render ------------------------------- */

  return (
    <>
      <GeminiGlassCard padding={18} style={styles.sectionBlock}>
        {/* ------------------------------ header ------------------------------ */}
        <Pressable
          onPress={handleToggleExpanded}
          style={({ pressed }) => [
            styles.headerRow,
            pressed && styles.headerPressed,
          ]}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            isZh ? `今日营养，${summaryText}` : `Today's nutrition, ${summaryText}`
          }
        >
          <ProgressRing
            progress={proteinRatio}
            size={46}
            strokeWidth={4.5}
            color={proteinHit ? theme.success : theme.primary}
            trackColor={theme.surfaceMuted}
          >
            <Text
              style={[
                styles.ringLabel,
                { color: proteinHit ? theme.success : theme.primary },
              ]}
              numberOfLines={1}
            >
              {totals.protein > 0 ? `${proteinPct}%` : '—'}
            </Text>
          </ProgressRing>

          <View style={styles.headerMiddle}>
            <View style={styles.titleRow}>
              <Text style={styles.titleText} numberOfLines={1}>
                {t('home.todaysNutrition')}
              </Text>
              {statusBadge ? (
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: statusBadge.backgroundColor,
                      borderColor: statusBadge.borderColor,
                    },
                  ]}
                >
                  <Text
                    style={[styles.badgeText, { color: statusBadge.color }]}
                    numberOfLines={1}
                  >
                    {statusBadge.text}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text style={styles.summaryText} numberOfLines={1}>
              {summaryText}
            </Text>
          </View>

          <View style={styles.headerRight}>
            <View style={styles.pill}>
              <Text style={styles.pillText} numberOfLines={1}>
                {expanded
                  ? isZh
                    ? '收起'
                    : 'Collapse'
                  : isZh
                    ? '记录'
                    : 'Log'}
              </Text>
            </View>
            <View style={[styles.arrowWrap, expanded && styles.arrowExpanded]}>
              <Svg width={12} height={12} viewBox="0 0 12 12">
                <Path
                  d="M2.5 4.5L6 8L9.5 4.5"
                  stroke={theme.textSecondary}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              </Svg>
            </View>
          </View>
        </Pressable>

        {/* ------------------------------ expanded ---------------------------- */}
        <AnimatedAccordion
          expanded={expanded}
          openDuration={MOTION_DURATION.accordionOpen}
          closeDuration={MOTION_DURATION.accordionClose}
          contentStyle={styles.expandedBody}
        >
          {/* A. Daily targets progress well */}
          <View style={styles.well}>
            <View style={styles.wellHeader}>
              <Text style={styles.eyebrow} numberOfLines={1}>
                {isZh ? '今日目标进度' : 'Daily Targets'}
              </Text>
              <Pressable
                onPress={() => {
                  triggerHapticSelection();
                  setShowTargetSheet(true);
                }}
                style={({ pressed }) => [
                  styles.targetsButton,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  isZh ? '编辑每日营养目标' : 'Edit daily nutrition targets'
                }
              >
                <Text style={styles.targetsButtonText} numberOfLines={1}>
                  {isZh ? '目标' : 'Targets'}
                </Text>
              </Pressable>
            </View>

            {/* Protein progress */}
            <View style={styles.progressSection}>
              <View style={styles.progressLabelRow}>
                <View style={styles.progressLabelLeft}>
                  <Text
                    style={styles.progressLabel}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.8}
                  >
                    {isZh ? '蛋白质' : 'Protein'} {totals.protein} /{' '}
                    {targets.proteinTarget}g
                  </Text>
                  {proteinPerKg !== null ? (
                    <View style={styles.perKgBadge}>
                      <Text style={styles.perKgBadgeText} numberOfLines={1}>
                        {proteinPerKg} g/kg
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Text
                  style={[
                    styles.progressStatus,
                    proteinHit
                      ? styles.progressStatusHit
                      : styles.progressStatusRemaining,
                  ]}
                  numberOfLines={1}
                >
                  {proteinHit
                    ? isZh
                      ? '已达标 ✓'
                      : 'Goal met ✓'
                    : isZh
                      ? `还差 ${proteinRemaining}g`
                      : `${proteinRemaining}g to go`}
                </Text>
              </View>

              <View style={styles.trackProtein}>
                <View
                  style={[
                    styles.fill,
                    fillTransitionStyle,
                    {
                      width: proteinBarWidth,
                      backgroundColor: proteinHit
                        ? theme.success
                        : theme.primary,
                    },
                  ]}
                />
              </View>
            </View>

            {/* Calories progress */}
            <View style={styles.progressSection}>
              <View style={styles.progressLabelRow}>
                <Text
                  style={styles.progressLabel}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {isZh ? '热量' : 'Calories'} {totals.calories} /{' '}
                  {targets.calorieTarget} kcal
                </Text>
                <Text style={styles.progressStatus} numberOfLines={1}>
                  {caloriePct}%
                </Text>
              </View>

              <View style={styles.trackCalorie}>
                <View
                  style={[
                    styles.fill,
                    fillTransitionStyle,
                    {
                      width: calorieBarWidth,
                      backgroundColor: calorieOverLimit
                        ? theme.warning
                        : theme.coach,
                    },
                  ]}
                />
              </View>
            </View>

            {/* Macro mini cards */}
            <View style={styles.macroRow}>
              <View style={styles.macroCard}>
                <Text style={styles.macroLabel} numberOfLines={1}>
                  {isZh ? '蛋白质' : 'Protein'}
                </Text>
                <Text
                  style={[styles.macroValue, { color: theme.primary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.75}
                >
                  {totals.protein}g
                </Text>
              </View>

              <View style={styles.macroCard}>
                <Text style={styles.macroLabel} numberOfLines={1}>
                  {isZh ? '碳水' : 'Carbs'}
                </Text>
                <Text
                  style={[styles.macroValue, { color: theme.warning }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.75}
                >
                  {totals.carbs}g
                </Text>
              </View>

              <View style={styles.macroCard}>
                <Text style={styles.macroLabel} numberOfLines={1}>
                  {isZh ? '脂肪' : 'Fat'}
                </Text>
                <Text
                  style={[styles.macroValue, { color: theme.accent }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.75}
                >
                  {totals.fat}g
                </Text>
              </View>
            </View>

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

                      <View style={styles.foodBottomRow}>
                        <Text
                          style={styles.foodMeta}
                          numberOfLines={1}
                        >
                          {item.serving} · P{protein} C{carbs} F{fat}
                        </Text>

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
                    disabled={isParsingMeal || mealInput.trim().length === 0}
                    style={({ pressed }) => [
                      styles.aiMealButton,
                      (isParsingMeal || mealInput.trim().length === 0) &&
                        styles.aiMealButtonDisabled,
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
                  {isZh
                    ? `AI 已添加 ${lastAiAdded.count} 项（+${lastAiAdded.calories} kcal · +${formatMacro(
                        lastAiAdded.protein,
                      )}g 蛋白）`
                    : `AI added ${lastAiAdded.count} item${
                        lastAiAdded.count === 1 ? '' : 's'
                      } (+${lastAiAdded.calories} kcal · +${formatMacro(
                        lastAiAdded.protein,
                      )}g protein)`}
                </Text>
                <Pressable
                  testID="ai-meal-undo-button"
                  onPress={handleUndoAiMeal}
                  style={({ pressed }) => [
                    styles.aiAddedUndoButton,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '撤销 AI 添加的食物' : 'Undo AI added foods'}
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
        onSaveTargets={handleSaveTargets}
        onClose={() => setShowTargetSheet(false)}
      />
    </>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    sectionBlock: {
      marginBottom: spacing.lg,
    },

    /* Header ------------------------------------------------------------- */
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    headerPressed: {
      opacity: 0.86,
      transform: [{ scale: 0.996 }],
    },
    ringLabel: {
      ...typography.caption,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    headerMiddle: {
      flex: 1,
      minWidth: 0,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minWidth: 0,
    },
    titleText: {
      ...typography.headline,
      color: theme.textPrimary,
      flexShrink: 1,
    },
    badge: {
      minHeight: 22,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.full,
      borderWidth: StyleSheet.hairlineWidth,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    badgeText: {
      ...typography.caption,
      fontWeight: '700',
    },
    summaryText: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginTop: 3,
      fontVariant: ['tabular-nums'],
    },
    headerRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 0,
    },
    pill: {
      minHeight: 30,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pillText: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    arrowWrap: {
      width: 16,
      height: 16,
      alignItems: 'center',
      justifyContent: 'center',
    },
    arrowExpanded: {
      transform: [{ rotate: '180deg' }],
    },

    /* Expanded ----------------------------------------------------------- */
    expandedBody: {
      paddingTop: spacing.md,
      gap: spacing.lg,
    },

    /* Progress well ------------------------------------------------------ */
    well: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.well,
      borderWidth: 1,
      borderColor: theme.borderLight,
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
      color: theme.textTertiary,
    },
    targetsButton: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    targetsButtonText: {
      ...typography.caption,
      fontWeight: '700',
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
      fontWeight: '600',
      color: theme.textPrimary,
      flexShrink: 1,
    },
    perKgBadge: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      flexShrink: 0,
    },
    perKgBadgeText: {
      fontSize: 10,
      lineHeight: 13,
      fontWeight: '700',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    progressStatus: {
      ...typography.caption,
      fontWeight: '700',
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
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    trackCalorie: {
      height: 6,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: radius.full,
    },
    macroRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    macroCard: {
      flex: 1,
      minWidth: 0,
      backgroundColor: theme.surface,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      alignItems: 'center',
    },
    macroLabel: {
      ...typography.caption,
      color: theme.textTertiary,
      marginBottom: 2,
    },
    macroValue: {
      ...typography.subhead,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    insightLine: {
      ...typography.caption,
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
      fontWeight: '700',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    clearButton: {
      minHeight: 32,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    clearButtonText: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    presetHeaderButton: {
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.full,
      backgroundColor: theme.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.accentBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    presetHeaderButtonText: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.accent,
    },
    copyButton: {
      minHeight: 32,
      paddingHorizontal: spacing.md,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    copyButtonText: {
      ...typography.caption,
      fontWeight: '700',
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
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.footnote,
      color: theme.textPrimary,
    },
    presetSaveButton: {
      minHeight: 40,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.full,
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
      fontWeight: '700',
      color: theme.primaryText,
    },
    presetNotice: {
      ...typography.caption,
      color: theme.success,
      fontWeight: '600',
      marginBottom: spacing.sm,
    },

    foodList: {
      gap: spacing.sm,
    },
    foodCard: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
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
      fontWeight: '700',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    customBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: radius.full,
      backgroundColor: theme.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.accentBorder,
      flexShrink: 0,
    },
    customBadgeText: {
      fontSize: 10,
      lineHeight: 13,
      fontWeight: '700',
      color: theme.accent,
    },
    foodCalories: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textSecondary,
      flexShrink: 0,
      fontVariant: ['tabular-nums'],
    },
    foodBottomRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    foodMeta: {
      ...typography.caption,
      color: theme.textTertiary,
      flex: 1,
      minWidth: 0,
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
      fontWeight: '700',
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
      borderRadius: radius.full,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    stepperQtyText: {
      ...typography.caption,
      fontWeight: '700',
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
      fontWeight: '700',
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
      borderRadius: radius.md,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.footnote,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    qtyEditorUnit: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textSecondary,
      flexShrink: 0,
    },
    qtyEditorConfirm: {
      marginLeft: 'auto',
      minHeight: 40,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.full,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    qtyEditorConfirmText: {
      ...typography.footnote,
      fontWeight: '700',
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
      borderRadius: radius.full,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    qtyQuickButtonText: {
      ...typography.caption,
      fontWeight: '700',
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
      color: theme.textTertiary,
    },
    aiMealRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    aiMealInput: {
      flex: 1,
      minWidth: 0,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      ...typography.footnote,
      color: theme.textPrimary,
    },
    aiMealButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      borderRadius: radius.full,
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
      fontWeight: '700',
      color: theme.primary,
    },
    aiMealHint: {
      ...typography.caption,
      color: theme.textSecondary,
    },
    aiAddedBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginTop: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: theme.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
    },
    aiAddedText: {
      flex: 1,
      minWidth: 0,
      ...typography.caption,
      fontWeight: '600',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    aiAddedUndoButton: {
      minHeight: 30,
      paddingHorizontal: spacing.md,
      borderRadius: radius.full,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    aiAddedUndoText: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.success,
    },

    addFoodButton: {
      marginTop: spacing.sm,
      minHeight: 44,
      borderRadius: radius.md,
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
      fontWeight: '700',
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
      borderRadius: radius.full,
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
      fontWeight: '600',
      color: theme.textSecondary,
    },
    tagChipTextSelected: {
      color: theme.primary,
      fontWeight: '700',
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
      borderRadius: radius.full,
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
      fontWeight: '700',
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
      borderRadius: radius.full,
      backgroundColor: theme.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.accentBorder,
    },
    aiTagText: {
      ...typography.caption,
      fontWeight: '700',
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
      fontWeight: '700',
      color: theme.accent,
    },
    aiHint: {
      ...typography.caption,
      color: theme.textTertiary,
    },
    aiError: {
      ...typography.caption,
      color: theme.warning,
      fontWeight: '600',
    },

    /* Save feedback ------------------------------------------------------ */
    saveFeedback: {
      ...typography.footnote,
      fontWeight: '600',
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
