import React, { useEffect, useState, useRef, useMemo } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useThemeColors } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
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
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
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

  // Build compact planned summary: e.g. "顶组 · 3 次 · 105kg · RPE 5.5 · film"
  const isZh = t('common.reps') === '次';
  const repUnit = isZh ? '次' : 'reps';
  const plannedParts: string[] = [];
  if (plannedRepRange) {
    plannedParts.push(`${plannedRepRange} ${repUnit}`);
  } else if (plannedReps != null) {
    plannedParts.push(`${plannedReps} ${repUnit}`);
  }
  if (plannedWeight != null) plannedParts.push(`${plannedWeight}kg`);
  if (plannedRpe != null) plannedParts.push(`RPE ${plannedRpe}`);
  if (plannedPercent != null) plannedParts.push(`${plannedPercent}%`);
  const plannedSummary = plannedParts.join(' · ');

  const rawLabelText = setLabel ?? (isWarmup ? 'W' : String(setNumber));
  const labelText = isZh
    ? ({
        deload: '减载',
        'top single': '顶组',
        'top set': '顶组',
        'back-off': '退阶',
        backoff: '退阶',
        working: '正式',
        warmup: '热身',
        'warm-up': '热身',
      }[rawLabelText.trim().toLowerCase()] ?? rawLabelText)
    : rawLabelText;
  const filmBadge = plannedNotes && plannedNotes.toLowerCase().includes('film');
  const rpeMissing = rpeRequired && actualRpe == null;

  return (
    <View style={[styles.container, completed && styles.containerCompleted, isWarmup && styles.containerWarmup]}>
      {(plannedSummary || filmBadge) ? (
        <View style={styles.hintRow}>
          {plannedSummary ? (
            <Text style={styles.plannedSummary} numberOfLines={1}>{plannedSummary}</Text>
          ) : null}
          {filmBadge ? (
            <Text style={styles.filmBadge} numberOfLines={1}>film</Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.inputRow}>
        <View style={styles.setLabelCol}>
          <Text
            style={[styles.setLabel, completed && styles.setLabelCompleted]}
            numberOfLines={1}
          >
            {labelText}
          </Text>
        </View>

        <TextInput
          ref={weightRef}
          style={[styles.input, styles.weightInput, completed && styles.completedInput]}
          value={weightText}
          onChangeText={handleWeightText}
          onBlur={commitWeight}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder={t('setInput.kg')}
          placeholderTextColor={theme.textTertiary}
          selectTextOnFocus
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => repsRef.current?.focus()}
          accessibilityLabel={t('setInput.setWeight', { setNumber })}
        />

        <TextInput
          ref={repsRef}
          style={[styles.input, styles.repsInput, completed && styles.completedInput]}
          value={repsText}
          onChangeText={handleRepsText}
          onBlur={commitReps}
          keyboardType="number-pad"
          placeholder={t('setInput.reps')}
          placeholderTextColor={theme.textTertiary}
          selectTextOnFocus
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => rpeRef.current?.focus()}
          accessibilityLabel={t('setInput.setReps', { setNumber })}
        />

        <TextInput
          ref={rpeRef}
          style={[styles.input, styles.rpeInput, completed && styles.completedInput, rpeMissing && styles.rpeRequiredInput]}
          value={rpeText}
          onChangeText={handleRpeText}
          onBlur={commitRpe}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder={rpeRequired ? t('setInput.rpeRequired') : t('setInput.rpe')}
          placeholderTextColor={rpeMissing ? theme.warning : theme.textTertiary}
          accessibilityLabel={t('setInput.setRpe', { setNumber })}
        />

        <Pressable
          style={styles.completeButton}
          onPress={() => { flushPendingInputs(); onUpdate('completed', !completed); }}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: completed }}
          accessibilityLabel={completed ? t('setInput.setUncomplete', { setNumber }) : t('setInput.setComplete', { setNumber })}
        >
          <CompletionBadge completed={completed} size="md" />
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(theme: ReturnType<typeof useThemeColors>) {
  return StyleSheet.create({
    container: {
      width: '100%',
      alignSelf: 'stretch',
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surface,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      marginBottom: spacing.sm,
    },
    containerCompleted: {
      backgroundColor: theme.successSoft,
      borderColor: theme.successBorder,
    },
    containerWarmup: {
      opacity: 0.78,
    },
    hintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 6,
      gap: 6,
    },
    plannedSummary: {
      flexShrink: 1,
      minWidth: 0,
      fontSize: 12,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    filmBadge: {
      flexShrink: 0,
      fontSize: 11,
      fontWeight: '600',
      color: theme.warning,
      backgroundColor: theme.warningSoft,
      borderWidth: 1,
      borderColor: theme.warningBorder,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    setLabelCol: {
      minWidth: 28,
      flexShrink: 0,
      alignItems: 'center',
      justifyContent: 'center',
    },
    setLabel: {
      fontSize: 13,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
      color: theme.primary,
    },
    setLabelCompleted: {
      color: theme.success,
    },
    input: {
      minWidth: 0,
      minHeight: 44,
      fontSize: 16,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      textAlign: 'center',
      textAlignVertical: 'center',
      color: theme.textPrimary,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      borderRadius: radius.md,
      paddingVertical: 0,
    },
    weightInput: {
      flex: 1.35,
      paddingHorizontal: 6,
    },
    repsInput: {
      flex: 1,
      paddingHorizontal: 4,
    },
    rpeInput: {
      flex: 0.95,
      paddingHorizontal: 4,
    },
    completedInput: {
      backgroundColor: theme.surface,
      borderColor: theme.successBorder,
    },
    rpeRequiredInput: {
      borderColor: theme.warningBorder,
      backgroundColor: theme.warningSoft,
    },
    completeButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
  });
}
