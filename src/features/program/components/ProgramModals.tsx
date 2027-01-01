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
import { useTranslation } from 'react-i18next';
import Svg, { Path } from 'react-native-svg';

import { AnimatedSheet, Button, Card, NumberField, SafeAreaView, SectionHeader, SheetHeader, TextField } from '@/src/components/ui';
import type { Program, ProgramDay } from '@/src/domain/types';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import {
  validatePlanAgainstAthletePolicy,
  type PolicyPreflightReport,
} from '@/src/services/athletePolicyPreflight';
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

const WEEKDAY_LABELS_ZH = ['一', '二', '三', '四', '五', '六', '日'] as const;
const WEEKDAY_LABELS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

function normalizeWeekdays(days: number[]): number[] {
  const unique = Array.from(new Set(days)).filter(
    (d) => Number.isInteger(d) && d >= 0 && d < WEEKDAY_LABELS_ZH.length,
  );
  return unique.sort((a, b) => a - b);
}

function toggleWeekday(prev: number[], dayIndex: number): number[] {
  if (prev.includes(dayIndex)) {
    // Keep at least 1 training day selected
    if (prev.length <= 1) {
      return prev;
    }
    return prev.filter((d) => d !== dayIndex);
  }
  return normalizeWeekdays([...prev, dayIndex]);
}

function formatWeekdaySchedule(days: number[], isZh: boolean): string {
  const sorted = normalizeWeekdays(days);
  if (sorted.length === 0) {
    return isZh ? '未选择训练日' : 'No training days selected';
  }
  const labels = sorted.map((d) => (isZh ? WEEKDAY_LABELS_ZH[d] : WEEKDAY_LABELS_EN[d]));
  return isZh
    ? `每周${labels.join('、')}（每周 ${sorted.length} 天）`
    : `${labels.join(', ')} (${sorted.length} days/week)`;
}

function collectPolicyBannerLines(
  plan: ReturnType<typeof parsedPlanToImportedPlan> | null,
  policyReport: PolicyPreflightReport | null | undefined,
  backendWarnings: string[] | undefined,
  isZh: boolean,
): { hasBlacklist: boolean; lines: string[] } {
  const effectiveReport =
    policyReport ??
    (plan ? validatePlanAgainstAthletePolicy(plan) : null);

  const rawLines: string[] = [];
  if (effectiveReport && !effectiveReport.passed) {
    const localized = isZh ? effectiveReport.warningsZh : effectiveReport.warningsEn;
    rawLines.push(...localized);
  }
  if (Array.isArray(backendWarnings)) {
    for (const warning of backendWarnings) {
      if (typeof warning === 'string' && warning.trim()) {
        rawLines.push(warning.trim());
      }
    }
  }

  const deduped = Array.from(new Set(rawLines));
  const hasBlacklist =
    Boolean(effectiveReport && effectiveReport.blacklistedMatches.length > 0) ||
    Boolean(backendWarnings?.some((w) => /blacklist/i.test(w)));

  return { hasBlacklist, lines: deduped };
}

