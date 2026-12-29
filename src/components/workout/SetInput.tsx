import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { spacing } from '@/src/theme/spacing';
import { radius } from '@/src/theme/radius';

export interface SetInputPendingUpdates {
  actualWeight?: number | null;
  actualReps?: number | null;
  actualRpe?: number | null;
}

export interface SetInputProps {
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
  onCommitCompletion?: (nextCompleted: boolean, pendingUpdates: SetInputPendingUpdates) => void;
  rpeRequired?: boolean;
  isSpotlight?: boolean;
  onFocusSet?: () => void;
  onFocusRpe?: () => void;
  spotlightFooter?: React.ReactNode;
}

export function SetInput({
  setNumber,
  setLabel,
  plannedWeight,
  plannedReps,
  plannedRepRange,
  plannedRpe,
  plannedPercent,
  plannedNotes,
  actualWeight,
  actualReps,
  actualRpe,
  completed,
  isWarmup,
  onUpdate,
  onCommitCompletion,
  rpeRequired,
  isSpotlight = false,
  onFocusSet,
  onFocusRpe,
  spotlightFooter,
}: SetInputProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const [weightText, setWeightText] = useState(actualWeight != null ? String(actualWeight) : '');
  const [repsText, setRepsText] = useState(actualReps != null ? String(actualReps) : '');
  const [rpeText, setRpeText] = useState(actualRpe != null ? String(actualRpe) : '');
  const [checkPopping, setCheckPopping] = useState(false);

  const weightRef = useRef<TextInput>(null);
  const repsRef = useRef<TextInput>(null);
  const rpeRef = useRef<TextInput>(null);
  const weightDirtyRef = useRef(false);
  const repsDirtyRef = useRef(false);
  const rpeDirtyRef = useRef(false);
  const prevCompletedRef = useRef(completed);
  const checkScale = useRef(new Animated.Value(1)).current;

  // Trigger crisp spring pop on completion toggle
  useEffect(() => {
    if (prevCompletedRef.current === completed) return;
    prevCompletedRef.current = completed;
    if (reducedMotion) return;

    if (isWeb) {
      if (completed) {
        setCheckPopping(true);
        const timer = setTimeout(() => setCheckPopping(false), 210);
        return () => clearTimeout(timer);
      }
      return;
    }

    if (completed) {
      checkScale.setValue(0.76);
      Animated.spring(checkScale, {
        toValue: 1,
        useNativeDriver: true,
        bounciness: 12,
        speed: 18,
      }).start();
    }
  }, [checkScale, completed, isWeb, reducedMotion]);

  // Sync from props only when the parsed value actually differs, so intermediate
  // input like "7." is never stripped while typing.
  useEffect(() => {
    if (weightText === '' || weightText === '.') {
      if (actualWeight != null) {
        setWeightText(String(actualWeight));
        weightDirtyRef.current = false;
      }
    } else {
      const parsed = Number(weightText);
      if (!Number.isFinite(parsed) || parsed !== actualWeight) {
        setWeightText(actualWeight != null ? String(actualWeight) : '');
        weightDirtyRef.current = false;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualWeight]);

  useEffect(() => {
    if (repsText === '') {
      if (actualReps != null) {
        setRepsText(String(actualReps));
        repsDirtyRef.current = false;
      }
    } else {
      const parsed = parseInt(repsText, 10);
      if (!Number.isFinite(parsed) || parsed !== actualReps) {
        setRepsText(actualReps != null ? String(actualReps) : '');
        repsDirtyRef.current = false;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualReps]);

  useEffect(() => {
    if (rpeText === '') {
      if (actualRpe != null) {
        setRpeText(String(actualRpe));
        rpeDirtyRef.current = false;
      }
    } else {
      const parsed = Number(rpeText);
      if (!Number.isFinite(parsed) || parsed !== actualRpe) {
        setRpeText(actualRpe != null ? String(actualRpe) : '');
        rpeDirtyRef.current = false;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actualRpe]);

  const handleWeightText = (text: string) => {
    weightDirtyRef.current = true;
    if (!/^\d*\.?\d*$/.test(text)) return;
    setWeightText(text);
  };

  const commitWeight = () => {
    weightDirtyRef.current = false;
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
    repsDirtyRef.current = true;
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
    repsDirtyRef.current = false;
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
    rpeDirtyRef.current = true;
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
    rpeDirtyRef.current = false;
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

  // Collect all pending (unblurred) input values in one pass, mirroring the
  // parsing / clamping / display-text normalization of commitWeight,
  // commitReps and commitRpe — but WITHOUT firing three separate onUpdate
  // calls. Only dirty fields are included so untouched inputs can't overwrite
  // externally-set values. Used by the atomic completion path.
  const collectPendingUpdates = (): SetInputPendingUpdates => {
    const pendingUpdates: SetInputPendingUpdates = {};

    if (weightDirtyRef.current) {
      let nextWeight: number | null;
      if (weightText === '' || weightText === '.') {
        nextWeight = null;
        setWeightText('');
      } else {
        const n = Number(weightText);
        if (Number.isFinite(n)) {
          nextWeight = n;
          setWeightText(String(n));
        } else {
          nextWeight = null;
          setWeightText('');
        }
      }
      weightDirtyRef.current = false;
      pendingUpdates.actualWeight = nextWeight;
    }

    if (repsDirtyRef.current) {
      let nextReps: number | null;
      if (repsText === '') {
        nextReps = null;
        setRepsText('');
      } else {
        const n = parseInt(repsText, 10);
        if (Number.isFinite(n) && n > 0) {
          nextReps = n;
          setRepsText(String(n));
        } else {
          nextReps = null;
          setRepsText('');
        }
      }
      repsDirtyRef.current = false;
      pendingUpdates.actualReps = nextReps;
    }

    if (rpeDirtyRef.current) {
      let nextRpe: number | null;
      if (rpeText === '' || rpeText === '.') {
        nextRpe = null;
        setRpeText('');
      } else {
        const n = Number(rpeText);
        if (Number.isFinite(n)) {
          const clamped = Math.min(10, Math.max(1, Math.round(n * 2) / 2));
          nextRpe = clamped;
          setRpeText(String(clamped));
        } else {
          nextRpe = null;
          setRpeText('');
        }
      }
      rpeDirtyRef.current = false;
      pendingUpdates.actualRpe = nextRpe;
    }

    return pendingUpdates;
  };

  // Single completion toggle path shared by the check button and the
  // spotlight footer's "complete set" button. When the parent opts into the
  // atomic path (onCommitCompletion), pending inputs are handed over in one
  // payload instead of racing with a separate `completed` write.
  const handleToggleComplete = () => {
    if (onCommitCompletion) {
      const pendingUpdates = collectPendingUpdates();
      onCommitCompletion(!completed, pendingUpdates);
      return;
    }
    flushPendingInputs();
    onUpdate('completed', !completed);
  };

  // Build compact planned summary: e.g. "3 次 · 105kg · RPE 5.5 · film"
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
  const filmBadge = Boolean(plannedNotes && plannedNotes.toLowerCase().includes('film'));
  const rpeMissing = Boolean(rpeRequired && actualRpe == null);

  const webContainerStyle: ViewStyle | undefined = isWeb
    ? ({
        transition: reducedMotion
          ? 'none'
          : `background-color 300ms ${MOTION_EASE.smooth}, border-color 300ms ${MOTION_EASE.smooth}, box-shadow 340ms ${MOTION_EASE.smooth}, opacity 260ms ease`,
        ...(isSpotlight
          ? {
              boxShadow: isDark
                ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 14px 36px rgba(0, 0, 0, 0.44)'
                : '0 10px 30px rgba(15, 23, 42, 0.075), 0 2px 6px rgba(15, 23, 42, 0.035)',
            }
          : { boxShadow: 'none' }),
      } as unknown as ViewStyle)
    : undefined;

  const webCheckCircleStyle: ViewStyle | undefined = isWeb
    ? ({
        transition: reducedMotion
          ? 'none'
          : `transform 280ms ${MOTION_EASE.spring}, background-color 240ms ${MOTION_EASE.smooth}, border-color 240ms ${MOTION_EASE.smooth}`,
        transform: checkPopping ? 'scale(1.14)' : 'scale(1)',
      } as unknown as ViewStyle)
    : undefined;

  const webFooterStyle: ViewStyle | undefined = isWeb
    ? ({
        animation: reducedMotion ? 'none' : `ironbaseTabEnter 300ms ${MOTION_EASE.smooth} both`,
      } as unknown as ViewStyle)
    : undefined;

  const rowContent = (
    <>
      {(plannedSummary || filmBadge || isSpotlight) ? (
        <View style={styles.hintRow}>
          {isSpotlight ? <View style={styles.spotlightDot} /> : null}
          {plannedSummary ? (
            <Text style={[styles.plannedSummary, isSpotlight && styles.plannedSummaryActive]} numberOfLines={1}>
              {plannedSummary}
            </Text>
          ) : isSpotlight ? (
            <Text style={[styles.plannedSummary, styles.plannedSummaryActive]} numberOfLines={1}>
              {isZh ? `当前第 ${setNumber} 组` : `Active Set ${setNumber}`}
            </Text>
          ) : null}
          {filmBadge ? (
            <Text style={styles.filmBadge} numberOfLines={1}>
              film
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.inputRow}>
        <Pressable
          onPress={onFocusSet}
          disabled={!onFocusSet}
          style={styles.setLabelCol}
          accessibilityRole={onFocusSet ? 'button' : undefined}
        >
          <Text
            style={[
              styles.setLabel,
              isSpotlight && styles.setLabelSpotlight,
              completed && styles.setLabelCompleted,
            ]}
            numberOfLines={1}
          >
            {labelText}
          </Text>
        </Pressable>

        <TextInput
          ref={weightRef}
          style={[
            styles.input,
            styles.weightInput,
            isSpotlight && styles.spotlightInput,
            completed && styles.completedInput,
          ]}
          value={weightText}
          onChangeText={handleWeightText}
          onFocus={onFocusSet}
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
          style={[
            styles.input,
            styles.repsInput,
            isSpotlight && styles.spotlightInput,
            completed && styles.completedInput,
          ]}
          value={repsText}
          onChangeText={handleRepsText}
          onFocus={onFocusSet}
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
          style={[
            styles.input,
            styles.rpeInput,
            isSpotlight && styles.spotlightInput,
            completed && styles.completedInput,
            rpeMissing && styles.rpeRequiredInput,
          ]}
          value={rpeText}
          onChangeText={handleRpeText}
          onFocus={() => {
            onFocusSet?.();
            onFocusRpe?.();
          }}
          onBlur={commitRpe}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder={rpeRequired ? t('setInput.rpeRequired') : t('setInput.rpe')}
          placeholderTextColor={rpeMissing ? theme.warning : theme.textTertiary}
          accessibilityLabel={t('setInput.setRpe', { setNumber })}
        />

        <Pressable
          style={styles.completeButton}
          onPress={handleToggleComplete}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: completed }}
          accessibilityLabel={
            completed
              ? t('setInput.setUncomplete', { setNumber })
              : t('setInput.setComplete', { setNumber })
          }
        >
          {isWeb ? (
            <View
              style={[
                styles.checkCircle,
                {
                  borderColor: completed ? theme.success : isSpotlight ? theme.primaryBorder : theme.borderStrong,
                  backgroundColor: completed ? theme.success : 'transparent',
                },
                webCheckCircleStyle,
              ]}
            >
              {completed ? <Text style={styles.checkGlyph}>✓</Text> : null}
            </View>
          ) : (
            <Animated.View
              style={[
                styles.checkCircle,
                {
                  borderColor: completed ? theme.success : isSpotlight ? theme.primaryBorder : theme.borderStrong,
                  backgroundColor: completed ? theme.success : 'transparent',
                  transform: [{ scale: checkScale }],
                },
              ]}
            >
              {completed ? <Text style={styles.checkGlyph}>✓</Text> : null}
            </Animated.View>
          )}
        </Pressable>
      </View>

      {isSpotlight && spotlightFooter ? (
        <View style={[styles.spotlightFooterWrap, webFooterStyle]}>{spotlightFooter}</View>
      ) : null}
    </>
  );

  if (!isSpotlight && onFocusSet) {
    return (
      <Pressable
        onPress={onFocusSet}
        style={[
          styles.calmRow,
          completed && styles.calmRowCompleted,
          isWarmup && styles.rowWarmup,
          webContainerStyle,
        ]}
      >
        {rowContent}
      </Pressable>
    );
  }

  return (
    <View
      style={[
        isSpotlight ? styles.spotlightIsland : styles.calmRow,
        !isSpotlight && completed && styles.calmRowCompleted,
        isWarmup && !isSpotlight && styles.rowWarmup,
        webContainerStyle,
      ]}
    >
      {rowContent}
    </View>
  );
}

function createStyles(theme: ReturnType<typeof useThemeColors>, isDark: boolean) {
  return StyleSheet.create({
    spotlightIsland: {
      width: '100%',
      alignSelf: 'stretch',
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surface,
      paddingHorizontal: spacing.md - 2,
      paddingVertical: spacing.md - 2,
      marginVertical: 4,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 3,
    },
    calmRow: {
      width: '100%',
      alignSelf: 'stretch',
      borderRadius: radius.lg,
      backgroundColor: 'transparent',
      paddingHorizontal: spacing.xs + 2,
      paddingVertical: spacing.xs + 2,
      marginVertical: 2,
    },
    calmRowCompleted: {
      opacity: 0.58,
    },
    rowWarmup: {
      opacity: 0.74,
    },
    hintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
      gap: 6,
      paddingHorizontal: 2,
    },
    spotlightDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
      backgroundColor: theme.primary,
    },
    plannedSummary: {
      flexShrink: 1,
      minWidth: 0,
      fontSize: 12,
      fontWeight: '600',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    plannedSummaryActive: {
      color: theme.textSecondary,
    },
    filmBadge: {
      flexShrink: 0,
      fontSize: 11,
      fontWeight: '700',
      color: theme.warning,
      backgroundColor: theme.warningSoft,
      borderWidth: 1,
      borderColor: theme.warningBorder,
      borderRadius: radius.xs,
      paddingHorizontal: 7,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    setLabelCol: {
      minWidth: 28,
      minHeight: 44,
      flexShrink: 0,
      alignItems: 'center',
      justifyContent: 'center',
    },
    setLabel: {
      fontSize: 13,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      color: theme.textSecondary,
    },
    setLabelSpotlight: {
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
    spotlightInput: {
      minHeight: 44,
      fontSize: 16,
      borderColor: isDark ? theme.border : theme.borderLight,
    },
    weightInput: {
      flex: 1.35,
      paddingHorizontal: 8,
    },
    repsInput: {
      flex: 1,
      paddingHorizontal: 6,
    },
    rpeInput: {
      flex: 0.95,
      paddingHorizontal: 6,
    },
    completedInput: {
      backgroundColor: theme.surfaceMuted,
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
    checkCircle: {
      width: 36,
      height: 36,
      borderRadius: radius.full,
      borderWidth: 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkGlyph: {
      color: '#FFFFFF',
      fontSize: 17,
      fontWeight: '700',
      lineHeight: 19,
    },
    spotlightFooterWrap: {
      marginTop: spacing.sm + 2,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
  });
}
