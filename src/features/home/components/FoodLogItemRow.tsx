import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import type { NutritionFoodLogItem } from '@/src/domain/types';
import { triggerHapticSelection, triggerHapticSuccess } from '@/src/lib/haptics';
import {
  applyFoodItemMacroEdit,
  clampFoodQuantity,
  gramAmountFromQuantity,
  parseServingBaseUnit,
  quantityFromGramAmount,
} from '@/src/lib/nutrition';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

const GRAM_QUICK_VALUES: readonly number[] = [100, 150, 200, 250];
const ML_QUICK_VALUES: readonly number[] = [150, 250, 350, 500];
const SERVING_QUICK_VALUES: readonly number[] = [0.5, 1, 2, 3, 4];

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
  const parsed = Number.parseFloat(trimmed.replace(',', '.'));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export interface FoodLogItemRowProps {
  item: NutritionFoodLogItem;
  isZh: boolean;
  isFirst: boolean;
  isEditing: boolean;
  onToggleEdit: (itemId: string) => void;
  onAdjustQuantity: (itemId: string, direction: 1 | -1) => void;
  onCommitQuantity: (item: NutritionFoodLogItem, nextQuantity: number) => void;
  onCommitMacroEdit: (item: NutritionFoodLogItem, updatedItem: NutritionFoodLogItem) => void;
  onRemoveFood: (itemId: string) => void;
}