function PolicyPreflightBanner({
  lines,
  hasBlacklist,
  t,
  isZh,
  testID,
  theme,
  styles,
}: {
  lines: string[];
  hasBlacklist: boolean;
  t: TranslateFn;
  isZh: boolean;
  testID: string;
  theme: ColorPalette;
  styles: ReturnType<typeof createStyles>;
}) {
  if (lines.length === 0) return null;
  const accentColor = hasBlacklist ? theme.danger : theme.warning;

  return (
    <View
      style={[
        styles.policyBanner,
        hasBlacklist ? styles.policyBannerDanger : styles.policyBannerWarning,
      ]}
      testID={testID}
    >
      <View style={styles.policyBannerHeader}>
        <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
          <Path
            d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
            stroke={accentColor}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
        <Text
          style={[
            styles.policyBannerTitle,
            { color: accentColor },
          ]}
        >
          {t('program.policyPreflightTitle', {
            defaultValue: isZh ? '运动员策略预检提示' : 'Athlete Policy Preflight',
          })}
        </Text>
      </View>
      <Text style={styles.policyBannerSubtitle}>
        {t('program.policyPreflightSubtitle', {
          count: lines.length,
          defaultValue: isZh
            ? `检测到 ${lines.length} 项动作限制或周容量提醒（仍可按需保存）：`
            : `${lines.length} exercise restriction or weekly volume note(s) detected (you may still save):`,
        })}
      </Text>
      <View style={styles.policyBannerList}>
        {lines.map((line, index) => (
          <Text key={`${index}-${line}`} style={styles.policyBannerBody}>
            {`• ${line}`}
          </Text>
        ))}
      </View>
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
  policyReport?: PolicyPreflightReport | null;
  savingGeneratedPlan?: boolean;
  onBackToForm?: () => void;
  onSaveGenerated?: (activateAfterSave: boolean) => void;
}

export function AIProgramGeneratorModal(props: AIProgramGeneratorModalProps) {
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = props;
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const previewPlan = useMemo(
    () => (props.generatedPlan ? parsedPlanToImportedPlan(props.generatedPlan) : null),
    [props.generatedPlan],
  );
  const policyBanner = useMemo(
    () =>
      collectPolicyBannerLines(
        previewPlan,
        props.policyReport,
        props.generatedPlan?.data?.policyWarnings,
        isZh,
      ),
    [previewPlan, props.policyReport, props.generatedPlan?.data?.policyWarnings, isZh],
  );
  const isPreviewMode = Boolean(props.generatedPlan && previewPlan && !props.generating);

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <SheetHeader
          kicker={t('program.aiProgramGenerator')}
          title={
            isPreviewMode
              ? t('programOpts.generatedPreviewTitle', {
                  defaultValue: isZh ? '生成计划预览' : 'Generated Plan Preview',
                })
              : t('programOpts.configureCycle')
          }
          closeLabel={t('common.cancel')}
          onClose={props.onClose}
          showDivider
          style={styles.sheetHeader}
          testID="ai-generator-sheet-header"
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {isPreviewMode && previewPlan ? (
            <>
              <SectionHeader
                title={previewPlan.name}
                subtitle={`${previewPlan.weeks.length} ${t('programOpts.weeks')}`}
              />
              <PolicyPreflightBanner
                lines={policyBanner.lines}
                hasBlacklist={policyBanner.hasBlacklist}
                t={t}
                isZh={isZh}
                testID="ai-plan-policy-banner"
                theme={theme}
                styles={styles}
              />
              <ImportedPlanPreview plan={previewPlan} />
            </>
          ) : (
            <>
              <Card variant="outlined" style={styles.card}>
                <SelectChips label={t('program.goal')} value={props.goalType} options={goalTypeOptions} onChange={props.setGoalType} t={t} />
                <SelectChips label={t('program.experience')} value={props.experienceLevel} options={experienceOptions} onChange={props.setExperienceLevel} t={t} />
                <NumberField label={t('programOpts.daysPerWeek')} value={props.daysPerWeek} onChangeValue={props.setDaysPerWeek} step={1} min={2} max={6} />
                <NumberField label={t('programOpts.sessionDuration')} value={props.sessionDuration} onChangeValue={props.setSessionDuration} step={5} min={45} max={150} unit={t('common.min')} />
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
                          defaultValue: isZh
                            ? '未填 1RM 或不做三大项时，将自动按双进阶或 RPE 边练边校准重量'
                            : 'Without 1RM baselines or Big-3 lifts, loads calibrate via double progression or RPE.',
                        })
                      : undefined
                  }
                />
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>{t('program.includeDeloadWeek')}</Text>
                  <Switch value={props.includeDeload} onValueChange={props.setIncludeDeload} trackColor={{ true: theme.primary }} />
                </View>
              </Card>

              <SectionHeader title={t('program.current1RM')} subtitle={t('programOpts.anchorPercentages')} />
              <Card variant="outlined" style={styles.card}>
                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchLabel}>
                      {t('programOpts.unknownMaxes', {
                        defaultValue: isZh
                          ? '不知道三大项 1RM（边练边自动校准）'
                          : 'Unknown 1RM (auto-calibrate as you train)',
                      })}
                    </Text>
                    <Text style={styles.subHint}>
                      {t('programOpts.unknownMaxesHint', {
                        defaultValue: isZh
                          ? '免填 1RM，每个动作按实际记录与体感 RPE 自动递增重量'
                          : 'Skip 1RM inputs; weights adapt automatically from logged sets & RPE.',
                      })}
                    </Text>
                  </View>
                  <Switch
                    value={props.unknownMaxes}
                    onValueChange={props.setUnknownMaxes}
                    trackColor={{ true: theme.primary }}
                  />
                </View>
                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchLabel}>
                      {t('programOpts.skipBigThree', {
                        defaultValue: isZh
                          ? '不做杠铃三大项（仅用器械 / 哑铃 / 自重）'
                          : 'No Barbell Big-3 (Machines / Dumbbells / Bodyweight)',
                      })}
                    </Text>
                    <Text style={styles.subHint}>
                      {t('programOpts.skipBigThreeHint', {
                        defaultValue: isZh
                          ? '避开深蹲、卧推、硬拉，改用哑铃、绳索与固定器械编排'
                          : 'Avoids barbell squat, bench, and deadlift in favor of machines and dumbbells.',
                      })}
                    </Text>
                  </View>
                  <Switch
                    value={props.skipBigThree}
                    onValueChange={props.setSkipBigThree}
                    trackColor={{ true: theme.primary }}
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
                      ? t('programOpts.generatingWriting', {
                          defaultValue: isZh
                            ? 'AI 教练正在编排训练周期…'
                            : 'AI coach is writing your cycle…',
                        })
                      : t('programOpts.generatingConnecting', {
                          defaultValue: isZh
                            ? '正在连接 AI 教练并分析参数…'
                            : 'Connecting to AI coach and analyzing parameters…',
                        })}
                  </Text>
                  <Text style={styles.progressStats}>
                    {props.streamProgress && props.streamProgress.chars > 0
                      ? t('programOpts.generatingStats', {
                          seconds: props.streamProgress.elapsedSec,
                          chars: props.streamProgress.chars,
                          defaultValue: isZh
                            ? `已耗时 ${props.streamProgress.elapsedSec} 秒 · 已接收 ${props.streamProgress.chars} 字符`
                            : `Elapsed ${props.streamProgress.elapsedSec}s · ${props.streamProgress.chars} chars`,
                        })
                      : t('programOpts.generatingElapsedOnly', {
                          seconds: props.streamProgress?.elapsedSec ?? 0,
                          defaultValue: isZh
                            ? `已耗时 ${props.streamProgress?.elapsedSec ?? 0} 秒`
                            : `Elapsed ${props.streamProgress?.elapsedSec ?? 0}s`,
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
                    title={t('programOpts.backToForm', {
                      defaultValue: isZh ? '返回调整' : 'Back to Form',
                    })}
                    onPress={() => props.onBackToForm?.()}
                    disabled={props.savingGeneratedPlan}
                    fullWidth
                  />
                </View>
                <View style={styles.footerHalf}>
                  <Button
                    variant="ghost"
                    size="sm"
                    title={t('programOpts.regeneratePlan', {
                      defaultValue: isZh ? '重新生成' : 'Regenerate',
                    })}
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
                        ? t('programOpts.savingPlan', {
                            defaultValue: isZh ? '正在保存…' : 'Saving…',
                          })
                        : t('programOpts.saveOnly', {
                            defaultValue: isZh ? '仅保存' : 'Save Only',
                          })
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
                        ? t('programOpts.savingPlan', {
                            defaultValue: isZh ? '正在保存…' : 'Saving…',
                          })
                        : t('programOpts.saveAndActivate', {
                            defaultValue: isZh ? '保存并激活' : 'Save & Activate',
                          })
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
                    title={t('programOpts.cancelGenerate', {
                      defaultValue: isZh ? '取消生成' : 'Cancel Generation',
                    })}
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
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const weekdayLabels = isZh ? WEEKDAY_LABELS_ZH : WEEKDAY_LABELS_EN;

  return (
    <AnimatedSheet visible={visible} onClose={onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <SheetHeader
          kicker={t('program.setActive')}
          title={t('programOpts.pickStartingDay')}
          closeLabel={t('common.cancel')}
          onClose={onClose}
          showDivider
          style={styles.sheetHeader}
          testID="day-picker-sheet-header"
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Text style={styles.hintText}>{t('programOpts.pickDayHint', { name: pickingDayProgram?.name ?? '' })}</Text>
          <SectionHeader
            title={t('programOpts.weeklyTrainingDays', {
              defaultValue: isZh ? '选择每周训练日' : 'Weekly Training Days',
            })}
            subtitle={t('programOpts.weeklyTrainingDaysHint', {
              defaultValue: isZh ? '按你的计划安排训练日期' : 'Choose your scheduled weekdays',
            })}
          />
          <View style={styles.weekdayRow}>
            {weekdayLabels.map((label, i) => {
              const active = scheduleWeekdays.includes(i);
              return (
                <Pressable
                  key={label}
                  onPress={() => {
                    setScheduleWeekdays((prev) => toggleWeekday(prev, i));
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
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
                  {isZh ? `第 ${day.dayNumber} 天：${day.title}` : `Day ${day.dayNumber}: ${day.title}`}
                </Text>
                {day.mainFocus ? <Text style={styles.dayCardMeta}>{day.mainFocus}</Text> : null}
                {day.estimatedDuration ? (
                  <Text style={styles.dayCardDuration}>
                    {isZh ? `约 ${day.estimatedDuration} 分钟` : `~${day.estimatedDuration} min`}
                  </Text>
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
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t, trainingMaxes } = props;
  const tmPct = props.trainingMaxPercent ?? 90;
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const weekdayLabels = isZh ? WEEKDAY_LABELS_ZH : WEEKDAY_LABELS_EN;

  const formatBaselineHint = (entry: CurrentTrainingMaxes['squat'] | undefined) => {
    const sourceText =
      entry?.source === 'analytics_e1rm'
        ? isZh
          ? '来自分析估算 e1RM'
          : 'From Analytics e1RM'
        : entry?.source === 'manual_1rm'
          ? isZh
            ? '来自手动 1RM'
            : 'From Manual 1RM'
          : isZh
            ? '暂无数据，请手动输入'
            : 'No data — enter manually';
    const staleText =
      entry?.staleDays && entry.staleDays > 60
        ? isZh
          ? ' · 估算值较旧，请确认'
          : ' · Stale (>60d), verify'
        : '';
    return `${sourceText}${staleText}`;
  };

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <SheetHeader
          kicker={t('programOpts.generateAndActivate', {
            defaultValue: isZh ? '生成并激活' : 'Generate & Activate',
          })}
          title={props.instantiatingProgram?.name ?? (isZh ? '训练周期' : 'Training Cycle')}
          closeLabel={t('common.cancel')}
          onClose={props.onClose}
          showDivider
          style={styles.sheetHeader}
          testID="instantiate-sheet-header"
        />
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Card variant="outlined" style={styles.card}>
            {Platform.OS === 'web' ? (
              <View style={styles.dateFieldWrap}>
                <Text style={styles.fieldLabel}>
                  {t('programOpts.startDate', { defaultValue: isZh ? '开始日期' : 'Start Date' })}
                </Text>
                {createElement('input', {
                  type: 'date',
                  value: props.instStartDate,
                  'data-testid': 'instantiate-start-date',
                  onChange: (event: { target: { value: string } }) => props.setInstStartDate(event.target.value),
                  style: {
                    width: '100%',
                    minHeight: 46,
                    padding: '10px 12px',
                    borderRadius: radius.md,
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
                label={t('programOpts.startDateFormat', {
                  defaultValue: isZh ? '开始日期 (YYYY-MM-DD)' : 'Start Date (YYYY-MM-DD)',
                })}
                value={props.instStartDate}
                onChangeText={props.setInstStartDate}
                placeholder="2026-06-12"
              />
            )}

            <Text style={styles.sectionKicker}>
              {t('programOpts.currentBaselines', {
                defaultValue: isZh ? '当前能力基准' : 'Current Strength Baselines',
              })}
            </Text>
            <Text style={styles.subHint}>
              {t('programOpts.currentBaselinesHint', {
                defaultValue: isZh
                  ? '已自动读取分析页 e1RM，可手动微调'
                  : 'Pre-filled from analytics e1RM; adjust manually anytime',
              })}
            </Text>

            <NumberField
              testID="instantiate-squat"
              label={t('programOpts.squatBaseline', {
                defaultValue: isZh ? '深蹲基准 (kg)' : 'Squat Baseline (kg)',
              })}
              value={props.instSquatMax}
              onChangeValue={props.setInstSquatMax}
              step={2.5}
              min={20}
              unit="kg"
            />
            <Text style={styles.sourceHint}>{formatBaselineHint(trainingMaxes?.squat)}</Text>

            <NumberField
              testID="instantiate-bench"
              label={t('programOpts.benchBaseline', {
                defaultValue: isZh ? '卧推基准 (kg)' : 'Bench Baseline (kg)',
              })}
              value={props.instBenchMax}
              onChangeValue={props.setInstBenchMax}
              step={2.5}
              min={20}
              unit="kg"
            />
            <Text style={styles.sourceHint}>{formatBaselineHint(trainingMaxes?.bench)}</Text>

            <NumberField
              testID="instantiate-deadlift"
              label={t('programOpts.deadliftBaseline', {
                defaultValue: isZh ? '硬拉基准 (kg)' : 'Deadlift Baseline (kg)',
              })}
              value={props.instDeadliftMax}
              onChangeValue={props.setInstDeadliftMax}
              step={2.5}
              min={20}
              unit="kg"
            />
            <Text style={styles.sourceHint}>{formatBaselineHint(trainingMaxes?.deadlift)}</Text>

            <View style={styles.switchRow}>
              <View style={{ flex: 1, paddingRight: spacing.sm }}>
                <Text style={styles.switchLabel}>
                  {t('programOpts.useTrainingMax', {
                    defaultValue: isZh ? '使用训练极限（Training Max）' : 'Use Training Max (TM)',
                  })}
                </Text>
                <Text style={styles.subHint}>
                  {props.useTrainingMax
                    ? `e1RM × ${tmPct}% = ${Math.round(((props.instSquatMax ?? 0) * tmPct) / 100)}kg / ${Math.round(((props.instBenchMax ?? 0) * tmPct) / 100)}kg / ${Math.round(((props.instDeadliftMax ?? 0) * tmPct) / 100)}kg`
                    : isZh
                      ? '直接使用上方 e1RM 作为换算基准'
                      : 'Use raw e1RM values above directly'}
                </Text>
              </View>
              <Switch value={props.useTrainingMax} onValueChange={props.setUseTrainingMax} trackColor={{ true: theme.primary }} />
            </View>

            {props.useTrainingMax ? (
              <NumberField
                label={t('programOpts.trainingMaxPercent', {
                  defaultValue: isZh ? '训练极限百分比 (%)' : 'Training Max (%)',
                })}
                value={props.trainingMaxPercent}
                onChangeValue={props.setTrainingMaxPercent}
                step={1}
                min={80}
                max={100}
                unit="%"
              />
            ) : null}

            <View style={styles.switchRow}>
              <View style={{ flex: 1, paddingRight: spacing.sm }}>
                <Text style={styles.switchLabel}>
                  {t('programOpts.aiFatigueAdjustment', {
                    defaultValue: isZh ? 'AI 疲劳微调' : 'AI Fatigue Adjustment',
                  })}
                </Text>
                <Text style={styles.subHint}>
                  {t('programOpts.aiFatigueAdjustmentHint', {
                    defaultValue: isZh
                      ? '仅调整前 1-2 周重量，不改变计划结构'
                      : 'Fine-tunes weeks 1–2 loads without altering plan structure',
                  })}
                </Text>
              </View>
              <Switch value={props.enableAiAdjustment} onValueChange={props.setEnableAiAdjustment} trackColor={{ true: theme.primary }} />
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
                <Text style={styles.switchLabel}>
                  {t('programOpts.weeklyTrainingDays', {
                    defaultValue: isZh ? '每周训练日' : 'Weekly Training Days',
                  })}
                </Text>
                <View style={styles.weekdayRow}>
                  {weekdayLabels.map((label, i) => {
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
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[styles.weekdayPill, active && styles.weekdayPillActive]}
                      >
                        <Text style={[styles.weekdayText, active && styles.weekdayTextActive]}>{label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.weekdaySummary}>
                  {isZh
                    ? `已选排期：${formatWeekdaySchedule(props.scheduleWeekdays, true)}`
                    : `Schedule: ${formatWeekdaySchedule(props.scheduleWeekdays, false)}`}
                </Text>
              </View>
            ) : null}
          </Card>
        </ScrollView>

        <View style={styles.stickyFooter}>
          <Button
            testID="instantiate-generate-btn"
            title={
              props.instantiating
                ? t('programOpts.generatingShort', { defaultValue: isZh ? '正在生成…' : 'Generating…' })
                : t('programOpts.generateAndActivate', {
                    defaultValue: isZh ? '生成并激活' : 'Generate & Activate',
                  })
            }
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
  policyReport?: PolicyPreflightReport | null;
  importSaving: boolean;
  onSave: () => void;
}

export function ExternalPlanImportModal(props: ExternalPlanImportModalProps) {
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = props;
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const parsedPreviewPlan = useMemo(
    () => (props.importParsedPlan ? parsedPlanToImportedPlan(props.importParsedPlan) : null),
    [props.importParsedPlan],
  );
  const policyBanner = useMemo(
    () =>
      collectPolicyBannerLines(
        parsedPreviewPlan,
        props.policyReport,
        props.importParsedPlan?.data?.policyWarnings,
        isZh,
      ),
    [parsedPreviewPlan, props.policyReport, props.importParsedPlan?.data?.policyWarnings, isZh],
  );

  return (
    <AnimatedSheet visible={props.visible} onClose={props.onClose}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <SheetHeader
          kicker={t('program.importExternalPlan', { defaultValue: 'Import External Plan' })}
          title={t('program.importPlanTitle', { defaultValue: 'Import External AI Plan' })}
          closeLabel={t('common.cancel', { defaultValue: 'Cancel' })}
          onClose={props.onClose}
          showDivider
          style={styles.sheetHeader}
          testID="external-import-sheet-header"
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

          {props.importParsedPlan && parsedPreviewPlan ? (
            <>
              <SectionHeader
                title={t('program.parsedPreview', { defaultValue: 'Parsed Preview' })}
                subtitle={props.importParsedPlan.data.name}
              />
              <PolicyPreflightBanner
                lines={policyBanner.lines}
                hasBlacklist={policyBanner.hasBlacklist}
                t={t}
                isZh={isZh}
                testID="import-plan-policy-banner"
                theme={theme}
                styles={styles}
              />
              <ImportedPlanPreview plan={parsedPreviewPlan} />
              <Button
                title={
                  props.importSaving
                    ? t('programOpts.savingPlan', { defaultValue: isZh ? '正在保存…' : 'Saving…' })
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
    sheetHeader: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.xs,
    },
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
      color: theme.primary,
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
      borderRadius: radius.full,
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
      color: theme.primary,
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
      minHeight: 44,
      borderRadius: radius.sm,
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
    policyBanner: {
      borderRadius: radius.md,
      borderWidth: 1,
      padding: spacing.md,
      gap: spacing.xs,
    },
    policyBannerDanger: {
      backgroundColor: theme.dangerSoft,
      borderColor: theme.dangerBorder,
    },
    policyBannerWarning: {
      backgroundColor: theme.warningSoft,
      borderColor: theme.warningBorder,
    },
    policyBannerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    policyBannerTitle: {
      ...typography.subhead,
      fontWeight: '700',
    },
    policyBannerSubtitle: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    policyBannerList: {
      gap: spacing.xs,
    },
    policyBannerBody: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 19,
      fontVariant: ['tabular-nums'],
    },
  });
