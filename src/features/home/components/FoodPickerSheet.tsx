import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnimatedSheet, Button, TextField } from '@/src/components/ui';
import { FOOD_CATEGORIES, searchFoods } from '@/src/data/foodDatabase';
import type { FoodCategory, FoodItem } from '@/src/data/foodDatabase';
import type { NutritionFoodLogItem, NutritionPreset } from '@/src/domain/types';
import { triggerHapticSelection, triggerHapticSuccess } from '@/src/lib/haptics';
import {
  calculateFoodTotals,
  createCustomFoodLogItem,
  STARTER_MEAL_PRESETS,
} from '@/src/lib/nutrition';
import type { ColorPalette } from '@/src/theme/colors';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface FoodPickerSheetProps {
  visible: boolean;
  isZh: boolean;
  selectedItems: NutritionFoodLogItem[];
  recentFoods: NutritionFoodLogItem[];
  onAddCatalogFood: (food: FoodItem) => void;
  onAddRecentFood: (item: NutritionFoodLogItem) => void;
  onCreateCustomFood: (item: NutritionFoodLogItem) => void;
  onClose: () => void;
  presets?: NutritionPreset[];
  onApplyPreset?: (items: NutritionFoodLogItem[]) => void;
  onDeletePreset?: (presetId: string) => void;
}

type PickerMode = 'catalog' | 'custom';
type CategoryFilter = FoodCategory | 'All' | 'Recent' | 'Presets';

interface PickerRow {
  key: string;
  id?: string;
  nameEn: string;
  nameZh: string;
  serving: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  onPress: () => void;
}

interface CategoryChip {
  key: CategoryFilter;
  label: string;
}

interface PresetCardModel {
  key: string;
  id: string;
  title: string;
  items: NutritionFoodLogItem[];
  deletable: boolean;
}

/* -------------------------------------------------------------------------- */
/* Constants & pure helpers                                                   */
/* -------------------------------------------------------------------------- */

const CATEGORY_LABELS: Record<FoodCategory, { zh: string; en: string }> = {
  Protein: { zh: '高蛋白', en: 'Protein' },
  Carbs: { zh: '碳水', en: 'Carbs' },
  Dairy: { zh: '乳制品', en: 'Dairy' },
  Fats: { zh: '优质脂肪', en: 'Fats' },
  Vegetables: { zh: '蔬菜', en: 'Veggies' },
  Supplements: { zh: '补剂', en: 'Supps' },
};

const formatInt = (value: number): string => {
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};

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

const parseNumberInput = (raw: string): number => {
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
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return parsed;
};

const matchesPresetQuery = (
  query: string,
  names: readonly string[],
  items: readonly NutritionFoodLogItem[],
): boolean => {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;

  for (const name of names) {
    if (name.trim().toLowerCase().includes(q)) return true;
  }

  for (const item of items) {
    const zh = (item.nameZh ?? '').toLowerCase();
    const en = (item.nameEn ?? '').toLowerCase();
    if (zh.includes(q) || en.includes(q)) return true;
  }

  return false;
};

const buildPresetFoodPreview = (
  items: readonly NutritionFoodLogItem[],
  isZh: boolean,
): string => {
  if (items.length === 0) {
    return isZh ? '暂无食物明细' : 'No foods';
  }

  const maxShown = 4;
  const separator = isZh ? '、' : ', ';
  const parts = items.slice(0, maxShown).map((item) => {
    const primary = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
    return `${primary}×${formatQuantity(item.quantity)}`;
  });

  if (items.length > maxShown) {
    parts.push(isZh ? `等 ${items.length} 项` : `+${items.length - maxShown} more`);
  }

  return parts.join(separator);
};

const buildPresetMacroLine = (items: readonly NutritionFoodLogItem[]): string => {
  const totals = calculateFoodTotals(items);
  return `${formatInt(totals.calories)} kcal · P${formatMacro(totals.protein)} C${formatMacro(
    totals.carbs,
  )} F${formatMacro(totals.fat)}`;
};

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

