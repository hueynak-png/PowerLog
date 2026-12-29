import { createElement, useMemo } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { AnimatedSheet, Button, Card, NumberField, SafeAreaView, SectionHeader, TextField } from '@/src/components/ui';
import type { Program, ProgramDay } from '@/src/domain/types';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import { matchBlacklistedExercise } from '@/src/services/athleteCoachContextService';
import type { CurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

import {
  equipmentOptions,
  experienceOptions,
  goalTypeOptions,
  ImportedPlanPreview,
  intensityOptions,
  limitationOptions,
  MultiSelectChips,
  parsedPlanToImportedPlan,
  progressionOptions,
  SelectChips,
  volumeOptions,
  weakPointOptions,
  type ExperienceLevel,
  type GoalType,
  type IntensityPreference,
  type ProgressionStyle,
  type VolumeTolerance,
} from './ProgramFormControls';

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;

function normalizeWeekdays(days: number[]): number[] {
  const unique = Array.from(new Set(days)).filter(
    (d) => Number.isInteger(d) && d >= 0 && d < WEEKDAY_LABELS.length,
  );
  return unique.sort((a, b) => a - b);
}

function toggleWeekday(prev: number[], dayIndex: number): number[] {
  if (prev.includes(dayIndex)) {
    // 至少保留 1 个训练日：最后一个已选星期不允许取消勾选
    if (prev.length <= 1) {
      return prev;
    }
    return prev.filter((d) => d !== dayIndex);
  }
  return normalizeWeekdays([...prev, dayIndex]);
}

function formatWeekdaySchedule(days: number[]): string {
  const sorted = normalizeWeekdays(days);
  if (sorted.length === 0) {
    return '未选择训练日';
  }
  const labels = sorted.map((d) => WEEKDAY_LABELS[d]).join('、');
  return `每周${labels}（每周 ${sorted.length} 天）`;
}

function scanPlanForBlacklistedExercises(plan: PlanGenerationResponse | null): {
  matchedNames: string[];
  alternatives: string[];
} {
  if (!plan) {
    return { matchedNames: [], alternatives: [] };
  }

  const seenNames = new Set<string>();
  const matchedNames: string[] = [];
  const seenAlts = new Set<string>();
  const alternatives: string[] = [];

  const weeks = plan.data?.weeks;
  if (!Array.isArray(weeks)) {
    return { matchedNames, alternatives };
  }

  for (const week of weeks) {
    const days = week?.days;
    if (!Array.isArray(days)) {
      continue;
    }
    for (const day of days) {
      const exercises = day?.exercises;
      if (!Array.isArray(exercises)) {
        continue;
      }
      for (const ex of exercises) {
        if (!ex || typeof ex.exerciseNameEn !== 'string' || !ex.exerciseNameEn.trim()) {
          continue;
        }
        const result = matchBlacklistedExercise({
          nameEn: ex.exerciseNameEn,
          nameZh: ex.exerciseNameZh,
        });
        if (result.isBlacklisted) {
          const displayName = ex.exerciseNameEn.trim();
          const normalized = displayName.toLowerCase();
          if (displayName && !seenNames.has(normalized)) {
            seenNames.add(normalized);
            matchedNames.push(displayName);
          }
          for (const alt of result.suggestedWhitelist) {
            if (!seenAlts.has(alt)) {
              seenAlts.add(alt);
              alternatives.push(alt);
            }
          }
        }
      }
    }
  }

  return { matchedNames, alternatives };
}

function ModalHeaderBar({
  kicker,
  title,
  cancelLabel,
  onClose,
  styles,
}: {
  kicker: string;
  title: string;
  cancelLabel: string;
  onClose: () => void;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={styles.headerBar}>
      <View style={styles.headerCopy}>
        <Text style={styles.modalKicker} numberOfLines={1}>
          {kicker}
        </Text>
        <Text style={styles.modalTitle} numberOfLines={1}>
          {title}
        </Text>
      </View>
      <Pressable
        onPress={onClose}
        style={styles.cancelButton}
        accessibilityRole="button"
        accessibilityLabel={cancelLabel}
      >
        <Text style={styles.cancelText}>{cancelLabel}</Text>
      </Pressable>
    </View>
  );
}

export interface AIProgramGeneratorModalProps {
  visible: boolean;
  onClose: () => void;
  t: TranslateFn;
  goalType: GoalType;
  setGoalType: (value: GoalType) => void;
  experienceLevel: ExperienceLevel;
  setExperienceLevel: (value: ExperienceLevel) => void;
  daysPerWeek: number | null;
  setDaysPerWeek: (value: number | null) => void;
  sessionDuration: number | null;
  setSessionDuration: (value: number | null) => void;
  durationWeeks: number | null;
  setDurationWeeks: (value: number | null) => void;
  weakPoints: string[];
  setWeakPoints: (value: string[]) => void;
  availableEquipment: string[];
  setAvailableEquipment: (value: string[]) => void;
  limitations: string[];
  setLimitations: (value: string[]) => void;
  volumeTolerance: VolumeTolerance;
  setVolumeTolerance: (value: VolumeTolerance) => void;
  intensityPreference: IntensityPreference;
  setIntensityPreference: (value: IntensityPreference) => void;
  progressionStyle: ProgressionStyle;
  setProgressionStyle: (value: ProgressionStyle) => void;
  includeDeload: boolean;
  setIncludeDeload: (value: boolean) => void;
  unknownMaxes: boolean;
  setUnknownMaxes: (value: boolean) => void;
  skipBigThree: boolean;
  setSkipBigThree: (value: boolean) => void;
  squatMax: number | null;
  setSquatMax: (value: number | null) => void;
  benchMax: number | null;
  setBenchMax: (value: number | null) => void;
  deadliftMax: number | null;
  setDeadliftMax: (value: number | null) => void;
  generating: boolean;
  onGenerate: () => void;
  maxSourceSummary?: string | null;
  streamProgress?: { chars: number; elapsedSec: number; model?: string } | null;
  onCancelGenerate?: () => void;
  generatedPlan?: PlanGenerationResponse | null;
  savingGeneratedPlan?: boolean;
  onBackToForm?: () => void;
  onSaveGenerated?: (activateAfterSave: boolean) => void;
}

export function AIProgramGeneratorModal(props: AIProgramGeneratorModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = props;

  const previewPlan = useMemo(
    () => (props.generatedPlan ? parsedPlanToImportedPlan(props.generatedPlan) : null),
    [props.generatedPlan],
  );
  const blacklistScan = useMemo(
    () => scanPlanForBlacklistedExercises(props.generatedPlan ?? null),
    [props.generatedPlan],
  );
  const isPreviewMode = Boolean(props.generatedPlan && previewPlan && !props.generating);

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <ModalHeaderBar
          kicker={t('program.aiProgramGenerator')}
          title={
            isPreviewMode
              ? t('programOpts.generatedPreviewTitle', { defaultValue: '生成计划预览' })
              : t('programOpts.configureCycle')
          }
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {isPreviewMode && previewPlan ? (
            <>
              <SectionHeader
                title={previewPlan.name}
                subtitle={`${previewPlan.weeks.length} ${t('programOpts.weeks', { defaultValue: '周' })}`}
              />
              {blacklistScan.matchedNames.length > 0 ? (
                <View style={styles.blacklistBanner} testID="ai-plan-blacklist-warning">
                  <Text style={styles.blacklistBannerTitle}>
                    {t('program.blacklistPlanWarningTitle', {
                      defaultValue: 'Blacklisted exercises detected (SSOT)',
                    })}
                  </Text>
                  <Text style={styles.blacklistBannerBody}>
                    {t('program.blacklistPlanWarningBody', {
                      count: blacklistScan.matchedNames.length,
                      names: blacklistScan.matchedNames.join(', '),
                      alternatives: blacklistScan.alternatives.join(' / ') || '—',
                      defaultValue: `Plan contains ${blacklistScan.matchedNames.length} blacklisted exercise(s): ${blacklistScan.matchedNames.join(', ')}. Suggested alternatives: ${blacklistScan.alternatives.join(' / ') || '—'}`,
                    })}
                  </Text>
                </View>
              ) : null}
              <ImportedPlanPreview plan={previewPlan} />
            </>
          ) : (
            <>
              <Card variant="outlined" style={styles.card}>
                <SelectChips label={t('program.goal')} value={props.goalType} options={goalTypeOptions} onChange={props.setGoalType} t={t} />
                <SelectChips label={t('program.experience')} value={props.experienceLevel} options={experienceOptions} onChange={props.setExperienceLevel} t={t} />
                <NumberField label={t('programOpts.daysPerWeek')} value={props.daysPerWeek} onChangeValue={props.setDaysPerWeek} step={1} min={2} max={6} />
                <NumberField label={t('programOpts.sessionDuration')} value={props.sessionDuration} onChangeValue={props.setSessionDuration} step={5} min={45} max={150} unit="分钟" />
                <NumberField label={t('programOpts.programWeeks')} value={props.durationWeeks} onChangeValue={props.setDurationWeeks} step={1} min={3} max={16} />
                <MultiSelectChips label={t('program.weakPoints')} values={props.weakPoints} options={weakPointOptions} onChange={props.setWeakPoints} t={t} />
                <MultiSelectChips label={t('program.availableEquipment')} values={props.availableEquipment} options={equipmentOptions} onChange={props.setAvailableEquipment} t={t} />
                <MultiSelectChips label={t('program.limitations')} values={props.limitations} options={limitationOptions} onChange={props.setLimitations} t={t} />
                <SelectChips label={t('program.volume')} value={props.volumeTolerance} options={volumeOptions} onChange={props.setVolumeTolerance} t={t} />
                <SelectChips label={t('program.intensity')} value={props.intensityPreference} options={intensityOptions} onChange={props.setIntensityPreference} t={t} />
                <SelectChips
                  label={t('program.progression')}
                  value={props.progressionStyle}
                  options={progressionOptions}
                  onChange={props.setProgressionStyle}
                  t={t}
                  disabledValues={props.unknownMaxes || props.skipBigThree ? ['percentage'] : undefined}
                  helperText={
                    props.unknownMaxes || props.skipBigThree
                      ? t('programOpts.percentageDisabledHint', {
                          defaultValue: '未填 1RM 或不做三大项时，将自动按双进阶或 RPE 边练边校准重量',
                        })
                      : undefined
                  }
                />
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>{t('program.includeDeloadWeek')}</Text>
                  <Switch value={props.includeDeload} onValueChange={props.setIncludeDeload} trackColor={{ true: theme.accent }} />
                </View>
              </Card>

              <SectionHeader title={t('program.current1RM')} subtitle={t('programOpts.anchorPercentages')} />
              <Card variant="outlined" style={styles.card}>
                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchLabel}>
                      {t('programOpts.unknownMaxes', { defaultValue: '不知道三大项 1RM（边练边自动校准）' })}
                    </Text>
                    <Text style={styles.subHint}>
                      {t('programOpts.unknownMaxesHint', { defaultValue: '免填 1RM，每个动作按实际记录与体感 RPE 自动递增重量' })}
                    </Text>
                  </View>
                  <Switch
                    value={props.unknownMaxes}
                    onValueChange={props.setUnknownMaxes}
                    trackColor={{ true: theme.accent }}
                  />
                </View>
                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchLabel}>
                      {t('programOpts.skipBigThree', { defaultValue: '不做杠铃三大项（仅用器械 / 哑铃 / 自重）' })}
                    </Text>
                    <Text style={styles.subHint}>
                      {t('programOpts.skipBigThreeHint', { defaultValue: '避开深蹲、卧推、硬拉，改用哑铃、绳索与固定器械编排' })}
                    </Text>
                  </View>
                  <Switch
                    value={props.skipBigThree}
                    onValueChange={props.setSkipBigThree}
                    trackColor={{ true: theme.accent }}
                  />
                </View>
                {!props.unknownMaxes && !props.skipBigThree ? (
                  <>
                    {props.maxSourceSummary ? (
                      <Text style={styles.subHint}>{props.maxSourceSummary}</Text>
                    ) : null}
                    <NumberField label={t('analytics.squat')} value={props.squatMax} onChangeValue={props.setSquatMax} step={2.5} min={0} unit="kg" />
                    <NumberField label={t('analytics.bench')} value={props.benchMax} onChangeValue={props.setBenchMax} step={2.5} min={0} unit="kg" />
                    <NumberField label={t('analytics.deadlift')} value={props.deadliftMax} onChangeValue={props.setDeadliftMax} step={2.5} min={0} unit="kg" />
                  </>
                ) : null}
              </Card>

              {props.generating ? (
                <View style={styles.progressCard}>
                  <Text style={styles.progressTitle}>
                    {props.streamProgress && props.streamProgress.chars > 0
                      ? t('programOpts.generatingWriting', { defaultValue: 'AI 教练正在编排训练周期…' })
                      : t('programOpts.generatingConnecting', { defaultValue: '正在连接 AI 教练并分析参数…' })}
                  </Text>
                  <Text style={styles.progressStats}>
                    {props.streamProgress && props.streamProgress.chars > 0
                      ? t('programOpts.generatingStats', {
                          seconds: props.streamProgress.elapsedSec,
                          chars: props.streamProgress.chars,
                          defaultValue: `已耗时 ${props.streamProgress.elapsedSec} 秒 · 已接收 ${props.streamProgress.chars} 字符`,
                        })
                      : t('programOpts.generatingElapsedOnly', {
                          seconds: props.streamProgress?.elapsedSec ?? 0,
                          defaultValue: `已耗时 ${props.streamProgress?.elapsedSec ?? 0} 秒`,
                        })}
                  </Text>
                  <Text style={styles.subHint}>{t('programOpts.generatingHint')}</Text>
                </View>
              ) : null}
            </>
          )}
        </ScrollView>

        <View style={styles.stickyFooter}>
          {isPreviewMode ? (
            <View style={{ gap: spacing.sm }}>
              <View style={styles.footerActionRow}>
                <View style={styles.footerHalf}>
                  <Button
                    variant="ghost"
                    size="sm"
                    title={t('programOpts.backToForm', { defaultValue: '返回调整' })}
                    onPress={() => props.onBackToForm?.()}
                    disabled={props.savingGeneratedPlan}
                    fullWidth
                  />
                </View>
                <View style={styles.footerHalf}>
                  <Button
                    variant="ghost"
                    size="sm"
                    title={t('programOpts.regeneratePlan', { defaultValue: '重新生成' })}
                    onPress={props.onGenerate}
                    disabled={props.savingGeneratedPlan || props.generating}
                    fullWidth
                  />
                </View>
              </View>
              <View style={styles.footerActionRow}>
                <View style={styles.footerHalf}>
                  <Button
                    variant="secondary"
                    title={
                      props.savingGeneratedPlan
                        ? t('programOpts.savingPlan', { defaultValue: '正在保存…' })
                        : t('programOpts.saveOnly', { defaultValue: '仅保存' })
                    }
                    onPress={() => props.onSaveGenerated?.(false)}
                    disabled={props.savingGeneratedPlan}
                    fullWidth
                  />
                </View>
                <View style={styles.footerHalf}>
                  <Button
                    variant="primary"
                    title={
                      props.savingGeneratedPlan
                        ? t('programOpts.savingPlan', { defaultValue: '正在保存…' })
                        : t('programOpts.saveAndActivate', { defaultValue: '保存并激活' })
                    }
                    onPress={() => props.onSaveGenerated?.(true)}
                    loading={props.savingGeneratedPlan}
                    disabled={props.savingGeneratedPlan}
                    fullWidth
                  />
                </View>
              </View>
            </View>
          ) : (
            <>
              <Button
                title={props.generating ? t('program.generating') : t('program.generateProgram')}
                onPress={props.onGenerate}
                loading={props.generating}
                disabled={props.generating}
                fullWidth
              />
              {props.generating && props.onCancelGenerate ? (
                <View style={{ marginTop: spacing.xs }}>
                  <Button
                    variant="ghost"
                    title={t('programOpts.cancelGenerate', { defaultValue: '取消生成' })}
                    onPress={props.onCancelGenerate}
                    fullWidth
                  />
                </View>
              ) : null}
            </>
          )}
        </View>
      </SafeAreaView>
    </AnimatedSheet>
  );
}

