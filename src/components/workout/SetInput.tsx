import React, { useEffect, useState, useRef } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';
import { CompletionBadge } from './CompletionBadge';

interface SetInputProps {
  setNumber: number;
  setLabel?: string;
  plannedWeight?: number;
  plannedReps?: number;
  plannedRepRange?: string;
  plannedRpe?: number;
  plannedPercent?: number;
  plannedNotes?: string;
  actualWeight: number | null;
  actualReps: number | null;
  actualRpe: number | null;
  completed: boolean;
  isWarmup?: boolean;
  onUpdate: (field: string, value: number | null | boolean) => void;
  rpeRequired?: boolean;
}

export function SetInput({
  setNumber, setLabel, plannedWeight, plannedReps, plannedRepRange, plannedRpe, plannedPercent, plannedNotes,
  actualWeight, actualReps, actualRpe, completed, isWarmup,
  onUpdate, rpeRequired,
}: SetInputProps) {
  const { t } = useTranslation();
  const [weightText, setWeightText] = useState(actualWeight != null ? String(actualWeight) : '');
  const [repsText, setRepsText] = useState(actualReps != null ? String(actualReps) : '');
  const [rpeText, setRpeText] = useState(actualRpe != null ? String(actualRpe) : '');
  const weightRef = useRef<TextInput>(null);
  const repsRef = useRef<TextInput>(null);
  const rpeRef = useRef<TextInput>(null);

  // Sync from props only when the parsed value actually differs, so intermediate
  // input like "7." is never stripped while typing.
  useEffect(() => {
    if (weightText === '' || weightText === '.') {
      if (actualWeight != null) setWeightText(String(actualWeight));
    } else {
      const parsed = Number(weightText);
      if (!Number.isFinite(parsed) || parsed !== actualWeight) {
        setWeightText(actualWeight != null ? String(actualWeight) : '');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualWeight]);

  useEffect(() => {
    if (repsText === '') {
      if (actualReps != null) setRepsText(String(actualReps));
    } else {
      const parsed = parseInt(repsText, 10);
      if (!Number.isFinite(parsed) || parsed !== actualReps) {
        setRepsText(actualReps != null ? String(actualReps) : '');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualReps]);

  useEffect(() => {
    if (rpeText === '') {
      if (actualRpe != null) setRpeText(String(actualRpe));
    } else {
      const parsed = Number(rpeText);
      if (!Number.isFinite(parsed) || parsed !== actualRpe) {
        setRpeText(actualRpe != null ? String(actualRpe) : '');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualRpe]);

  const handleWeightText = (text: string) => {
    if (!/^\d*\.?\d*$/.test(text)) return;
    setWeightText(text);
  };

  const commitWeight = () => {
    if (weightText === '' || weightText === '.') {
      onUpdate('actualWeight', null);
      setWeightText('');
      return;
    }
    const n = Number(weightText);
    if (Number.isFinite(n)) {
      onUpdate('actualWeight', n);
      setWeightText(String(n));
    } else {
      onUpdate('actualWeight', null);
      setWeightText('');
    }
  };

  const handleRepsText = (text: string) => {
    if (!/^\d*$/.test(text)) return;
    setRepsText(text);
    if (text === '') {
      onUpdate('actualReps', null);
      return;
    }
    const n = parseInt(text, 10);
    if (Number.isFinite(n) && n > 0) onUpdate('actualReps', n);
  };

  const commitReps = () => {
    if (repsText === '') {
      onUpdate('actualReps', null);
      setRepsText('');
      return;
    }
    const n = parseInt(repsText, 10);
    if (Number.isFinite(n) && n > 0) {
      onUpdate('actualReps', n);
      setRepsText(String(n));
    } else {
      onUpdate('actualReps', null);
      setRepsText('');
    }
  };

  const handleRpeText = (text: string) => {
    if (!/^\d*\.?\d*$/.test(text)) return;
    setRpeText(text);
    if (text === '') {
      onUpdate('actualRpe', null);
      return;
    }
    // Wait on trailing "." or bare "." before parsing.
    if (text === '.' || text.endsWith('.')) return;
    const n = Number(text);
    if (Number.isFinite(n) && n >= 1 && n <= 10) onUpdate('actualRpe', n);
  };

  const commitRpe = () => {
    if (rpeText === '' || rpeText === '.') {
      onUpdate('actualRpe', null);
      setRpeText('');
      return;
    }
    const n = Number(rpeText);
    if (Number.isFinite(n)) {
      const clamped = Math.min(10, Math.max(1, Math.round(n * 2) / 2));
      onUpdate('actualRpe', clamped);
      setRpeText(String(clamped));
    } else {
      onUpdate('actualRpe', null);
      setRpeText('');
    }
  };

  // Commit any pending (unblurred) text before toggling completion, so newly
  // typed weight/reps/RPE isn't dropped.
  const flushPendingInputs = () => {
    commitWeight();
    commitReps();
    commitRpe();
  };

  // Build compact planned summary: e.g. "Top Set · 3 reps · 105kg · RPE 5.5 · film"
  const plannedParts: string[] = [];
  if (plannedRepRange) {
    plannedParts.push(`${plannedRepRange} reps`);
  } else if (plannedReps != null) {
    plannedParts.push(`${plannedReps} reps`);
  }
  if (plannedWeight != null) plannedParts.push(`${plannedWeight}kg`);
  if (plannedRpe != null) plannedParts.push(`RPE ${plannedRpe}`);
  if (plannedPercent != null) plannedParts.push(`${plannedPercent}%`);
  const plannedSummary = plannedParts.join(' · ');

  const labelText = setLabel ?? (isWarmup ? 'W' : String(setNumber));
  const filmBadge = plannedNotes && plannedNotes.toLowerCase().includes('film');

  return (
    <View style={[styles.row, completed && styles.completedRow, isWarmup && styles.warmup]}>
      <View style={styles.setInfo}>
        <View style={styles.setLabelCol}>
          <Text style={[styles.setLabel, completed && styles.setNumCompleted]} numberOfLines={1}>{labelText}</Text>
          {filmBadge && <Text style={styles.filmBadge}>film</Text>}
        </View>
        {plannedSummary ? (
          <Text style={styles.plannedSummary} numberOfLines={1}>{plannedSummary}</Text>
        ) : null}
      </View>
      <View style={styles.inputGroup}>
        <TextInput ref={weightRef} style={[styles.input, styles.weightInput, completed && styles.completedInput]} value={weightText}
          onChangeText={handleWeightText} onBlur={commitWeight} keyboardType="decimal-pad" inputMode="decimal"
          placeholder={t('setInput.kg')} placeholderTextColor={colors.textTertiary}
          selectTextOnFocus returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => repsRef.current?.focus()}
          accessibilityLabel={t('setInput.setWeight', { setNumber })} />
        <TextInput ref={repsRef} style={[styles.input, styles.repsInput, completed && styles.completedInput]} value={repsText}
          onChangeText={handleRepsText} onBlur={commitReps} keyboardType="number-pad"
          placeholder={t('setInput.reps')} placeholderTextColor={colors.textTertiary}
          selectTextOnFocus returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => rpeRef.current?.focus()}
          accessibilityLabel={t('setInput.setReps', { setNumber })} />
        <TextInput ref={rpeRef} style={[styles.input, styles.rpeInput, completed && styles.completedInput, rpeRequired && actualRpe == null && styles.rpeRequiredInput]} value={rpeText}
          onChangeText={handleRpeText} onBlur={commitRpe} keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder={rpeRequired ? t('setInput.rpeRequired') : t('setInput.rpe')}
          placeholderTextColor={rpeRequired ? colors.warning : colors.textTertiary}
          accessibilityLabel={t('setInput.setRpe', { setNumber })} />
      </View>
      <Pressable style={styles.completeButton} onPress={() => { flushPendingInputs(); onUpdate('completed', !completed); }}
        accessibilityLabel={completed ? t('setInput.setUncomplete', { setNumber }) : t('setInput.setComplete', { setNumber })}>
        <CompletionBadge completed={completed} size="sm" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xs, paddingVertical: spacing.sm,
    borderWidth: 1, borderColor: colors.borderLight, gap: spacing.sm,
    backgroundColor: colors.surface, borderRadius: radius.lg, marginBottom: spacing.sm,
  },
  completedRow: { backgroundColor: colors.successSoft, borderColor: colors.successBorder },
  warmup: { opacity: 0.7 },
  setInfo: { flex: 1, minWidth: 0, justifyContent: 'center' },
  setLabelCol: { alignItems: 'flex-start' },
  setLabel: { ...typography.footnote, color: colors.primary, fontWeight: '800' },
  setNum: { ...typography.footnote, color: colors.textSecondary, width: 22, textAlign: 'center', fontWeight: '800' },
  setNumCompleted: { color: colors.success },
  filmBadge: { ...typography.caption, color: colors.warning, fontWeight: '600', fontSize: 9, marginTop: 1 },
  plannedSummary: { ...typography.caption, color: colors.textTertiary, minWidth: 0, flexShrink: 1, textAlign: 'left', marginTop: 2 },
  inputGroup: { flexDirection: 'row', gap: spacing.xs, flexShrink: 0, width: 128 },
  input: {
    ...typography.callout, color: colors.textPrimary, textAlign: 'center',
    backgroundColor: colors.surfaceMuted, borderRadius: radius.md,
    paddingHorizontal: 2, paddingVertical: spacing.xs,
    flexShrink: 0, minHeight: 36, borderWidth: 1, borderColor: colors.borderLight,
  },
  weightInput: { width: 56 },
  repsInput: { width: 32 },
  rpeInput: { width: 32 },
  completeButton: { width: 28, height: 32, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  completedInput: { backgroundColor: colors.surface, borderColor: colors.successBorder },
  rpeRequiredInput: { borderColor: colors.warningBorder, backgroundColor: colors.warningSoft },
});
