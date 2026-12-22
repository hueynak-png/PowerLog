import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';

import { Button, Card, SectionHeader } from '@/src/components/ui';
import type { CurrentCycle, CyclePhase, Program, ProgramDay } from '@/src/domain/types';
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
import type { PendingChatGPTPlan } from '@/src/services/chatgptPlanSyncTypes';
import { activeCycleId, chatGPTSyncMarker, isChatGPTSyncImport, saveImportedPlan, verifyImportedPlan, type ImportedPlanData } from '@/src/services/importedPlanService';
import { parseCanonicalChatGPTPlanText } from '@/src/services/parseCanonicalChatGPTPlanText';
import { instantiateAndActivate } from '@/src/services/programInstantiation';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import type { CurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

import {
  parsedPlanToImportedPlan,
  type ExperienceLevel,
  type GoalType,
  type IntensityPreference,
  type ProgressionStyle,
  type VolumeTolerance,
} from './components/ProgramFormControls';
import {
  AIProgramGeneratorModal,
  ChatGPTPendingPlansModal,
  DayPickerModal,
  ExternalPlanImportModal,
  ProgramInstantiateModal,
} from './components/ProgramModals';

export function ProgramScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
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
    void listPendingChatGPTPlans()
      .then((items) => {
        if (mounted) setChatGPTPlans(items);
      })
      .catch(() => {
        // Initial detection is intentionally quiet; manual checks show safe diagnostics.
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
    setChatGPTChecking(true);
    try {
      const items = await listPendingChatGPTPlans();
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
      await ackImportedChatGPTPlan(selectedChatGPTPlan.syncId, { status: 'imported', localPlanId: localProgram.id, savedWeekCount });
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
      const data = parseCanonicalChatGPTPlanText(selectedChatGPTPlan.planText);
      assertParsedPlanMatchesInboxDuration(data, selectedChatGPTPlan.durationWeeks);
      setChatGPTParsedPlan(data);
    } catch (error) {
      showAlert('计划解析未完成', error instanceof Error ? error.message : '计划未写入，仍保持待导入状态。');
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
        trainingDaysPerWeek: scheduleWeekdays.length || 4,
        enableAiFatigueAdjustment: enableAiAdjustment,
        adjustmentWeeks: 2,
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
          <ActivityIndicator color={theme.primary} />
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
        <Card variant="outlined" style={styles.card}>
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
        <Card variant="outlined" style={styles.card}>
          <Text style={styles.programDesc}>{t('programOpts.importPlanDescription')}</Text>
          <Button
            title={t('program.importExternalPlan')}
            onPress={() => setShowImportModal(true)}
            variant="secondary"
            size="md"
            fullWidth
          />
        </Card>

        <SectionHeader title="ChatGPT 待导入计划" subtitle="检查、预览并明确确认后才会保存到计划库。" />
        <Card variant="outlined" style={styles.card}>
          <Text style={styles.programDesc}>该计划将保存到计划库，不会自动替换或激活当前周期。</Text>
          <Button
            title={chatGPTPlans.length ? `查看 ${chatGPTPlans.length} 个 ChatGPT 待导入计划` : '检查 ChatGPT 待导入计划'}
            onPress={() => void checkChatGPTPlans()}
            loading={chatGPTChecking}
            variant="secondary"
            size="md"
            fullWidth
          />
        </Card>

        {/* Program Library */}
        <SectionHeader
          title={t('program.programLibrary')}
          subtitle={`${programs.length} ${t('programOpts.savedProgram')}${i18n.language?.startsWith('zh') || programs.length === 1 ? '' : 's'}`}
        />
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
                {t(`program.${program.type}`)}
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
                  variant="dangerSoft"
                  size="sm"
                />
              </View>
            </Card>
          ))
        )}
      </ScrollView>

      <AIProgramGeneratorModal
        visible={showForm}
        onClose={() => setShowForm(false)}
        t={t}
        goalType={goalType}
        setGoalType={setGoalType}
        experienceLevel={experienceLevel}
        setExperienceLevel={setExperienceLevel}
        daysPerWeek={daysPerWeek}
        setDaysPerWeek={setDaysPerWeek}
        sessionDuration={sessionDuration}
        setSessionDuration={setSessionDuration}
        durationWeeks={durationWeeks}
        setDurationWeeks={setDurationWeeks}
        weakPoints={weakPoints}
        setWeakPoints={setWeakPoints}
        availableEquipment={availableEquipment}
        setAvailableEquipment={setAvailableEquipment}
        limitations={limitations}
        setLimitations={setLimitations}
        volumeTolerance={volumeTolerance}
        setVolumeTolerance={setVolumeTolerance}
        intensityPreference={intensityPreference}
        setIntensityPreference={setIntensityPreference}
        progressionStyle={progressionStyle}
        setProgressionStyle={setProgressionStyle}
        includeDeload={includeDeload}
        setIncludeDeload={setIncludeDeload}
        squatMax={squatMax}
        setSquatMax={setSquatMax}
        benchMax={benchMax}
        setBenchMax={setBenchMax}
        deadliftMax={deadliftMax}
        setDeadliftMax={setDeadliftMax}
        generating={generating}
        onGenerate={() => void handleGenerate()}
      />

      <DayPickerModal
        visible={showDayPicker}
        onClose={() => {
          setShowDayPicker(false);
          setPickingDayProgram(null);
        }}
        t={t}
        pickingDayProgram={pickingDayProgram}
        scheduleWeekdays={scheduleWeekdays}
        setScheduleWeekdays={setScheduleWeekdays}
        weekOneDays={weekOneDays}
        onConfirmDay={(dayNumber) => void handleConfirmDay(dayNumber)}
      />

      <ProgramInstantiateModal
        visible={showInstantiateModal}
        onClose={() => {
          setShowInstantiateModal(false);
          setInstantiatingProgram(null);
        }}
        t={t}
        instantiatingProgram={instantiatingProgram}
        instStartDate={instStartDate}
        setInstStartDate={setInstStartDate}
        instSquatMax={instSquatMax}
        setInstSquatMax={setInstSquatMax}
        instBenchMax={instBenchMax}
        setInstBenchMax={setInstBenchMax}
        instDeadliftMax={instDeadliftMax}
        setInstDeadliftMax={setInstDeadliftMax}
        trainingMaxes={trainingMaxes}
        useTrainingMax={useTrainingMax}
        setUseTrainingMax={setUseTrainingMax}
        trainingMaxPercent={trainingMaxPercent}
        setTrainingMaxPercent={setTrainingMaxPercent}
        enableAiAdjustment={enableAiAdjustment}
        setEnableAiAdjustment={setEnableAiAdjustment}
        instantiating={instantiating}
        onInstantiate={() => void handleInstantiate()}
      />

      <ExternalPlanImportModal
        visible={showImportModal}
        onClose={() => {
          setShowImportModal(false);
          setImportParsedPlan(null);
          setImportPlanText('');
        }}
        t={t}
        importPlanText={importPlanText}
        setImportPlanText={setImportPlanText}
        importParsing={importParsing}
        onParse={() => void handleParsePlan()}
        importParsedPlan={importParsedPlan}
        importSaving={importSaving}
        onSave={() => void handleSaveImported()}
      />

      <ChatGPTPendingPlansModal
        visible={showChatGPTPlans}
        onClose={() => {
          setShowChatGPTPlans(false);
          setSelectedChatGPTPlan(null);
        }}
        t={t}
        programs={programs}
        chatGPTPlans={chatGPTPlans}
        chatGPTChecking={chatGPTChecking}
        selectedChatGPTPlan={selectedChatGPTPlan}
        setSelectedChatGPTPlan={setSelectedChatGPTPlan}
        chatGPTParsedPlan={chatGPTParsedPlan}
        setChatGPTParsedPlan={setChatGPTParsedPlan}
        chatGPTParsing={chatGPTParsing}
        chatGPTSaving={chatGPTSaving}
        onRecheck={() => void checkChatGPTPlans(false)}
        onSelectPlan={selectChatGPTPlan}
        onPreviewRawText={() => void handlePreviewChatGPTPlanText()}
        onSavePlan={() => void handleSaveChatGPTPlan()}
      />
    </SafeAreaView>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: theme.background },
    content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset + 24, gap: spacing.md },
    loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
    hero: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
    eyebrow: { ...typography.overline, color: theme.textSecondary, marginBottom: spacing.xs },
    title: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.xs, lineHeight: 22 },
    card: { marginBottom: spacing.sm, gap: spacing.md },
    cardTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    cardKicker: { ...typography.overline, color: theme.textSecondary },
    statusPill: {
      ...typography.caption,
      color: theme.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      overflow: 'hidden',
    },
    cycleName: { ...typography.title3, color: theme.textPrimary },
    cycleDetail: { ...typography.subhead, color: theme.textSecondary, lineHeight: 20 },
    cycleActions: { flexDirection: 'row', gap: spacing.sm },
    emptyText: { ...typography.body, color: theme.textTertiary, textAlign: 'center' },
    programName: { ...typography.headline, color: theme.textPrimary, marginTop: -spacing.xs },
    programMeta: { ...typography.footnote, color: theme.textSecondary, marginBottom: spacing.xs },
    programGoal: { ...typography.footnote, color: theme.accent, fontWeight: '600', marginBottom: spacing.xs, lineHeight: 18 },
    programDesc: { ...typography.subhead, color: theme.textSecondary, lineHeight: 20 },
    programActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xs },
    activeIndicator: {
      ...typography.footnote,
      color: theme.success,
      fontWeight: '800',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
  });
