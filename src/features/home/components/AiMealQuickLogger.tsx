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
import Svg, { Circle, Path } from 'react-native-svg';

import type { NutritionFoodLogItem } from '@/src/domain/types';
import { triggerHapticSelection, triggerHapticSuccess } from '@/src/lib/haptics';
import {
  compressWebImageFile,
  ImageCompressionError,
  type CompressedImageResult,
} from '@/src/lib/imageCompression';
import { applyAiMealParseResult } from '@/src/lib/nutrition';
import { isAIConfigured, requestNutritionParse } from '@/src/services/aiService';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

const formatMacro = (value: number): string => {
  const safe = Number.isFinite(value) ? value : 0;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

const formatSignedDelta = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${formatted}` : formatted;
};

const buildAiUndoSummary = (
  params: {
    addedCount: number;
    updatedCount: number;
    removedCount: number;
    deltaCalories: number;
    deltaProtein: number;
    deltaFat: number;
    fromPhoto: boolean;
  },
  isZh: boolean,
): string => {
  if (params.updatedCount === 0 && params.removedCount === 0) {
    if (params.fromPhoto) {
      return isZh
        ? `识图添加 ${params.addedCount} 项（+${params.deltaCalories} kcal · +${formatMacro(params.deltaProtein)}g 蛋白）`
        : `Photo added ${params.addedCount} item${params.addedCount === 1 ? '' : 's'} (+${params.deltaCalories} kcal · +${formatMacro(params.deltaProtein)}g protein)`;
    }
    return isZh
      ? `AI 已添加 ${params.addedCount} 项（+${params.deltaCalories} kcal · +${formatMacro(params.deltaProtein)}g 蛋白）`
      : `AI added ${params.addedCount} item${params.addedCount === 1 ? '' : 's'} (+${params.deltaCalories} kcal · +${formatMacro(params.deltaProtein)}g protein)`;
  }

  const parts: string[] = [];
  if (params.updatedCount > 0) {
    parts.push(isZh ? `调整 ${params.updatedCount} 项` : `updated ${params.updatedCount}`);
  }
  if (params.removedCount > 0) {
    parts.push(isZh ? `移除 ${params.removedCount} 项` : `removed ${params.removedCount}`);
  }
  if (params.addedCount > 0) {
    parts.push(isZh ? `添加 ${params.addedCount} 项` : `added ${params.addedCount}`);
  }
  const actionSummary = parts.join(isZh ? '、' : ', ');
  const macroDetail =
    params.deltaFat !== 0
      ? isZh
        ? ` · 脂肪 ${formatSignedDelta(params.deltaFat)}g`
        : ` · Fat ${formatSignedDelta(params.deltaFat)}g`
      : params.deltaProtein !== 0
        ? isZh
          ? ` · 蛋白 ${formatSignedDelta(params.deltaProtein)}g`
          : ` · Protein ${formatSignedDelta(params.deltaProtein)}g`
        : '';

  return isZh
    ? `AI 已${actionSummary}（${formatSignedDelta(params.deltaCalories)} kcal${macroDetail}）`
    : `AI ${actionSummary} (${formatSignedDelta(params.deltaCalories)} kcal${macroDetail})`;
};

export interface AiMealQuickLoggerProps {
  isZh: boolean;
  todayDate: string;
  foodItems: readonly NutritionFoodLogItem[];
  latestBodyweightKg?: number | null;
  proteinTarget: number;
  calorieTarget: number;
  onApplyParsedMeal: (
    nextItems: NutritionFoodLogItem[],
    suggestedTags: string[],
    summary: string,
  ) => void;
}

export const AiMealQuickLogger = React.memo(function AiMealQuickLogger({
  isZh,
  todayDate,
  foodItems,
  latestBodyweightKg,
  proteinTarget,
  calorieTarget,
  onApplyParsedMeal,
}: AiMealQuickLoggerProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [mealInput, setMealInput] = useState('');
  const [isParsingMeal, setIsParsingMeal] = useState(false);
  const [mealParseError, setMealParseError] = useState<string | null>(null);
  const [attachedPhoto, setAttachedPhoto] = useState<CompressedImageResult | null>(null);
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);

  const isMountedRef = useRef(true);
  const todayDateRef = useRef(todayDate);
  const foodItemsRef = useRef(foodItems);
  foodItemsRef.current = foodItems;
  const isParsingMealRef = useRef(false);
  const parseRequestSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (todayDateRef.current !== todayDate) {
      todayDateRef.current = todayDate;
      setAttachedPhoto(null);
      setMealParseError(null);
    }
  }, [todayDate]);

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
      if (input) input.value = '';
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
                isZh ? '读取照片失败，请重试。' : 'Failed to read the photo — please try again.',
              );
          }
        } else {
          setMealParseError(
            isZh ? '读取照片失败，请重试。' : 'Failed to read the photo — please try again.',
          );
        }
      } finally {
        if (isMountedRef.current) setIsCompressingPhoto(false);
      }
    },
    [isZh],
  );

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
        proteinTarget,
        calorieTarget,
        ...(existingItemsPayload ? { existingItems: existingItemsPayload } : {}),
      });

      if (
        !isMountedRef.current ||
        parseRequestSeqRef.current !== seq ||
        todayDateRef.current !== capturedDate
      ) {
        return;
      }

      const applied = applyAiMealParseResult(foodItemsRef.current, {
        items: response?.data?.items,
        updates: response?.data?.updates,
        removeIds: response?.data?.removeIds,
      });

      if (applied.addedCount === 0 && applied.updatedCount === 0 && applied.removedCount === 0) {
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

      const suggestedRaw = response?.data?.suggestedTags;
      const suggested = Array.isArray(suggestedRaw)
        ? suggestedRaw.filter((tag): tag is string => typeof tag === 'string')
        : [];

      const summary = buildAiUndoSummary(
        {
          addedCount: applied.addedCount,
          updatedCount: applied.updatedCount,
          removedCount: applied.removedCount,
          deltaCalories: applied.deltaCalories,
          deltaProtein: applied.deltaProtein,
          deltaFat: applied.deltaFat,
          fromPhoto: Boolean(photoSnapshot),
        },
        isZh,
      );

      onApplyParsedMeal(applied.nextItems, suggested, summary);
      setMealInput('');
      setAttachedPhoto(null);
      setMealParseError(null);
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
      if (isMountedRef.current) setIsParsingMeal(false);
    }
  }, [
    attachedPhoto,
    calorieTarget,
    isCompressingPhoto,
    isParsingMeal,
    isZh,
    latestBodyweightKg,
    mealInput,
    onApplyParsedMeal,
    proteinTarget,
  ]);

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

  return (
    <View style={styles.section}>
      <Text style={styles.title} numberOfLines={1}>
        {isZh ? 'AI 一句话记饮食' : 'AI Quick Log'}
      </Text>

      <View style={styles.row}>
        {Platform.OS === 'web' ? (
          <Pressable
            testID="ai-meal-photo-button"
            onPress={handleOpenPhotoPicker}
            disabled={isCompressingPhoto || isParsingMeal}
            style={({ pressed }) => [styles.photoButton, pressed && styles.pressed]}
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
              <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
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
          onChangeText={(text) => {
            setMealInput(text);
            setMealParseError(null);
          }}
          placeholder={mealPlaceholder}
          placeholderTextColor={theme.textTertiary}
          style={styles.input}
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
            styles.parseButton,
            parseButtonDisabled && styles.parseButtonDisabled,
            pressed && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={isZh ? 'AI 解析' : 'AI Parse'}
        >
          {isParsingMeal ? <ActivityIndicator size="small" color={theme.primary} /> : null}
          <Text style={styles.parseButtonText} numberOfLines={1}>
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
          <Image source={{ uri: attachedPhoto.previewDataUrl }} style={styles.photoThumb} />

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

          <Pressable
            testID="ai-meal-photo-remove"
            onPress={handleRemoveAttachedPhoto}
            style={({ pressed }) => [styles.photoRemoveButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '移除已选照片' : 'Remove selected photo'}
          >
            <Text style={styles.photoRemoveText}>×</Text>
          </Pressable>
        </View>
      ) : null}

      {mealParseError ? (
        <Text style={styles.errorHint} numberOfLines={3} accessibilityLiveRegion="polite">
          {mealParseError}
        </Text>
      ) : null}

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
    </View>
  );
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    section: { marginTop: spacing.sm, gap: spacing.sm },
    title: { ...typography.overline, fontWeight: '500', color: theme.textTertiary },
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    photoButton: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    input: {
      flex: 1,
      minWidth: 0,
      minHeight: 44,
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
    parseButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      flexShrink: 0,
    },
    parseButtonDisabled: { opacity: 0.55 },
    parseButtonText: { ...typography.footnote, fontWeight: '600', color: theme.primary },
    photoPreviewBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
    },
    photoThumb: {
      width: 48,
      height: 48,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      flexShrink: 0,
    },
    photoPreviewInfo: { flex: 1, minWidth: 0, gap: spacing.xs },
    photoPreviewRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
    photoPreviewTitle: { ...typography.caption, fontWeight: '600', color: theme.textPrimary, flexShrink: 1 },
    photoSizeBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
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
    photoPreviewHint: { ...typography.caption, fontWeight: '400', color: theme.textTertiary },
    photoRemoveButton: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.dangerBorder,
      flexShrink: 0,
    },
    photoRemoveText: { fontSize: 18, lineHeight: 20, fontWeight: '600', color: theme.danger },
    errorHint: { ...typography.caption, fontWeight: '500', color: theme.warning },
    pressed: { opacity: 0.72 },
  });
