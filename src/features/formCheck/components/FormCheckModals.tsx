import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Button } from '@/src/components/ui/Button';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';

/* ------------------------------------------------------------------ */
/* constants + helpers                                                 */
/* ------------------------------------------------------------------ */

type Locale = 'zh' | 'en';

const PLATE_MM = 450;
const MIN_PLATE_PX = 30;
const MAX_PLATE_PX = 180;
const PLATE_STEP = 1;
const DEFAULT_PLATE_PX = 90;

const MIN_REPS = 0;
const MAX_REPS = 99;

function t(locale: Locale, zh: string, en: string): string {
  return locale === 'zh' ? zh : en;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizePlatePx(value: number): number {
  const safe = Number.isFinite(value) && value > 0 ? value : DEFAULT_PLATE_PX;
  return clamp(Math.round(safe), MIN_PLATE_PX, MAX_PLATE_PX);
}

function normalizeReps(value: number): number {
  const safe = Number.isFinite(value) ? value : 0;
  return clamp(Math.round(safe), MIN_REPS, MAX_REPS);
}

function formatRpe(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/* ------------------------------------------------------------------ */
/* web-only range slider                                               */
/* ------------------------------------------------------------------ */

interface WebRangeSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  accentColor: string;
  onChange: (value: number) => void;
}

function WebRangeSlider({
  value,
  min,
  max,
  step = 1,
  accentColor,
  onChange,
}: WebRangeSliderProps) {
  if (Platform.OS !== 'web') return null;

  return React.createElement('input' as any, {
    type: 'range',
    min,
    max,
    step,
    value,
    'aria-label': 'plate diameter in pixels',
    onChange: (event: { target?: { value?: string } }) => {
      const next = Number(event?.target?.value);
      if (Number.isFinite(next)) onChange(next);
    },
    style: {
      width: '100%',
      height: 28,
      margin: 0,
      padding: 0,
      accentColor,
      backgroundColor: 'transparent',
      cursor: 'pointer',
      outline: 'none',
    },
  });
}

/* ------------------------------------------------------------------ */
/* PlateCalibratorModal                                                */
/* ------------------------------------------------------------------ */

export interface PlateCalibratorModalProps {
  visible: boolean;
  initialPlatePx: number;
  locale: 'zh' | 'en';
  onClose: () => void;
  onApply: (platePx: number) => void;
  onClear: () => void;
}

export function PlateCalibratorModal({
  visible,
  initialPlatePx,
  locale,
  onClose,
  onApply,
  onClear,
}: PlateCalibratorModalProps) {
  const theme = useThemeColors();
  const [platePx, setPlatePx] = useState<number>(() => normalizePlatePx(initialPlatePx));

  useEffect(() => {
    if (visible) {
      setPlatePx(normalizePlatePx(initialPlatePx));
    }
  }, [visible, initialPlatePx]);

  const nudge = useCallback((delta: number) => {
    setPlatePx((prev) => clamp(prev + delta, MIN_PLATE_PX, MAX_PLATE_PX));
  }, []);

  const handleSlide = useCallback((next: number) => {
    setPlatePx(clamp(Math.round(next), MIN_PLATE_PX, MAX_PLATE_PX));
  }, []);

  const handleApply = useCallback(() => {
    onApply(platePx);
  }, [onApply, platePx]);

  const mmPerPx = PLATE_MM / platePx;
  const closeLabel = t(locale, '关闭', 'Close');

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.surface,
              borderColor: theme.borderLight,
              shadowColor: theme.shadowMedium,
            },
          ]}
        >
          <View style={styles.sheetHeader}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.sheetTitle, { color: theme.textPrimary }]}>
                {t(locale, '杠铃片标定', 'Plate calibration')}
              </Text>
              <Text style={[styles.sheetCaption, { color: theme.textSecondary }]}>
                {t(
                  locale,
                  '调整虚线圆，使其与画面中杠铃片外缘对齐。',
                  'Resize the dashed circle until it hugs the plate rim on screen.',
                )}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              style={[
                styles.closeBtn,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.closeGlyph, { color: theme.textSecondary }]}>✕</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.sheetScroll}
            contentContainerStyle={styles.sheetBody}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            <View
              style={[
                styles.previewWell,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
              ]}
            >
              <View
                style={[
                  styles.previewCircle,
                  {
                    width: platePx,
                    height: platePx,
                    borderRadius: platePx / 2,
                    borderColor: theme.primary,
                  },
                ]}
              />
              <View style={[styles.previewDot, { backgroundColor: theme.primary }]} />
              <View
                style={[
                  styles.previewBadge,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <Text style={[styles.previewBadgeText, { color: theme.textSecondary }]}>
                  {`Ø ${platePx} px`}
                </Text>
              </View>
            </View>

            <View style={styles.stepperRow}>
              <Button
                title="−"
                variant="secondary"
                size="sm"
                onPress={() => nudge(-PLATE_STEP)}
                disabled={platePx <= MIN_PLATE_PX}
                style={styles.stepButton}
                testID="plate-px-minus"
              />
              <View style={styles.stepperCenter}>
                <Text style={[styles.stepperValue, { color: theme.textPrimary }]}>
                  {`${platePx} px`}
                </Text>
                <Text style={[styles.stepperHint, { color: theme.textTertiary }]}>
                  {`${MIN_PLATE_PX}–${MAX_PLATE_PX} px`}
                </Text>
              </View>
              <Button
                title="+"
                variant="secondary"
                size="sm"
                onPress={() => nudge(PLATE_STEP)}
                disabled={platePx >= MAX_PLATE_PX}
                style={styles.stepButton}
                testID="plate-px-plus"
              />
            </View>

            {Platform.OS === 'web' ? (
              <View style={styles.sliderWrap}>
                <WebRangeSlider
                  value={platePx}
                  min={MIN_PLATE_PX}
                  max={MAX_PLATE_PX}
                  step={PLATE_STEP}
                  accentColor={theme.primary}
                  onChange={handleSlide}
                />
              </View>
            ) : null}

            <View
              style={[
                styles.scaleCard,
                { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
              ]}
            >
              <View style={styles.scaleMeta}>
                <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>
                  {t(locale, '比例尺', 'Scale')}
                </Text>
                <Text style={[styles.scaleFormula, { color: theme.textTertiary }]}>
                  {`${PLATE_MM} mm ÷ ${platePx} px`}
                </Text>
              </View>
              <View style={styles.scaleValueRow}>
                <Text style={[styles.scaleValue, { color: theme.primary }]}>
                  {mmPerPx.toFixed(2)}
                </Text>
                <Text style={[styles.scaleUnit, { color: theme.primary }]}> mm/px</Text>
              </View>
            </View>
          </ScrollView>

          <View style={styles.footerRow}>
            <Button
              title={t(locale, '恢复免标定', 'Reset to auto')}
              variant="secondary"
              onPress={onClear}
              style={styles.footerCell}
              testID="plate-calibrator-clear"
            />
            <Button
              title={t(locale, '应用并显示 m/s', 'Apply & show m/s')}
              variant="primary"
              onPress={handleApply}
              style={styles.footerCell}
              testID="plate-calibrator-apply"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* BackfillConfirmModal                                                */
/* ------------------------------------------------------------------ */

export interface BackfillConfirmModalProps {
  visible: boolean;
  setLabel: string;
  initialReps: number;
  suggestedRpe: number | null;
  notePreview: string;
  hasTargetSet: boolean;
  saving: boolean;
  locale: 'zh' | 'en';
  onClose: () => void;
  onConfirm: (payload: { reps: number; applyRpe: boolean }) => void;
}

export function BackfillConfirmModal({
  visible,
  setLabel,
  initialReps,
  suggestedRpe,
  notePreview,
  hasTargetSet,
  saving,
  locale,
  onClose,
  onConfirm,
}: BackfillConfirmModalProps) {
  const theme = useThemeColors();
  const [reps, setReps] = useState<number>(() => normalizeReps(initialReps));
  const [applyRpe, setApplyRpe] = useState<boolean>(false);

  useEffect(() => {
    if (!visible) return;
    setReps(normalizeReps(initialReps));
    setApplyRpe(false);
  }, [visible, initialReps, setLabel]);

  useEffect(() => {
    if (suggestedRpe === null) setApplyRpe(false);
  }, [suggestedRpe]);

  const canApplyRpe = suggestedRpe !== null;
  const canNudgeDown = !saving && reps > MIN_REPS;
  const canNudgeUp = !saving && reps < MAX_REPS;

  const handleConfirm = useCallback(() => {
    if (saving) return;
    onConfirm({ reps, applyRpe: applyRpe && canonicalAppliedRpe(suggestedRpe) });
  }, [applyRpe, onConfirm, reps, saving, suggestedRpe]);

  const previewNote = useMemo(() => {
    const trimmed = (notePreview ?? '').trim();
    if (!trimmed) return '[Form]';
    return trimmed.startsWith('[Form]') ? trimmed : `[Form] ${trimmed}`;
  }, [notePreview]);

  const closeLabel = t(locale, '关闭', 'Close');

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={saving ? undefined : onClose}
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.surface,
              borderColor: theme.borderLight,
              shadowColor: theme.shadowMedium,
            },
          ]}
        >
          <View style={styles.sheetHeader}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.sheetTitle, { color: theme.textPrimary }]}>
                {t(locale, '回填确认', 'Backfill confirmation')}
              </Text>
              <Text style={[styles.sheetCaption, { color: theme.textSecondary }]}>
                {hasTargetSet
                  ? t(
                      locale,
                      '已匹配目标组，默认预填目标次数。',
                      'Target set matched — reps pre-filled from target.',
                    )
                  : t(
                      locale,
                      '未匹配目标组，请手动确认次数。',
                      'No target set matched — confirm reps manually.',
                    )}
              </Text>
            </View>
            <Pressable
              onPress={saving ? undefined : onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              style={[
                styles.closeBtn,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.closeGlyph, { color: theme.textSecondary }]}>✕</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.sheetScroll}
            contentContainerStyle={styles.sheetBody}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            <View
              style={[
                styles.setPill,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[styles.setPillText, { color: theme.textPrimary }]}
              >
                {setLabel}
              </Text>
            </View>

            <View style={styles.repsRow}>
              <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>
                {t(locale, '次数', 'Reps')}
              </Text>
              <View style={styles.repsStepper}>
                <Button
                  title="−"
                  variant="secondary"
                  size="sm"
                  onPress={() => setReps((prev) => clamp(prev - 1, MIN_REPS, MAX_REPS))}
                  disabled={!canNudgeDown}
                  style={styles.stepButton}
                  testID="backfill-reps-minus"
                />
                <Text style={[styles.repsValue, { color: theme.textPrimary }]}>{reps}</Text>
                <Button
                  title="+"
                  variant="secondary"
                  size="sm"
                  onPress={() => setReps((prev) => clamp(prev + 1, MIN_REPS, MAX_REPS))}
                  disabled={!canNudgeUp}
                  style={styles.stepButton}
                  testID="backfill-reps-plus"
                />
              </View>
            </View>

            <Pressable
              onPress={() => (canApplyRpe && !saving ? setApplyRpe((prev) => !prev) : undefined)}
              disabled={!canApplyRpe || saving}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: applyRpe && canApplyRpe, disabled: !canApplyRpe || saving }}
              accessibilityLabel={t(locale, '同时写入建议 RPE', 'Also write suggested RPE')}
              style={styles.checkboxRow}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    borderColor: applyRpe && canApplyRpe ? theme.primary : theme.borderStrong,
                    backgroundColor: applyRpe && canApplyRpe ? theme.primary : 'transparent',
                  },
                ]}
              >
                {applyRpe && canApplyRpe ? (
                  <Text style={[styles.checkGlyph, { color: theme.primaryText }]}>✓</Text>
                ) : null}
              </View>
              <View style={styles.checkboxTextWrap}>
                <Text
                  style={[
                    styles.checkboxLabel,
                    { color: canApplyRpe ? theme.textPrimary : theme.textTertiary },
                  ]}
                >
                  {t(locale, '同时写入建议 RPE', 'Also write suggested RPE')}
                </Text>
                <Text style={[styles.checkboxHint, { color: theme.textTertiary }]}>
                  {canApplyRpe
                    ? t(
                        locale,
                        `将把 actualRpe 更新为 ${formatRpe(suggestedRpe as number)}`,
                        `Sets actualRpe to ${formatRpe(suggestedRpe as number)}`,
                      )
                    : t(locale, '本次没有可用的 RPE 建议', 'No RPE suggestion available')}
                </Text>
              </View>
              {canApplyRpe ? (
                <View
                  style={[
                    styles.rpeChip,
                    { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
                  ]}
                >
                  <Text style={[styles.rpeChipText, { color: theme.accent }]}>
                    {`RPE ${formatRpe(suggestedRpe as number)}`}
                  </Text>
                </View>
              ) : null}
            </Pressable>

            <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>
              {t(locale, '备注预览', 'Note preview')}
            </Text>
            <View
              style={[
                styles.noteBox,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.noteText, { color: theme.textPrimary }]}>{previewNote}</Text>
            </View>
          </ScrollView>

          <View style={styles.footerRow}>
            <Button
              title={t(locale, '取消', 'Cancel')}
              variant="secondary"
              onPress={onClose}
              disabled={saving}
              style={styles.footerCell}
              testID="backfill-cancel"
            />
            <Button
              title={t(locale, '确认写入', 'Confirm write')}
              variant="primary"
              onPress={handleConfirm}
              loading={saving}
              disabled={saving}
              style={styles.footerCell}
              testID="backfill-confirm"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function canonicalAppliedRpe(suggestedRpe: number | null): boolean {
  return suggestedRpe !== null;
}

/* ------------------------------------------------------------------ */
/* styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  sheet: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '88%',
    borderRadius: radius.xl,
    borderWidth: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
    shadowOpacity: 0.24,
    shadowOffset: { width: 0, height: 16 },
    shadowRadius: 28,
    elevation: 12,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  headerTextWrap: {
    flex: 1,
    paddingRight: spacing.md,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  sheetCaption: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeGlyph: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '700',
  },
  sheetScroll: {
    flexShrink: 1,
    marginTop: spacing.md,
  },
  sheetBody: {
    paddingBottom: spacing.xs,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },

  /* plate calibrator */
  previewWell: {
    height: 216,
    borderRadius: radius.lg,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  previewCircle: {
    borderWidth: 2,
    borderStyle: 'dashed',
  },
  previewDot: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: radius.full,
    opacity: 0.4,
  },
  previewBadge: {
    position: 'absolute',
    bottom: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.xs,
    borderWidth: 1,
  },
  previewBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stepperRow: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stepButton: {
    width: 56,
    paddingHorizontal: 0,
  },
  stepperCenter: {
    flex: 1,
    alignItems: 'center',
  },
  stepperValue: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  stepperHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: '600',
  },
  sliderWrap: {
    marginTop: spacing.sm,
  },
  scaleCard: {
    marginTop: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  scaleMeta: {
    flex: 1,
    paddingRight: spacing.sm,
  },
  scaleFormula: {
    marginTop: 3,
    fontSize: 11,
    fontWeight: '600',
  },
  scaleValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  scaleValue: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  scaleUnit: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* backfill */
  setPill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  setPillText: {
    fontSize: 13,
    fontWeight: '600',
  },
  repsRow: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  repsStepper: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  repsValue: {
    minWidth: 44,
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  checkboxRow: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: radius.xs,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm,
  },
  checkGlyph: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '700',
  },
  checkboxTextWrap: {
    flex: 1,
    paddingRight: spacing.sm,
  },
  checkboxLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  checkboxHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: '500',
  },
  rpeChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.xs,
    borderWidth: 1,
  },
  rpeChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  noteBox: {
    marginTop: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
  },
  noteText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '500',
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },

  /* footer */
  footerRow: {
    marginTop: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  footerCell: {
    flex: 1,
  },
});
