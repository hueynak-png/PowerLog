import { createElement, useMemo } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button, Card, NumberField, SectionHeader, TextField } from '@/src/components/ui';
import type { Program, ProgramDay } from '@/src/domain/types';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import { adaptChatGPTPlanToImportedPlan } from '@/src/services/chatgptPlanAdapter';
import type { PendingChatGPTPlan } from '@/src/services/chatgptPlanSyncTypes';
import { isChatGPTSyncImport, type ImportedPlanData } from '@/src/services/importedPlanService';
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
  squatMax: number | null;
  setSquatMax: (value: number | null) => void;
  benchMax: number | null;
  setBenchMax: (value: number | null) => void;
  deadliftMax: number | null;
  setDeadliftMax: (value: number | null) => void;
  generating: boolean;
  onGenerate: () => void;
}

export function AIProgramGeneratorModal(props: AIProgramGeneratorModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t } = props;

  return (
    <Modal visible={props.visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={props.onClose}>
      <SafeAreaView style={styles.safeArea}>
        <ModalHeaderBar
          kicker={t('program.aiProgramGenerator')}
          title={t('program.generateProgram')}
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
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
            <SelectChips label={t('program.progression')} value={props.progressionStyle} options={progressionOptions} onChange={props.setProgressionStyle} t={t} />
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>{t('program.includeDeloadWeek')}</Text>
              <Switch value={props.includeDeload} onValueChange={props.setIncludeDeload} trackColor={{ true: theme.accent }} />
            </View>
          </Card>

          <SectionHeader title={t('program.current1RM')} subtitle={t('programOpts.anchorPercentages')} />
          <Card variant="outlined" style={styles.card}>
            <NumberField label={t('analytics.squat')} value={props.squatMax} onChangeValue={props.setSquatMax} step={2.5} min={0} unit="kg" />
            <NumberField label={t('analytics.bench')} value={props.benchMax} onChangeValue={props.setBenchMax} step={2.5} min={0} unit="kg" />
            <NumberField label={t('analytics.deadlift')} value={props.deadliftMax} onChangeValue={props.setDeadliftMax} step={2.5} min={0} unit="kg" />
          </Card>

          {props.generating ? <Text style={styles.generatingHint}>{t('programOpts.generatingHint')}</Text> : null}
        </ScrollView>

        <View style={styles.stickyFooter}>
          <Button
            title={props.generating ? t('program.generating') : t('program.generateProgram')}
            onPress={props.onGenerate}
            loading={props.generating}
            disabled={props.generating}
            fullWidth
          />
        </View>
      </SafeAreaView>
    </Modal>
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
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <ModalHeaderBar
          kicker={t('program.setActive')}
          title={t('programOpts.pickStartingDay')}
          cancelLabel={t('common.cancel')}
          onClose={onClose}
          styles={styles}
        />
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Text style={styles.hintText}>{t('programOpts.pickDayHint', { name: pickingDayProgram?.name ?? '' })}</Text>
          <SectionHeader title="选择每周训练日" subtitle="按你的计划安排训练日期" />
          <View style={styles.weekdayRow}>
            {['一', '二', '三', '四', '五', '六', '日'].map((label, i) => {
              const active = scheduleWeekdays.includes(i);
              return (
                <Pressable
                  key={label}
                  onPress={() => {
                    setScheduleWeekdays((prev) =>
                      prev.includes(i) ? prev.filter((d) => d !== i) : [...prev, i].sort(),
                    );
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
    </Modal>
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
  instantiating: boolean;
  onInstantiate: () => void;
}

export function ProgramInstantiateModal(props: ProgramInstantiateModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t, trainingMaxes } = props;
  const tmPct = props.trainingMaxPercent ?? 90;

  return (
    <Modal visible={props.visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={props.onClose}>
      <SafeAreaView style={styles.safeArea}>
        <ModalHeaderBar
          kicker="生成并激活"
          title={props.instantiatingProgram?.name ?? '训练周期'}
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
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
            <Text style={styles.subHint}>默认排期：每周一、二、四、五</Text>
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
    </Modal>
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

  return (
    <Modal visible={props.visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={props.onClose}>
      <SafeAreaView style={styles.safeArea}>
        <ModalHeaderBar
          kicker={t('program.importExternalPlan')}
          title={t('program.importPlanTitle')}
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <Text style={styles.hintText}>{t('program.importPlanDescription')}</Text>
          <TextField
            label={t('program.pastePlanText')}
            value={props.importPlanText}
            onChangeText={props.setImportPlanText}
            placeholder={t('program.pastePlanPlaceholder')}
            multiline
          />
          <Button
            title={props.importParsing ? t('program.parsing') : t('program.parsePlan')}
            onPress={props.onParse}
            loading={props.importParsing}
            disabled={props.importParsing || !props.importPlanText.trim()}
            fullWidth
          />

          {props.importParsedPlan ? (
            <>
              <SectionHeader title={t('program.parsedPreview')} subtitle={props.importParsedPlan.data.name} />
              <ImportedPlanPreview plan={parsedPlanToImportedPlan(props.importParsedPlan)} />
              <Button
                title={props.importSaving ? '正在保存…' : t('program.saveToLibrary')}
                onPress={props.onSave}
                loading={props.importSaving}
                disabled={props.importSaving}
                fullWidth
              />
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

export interface ChatGPTPendingPlansModalProps {
  visible: boolean;
  onClose: () => void;
  t: TranslateFn;
  programs: Program[];
  chatGPTPlans: PendingChatGPTPlan[];
  chatGPTChecking: boolean;
  selectedChatGPTPlan: PendingChatGPTPlan | null;
  setSelectedChatGPTPlan: (plan: PendingChatGPTPlan | null) => void;
  chatGPTParsedPlan: ImportedPlanData | null;
  setChatGPTParsedPlan: (plan: ImportedPlanData | null) => void;
  chatGPTParsing: boolean;
  chatGPTSaving: boolean;
  onRecheck: () => void;
  onSelectPlan: (plan: PendingChatGPTPlan) => void;
  onPreviewRawText: () => void;
  onSavePlan: () => void;
}

export function ChatGPTPendingPlansModal(props: ChatGPTPendingPlansModalProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { t, selectedChatGPTPlan } = props;

  return (
    <Modal visible={props.visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={props.onClose}>
      <SafeAreaView style={styles.safeArea}>
        <ModalHeaderBar
          kicker="ChatGPT 计划同步"
          title={
            selectedChatGPTPlan
              ? selectedChatGPTPlan.kind === 'raw_plan_text'
                ? selectedChatGPTPlan.planName
                : selectedChatGPTPlan.plan.name
              : '待导入计划'
          }
          cancelLabel={t('common.cancel')}
          onClose={props.onClose}
          styles={styles}
        />
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {selectedChatGPTPlan ? (
            selectedChatGPTPlan.kind === 'structured_plan' ? (
              <>
                <Text style={styles.hintText}>
                  请检查完整计划结构。该计划将保存到计划库，不会自动替换或激活当前周期。
                </Text>
                <ImportedPlanPreview
                  plan={adaptChatGPTPlanToImportedPlan({
                    schemaVersion: 1,
                    source: 'chatgpt_project',
                    sourcePlanId: selectedChatGPTPlan.sourcePlanId,
                    plan: selectedChatGPTPlan.plan,
                  })}
                />
                <Button
                  title={props.chatGPTSaving ? '正在保存并确认…' : '确认保存到计划库'}
                  onPress={props.onSavePlan}
                  loading={props.chatGPTSaving}
                  disabled={props.chatGPTSaving}
                  fullWidth
                />
                <Button
                  title="返回待导入列表"
                  onPress={() => props.setSelectedChatGPTPlan(null)}
                  variant="ghost"
                  size="md"
                  fullWidth
                />
              </>
            ) : (
              <>
                <Text style={styles.hintText}>
                  来自 ChatGPT，等待确定性解析。预计 {selectedChatGPTPlan.durationWeeks} 周；解析、保存和确认均不会自动激活或替换当前周期。
                </Text>
                {props.programs.some((program) => isChatGPTSyncImport(program, selectedChatGPTPlan.syncId)) ? (
                  <>
                    <Text style={styles.hintText}>
                      此计划已完整保存到本地。只需重试服务器确认，不会重新解析或创建副本。
                    </Text>
                    <Button
                      title={props.chatGPTSaving ? '正在重试确认…' : '重试同步确认'}
                      onPress={props.onSavePlan}
                      loading={props.chatGPTSaving}
                      disabled={props.chatGPTSaving}
                      fullWidth
                    />
                  </>
                ) : (
                  <>
                    <Button
                      title={props.chatGPTParsing ? '正在解析…' : '解析并预览'}
                      onPress={props.onPreviewRawText}
                      loading={props.chatGPTParsing}
                      disabled={props.chatGPTParsing}
                      fullWidth
                    />
                    {props.chatGPTParsedPlan ? (
                      <>
                        <SectionHeader
                          title={t('program.parsedPreview')}
                          subtitle={`${props.chatGPTParsedPlan.weeks.length} 周完整解析`}
                        />
                        <ImportedPlanPreview plan={props.chatGPTParsedPlan} />
                        <Button
                          title={props.chatGPTSaving ? '正在保存并确认…' : '确认保存到计划库'}
                          onPress={props.onSavePlan}
                          loading={props.chatGPTSaving}
                          disabled={props.chatGPTSaving}
                          fullWidth
                        />
                      </>
                    ) : null}
                  </>
                )}
                <Button
                  title="返回待导入列表"
                  onPress={() => {
                    props.setSelectedChatGPTPlan(null);
                    props.setChatGPTParsedPlan(null);
                  }}
                  variant="ghost"
                  size="md"
                  fullWidth
                />
              </>
            )
          ) : (
            <>
              <Text style={styles.hintText}>
                共 {props.chatGPTPlans.length} 个待导入计划。选择一项后可查看所有周次、训练日、动作与组次处方。
              </Text>
              <Button
                title="重新检查"
                onPress={props.onRecheck}
                loading={props.chatGPTChecking}
                disabled={props.chatGPTChecking}
                variant="secondary"
                size="md"
                fullWidth
              />
              {props.chatGPTPlans.map((plan) => (
                <Card key={plan.syncId} variant="outlined" style={styles.card}>
                  <Text style={styles.planName}>
                    {plan.kind === 'raw_plan_text' ? plan.planName : plan.plan.name}
                  </Text>
                  <Text style={styles.subHint}>
                    {plan.kind === 'raw_plan_text'
                      ? `${plan.durationWeeks} 周 · 来自 ChatGPT，等待解析`
                      : `${plan.plan.durationWeeks} 周`}{' '}
                    · {new Date(plan.createdAt).toLocaleString()}
                  </Text>
                  <Button
                    title={plan.kind === 'raw_plan_text' ? '解析并预览' : '查看完整计划并确认'}
                    onPress={() => props.onSelectPlan(plan)}
                    variant="secondary"
                    size="md"
                  />
                </Card>
              ))}
              {!props.chatGPTPlans.length ? (
                <Card variant="tonal" style={styles.card}>
                  <Text style={styles.emptyText}>暂无待导入计划。</Text>
                </Card>
              ) : null}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: theme.background },
    headerBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
      backgroundColor: theme.background,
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
    switchLabel: { ...typography.subhead, color: theme.textPrimary, fontWeight: '600' },
    generatingHint: {
      ...typography.footnote,
      color: theme.textSecondary,
      textAlign: 'center',
      marginTop: spacing.xs,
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
  });
