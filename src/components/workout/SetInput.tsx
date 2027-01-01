import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Keyboard,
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
import {
  BarbellPlateVisualizer,
  type EquipmentVisualizerMode,
} from './BarbellPlateVisualizer';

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
  /** Quick-adjust ±2.5kg / ±1 rep gym controls (defaults to enabled on active spotlight sets). */
  showQuickSteppers?: boolean;
  weightStep?: number;
  repStep?: number;
  /** Collapsible compact IPF BarbellPlateVisualizer toggle (defaults to enabled on active spotlight sets). */
  showPlateVisualizerToggle?: boolean;
  defaultPlateVisualizerOpen?: boolean;
  equipment?: EquipmentVisualizerMode;
  barKg?: number;
}

const roundStep = (val: number): number => Math.round(val * 100) / 100;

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
  showQuickSteppers,
  weightStep = 2.5,
  repStep = 1,
  showPlateVisualizerToggle,
  defaultPlateVisualizerOpen = false,
  equipment = 'barbell',
  barKg = 20,
}: SetInputProps) {
  const { t, i18n } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const [weightText, setWeightText] = useState(actualWeight != null ? String(actualWeight) : '');
  const [repsText, setRepsText] = useState(actualReps != null ? String(actualReps) : '');
  const [rpeText, setRpeText] = useState(actualRpe != null ? String(actualRpe) : '');
  const [checkPopping, setCheckPopping] = useState(false);
  const [platesOpen, setPlatesOpen] = useState(defaultPlateVisualizerOpen);

  const weightRef = useRef<TextInput>(null);
  const repsRef = useRef<TextInput>(null);
  const rpeRef = useRef<TextInput>(null);
  const weightDirtyRef = useRef(false);
  const repsDirtyRef = useRef(false);
  const rpeDirtyRef = useRef(false);
  const prevCompletedRef = useRef(completed);
  const checkScale = useRef(new Animated.Value(1)).current;
  const footerWrapRef = useRef<View>(null);

  useEffect(() => {
    if (!platesOpen || !isWeb) return;
    const raf = requestAnimationFrame(() => {
      const el = footerWrapRef.current as unknown as { scrollIntoView?: (opts: ScrollIntoViewOptions) => void } | null;
      el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [platesOpen, isWeb]);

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

  const resolveCurrentNumericWeight = (): number => {
    const typed = Number(weightText);
    if (weightText !== '' && weightText !== '.' && Number.isFinite(typed)) {
      return typed;
    }
    if (typeof actualWeight === 'number' && Number.isFinite(actualWeight)) {
      return actualWeight;
    }
    if (typeof plannedWeight === 'number' && Number.isFinite(plannedWeight)) {
      return plannedWeight;
    }
    return barKg;
  };

  const resolveCurrentNumericReps = (): number => {
    const typed = parseInt(repsText, 10);
    if (repsText !== '' && Number.isFinite(typed) && typed > 0) {
      return typed;
    }
    if (typeof actualReps === 'number' && Number.isFinite(actualReps) && actualReps > 0) {
      return actualReps;
    }
    if (typeof plannedReps === 'number' && Number.isFinite(plannedReps) && plannedReps > 0) {
      return plannedReps;
    }
    return 5;
  };

  const handleAdjustWeight = (delta: number) => {
    const next = Math.max(0, roundStep(resolveCurrentNumericWeight() + delta));
    weightDirtyRef.current = false;
    setWeightText(String(next));
    onUpdate('actualWeight', next);
  };

  const handleAdjustReps = (delta: number) => {
    const next = Math.max(1, Math.round(resolveCurrentNumericReps() + delta));
    repsDirtyRef.current = false;
    setRepsText(String(next));
    onUpdate('actualReps', next);
  };

  const handlePressTouchRpe = () => {
    weightRef.current?.blur();
    repsRef.current?.blur();
    Keyboard.dismiss();
    onFocusSet?.();
    onFocusRpe?.();
  };

  const flushPendingInputs = () => {
    commitWeight();
    commitReps();
    commitRpe();
  };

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

  const handleToggleComplete = () => {
    if (onCommitCompletion) {
      const pendingUpdates = collectPendingUpdates();
      onCommitCompletion(!completed, pendingUpdates);
      return;
    }
    flushPendingInputs();
    onUpdate('completed', !completed);
  };

  const langStr = (i18n?.resolvedLanguage ?? i18n?.language ?? '').toLowerCase();
  const isZh = t('common.reps') === '次' || langStr.startsWith('zh');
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

  const effectiveQuickSteppers = showQuickSteppers ?? (isSpotlight && !completed);
  const effectivePlateToggle = showPlateVisualizerToggle ?? (isSpotlight && !completed);
  const previewWeightKg = (() => {
    const typed = Number(weightText);
    if (weightText !== '' && weightText !== '.' && Number.isFinite(typed) && typed > 0) {
      return typed;
    }
    if (typeof actualWeight === 'number' && Number.isFinite(actualWeight) && actualWeight > 0) {
      return actualWeight;
    }
    if (typeof plannedWeight === 'number' && Number.isFinite(plannedWeight) && plannedWeight > 0) {
      return plannedWeight;
    }
    return null;
  })();

  // Rule 20: Dark mode uses surface elevation + 1px top highlight without heavy black drop shadow.
  const webContainerStyle: ViewStyle | undefined = isWeb
    ? ({
        transition: reducedMotion
          ? 'none'
          : `background-color 300ms ${MOTION_EASE.smooth}, border-color 300ms ${MOTION_EASE.smooth}, box-shadow 340ms ${MOTION_EASE.smooth}, opacity 260ms ease`,
        ...(isSpotlight
          ? {
              boxShadow: isDark
                ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08)'
                : '0 4px 16px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.03)',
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

  const rpePlaceholderText = rpeRequired ? t('setInput.rpeRequired') : t('setInput.rpe');
  const formattedTouchRpe =
    actualRpe != null
      ? Number.isInteger(actualRpe)
        ? String(actualRpe)
        : actualRpe.toFixed(1)
      : rpeText !== ''
        ? rpeText
        : null;

  const rowContent = (
    <>
      {plannedSummary || filmBadge || isSpotlight ? (
        <View style={styles.hintRow}>
          {isSpotlight ? <View style={styles.spotlightDot} /> : null}
          {plannedSummary ? (
            <Text
              style={[styles.plannedSummary, isSpotlight && styles.plannedSummaryActive]}
              numberOfLines={1}
            >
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
          returnKeyType={onFocusRpe ? 'done' : 'next'}
          blurOnSubmit={Boolean(onFocusRpe)}
          onSubmitEditing={() => {
            if (onFocusRpe) {
              handlePressTouchRpe();
            } else {
              rpeRef.current?.focus();
            }
          }}
          accessibilityLabel={t('setInput.setReps', { setNumber })}
        />

        {onFocusRpe ? (
          <Pressable
            onPress={handlePressTouchRpe}
            accessibilityRole="button"
            accessibilityLabel={t('setInput.setRpe', { setNumber })}
            testID={`set-input-rpe-trigger-${setNumber}`}
            style={({ pressed }) => [
              styles.input,
              styles.rpeInput,
              styles.rpeTriggerButton,
              isSpotlight && styles.spotlightInput,
              completed && styles.completedInput,
              rpeMissing && styles.rpeRequiredInput,
              pressed && styles.stepperPressed,
            ]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.rpeTriggerText,
                formattedTouchRpe == null && {
                  color: rpeMissing ? theme.warning : theme.textTertiary,
                  fontWeight: '400',
                },
              ]}
            >
              {formattedTouchRpe ?? rpePlaceholderText}
            </Text>
          </Pressable>
        ) : (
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
            onFocus={onFocusSet}
            onBlur={commitRpe}
            keyboardType="decimal-pad"
            inputMode="decimal"
            placeholder={rpePlaceholderText}
            placeholderTextColor={rpeMissing ? theme.warning : theme.textTertiary}
            accessibilityLabel={t('setInput.setRpe', { setNumber })}
          />
        )}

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
                  borderColor: completed
                    ? theme.success
                    : isSpotlight
                      ? theme.primaryBorder
                      : theme.borderStrong,
                  backgroundColor: completed ? theme.success : 'transparent',
                },
                webCheckCircleStyle,
              ]}
            >
              {completed ? (
                <Text style={[styles.checkGlyph, { color: theme.primaryText }]}>✓</Text>
              ) : null}
            </View>
          ) : (
            <Animated.View
              style={[
                styles.checkCircle,
                {
                  borderColor: completed
                    ? theme.success
                    : isSpotlight
                      ? theme.primaryBorder
                      : theme.borderStrong,
                  backgroundColor: completed ? theme.success : 'transparent',
                  transform: [{ scale: checkScale }],
                },
              ]}
            >
              {completed ? (
                <Text style={[styles.checkGlyph, { color: theme.primaryText }]}>✓</Text>
              ) : null}
            </Animated.View>
          )}
        </Pressable>
      </View>

      {effectiveQuickSteppers || effectivePlateToggle ? (
        <View style={styles.quickAdjustRow} testID={`set-input-quick-bar-${setNumber}`}>
          {effectiveQuickSteppers ? (
            <>
              <View style={styles.stepperGroup}>
                <Pressable
                  onPress={() => handleAdjustWeight(-weightStep)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? `第${setNumber}组减重${weightStep}公斤` : `Decrease set ${setNumber} weight by ${weightStep}kg`
                  }
                  testID={`set-input-weight-minus-${setNumber}`}
                  style={({ pressed }) => [styles.quickStepperBtn, pressed && styles.stepperPressed]}
                >
                  <Text style={styles.quickStepperText}>{`-${weightStep}`}</Text>
                </Pressable>
                <Pressable
                  onPress={() => handleAdjustWeight(weightStep)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? `第${setNumber}组加重${weightStep}公斤` : `Increase set ${setNumber} weight by ${weightStep}kg`
                  }
                  testID={`set-input-weight-plus-${setNumber}`}
                  style={({ pressed }) => [styles.quickStepperBtn, pressed && styles.stepperPressed]}
                >
                  <Text style={styles.quickStepperText}>{`+${weightStep}`}</Text>
                </Pressable>
              </View>

              <View style={styles.stepperGroup}>
                <Pressable
                  onPress={() => handleAdjustReps(-repStep)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? `第${setNumber}组减少${repStep}次` : `Decrease set ${setNumber} reps by ${repStep}`
                  }
                  testID={`set-input-reps-minus-${setNumber}`}
                  style={({ pressed }) => [styles.quickStepperBtn, pressed && styles.stepperPressed]}
                >
                  <Text style={styles.quickStepperText}>{`-${repStep}`}</Text>
                </Pressable>
                <Pressable
                  onPress={() => handleAdjustReps(repStep)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isZh ? `第${setNumber}组增加${repStep}次` : `Increase set ${setNumber} reps by ${repStep}`
                  }
                  testID={`set-input-reps-plus-${setNumber}`}
                  style={({ pressed }) => [styles.quickStepperBtn, pressed && styles.stepperPressed]}
                >
                  <Text style={styles.quickStepperText}>{`+${repStep}`}</Text>
                </Pressable>
              </View>
            </>
          ) : null}

          {effectivePlateToggle ? (
            <Pressable
              onPress={() => setPlatesOpen((prev) => !prev)}
              accessibilityRole="button"
              accessibilityState={{ expanded: platesOpen }}
              accessibilityLabel={isZh ? '切换杠铃配片预览' : 'Toggle barbell plate preview'}
              testID={`set-input-plates-toggle-${setNumber}`}
              style={({ pressed }) => [
                styles.plateToggleBtn,
                platesOpen && styles.plateToggleBtnActive,
                pressed && styles.stepperPressed,
              ]}
            >
              <Text
                style={[styles.plateToggleText, platesOpen && styles.plateToggleTextActive]}
                numberOfLines={1}
              >
                {isZh ? '配片' : 'Plates'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {effectivePlateToggle && platesOpen ? (
        <View style={styles.platePreviewWrap} testID={`set-input-plates-panel-${setNumber}`}>
          <BarbellPlateVisualizer
            weightKg={previewWeightKg}
            barKg={barKg}
            equipment={equipment}
            compact
            isZh={isZh}
            variant="well"
          />
        </View>
      ) : null}

      {isSpotlight && spotlightFooter ? (
        <View ref={footerWrapRef} style={[styles.spotlightFooterWrap, webFooterStyle]}>{spotlightFooter}</View>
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
      borderColor: isDark ? theme.borderStrong : theme.border,
      backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      marginVertical: spacing.xs,
      ...(isDark
        ? {}
        : {
            shadowColor: theme.shadow,
            shadowOffset: { width: 0, height: 4 },
            shadowOpacity: 1,
            shadowRadius: 14,
            elevation: 1,
          }),
    },
    calmRow: {
      width: '100%',
      alignSelf: 'stretch',
      borderRadius: radius.lg,
      backgroundColor: 'transparent',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
      marginVertical: spacing.xs,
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
      marginBottom: spacing.sm,
      gap: spacing.sm,
      paddingHorizontal: spacing.xs,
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
      fontWeight: '600',
      color: theme.warning,
      backgroundColor: theme.warningSoft,
      borderWidth: 1,
      borderColor: theme.warningBorder,
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    setLabelCol: {
      minWidth: 32,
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
      paddingHorizontal: spacing.sm,
    },
    repsInput: {
      flex: 1,
      paddingHorizontal: spacing.sm,
    },
    rpeInput: {
      flex: 0.95,
      paddingHorizontal: spacing.sm,
    },
    rpeTriggerButton: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    rpeTriggerText: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
      textAlign: 'center',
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
      fontSize: 17,
      fontWeight: '700',
      lineHeight: 19,
    },
    quickAdjustRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    stepperGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    quickStepperBtn: {
      minWidth: 48,
      minHeight: 44,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    quickStepperText: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    plateToggleBtn: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 'auto',
    },
    plateToggleBtnActive: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    plateToggleText: {
      fontSize: 13,
      fontWeight: '600',
      color: theme.textSecondary,
    },
    plateToggleTextActive: {
      color: theme.primary,
    },
    stepperPressed: {
      opacity: 0.78,
    },
    platePreviewWrap: {
      marginTop: spacing.sm,
    },
    spotlightFooterWrap: {
      marginTop: spacing.md,
      paddingTop: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
  });
}
