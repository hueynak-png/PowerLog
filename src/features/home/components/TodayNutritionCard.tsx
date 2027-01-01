import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { GeminiGlassCard } from '@/src/components/ui';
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
import { AiMealQuickLogger } from '@/src/features/home/components/AiMealQuickLogger';
import { TodayNutritionHeader } from '@/src/features/home/components/CollapsedMacroTelemetry';
import {
  DynamicNutritionPanel,
  getDayTypeBadgeMeta,
} from '@/src/features/home/components/DynamicNutritionPanel';
import { FoodLogItemRow } from '@/src/features/home/components/FoodLogItemRow';
import { FoodPickerSheet } from '@/src/features/home/components/FoodPickerSheet';
import { NutritionTagNotesSection } from '@/src/features/home/components/NutritionTagNotesSection';
import { NutritionTargetSheet } from '@/src/features/home/components/NutritionTargetSheet';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import { confirmAction } from '@/src/lib/alert';
import { triggerHapticSelection, triggerHapticSuccess } from '@/src/lib/haptics';
import {
  calculateFoodTotals,
  clampFoodQuantity,
  computeNutritionInsights,
  extractRecentFoods,
  foodItemToLogItem,
  getStatusTagLabel,
  normalizeStatusTag,
  normalizeStatusTags,
  NUTRITION_STATUS_TAG_DEFS,
  toggleStatusTag,
  type NutritionStatusTagId,
} from '@/src/lib/nutrition';
import {
  buildWeeklyTrainingNutritionContext,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';
import {
  deleteNutritionPreset,
  getNutritionPresets,
  saveNutritionPreset,
  upsertNutritionByDate,
} from '@/src/repositories/nutritionRepository';
import { updateProfile } from '@/src/repositories/profileRepository';
import { isAIConfigured } from '@/src/services/aiService';
import { resolveNutritionTargetsForDate } from '@/src/services/nutritionTargetsFacade';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { MOTION_DURATION } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface TodayNutritionCardProps {
  db: PowerLogDatabase | null;
  todayDate: string;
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

const UNDO_WINDOW_MS = 9000;
const NOTES_AUTOSAVE_DEBOUNCE_MS = 500;

interface NutritionDraftSnapshot {
  foodItems: NutritionFoodLogItem[];
  selectedTags: string[];
  nutritionNotes: string;
  aiTags: string[];
  dayTypeOverride: NutritionDayType | undefined;
  isPartialLog: boolean;
}

interface UndoableNutritionAction {
  previous: NutritionDraftSnapshot;
  summary: string;
  kind: 'ai' | 'food' | 'clear' | 'copy' | 'preset';
}

const cloneDraft = (draft: NutritionDraftSnapshot): NutritionDraftSnapshot => ({
  foodItems: draft.foodItems.map((item) => ({ ...item })),
  selectedTags: [...draft.selectedTags],
  nutritionNotes: draft.nutritionNotes,
  aiTags: [...draft.aiTags],
  dayTypeOverride: draft.dayTypeOverride,
  isPartialLog: draft.isPartialLog,
});

const draftFromEntry = (entry: NutritionEntry | null): NutritionDraftSnapshot => ({
  foodItems: entry?.foodItems ? entry.foodItems.map((item) => ({ ...item })) : [],
  selectedTags: entry?.statusTags ? normalizeStatusTags(entry.statusTags) : [],
  nutritionNotes: entry?.notes ?? '',
  aiTags: entry?.aiTags ? [...entry.aiTags] : [],
  dayTypeOverride: entry?.dayTypeOverride,
  isPartialLog: Boolean(entry?.isPartialLog),
});

const mergeFoodList = (
  prev: readonly NutritionFoodLogItem[],
  incomingList: readonly NutritionFoodLogItem[],
): NutritionFoodLogItem[] => {
  let next = prev.map((item) => ({ ...item }));
  for (const incoming of incomingList) {
    const incomingKey = incoming.foodId ?? incoming.id;
    const existingIndex = next.findIndex((item) => (item.foodId ?? item.id) === incomingKey);
    if (existingIndex === -1) {
      next = [...next, { ...incoming }];
    } else {
      next = next.map((item, idx) => {
        if (idx !== existingIndex) return item;
        const step = getFoodStep(item.foodId);
        return { ...item, quantity: clampFoodQuantity(item.quantity + incoming.quantity, step, 20) };
      });
    }
  }
  return next;
};

const mergeSuggestedTags = (current: string[], suggested: readonly string[]): string[] => {
  const normalizedCurrent = normalizeStatusTags(current);
  const intakeSelected = normalizedCurrent.some(
    (tag) => NUTRITION_STATUS_TAG_DEFS.find((def) => def.id === tag)?.group === 'intake',
  );
  const additions: string[] = [];
  let intakeAdded = false;
  for (const raw of suggested) {
    if (typeof raw !== 'string') continue;
    const tag = normalizeStatusTag(raw);
    if (!tag) continue;
    const def = NUTRITION_STATUS_TAG_DEFS.find((entry) => entry.id === tag);
    if (def?.group === 'intake') {
      if (intakeSelected || intakeAdded) continue;
      intakeAdded = true;
    }
    if (normalizedCurrent.includes(tag) || additions.includes(tag)) continue;
    additions.push(tag);
  }
  return additions.length === 0 ? normalizedCurrent : normalizeStatusTags([...normalizedCurrent, ...additions]);
};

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

  const initialDraft = useMemo(() => draftFromEntry(initialEntry), [initialEntry]);

  const [expanded, setExpanded] = useState(false);
  const [foodItems, setFoodItems] = useState<NutritionFoodLogItem[]>(() => initialDraft.foodItems);
  const [selectedTags, setSelectedTags] = useState<string[]>(() => initialDraft.selectedTags);
  const [nutritionNotes, setNutritionNotes] = useState<string>(() => initialDraft.nutritionNotes);
  const [aiTags, setAiTags] = useState<string[]>(() => initialDraft.aiTags);
  const [dayTypeOverride, setDayTypeOverride] = useState<NutritionDayType | undefined>(
    () => initialDraft.dayTypeOverride,
  );
  const [isPartialLog, setIsPartialLog] = useState<boolean>(() => initialDraft.isPartialLog);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [undoAction, setUndoAction] = useState<UndoableNutritionAction | null>(null);

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [showFoodPicker, setShowFoodPicker] = useState(false);
  const [showTargetSheet, setShowTargetSheet] = useState(false);

  const [presets, setPresets] = useState<NutritionPreset[]>([]);
  const [showPresetInput, setShowPresetInput] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetNotice, setPresetNotice] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const todayDateRef = useRef(todayDate);
  const draftRef = useRef<NutritionDraftSnapshot>(initialDraft);
  draftRef.current = { foodItems, selectedTags, nutritionNotes, aiTags, dayTypeOverride, isPartialLog };

  const lastSyncKeyRef = useRef('');
  const lastSyncedDateRef = useRef(todayDate);
  const saveInFlightRef = useRef(false);
  const pendingSaveRef = useRef<NutritionDraftSnapshot | null>(null);
  const failedSaveRef = useRef<NutritionDraftSnapshot | null>(null);
  const notesDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    todayDateRef.current = todayDate;
  }, [todayDate]);

  /* ------------------------------ derived -------------------------------- */

  const totals = useMemo(() => calculateFoodTotals(foodItems), [foodItems]);

  const insightEntries = useMemo(() => {
    if (!initialEntry) return recentEntries;
    return recentEntries.some((entry) => entry.id === initialEntry.id)
      ? recentEntries
      : [initialEntry, ...recentEntries];
  }, [initialEntry, recentEntries]);

  const buildEffectiveContext = useCallback(
    (override: NutritionDayType | undefined): WeeklyTrainingNutritionContext => {
      const baseContext =
        weeklyTrainingContext ??
        buildWeeklyTrainingNutritionContext(
          todayDate,
          [{ date: todayDate, hasExplicitRestDay: false, manualOverride: override }],
          profile?.preferredTrainingDaysPerWeek ?? 4,
        );
      const existingToday = baseContext.days[todayDate];
      if (!existingToday) return baseContext;
      const nextEffectiveDayType = override ?? existingToday.autoDayType;
      const nextReasonCode = override ? 'manual_override' : existingToday.reasonCode;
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
    },
    [profile?.preferredTrainingDaysPerWeek, todayDate, weeklyTrainingContext],
  );

  const effectiveWeeklyContext = useMemo(
    () => buildEffectiveContext(dayTypeOverride),
    [buildEffectiveContext, dayTypeOverride],
  );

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
  const insights = useMemo(() => computeNutritionInsights(insightEntries, todayDate), [insightEntries, todayDate]);
  const recentFoods = useMemo(() => extractRecentFoods(insightEntries, 12), [insightEntries]);
  const aiConfigured = isAIConfigured();

  const emptySummaryText = useMemo(() => {
    if (selectedTags.length > 0) {
      const labels = selectedTags.map((tag) => getStatusTagLabel(tag, isZh));
      const first = labels.slice(0, 2).join(isZh ? '、' : ', ');
      return `${first}${labels.length > 2 ? ` +${labels.length - 2}` : ''}`;
    }
    return t('home.nutritionEmptySummary');
  }, [isZh, selectedTags, t]);

  /* ---------------------- Decision #4 Auto-Save Core --------------------- */

  const persistSnapshot = useCallback(
    async (snapshot: NutritionDraftSnapshot): Promise<void> => {
      if (!db) {
        if (isMountedRef.current) {
          setSaveError(isZh ? '数据库尚未就绪。' : 'Database is not ready yet.');
        }
        return;
      }
      if (saveInFlightRef.current) {
        pendingSaveRef.current = cloneDraft(snapshot);
        return;
      }

      saveInFlightRef.current = true;
      failedSaveRef.current = null;
      if (isMountedRef.current) {
        setIsSaving(true);
        setSaveError(null);
      }

      let current: NutritionDraftSnapshot | null = cloneDraft(snapshot);
      const capturedDate = todayDateRef.current;

      try {
        while (current) {
          const batch = current;
          pendingSaveRef.current = null;
          const batchTotals = calculateFoodTotals(batch.foodItems);
          const batchResolved = resolveNutritionTargetsForDate({
            date: capturedDate,
            profile,
            latestBodyweightKg,
            weeklyTrainingContext: buildEffectiveContext(batch.dayTypeOverride),
            weekNutritionEntries: insightEntries,
            todayActualCalories: batchTotals.calories,
            preferPersistedSnapshot: false,
          });
          const trimmedNotes = batch.nutritionNotes.trim();

          try {
            const saved = await upsertNutritionByDate(db, {
              date: capturedDate,
              statusTags: batch.selectedTags,
              notes: trimmedNotes.length > 0 ? trimmedNotes : undefined,
              foodItems: batch.foodItems,
              totalCalories: batchTotals.calories,
              totalProtein: batchTotals.protein,
              totalCarbs: batchTotals.carbs,
              totalFat: batchTotals.fat,
              aiTags: batch.aiTags,
              dayTypeOverride: batch.dayTypeOverride,
              isPartialLog: batch.isPartialLog,
              resolvedCalorieTarget: batchResolved.dynamicPlan.effectiveTargets.calories,
              resolvedProteinTarget: batchResolved.dynamicPlan.effectiveTargets.protein,
              resolvedCarbTarget: batchResolved.dynamicPlan.effectiveTargets.carbs,
              resolvedFatTarget: batchResolved.dynamicPlan.effectiveTargets.fat,
            });

            lastSyncKeyRef.current = `${capturedDate}:${saved.id}:${saved.updatedAt ?? 'none'}`;
            lastSyncedDateRef.current = capturedDate;

            if (isMountedRef.current) {
              setSaveError(null);
              if (!pendingSaveRef.current) setJustSaved(true);
            }
            onEntrySaved(saved);
          } catch {
            failedSaveRef.current = batch;
            if (isMountedRef.current) {
              setJustSaved(false);
              setSaveError(
                isZh ? '自动保存失败，请点击重试。' : 'Auto-save failed. Tap Retry to save.',
              );
            }
            break;
          }
          current = pendingSaveRef.current;
        }
      } finally {
        saveInFlightRef.current = false;
        if (isMountedRef.current) setIsSaving(false);
      }
    },
    [buildEffectiveContext, db, insightEntries, isZh, latestBodyweightKg, onEntrySaved, profile],
  );

  const applyDraftChange = useCallback(
    (
      updater: (prev: NutritionDraftSnapshot) => NutritionDraftSnapshot,
      options?: {
        undo?: { summary: string; kind: UndoableNutritionAction['kind'] };
        debounceMs?: number;
      },
    ) => {
      const previous = cloneDraft(draftRef.current);
      const next = updater(previous);
      draftRef.current = next;

      setFoodItems(next.foodItems);
      setSelectedTags(next.selectedTags);
      setNutritionNotes(next.nutritionNotes);
      setAiTags(next.aiTags);
      setDayTypeOverride(next.dayTypeOverride);
      setIsPartialLog(next.isPartialLog);
      setJustSaved(false);

      if (options?.undo) {
        setUndoAction({ previous, summary: options.undo.summary, kind: options.undo.kind });
      }
      if (notesDebounceRef.current) {
        clearTimeout(notesDebounceRef.current);
        notesDebounceRef.current = null;
      }
      if (options?.debounceMs && options.debounceMs > 0) {
        notesDebounceRef.current = setTimeout(() => {
          notesDebounceRef.current = null;
          void persistSnapshot(draftRef.current);
        }, options.debounceMs);
      } else {
        void persistSnapshot(next);
      }
    },
    [persistSnapshot],
  );

  const handleRetrySave = useCallback(() => {
    triggerHapticSelection();
    void persistSnapshot(failedSaveRef.current ?? draftRef.current);
  }, [persistSnapshot]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (notesDebounceRef.current) {
        clearTimeout(notesDebounceRef.current);
        notesDebounceRef.current = null;
        void persistSnapshot(draftRef.current);
      }
    };
  }, [persistSnapshot]);

  /* ------------------------- external data sync -------------------------- */

  const syncKey = `${todayDate}:${initialEntry?.id ?? 'none'}:${initialEntry?.updatedAt ?? 'none'}`;

  useEffect(() => {
    if (lastSyncKeyRef.current === syncKey) return;
    const dateChanged = lastSyncedDateRef.current !== todayDate;
    const hasPendingLocalWrite =
      saveInFlightRef.current || pendingSaveRef.current !== null || notesDebounceRef.current !== null;
    if (hasPendingLocalWrite && !dateChanged) return;

    lastSyncKeyRef.current = syncKey;
    lastSyncedDateRef.current = todayDate;

    const synced = draftFromEntry(initialEntry);
    draftRef.current = synced;
    setFoodItems(synced.foodItems);
    setSelectedTags(synced.selectedTags);
    setNutritionNotes(synced.nutritionNotes);
    setAiTags(synced.aiTags);
    setDayTypeOverride(synced.dayTypeOverride);
    setIsPartialLog(synced.isPartialLog);
    setSaveError(null);
    setJustSaved(false);
    setEditingItemId(null);
    setUndoAction(null);
  }, [initialEntry, syncKey, todayDate]);

  useEffect(() => {
    if (!justSaved) return undefined;
    const timer = setTimeout(() => setJustSaved(false), 2400);
    return () => clearTimeout(timer);
  }, [justSaved]);

  useEffect(() => {
    if (!undoAction) return undefined;
    const timer = setTimeout(() => setUndoAction(null), UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [undoAction]);

  useEffect(() => {
    if (!presetNotice) return undefined;
    const timer = setTimeout(() => setPresetNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [presetNotice]);

  useEffect(() => {
    if (!db) {
      setPresets([]);
      return undefined;
    }
    let cancelled = false;
    void getNutritionPresets(db)
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setPresets(list);
      })
      .catch(() => {
        if (!cancelled) setPresets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [db]);

  /* ------------------------------ handlers ------------------------------- */

  const handleToggleExpanded = useCallback(() => {
    triggerHapticSelection();
    setExpanded((prev) => !prev);
  }, []);

  const handleUndoAction = useCallback(() => {
    if (!undoAction) return;
    triggerHapticSelection();
    const restored = cloneDraft(undoAction.previous);
    setUndoAction(null);
    setEditingItemId(null);
    applyDraftChange(() => restored);
  }, [applyDraftChange, undoAction]);

  const handleAddCatalogFood = useCallback(
    (food: FoodItem) => {
      const name = isZh ? food.nameZh || food.nameEn : food.nameEn || food.nameZh;
      applyDraftChange(
        (prev) => ({ ...prev, foodItems: mergeFoodList(prev.foodItems, [foodItemToLogItem(food, 1)]) }),
        { undo: { kind: 'food', summary: isZh ? `已添加「${name}」` : `Added ${name}` } },
      );
    },
    [applyDraftChange, isZh],
  );

  const handleAddRecentFood = useCallback(
    (item: NutritionFoodLogItem) => {
      const name = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
      applyDraftChange(
        (prev) => ({ ...prev, foodItems: mergeFoodList(prev.foodItems, [{ ...item, quantity: 1 }]) }),
        { undo: { kind: 'food', summary: isZh ? `已添加「${name}」` : `Added ${name}` } },
      );
    },
    [applyDraftChange, isZh],
  );

  const handleCreateCustomFood = useCallback(
    (item: NutritionFoodLogItem) => {
      const name = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
      applyDraftChange(
        (prev) => ({ ...prev, foodItems: mergeFoodList(prev.foodItems, [item]) }),
        { undo: { kind: 'food', summary: isZh ? `已添加「${name}」` : `Added ${name}` } },
      );
    },
    [applyDraftChange, isZh],
  );

  const handleClearFoods = useCallback(() => {
    const count = draftRef.current.foodItems.length;
    if (count === 0) return;
    triggerHapticSelection();
    setEditingItemId(null);
    applyDraftChange((prev) => ({ ...prev, foodItems: [] }), {
      undo: { kind: 'clear', summary: isZh ? `已清空 ${count} 项食物` : `Cleared ${count} foods` },
    });
  }, [applyDraftChange, isZh]);

  const handleCopyYesterday = useCallback(() => {
    if (insights.yesterdayFoods.length === 0) return;
    const copied = insights.yesterdayFoods.map((item) => ({ ...item }));
    setEditingItemId(null);
    applyDraftChange((prev) => ({ ...prev, foodItems: copied }), {
      undo: {
        kind: 'copy',
        summary: isZh
          ? `已沿用昨日 ${copied.length} 项食物`
          : `Copied ${copied.length} foods from previous day`,
      },
    });
    triggerHapticSuccess();
  }, [applyDraftChange, insights.yesterdayFoods, isZh]);

  const handleRemoveFood = useCallback(
    (itemId: string) => {
      const target = draftRef.current.foodItems.find((item) => item.id === itemId);
      if (!target) return;
      const name = isZh ? target.nameZh || target.nameEn : target.nameEn || target.nameZh;
      triggerHapticSelection();
      setEditingItemId((prev) => (prev === itemId ? null : prev));
      applyDraftChange(
        (prev) => ({ ...prev, foodItems: prev.foodItems.filter((item) => item.id !== itemId) }),
        { undo: { kind: 'food', summary: isZh ? `已移除「${name}」` : `Removed ${name}` } },
      );
    },
    [applyDraftChange, isZh],
  );

  const handleAdjustQuantity = useCallback(
    (itemId: string, direction: 1 | -1) => {
      const currentItem = draftRef.current.foodItems.find((item) => item.id === itemId);
      if (!currentItem) return;
      const step = getFoodStep(currentItem.foodId);
      const nextQuantity = clampFoodQuantity(currentItem.quantity + direction * step, step, 20);
      if (nextQuantity === currentItem.quantity) return;
      triggerHapticSelection();
      applyDraftChange((prev) => ({
        ...prev,
        foodItems: prev.foodItems.map((item) =>
          item.id === itemId ? { ...item, quantity: nextQuantity } : item,
        ),
      }));
    },
    [applyDraftChange],
  );

  const handleToggleEditRow = useCallback((itemId: string) => {
    setEditingItemId((prev) => (prev === itemId ? null : itemId));
  }, []);

  const handleCommitQuantity = useCallback(
    (item: NutritionFoodLogItem, nextQuantity: number) => {
      const name = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
      applyDraftChange(
        (prev) => ({
          ...prev,
          foodItems: prev.foodItems.map((entry) =>
            entry.id === item.id ? { ...entry, quantity: nextQuantity } : entry,
          ),
        }),
        { undo: { kind: 'food', summary: isZh ? `已更新「${name}」份量` : `Updated ${name} quantity` } },
      );
      setEditingItemId(null);
    },
    [applyDraftChange, isZh],
  );

  const handleCommitMacroEdit = useCallback(
    (item: NutritionFoodLogItem, updatedItem: NutritionFoodLogItem) => {
      const name = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
      applyDraftChange(
        (prev) => ({
          ...prev,
          foodItems: prev.foodItems.map((entry) => (entry.id === item.id ? updatedItem : entry)),
        }),
        { undo: { kind: 'food', summary: isZh ? `已微调「${name}」营养素` : `Updated ${name} macros` } },
      );
      setEditingItemId(null);
    },
    [applyDraftChange, isZh],
  );

  const handleApplyParsedMeal = useCallback(
    (nextItems: NutritionFoodLogItem[], suggestedTags: string[], summary: string) => {
      applyDraftChange(
        (prev) => ({
          ...prev,
          foodItems: nextItems,
          selectedTags:
            suggestedTags.length > 0
              ? mergeSuggestedTags(prev.selectedTags, suggestedTags)
              : prev.selectedTags,
        }),
        { undo: { kind: 'ai', summary } },
      );
    },
    [applyDraftChange],
  );

  const handleSavePreset = useCallback(async () => {
    const name = presetName.trim();
    if (!db || name.length === 0 || draftRef.current.foodItems.length === 0) return;
    try {
      const saved = await saveNutritionPreset(db, {
        name,
        foodItems: draftRef.current.foodItems.map((item) => ({ ...item })),
      });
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
  }, [db, isZh, presetName]);

  const handleApplyPreset = useCallback(
    (items: NutritionFoodLogItem[]) => {
      if (items.length === 0) return;
      applyDraftChange(
        (prev) => ({ ...prev, foodItems: mergeFoodList(prev.foodItems, items) }),
        {
          undo: {
            kind: 'preset',
            summary: isZh ? `已添加套餐（${items.length} 项）` : `Added preset (${items.length} items)`,
          },
        },
      );
    },
    [applyDraftChange, isZh],
  );

  const handleDeletePreset = useCallback(
    async (presetId: string): Promise<void> => {
      if (!db) return;
      confirmAction(
        isZh ? '删除常用餐食' : 'Delete Meal Preset',
        isZh ? '确定删除这条常用餐食预设吗？' : 'Delete this saved meal preset?',
        () => {
          void deleteNutritionPreset(db, presetId)
            .then(() => {
              if (isMountedRef.current) {
                setPresets((prev) => prev.filter((preset) => preset.id !== presetId));
              }
            })
            .catch(() => undefined);
        },
        {
          cancelText: isZh ? '取消' : 'Cancel',
          confirmText: isZh ? '删除' : 'Delete',
          destructive: true,
        },
      );
    },
    [db, isZh],
  );

  const handleToggleTag = useCallback(
    (tagId: NutritionStatusTagId) => {
      triggerHapticSelection();
      applyDraftChange((prev) => ({ ...prev, selectedTags: toggleStatusTag(prev.selectedTags, tagId) }));
    },
    [applyDraftChange],
  );

  const handleNotesChange = useCallback(
    (text: string) => {
      applyDraftChange((prev) => ({ ...prev, nutritionNotes: text }), {
        debounceMs: NOTES_AUTOSAVE_DEBOUNCE_MS,
      });
    },
    [applyDraftChange],
  );

  const handleAiTagsAnalyzed = useCallback(
    (tags: string[]) => {
      applyDraftChange((prev) => ({ ...prev, aiTags: tags }));
    },
    [applyDraftChange],
  );

  const handleRemoveAiTag = useCallback(
    (tag: string) => {
      triggerHapticSelection();
      applyDraftChange((prev) => ({ ...prev, aiTags: prev.aiTags.filter((item) => item !== tag) }));
    },
    [applyDraftChange],
  );

  const handleSaveTargets = useCallback(
    async (nextTargets: Partial<Profile>) => {
      if (!db) throw new Error('Database unavailable');
      onProfileUpdated(await updateProfile(db, nextTargets));
    },
    [db, onProfileUpdated],
  );

  const handleCycleDayTypeOverride = useCallback(() => {
    triggerHapticSelection();
    const sequence: Array<NutritionDayType | undefined> =
      dynamicPlan.cyclingMode === 'intensity_tiered'
        ? [undefined, 'training', 'heavy', 'rest']
        : [undefined, 'training', 'rest'];
    applyDraftChange((prev) => ({
      ...prev,
      dayTypeOverride: sequence[(sequence.indexOf(prev.dayTypeOverride) + 1) % sequence.length],
    }));
  }, [applyDraftChange, dynamicPlan.cyclingMode]);

  const handleTogglePartialLog = useCallback(() => {
    triggerHapticSelection();
    applyDraftChange((prev) => ({ ...prev, isPartialLog: !prev.isPartialLog }));
  }, [applyDraftChange]);

  /* -------------------------------- render ------------------------------- */

  const autoSaveBadge = saveError
    ? { label: isZh ? '保存失败' : 'Save failed', bg: theme.dangerSoft, border: theme.dangerBorder, color: theme.danger }
    : isSaving
      ? { label: isZh ? '自动保存中…' : 'Saving…', bg: theme.surfaceMuted, border: theme.borderLight, color: theme.textSecondary }
      : justSaved
        ? { label: isZh ? '已自动保存' : 'Saved', bg: theme.successSoft, border: theme.successBorder, color: theme.success }
        : null;

  return (
    <>
      <GeminiGlassCard padding={16} style={styles.sectionBlock}>
        <TodayNutritionHeader
          title={t('home.todaysNutrition')}
          isZh={isZh}
          expanded={expanded}
          onToggleExpanded={handleToggleExpanded}
          dayTypeBadge={dayTypeBadge}
          autoSaveBadge={autoSaveBadge}
          latestBodyweightKg={latestBodyweightKg}
          streakDays={insights.streakDays}
          totals={totals}
          calorieTarget={resolvedForToday.calorieTarget}
          proteinTarget={resolvedForToday.proteinTarget}
          carbsTarget={dynamicPlan.effectiveTargets.carbs}
          fatTarget={dynamicPlan.effectiveTargets.fat}
          fatFloor={dynamicPlan.effectiveTargets.fatFloor}
          fatSoftCap={dynamicPlan.effectiveTargets.fatSoftCap}
          emptySummaryText={emptySummaryText}
        />

        <AnimatedAccordion
          expanded={expanded}
          openDuration={MOTION_DURATION.accordionOpen}
          closeDuration={MOTION_DURATION.accordionClose}
          contentStyle={styles.expandedBody}
        >
          <View style={styles.well}>
            <Text style={styles.eyebrow} numberOfLines={1}>
              {isZh ? '今日目标进度' : 'Daily Targets'}
            </Text>

            <DynamicNutritionPanel
              isZh={isZh}
              todayDate={todayDate}
              totals={totals}
              dynamicPlan={dynamicPlan}
              effectiveWeeklyContext={effectiveWeeklyContext}
              insightEntries={insightEntries}
              latestBodyweightKg={latestBodyweightKg}
              adaptiveTdee={adaptiveTdee}
              isPartialLog={isPartialLog}
              onCycleDayTypeOverride={handleCycleDayTypeOverride}
              onTogglePartialLog={handleTogglePartialLog}
              onOpenTargetSheet={() => {
                triggerHapticSelection();
                setShowTargetSheet(true);
              }}
            />

            {insights.loggedDaysLast7 > 0 ? (
              <Text style={styles.insightLine} numberOfLines={2}>
                {isZh
                  ? `近 7 天已记 ${insights.loggedDaysLast7} 天${insights.avgProteinLast7 ? ` · 均蛋白 ${insights.avgProteinLast7}g` : ''}`
                  : `Logged ${insights.loggedDaysLast7} days in the last 7${insights.avgProteinLast7 ? ` · avg protein ${insights.avgProteinLast7}g` : ''}`}
              </Text>
            ) : null}
          </View>

          {saveError ? (
            <View
              testID="nutrition-save-error-banner"
              style={styles.saveErrorBanner}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              <Text style={styles.saveErrorText} numberOfLines={2}>
                {saveError}
              </Text>
              <Pressable
                testID="nutrition-retry-save-button"
                onPress={handleRetrySave}
                disabled={isSaving}
                style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '重试保存' : 'Retry save'}
              >
                <Text style={styles.retryButtonText} numberOfLines={1}>
                  {isZh ? '重试' : 'Retry'}
                </Text>
              </Pressable>
            </View>
          ) : null}

          <View>
            <View style={styles.blockHeader}>
              <Text style={styles.blockTitle} numberOfLines={1}>
                {isZh ? `已记录食物 (${foodItems.length})` : `Logged Foods (${foodItems.length})`}
              </Text>

              {foodItems.length > 0 ? (
                <View style={styles.blockHeaderActions}>
                  <Pressable
                    onPress={() => {
                      triggerHapticSelection();
                      setShowPresetInput((prev) => !prev);
                    }}
                    style={({ pressed }) => [styles.presetHeaderButton, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showPresetInput }}
                    accessibilityLabel={isZh ? '把当前食物存为套餐' : 'Save current foods as preset'}
                  >
                    <Text style={styles.presetHeaderButtonText} numberOfLines={1}>
                      {showPresetInput ? (isZh ? '取消' : 'Cancel') : isZh ? '存为套餐' : 'Save Preset'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={handleClearFoods}
                    style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={isZh ? '清空已记录食物' : 'Clear logged foods'}
                  >
                    <Text style={styles.clearButtonText} numberOfLines={1}>
                      {isZh ? '清空' : 'Clear'}
                    </Text>
                  </Pressable>
                </View>
              ) : insights.yesterdayFoods.length > 0 ? (
                <Pressable
                  onPress={handleCopyYesterday}
                  style={({ pressed }) => [styles.copyButton, pressed && styles.pressed]}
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
                  placeholder={isZh ? '套餐名，如：练后蛋白餐' : 'Preset name, e.g. Post-workout meal'}
                  placeholderTextColor={theme.textTertiary}
                  style={styles.presetInput}
                  returnKeyType="done"
                  autoCorrect={false}
                  onSubmitEditing={() => void handleSavePreset()}
                  accessibilityLabel={isZh ? '套餐名称' : 'Preset name'}
                />
                <Pressable
                  testID="preset-save-button"
                  onPress={() => void handleSavePreset()}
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
              <Text style={styles.presetNotice} numberOfLines={2} accessibilityLiveRegion="polite">
                {presetNotice}
              </Text>
            ) : null}

            {foodItems.length > 0 ? (
              <View style={styles.foodList}>
                {foodItems.map((item, index) => (
                  <FoodLogItemRow
                    key={item.id}
                    item={item}
                    isZh={isZh}
                    isFirst={index === 0}
                    isEditing={editingItemId === item.id}
                    onToggleEdit={handleToggleEditRow}
                    onAdjustQuantity={handleAdjustQuantity}
                    onCommitQuantity={handleCommitQuantity}
                    onCommitMacroEdit={handleCommitMacroEdit}
                    onRemoveFood={handleRemoveFood}
                  />
                ))}
              </View>
            ) : null}

            {aiConfigured ? (
              <AiMealQuickLogger
                isZh={isZh}
                todayDate={todayDate}
                foodItems={foodItems}
                latestBodyweightKg={latestBodyweightKg}
                proteinTarget={resolvedForToday.proteinTarget}
                calorieTarget={resolvedForToday.calorieTarget}
                onApplyParsedMeal={handleApplyParsedMeal}
              />
            ) : null}

            {undoAction ? (
              <View
                testID="nutrition-undo-banner"
                style={styles.undoBanner}
                accessibilityLiveRegion="polite"
              >
                <Text style={styles.undoText} numberOfLines={2}>
                  {undoAction.summary}
                </Text>
                <Pressable
                  testID={undoAction.kind === 'ai' ? 'ai-meal-undo-button' : 'nutrition-undo-button'}
                  onPress={handleUndoAction}
                  style={({ pressed }) => [styles.undoButton, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '撤销刚才的操作' : 'Undo last change'}
                >
                  <Text style={styles.undoButtonText} numberOfLines={1}>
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
              style={({ pressed }) => [styles.addFoodButton, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '添加食物' : 'Add food'}
            >
              <Text style={styles.addFoodButtonText} numberOfLines={1}>
                {isZh ? '+ 添加食物' : '+ Add Food'}
              </Text>
            </Pressable>
          </View>

          <NutritionTagNotesSection
            isZh={isZh}
            foodItems={foodItems}
            selectedTags={selectedTags}
            nutritionNotes={nutritionNotes}
            aiTags={aiTags}
            aiConfigured={aiConfigured}
            latestBodyweightKg={latestBodyweightKg}
            onToggleTag={handleToggleTag}
            onNotesChange={handleNotesChange}
            onAiTagsAnalyzed={handleAiTagsAnalyzed}
            onRemoveAiTag={handleRemoveAiTag}
          />
        </AnimatedAccordion>
      </GeminiGlassCard>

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
    </>
  );
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    sectionBlock: { marginBottom: 0 },
    expandedBody: { paddingTop: spacing.md, gap: spacing.lg },
    well: { backgroundColor: theme.surfaceMuted, borderRadius: radius.md, padding: spacing.lg, gap: spacing.md },
    eyebrow: { ...typography.overline, fontWeight: '500', color: theme.textTertiary },
    insightLine: { ...typography.caption, fontWeight: '400', color: theme.textTertiary, fontVariant: ['tabular-nums'] },
    saveErrorBanner: {
      flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
      paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md,
      backgroundColor: theme.dangerSoft, borderWidth: 1, borderColor: theme.dangerBorder,
    },
    saveErrorText: { flex: 1, minWidth: 0, ...typography.footnote, fontWeight: '500', color: theme.danger },
    retryButton: {
      minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.sm,
      backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.dangerBorder,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    retryButtonText: { ...typography.footnote, fontWeight: '600', color: theme.danger },
    blockHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginBottom: spacing.sm },
    blockHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 0 },
    blockTitle: { ...typography.subhead, fontWeight: '600', color: theme.textPrimary, flex: 1, minWidth: 0 },
    clearButton: { minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    clearButtonText: { ...typography.footnote, fontWeight: '500', color: theme.textSecondary },
    presetHeaderButton: {
      minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.sm,
      backgroundColor: theme.primarySoft, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.primaryBorder,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    presetHeaderButtonText: { ...typography.footnote, fontWeight: '500', color: theme.primary },
    copyButton: {
      minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.sm,
      backgroundColor: theme.primarySoft, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.primaryBorder,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    copyButtonText: { ...typography.footnote, fontWeight: '500', color: theme.primary },
    presetInputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
    presetInput: {
      flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: spacing.md, paddingVertical: spacing.xs,
      borderRadius: radius.sm, backgroundColor: theme.surfaceMuted, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border,
      ...typography.callout, fontWeight: '400', color: theme.textPrimary,
    },
    presetSaveButton: {
      minHeight: 44, paddingHorizontal: spacing.lg, borderRadius: radius.sm,
      backgroundColor: theme.primary, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    presetSaveButtonDisabled: { opacity: 0.5 },
    presetSaveButtonText: { ...typography.footnote, fontWeight: '600', color: theme.primaryText },
    presetNotice: { ...typography.caption, color: theme.success, fontWeight: '500', marginBottom: spacing.sm },
    foodList: { backgroundColor: theme.surfaceMuted, borderRadius: radius.md, overflow: 'hidden' },
    undoBanner: {
      flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm,
      paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.sm,
      backgroundColor: theme.successSoft, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.successBorder,
    },
    undoText: { flex: 1, minWidth: 0, ...typography.caption, fontWeight: '500', color: theme.success, fontVariant: ['tabular-nums'] },
    undoButton: {
      minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.sm,
      backgroundColor: theme.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.successBorder,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    },
    undoButtonText: { ...typography.footnote, fontWeight: '600', color: theme.success },
    addFoodButton: {
      marginTop: spacing.sm, minHeight: 44, borderRadius: radius.sm,
      borderWidth: 1, borderStyle: 'dashed', borderColor: theme.primaryBorder, backgroundColor: theme.primarySoft,
      alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md,
    },
    addFoodButtonText: { ...typography.footnote, fontWeight: '600', color: theme.primary },
    pressed: { opacity: 0.72 },
  });

export default TodayNutritionCard;
