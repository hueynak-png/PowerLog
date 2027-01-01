import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { TextField } from '@/src/components/ui';
import type { NutritionFoodLogItem } from '@/src/domain/types';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  buildNutritionNotesForAI,
  calculateFoodTotals,
  getStatusTagLabel,
  NUTRITION_STATUS_TAG_DEFS,
  parseAiTagsSafely,
  type NutritionStatusTagId,
} from '@/src/lib/nutrition';
import { requestNutritionTags } from '@/src/services/aiService';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface NutritionTagNotesSectionProps {
  isZh: boolean;
  foodItems: readonly NutritionFoodLogItem[];
  selectedTags: readonly string[];
  nutritionNotes: string;
  aiTags: readonly string[];
  aiConfigured: boolean;
  latestBodyweightKg?: number | null;
  onToggleTag: (tagId: NutritionStatusTagId) => void;
  onNotesChange: (text: string) => void;
  onAiTagsAnalyzed: (tags: string[]) => void;
  onRemoveAiTag: (tag: string) => void;
}

export const NutritionTagNotesSection = React.memo(function NutritionTagNotesSection({
  isZh,
  foodItems,
  selectedTags,
  nutritionNotes,
  aiTags,
  aiConfigured,
  latestBodyweightKg,
  onToggleTag,
  onNotesChange,
  onAiTagsAnalyzed,
  onRemoveAiTag,
}: NutritionTagNotesSectionProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const canRequestAi =
    aiConfigured && (foodItems.length > 0 || nutritionNotes.trim().length > 0);

  const handleAnalyze = useCallback(async () => {
    if (!canRequestAi || isAnalyzing) return;
    triggerHapticSelection();

    const totals = calculateFoodTotals(foodItems);
    const aiInput = buildNutritionNotesForAI(nutritionNotes, [...foodItems], totals, isZh);
    if (aiInput.trim().length === 0) return;

    const requestId = ++requestIdRef.current;
    setAiError(null);
    setIsAnalyzing(true);

    try {
      const response = await requestNutritionTags({
        notes: aiInput,
        statusTags: selectedTags.map((tag) => getStatusTagLabel(tag, isZh)),
        bodyweight: latestBodyweightKg ?? undefined,
      });
      const rawTags = (response as { data?: { tags?: unknown } } | null)?.data?.tags;
      const parsed = parseAiTagsSafely(rawTags);
      if (!isMountedRef.current || requestId !== requestIdRef.current) return;
      onAiTagsAnalyzed(parsed);
    } catch {
      if (isMountedRef.current && requestId === requestIdRef.current) {
        setAiError(
          isZh
            ? 'AI 分析暂不可用，不影响本地保存。'
            : 'AI analysis is unavailable right now — your local save is unaffected.',
        );
      }
    } finally {
      if (isMountedRef.current && requestId === requestIdRef.current) {
        setIsAnalyzing(false);
      }
    }
  }, [
    canRequestAi,
    foodItems,
    isAnalyzing,
    isZh,
    latestBodyweightKg,
    nutritionNotes,
    onAiTagsAnalyzed,
    selectedTags,
  ]);

  return (
    <View style={styles.root}>
      {/* Status tags */}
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
                onPress={() => onToggleTag(def.id)}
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
                  style={[styles.tagChipText, selected && styles.tagChipTextSelected]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Notes + AI tags */}
      <View>
        <TextField
          label={t('common.notes')}
          value={nutritionNotes}
          onChangeText={onNotesChange}
          placeholder={isZh ? '记录今天的饮食感受…' : 'Note how you ate today…'}
        />

        {aiTags.length > 0 || aiConfigured ? (
          <View style={styles.aiSection}>
            <View style={styles.aiHeader}>
              <Text style={styles.aiHeaderTitle} numberOfLines={1}>
                {t('home.aiTags')}
              </Text>

              {canRequestAi ? (
                <Pressable
                  onPress={() => {
                    void handleAnalyze();
                  }}
                  disabled={isAnalyzing}
                  style={({ pressed }) => [
                    styles.analyzeButton,
                    pressed && styles.pressed,
                    isAnalyzing && styles.analyzeButtonDisabled,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={isZh ? '重新分析营养标签' : 'Analyze nutrition tags'}
                >
                  {isAnalyzing ? <ActivityIndicator size="small" color={theme.primary} /> : null}
                  <Text style={styles.analyzeButtonText} numberOfLines={1}>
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
                      onPress={() => onRemoveAiTag(tag)}
                      style={({ pressed }) => [styles.aiTagRemove, pressed && styles.pressed]}
                      accessibilityRole="button"
                      accessibilityLabel={isZh ? `移除标签 ${tag}` : `Remove tag ${tag}`}
                    >
                      <Text style={styles.aiTagRemoveText}>×</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={styles.aiHint} numberOfLines={2}>
                {isZh
                  ? '记录饮食或备注后，可点击上方分析生成 AI 营养标签。'
                  : 'Log foods or notes, then tap Analyze to generate AI nutrition tags.'}
              </Text>
            )}

            {aiError ? (
              <Text style={styles.aiError} numberOfLines={3} accessibilityLiveRegion="polite">
                {aiError}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    root: { gap: spacing.lg },
    tagsSection: { gap: spacing.sm },
    eyebrow: { ...typography.overline, fontWeight: '500', color: theme.textTertiary },
    chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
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
    tagChipSelected: { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
    tagChipText: { ...typography.footnote, fontWeight: '500', color: theme.textSecondary },
    tagChipTextSelected: { color: theme.primary, fontWeight: '600' },
    aiSection: { marginTop: spacing.md, gap: spacing.sm },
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
      gap: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      flexShrink: 0,
    },
    analyzeButtonDisabled: { opacity: 0.6 },
    analyzeButtonText: { ...typography.footnote, fontWeight: '500', color: theme.primary },
    aiTagsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    aiTagChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      maxWidth: '100%',
      paddingLeft: spacing.md,
      minHeight: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.accentSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.accentBorder,
    },
    aiTagText: { ...typography.footnote, fontWeight: '500', color: theme.accent, flexShrink: 1 },
    aiTagRemove: {
      width: 44,
      height: 44,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    aiTagRemoveText: { fontSize: 18, lineHeight: 20, fontWeight: '600', color: theme.accent },
    aiHint: { ...typography.caption, fontWeight: '400', color: theme.textTertiary },
    aiError: { ...typography.caption, color: theme.warning, fontWeight: '500' },
    pressed: { opacity: 0.72 },
  });