export interface DayPickerModalProps {
  visible: boolean;
  onClose: () => void;
  t: TranslateFn;
  pickingDayProgram: Program | null;
  scheduleWeekdays: number[];
  setScheduleWeekdays: React.Dispatch<React.SetStateAction<number[]>>;
  weekOneDays: ProgramDay[];
  onConfirmDay: (dayNumber: number) => void;
}

export function DayPickerModal({
  visible,
  onClose,
  t,
  pickingDayProgram,
  scheduleWeekdays,
  setScheduleWeekdays,
  weekOneDays,
  onConfirmDay,
}: DayPickerModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <AnimatedSheet visible={visible} onClose={onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <ModalHeaderBar
          kicker={t('program.setActive')}
          title={t('programOpts.pickStartingDay')}
          cancelLabel={t('common.cancel')}
          onClose={onClose}
          styles={styles}
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Text style={styles.hintText}>{t('programOpts.pickDayHint', { name: pickingDayProgram?.name ?? '' })}</Text>
          <SectionHeader title="选择每周训练日" subtitle="按你的计划安排训练日期" />
          <View style={styles.weekdayRow}>
            {WEEKDAY_LABELS.map((label, i) => {
              const active = scheduleWeekdays.includes(i);
              return (
                <Pressable
                  key={label}
                  onPress={() => {
                    setScheduleWeekdays((prev) => toggleWeekday(prev, i));
                  }}
                  style={[styles.weekdayPill, active && styles.weekdayPillActive]}
                >
                  <Text style={[styles.weekdayText, active && styles.weekdayTextActive]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {weekOneDays.length === 0 ? (
            <Card variant="tonal" style={styles.card}>
              <Text style={styles.emptyText}>{t('programOpts.noTrainingDays')}</Text>
              <Text style={styles.subHint}>{t('programOpts.noTrainingDaysHint')}</Text>
            </Card>
          ) : (
            weekOneDays.map((day) => (
              <Pressable key={day.id} onPress={() => onConfirmDay(day.dayNumber)} style={styles.dayCard}>
                <Text style={styles.dayCardTitle}>
                  第 {day.dayNumber} 天：{day.title}
                </Text>
                {day.mainFocus ? <Text style={styles.dayCardMeta}>{day.mainFocus}</Text> : null}
                {day.estimatedDuration ? (
                  <Text style={styles.dayCardDuration}>约 {day.estimatedDuration} 分钟</Text>
                ) : null}
              </Pressable>
            ))
          )}
        </ScrollView>
      </SafeAreaView>
    </AnimatedSheet>
  );
}

export interface ProgramInstantiateModalProps {
  visible: boolean;
  onClose: () => void;
  t: TranslateFn;
  instantiatingProgram: Program | null;
  instStartDate: string;
  setInstStartDate: (value: string) => void;
  instSquatMax: number | null;
  setInstSquatMax: (value: number | null) => void;
  instBenchMax: number | null;
  setInstBenchMax: (value: number | null) => void;
  instDeadliftMax: number | null;
  setInstDeadliftMax: (value: number | null) => void;
  trainingMaxes: CurrentTrainingMaxes | null;
  useTrainingMax: boolean;
  setUseTrainingMax: (value: boolean) => void;
  trainingMaxPercent: number | null;
  setTrainingMaxPercent: (value: number | null) => void;
  enableAiAdjustment: boolean;
  setEnableAiAdjustment: (value: boolean) => void;
  fineBenchIncrement: boolean;
  setFineBenchIncrement: (value: boolean) => void;
  instantiating: boolean;
  onInstantiate: () => void;
  scheduleWeekdays?: number[];
  onChangeScheduleWeekdays?: (days: number[]) => void;
}

export function ProgramInstantiateModal(props: ProgramInstantiateModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t, trainingMaxes } = props;
  const tmPct = props.trainingMaxPercent ?? 90;

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <ModalHeaderBar
          kicker="生成并激活"
          title={props.instantiatingProgram?.name ?? '训练周期'}
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Card variant="outlined" style={styles.card}>
            {Platform.OS === 'web' ? (
              <View style={styles.dateFieldWrap}>
                <Text style={styles.fieldLabel}>开始日期</Text>
                {createElement('input', {
                  type: 'date',
                  value: props.instStartDate,
                  'data-testid': 'instantiate-start-date',
                  onChange: (event: { target: { value: string } }) => props.setInstStartDate(event.target.value),
                  style: {
                    width: '100%',
                    minHeight: 46,
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: `1px solid ${theme.borderLight}`,
                    backgroundColor: theme.surfaceMuted,
                    color: theme.textPrimary,
                    fontSize: 16,
                    boxSizing: 'border-box',
                  },
                })}
              </View>
            ) : (
              <TextField
                testID="instantiate-start-date"
                label="开始日期 (YYYY-MM-DD)"
                value={props.instStartDate}
                onChangeText={props.setInstStartDate}
                placeholder="2026-06-12"
              />
            )}

            <Text style={styles.sectionKicker}>当前能力基准</Text>
            <Text style={styles.subHint}>已自动读取分析页 e1RM，可手动微调</Text>

            <NumberField testID="instantiate-squat" label="深蹲基准 (kg)" value={props.instSquatMax} onChangeValue={props.setInstSquatMax} step={2.5} min={20} unit="kg" />
            <Text style={styles.sourceHint}>
              {trainingMaxes?.squat?.source === 'analytics_e1rm'
                ? '来自分析估算 e1RM'
                : trainingMaxes?.squat?.source === 'manual_1rm'
                  ? '来自手动 1RM'
                  : '暂无数据，请手动输入'}
              {trainingMaxes?.squat?.staleDays && trainingMaxes.squat.staleDays > 60 ? ' · 估算值较旧，请确认' : ''}
            </Text>

            <NumberField testID="instantiate-bench" label="卧推基准 (kg)" value={props.instBenchMax} onChangeValue={props.setInstBenchMax} step={2.5} min={20} unit="kg" />
            <Text style={styles.sourceHint}>
              {trainingMaxes?.bench?.source === 'analytics_e1rm'
                ? '来自分析估算 e1RM'
                : trainingMaxes?.bench?.source === 'manual_1rm'
                  ? '来自手动 1RM'
                  : '暂无数据，请手动输入'}
              {trainingMaxes?.bench?.staleDays && trainingMaxes.bench.staleDays > 60 ? ' · 估算值较旧，请确认' : ''}
            </Text>

            <NumberField testID="instantiate-deadlift" label="硬拉基准 (kg)" value={props.instDeadliftMax} onChangeValue={props.setInstDeadliftMax} step={2.5} min={20} unit="kg" />
            <Text style={styles.sourceHint}>
              {trainingMaxes?.deadlift?.source === 'analytics_e1rm'
                ? '来自分析估算 e1RM'
                : trainingMaxes?.deadlift?.source === 'manual_1rm'
                  ? '来自手动 1RM'
                  : '暂无数据，请手动输入'}
              {trainingMaxes?.deadlift?.staleDays && trainingMaxes.deadlift.staleDays > 60 ? ' · 估算值较旧，请确认' : ''}
            </Text>

            <View style={styles.switchRow}>
              <View style={{ flex: 1, paddingRight: spacing.sm }}>
                <Text style={styles.switchLabel}>使用训练极限（Training Max）</Text>
                <Text style={styles.subHint}>
                  {props.useTrainingMax
                    ? `e1RM × ${tmPct}% = ${Math.round(((props.instSquatMax ?? 0) * tmPct) / 100)}kg / ${Math.round(((props.instBenchMax ?? 0) * tmPct) / 100)}kg / ${Math.round(((props.instDeadliftMax ?? 0) * tmPct) / 100)}kg`
                    : '直接使用上方 e1RM 作为换算基准'}
                </Text>
              </View>
              <Switch value={props.useTrainingMax} onValueChange={props.setUseTrainingMax} trackColor={{ true: theme.accent }} />
            </View>

            {props.useTrainingMax ? (
              <NumberField label="训练极限百分比 (%)" value={props.trainingMaxPercent} onChangeValue={props.setTrainingMaxPercent} step={1} min={80} max={100} unit="%" />
            ) : null}

            <View style={styles.switchRow}>
              <View style={{ flex: 1, paddingRight: spacing.sm }}>
                <Text style={styles.switchLabel}>AI 疲劳微调</Text>
                <Text style={styles.subHint}>仅调整前 1-2 周重量，不改变计划结构</Text>
              </View>
              <Switch value={props.enableAiAdjustment} onValueChange={props.setEnableAiAdjustment} trackColor={{ true: theme.accent }} />
            </View>

            <View style={styles.incrementSection}>
              <Text style={styles.switchLabel}>
                {t('program.plateIncrement', { defaultValue: 'Plate Rounding Increment' })}
              </Text>
              <View style={styles.incrementRow}>
                <Pressable
                  testID="plate-increment-standard"
                  onPress={() => props.setFineBenchIncrement(false)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: !props.fineBenchIncrement }}
                  style={[styles.incrementChip, !props.fineBenchIncrement && styles.incrementChipSelected]}
                >
                  <Text
                    style={[
                      styles.incrementChipText,
                      !props.fineBenchIncrement && styles.incrementChipTextSelected,
                    ]}
                  >
                    {t('program.plateIncrementStandard', { defaultValue: 'Standard 2.5 kg' })}
                  </Text>
                </Pressable>
                <Pressable
                  testID="plate-increment-fine-bench"
                  onPress={() => props.setFineBenchIncrement(true)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: props.fineBenchIncrement }}
                  style={[styles.incrementChip, props.fineBenchIncrement && styles.incrementChipSelected]}
                >
                  <Text
                    style={[
                      styles.incrementChipText,
                      props.fineBenchIncrement && styles.incrementChipTextSelected,
                    ]}
                  >
                    {t('program.plateIncrementFineBench', { defaultValue: 'Fine Bench 1.25 kg' })}
                  </Text>
                </Pressable>
              </View>
            </View>

            {props.scheduleWeekdays && props.onChangeScheduleWeekdays ? (
              <View style={styles.weekdaySection}>
                <Text style={styles.switchLabel}>每周训练日</Text>
                <View style={styles.weekdayRow}>
                  {WEEKDAY_LABELS.map((label, i) => {
                    const active = props.scheduleWeekdays?.includes(i) ?? false;
                    return (
                      <Pressable
                        key={label}
                        testID={`instantiate-weekday-${i}`}
                        onPress={() => {
                          if (!props.scheduleWeekdays || !props.onChangeScheduleWeekdays) {
                            return;
                          }
                          props.onChangeScheduleWeekdays(toggleWeekday(props.scheduleWeekdays, i));
                        }}
                        style={[styles.weekdayPill, active && styles.weekdayPillActive]}
                      >
                        <Text style={[styles.weekdayText, active && styles.weekdayTextActive]}>{label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.weekdaySummary}>
                  {`已选排期：${formatWeekdaySchedule(props.scheduleWeekdays)}`}
                </Text>
              </View>
            ) : null}
          </Card>
        </ScrollView>

        <View style={styles.stickyFooter}>
          <Button
            testID="instantiate-generate-btn"
            title={props.instantiating ? '正在生成…' : '生成并激活'}
            onPress={props.onInstantiate}
            loading={props.instantiating}
            disabled={props.instantiating}
            fullWidth
          />
        </View>
      </SafeAreaView>
    </AnimatedSheet>
  );
}

export interface ExternalPlanImportModalProps {
  visible: boolean;
  onClose: () => void;
  t: TranslateFn;
  importPlanText: string;
  setImportPlanText: (value: string) => void;
  importParsing: boolean;
  onParse: () => void;
  importParsedPlan: PlanGenerationResponse | null;
  importSaving: boolean;
  onSave: () => void;
}

export function ExternalPlanImportModal(props: ExternalPlanImportModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = props;

  const blacklistScan = useMemo(
    () => scanPlanForBlacklistedExercises(props.importParsedPlan),
    [props.importParsedPlan],
  );

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <ModalHeaderBar
          kicker={t('program.importExternalPlan', { defaultValue: 'Import External Plan' })}
          title={t('program.importPlanTitle', { defaultValue: 'Import External AI Plan' })}
          cancelLabel={t('common.cancel', { defaultValue: 'Cancel' })}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Text style={styles.hintText}>{t('program.importPlanDescription', { defaultValue: 'Paste a training plan below.' })}</Text>
          <TextField
            label={t('program.pastePlanText', { defaultValue: 'Paste plan text' })}
            value={props.importPlanText}
            onChangeText={props.setImportPlanText}
            placeholder={t('program.pastePlanPlaceholder', { defaultValue: 'Paste your AI-generated training plan here...' })}
            multiline
          />
          <Button
            title={
              props.importParsing
                ? t('program.parsing', { defaultValue: 'Parsing…' })
                : t('program.parsePlan', { defaultValue: 'Parse Plan' })
            }
            onPress={props.onParse}
            loading={props.importParsing}
            disabled={props.importParsing || !props.importPlanText.trim()}
            fullWidth
          />

          {props.importParsedPlan ? (
            <>
              <SectionHeader
                title={t('program.parsedPreview', { defaultValue: 'Parsed Preview' })}
                subtitle={props.importParsedPlan.data.name}
              />
              {blacklistScan.matchedNames.length > 0 ? (
                <View style={styles.blacklistBanner} testID="import-blacklist-warning">
                  <Text style={styles.blacklistBannerTitle}>
                    {t('program.blacklistPlanWarningTitle', {
                      defaultValue: 'Blacklisted exercises detected (SSOT)',
                    })}
                  </Text>
                  <Text style={styles.blacklistBannerBody}>
                    {t('program.blacklistPlanWarningBody', {
                      count: blacklistScan.matchedNames.length,
                      names: blacklistScan.matchedNames.join(', '),
                      alternatives: blacklistScan.alternatives.join(' / ') || '—',
                      defaultValue: `Plan contains ${blacklistScan.matchedNames.length} blacklisted exercise(s): ${blacklistScan.matchedNames.join(', ')}. Suggested alternatives: ${blacklistScan.alternatives.join(' / ') || '—'}`,
                    })}
                  </Text>
                </View>
              ) : null}
              <ImportedPlanPreview plan={parsedPlanToImportedPlan(props.importParsedPlan)} />
              <Button
                title={
                  props.importSaving
                    ? '正在保存…'
                    : t('program.saveToLibrary', { defaultValue: 'Save to Library' })
                }
                onPress={props.onSave}
                loading={props.importSaving}
                disabled={props.importSaving}
                fullWidth
              />
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </AnimatedSheet>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: { flexShrink: 1, backgroundColor: 'transparent' },
    scroll: { flexShrink: 1 },
    headerBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
      backgroundColor: 'transparent',
      minHeight: 56,
    },
    headerCopy: { flex: 1, paddingRight: spacing.sm },
    modalKicker: { ...typography.overline, color: theme.textSecondary, marginBottom: 2 },
    modalTitle: { ...typography.title3, color: theme.textPrimary, fontWeight: '700' },
    cancelButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.xs,
    },
    cancelText: { ...typography.subhead, color: theme.textSecondary, fontWeight: '600' },
    scrollContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: 40 },
    stickyFooter: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.divider,
      backgroundColor: theme.surface,
    },
    card: { gap: spacing.sm },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.xs,
    },
    switchCopy: { flex: 1, paddingRight: spacing.sm },
    switchLabel: { ...typography.subhead, color: theme.textPrimary, fontWeight: '600' },
    generatingHint: {
      ...typography.footnote,
      color: theme.textSecondary,
      textAlign: 'center',
      marginTop: spacing.xs,
    },
    progressCard: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.xs,
    },
    progressTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    progressStats: {
      ...typography.footnote,
      color: theme.accent,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    footerActionRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    footerHalf: {
      flex: 1,
    },
    hintText: { ...typography.subhead, color: theme.textSecondary, lineHeight: 21 },
    subHint: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18 },
    sectionKicker: {
      ...typography.overline,
      color: theme.textSecondary,
      marginTop: spacing.xs,
    },
    sourceHint: {
      ...typography.caption,
      color: theme.textTertiary,
      marginTop: -spacing.sm,
      marginBottom: spacing.xs,
    },
    dateFieldWrap: { marginBottom: spacing.sm, gap: spacing.xs },
    fieldLabel: { ...typography.subhead, color: theme.textSecondary, fontWeight: '600' },
    weekdaySection: { gap: spacing.xs, paddingVertical: spacing.xs },
    weekdaySummary: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18 },
    weekdayRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: spacing.xs,
      marginBottom: spacing.sm,
    },
    weekdayPill: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surface,
    },
    weekdayPillActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    weekdayText: { ...typography.footnote, fontWeight: '700', color: theme.textSecondary },
    weekdayTextActive: { color: theme.primaryText },
    dayCard: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: 4,
    },
    dayCardTitle: { ...typography.headline, color: theme.textPrimary },
    dayCardMeta: { ...typography.footnote, color: theme.textSecondary },
    dayCardDuration: {
      ...typography.caption,
      color: theme.accent,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    planName: { ...typography.headline, color: theme.textPrimary },
    emptyText: { ...typography.subhead, color: theme.textSecondary },
    incrementSection: {
      gap: spacing.xs,
      paddingVertical: spacing.xs,
    },
    incrementRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    incrementChip: {
      flex: 1,
      minHeight: 40,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
      paddingVertical: 8,
    },
    incrementChipSelected: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    incrementChipText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
      textAlign: 'center',
    },
    incrementChipTextSelected: {
      color: theme.primaryText,
      fontWeight: '700',
    },
    blacklistBanner: {
      borderRadius: radius.lg,
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      padding: spacing.md,
      gap: spacing.xs,
    },
    blacklistBannerTitle: {
      ...typography.subhead,
      color: theme.danger,
      fontWeight: '800',
    },
    blacklistBannerBody: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 19,
    },
  });
