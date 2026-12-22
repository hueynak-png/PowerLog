import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/src/components/ui';
import type { CyclePhase } from '@/src/domain/types';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import type { ImportedPlanData } from '@/src/services/importedPlanService';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export type GoalType = 'hypertrophy' | 'strength' | 'maintenance' | 'powerbuilding';
export type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced';
export type VolumeTolerance = 'low' | 'medium' | 'high';
export type IntensityPreference = 'conservative' | 'moderate' | 'aggressive';
export type ProgressionStyle = 'rpe' | 'percentage' | 'double_progression';

export const goalTypeOptions: Array<{ label: string; value: GoalType }> = [
  { label: 'program.hypertrophy', value: 'hypertrophy' },
  { label: 'program.strength', value: 'strength' },
  { label: 'program.maintenance', value: 'maintenance' },
  { label: 'program.powerbuilding', value: 'powerbuilding' },
];

export const experienceOptions: Array<{ label: string; value: ExperienceLevel }> = [
  { label: 'program.beginner', value: 'beginner' },
  { label: 'program.intermediate', value: 'intermediate' },
  { label: 'program.advanced', value: 'advanced' },
];

export const volumeOptions: Array<{ label: string; value: VolumeTolerance }> = [
  { label: 'programOpts.volumeLow', value: 'low' },
  { label: 'programOpts.volumeMedium', value: 'medium' },
  { label: 'programOpts.volumeHigh', value: 'high' },
];

export const intensityOptions: Array<{ label: string; value: IntensityPreference }> = [
  { label: 'programOpts.intensityConservative', value: 'conservative' },
  { label: 'programOpts.intensityModerate', value: 'moderate' },
  { label: 'programOpts.intensityAggressive', value: 'aggressive' },
];

export const progressionOptions: Array<{ label: string; value: ProgressionStyle }> = [
  { label: 'programOpts.progressionRpe', value: 'rpe' },
  { label: 'programOpts.progressionPercentage', value: 'percentage' },
  { label: 'programOpts.progressionDouble', value: 'double_progression' },
];

export const weakPointOptions = [
  'programOpts.weakBenchLockout',
  'programOpts.weakBenchOffChest',
  'programOpts.weakSquatDepth',
  'programOpts.weakSquatStrength',
  'programOpts.weakDeadliftLockout',
  'programOpts.weakDeadliftOffFloor',
  'programOpts.weakQuads',
  'programOpts.weakGlutes',
  'programOpts.weakUpperBack',
  'programOpts.weakShoulders',
  'programOpts.weakArms',
];

export const equipmentOptions = [
  'programOpts.equipBarbell',
  'programOpts.equipDumbbells',
  'programOpts.equipCable',
  'programOpts.equipMachines',
  'programOpts.equipBodyweight',
  'programOpts.equipBands',
  'programOpts.equipFullGym',
  'programOpts.equipHomeGym',
];

export const limitationOptions = [
  'programOpts.limitNoOHP',
  'programOpts.limitNoLowBar',
  'programOpts.limitNoSumo',
  'programOpts.limitKnee',
  'programOpts.limitShoulder',
  'programOpts.limitLowerBack',
  'programOpts.limitTime',
  'programOpts.limitHighImpact',
];

export const parsedPlanToImportedPlan = (result: PlanGenerationResponse): ImportedPlanData => ({
  ...result.data,
  weeks: result.data.weeks.map((week) => ({
    ...week,
    phase: week.phase as CyclePhase,
    days: week.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) => ({
        ...exercise,
        targetRpe: exercise.targetRpe ?? undefined,
        targetPercent: exercise.targetPercent ?? undefined,
        variation: exercise.variation,
        sets: exercise.sets?.length
          ? exercise.sets.map((set, index) => ({
              setNumber: set.setNumber ?? index + 1,
              setLabel: set.setLabel,
              targetReps: set.targetReps ?? exercise.targetReps,
              targetLoad: set.targetLoad ?? exercise.targetLoad ?? undefined,
              targetRpe: set.targetRpe ?? exercise.targetRpe ?? undefined,
              targetPercent: set.targetPercent ?? exercise.targetPercent ?? undefined,
              restSeconds: set.restSeconds ?? exercise.restSeconds,
              notes: set.notes,
            }))
          : Array.from({ length: Math.max(1, exercise.targetSets) }, (_, index) => ({
              setNumber: index + 1,
              targetReps: exercise.targetReps,
              targetLoad: exercise.targetLoad ?? undefined,
              targetRpe: exercise.targetRpe ?? undefined,
              targetPercent: exercise.targetPercent ?? undefined,
              restSeconds: exercise.restSeconds,
            })),
      })),
    })),
  })),
});

