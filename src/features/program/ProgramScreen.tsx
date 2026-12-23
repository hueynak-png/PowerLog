import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Svg, { Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import {
  Button,
  GeminiBackdrop,
  GeminiSparkle,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
} from '@/src/components/ui';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import type { CurrentCycle, CyclePhase, Program, ProgramDay } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatLocalDate, parseLocalDate, getFirstTrainingOffset } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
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
import { saveImportedPlan, verifyImportedPlan } from '@/src/services/importedPlanService';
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
  DayPickerModal,
  ExternalPlanImportModal,
  ProgramInstantiateModal,
} from './components/ProgramModals';

export function ProgramScreen() {
  const { t, i18n } = useTranslation();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const isZh = i18n.language?.startsWith('zh');
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);
  const [programs, setPrograms] = useState<Program[]>([]);
  const [cycle, setCycle] = useState<CurrentCycle | null>(null);
  const [activeWeekDays, setActiveWeekDays] = useState<ProgramDay[]>([]);
  const [previewDay, setPreviewDay] = useState<ProgramDay | null>(null);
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

  const refresh = useCallback(async () => {
    if (!db) return;
    setLoading(true);
    const [progs, activeCycle] = await Promise.all([
      getPrograms(db),
      getCurrentCycle(db),
    ]);
    setPrograms(progs);
    setCycle(activeCycle);
    if (activeCycle) {
      const days = await getProgramDaysForWeek(db, activeCycle.programId, activeCycle.currentWeek);
      setActiveWeekDays(days);
    } else {
      setActiveWeekDays([]);
    }
    setLoading(false);
  }, [db]);

  useEffect(() => { void refresh(); }, [refresh]);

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
    triggerHapticSelection();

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
    triggerHapticSelection();
    confirmAction(t('program.deleteProgram'), t('programOpts.programDeleteConfirm', { name: program.name }), async () => {
      await deleteProgram(db, program.id);
      await refresh();
    });
  };

  const handleConfirmDay = async (dayNumber: number) => {
    if (!db || !pickingDayProgram) return;
    triggerHapticSelection();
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
    triggerHapticSelection();
    confirmAction(t('program.endCycle'), t('programOpts.cycleDeactivateConfirm'), async () => {
      await deactivateCurrentCycle(db);
      await refresh();
    });
  };

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.075), 0 14px 36px rgba(0, 0, 0, 0.44)'
          : '0 10px 28px rgba(15, 23, 42, 0.065), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webGroupedShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 8px 24px rgba(0, 0, 0, 0.34)'
          : '0 6px 20px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  if (!db || loading) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loading')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const activeProgram = cycle ? programs.find((p) => p.id === cycle.programId) : undefined;
  const totalCycleWeeks = cycle ? Math.max(activeProgram?.durationWeeks ?? cycle.currentWeek ?? 1, 1) : 1;
  const clampedCycleWeek = cycle ? Math.max(1, Math.min(cycle.currentWeek, totalCycleWeeks)) : 1;
  const cycleProgress = cycle ? Math.max(0, Math.min(1, clampedCycleWeek / totalCycleWeeks)) : 0;
  const cyclePhaseLabel = cycle
    ? isZh
      ? ({
          entry: '适应期',
          accumulation: '累积期',
          intensification: '强化期',
          deload: '减载期',
          peak: '冲顶期',
          test: '测试期',
          maintenance: '维持期',
        }[cycle.currentPhase] ?? cycle.currentPhase)
      : cycle.currentPhase
    : '';
  const currentCycleDay = cycle
    ? activeWeekDays.find((day) => day.dayNumber === cycle.currentDay) ?? activeWeekDays[0] ?? null
    : null;

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              { paddingBottom: spacing.dockBottomInset + 24 + insets.bottom },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {/* Open A2 Frameless Large Title Header */}
            <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
              <Text style={styles.title}>{t('nav.program')}</Text>
              <Text style={styles.subtitle}>{t('programOpts.heroSubtitle')}</Text>
            </View>

            {/* Active Cycle — Sculpted 28px Floating Hero Island */}
            <SectionHeader title={t('home.currentCycle')} subtitle={t('programOpts.activeBlockHint')} />
            {cycle ? (
              <View style={[styles.heroIsland28, webIslandShadow]}>
                <View style={styles.cycleHeroRow}>
                  <ProgressRing
                    progress={cycleProgress}
                    size={56}
                    strokeWidth={5}
                    color={theme.primary}
                    trackColor={theme.surfaceMuted}
                  >
                    <Text style={styles.cycleRingText}>{`W${cycle.currentWeek}`}</Text>
                  </ProgressRing>

                  <View style={styles.cycleHeroInfo}>
                    <Text style={styles.cycleName} numberOfLines={2}>
                      {activeProgram?.name ?? t('programOpts.unknown')}
                    </Text>
                    <View style={styles.cyclePillsRow}>
                      <View style={styles.weekBadgePill}>
                        <Text style={styles.weekBadgeText}>
                          {`${t('programOpts.week')} ${cycle.currentWeek}/${totalCycleWeeks}`}
                        </Text>
                      </View>
                      <View style={styles.phaseBadgePill}>
                        <Text style={styles.phaseBadgeText}>{cyclePhaseLabel}</Text>
                      </View>
                    </View>
                  </View>
                </View>

                {activeWeekDays.length > 0 && (
                  <View style={styles.weekInsetGroup}>
                    <View style={styles.weekInsetHeader}>
                      <Text style={styles.weekListTitle}>
                        {isZh ? '本周课表（点击预览）' : 'This Week (Tap to Preview)'}
                      </Text>
                      <Text style={styles.weekListCount}>
                        {`${activeWeekDays.length} ${isZh ? '练' : 'days'}`}
                      </Text>
                    </View>
                    {activeWeekDays.map((day, idx) => {
                      const isCurrentDay = day.dayNumber === cycle.currentDay;
                      const dateLabel = day.scheduledDate
                        ? day.scheduledDate.length >= 10
                          ? day.scheduledDate.slice(5, 10)
                          : day.scheduledDate
                        : null;
                      return (
                        <View key={day.id}>
                          {idx > 0 ? <View style={styles.weekRowDivider} /> : null}
                          <Pressable
                            onPress={() => {
                              triggerHapticSelection();
                              setPreviewDay(day);
                            }}
                            accessibilityRole="button"
                            accessibilityLabel={`D${day.dayNumber} ${day.title}`}
                            style={({ pressed }) => [styles.dayRow, pressed && styles.rowPressed]}
                          >
                            <View style={[styles.dayPill, isCurrentDay && styles.dayPillCurrent]}>
                              <Text style={[styles.dayPillText, isCurrentDay && styles.dayPillTextCurrent]}>
                                D{day.dayNumber}
                              </Text>
                            </View>
                            <View style={styles.dayRowMain}>
                              <Text style={styles.dayRowTitle} numberOfLines={1}>
                                {day.title}
                              </Text>
                              {dateLabel ? <Text style={styles.dayRowDate}>{dateLabel}</Text> : null}
                            </View>
                            {isCurrentDay ? (
                              <View style={styles.currentDayBadge}>
                                <Text style={styles.currentDayBadgeText}>
                                  {isZh ? '当前' : 'Next'}
                                </Text>
                              </View>
                            ) : null}
                            <Text style={styles.chevron}>›</Text>
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                )}

                <View style={styles.cycleActions}>
                  {currentCycleDay ? (
                    <Pressable
                      onPress={() => {
                        triggerHapticSelection();
                        setPreviewDay(currentCycleDay);
                      }}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.pillActionPrimary,
                        pressed && styles.pillPressed,
                      ]}
                    >
                      <Text style={styles.pillActionPrimaryText} numberOfLines={1}>
                        {isZh ? `预览 D${currentCycleDay.dayNumber}` : `Preview D${currentCycleDay.dayNumber}`}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={handleDeactivate}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.pillActionDanger,
                      pressed && styles.pillPressed,
                    ]}
                  >
                    <Text style={styles.pillActionDangerText} numberOfLines={1}>
                      {t('program.stopActivePlan')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={[styles.insetIsland24, styles.emptyIsland, webGroupedShadow]}>
                <Text style={styles.emptyText}>{t('home.noActiveProgram')}</Text>
              </View>
            )}

            {/* Quick-Create & Import — Clean iOS Inset Grouped Island (24px) */}
            <SectionHeader
              title={isZh ? '创建与导入' : 'Create & Import'}
              subtitle={t('programOpts.createNewCycle')}
            />
            <View style={[styles.insetIsland24, webGroupedShadow]}>
              <Pressable
                onPress={() => {
                  triggerHapticSelection();
                  setShowForm(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('program.generateAIProgram')}
                style={({ pressed }) => [styles.groupedActionRow, pressed && styles.rowPressed]}
              >
                <View style={[styles.actionIconBadge, { backgroundColor: theme.accentSoft }]}>
                  <GeminiSparkle size={18} />
                </View>
                <View style={styles.groupedRowContent}>
                  <Text style={styles.groupedRowTitle}>{t('program.generateAIProgram')}</Text>
                  <Text style={styles.groupedRowSubtitle} numberOfLines={2}>
                    {t('programOpts.aiDraftHint')}
                  </Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>

              <View style={styles.indentedDivider} />

              <Pressable
                onPress={() => {
                  triggerHapticSelection();
                  setShowImportModal(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('program.importExternalPlan')}
                style={({ pressed }) => [styles.groupedActionRow, pressed && styles.rowPressed]}
              >
                <View style={[styles.actionIconBadge, { backgroundColor: theme.primarySoft }]}>
                  <Svg width={17} height={17} viewBox="0 0 24 24">
                    <Path
                      d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
                      stroke={theme.primary}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    />
                    <Path
                      d="M14 2v6h6M12 18v-6M9 15h6"
                      stroke={theme.primary}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    />
                  </Svg>
                </View>
                <View style={styles.groupedRowContent}>
                  <Text style={styles.groupedRowTitle}>{t('program.importExternalPlan')}</Text>
                  <Text style={styles.groupedRowSubtitle} numberOfLines={2}>
                    {t('programOpts.importPlanDescription')}
                  </Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
            </View>

            {/* Program Library — Single Sculpted 24px iOS Inset Grouped Island */}
            <SectionHeader
              title={t('program.programLibrary')}
              subtitle={`${programs.length} ${t('programOpts.savedProgram')}${isZh || programs.length === 1 ? '' : 's'}`}
            />
            {programs.length === 0 ? (
              <View style={[styles.insetIsland24, styles.emptyIsland, webGroupedShadow]}>
                <Text style={styles.emptyText}>{t('programOpts.noSavedPrograms')}</Text>
              </View>
            ) : (
              <View style={[styles.insetIsland24, webGroupedShadow]}>
                {programs.map((program, idx) => {
                  const sourceLabelMap: Record<string, string> = {
                    imported_excel: 'Excel 导入',
                    imported_text: '文本导入',
                    ai_generated: 'AI 生成',
                    manual: '手动创建',
                  };
                  const sourceLabel = sourceLabelMap[program.source] ?? program.source.replace(/_/g, ' ');
                  const isSeedProgram = program.id.startsWith('seed-program-');
                  const localizedGoal = program.goal
                    ? isSeedProgram
                      ? t(`seedPrograms.${program.id}.goal`)
                      : ['strength', 'hypertrophy', 'powerbuilding', 'maintenance'].includes(program.goal.toLowerCase())
                        ? t(`program.${program.goal.toLowerCase()}`)
                        : program.goal
                    : null;
                  const typeLabel = t(`program.${program.type}`);
                  const showGoal = Boolean(localizedGoal && localizedGoal.trim() !== typeLabel.trim());
                  const isProgramActive = cycle?.programId === program.id;

                  return (
                    <View
                      key={program.id}
                      testID={program.id === 'seed-program-brad-full-cycle' ? 'brad-excel-card' : undefined}
                    >
                      {idx > 0 ? <View style={styles.indentedDivider} /> : null}
                      <View style={styles.libraryRow}>
                        <Pressable
                          onPress={() => {
                            if (!isProgramActive) {
                              void handleSetActive(program);
                            } else {
                              triggerHapticSelection();
                            }
                          }}
                          accessibilityRole="button"
                          style={({ pressed }) => [styles.libraryRowTopPressable, pressed && styles.rowPressed]}
                        >
                          <View style={styles.libraryRowHeader}>
                            <View style={styles.libraryBadgeRow}>
                              <View style={styles.sourcePill}>
                                <Text style={styles.sourcePillText}>{sourceLabel}</Text>
                              </View>
                              <View style={styles.weeksPill}>
                                <Text style={styles.weeksPillText}>
                                  {`${program.durationWeeks} ${t('programOpts.weeks')}`}
                                </Text>
                              </View>
                            </View>
                            <Text style={styles.chevron}>›</Text>
                          </View>

                          <Text style={styles.programName}>
                            {isSeedProgram ? t(`seedPrograms.${program.id}.name`) : program.name}
                          </Text>

                          <View style={styles.programMetaRow}>
                            <Text style={styles.programMeta}>{typeLabel}</Text>
                            {showGoal && localizedGoal ? (
                              <Text style={styles.programGoal} numberOfLines={1}>
                                · {localizedGoal}
                              </Text>
                            ) : null}
                          </View>

                          {program.description ? (
                            <Text style={styles.programDesc} numberOfLines={2}>
                              {isSeedProgram ? t(`seedPrograms.${program.id}.description`) : program.description}
                            </Text>
                          ) : null}
                        </Pressable>

                        <View style={styles.programActions}>
                          {isProgramActive ? (
                            <View style={styles.activeBadgePill}>
                              <Text style={styles.activeIndicator}>
                                {isZh ? '当前已激活' : 'Active'}
                              </Text>
                            </View>
                          ) : (
                            <Button
                              testID="brad-excel-activate-btn"
                              title={program.requiresInstantiation ? '生成并激活' : t('program.setActive')}
                              onPress={() => void handleSetActive(program)}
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
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
          <ScrollCollapseHeader title={t('nav.program')} scrollY={scrollY} />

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

      <ProgramDayPreviewModal
        visible={previewDay != null}
        db={db}
        programDayId={previewDay?.id ?? null}
        weekNumber={cycle?.currentWeek ?? null}
        dayNumber={previewDay?.dayNumber ?? null}
        dayTitle={previewDay?.title ?? null}
        scheduledDate={previewDay?.scheduledDate ?? null}
        programName={programs.find((p) => p.id === cycle?.programId)?.name ?? null}
        onClose={() => setPreviewDay(null)}
      />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.md,
    },
    loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
    hero: { paddingBottom: 2 },
    title: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.subhead, color: theme.textSecondary, marginTop: 2, lineHeight: 20 },
    heroIsland28: {
      backgroundColor: theme.surface,
      borderRadius: radius.island,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      gap: spacing.md,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 2,
    },
    cycleHeroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    cycleRingText: {
      fontSize: 13,
      fontWeight: '800',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    cycleHeroInfo: {
      flex: 1,
      minWidth: 0,
      gap: 6,
    },
    cycleName: { ...typography.title3, color: theme.textPrimary, fontWeight: '700' },
    cyclePillsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs,
    },
    weekBadgePill: {
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 3,
    },
    weekBadgeText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    phaseBadgePill: {
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 3,
    },
    phaseBadgeText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    weekInsetGroup: {
      borderRadius: radius.well,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      overflow: 'hidden',
    },
    weekInsetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingTop: spacing.sm + 2,
      paddingBottom: spacing.xs + 2,
    },
    weekListTitle: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    weekListCount: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    weekRowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.divider,
      marginLeft: spacing.md + 42,
    },
    dayRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 11,
      minHeight: 46,
    },
    rowPressed: { backgroundColor: theme.surfaceMuted },
    dayPill: {
      minWidth: 34,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceMuted,
    },
    dayPillCurrent: { backgroundColor: theme.primarySoft },
    dayPillText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    dayPillTextCurrent: { color: theme.primary },
    dayRowMain: { flex: 1, minWidth: 0, gap: 1 },
    dayRowTitle: { ...typography.subhead, color: theme.textPrimary, fontWeight: '600' },
    dayRowDate: {
      ...typography.caption,
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    currentDayBadge: {
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    currentDayBadgeText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '700',
      color: theme.primary,
    },
    chevron: {
      fontSize: 20,
      lineHeight: 22,
      color: theme.textTertiary,
      fontWeight: '500',
      marginLeft: 2,
    },
    cycleActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    pillActionPrimary: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primaryBorder,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    pillActionPrimaryText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '700',
    },
    pillActionDanger: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.full,
      backgroundColor: theme.dangerSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.dangerBorder,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    pillActionDangerText: {
      ...typography.subhead,
      color: theme.danger,
      fontWeight: '700',
    },
    pillPressed: { opacity: 0.78, transform: [{ scale: 0.98 }] },
    insetIsland24: {
      backgroundColor: theme.surface,
      borderRadius: radius.bento,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 1,
      shadowRadius: 18,
      elevation: 1,
      overflow: 'hidden',
    },
    emptyIsland: {
      padding: spacing.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyText: { ...typography.subhead, color: theme.textTertiary, textAlign: 'center' },
    groupedActionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: 14,
      minHeight: 62,
    },
    actionIconBadge: {
      width: 34,
      height: 34,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    groupedRowContent: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    groupedRowTitle: {
      ...typography.headline,
      color: theme.textPrimary,
    },
    groupedRowSubtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 18,
    },
    indentedDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.divider,
      marginLeft: spacing.lg,
    },
    libraryRow: {
      paddingBottom: spacing.md,
    },
    libraryRowTopPressable: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
      gap: 4,
    },
    libraryRowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    libraryBadgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    sourcePill: {
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    sourcePillText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    weeksPill: {
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    weeksPillText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    programName: { ...typography.headline, color: theme.textPrimary, marginTop: 2 },
    programMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    programMeta: { ...typography.footnote, color: theme.textSecondary },
    programGoal: { ...typography.footnote, color: theme.accent, fontWeight: '600', flexShrink: 1 },
    programDesc: { ...typography.footnote, color: theme.textSecondary, lineHeight: 18, marginTop: 2 },
    programActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingTop: 2,
    },
    activeBadgePill: {
      borderRadius: radius.full,
      backgroundColor: theme.successSoft,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.successBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    activeIndicator: {
      ...typography.footnote,
      color: theme.success,
      fontWeight: '700',
    },
  });
