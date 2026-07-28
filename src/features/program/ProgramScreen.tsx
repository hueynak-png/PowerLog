import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';

import { Button, Card, NumberField, SectionHeader, TextField } from '@/src/components/ui';
import type { CyclePhase, CurrentCycle, Program, ProgramDay } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatLocalDate, parseLocalDate, getFirstTrainingOffset } from '@/src/lib/date';
import {
  createProgram,
  createProgramWeek,
  createProgramDay,
  createPlannedExercise,
  getPrograms,
  deleteProgram,
  getCurrentCycle,
  setCurrentCycle,
  deactivateCurrentCycle,
  getAllExercises,
  insertCustomExercise,
  getProgramDaysForWeek,
  getAvailableTrainingDays,
  scheduleProgramDays,
} from '@/src/repositories';
import { requestPlanGeneration, requestPlanParse, isAIConfigured } from '@/src/services/aiService';
import type { PlanGenerationResponse } from '@/src/services/aiService';
import { adaptChatGPTPlanToImportedPlan, assertParsedPlanMatchesInboxDuration } from '@/src/services/chatgptPlanAdapter';
import { ackImportedChatGPTPlan, listPendingChatGPTPlans } from '@/src/services/chatgptPlanSyncClient';
import { getChatGPTSyncCode } from '@/src/services/chatgptPlanSyncSettings';
import type { PendingChatGPTPlan } from '@/src/services/chatgptPlanSyncTypes';
import { activeCycleId, chatGPTSyncMarker, isChatGPTSyncImport, saveImportedPlan, verifyImportedPlan, type ImportedPlanData } from '@/src/services/importedPlanService';
import { mergePlanTextMetadata } from '@/src/services/planTextMetadata';
import { instantiateAndActivate } from '@/src/services/programInstantiation';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import type { CurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import { colors, radius, spacing, typography } from '@/src/theme';

type GoalType = 'hypertrophy' | 'strength' | 'maintenance' | 'powerbuilding';
type ExperienceLevel = 'beginner' | 'intermediate' | 'advanced';
type VolumeTolerance = 'low' | 'medium' | 'high';
type IntensityPreference = 'conservative' | 'moderate' | 'aggressive';
type ProgressionStyle = 'rpe' | 'percentage' | 'double_progression';

const goalTypeOptions: Array<{ label: string; value: GoalType }> = [
  { label: 'program.hypertrophy', value: 'hypertrophy' },
  { label: 'program.strength', value: 'strength' },
  { label: 'program.maintenance', value: 'maintenance' },
  { label: 'program.powerbuilding', value: 'powerbuilding' },
];

const experienceOptions: Array<{ label: string; value: ExperienceLevel }> = [
  { label: 'program.beginner', value: 'beginner' },
  { label: 'program.intermediate', value: 'intermediate' },
  { label: 'program.advanced', value: 'advanced' },
];

const volumeOptions: Array<{ label: string; value: VolumeTolerance }> = [
  { label: 'programOpts.volumeLow', value: 'low' },
  { label: 'programOpts.volumeMedium', value: 'medium' },
  { label: 'programOpts.volumeHigh', value: 'high' },
];

const intensityOptions: Array<{ label: string; value: IntensityPreference }> = [
  { label: 'programOpts.intensityConservative', value: 'conservative' },
  { label: 'programOpts.intensityModerate', value: 'moderate' },
  { label: 'programOpts.intensityAggressive', value: 'aggressive' },
];

const progressionOptions: Array<{ label: string; value: ProgressionStyle }> = [
  { label: 'programOpts.progressionRpe', value: 'rpe' },
  { label: 'programOpts.progressionPercentage', value: 'percentage' },
  { label: 'programOpts.progressionDouble', value: 'double_progression' },
];

const weakPointOptions = ['programOpts.weakBenchLockout', 'programOpts.weakBenchOffChest', 'programOpts.weakSquatDepth', 'programOpts.weakSquatStrength', 'programOpts.weakDeadliftLockout', 'programOpts.weakDeadliftOffFloor', 'programOpts.weakQuads', 'programOpts.weakGlutes', 'programOpts.weakUpperBack', 'programOpts.weakShoulders', 'programOpts.weakArms'];
const equipmentOptions = ['programOpts.equipBarbell', 'programOpts.equipDumbbells', 'programOpts.equipCable', 'programOpts.equipMachines', 'programOpts.equipBodyweight', 'programOpts.equipBands', 'programOpts.equipFullGym', 'programOpts.equipHomeGym'];
const limitationOptions = ['programOpts.limitNoOHP', 'programOpts.limitNoLowBar', 'programOpts.limitNoSumo', 'programOpts.limitKnee', 'programOpts.limitShoulder', 'programOpts.limitLowerBack', 'programOpts.limitTime', 'programOpts.limitHighImpact'];

const parsedPlanToImportedPlan = (result: PlanGenerationResponse): ImportedPlanData => ({
  ...result.data,
  weeks: result.data.weeks.map((week) => ({
    ...week,
    phase: week.phase as CyclePhase,
    days: week.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) => ({
        ...exercise,
        targetRpe: exercise.targetRpe ?? undefined,
        targetPercent: exercise.targetPercent ?? undefined,
        variation: exercise.variation,
        sets: exercise.sets?.length
          ? exercise.sets.map((set, index) => ({
            setNumber: set.setNumber ?? index + 1,
            setLabel: set.setLabel,
            targetReps: set.targetReps ?? exercise.targetReps,
            targetLoad: set.targetLoad ?? exercise.targetLoad ?? undefined,
            targetRpe: set.targetRpe ?? exercise.targetRpe ?? undefined,
            targetPercent: set.targetPercent ?? exercise.targetPercent ?? undefined,
            restSeconds: set.restSeconds ?? exercise.restSeconds,
            notes: set.notes,
          }))
          : Array.from({ length: Math.max(1, exercise.targetSets) }, (_, index) => ({
            setNumber: index + 1,
            targetReps: exercise.targetReps,
            targetLoad: exercise.targetLoad ?? undefined,
            targetRpe: exercise.targetRpe ?? undefined,
            targetPercent: exercise.targetPercent ?? undefined,
            restSeconds: exercise.restSeconds,
          })),
      })),
    })),
  })),
});

