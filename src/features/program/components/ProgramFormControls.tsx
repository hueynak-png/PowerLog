import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/src/components/ui';
import type { CyclePhase, ExerciseCategory, LiftFamily } from '@/src/domain/types';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import type { ImportedPlanData, ImportedPlanSet } from '@/src/services/importedPlanService';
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

const PROGRAM_OPTION_PROMPT_LABELS: Record<string, string> = {
  'programOpts.weakBenchLockout': 'Bench press lockout',
  'programOpts.weakBenchOffChest': 'Bench press off the chest',
  'programOpts.weakSquatDepth': 'Squat depth & bottom stability',
  'programOpts.weakSquatStrength': 'Squat strength out of the hole',
  'programOpts.weakDeadliftLockout': 'Deadlift lockout',
  'programOpts.weakDeadliftOffFloor': 'Deadlift speed off the floor',
  'programOpts.weakQuads': 'Quadriceps hypertrophy & strength',
  'programOpts.weakGlutes': 'Glute strength & hip extension',
  'programOpts.weakUpperBack': 'Upper back stability & thickness',
  'programOpts.weakShoulders': 'Shoulder strength & stability',
  'programOpts.weakArms': 'Arms (biceps & triceps) hypertrophy',
  'programOpts.equipBarbell': 'Barbell & plates',
  'programOpts.equipDumbbells': 'Dumbbells',
  'programOpts.equipCable': 'Cable machine',
  'programOpts.equipMachines': 'Gym machines',
  'programOpts.equipBodyweight': 'Bodyweight only',
  'programOpts.equipBands': 'Resistance bands',
  'programOpts.equipFullGym': 'Full commercial gym',
  'programOpts.equipHomeGym': 'Home gym (rack, barbell, bench)',
  'programOpts.limitNoOHP': 'Avoid overhead pressing',
  'programOpts.limitNoLowBar': 'Avoid low-bar squat',
  'programOpts.limitNoSumo': 'Avoid sumo deadlift',
  'programOpts.limitKnee': 'Knee sensitivity / joint caution',
  'programOpts.limitShoulder': 'Shoulder sensitivity / joint caution',
  'programOpts.limitLowerBack': 'Lower back sensitivity / limit axial spinal fatigue',
  'programOpts.limitTime': 'Tight time budget per session',
  'programOpts.limitHighImpact': 'Avoid high-impact plyometrics',
};

export function resolveProgramOptionPromptLabel(optionKey: string): string {
  return PROGRAM_OPTION_PROMPT_LABELS[optionKey] ?? optionKey;
}

const EXERCISE_CATEGORY_VALUES = [
  'barbell',
  'dumbbell',
  'cable',
  'machine',
  'bodyweight',
] as const;

const LIFT_FAMILY_VALUES = [
  'squat',
  'bench',
  'deadlift',
  'upper',
  'lower',
  'accessory',
  'core',
] as const;

const narrowExerciseCategory = (value: string | undefined): ExerciseCategory | undefined =>
  value && (EXERCISE_CATEGORY_VALUES as readonly string[]).includes(value)
    ? (value as ExerciseCategory)
    : undefined;

const narrowLiftFamily = (value: string | undefined): LiftFamily | undefined =>
  value && (LIFT_FAMILY_VALUES as readonly string[]).includes(value)
    ? (value as LiftFamily)
    : undefined;

export const parsedPlanToImportedPlan = (result: PlanGenerationResponse): ImportedPlanData => {
  const rawWeeks = Array.isArray(result.data.weeks) ? result.data.weeks : [];

  return {
    ...result.data,
    weeks: rawWeeks.map((week) => {
      const rawDays = Array.isArray(week.days) ? week.days : [];
      return {
        ...week,
        phase: week.phase as CyclePhase,
        days: rawDays.map((day) => {
          const rawExercises = Array.isArray(day.exercises) ? day.exercises : [];
          return {
            ...day,
            exercises: rawExercises.map((exercise) => {
              const rawSets = Array.isArray(exercise.sets) ? exercise.sets : [];
              const setCount = Math.max(
                1,
                Number.isFinite(exercise.targetSets) ? Math.round(exercise.targetSets) : 3,
              );

              const targetReps =
                Number.isFinite(exercise.targetReps) && exercise.targetReps > 0
                  ? Math.round(exercise.targetReps)
                  : 8;

              const notes =
                typeof exercise.notes === 'string' && exercise.notes.trim()
                  ? exercise.notes.trim()
                  : undefined;

              const sets =
                rawSets.length > 0
                  ? rawSets.map((set, index) => ({
                      setNumber: set.setNumber ?? index + 1,
                      setLabel: set.setLabel,
                      targetReps: set.targetReps ?? targetReps,
                      targetRepRange: set.targetRepRange ?? exercise.targetRepRange ?? undefined,
                      targetLoad: set.targetLoad ?? exercise.targetLoad ?? undefined,
                      targetRpe: set.targetRpe ?? exercise.targetRpe ?? undefined,
                      targetPercent: set.targetPercent ?? exercise.targetPercent ?? undefined,
                      restSeconds: set.restSeconds ?? exercise.restSeconds,
                      notes: set.notes,
                    }))
                  : Array.from({ length: setCount }, (_, index) => ({
                      setNumber: index + 1,
                      targetReps,
                      targetRepRange: exercise.targetRepRange ?? undefined,
                      targetLoad: exercise.targetLoad ?? undefined,
                      targetRpe: exercise.targetRpe ?? undefined,
                      targetPercent: exercise.targetPercent ?? undefined,
                      restSeconds: exercise.restSeconds,
                    }));

              return {
                ...exercise,
                exerciseNameZh: exercise.exerciseNameZh,
                targetSets: setCount,
                targetReps,
                notes,
                targetRepRange: exercise.targetRepRange ?? undefined,
                targetRpe: exercise.targetRpe ?? undefined,
                targetPercent: exercise.targetPercent ?? undefined,
                variation: exercise.variation,
                category: narrowExerciseCategory(exercise.category),
                liftFamily: narrowLiftFamily(exercise.liftFamily),
                equipment: exercise.equipment,
                muscleGroups: exercise.muscleGroups,
                sets,
              };
            }),
          };
        }),
      };
    }),
  };
};

