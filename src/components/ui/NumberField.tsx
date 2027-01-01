import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';

interface NumberFieldProps {
  label: string;
  value: number | null;
  onChangeValue: (val: number | null) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  testID?: string;
}

const POSITIVE_PATTERN = /^\d*\.?\d*$/;
const SIGNED_PATTERN = /^-?\d*\.?\d*$/;

const roundTo = (n: number) => Math.round(n * 1000) / 1000;

export function NumberField({
  label,
  value,
  onChangeValue,
  step = 2.5,
  min,
  max,
  unit,
  testID,
}: NumberFieldProps) {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const colors = useThemeColors();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [textValue, setTextValue] = useState<string>(value !== null ? String(value) : '');

  // Track the latest raw text without making it a dependency of the sync effect,
  // so partially-typed input (e.g. "72.", ".5", "-") is never clobbered.
  const textValueRef = useRef(textValue);
  useEffect(() => {
    textValueRef.current = textValue;
  }, [textValue]);

  // Keep local text in sync with the external value, but only when the user
  // isn't in the middle of a partial decimal/decimal-point entry.
  useEffect(() => {
    const current = textValueRef.current;
    if (value === null) {
      if (current !== '') setTextValue('');
      return;
    }
    if (parseFloat(current) !== value) {
      setTextValue(String(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const clamp = (n: number): number => {
    let next = roundTo(n);
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return roundTo(next);
  };

  const decrement = () => {
    const next = clamp((value ?? 0) - step);
    setTextValue(String(next));
    onChangeValue(next);
  };

  const increment = () => {
    const next = clamp((value ?? 0) + step);
    setTextValue(String(next));
    onChangeValue(next);
  };

  const handleText = (text: string) => {
    if (text === '') {
      setTextValue('');
      onChangeValue(null);
      return;
    }

    const pattern = min !== undefined && min >= 0 ? POSITIVE_PATTERN : SIGNED_PATTERN;
    if (!pattern.test(text)) return;

    setTextValue(text);

    // Wait for the next digit after a bare sign or trailing decimal point.
    if (text === '.' || text === '-' || text === '-.' || text.endsWith('.')) return;

    const n = Number(text);
    if (!Number.isFinite(n)) return;

    // Out-of-range intermediate values are allowed while typing; they get
    // clamped (or rejected) on blur.
    if (min !== undefined && n < min) return;
    if (max !== undefined && n > max) return;

    onChangeValue(n);
  };

  const handleBlur = () => {
    const trimmed = textValue.trim();
    if (trimmed === '') {
      setTextValue('');
      onChangeValue(null);
      return;
    }

    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setTextValue('');
      onChangeValue(null);
      return;
    }

    const clamped = clamp(n);
    setTextValue(String(clamped));
    onChangeValue(clamped);
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <Pressable
          onPress={decrement}
          style={styles.stepper}
          accessibilityRole="button"
          accessibilityLabel={isZh ? `减少${label}` : `Decrease ${label}`}
          testID={testID ? `${testID}-decrement` : undefined}
        >
          <Text style={styles.stepperText}>−</Text>
        </Pressable>
        <View style={styles.inputWrap}>
          <TextInput
            style={styles.input}
            value={textValue}
            onChangeText={handleText}
            onBlur={handleBlur}
            keyboardType="decimal-pad"
            accessibilityLabel={isZh ? `${label}数值` : `${label} value`}
            testID={testID}
          />
          {unit && <Text style={styles.unit}>{unit}</Text>}
        </View>
        <Pressable
          onPress={increment}
          style={styles.stepper}
          accessibilityRole="button"
          accessibilityLabel={isZh ? `增加${label}` : `Increase ${label}`}
          testID={testID ? `${testID}-increment` : undefined}
        >
          <Text style={styles.stepperText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const createStyles = (colors: ColorPalette) =>
  StyleSheet.create({
    container: { marginBottom: spacing.lg },
    label: { ...typography.subhead, color: colors.textSecondary, marginBottom: spacing.xs },
    row: { flexDirection: 'row', alignItems: 'center' },
    stepper: {
      width: 44, height: 44, borderRadius: radius.sm,
      backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center',
      borderWidth: 1, borderColor: colors.borderLight,
    },
    stepperText: { fontSize: 22, color: colors.primary, fontWeight: '600' },
    inputWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginHorizontal: spacing.sm },
    input: { ...typography.title2, color: colors.textPrimary, textAlign: 'center', minWidth: 60, width: 88, minHeight: 44, borderWidth: 1, borderColor: colors.borderLight, borderRadius: radius.md, paddingHorizontal: spacing.md, backgroundColor: colors.surfaceMuted, fontVariant: ['tabular-nums'] },
    unit: { ...typography.subhead, color: colors.textSecondary, marginLeft: spacing.xs },
  });