export const FoodLogItemRow = React.memo(function FoodLogItemRow({
  item,
  isZh,
  isFirst,
  isEditing,
  onToggleEdit,
  onAdjustQuantity,
  onCommitQuantity,
  onCommitMacroEdit,
  onRemoveFood,
}: FoodLogItemRowProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [editAmount, setEditAmount] = useState('');
  const [showMacroEditor, setShowMacroEditor] = useState(false);
  const [editProtein, setEditProtein] = useState('');
  const [editCarbs, setEditCarbs] = useState('');
  const [editFat, setEditFat] = useState('');
  const [editCalories, setEditCalories] = useState('');
  const [macroCaloriesManual, setMacroCaloriesManual] = useState(false);

  const prevEditingRef = useRef(false);

  const populateMacroDraft = useCallback((target: NutritionFoodLogItem) => {
    setEditProtein(formatMacro(target.unitProtein * target.quantity));
    setEditCarbs(formatMacro(target.unitCarbs * target.quantity));
    setEditFat(formatMacro(target.unitFat * target.quantity));
    setEditCalories(String(Math.round(target.unitCalories * target.quantity)));
    setMacroCaloriesManual(false);
  }, []);

  useEffect(() => {
    const wasEditing = prevEditingRef.current;
    prevEditingRef.current = isEditing;
    if (isEditing && !wasEditing) {
      const base = parseServingBaseUnit(item.serving);
      setEditAmount(
        base
          ? String(gramAmountFromQuantity(item.quantity, base.amount))
          : formatQuantity(item.quantity),
      );
      populateMacroDraft(item);
      setShowMacroEditor(false);
    } else if (!isEditing && wasEditing) {
      setShowMacroEditor(false);
    }
  }, [isEditing, item, populateMacroDraft]);

  const displayName = isZh ? item.nameZh || item.nameEn : item.nameEn || item.nameZh;
  const calories = Math.round(item.unitCalories * item.quantity);
  const protein = formatMacro(item.unitProtein * item.quantity);
  const carbs = formatMacro(item.unitCarbs * item.quantity);
  const fat = formatMacro(item.unitFat * item.quantity);

  const baseUnit = parseServingBaseUnit(item.serving);
  const quantityPillLabel = baseUnit
    ? `${gramAmountFromQuantity(item.quantity, baseUnit.amount)}${baseUnit.unit}`
    : `×${formatQuantity(item.quantity)}`;
  const quickValues = baseUnit
    ? baseUnit.unit === 'ml'
      ? ML_QUICK_VALUES
      : GRAM_QUICK_VALUES
    : SERVING_QUICK_VALUES;
  const unitSuffix = baseUnit ? baseUnit.unit : isZh ? '份' : '×';

  const handleCommitRawQuantity = useCallback(
    (rawValue: number | string) => {
      const value = typeof rawValue === 'number' ? rawValue : parseNumericInput(rawValue);
      if (!Number.isFinite(value) || value <= 0) return;
      const nextQuantity = baseUnit
        ? quantityFromGramAmount(value, baseUnit.amount)
        : clampFoodQuantity(value, 0.1, 20);
      if (!Number.isFinite(nextQuantity) || nextQuantity <= 0) return;
      triggerHapticSelection();
      onCommitQuantity(item, nextQuantity);
    },
    [baseUnit, item, onCommitQuantity],
  );

  const handleToggleMacro = useCallback(() => {
    triggerHapticSelection();
    setShowMacroEditor((prev) => {
      if (!prev) populateMacroDraft(item);
      return !prev;
    });
  }, [item, populateMacroDraft]);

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

  const handleApplyMacroEdit = useCallback(() => {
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

    const updated = applyFoodItemMacroEdit(item, {
      totalProtein,
      totalCarbs,
      totalFat,
      totalCalories,
    });
    triggerHapticSuccess();
    onCommitMacroEdit(item, updated);
  }, [editCalories, editCarbs, editFat, editProtein, item, macroCaloriesManual, onCommitMacroEdit]);

  return (
    <View style={[styles.row, !isFirst && styles.rowDivided]}>
      <View style={styles.topRow}>
        <Text style={styles.foodName} numberOfLines={1}>
          {displayName}
        </Text>

        {item.isCustom ? (
          <View style={styles.customBadge}>
            <Text style={styles.customBadgeText} numberOfLines={1}>
              {isZh ? '自定义' : 'Custom'}
            </Text>
          </View>
        ) : null}

        <Text style={styles.foodCalories} numberOfLines={1}>
          {calories} kcal
        </Text>
      </View>

      <Text style={styles.foodMeta}>
        {item.serving} · P{protein} C{carbs} F{fat}
      </Text>

      <View style={styles.bottomRow}>
        <View style={styles.stepper}>
          <Pressable
            onPress={() => onAdjustQuantity(item.id, -1)}
            style={({ pressed }) => [styles.stepperButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={
              isZh ? `减少 ${displayName} 份量` : `Decrease ${displayName} quantity`
            }
          >
            <Text style={styles.stepperButtonText}>−</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerHapticSelection();
              onToggleEdit(item.id);
            }}
            style={({ pressed }) => [
              styles.stepperQtyEditable,
              isEditing && styles.stepperQtyActive,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityState={{ expanded: isEditing }}
            accessibilityLabel={
              isZh
                ? `${displayName} 份量 ${quantityPillLabel}，点击编辑`
                : `${displayName} quantity ${quantityPillLabel}, tap to edit`
            }
          >
            <Text style={styles.stepperQtyText} numberOfLines={1}>
              {quantityPillLabel}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => onAdjustQuantity(item.id, 1)}
            style={({ pressed }) => [styles.stepperButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={
              isZh ? `增加 ${displayName} 份量` : `Increase ${displayName} quantity`
            }
          >
            <Text style={styles.stepperButtonText}>+</Text>
          </Pressable>

          <Pressable
            onPress={() => onRemoveFood(item.id)}
            style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isZh ? `移除 ${displayName}` : `Remove ${displayName}`}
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
              onSubmitEditing={() => handleCommitRawQuantity(editAmount)}
              accessibilityLabel={isZh ? '输入新的份量' : 'Enter new quantity'}
            />
            <Text style={styles.qtyEditorUnit} numberOfLines={1}>
              {unitSuffix}
            </Text>
            <Pressable
              onPress={() => handleCommitRawQuantity(editAmount)}
              style={({ pressed }) => [styles.qtyEditorConfirm, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '确定份量' : 'Confirm quantity'}
            >
              <Text style={styles.qtyEditorConfirmText} numberOfLines={1}>
                {isZh ? '确定' : 'OK'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.qtyQuickRow}>
            {quickValues.map((value) => (
              <Pressable
                key={`quick-${value}`}
                onPress={() => handleCommitRawQuantity(value)}
                style={({ pressed }) => [styles.qtyQuickButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={
                  baseUnit
                    ? `${value}${baseUnit.unit}`
                    : isZh
                      ? `${value} 份`
                      : `${value} servings`
                }
              >
                <Text style={styles.qtyQuickButtonText} numberOfLines={1}>
                  {baseUnit ? `${value}${baseUnit.unit}` : `×${value}`}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            testID={`macro-editor-toggle-${item.id}`}
            onPress={handleToggleMacro}
            style={({ pressed }) => [styles.macroDisclosureRow, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ expanded: showMacroEditor }}
            accessibilityLabel={
              isZh ? `微调 ${displayName} 营养素` : `Fine-tune macros for ${displayName}`
            }
          >
            <Text style={styles.macroDisclosureLabel} numberOfLines={1}>
              {isZh ? '微调营养素' : 'Fine-tune macros'}
            </Text>
            <View style={styles.macroDisclosureRight}>
              {!showMacroEditor ? (
                <Text style={styles.macroDisclosureHint} numberOfLines={1}>
                  {isZh ? '蛋白 · 碳水 · 脂肪' : 'P · C · F'}
                </Text>
              ) : null}
              <View style={[styles.arrowWrap, showMacroEditor && styles.arrowExpanded]}>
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
                  <Text style={styles.macroInputLabel} numberOfLines={1}>
                    {isZh ? '蛋白质 (g)' : 'Protein (g)'}
                  </Text>
                  <TextInput
                    testID={`macro-protein-input-${item.id}`}
                    value={editProtein}
                    onChangeText={(val) => handleMacroFieldChange('protein', val)}
                    keyboardType="decimal-pad"
                    style={styles.macroInput}
                    placeholder="0"
                    placeholderTextColor={theme.textTertiary}
                    returnKeyType="done"
                    onSubmitEditing={handleApplyMacroEdit}
                    accessibilityLabel={isZh ? '蛋白质克数' : 'Protein grams'}
                  />
                </View>

                <View style={styles.macroInputCol}>
                  <Text style={styles.macroInputLabel} numberOfLines={1}>
                    {isZh ? '碳水 (g)' : 'Carbs (g)'}
                  </Text>
                  <TextInput
                    testID={`macro-carbs-input-${item.id}`}
                    value={editCarbs}
                    onChangeText={(val) => handleMacroFieldChange('carbs', val)}
                    keyboardType="decimal-pad"
                    style={styles.macroInput}
                    placeholder="0"
                    placeholderTextColor={theme.textTertiary}
                    returnKeyType="done"
                    onSubmitEditing={handleApplyMacroEdit}
                    accessibilityLabel={isZh ? '碳水克数' : 'Carbs grams'}
                  />
                </View>

                <View style={styles.macroInputCol}>
                  <Text style={styles.macroInputLabel} numberOfLines={1}>
                    {isZh ? '脂肪 (g)' : 'Fat (g)'}
                  </Text>
                  <TextInput
                    testID={`macro-fat-input-${item.id}`}
                    value={editFat}
                    onChangeText={(val) => handleMacroFieldChange('fat', val)}
                    keyboardType="decimal-pad"
                    style={styles.macroInput}
                    placeholder="0"
                    placeholderTextColor={theme.textTertiary}
                    returnKeyType="done"
                    onSubmitEditing={handleApplyMacroEdit}
                    accessibilityLabel={isZh ? '脂肪克数' : 'Fat grams'}
                  />
                </View>
              </View>

              <View style={styles.macroCalorieRow}>
                <View style={styles.macroCalorieInputWrap}>
                  <Text style={styles.macroInputLabel} numberOfLines={1}>
                    {isZh ? '热量' : 'Calories'}
                  </Text>
                  <TextInput
                    testID={`macro-calories-input-${item.id}`}
                    value={editCalories}
                    onChangeText={(text) => {
                      setEditCalories(text);
                      setMacroCaloriesManual(true);
                    }}
                    keyboardType="decimal-pad"
                    style={styles.macroCalorieInput}
                    placeholder="0"
                    placeholderTextColor={theme.textTertiary}
                    returnKeyType="done"
                    onSubmitEditing={handleApplyMacroEdit}
                    accessibilityLabel={isZh ? '热量千卡' : 'Calories kcal'}
                  />
                  <Text style={styles.qtyEditorUnit} numberOfLines={1}>
                    {macroCaloriesManual
                      ? 'kcal'
                      : isZh
                        ? 'kcal · 自动'
                        : 'kcal · auto'}
                  </Text>
                </View>

                <Pressable
                  testID={`macro-editor-apply-${item.id}`}
                  onPress={handleApplyMacroEdit}
                  style={({ pressed }) => [styles.qtyEditorConfirm, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '应用营养素微调' : 'Apply macro adjustment'}
                >
                  <Text style={styles.qtyEditorConfirmText} numberOfLines={1}>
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
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    row: { paddingHorizontal: spacing.md, paddingVertical: spacing.md, gap: spacing.xs },
    rowDivided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.divider },
    topRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    foodName: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    customBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      flexShrink: 0,
    },
    customBadgeText: { fontSize: 11, lineHeight: 14, fontWeight: '500', color: theme.textSecondary },
    foodCalories: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.textSecondary,
      flexShrink: 0,
      fontVariant: ['tabular-nums'],
    },
    foodMeta: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    bottomRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      marginTop: spacing.xs,
    },
    stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 0 },
    stepperButton: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    stepperButtonText: { fontSize: 18, lineHeight: 20, fontWeight: '600', color: theme.textPrimary },
    stepperQtyEditable: {
      minWidth: 60,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepperQtyActive: { borderColor: theme.primaryBorder, backgroundColor: theme.primarySoft },
    stepperQtyText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    removeButton: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.dangerBorder,
    },
    removeButtonText: { fontSize: 18, lineHeight: 20, fontWeight: '600', color: theme.danger },
    qtyEditor: {
      marginTop: spacing.sm,
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      gap: spacing.sm,
    },
    qtyEditorRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    qtyEditorInput: {
      minWidth: 88,
      minHeight: 44,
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
    qtyEditorUnit: { ...typography.caption, fontWeight: '500', color: theme.textSecondary, flexShrink: 0 },
    qtyEditorConfirm: {
      marginLeft: 'auto',
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    qtyEditorConfirmText: { ...typography.footnote, fontWeight: '600', color: theme.primaryText },
    qtyQuickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    qtyQuickButton: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    qtyQuickButtonText: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroDisclosureRow: {
      marginTop: spacing.xs,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    macroDisclosureLabel: { ...typography.footnote, fontWeight: '500', color: theme.textSecondary },
    macroDisclosureRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    macroDisclosureHint: { ...typography.caption, fontWeight: '400', color: theme.textTertiary },
    arrowWrap: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
    arrowExpanded: { transform: [{ rotate: '180deg' }] },
    macroEditorBody: { gap: spacing.sm, paddingTop: spacing.xs },
    macroInputGrid: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
    macroInputCol: { flex: 1, minWidth: 0, gap: spacing.xs },
    macroInputLabel: { ...typography.caption, fontWeight: '500', color: theme.textSecondary },
    macroInput: {
      minHeight: 44,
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
      width: 80,
      minHeight: 44,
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
    pressed: { opacity: 0.72 },
  });
