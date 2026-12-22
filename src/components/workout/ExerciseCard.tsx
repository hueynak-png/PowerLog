import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useThemeColors } from '@/src/theme/colors';
import i18n from '@/src/i18n';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';
import { ExerciseDemoModal, ExerciseMediaThumb } from './ExerciseMediaPreview';

const categoryLabelsZh: Record<string, string> = {
  barbell: '杠铃',
  dumbbell: '哑铃',
  machine: '器械',
  cable: '绳索',
  bodyweight: '自重',
  kettlebell: '壶铃',
  band: '弹力带',
  specialty_bar: '特种杠',
  competition: '主项',
  variation: '变式',
  accessory: '辅助',
};

const muscleLabelsZh: Record<string, string> = {
  quads: '股四头肌',
  glutes: '臀部',
  hamstrings: '腘绳肌',
  chest: '胸肌',
  upper_chest: '上胸',
  triceps: '肱三头肌',
  shoulders: '肩部',
  front_delt: '前束',
  side_delt: '中束',
  rear_delt: '后束',
  back: '背部',
  lats: '背阔肌',
  traps: '斜方',
  biceps: '肱二头肌',
  core: '核心',
  abs: '腹肌',
  calves: '小腿',
  forearms: '前臂',
  lower_back: '下背',
  upper_back: '上背',
  adductors: '内收肌',
  abductors: '外展肌',
  hip_flexors: '髋屈肌',
  obliques: '腹斜肌',
};

interface ExerciseCardProps {
  exerciseNameEn: string;
  exerciseNameZh: string;
  category?: string;
  muscleGroups?: string[];
  plannedSummary?: string;
  progress?: string;
  isExpanded: boolean;
  onToggle: () => void;
  headerAction?: React.ReactNode;
  children?: React.ReactNode;
  plannedStatusTone?: 'default' | 'warning' | 'success';
  liftFamily?: string;
}

type Theme = ReturnType<typeof useThemeColors>;

export function ExerciseCard({
  exerciseNameEn,
  exerciseNameZh,
  category,
  muscleGroups,
  plannedSummary,
  progress,
  isExpanded,
  onToggle,
  headerAction,
  children,
  plannedStatusTone = 'default',
  liftFamily,
}: ExerciseCardProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [showDemo, setShowDemo] = useState(false);
  const isZh = !!i18n.language?.startsWith('zh');

  const normalizeTag = (value: string) => value.trim().toLowerCase().replace(/\s+/g, '_');

  const localizeCategory = (value: string) => {
    if (!isZh) return value;
    return categoryLabelsZh[normalizeTag(value)] ?? value;
  };

  const localizeMuscle = (value: string) => {
    if (!isZh) return value;
    const key = normalizeTag(value);
    const translated = t(`muscleGroups.${key}`, { defaultValue: '' }) as string;
    if (translated && translated !== `muscleGroups.${key}`) return translated;
    return muscleLabelsZh[key] ?? value;
  };

  const localizedMuscles = muscleGroups?.map(localizeMuscle) ?? [];

  const hasZh = Boolean(exerciseNameZh?.trim());
  const zhIsPrimary = isZh && hasZh;
  const primaryName = zhIsPrimary ? exerciseNameZh : exerciseNameEn;
  const secondaryName = zhIsPrimary
    ? exerciseNameEn?.trim() !== exerciseNameZh?.trim()
      ? exerciseNameEn
      : ''
    : exerciseNameZh?.trim() !== exerciseNameEn?.trim()
      ? exerciseNameZh
      : '';
  const showSecondary = Boolean(secondaryName?.trim());

  const planToneStyle =
    plannedStatusTone === 'warning'
      ? styles.planWarning
      : plannedStatusTone === 'success'
        ? styles.planSuccess
        : styles.planDefault;

  return (
    <View style={styles.card}>
      <Pressable
        onPress={onToggle}
        style={styles.header}
        accessibilityRole="button"
        accessibilityLabel={`${primaryName} ${isExpanded ? t('exerciseCard.collapse') : t('exerciseCard.expand')}`}
      >
        <View style={styles.thumbWrap}>
          <ExerciseMediaThumb
            nameEn={exerciseNameEn}
            liftFamily={liftFamily}
            size={52}
            showPlayBadge
            onPress={() => setShowDemo(true)}
          />
        </View>

        <View style={styles.headerLeft}>
          {(category || muscleGroups?.length) && (
            <View style={styles.metaRow}>
              {category && <Text style={styles.metaPill}>{localizeCategory(category)}</Text>}
              {muscleGroups?.slice(0, 2).map((group) => (
                <Text key={group} style={styles.musclePill}>
                  {localizeMuscle(group)}
                </Text>
              ))}
            </View>
          )}

          <Text style={styles.namePrimary} numberOfLines={2}>
            {primaryName}
          </Text>

          {(showSecondary || headerAction) && (
            <View style={styles.nameRow}>
              {showSecondary ? (
                <Text style={styles.nameSecondary} numberOfLines={1}>
                  {secondaryName}
                </Text>
              ) : (
                <View style={styles.nameSpacer} />
              )}
              {headerAction ? <View style={styles.headerAction}>{headerAction}</View> : null}
            </View>
          )}

          {plannedSummary && <Text style={[styles.plan, planToneStyle]}>{plannedSummary}</Text>}
        </View>

        <View style={styles.headerRight}>
          {progress && <Text style={styles.progress}>{progress}</Text>}
          <Text style={styles.chevron}>{isExpanded ? '▲' : '▼'}</Text>
        </View>
      </Pressable>

      {isExpanded && <View style={styles.body}>{children}</View>}

      <ExerciseDemoModal
        visible={showDemo}
        onClose={() => setShowDemo(false)}
        nameEn={exerciseNameEn}
        nameZh={exerciseNameZh}
        liftFamily={liftFamily}
        muscleTags={localizedMuscles}
      />
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      marginBottom: spacing.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 12,
      elevation: 1,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: spacing.md,
      minHeight: 70,
    },
    thumbWrap: { marginRight: spacing.md },
    headerLeft: { flex: 1 },
    headerRight: { alignItems: 'flex-end', marginLeft: spacing.md },
    metaRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      marginBottom: spacing.sm,
    },
    metaPill: {
      ...typography.caption,
      color: theme.textPrimary,
      fontWeight: '800',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    musclePill: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    namePrimary: {
      ...typography.headline,
      color: theme.textPrimary,
      flexShrink: 1,
    },
    nameSecondary: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginTop: 2,
      flexShrink: 1,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 2,
      gap: spacing.sm,
    },
    nameSpacer: { flex: 1 },
    headerAction: { flexShrink: 0 },
    plan: {
      ...typography.caption,
      marginTop: spacing.xs,
      fontWeight: '600',
    },
    planDefault: { color: theme.textTertiary },
    planWarning: { color: theme.warning },
    planSuccess: { color: theme.success },
    progress: {
      ...typography.headline,
      color: theme.textPrimary,
      backgroundColor: theme.primarySoft,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      overflow: 'hidden',
      marginBottom: spacing.xs,
      fontVariant: ['tabular-nums'],
    },
    chevron: { fontSize: 12, color: theme.textTertiary },
    body: {
      paddingHorizontal: spacing.md,
      paddingBottom: spacing.md,
    },
  });
