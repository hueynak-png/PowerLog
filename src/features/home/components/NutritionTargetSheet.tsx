import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AnimatedSheet, Button, NumberField } from '@/src/components/ui';
import type { Profile } from '@/src/domain/types';
import {
  calculateProteinPerKg,
  resolveFullMacroTargets,
  resolveNutritionTargets,
  type NutritionGoal,
} from '@/src/lib/nutrition';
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
  onSaveTargets: (targets: {
    proteinTargetGrams?: number;
    calorieTarget?: number;
  }) => Promise<void>;
  onClose: () => void;
}

type TargetMode = 'auto' | 'custom';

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

const PROTEIN_MIN = 40;
const PROTEIN_MAX = 400;
const CALORIE_MIN = 1000;
const CALORIE_MAX = 6000;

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

export function NutritionTargetSheet({
  visible,
  isZh,
  profile,
  latestBodyweightKg,
  onSaveTargets,
  onClose,
}: NutritionTargetSheetProps) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const bodyweight = isPositiveFinite(latestBodyweightKg) ? latestBodyweightKg : null;

  const profileProtein = profile?.proteinTargetGrams;
  const profileCalories = profile?.calorieTarget;

  const [mode, setMode] = useState<TargetMode>('auto');
  const [selectedGoal, setSelectedGoal] = useState<NutritionGoal | null>(null);
  const [proteinValue, setProteinValue] = useState<number | null>(null);
  const [calorieValue, setCalorieValue] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);

  // Initialize mode + values only on the closed -> open transition so mid-save refreshes never reset form/isSaving.
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!visible || wasVisible) return;

    const resolved = resolveNutritionTargets(profile, latestBodyweightKg);
    const hasCustomTargets =
      isPositiveFinite(profileProtein) || isPositiveFinite(profileCalories);

    setMode(hasCustomTargets ? 'custom' : 'auto');
    setSelectedGoal(null);
    setProteinValue(resolved.proteinTarget);
    setCalorieValue(resolved.calorieTarget);
    setError(null);
    setIsSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const autoTargets = useMemo(
    () => resolveNutritionTargets(null, latestBodyweightKg),
    [latestBodyweightKg],
  );

  const autoDescription = useMemo(() => {
    if (bodyweight !== null) {
      return isZh
        ? `基于当前体重 ${bodyweight} kg 推荐：蛋白 ${autoTargets.proteinTarget}g (2.0g/kg) · 热量 ${autoTargets.calorieTarget} kcal`
        : `Based on current bodyweight ${bodyweight} kg: protein ${autoTargets.proteinTarget}g (2.0g/kg) · calories ${autoTargets.calorieTarget} kcal`;
    }
    return isZh
      ? '未记录体重时默认：蛋白 150g · 热量 2,400 kcal（记录体重后自动适配）'
      : 'Default without a logged bodyweight: protein 150g · 2,400 kcal (adapts automatically once bodyweight is logged)';
  }, [autoTargets.calorieTarget, autoTargets.proteinTarget, bodyweight, isZh]);

  const customProteinPerKg = useMemo(
    () => calculateProteinPerKg(proteinValue ?? 0, bodyweight),
    [proteinValue, bodyweight],
  );

  const macroPreview = useMemo(() => {
    if (mode === 'auto') {
      return resolveFullMacroTargets(null, latestBodyweightKg);
    }
    const activeProtein = isPositiveFinite(proteinValue)
      ? proteinValue
      : autoTargets.proteinTarget;
    const activeCalories = isPositiveFinite(calorieValue)
      ? calorieValue
      : autoTargets.calorieTarget;
    return resolveFullMacroTargets(
      { proteinTargetGrams: activeProtein, calorieTarget: activeCalories },
      latestBodyweightKg,
      selectedGoal ?? undefined,
    );
  }, [
    autoTargets.calorieTarget,
    autoTargets.proteinTarget,
    calorieValue,
    latestBodyweightKg,
    mode,
    proteinValue,
    selectedGoal,
  ]);

  const handleSelectMode = useCallback(
    (next: TargetMode) => {
      if (next === mode) return;
      triggerHapticSelection();
      setMode(next);
      if (next === 'auto') {
        setSelectedGoal(null);
      }
      setError(null);
    },
    [mode],
  );

  const handleSelectGoal = useCallback(
    (goal: NutritionGoal) => {
      triggerHapticSelection();
      const targets = resolveFullMacroTargets(null, latestBodyweightKg, goal);
      setSelectedGoal(goal);
      setMode('custom');
      setProteinValue(targets.proteinTarget);
      setCalorieValue(targets.calorieTarget);
      setError(null);
    },
    [latestBodyweightKg],
  );

  const handleSave = useCallback(async () => {
    if (isSaving) return;

    let payload: { proteinTargetGrams?: number; calorieTarget?: number };

    if (mode === 'auto') {
      payload = { proteinTargetGrams: undefined, calorieTarget: undefined };
    } else {
      const protein = normalizeTargetValue(proteinValue, PROTEIN_MIN, PROTEIN_MAX);
      const calories = normalizeTargetValue(calorieValue, CALORIE_MIN, CALORIE_MAX);

      if (protein === null || calories === null) {
        triggerHapticWarning();
        setError(
          isZh
            ? `请填写有效目标：蛋白 ${PROTEIN_MIN}–${PROTEIN_MAX}g，热量 ${CALORIE_MIN}–${CALORIE_MAX} kcal。`
            : `Enter valid targets: protein ${PROTEIN_MIN}–${PROTEIN_MAX}g, calories ${CALORIE_MIN}–${CALORIE_MAX} kcal.`,
        );
        return;
      }

      payload = { proteinTargetGrams: protein, calorieTarget: calories };
    }

    setIsSaving(true);
    setError(null);
    try {
      await onSaveTargets(payload);
      triggerHapticSuccess();
      onClose();
    } catch {
      triggerHapticWarning();
      setError(
        isZh
          ? '保存失败，请稍后重试。'
          : 'Failed to save your targets. Please try again.',
      );
    } finally {
      setIsSaving(false);
    }
  }, [
    calorieValue,
    isSaving,
    isZh,
    mode,
    onClose,
    onSaveTargets,
    proteinValue,
  ]);

  const segments: { key: TargetMode; label: string }[] = [
    { key: 'auto', label: isZh ? '自动推荐' : 'Auto' },
    { key: 'custom', label: isZh ? '自定义目标' : 'Custom' },
  ];

  const bottomPadding = Math.max(insets.bottom, spacing.lg) + spacing.md;

  return (
    <AnimatedSheet visible={visible} onClose={onClose} maxHeight="78%">
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPadding }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {isZh ? '营养目标' : 'Nutrition Targets'}
          </Text>
          <Text style={styles.subtitle}>
            {isZh
              ? '选择自动推荐或手动设定每日的蛋白与热量目标。'
              : 'Choose auto recommendations or set your own daily protein and calorie targets.'}
          </Text>
        </View>

        <View style={styles.segmentRow} accessibilityRole="tablist">
          {segments.map((segment) => {
            const selected = mode === segment.key;
            return (
              <Pressable
                key={segment.key}
                onPress={() => handleSelectMode(segment.key)}
                style={({ pressed }) => [
                  styles.segment,
                  selected && styles.segmentSelected,
                  pressed && styles.segmentPressed,
                ]}
                accessibilityRole="tab"
                accessibilityLabel={segment.label}
                accessibilityState={{ selected }}
                testID={`nutrition-target-mode-${segment.key}`}
              >
                <Text
                  style={[
                    styles.segmentText,
                    selected && styles.segmentTextSelected,
                  ]}
                >
                  {segment.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.goalRow}>
          {GOAL_OPTIONS.map((option) => {
            const active = selectedGoal === option.key && mode === 'custom';
            const label = t(option.i18nKey, {
              defaultValue: isZh ? option.zhFallback : option.enFallback,
            });
            return (
              <Pressable
                key={option.key}
                onPress={() => handleSelectGoal(option.key)}
                style={({ pressed }) => [
                  styles.goalPill,
                  active && styles.goalPillActive,
                  pressed && styles.segmentPressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active }}
                testID={`nutrition-goal-${option.key}`}
              >
                <Text
                  style={[
                    styles.goalPillText,
                    active && styles.goalPillTextActive,
                  ]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {mode === 'auto' ? (
          <View
            style={styles.infoCard}
            accessible
            accessibilityRole="summary"
            accessibilityLabel={autoDescription}
          >
            <Text style={styles.infoTitle}>
              {isZh ? '自动推荐说明' : 'How auto targets work'}
            </Text>
            <Text style={styles.infoBody}>{autoDescription}</Text>
          </View>
        ) : (
          <View style={styles.customSection}>
            <NumberField
              label={isZh ? '每日蛋白目标' : 'Daily protein target'}
              value={proteinValue}
              onChangeValue={(next) => {
                setSelectedGoal(null);
                setProteinValue(next);
              }}
              step={5}
              min={PROTEIN_MIN}
              max={PROTEIN_MAX}
              unit="g"
              testID="nutrition-protein-target"
            />
            {customProteinPerKg !== null && (
              <Text style={styles.perKgHint} accessibilityLabel={
                isZh
                  ? `约 ${customProteinPerKg} g/kg 体重`
                  : `About ${customProteinPerKg} g/kg bodyweight`
              }>
                {isZh
                  ? `约 ${customProteinPerKg} g/kg 体重`
                  : `≈ ${customProteinPerKg} g/kg bodyweight`}
              </Text>
            )}
            <NumberField
              label={isZh ? '每日热量目标' : 'Daily calorie target'}
              value={calorieValue}
              onChangeValue={(next) => {
                setSelectedGoal(null);
                setCalorieValue(next);
              }}
              step={50}
              min={CALORIE_MIN}
              max={CALORIE_MAX}
              unit="kcal"
              testID="nutrition-calorie-target"
            />
          </View>
        )}

        <View style={styles.macroPreviewCard}>
          <View style={styles.macroPreviewItem}>
            <Text style={styles.macroPreviewLabel} numberOfLines={1}>
              {t('nutrition.fatFloorLabel', {
                defaultValue: isZh ? '脂肪生理底线' : 'Fat Floor',
              })}
            </Text>
            <Text style={styles.macroPreviewValue}>
              {`≥ ${macroPreview.fatFloorGrams}g`}
            </Text>
          </View>
          <View style={styles.macroPreviewDivider} />
          <View style={styles.macroPreviewItem}>
            <Text style={styles.macroPreviewLabel} numberOfLines={1}>
              {t('nutrition.carbTargetLabel', {
                defaultValue: isZh ? '建议训练碳水' : 'Training Carbs',
              })}
            </Text>
            <Text style={styles.macroPreviewValue}>
              {`${macroPreview.carbTargetGrams}g`}
            </Text>
          </View>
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

const createStyles = (colors: ColorPalette) =>
  StyleSheet.create({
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
    title: {
      ...typography.title2,
      color: colors.textPrimary,
    },
    subtitle: {
      ...typography.footnote,
      color: colors.textSecondary,
      marginTop: spacing.xs,
    },
    segmentRow: {
      flexDirection: 'row',
      backgroundColor: colors.surfaceMuted,
      borderRadius: radius.md,
      padding: 4,
      borderWidth: 1,
      borderColor: colors.borderLight,
      marginBottom: spacing.lg,
    },
    segment: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    segmentSelected: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
    segmentPressed: {
      opacity: 0.72,
    },
    segmentText: {
      ...typography.subhead,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    segmentTextSelected: {
      color: colors.textPrimary,
    },
    infoCard: {
      backgroundColor: colors.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.borderLight,
      padding: spacing.lg,
      marginBottom: spacing.lg,
    },
    infoTitle: {
      ...typography.overline,
      color: colors.textTertiary,
      marginBottom: spacing.sm,
    },
    infoBody: {
      ...typography.subhead,
      color: colors.textPrimary,
    },
    customSection: {
      marginBottom: spacing.xs,
    },
    perKgHint: {
      ...typography.footnote,
      color: colors.primary,
      marginTop: -spacing.sm,
      marginBottom: spacing.lg,
      fontVariant: ['tabular-nums'],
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
    goalRow: {
      flexDirection: 'row',
      gap: spacing.xs + 2,
      marginBottom: spacing.md,
    },
    goalPill: {
      flex: 1,
      minHeight: 34,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.borderLight,
      backgroundColor: colors.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.xs,
    },
    goalPillActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryBorder,
    },
    goalPillText: {
      ...typography.caption,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    goalPillTextActive: {
      color: colors.primary,
    },
    macroPreviewCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surfaceSecondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      marginBottom: spacing.lg,
    },
    macroPreviewItem: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    macroPreviewDivider: {
      width: StyleSheet.hairlineWidth,
      height: 28,
      backgroundColor: colors.divider,
      marginHorizontal: spacing.md,
    },
    macroPreviewLabel: {
      ...typography.caption,
      color: colors.textSecondary,
      fontWeight: '600',
    },
    macroPreviewValue: {
      ...typography.subhead,
      color: colors.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
  });