function ImportedPlanPreview({ plan }: { plan: ImportedPlanData }) {
  return (
    <Card variant="elevated" style={styles.card}>
      <Text style={styles.programName}>{plan.name}</Text>
      <Text style={styles.programMeta}>{plan.type} • {plan.weeks.length} 周</Text>
      {plan.description ? <Text style={styles.programDesc}>{plan.description}</Text> : null}
      {plan.weeks.map((week) => (
        <View key={week.weekNumber} style={{ marginTop: spacing.sm }}>
          <Text style={{ ...typography.footnote, color: colors.primary, fontWeight: '800' }}>第 {week.weekNumber} 周：{week.focus ?? week.phase}</Text>
          {week.notes ? <Text style={{ ...typography.caption, color: colors.textSecondary, marginLeft: spacing.sm }}>备注：{week.notes}</Text> : null}
          {week.days.map((day) => (
            <View key={day.dayNumber} style={{ marginLeft: spacing.sm, marginTop: spacing.xs }}>
              <Text style={{ ...typography.caption, color: colors.textSecondary }}>第 {day.dayNumber} 天：{day.title}{day.estimatedDuration ? `（${day.estimatedDuration} 分钟）` : ''}</Text>
              {day.notes ?? day.mainFocus ? <Text style={{ ...typography.caption, color: colors.textSecondary, marginLeft: spacing.sm }}>备注：{day.notes ?? day.mainFocus}</Text> : null}
              {day.exercises.map((exercise) => (
                <View key={`${day.dayNumber}-${exercise.exerciseNameEn}`} style={{ marginLeft: spacing.sm }}>
                  <Text style={{ ...typography.caption, color: colors.textTertiary }}>{exercise.variation ? `${exercise.exerciseNameEn} — ${exercise.variation}` : exercise.exerciseNameEn} · {exercise.sets.map((set) => `${set.setLabel ? `${set.setLabel} ` : ''}${set.targetReps ?? '-'} reps${set.targetRpe ? ` @RPE ${set.targetRpe}` : ''}${set.targetPercent ? ` ${set.targetPercent}%` : ''}${set.targetLoad ? ` ${set.targetLoad}kg` : ''}`).join('；')}</Text>
                  {exercise.variation ? <Text style={{ ...typography.caption, color: colors.textSecondary }}>基础动作：{exercise.exerciseNameEn}</Text> : null}
                  {exercise.notes ? <Text style={{ ...typography.caption, color: colors.textSecondary }}>备注：{exercise.notes}</Text> : null}
                  {exercise.sets.map((set) => (set.restSeconds !== undefined || set.notes ? <Text key={set.setNumber} style={{ ...typography.caption, color: colors.textSecondary }}>第 {set.setNumber} 组{set.restSeconds === undefined ? '' : ` · 休息：${set.restSeconds} 秒`}{set.notes ? ` · 备注：${set.notes}` : ''}</Text> : null))}
                </View>
              ))}
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

function SelectChips<T extends string>({ label, value, options, onChange, t }: { label: string; value: T; options: Array<{ label: string; value: T }>; onChange: (value: T) => void; t: (key: string) => string }) {
  return (
    <View style={styles.selectorBlock}>
      <Text style={styles.selectorLabel}>{label}</Text>
      <View style={styles.chipGrid}>
        {options.map((option) => (
          <Pressable key={option.value} onPress={() => onChange(option.value)} style={[styles.chip, value === option.value && styles.chipSelected]}>
            <Text style={[styles.chipText, value === option.value && styles.chipTextSelected]}>{t(option.label)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function MultiSelectChips({ label, values, options, onChange, t }: { label: string; values: string[]; options: string[]; onChange: (values: string[]) => void; t: (key: string) => string }) {
  const toggle = (option: string) => {
    onChange(values.includes(option) ? values.filter((value) => value !== option) : [...values, option]);
  };

  return (
    <View style={styles.selectorBlock}>
      <Text style={styles.selectorLabel}>{label}</Text>
      <View style={styles.chipGrid}>
        {options.map((option) => {
          const selected = values.includes(option);
          return (
            <Pressable key={option} onPress={() => toggle(option)} style={[styles.chip, selected && styles.chipSelected]}>
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{t(option)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ProgramScreen() {
  const { t } = useTranslation();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const [programs, setPrograms] = useState<Program[]>([]);
  const [cycle, setCycle] = useState<CurrentCycle | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [showDayPicker, setShowDayPicker] = useState(false);
  const [activatingProgram, setActivatingProgram] = useState<Program | null>(null);
  const [weekOneDays, setWeekOneDays] = useState<ProgramDay[]>([]);
  const [pickingDayProgram, setPickingDayProgram] = useState<Program | null>(null);

  // Instantiation state
  const [showInstantiateModal, setShowInstantiateModal] = useState(false);
  const [instantiatingProgram, setInstantiatingProgram] = useState<Program | null>(null);
  const [instStartDate, setInstStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [instSquatMax, setInstSquatMax] = useState<number | null>(null);
  const [instBenchMax, setInstBenchMax] = useState<number | null>(null);
  const [instDeadliftMax, setInstDeadliftMax] = useState<number | null>(null);
  const [instantiating, setInstantiating] = useState(false);
  const [enableAiAdjustment, setEnableAiAdjustment] = useState(false);
  const [trainingMaxes, setTrainingMaxes] = useState<CurrentTrainingMaxes | null>(null);
  const [useTrainingMax, setUseTrainingMax] = useState(false);
  const [trainingMaxPercent, setTrainingMaxPercent] = useState<number | null>(90);

  // Form state
  const [goalType, setGoalType] = useState<GoalType>('strength');
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>('intermediate');
  const [daysPerWeek, setDaysPerWeek] = useState<number | null>(4);
  const [sessionDuration, setSessionDuration] = useState<number | null>(90);
  const [durationWeeks, setDurationWeeks] = useState<number | null>(6);
  const [includeDeload, setIncludeDeload] = useState(true);
  const [weakPoints, setWeakPoints] = useState<string[]>([]);
  const [availableEquipment, setAvailableEquipment] = useState<string[]>(['programOpts.equipFullGym']);
  const [limitations, setLimitations] = useState<string[]>([]);
  const [volumeTolerance, setVolumeTolerance] = useState<VolumeTolerance>('medium');
  const [intensityPreference, setIntensityPreference] = useState<IntensityPreference>('moderate');
  const [progressionStyle, setProgressionStyle] = useState<ProgressionStyle>('rpe');
  const [squatMax, setSquatMax] = useState<number | null>(null);
  const [benchMax, setBenchMax] = useState<number | null>(null);
  const [deadliftMax, setDeadliftMax] = useState<number | null>(null);
  const [scheduleWeekdays, setScheduleWeekdays] = useState<number[]>([0, 1, 3, 4]);

  // Import external plan state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importPlanText, setImportPlanText] = useState('');
  const [importParsing, setImportParsing] = useState(false);
  const [importParsedPlan, setImportParsedPlan] = useState<PlanGenerationResponse | null>(null);
  const [importSaving, setImportSaving] = useState(false);
  const [showChatGPTPlans, setShowChatGPTPlans] = useState(false);
  const [chatGPTPlans, setChatGPTPlans] = useState<PendingChatGPTPlan[]>([]);
  const [chatGPTChecking, setChatGPTChecking] = useState(false);
  const [selectedChatGPTPlan, setSelectedChatGPTPlan] = useState<PendingChatGPTPlan | null>(null);
  const [chatGPTSaving, setChatGPTSaving] = useState(false);
  const [chatGPTParsing, setChatGPTParsing] = useState(false);
  const [chatGPTParsedPlan, setChatGPTParsedPlan] = useState<ImportedPlanData | null>(null);
  const [chatGPTConfigured, setChatGPTConfigured] = useState(false);

  const refresh = useCallback(async () => {
    if (!db) return;
    setLoading(true);
    const [progs, activeCycle] = await Promise.all([
      getPrograms(db),
      getCurrentCycle(db),
    ]);
    setPrograms(progs);
    setCycle(activeCycle);
    setLoading(false);
  }, [db]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    let mounted = true;
    void getChatGPTSyncCode().then(async (code) => {
      if (!mounted) return;
      setChatGPTConfigured(Boolean(code.trim()));
      if (!code.trim()) return;
      try {
        const items = await listPendingChatGPTPlans(code);
        if (mounted) setChatGPTPlans(items);
      } catch {
        // Initial detection is intentionally quiet; manual checks show safe diagnostics.
      }
    });
    return () => { mounted = false; };
  }, []);

  const handleGenerate = async () => {
    if (!db) return;
    if (!isAIConfigured()) {
      showAlert(t('program.aiNotConfiguredProgram'), t('common.aiNotConfiguredSetup'));
      return;
    }
    if (!squatMax || !benchMax || !deadliftMax) {
      showAlert(t('program.missingData'), t('program.missing1RMData'));
      return;
    }

    setGenerating(true);
    try {
      const result = await requestPlanGeneration({
        goalType,
        experienceLevel,
        trainingDaysPerWeek: daysPerWeek ?? 4,
        maxSessionDuration: sessionDuration ?? 90,
        durationWeeks: durationWeeks ?? 6,
        includesDeload: includeDeload,
        squatMax,
        benchMax,
        deadliftMax,
        weakPoints: weakPoints.length ? weakPoints : undefined,
        availableEquipment: availableEquipment.length ? availableEquipment : undefined,
        limitations: limitations.length ? limitations : undefined,
        volumeTolerance,
        intensityPreference,
        progressionStyle,
      });

      // Save program to database
      const program = await createProgram(db, {
        name: result.data.name,
        type: result.data.type,
        goal: goalType,
        source: 'ai_generated',
        durationWeeks: durationWeeks ?? 6,
        includesDeload: includeDeload,
        description: result.data.description,
        createdAt: new Date().toISOString(),
      });

      // Get all exercises for name matching
      const exercises = await getAllExercises(db);

      for (const week of result.data.weeks) {
        const savedWeek = await createProgramWeek(db, {
          programId: program.id,
          weekNumber: week.weekNumber,
          phase: week.phase as CyclePhase,
          focus: week.focus,
        });

        for (const day of week.days) {
          const savedDay = await createProgramDay(db, {
            programWeekId: savedWeek.id,
            dayNumber: day.dayNumber,
            title: day.title,
            mainFocus: day.mainFocus,
            estimatedDuration: day.estimatedDuration,
          });

          for (let i = 0; i < day.exercises.length; i++) {
            const ex = day.exercises[i];
            let match = exercises.find(
              (e) => e.nameEn.toLowerCase() === ex.exerciseNameEn.toLowerCase(),
            );
            if (!match) {
              match = await insertCustomExercise(db, ex.exerciseNameEn);
              exercises.push(match);
            }
            const exerciseId = match.id;

            await createPlannedExercise(db, {
              programDayId: savedDay.id,
              exerciseId,
              orderIndex: i,
              targetSets: ex.targetSets,
              targetReps: ex.targetReps,
              targetRpe: ex.targetRpe ?? undefined,
              targetPercent: ex.targetPercent ?? undefined,
              notes: ex.notes,
            });
          }
        }
      }

      setShowForm(false);
      showAlert(t('common.success'), t('programOpts.programCreated', { name: program.name }));
      await refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.generationFailed'), msg);
    } finally {
      setGenerating(false);
    }
  };

  const handleSetActive = async (program: Program) => {
    if (!db) return;

    // If a different cycle is already active, confirm replacement
    if (cycle && cycle.programId !== program.id) {
      const currentName = programs.find(p => p.id === cycle.programId)?.name ?? '未知计划';
      confirmAction(
        '替换当前激活周期',
        `当前已激活: ${currentName}\n是否替换为: ${program.name}？`,
        async () => {
          await doSetActive(program);
        },
      );
      return;
    }

    await doSetActive(program);
  };

  const handleParsePlan = async () => {
    if (!importPlanText.trim()) {
      showAlert(t('program.importNoText'), '');
      return;
    }
    setImportParsing(true);
    setImportParsedPlan(null);
    try {
      const result = await requestPlanParse({ planText: importPlanText.trim() });
      setImportParsedPlan(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.importFailed'), msg);
    } finally {
      setImportParsing(false);
    }
  };

  const handleSaveImported = async () => {
    if (!db || !importParsedPlan) return;
    setImportSaving(true);
    try {
      const data = parsedPlanToImportedPlan(importParsedPlan);
      const program = await saveImportedPlan(db, data);
      await verifyImportedPlan(db, program.id, data);

      setShowImportModal(false);
      setImportParsedPlan(null);
      setImportPlanText('');
      showAlert(t('common.success'), t('program.importSuccess'));
      await refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert(t('program.importFailed'), msg);
    } finally {
      setImportSaving(false);
    }
  };

  const checkChatGPTPlans = async (openModal = true) => {
    const syncCode = await getChatGPTSyncCode();
    setChatGPTConfigured(Boolean(syncCode.trim()));
    if (!syncCode.trim()) {
      showAlert('尚未配置同步码', '请先在设置中保存 ChatGPT 同步码。');
      router.push('/settings');
      return;
    }
    setChatGPTChecking(true);
    try {
      const items = await listPendingChatGPTPlans(syncCode);
      setChatGPTPlans(items);
      if (openModal) setShowChatGPTPlans(true);
    } catch (error) {
      showAlert('无法检查 ChatGPT 计划', error instanceof Error ? error.message : '请稍后重试。');
    } finally {
      setChatGPTChecking(false);
    }
  };

  const handleSaveChatGPTPlan = async () => {
    if (!db || !selectedChatGPTPlan) return;
    const existing = programs.find((program) => isChatGPTSyncImport(program, selectedChatGPTPlan.syncId));
    const data = selectedChatGPTPlan.kind === 'structured_plan'
      ? adaptChatGPTPlanToImportedPlan({ schemaVersion: 1, source: 'chatgpt_project', sourcePlanId: selectedChatGPTPlan.sourcePlanId, plan: selectedChatGPTPlan.plan })
      : chatGPTParsedPlan;
    if (!data && !existing) {
      showAlert('请先解析计划', '请先执行 AI 解析并检查完整预览。');
      return;
    }
    const syncCode = await getChatGPTSyncCode();
    if (!syncCode.trim()) {
      showAlert('尚未配置同步码', '请先在设置中保存 ChatGPT 同步码。');
      return;
    }
    setChatGPTSaving(true);
    try {
      let localProgram: Program;
      if (existing) {
        localProgram = existing;
        if (data) await verifyImportedPlan(db, existing.id, data);
      } else {
        if (!data) throw new Error('该计划尚未完成 AI 解析。');
        const cycleBefore = await activeCycleId(db);
        localProgram = await saveImportedPlan(db, data, { source: 'imported_text', descriptionSuffix: chatGPTSyncMarker(selectedChatGPTPlan.syncId) });
        await verifyImportedPlan(db, localProgram.id, data);
        const cycleAfter = await activeCycleId(db);
        if (cycleBefore !== cycleAfter) throw new Error('当前周期状态发生变化，未发送同步确认。请检查后重试。');
        await refresh();
      }
      const savedWeekCount = selectedChatGPTPlan.kind === 'raw_plan_text' ? selectedChatGPTPlan.durationWeeks : data!.weeks.length;
      await ackImportedChatGPTPlan(selectedChatGPTPlan.syncId, { status: 'imported', localPlanId: localProgram.id, savedWeekCount }, syncCode);
      setChatGPTPlans((items) => items.filter((item) => item.syncId !== selectedChatGPTPlan.syncId));
      setSelectedChatGPTPlan(null);
      setChatGPTParsedPlan(null);
      showAlert('导入完成', '计划已完整保存到计划库。未替换或激活当前周期。');
    } catch (error) {
      showAlert('导入未完全确认', error instanceof Error ? error.message : '本地计划可能已保存；请在此计划中重试确认。');
    } finally {
      setChatGPTSaving(false);
    }
  };

  const handlePreviewChatGPTPlanText = async () => {
    if (!selectedChatGPTPlan || selectedChatGPTPlan.kind !== 'raw_plan_text') return;
    if (programs.some((program) => isChatGPTSyncImport(program, selectedChatGPTPlan.syncId))) return;
    setChatGPTParsing(true);
    setChatGPTParsedPlan(null);
    try {
      const parsed = await requestPlanParse({ planText: selectedChatGPTPlan.planText });
      const data = mergePlanTextMetadata(parsedPlanToImportedPlan(parsed), selectedChatGPTPlan.planText);
      assertParsedPlanMatchesInboxDuration(data, selectedChatGPTPlan.durationWeeks);
      setChatGPTParsedPlan(data);
    } catch (error) {
      showAlert('AI 解析未完成', error instanceof Error ? error.message : '计划未写入，仍保持待导入状态。');
    } finally {
      setChatGPTParsing(false);
    }
  };

  const selectChatGPTPlan = (plan: PendingChatGPTPlan) => {
    setSelectedChatGPTPlan(plan);
    setChatGPTParsedPlan(null);
  };

  const doSetActive = async (program: Program) => {
    if (!db) return;
    if (program.requiresInstantiation) {
      setInstantiatingProgram(program);
      setShowInstantiateModal(true);
      const maxes = await getCurrentTrainingMaxes(db);
      setTrainingMaxes(maxes);
      setInstSquatMax(maxes.squat?.value && maxes.squat.value > 0 ? maxes.squat.value : null);
      setInstBenchMax(maxes.bench?.value && maxes.bench.value > 0 ? maxes.bench.value : null);
      setInstDeadliftMax(maxes.deadlift?.value && maxes.deadlift.value > 0 ? maxes.deadlift.value : null);
      return;
    }
    const days = await getAvailableTrainingDays(db, program.id);
    if (days.length === 0) {
      showAlert(t('programOpts.noTrainingDays'), t('programOpts.noTrainingDaysHint'));
      return;
    }
    setWeekOneDays(days);
    setPickingDayProgram(program);
    setShowDayPicker(true);
  };

  const handleDelete = (program: Program) => {
    if (!db) return;
    confirmAction(t('program.deleteProgram'), t('programOpts.programDeleteConfirm', { name: program.name }), async () => {
      await deleteProgram(db, program.id);
      await refresh();
    });
  };

  const handleConfirmDay = async (dayNumber: number) => {
    if (!db || !pickingDayProgram) return;
    setShowDayPicker(false);
    setPickingDayProgram(null);
    const wasReplacing = cycle != null;
    const startDate = new Date().toISOString().slice(0, 10);
    try {
      // Finish the transactional calendar schedule before replacing the active cycle.
      const scheduled = await scheduleProgramDays(db, pickingDayProgram.id, startDate, scheduleWeekdays);
      await setCurrentCycle(db, {
        programId: pickingDayProgram.id,
        goal: pickingDayProgram.goal,
        currentWeek: 1,
        currentDay: dayNumber,
        currentPhase: 'entry',
        trainingDaysPerWeek: daysPerWeek ?? 4,
        startedAt: new Date().toISOString(),
        isActive: true,
      });
      console.log(`[ProgramScreen] Scheduled ${scheduled} program days starting ${startDate}`);
      await refresh();
      if (wasReplacing) {
        showAlert('已替换', `当前激活周期已替换。${scheduled} 个训练日已排入日历。`);
      } else {
        showAlert('已激活', `${scheduled} 个训练日已排入日历。`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      showAlert('激活失败', `当前计划未切换；日历排程未发生部分写入。\n${message}`);
    }
  };

  const handleInstantiate = async () => {
    if (!db || !instantiatingProgram) return;
    if (!instSquatMax || !instBenchMax || !instDeadliftMax) {
      showAlert('数据缺失', '请填写 Squat / Bench / Deadlift 三项基准值。');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(instStartDate)) {
      showAlert('日期格式错误', '请输入 YYYY-MM-DD 格式的开始日期。');
      return;
    }

    // Outlier warnings (non-blocking)
    const warnings: string[] = [];
    if (instSquatMax < 50 || instSquatMax > 400) warnings.push(`Squat ${instSquatMax}kg 超出常见范围 (50-400)`);
    if (instBenchMax < 30 || instBenchMax > 300) warnings.push(`Bench ${instBenchMax}kg 超出常见范围 (30-300)`);
    if (instDeadliftMax < 60 || instDeadliftMax > 450) warnings.push(`Deadlift ${instDeadliftMax}kg 超出常见范围 (60-450)`);

    // Stale data warning
    const staleLifts: string[] = [];
    if (trainingMaxes?.squat?.staleDays && trainingMaxes.squat.staleDays > 60) staleLifts.push('Squat');
    if (trainingMaxes?.bench?.staleDays && trainingMaxes.bench.staleDays > 60) staleLifts.push('Bench');
    if (trainingMaxes?.deadlift?.staleDays && trainingMaxes.deadlift.staleDays > 60) staleLifts.push('Deadlift');
    if (staleLifts.length > 0) warnings.push(`${staleLifts.join('、')} 估算值较旧（>60天），建议确认后再生成`);

    const finalSquat = useTrainingMax ? instSquatMax * (trainingMaxPercent ?? 90) / 100 : instSquatMax;
    const finalBench = useTrainingMax ? instBenchMax * (trainingMaxPercent ?? 90) / 100 : instBenchMax;
    const finalDeadlift = useTrainingMax ? instDeadliftMax * (trainingMaxPercent ?? 90) / 100 : instDeadliftMax;

    setInstantiating(true);
    try {
      await instantiateAndActivate(db, {
        templateProgramId: instantiatingProgram.id,
        startDate: instStartDate,
        userMaxes: { squat: finalSquat, bench: finalBench, deadlift: finalDeadlift },
        scheduleOffsets: scheduleWeekdays,
        trainingDaysPerWeek: 4,
        enableAiFatigueAdjustment: enableAiAdjustment,
        adjustmentWeeks: 2,
        intensityTier: (intensityPreference === 'moderate' ? 'standard' : intensityPreference) as 'conservative' | 'standard' | 'aggressive',
      });
      setShowInstantiateModal(false);
      const wasReplacing = cycle != null && cycle.programId !== instantiatingProgram.id;
      const aiNote = enableAiAdjustment ? '\nAI 疲劳微调已启用（前 2 周）' : '';
      const replaceNote = wasReplacing ? '\n已替换当前激活周期' : '';
      const intensityLabel = intensityPreference === 'conservative' ? '保守' : intensityPreference === 'aggressive' ? '激进' : '标准';

      // Compute first training date from startDate + schedule
      const scheduleOffsets = scheduleWeekdays;
      const startOffset = getFirstTrainingOffset(instStartDate, scheduleOffsets);
      const firstTrainingDateObj = parseLocalDate(instStartDate);
      firstTrainingDateObj.setDate(firstTrainingDateObj.getDate() + startOffset);
      const firstTrainingDate = formatLocalDate(firstTrainingDateObj);

      showAlert('计划已生成',
        `${instantiatingProgram.name} 已生成\n\n` +
        `开始日期：${instStartDate}\n` +
        `第一天训练：${firstTrainingDate}\n` +
        `训练频率：每周 ${scheduleOffsets.length} 天\n` +
        `强度策略：${intensityLabel}\n` +
        `周期长度：33 周\n\n` +
        `已排入日历。${aiNote}${replaceNote}`
      );

      // Navigate to calendar after alert
      setTimeout(() => {
        router.push('/(tabs)/calendar');
      }, 300);
      await refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      showAlert('Instantiation failed', msg);
    } finally {
      setInstantiating(false);
    }
  };

  const handleDeactivate = () => {
    if (!db) return;
    confirmAction(t('program.endCycle'), t('programOpts.cycleDeactivateConfirm'), async () => {
      await deactivateCurrentCycle(db);
      await refresh();
    });
  };

  if (!db || loading) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.loadingText}>{t('common.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { paddingTop: insets.top }]}>
          <Text style={styles.eyebrow}>{t('program.programBuilder')}</Text>
          <Text style={styles.title}>{t('nav.program')}</Text>
          <Text style={styles.subtitle}>{t('programOpts.heroSubtitle')}</Text>
        </View>

        {/* Current Cycle */}
        <SectionHeader title={t('home.currentCycle')} subtitle={t('programOpts.activeBlockHint')} />
        {cycle ? (
          <Card variant="elevated" style={styles.card}>
            <View style={styles.cardTopRow}>
              <Text style={styles.cardKicker}>{t('programOpts.activeBlock')}</Text>
              <Text style={styles.statusPill}>{t('programOpts.week')} {cycle.currentWeek}</Text>
            </View>
            <Text style={styles.cycleName}>
              {programs.find((p) => p.id === cycle.programId)?.name ?? t('programOpts.unknown')}
            </Text>
            <Text style={styles.cycleDetail}>
              {t('programOpts.week')} {cycle.currentWeek} • {t('programOpts.phase')}: {cycle.currentPhase}
            </Text>
            <View style={styles.cycleActions}>
              <Button title={t('program.stopActivePlan')} onPress={handleDeactivate} variant="danger" size="md" fullWidth />
            </View>
          </Card>
        ) : (
          <Card variant="tonal" style={styles.card}>
            <Text style={styles.emptyText}>{t('home.noActiveProgram')}</Text>
          </Card>
        )}

        {/* Generate Button */}
        <SectionHeader title={t('program.aiProgramGenerator')} subtitle={t('programOpts.createNewCycle')} />
        <Card variant="coach" style={styles.card}>
          <Text style={styles.programDesc}>{t('programOpts.aiDraftHint')}</Text>
          <Button
            title={t('program.generateAIProgram')}
            onPress={() => setShowForm(true)}
            variant="primary"
            fullWidth
          />
        </Card>

        {/* Import External Plan */}
        <SectionHeader title={t('program.importExternalPlan')} subtitle={t('programOpts.importPlanHint')} />
        <Card variant="coach" style={styles.card}>
          <Text style={styles.programDesc}>{t('programOpts.importPlanDescription')}</Text>
          <Button
            title={t('program.importExternalPlan')}
            onPress={() => setShowImportModal(true)}
            variant="secondary"
            fullWidth
          />
        </Card>

        <SectionHeader title="ChatGPT 待导入计划" subtitle="检查、预览并明确确认后才会保存到计划库。" />
        <Card variant="coach" style={styles.card}>
          <Text style={styles.programDesc}>该计划将保存到计划库，不会自动替换或激活当前周期。</Text>
          <Button
            title={chatGPTConfigured ? (chatGPTPlans.length ? `查看 ${chatGPTPlans.length} 个 ChatGPT 待导入计划` : '检查 ChatGPT 待导入计划') : '前往设置同步码'}
            onPress={() => chatGPTConfigured ? void checkChatGPTPlans() : router.push('/settings')}
            loading={chatGPTChecking}
            variant="secondary"
            fullWidth
          />
        </Card>

        {/* Program Library */}
        <SectionHeader title={t('program.programLibrary')} subtitle={`${programs.length} ${t('programOpts.savedProgram')}${programs.length === 1 ? '' : 's'}`} />
        {programs.length === 0 ? (
          <Card variant="outlined" style={styles.card}>
            <Text style={styles.emptyText}>{t('programOpts.noSavedPrograms')}</Text>
          </Card>
        ) : (
          programs.map((program) => (
            <Card key={program.id} testID={program.id === 'seed-program-brad-full-cycle' ? 'brad-excel-card' : undefined} style={styles.card} variant="outlined">
              <View style={styles.cardTopRow}>
                <Text style={styles.cardKicker}>{program.source === 'imported_excel' ? 'Excel 导入' : program.source === 'manual' ? '手动创建' : program.source.replace('_', ' ')}</Text>
                <Text style={styles.statusPill}>{program.durationWeeks} {t('programOpts.weeks')}</Text>
              </View>
              <Text style={styles.programName}>{program.id.startsWith('seed-program-') ? t(`seedPrograms.${program.id}.name`) : program.name}</Text>
              <Text style={styles.programMeta}>
                {t(`program.${program.type}`)} • {program.durationWeeks} {t('programOpts.weeks')} • {program.source === 'imported_excel' ? 'Excel 导入' : program.source === 'manual' ? '手动创建' : program.source.replace('_', ' ')}
              </Text>
              {program.goal && (
                <Text style={styles.programGoal}>{program.id.startsWith('seed-program-') ? t(`seedPrograms.${program.id}.goal`) : program.goal}</Text>
              )}
              {program.description && (
                <Text style={styles.programDesc}>{program.id.startsWith('seed-program-') ? t(`seedPrograms.${program.id}.description`) : program.description}</Text>
              )}
              <View style={styles.programActions}>
                {cycle?.programId === program.id ? (
                  <Text style={styles.activeIndicator}>当前已激活</Text>
                ) : (
                  <Button
                    testID="brad-excel-activate-btn"
                    title={program.requiresInstantiation ? '生成并激活' : t('program.setActive')}
                    onPress={() => handleSetActive(program)}
                    variant="secondary"
                    size="sm"
                  />
                )}
                <Button
                    title={t('common.delete')}
                  onPress={() => handleDelete(program)}
                  variant="ghost"
                  size="sm"
                />
              </View>
            </Card>
          ))
        )}
      </ScrollView>

      {/* Generation Form Modal */}
      <Modal visible={showForm} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={styles.safeArea}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalKicker}>{t('program.aiProgramGenerator')}</Text>
                <Text style={styles.modalTitle}>{t('program.generateProgram')}</Text>
              </View>
              <Pressable onPress={() => setShowForm(false)} accessibilityRole="button">
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </View>

            <Card variant="elevated" style={styles.card}>
              <SelectChips label={t('program.goal')} value={goalType} options={goalTypeOptions} onChange={setGoalType} t={t} />
              <SelectChips label={t('program.experience')} value={experienceLevel} options={experienceOptions} onChange={setExperienceLevel} t={t} />
              <NumberField label={t('programOpts.daysPerWeek')} value={daysPerWeek} onChangeValue={setDaysPerWeek} step={1} min={2} max={6} />
              <NumberField label={t('programOpts.sessionDuration')} value={sessionDuration} onChangeValue={setSessionDuration} step={5} min={45} max={150} unit="min" />
              <NumberField label={t('programOpts.programWeeks')} value={durationWeeks} onChangeValue={setDurationWeeks} step={1} min={3} max={16} />
              <MultiSelectChips label={t('program.weakPoints')} values={weakPoints} options={weakPointOptions} onChange={setWeakPoints} t={t} />
              <MultiSelectChips label={t('program.availableEquipment')} values={availableEquipment} options={equipmentOptions} onChange={setAvailableEquipment} t={t} />
              <MultiSelectChips label={t('program.limitations')} values={limitations} options={limitationOptions} onChange={setLimitations} t={t} />
              <SelectChips label={t('program.volume')} value={volumeTolerance} options={volumeOptions} onChange={setVolumeTolerance} t={t} />
              <SelectChips label={t('program.intensity')} value={intensityPreference} options={intensityOptions} onChange={setIntensityPreference} t={t} />
              <SelectChips label={t('program.progression')} value={progressionStyle} options={progressionOptions} onChange={setProgressionStyle} t={t} />
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>{t('program.includeDeloadWeek')}</Text>
                <Switch value={includeDeload} onValueChange={setIncludeDeload} trackColor={{ true: colors.primary }} />
              </View>
            </Card>

            <SectionHeader title={t('program.current1RM')} subtitle={t('programOpts.anchorPercentages')} />
            <Card style={styles.card}>
              <NumberField label={t('analytics.squat')} value={squatMax} onChangeValue={setSquatMax} step={2.5} min={0} unit="kg" />
              <NumberField label={t('analytics.bench')} value={benchMax} onChangeValue={setBenchMax} step={2.5} min={0} unit="kg" />
              <NumberField label={t('analytics.deadlift')} value={deadliftMax} onChangeValue={setDeadliftMax} step={2.5} min={0} unit="kg" />
            </Card>

            <Button
              title={generating ? t('program.generating') : t('program.generateProgram')}
              onPress={() => void handleGenerate()}
              loading={generating}
              disabled={generating}
              fullWidth
            />
            {generating && (
              <Text style={styles.generatingHint}>{t('programOpts.generatingHint')}</Text>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Day Picker Modal */}
      <Modal visible={showDayPicker} animationType="slide" presentationStyle="pageSheet" transparent>
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.content}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalKicker}>{t('program.setActive')}</Text>
                <Text style={styles.modalTitle}>{t('programOpts.pickStartingDay')}</Text>
              </View>
              <Pressable onPress={() => { setShowDayPicker(false); setPickingDayProgram(null); }} accessibilityRole="button">
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </View>
            <Text style={styles.pickDayHint}>{t('programOpts.pickDayHint', { name: pickingDayProgram?.name ?? '' })}</Text>
            <SectionHeader title="选择每周训练日" subtitle="按你的计划安排训练日期" />
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md }}>
              {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((_label, i) => (
                <Pressable
                  key={i}
                  onPress={() => {
                    setScheduleWeekdays(prev =>
                      prev.includes(i) ? prev.filter(d => d !== i) : [...prev, i].sort()
                    );
                  }}
                  style={[
                    { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
                    scheduleWeekdays.includes(i)
                      ? { backgroundColor: colors.primary, borderColor: colors.primary }
                      : { borderColor: colors.borderLight }
                  ]}
                >
                  <Text style={{ fontSize: 10, fontWeight: '600', color: scheduleWeekdays.includes(i) ? '#fff' : colors.textSecondary }}>
                    {['一','二','三','四','五','六','日'][i]}
                  </Text>
                </Pressable>
              ))}
            </View>
            {weekOneDays.length === 0 ? (
              <Card variant="tonal" style={styles.card}>
                <Text style={styles.emptyText}>{t('programOpts.noTrainingDays')}</Text>
                <Text style={{ ...typography.footnote, color: colors.textTertiary, marginTop: spacing.xs }}>{t('programOpts.noTrainingDaysHint')}</Text>
              </Card>
            ) : (
            weekOneDays.map((day) => (
              <Pressable
                key={day.id}
                onPress={() => void handleConfirmDay(day.dayNumber)}
                style={styles.dayCard}
              >
                <Text style={styles.dayCardTitle}>Day {day.dayNumber}: {day.title}</Text>
                {day.mainFocus && <Text style={styles.dayCardFocus}>{day.mainFocus}</Text>}
                {day.estimatedDuration && (
                  <Text style={styles.dayCardDuration}>~{day.estimatedDuration} min</Text>
                )}
              </Pressable>
            ))
            )}
          </View>
        </SafeAreaView>
      </Modal>

      {/* Instantiate Modal */}
      <Modal visible={showInstantiateModal} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={styles.safeArea}>
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalKicker}>生成并激活</Text>
                <Text style={styles.modalTitle}>{instantiatingProgram?.name ?? ''}</Text>
              </View>
              <Pressable onPress={() => { setShowInstantiateModal(false); setInstantiatingProgram(null); }}>
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </View>
            <Card style={styles.card}>
              <TextField testID="instantiate-start-date" label="Start date (YYYY-MM-DD)" value={instStartDate} onChangeText={setInstStartDate} placeholder="2026-06-12" />

              <Text style={styles.sectionKicker}>当前能力基准</Text>
              <Text style={{ ...typography.footnote, color: colors.textSecondary, marginBottom: spacing.sm }}>
                已自动读取分析页 e1RM，可手动修改
              </Text>

              <NumberField testID="instantiate-squat" label="Squat (kg)" value={instSquatMax} onChangeValue={setInstSquatMax} step={2.5} min={20} />
              <Text style={styles.sourceHint}>
                {trainingMaxes?.squat?.source === 'analytics_e1rm' ? '来自分析估算 e1RM' :
                 trainingMaxes?.squat?.source === 'manual_1rm' ? '来自手动 1RM' :
                 '暂无数据，请手动输入'}
                {trainingMaxes?.squat?.staleDays && trainingMaxes.squat.staleDays > 60 && ' · 估算值较旧，请确认'}
              </Text>

              <NumberField testID="instantiate-bench" label="Bench (kg)" value={instBenchMax} onChangeValue={setInstBenchMax} step={2.5} min={20} />
              <Text style={styles.sourceHint}>
                {trainingMaxes?.bench?.source === 'analytics_e1rm' ? '来自分析估算 e1RM' :
                 trainingMaxes?.bench?.source === 'manual_1rm' ? '来自手动 1RM' :
                 '暂无数据，请手动输入'}
                {trainingMaxes?.bench?.staleDays && trainingMaxes.bench.staleDays > 60 && ' · 估算值较旧，请确认'}
              </Text>

              <NumberField testID="instantiate-deadlift" label="Deadlift (kg)" value={instDeadliftMax} onChangeValue={setInstDeadliftMax} step={2.5} min={20} />
              <Text style={styles.sourceHint}>
                {trainingMaxes?.deadlift?.source === 'analytics_e1rm' ? '来自分析估算 e1RM' :
                 trainingMaxes?.deadlift?.source === 'manual_1rm' ? '来自手动 1RM' :
                 '暂无数据，请手动输入'}
                {trainingMaxes?.deadlift?.staleDays && trainingMaxes.deadlift.staleDays > 60 && ' · 估算值较旧，请确认'}
              </Text>

              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchLabel}>使用 Training Max</Text>
                  <Text style={{ ...typography.footnote, color: colors.textSecondary }}>
                    {useTrainingMax ? `e1RM × ${trainingMaxPercent ?? 90}% = ${Math.round((instSquatMax ?? 0) * (trainingMaxPercent ?? 90) / 100)}kg / ${Math.round((instBenchMax ?? 0) * (trainingMaxPercent ?? 90) / 100)}kg / ${Math.round((instDeadliftMax ?? 0) * (trainingMaxPercent ?? 90) / 100)}kg` : '直接使用上方 e1RM 作为换算基准'}
                  </Text>
                </View>
                <Switch value={useTrainingMax} onValueChange={setUseTrainingMax} trackColor={{ true: colors.primary }} />
              </View>
              {useTrainingMax && (
                <NumberField label="Training Max 百分比" value={trainingMaxPercent} onChangeValue={setTrainingMaxPercent} step={1} min={80} max={100} />
              )}

              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchLabel}>AI 疲劳微调</Text>
                  <Text style={{ ...typography.footnote, color: colors.textSecondary }}>仅调整前 1-2 周重量，不改变计划结构</Text>
                </View>
                <Switch value={enableAiAdjustment} onValueChange={setEnableAiAdjustment} trackColor={{ true: colors.primary }} />
              </View>
              <Text style={{ ...typography.footnote, color: colors.textSecondary, marginTop: spacing.sm }}>
                Schedule: Mon/Tue/Thu/Fri each week.
              </Text>
            </Card>
            <Button
              testID="instantiate-generate-btn"
              title={instantiating ? 'Instantiating...' : '生成并激活'}
              onPress={() => void handleInstantiate()}
              loading={instantiating}
              disabled={instantiating}
              fullWidth
            />
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Import External Plan Modal */}
      <Modal visible={showImportModal} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={styles.safeArea}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalKicker}>{t('program.importExternalPlan')}</Text>
                <Text style={styles.modalTitle}>{t('program.importPlanTitle')}</Text>
              </View>
              <Pressable
                onPress={() => {
                  setShowImportModal(false);
                  setImportParsedPlan(null);
                  setImportPlanText('');
                }}
                accessibilityRole="button"
              >
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </View>

            <Text style={styles.pickDayHint}>{t('program.importPlanDescription')}</Text>

            <TextField
              label={t('program.pastePlanText')}
              value={importPlanText}
              onChangeText={setImportPlanText}
              placeholder={t('program.pastePlanPlaceholder')}
              multiline
            />

            <Button
              title={importParsing ? t('program.parsing') : t('program.parsePlan')}
              onPress={() => void handleParsePlan()}
              loading={importParsing}
              disabled={importParsing || !importPlanText.trim()}
              fullWidth
            />

            {importParsedPlan && (
              <>
                <SectionHeader
                  title={t('program.parsedPreview')}
                  subtitle={importParsedPlan.data.name}
                />
                <ImportedPlanPreview plan={parsedPlanToImportedPlan(importParsedPlan)} />
                <Button
                  title={importSaving ? 'Saving…' : t('program.saveToLibrary')}
                  onPress={() => void handleSaveImported()}
                  loading={importSaving}
                  disabled={importSaving}
                  fullWidth
                />
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal visible={showChatGPTPlans} animationType="slide" presentationStyle="pageSheet">
        <SafeAreaView style={styles.safeArea}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalKicker}>ChatGPT 计划同步</Text>
                <Text style={styles.modalTitle}>{selectedChatGPTPlan ? (selectedChatGPTPlan.kind === 'raw_plan_text' ? selectedChatGPTPlan.planName : selectedChatGPTPlan.plan.name) : '待导入计划'}</Text>
              </View>
              <Pressable onPress={() => { setShowChatGPTPlans(false); setSelectedChatGPTPlan(null); }} accessibilityRole="button">
                <Text style={styles.cancelText}>{t('common.cancel')}</Text>
              </Pressable>
            </View>

            {selectedChatGPTPlan ? (
              selectedChatGPTPlan.kind === 'structured_plan' ? (
                <>
                  <Text style={styles.pickDayHint}>请检查完整计划结构。该计划将保存到计划库，不会自动替换或激活当前周期。</Text>
                  <ImportedPlanPreview plan={adaptChatGPTPlanToImportedPlan({ schemaVersion: 1, source: 'chatgpt_project', sourcePlanId: selectedChatGPTPlan.sourcePlanId, plan: selectedChatGPTPlan.plan })} />
                  <Button title={chatGPTSaving ? '正在保存并确认…' : '确认保存到计划库'} onPress={() => void handleSaveChatGPTPlan()} loading={chatGPTSaving} disabled={chatGPTSaving} fullWidth />
                  <Button title="返回待导入列表" onPress={() => setSelectedChatGPTPlan(null)} variant="ghost" fullWidth />
                </>
              ) : (
                <>
                  <Text style={styles.pickDayHint}>来自 ChatGPT，等待 AI 解析。预计 {selectedChatGPTPlan.durationWeeks} 周；解析、保存和确认均不会自动激活或替换当前周期。</Text>
                  {programs.some((program) => isChatGPTSyncImport(program, selectedChatGPTPlan.syncId)) ? (
                    <>
                      <Text style={styles.pickDayHint}>此计划已完整保存到本地。只需重试服务器确认，不会重新解析或创建副本。</Text>
                      <Button title={chatGPTSaving ? '正在重试确认…' : '重试同步确认'} onPress={() => void handleSaveChatGPTPlan()} loading={chatGPTSaving} disabled={chatGPTSaving} fullWidth />
                    </>
                  ) : (
                    <>
                      <Button title={chatGPTParsing ? '正在 AI 解析…' : 'AI 解析并预览'} onPress={() => void handlePreviewChatGPTPlanText()} loading={chatGPTParsing} disabled={chatGPTParsing} fullWidth />
                      {chatGPTParsedPlan ? (
                        <>
                          <SectionHeader title={t('program.parsedPreview')} subtitle={`${chatGPTParsedPlan.weeks.length} 周完整解析`} />
                          <ImportedPlanPreview plan={chatGPTParsedPlan} />
                          <Button title={chatGPTSaving ? '正在保存并确认…' : '确认保存到计划库'} onPress={() => void handleSaveChatGPTPlan()} loading={chatGPTSaving} disabled={chatGPTSaving} fullWidth />
                        </>
                      ) : null}
                    </>
                  )}
                  <Button title="返回待导入列表" onPress={() => { setSelectedChatGPTPlan(null); setChatGPTParsedPlan(null); }} variant="ghost" fullWidth />
                </>
              )
            ) : (
              <>
                <Text style={styles.pickDayHint}>共 {chatGPTPlans.length} 个待导入计划。选择一项后可查看所有周次、训练日、动作与组次处方。</Text>
                <Button title="重新检查" onPress={() => void checkChatGPTPlans(false)} loading={chatGPTChecking} disabled={chatGPTChecking} variant="secondary" fullWidth />
                {chatGPTPlans.map((plan) => (
                  <Card key={plan.syncId} variant="outlined" style={styles.card}>
                    <Text style={styles.programName}>{plan.kind === 'raw_plan_text' ? plan.planName : plan.plan.name}</Text>
                    <Text style={styles.programMeta}>{plan.kind === 'raw_plan_text' ? `${plan.durationWeeks} 周 · 来自 ChatGPT，等待 AI 解析` : `${plan.plan.durationWeeks} 周`} · {new Date(plan.createdAt).toLocaleString()}</Text>
                    <Button title={plan.kind === 'raw_plan_text' ? 'AI 解析并预览' : '查看完整计划并确认'} onPress={() => selectChatGPTPlan(plan)} variant="secondary" size="sm" />
                  </Card>
                ))}
                {!chatGPTPlans.length ? <Card variant="tonal" style={styles.card}><Text style={styles.emptyText}>暂无待导入计划。</Text></Card> : null}
              </>
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {__DEV__ && (
        <Pressable onPress={() => router.push('/debug/program-intensity')} style={styles.devLink}>
          <Text style={styles.devLinkText}>🔧 强度检查 (Dev)</Text>
        </Pressable>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing.dockBottomInset,
    gap: spacing.md,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    ...typography.subhead,
    color: colors.textSecondary,
  },
  hero: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
  eyebrow: { ...typography.overline, color: colors.primary, marginBottom: spacing.xs },
  title: {
    ...typography.largeTitle,
    color: colors.textPrimary,
  },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: spacing.xs, lineHeight: 22 },
  card: {
    marginBottom: spacing.sm,
    gap: spacing.md,
  },
  cardTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  cardKicker: { ...typography.overline, color: colors.primary },
  statusPill: { ...typography.caption, color: colors.recovery, fontWeight: '800', backgroundColor: colors.successSoft, borderRadius: radius.full, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, overflow: 'hidden' },
  cycleName: {
    ...typography.title3,
    color: colors.textPrimary,
  },
  cycleDetail: {
    ...typography.subhead,
    color: colors.textSecondary,
    lineHeight: 20,
  },
  cycleActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  emptyText: {
    ...typography.body,
    color: colors.textTertiary,
    textAlign: 'center',
  },
  programName: {
    ...typography.headline,
    color: colors.textPrimary,
    marginTop: -spacing.xs,
  },
  programMeta: {
    ...typography.footnote,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  programGoal: {
    ...typography.footnote,
    color: colors.primary,
    marginBottom: spacing.sm,
    lineHeight: 18,
  },
  programDesc: {
    ...typography.subhead,
    color: colors.textSecondary,
    lineHeight: 20,
  },
  programActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  modalTitle: {
    ...typography.title2,
    color: colors.textPrimary,
  },
  modalKicker: { ...typography.overline, color: colors.primary, marginBottom: 2 },
  cancelText: {
    ...typography.body,
    color: colors.primary,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  switchLabel: {
    ...typography.body,
    color: colors.textPrimary,
  },
  sectionKicker: { ...typography.overline, color: colors.primary, marginTop: spacing.md, marginBottom: spacing.xs },
  sourceHint: { ...typography.caption, color: colors.textTertiary, marginTop: -spacing.sm, marginBottom: spacing.sm },
  activeIndicator: { ...typography.footnote, color: colors.success, fontWeight: '800', paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  selectorBlock: { gap: spacing.sm },
  selectorLabel: { ...typography.subhead, color: colors.textSecondary, fontWeight: '700' },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.surfaceMuted, borderRadius: radius.full, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  chipSelected: { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
  chipText: { ...typography.footnote, color: colors.textSecondary, fontWeight: '700' },
  chipTextSelected: { color: colors.primary },
  generatingHint: {
    ...typography.footnote,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.md,
  },
  pickDayHint: {
    ...typography.body,
    color: colors.textSecondary,
    marginBottom: spacing.lg,
    lineHeight: 22,
  },
  dayCard: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  dayCardTitle: {
    ...typography.headline,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  dayCardFocus: {
    ...typography.subhead,
    color: colors.primary,
    marginBottom: spacing.xs,
  },
  dayCardDuration: {
    ...typography.footnote,
    color: colors.textTertiary,
  },
  devLink: {
    position: 'absolute', bottom: 8, right: 16,
    paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
    borderRadius: radius.full, backgroundColor: colors.surfaceMuted,
    borderWidth: 1, borderColor: colors.warning,
  },
  devLinkText: {
    ...typography.footnote, color: colors.warning, fontWeight: '700',
  },
});