export function FoodPickerSheet({
  visible,
  isZh,
  selectedItems,
  recentFoods,
  onAddCatalogFood,
  onAddRecentFood,
  onCreateCustomFood,
  onClose,
  presets,
  onApplyPreset,
  onDeletePreset,
}: FoodPickerSheetProps) {
  const theme = useThemeColors();
  const styles = React.useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  const [mode, setMode] = React.useState<PickerMode>('catalog');
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState<CategoryFilter>('All');
  const [toast, setToast] = React.useState<string | null>(null);

  const [customName, setCustomName] = React.useState('');
  const [customServing, setCustomServing] = React.useState('');
  const [customProtein, setCustomProtein] = React.useState('');
  const [customCarbs, setCustomCarbs] = React.useState('');
  const [customFat, setCustomFat] = React.useState('');
  const [customCalories, setCustomCalories] = React.useState('');

  const resetCustomForm = React.useCallback(() => {
    setCustomName('');
    setCustomServing('');
    setCustomProtein('');
    setCustomCarbs('');
    setCustomFat('');
    setCustomCalories('');
  }, []);

  /* ------------------------------ lifecycle ------------------------------ */

  React.useEffect(() => {
    if (!visible) {
      setMode('catalog');
      setQuery('');
      setCategory('All');
      setToast(null);
      resetCustomForm();
    }
  }, [visible, resetCustomForm]);

  React.useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(timer);
  }, [toast]);

  React.useEffect(() => {
    if (category === 'Recent' && recentFoods.length === 0) {
      setCategory('All');
    }
  }, [category, recentFoods.length]);

  React.useEffect(() => {
    if (category === 'Presets' && !onApplyPreset) {
      setCategory('All');
    }
  }, [category, onApplyPreset]);

  /* -------------------------- responsive heights ------------------------- */

  const footerBottomPad = Math.max(insets.bottom, spacing.md);

  const listHeight = React.useMemo(() => {
    const sheetHeight = windowHeight * 0.88;
    const headerChrome = 68;
    const controlsChrome = 108;
    const footerChrome = 96;
    const available = sheetHeight - headerChrome - controlsChrome - footerChrome - footerBottomPad;
    return Math.max(200, Math.round(available));
  }, [windowHeight, footerBottomPad]);

  const formHeight = React.useMemo(() => {
    const sheetHeight = windowHeight * 0.88;
    const headerChrome = 68;
    const footerChrome = 104;
    const available = sheetHeight - headerChrome - footerChrome - footerBottomPad;
    return Math.max(220, Math.round(available));
  }, [windowHeight, footerBottomPad]);

  /* ----------------------------- selection ------------------------------- */

  const totals = React.useMemo(() => calculateFoodTotals(selectedItems), [selectedItems]);

  const selectedQuantities = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const item of selectedItems) {
      const keys = new Set<string>();
      const quantity = Number.isFinite(item.quantity) ? item.quantity : 0;

      if (item.foodId) keys.add(`id:${item.foodId.trim().toLowerCase()}`);
      if (item.id) keys.add(`id:${item.id.trim().toLowerCase()}`);

      const zh = (item.nameZh ?? '').trim().toLowerCase();
      const en = (item.nameEn ?? '').trim().toLowerCase();
      if (zh.length > 0) keys.add(`name:${zh}`);
      if (en.length > 0) keys.add(`name:${en}`);

      for (const key of keys) {
        map.set(key, (map.get(key) ?? 0) + quantity);
      }
    }
    return map;
  }, [selectedItems]);

  const getSelectedQuantity = React.useCallback(
    (row: PickerRow): number => {
      if (row.id) {
        const byId = selectedQuantities.get(`id:${row.id.trim().toLowerCase()}`);
        return typeof byId === 'number' ? byId : 0;
      }

      const zh = row.nameZh.trim().toLowerCase();
      const en = row.nameEn.trim().toLowerCase();
      const byZh = zh.length > 0 ? selectedQuantities.get(`name:${zh}`) : undefined;
      const byEn = en.length > 0 ? selectedQuantities.get(`name:${en}`) : undefined;
      return Math.max(byZh ?? 0, byEn ?? 0);
    },
    [selectedQuantities],
  );

  /* ------------------------------- chips --------------------------------- */

  const trimmedQuery = query.trim();
  const showRecentChip =
    recentFoods.length > 0 && (trimmedQuery.length === 0 || category === 'Recent');

  const chips = React.useMemo<CategoryChip[]>(() => {
    const list: CategoryChip[] = [{ key: 'All', label: isZh ? '全部' : 'All' }];

    if (showRecentChip) {
      list.push({ key: 'Recent', label: isZh ? '常用' : 'Recent' });
    }

    if (onApplyPreset) {
      list.push({ key: 'Presets', label: isZh ? '套餐' : 'Presets' });
    }

    for (const foodCategory of FOOD_CATEGORIES) {
      const labels = CATEGORY_LABELS[foodCategory];
      list.push({ key: foodCategory, label: isZh ? labels.zh : labels.en });
    }

    return list;
  }, [isZh, onApplyPreset, showRecentChip]);

  /* -------------------------------- rows --------------------------------- */

  const rows = React.useMemo<PickerRow[]>(() => {
    if (category === 'Presets') {
      return [];
    }

    if (category === 'Recent') {
      const q = trimmedQuery.toLowerCase();
      return recentFoods
        .filter((item) => {
          if (q.length === 0) return true;
          const zh = (item.nameZh ?? '').toLowerCase();
          const en = (item.nameEn ?? '').toLowerCase();
          return zh.includes(q) || en.includes(q);
        })
        .map((item, index) => ({
          key: `recent-${item.foodId ?? item.id}-${index}`,
          id: item.foodId ?? item.id,
          nameEn: item.nameEn,
          nameZh: item.nameZh,
          serving: item.serving,
          calories: item.unitCalories,
          protein: item.unitProtein,
          carbs: item.unitCarbs,
          fat: item.unitFat,
          onPress: () => onAddRecentFood(item),
        }));
    }

    const activeCategory: FoodCategory | 'All' = category === 'All' ? 'All' : category;

    return searchFoods(query, activeCategory).map((food) => ({
      key: `catalog-${food.id}`,
      id: food.id,
      nameEn: food.nameEn,
      nameZh: food.nameZh,
      serving: food.serving,
      calories: food.calories,
      protein: food.protein,
      carbs: food.carbs,
      fat: food.fat,
      onPress: () => onAddCatalogFood(food),
    }));
  }, [category, query, trimmedQuery, recentFoods, onAddCatalogFood, onAddRecentFood]);

  /* ------------------------------ presets -------------------------------- */

  const customPresetCards = React.useMemo<PresetCardModel[]>(() => {
    if (category !== 'Presets' || !onApplyPreset) return [];

    const source = presets ?? [];
    return source
      .filter((preset) => matchesPresetQuery(trimmedQuery, [preset.name], preset.foodItems))
      .map((preset) => {
        const trimmedName = preset.name.trim();
        return {
          key: `preset-${preset.id}`,
          id: preset.id,
          title: trimmedName.length > 0 ? trimmedName : isZh ? '未命名套餐' : 'Untitled preset',
          items: preset.foodItems,
          deletable: true,
        };
      });
  }, [category, isZh, onApplyPreset, presets, trimmedQuery]);

  const starterPresetCards = React.useMemo<PresetCardModel[]>(() => {
    if (category !== 'Presets' || !onApplyPreset) return [];

    return STARTER_MEAL_PRESETS.filter((starter) =>
      matchesPresetQuery(trimmedQuery, [starter.nameZh, starter.nameEn], starter.foodItems),
    ).map((starter) => ({
      key: `starter-${starter.id}`,
      id: starter.id,
      title: isZh ? starter.nameZh : starter.nameEn,
      items: starter.foodItems,
      deletable: false,
    }));
  }, [category, isZh, onApplyPreset, trimmedQuery]);

  /* ------------------------------ handlers ------------------------------- */

  const handleRowPress = React.useCallback((row: PickerRow) => {
    triggerHapticSelection();
    row.onPress();
  }, []);

  const handleSelectCategory = React.useCallback((next: CategoryFilter) => {
    triggerHapticSelection();
    setCategory(next);
  }, []);

  const handleClearQuery = React.useCallback(() => {
    triggerHapticSelection();
    setQuery('');
  }, []);

  const handleToggleMode = React.useCallback(() => {
    triggerHapticSelection();
    setMode((prev) => (prev === 'custom' ? 'catalog' : 'custom'));
  }, []);

  const handleDone = React.useCallback(() => {
    triggerHapticSelection();
    onClose();
  }, [onClose]);

  const handleEmptyStateCreate = React.useCallback(() => {
    triggerHapticSelection();
    resetCustomForm();
    setCustomName(trimmedQuery);
    setMode('custom');
  }, [resetCustomForm, trimmedQuery]);

  const handleApplyPreset = React.useCallback(
    (items: NutritionFoodLogItem[]) => {
      if (!onApplyPreset) return;
      onApplyPreset(items);
      triggerHapticSuccess();
      setToast(isZh ? '已添加套餐' : 'Preset added');
    },
    [isZh, onApplyPreset],
  );

  const handleDeletePreset = React.useCallback(
    (presetId: string) => {
      if (!onDeletePreset) return;
      triggerHapticSelection();
      onDeletePreset(presetId);
    },
    [onDeletePreset],
  );

  /* --------------------------- custom form math -------------------------- */

  const proteinValue = React.useMemo(() => parseNumberInput(customProtein), [customProtein]);
  const carbsValue = React.useMemo(() => parseNumberInput(customCarbs), [customCarbs]);
  const fatValue = React.useMemo(() => parseNumberInput(customFat), [customFat]);
  const caloriesValue = React.useMemo(() => parseNumberInput(customCalories), [customCalories]);

  const estimatedCalories = React.useMemo(
    () => Math.round(proteinValue * 4 + carbsValue * 4 + fatValue * 9),
    [proteinValue, carbsValue, fatValue],
  );

  const hasMacroData = proteinValue > 0 || carbsValue > 0 || fatValue > 0 || caloriesValue > 0;
  const canSubmitCustom = customName.trim().length > 0 && hasMacroData;

  const customHint = React.useMemo(() => {
    if (customName.trim().length === 0) {
      return isZh ? '请先填写食物名称' : 'Enter a food name first';
    }
    if (!hasMacroData) {
      return isZh
        ? '请至少填写热量，或蛋白质 / 碳水 / 脂肪中的一项'
        : 'Add calories or at least one macro (protein, carbs or fat)';
    }
    return '';
  }, [customName, hasMacroData, isZh]);

  const caloriesPlaceholder =
    estimatedCalories > 0 ? `≈ ${estimatedCalories}` : isZh ? '选填' : 'Optional';

  const handleSubmitCustom = React.useCallback(() => {
    const name = customName.trim();
    if (name.length === 0 || !hasMacroData) return;

    const servingInput = customServing.trim();
    const item = createCustomFoodLogItem({
      name,
      serving: servingInput.length > 0 ? servingInput : isZh ? '1份' : '1 serving',
      calories: caloriesValue > 0 ? caloriesValue : undefined,
      protein: proteinValue,
      carbs: carbsValue,
      fat: fatValue,
      quantity: 1,
    });

    onCreateCustomFood(item);
    triggerHapticSuccess();
    resetCustomForm();
    setMode('catalog');
    setToast(isZh ? '已添加自定义食物' : 'Custom food added');
  }, [
    caloriesValue,
    carbsValue,
    customName,
    customServing,
    fatValue,
    hasMacroData,
    isZh,
    onCreateCustomFood,
    proteinValue,
    resetCustomForm,
  ]);

  /* ------------------------------ summaries ------------------------------ */

  const summaryText = React.useMemo(() => {
    if (selectedItems.length === 0) {
      return isZh
        ? '还没有选择食物，点选即可连续添加'
        : 'Nothing selected yet — tap foods to add them';
    }
    const parts = isZh
      ? [
          `已选 ${selectedItems.length} 项`,
          `${formatInt(totals.calories)} kcal`,
          `蛋白 ${totals.protein}g`,
        ]
      : [
          `${selectedItems.length} selected`,
          `${formatInt(totals.calories)} kcal`,
          `Protein ${totals.protein}g`,
        ];
    return parts.join(' · ');
  }, [isZh, selectedItems.length, totals]);

  const renderPresetCard = (card: PresetCardModel) => {
    const macroLine = buildPresetMacroLine(card.items);
    const foodPreview = buildPresetFoodPreview(card.items, isZh);
    const itemCount = card.items.length;
    const countLabel = isZh
      ? `${itemCount} 项`
      : `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
    const addLabel = isZh ? '+ 整套添加' : '+ Add all';
    const canDelete = card.deletable && Boolean(onDeletePreset);

    return (
      <View key={card.key} style={styles.presetCard}>
        <View style={styles.presetHeaderRow}>
          <Text style={styles.presetTitle} numberOfLines={2}>
            {card.title}
          </Text>
          <Text style={styles.presetCount} numberOfLines={1}>
            {countLabel}
          </Text>
        </View>

        <Text style={styles.presetMacros} numberOfLines={1}>
          {macroLine}
        </Text>

        <Text style={styles.presetFoods} numberOfLines={2}>
          {foodPreview}
        </Text>

        <View style={styles.presetActionsRow}>
          {canDelete ? (
            <Pressable
              onPress={() => handleDeletePreset(card.id)}
              style={({ pressed }) => [styles.presetDeleteButton, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={
                isZh ? `删除套餐 ${card.title}` : `Delete preset ${card.title}`
              }
            >
              <Text style={styles.presetDeleteText}>×</Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => handleApplyPreset(card.items)}
            style={({ pressed }) => [styles.presetAddButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`${addLabel}, ${card.title}, ${macroLine}`}
          >
            <Text style={styles.presetAddButtonText} numberOfLines={1}>
              {addLabel}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };

  /* -------------------------------- render ------------------------------- */

  const headerTitle =
    mode === 'custom'
      ? isZh
        ? '自定义食物'
        : 'Custom Food'
      : isZh
        ? '添加食物'
        : 'Add Food';

  const toggleLabel =
    mode === 'custom' ? (isZh ? '返回列表' : 'Back') : isZh ? '+ 自定义' : '+ Custom';

  const doneLabel = isZh ? '完成' : 'Done';

  return (
    <AnimatedSheet visible={visible} onClose={onClose} maxHeight="88%">
      {/* ------------------------------ header ------------------------------ */}
      <View style={styles.header}>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle} numberOfLines={2}>
            {headerTitle}
          </Text>
          {toast ? (
            <Text style={styles.toastText} numberOfLines={2}>
              {toast}
            </Text>
          ) : null}
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={handleToggleMode}
            style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
          >
            <Text style={styles.headerButtonText} numberOfLines={1}>
              {toggleLabel}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleDone}
            style={({ pressed }) => [
              styles.headerButton,
              styles.headerButtonPrimary,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={doneLabel}
          >
            <Text
              style={[styles.headerButtonText, styles.headerButtonTextPrimary]}
              numberOfLines={1}
            >
              {doneLabel}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* ------------------------------ catalog ----------------------------- */}
      {mode === 'catalog' ? (
        <>
          <View style={styles.searchRow}>
            <View style={styles.searchField}>
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={isZh ? '搜索食物…' : 'Search foods…'}
                placeholderTextColor={theme.textTertiary}
                style={styles.searchInput}
                returnKeyType="search"
                autoCorrect={false}
                autoCapitalize="none"
                selectionColor={theme.primary}
                accessibilityLabel={isZh ? '搜索食物' : 'Search foods'}
              />
              {query.length > 0 ? (
                <Pressable
                  onPress={handleClearQuery}
                  style={({ pressed }) => [styles.searchClear, pressed && styles.pressed]}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '清空搜索' : 'Clear search'}
                >
                  <Text style={styles.searchClearText}>×</Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={styles.chipScroll}
            contentContainerStyle={styles.chipRow}
          >
            {chips.map((chip) => {
              const selected = category === chip.key;
              return (
                <Pressable
                  key={String(chip.key)}
                  onPress={() => handleSelectCategory(chip.key)}
                  style={({ pressed }) => [
                    styles.chip,
                    selected && styles.chipSelected,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={chip.label}
                >
                  <Text
                    style={[styles.chipText, selected && styles.chipTextSelected]}
                    numberOfLines={1}
                  >
                    {chip.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <ScrollView
            style={[styles.listScroll, { maxHeight: listHeight }]}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            {category === 'Presets' ? (
              <>
                {customPresetCards.length > 0 ? (
                  <>
                    <Text style={styles.presetSectionTitle}>
                      {isZh ? '我的套餐' : 'My Presets'}
                    </Text>
                    {customPresetCards.map(renderPresetCard)}
                  </>
                ) : null}

                {customPresetCards.length > 0 && starterPresetCards.length > 0 ? (
                  <View style={styles.presetSectionSpacer} />
                ) : null}

                {starterPresetCards.length > 0 ? (
                  <>
                    <Text style={styles.presetSectionTitle}>
                      {isZh ? '推荐快捷套餐' : 'Quick Presets'}
                    </Text>
                    {starterPresetCards.map(renderPresetCard)}
                  </>
                ) : null}

                {customPresetCards.length === 0 && starterPresetCards.length === 0 ? (
                  <View style={styles.emptyCard}>
                    <Text style={styles.emptyTitle}>
                      {isZh ? '没有找到匹配的套餐' : 'No matching presets'}
                    </Text>
                    <Text style={styles.emptySubtitle}>
                      {isZh
                        ? '换个关键词试试，或在饮食页把常吃的组合保存成套餐。'
                        : 'Try another keyword, or save your usual combo as a preset from the nutrition tab.'}
                    </Text>
                  </View>
                ) : null}
              </>
            ) : rows.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>
                  {isZh ? '没有找到匹配的食物' : 'No matching foods'}
                </Text>
                <Text style={styles.emptySubtitle}>
                  {trimmedQuery.length > 0
                    ? isZh
                      ? `换个关键词试试，或者把「${trimmedQuery}」保存成自己的常用食物。`
                      : `Try another keyword, or save “${trimmedQuery}” as your own custom food.`
                    : isZh
                      ? '换个分类看看，或创建一条自定义食物。'
                      : 'Try another category, or create a custom food.'}
                </Text>
                <Pressable
                  onPress={handleEmptyStateCreate}
                  style={({ pressed }) => [styles.emptyButton, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? '创建自定义食物' : 'Create custom food'
                  }
                >
                  <Text style={styles.emptyButtonText}>
                    {trimmedQuery.length > 0
                      ? isZh
                        ? `创建自定义食物 “${trimmedQuery}”`
                        : `Create custom food “${trimmedQuery}”`
                      : isZh
                        ? '创建自定义食物'
                        : 'Create custom food'}
                  </Text>
                </Pressable>
              </View>
            ) : (
              rows.map((row, index) => {
                const primaryName = isZh
                  ? row.nameZh || row.nameEn
                  : row.nameEn || row.nameZh;
                const secondaryName = isZh
                  ? row.nameEn && row.nameEn !== primaryName
                    ? row.nameEn
                    : ''
                  : row.nameZh && row.nameZh !== primaryName
                    ? row.nameZh
                    : '';

                const subParts = [secondaryName, row.serving].filter(
                  (part) => part && part.trim().length > 0,
                );

                const selectedQuantity = getSelectedQuantity(row);
                const isSelected = selectedQuantity > 0;

                const macroLine = `${formatInt(row.calories)} kcal · P${formatMacro(
                  row.protein,
                )} · C${formatMacro(row.carbs)} · F${formatMacro(row.fat)}`;

                return (
                  <Pressable
                    key={row.key}
                    onPress={() => handleRowPress(row)}
                    style={({ pressed }) => [
                      styles.row,
                      index === rows.length - 1 && styles.rowLast,
                      pressed && styles.rowPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`${primaryName}, ${macroLine}${
                      isSelected ? `, ${isZh ? '已选' : 'selected'} ×${formatQuantity(selectedQuantity)}` : ''
                    }`}
                  >
                    <View style={styles.rowInfo}>
                      <Text style={styles.rowTitle} numberOfLines={2}>
                        {primaryName}
                      </Text>
                      {subParts.length > 0 ? (
                        <Text style={styles.rowSub} numberOfLines={2}>
                          {subParts.join(' · ')}
                        </Text>
                      ) : null}
                      <Text style={styles.rowMacros} numberOfLines={2}>
                        {macroLine}
                      </Text>
                    </View>

                    {isSelected ? (
                      <View style={[styles.badge, styles.badgeSelected]}>
                        <Text style={styles.badgeSelectedText} numberOfLines={1}>
                          ×{formatQuantity(selectedQuantity)}
                        </Text>
                      </View>
                    ) : (
                      <View style={[styles.badge, styles.badgeAdd]}>
                        <Text style={styles.badgeAddText} numberOfLines={1}>
                          +
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </>
      ) : (
        /* ------------------------------ custom ---------------------------- */
        <ScrollView
          style={[styles.formScroll, { maxHeight: formHeight }]}
          contentContainerStyle={styles.formContent}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
        >
          <TextField
            label={isZh ? '食物名称' : 'Food name'}
            value={customName}
            onChangeText={setCustomName}
            placeholder={isZh ? '例如：鸡胸肉沙拉' : 'e.g. Chicken salad'}
          />

          <TextField
            label={isZh ? '份量说明（选填）' : 'Serving (optional)'}
            value={customServing}
            onChangeText={setCustomServing}
            placeholder={isZh ? '1份' : '1 serving'}
          />

          <View style={styles.macroRow}>
            <View style={styles.macroCol}>
              <TextField
                label={isZh ? '蛋白质 (g)' : 'Protein (g)'}
                value={customProtein}
                onChangeText={setCustomProtein}
                placeholder="0"
                keyboardType="decimal-pad"
              />
            </View>
            <View style={styles.macroCol}>
              <TextField
                label={isZh ? '碳水 (g)' : 'Carbs (g)'}
                value={customCarbs}
                onChangeText={setCustomCarbs}
                placeholder="0"
                keyboardType="decimal-pad"
              />
            </View>
            <View style={styles.macroCol}>
              <TextField
                label={isZh ? '脂肪 (g)' : 'Fat (g)'}
                value={customFat}
                onChangeText={setCustomFat}
                placeholder="0"
                keyboardType="decimal-pad"
              />
            </View>
          </View>

          <TextField
            label={isZh ? '热量 (kcal，选填)' : 'Calories (kcal, optional)'}
            value={customCalories}
            onChangeText={setCustomCalories}
            placeholder={caloriesPlaceholder}
            keyboardType="decimal-pad"
          />

          {estimatedCalories > 0 ? (
            <Text style={styles.formEstimate} numberOfLines={2}>
              {isZh
                ? `按 4P + 4C + 9F 估算约 ${estimatedCalories} kcal`
                : `Estimated ≈ ${estimatedCalories} kcal (4P + 4C + 9F)`}
            </Text>
          ) : null}
        </ScrollView>
      )}

      {/* ------------------------------ footer ------------------------------ */}
      <View style={[styles.footer, { paddingBottom: footerBottomPad }]}>
        {mode === 'catalog' ? (
          <>
            <Text style={styles.summaryText} numberOfLines={2}>
              {summaryText}
            </Text>
            <Button title={isZh ? '完成添加' : 'Done'} onPress={handleDone} variant="primary" />
          </>
        ) : (
          <>
            <Button
              title={isZh ? '添加到今日饮食' : 'Add to today'}
              onPress={handleSubmitCustom}
              variant="primary"
              disabled={!canSubmitCustom}
            />
            {!canSubmitCustom && customHint.length > 0 ? (
              <Text style={styles.formHint} numberOfLines={2}>
                {customHint}
              </Text>
            ) : null}
          </>
        )}
      </View>
    </AnimatedSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* Styles                                                                     */
/* -------------------------------------------------------------------------- */

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    /* header ------------------------------------------------------------- */
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      paddingBottom: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
      gap: spacing.sm,
    },
    headerTitleWrap: {
      flex: 1,
      minWidth: 0,
    },
    headerTitle: {
      ...typography.title3,
      color: theme.textPrimary,
    },
    toastText: {
      ...typography.caption,
      color: theme.success,
      fontWeight: '700',
      marginTop: 2,
    },
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 0,
      gap: spacing.xs,
    },
    headerButton: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    headerButtonPrimary: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    headerButtonText: {
      ...typography.footnote,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    headerButtonTextPrimary: {
      color: theme.primaryText,
    },
    pressed: {
      opacity: 0.72,
      transform: [{ scale: 0.96 }],
    },

    /* search ------------------------------------------------------------- */
    searchRow: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
    },
    searchField: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      gap: spacing.sm,
    },
    searchInput: {
      flex: 1,
      minWidth: 0,
      ...typography.subhead,
      color: theme.textPrimary,
      paddingVertical: spacing.sm,
    },
    searchClear: {
      width: 28,
      height: 28,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfacePressed,
      flexShrink: 0,
    },
    searchClearText: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: '700',
      color: theme.textSecondary,
    },

    /* chips -------------------------------------------------------------- */
    chipScroll: {
      flexGrow: 0,
    },
    chipRow: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
      gap: spacing.sm,
      alignItems: 'center',
    },
    chip: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    chipSelected: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    chipText: {
      ...typography.footnote,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    chipTextSelected: {
      color: theme.primary,
    },

    /* list --------------------------------------------------------------- */
    listScroll: {
      flexGrow: 0,
    },
    listContent: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingVertical: spacing.md,
      minHeight: 60,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    rowLast: {
      borderBottomWidth: 0,
    },
    rowPressed: {
      backgroundColor: theme.surfacePressed,
      borderRadius: radius.md,
    },
    rowInfo: {
      flex: 1,
      minWidth: 0,
    },
    rowTitle: {
      ...typography.subhead,
      fontWeight: '700',
      color: theme.textPrimary,
    },
    rowSub: {
      ...typography.caption,
      color: theme.textTertiary,
      marginTop: 2,
    },
    rowMacros: {
      ...typography.caption,
      color: theme.textSecondary,
      marginTop: 3,
      fontVariant: ['tabular-nums'],
    },
    badge: {
      minWidth: 46,
      minHeight: 32,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    badgeAdd: {
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
    },
    badgeAddText: {
      ...typography.subhead,
      fontWeight: '800',
      color: theme.primary,
      lineHeight: 20,
    },
    badgeSelected: {
      backgroundColor: theme.primary,
    },
    badgeSelectedText: {
      ...typography.footnote,
      fontWeight: '800',
      color: theme.primaryText,
      fontVariant: ['tabular-nums'],
    },

    /* presets ------------------------------------------------------------ */
    presetSectionTitle: {
      ...typography.footnote,
      fontWeight: '800',
      color: theme.textSecondary,
      marginBottom: spacing.sm,
    },
    presetSectionSpacer: {
      height: spacing.md,
    },
    presetCard: {
      borderRadius: radius.lg,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      padding: spacing.md,
      marginBottom: spacing.sm,
      gap: spacing.xs,
    },
    presetHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    presetTitle: {
      flex: 1,
      minWidth: 0,
      ...typography.subhead,
      fontWeight: '700',
      color: theme.textPrimary,
    },
    presetCount: {
      ...typography.caption,
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    presetMacros: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    presetFoods: {
      ...typography.caption,
      color: theme.textTertiary,
    },
    presetActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: spacing.lg,
      marginTop: spacing.xs,
    },
    presetAddButton: {
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      flexShrink: 0,
    },
    presetAddButtonText: {
      ...typography.footnote,
      fontWeight: '800',
      color: theme.primary,
    },
    presetDeleteButton: {
      width: 44,
      height: 44,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      flexShrink: 0,
    },
    presetDeleteText: {
      fontSize: 18,
      lineHeight: 20,
      fontWeight: '700',
      color: theme.textSecondary,
    },

    /* empty state -------------------------------------------------------- */
    emptyCard: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: spacing.xxl,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.lg,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      gap: spacing.sm,
    },
    emptyTitle: {
      ...typography.headline,
      color: theme.textPrimary,
      textAlign: 'center',
    },
    emptySubtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      textAlign: 'center',
    },
    emptyButton: {
      marginTop: spacing.sm,
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      maxWidth: '100%',
    },
    emptyButtonText: {
      ...typography.subhead,
      fontWeight: '700',
      color: theme.primary,
      textAlign: 'center',
    },

    /* custom form -------------------------------------------------------- */
    formScroll: {
      flexGrow: 0,
    },
    formContent: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.lg,
      gap: spacing.md,
    },
    macroRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    macroCol: {
      flex: 1,
      minWidth: 0,
    },
    formEstimate: {
      ...typography.caption,
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    formHint: {
      ...typography.caption,
      color: theme.warning,
      textAlign: 'center',
    },

    /* footer ------------------------------------------------------------- */
    footer: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      backgroundColor: theme.surface,
      gap: spacing.sm,
    },
    summaryText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
  });

export default FoodPickerSheet;