const formatSetSummary = (set: ImportedPlanSet): string => {
  const reps = set.targetRepRange ?? (set.targetReps != null ? `${set.targetReps}` : '-');
  const parts = [`${set.setLabel ? `${set.setLabel} ` : ''}第 ${set.setNumber} 组 · ${reps}`];
  if (set.targetLoad != null) parts.push(`${set.targetLoad}kg`);
  if (set.targetRpe != null) parts.push(`@RPE ${set.targetRpe}`);
  if (set.targetPercent != null) parts.push(`${set.targetPercent}%`);
  return parts.join(' ');
};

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
              {day.exercises.map((exercise, exerciseIndex) => {
                const displayName =
                  exercise.exerciseNameZh && exercise.exerciseNameZh !== exercise.exerciseNameEn
                    ? `${exercise.exerciseNameZh} (${exercise.exerciseNameEn})`
                    : exercise.exerciseNameEn;

                const repPrescription = exercise.targetRepRange
                  ? `${exercise.targetSets}×${exercise.targetRepRange}`
                  : `${exercise.targetSets}×${exercise.targetReps}`;

                const intensityParts = [
                  exercise.targetRpe != null ? `@RPE ${exercise.targetRpe}` : '',
                  exercise.targetPercent != null ? `${exercise.targetPercent}%1RM` : '',
                ].filter(Boolean);

                const showSetBreakdown =
                  exercise.sets.length > 1 || exercise.sets.some((set) => Boolean(set.setLabel));

                return (
                  <View
                    key={`${day.dayNumber}-${exerciseIndex}-${exercise.exerciseNameEn}`}
                    style={styles.exerciseBlock}
                  >
                    <Text style={styles.exerciseLine}>
                      {displayName}
                      {exercise.variation ? ` — ${exercise.variation}` : ''} · {repPrescription}
                      {intensityParts.length > 0 ? ` ${intensityParts.join(' ')}` : ''}
                    </Text>
                    {exercise.variation ? (
                      <Text style={styles.subNote}>基础动作：{exercise.exerciseNameEn}</Text>
                    ) : null}
                    {showSetBreakdown ? (
                      <Text style={styles.subNote}>
                        {exercise.sets.map(formatSetSummary).join('；')}
                      </Text>
                    ) : null}
                    {exercise.notes ? <Text style={styles.subNote}>备注：{exercise.notes}</Text> : null}
                    {exercise.sets.map((set, setIndex) =>
                      set.restSeconds != null || set.notes ? (
                        <Text key={`${setIndex}-${set.setNumber}`} style={styles.subNote}>
                          第 {set.setNumber} 组
                          {set.restSeconds == null ? '' : ` · 休息 ${set.restSeconds} 秒`}
                          {set.notes ? ` · 备注：${set.notes}` : ''}
                        </Text>
                      ) : null,
                    )}
                  </View>
                );
              })}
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
  disabledValues,
  helperText,
}: {
  label: string;
  value: T;
  options: Array<{ label: string; value: T }>;
  onChange: (value: T) => void;
  t: (key: string) => string;
  disabledValues?: T[];
  helperText?: string;
}) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <View style={styles.selectorBlock}>
      <Text style={styles.selectorLabel}>{label}</Text>
      <View style={styles.chipGrid}>
        {options.map((option) => {
          const active = value === option.value;
          const isDisabled = Boolean(disabledValues?.includes(option.value));
          return (
            <Pressable
              key={option.value}
              onPress={() => {
                if (isDisabled) return;
                onChange(option.value);
              }}
              disabled={isDisabled}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled: isDisabled }}
              style={[
                styles.chip,
                active && styles.chipSelected,
                isDisabled && styles.chipDisabled,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  active && styles.chipTextSelected,
                  isDisabled && styles.chipTextDisabled,
                ]}
              >
                {t(option.label)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {helperText ? <Text style={styles.chipHelper}>{helperText}</Text> : null}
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
    chipDisabled: {
      opacity: 0.45,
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
    chipTextDisabled: {
      color: theme.textTertiary,
    },
    chipHelper: {
      ...typography.caption,
      color: theme.textSecondary,
      marginTop: spacing.xs,
    },
  });