export function ImportedPlanPreview({ plan }: { plan: ImportedPlanData }) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <Card variant="outlined" style={styles.previewCard}>
      <Text style={styles.planName}>{plan.name}</Text>
      <Text style={styles.planMeta}>
        {plan.type} · {plan.weeks.length} 周
      </Text>
      {plan.description ? <Text style={styles.planDesc}>{plan.description}</Text> : null}
      {plan.weeks.map((week) => (
        <View key={week.weekNumber} style={styles.weekBlock}>
          <Text style={styles.weekHeading}>
            第 {week.weekNumber} 周：{week.focus ?? week.phase}
          </Text>
          {week.notes ? <Text style={styles.noteIndent}>备注：{week.notes}</Text> : null}
          {week.days.map((day) => (
            <View key={day.dayNumber} style={styles.dayBlock}>
              <Text style={styles.dayHeading}>
                第 {day.dayNumber} 天：{day.title}
                {day.estimatedDuration ? `（${day.estimatedDuration} 分钟）` : ''}
              </Text>
              {day.notes ?? day.mainFocus ? (
                <Text style={styles.noteIndent}>备注：{day.notes ?? day.mainFocus}</Text>
              ) : null}
              {day.exercises.map((exercise) => (
                <View key={`${day.dayNumber}-${exercise.exerciseNameEn}`} style={styles.exerciseBlock}>
                  <Text style={styles.exerciseLine}>
                    {exercise.variation
                      ? `${exercise.exerciseNameEn} — ${exercise.variation}`
                      : exercise.exerciseNameEn}{' '}
                    ·{' '}
                    {exercise.sets
                      .map(
                        (set) =>
                          `${set.setLabel ? `${set.setLabel} ` : ''}${set.targetReps ?? '-'} 次${set.targetRpe ? ` @RPE ${set.targetRpe}` : ''}${set.targetPercent ? ` ${set.targetPercent}%` : ''}${set.targetLoad ? ` ${set.targetLoad}kg` : ''}`,
                      )
                      .join('；')}
                  </Text>
                  {exercise.variation ? (
                    <Text style={styles.subNote}>基础动作：{exercise.exerciseNameEn}</Text>
                  ) : null}
                  {exercise.notes ? <Text style={styles.subNote}>备注：{exercise.notes}</Text> : null}
                  {exercise.sets.map((set) =>
                    set.restSeconds !== undefined || set.notes ? (
                      <Text key={set.setNumber} style={styles.subNote}>
                        第 {set.setNumber} 组
                        {set.restSeconds === undefined ? '' : ` · 休息 ${set.restSeconds} 秒`}
                        {set.notes ? ` · 备注：${set.notes}` : ''}
                      </Text>
                    ) : null,
                  )}
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

export function SelectChips<T extends string>({
  label,
  value,
  options,
  onChange,
  t,
}: {
  label: string;
  value: T;
  options: Array<{ label: string; value: T }>;
  onChange: (value: T) => void;
  t: (key: string) => string;
}) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <View style={styles.selectorBlock}>
      <Text style={styles.selectorLabel}>{label}</Text>
      <View style={styles.chipGrid}>
        {options.map((option) => {
          const selected = value === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => onChange(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                {t(option.label)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function MultiSelectChips({
  label,
  values,
  options,
  onChange,
  t,
}: {
  label: string;
  values: string[];
  options: string[];
  onChange: (values: string[]) => void;
  t: (key: string) => string;
}) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const toggle = (option: string) => {
    onChange(
      values.includes(option) ? values.filter((value) => value !== option) : [...values, option],
    );
  };

  return (
    <View style={styles.selectorBlock}>
      <Text style={styles.selectorLabel}>{label}</Text>
      <View style={styles.chipGrid}>
        {options.map((option) => {
          const selected = values.includes(option);
          return (
            <Pressable
              key={option}
              onPress={() => toggle(option)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                {t(option)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    previewCard: { marginBottom: spacing.md, gap: spacing.xs },
    planName: { ...typography.headline, color: theme.textPrimary },
    planMeta: { ...typography.footnote, color: theme.textSecondary },
    planDesc: { ...typography.subhead, color: theme.textSecondary, lineHeight: 20 },
    weekBlock: { marginTop: spacing.sm },
    weekHeading: { ...typography.footnote, color: theme.accent, fontWeight: '800' },
    dayBlock: { marginLeft: spacing.sm, marginTop: spacing.xs },
    dayHeading: { ...typography.caption, color: theme.textPrimary, fontWeight: '600' },
    exerciseBlock: { marginLeft: spacing.sm, marginTop: 2 },
    exerciseLine: { ...typography.caption, color: theme.textSecondary, fontVariant: ['tabular-nums'] },
    noteIndent: { ...typography.caption, color: theme.textSecondary, marginLeft: spacing.sm },
    subNote: { ...typography.caption, color: theme.textTertiary },
    selectorBlock: { marginBottom: spacing.md },
    selectorLabel: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      marginBottom: spacing.sm,
    },
    chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: {
      minHeight: 40,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    chipSelected: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    chipText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    chipTextSelected: {
      color: theme.primaryText,
      fontWeight: '700',
    },
  });
