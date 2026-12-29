import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Button } from '@/src/components/ui/Button';
import { SafeAreaView } from '@/src/components/ui/SafeAreaView';
import type { CyclePhase, Exercise, Program } from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { showAlert } from '@/src/lib/alert';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { getAllExercises } from '@/src/repositories/exerciseRepository';
import {
  saveManualProgramTree,
  type ManualDayDraft,
  type ManualExerciseDraft,
  type ManualProgramDraft,
  type ManualWeekDraft,
} from '@/src/repositories/programRepository';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';

export interface ProgramEditorModalProps {
  visible: boolean;
  initialDraft: ManualProgramDraft | null;
  isZh: boolean;
  onClose: () => void;
  onSaved: (saved: Program) => void;
}

const GOAL_OPTIONS: Array<{ value: string; zh: string; en: string }> = [
  { value: 'strength', zh: '力量举', en: 'Strength' },
  { value: 'powerbuilding', zh: '力量增肌', en: 'Powerbuilding' },
  { value: 'hypertrophy', zh: '纯增肌', en: 'Hypertrophy' },
  { value: 'maintenance', zh: '保持', en: 'Maintenance' },
];

const PHASE_OPTIONS: Array<{ value: CyclePhase; zh: string; en: string }> = [
  { value: 'accumulation', zh: '积累期', en: 'Accum.' },
  { value: 'intensification', zh: '强化期', en: 'Intens.' },
  { value: 'peak', zh: '冲峰期', en: 'Peak' },
  { value: 'deload', zh: '减载周', en: 'Deload' },
];

const createBlankDay = (dayNumber: number, isZh: boolean): ManualDayDraft => ({
  dayNumber,
  title: isZh ? `第 ${dayNumber} 训练日` : `Day ${dayNumber}`,
  estimatedDuration: 75,
  exercises: [],
});

const createBlankDraft = (isZh: boolean): ManualProgramDraft => ({
  name: '',
  type: 'custom',
  goal: 'strength',
  description: '',
  includesDeload: false,
  weeks: [
    {
      weekNumber: 1,
      phase: 'accumulation',
      focus: '',
      days: [createBlankDay(1, isZh), createBlankDay(2, isZh)],
    },
  ],
});

const parseOptionalNumber = (raw: string): number | undefined => {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

export function ProgramEditorModal({
  visible,
  initialDraft,
  isZh,
  onClose,
  onSaved,
}: ProgramEditorModalProps) {
  const db = useDatabase();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [draft, setDraft] = useState<ManualProgramDraft>(() => createBlankDraft(isZh));
  const [selectedWeekIdx, setSelectedWeekIdx] = useState(0);
  const [selectedDayIdx, setSelectedDayIdx] = useState(0);
  const [saving, setSaving] = useState(false);

  // Built-in searchable exercise catalog picker
  const [pickerOpen, setPickerOpen] = useState(false);
  const [catalog, setCatalog] = useState<Exercise[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!visible) return;
    if (initialDraft) {
      setDraft({
        ...initialDraft,
        weeks:
          initialDraft.weeks.length > 0
            ? initialDraft.weeks.map((w) => ({
                ...w,
                days:
                  w.days.length > 0
                    ? w.days.map((d) => ({
                        ...d,
                        exercises: d.exercises.map((ex) => ({ ...ex })),
                      }))
                    : [createBlankDay(1, isZh)],
              }))
            : createBlankDraft(isZh).weeks,
      });
    } else {
      setDraft(createBlankDraft(isZh));
    }
    setSelectedWeekIdx(0);
    setSelectedDayIdx(0);
    setPickerOpen(false);
    setSearchQuery('');
  }, [visible, initialDraft, isZh]);

  useEffect(() => {
    if (!pickerOpen || !db || catalog.length > 0) return;
    let cancelled = false;
    setCatalogLoading(true);
    void getAllExercises(db)
      .then((list) => {
        if (!cancelled) setCatalog(list);
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pickerOpen, db, catalog.length]);

  const currentWeek: ManualWeekDraft | undefined = draft.weeks[selectedWeekIdx];
  const currentDay: ManualDayDraft | undefined = currentWeek?.days[selectedDayIdx];

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog.slice(0, 60);
    return catalog
      .filter(
        (ex) =>
          ex.nameZh.toLowerCase().includes(q) ||
          ex.nameEn.toLowerCase().includes(q) ||
          ex.liftFamily.toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [catalog, searchQuery]);

  const updateCurrentWeek = (updater: (week: ManualWeekDraft) => ManualWeekDraft) => {
    setDraft((prev) => ({
      ...prev,
      weeks: prev.weeks.map((w, idx) => (idx === selectedWeekIdx ? updater(w) : w)),
    }));
  };

  const updateCurrentDay = (updater: (day: ManualDayDraft) => ManualDayDraft) => {
    updateCurrentWeek((week) => ({
      ...week,
      days: week.days.map((d, idx) => (idx === selectedDayIdx ? updater(d) : d)),
    }));
  };

  const handleAddWeek = () => {
    triggerHapticSelection();
    setDraft((prev) => {
      const nextNum = prev.weeks.length + 1;
      return {
        ...prev,
        weeks: [
          ...prev.weeks,
          {
            weekNumber: nextNum,
            phase: 'accumulation',
            focus: '',
            days: [createBlankDay(1, isZh)],
          },
        ],
      };
    });
    setSelectedWeekIdx(draft.weeks.length);
    setSelectedDayIdx(0);
  };

  const handleDuplicateWeek = () => {
    if (!currentWeek) return;
    triggerHapticSelection();
    const clonedWeek: ManualWeekDraft = {
      weekNumber: draft.weeks.length + 1,
      phase: currentWeek.phase,
      focus: currentWeek.focus,
      notes: currentWeek.notes,
      days: currentWeek.days.map((d) => ({
        dayNumber: d.dayNumber,
        title: d.title,
        mainFocus: d.mainFocus,
        estimatedDuration: d.estimatedDuration,
        exercises: d.exercises.map((ex) => ({ ...ex, id: undefined })),
      })),
    };
    setDraft((prev) => ({ ...prev, weeks: [...prev.weeks, clonedWeek] }));
    setSelectedWeekIdx(draft.weeks.length);
    setSelectedDayIdx(0);
  };

  const handleRemoveWeek = () => {
    if (draft.weeks.length <= 1) return;
    triggerHapticSelection();
    setDraft((prev) => ({
      ...prev,
      weeks: prev.weeks
        .filter((_, idx) => idx !== selectedWeekIdx)
        .map((w, idx) => ({ ...w, weekNumber: idx + 1 })),
    }));
    setSelectedWeekIdx((prev) => Math.max(0, prev - 1));
    setSelectedDayIdx(0);
  };

  const handleAddDay = () => {
    if (!currentWeek) return;
    triggerHapticSelection();
    const nextIdx = currentWeek.days.length;
    updateCurrentWeek((week) => ({
      ...week,
      days: [...week.days, createBlankDay(week.days.length + 1, isZh)],
    }));
    setSelectedDayIdx(nextIdx);
  };

  const handleRemoveDay = () => {
    if (!currentWeek || currentWeek.days.length <= 1) return;
    triggerHapticSelection();
    updateCurrentWeek((week) => ({
      ...week,
      days: week.days
        .filter((_, idx) => idx !== selectedDayIdx)
        .map((d, idx) => ({ ...d, dayNumber: idx + 1 })),
    }));
    setSelectedDayIdx((prev) => Math.max(0, prev - 1));
  };

  const handlePickExercise = (exercise: Exercise) => {
    triggerHapticSelection();
    updateCurrentDay((day) => ({
      ...day,
      exercises: [
        ...day.exercises,
        {
          exerciseId: exercise.id,
          exerciseNameEn: exercise.nameEn,
          exerciseNameZh: exercise.nameZh,
          orderIndex: day.exercises.length,
          targetSets: 3,
          targetReps: 5,
          targetRpe: 8,
        },
      ],
    }));
    setPickerOpen(false);
    setSearchQuery('');
  };

  const handleUpdateExercise = (
    exIdx: number,
    patch: Partial<ManualExerciseDraft>,
  ) => {
    updateCurrentDay((day) => ({
      ...day,
      exercises: day.exercises.map((ex, idx) => (idx === exIdx ? { ...ex, ...patch } : ex)),
    }));
  };

  const handleMoveExercise = (exIdx: number, dir: -1 | 1) => {
    if (!currentDay) return;
    const targetIdx = exIdx + dir;
    if (targetIdx < 0 || targetIdx >= currentDay.exercises.length) return;
    triggerHapticSelection();
    updateCurrentDay((day) => {
      const next = [...day.exercises];
      const [moved] = next.splice(exIdx, 1);
      next.splice(targetIdx, 0, moved);
      return {
        ...day,
        exercises: next.map((ex, idx) => ({ ...ex, orderIndex: idx })),
      };
    });
  };

  const handleRemoveExercise = (exIdx: number) => {
    triggerHapticSelection();
    updateCurrentDay((day) => ({
      ...day,
      exercises: day.exercises
        .filter((_, idx) => idx !== exIdx)
        .map((ex, idx) => ({ ...ex, orderIndex: idx })),
    }));
  };

  const handleSave = async () => {
    if (!db) return;
    if (!draft.name.trim()) {
      showAlert(
        isZh ? '请输入计划名称' : 'Program Name Required',
        isZh ? '请先为训练计划填写一个名称。' : 'Please enter a name for this program.',
      );
      return;
    }

    const totalExercises = draft.weeks.reduce(
      (wSum, w) => wSum + w.days.reduce((dSum, d) => dSum + d.exercises.length, 0),
      0,
    );
    if (totalExercises === 0) {
      showAlert(
        isZh ? '请至少添加一个动作' : 'Add At Least One Exercise',
        isZh ? '请先向训练日中添加至少一个训练动作后再保存。' : 'Add at least one exercise to a day before saving.',
      );
      return;
    }

    setSaving(true);
    try {
      const saved = await saveManualProgramTree(db, draft);
      onSaved(saved);
      onClose();
    } catch (err) {
      showAlert(
        isZh ? '保存失败' : 'Save Failed',
        err instanceof Error ? err.message : isZh ? '保存训练计划失败' : 'Failed to save program',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <Pressable onPress={onClose} accessibilityRole="button" style={styles.headerBtn}>
            <Text style={styles.headerCancel}>{isZh ? '取消' : 'Cancel'}</Text>
          </Pressable>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {draft.id
              ? isZh
                ? '编辑训练计划'
                : 'Edit Program'
              : isZh
                ? '新建手动计划'
                : 'New Custom Program'}
          </Text>
          <Pressable
            onPress={() => void handleSave()}
            disabled={saving}
            accessibilityRole="button"
            style={styles.headerBtn}
          >
            <Text style={[styles.headerSave, saving && { opacity: 0.5 }]}>
              {saving ? (isZh ? '保存中…' : 'Saving…') : isZh ? '保存' : 'Save'}
            </Text>
          </Pressable>
        </View>

        {pickerOpen ? (
          <View style={styles.pickerContainer}>
            <View style={styles.pickerTopRow}>
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={isZh ? '搜索动作（深蹲 / 卧推 / Squat…）' : 'Search exercises…'}
                placeholderTextColor={theme.textTertiary}
                style={styles.searchInput}
                autoFocus
              />
              <Button
                title={isZh ? '返回' : 'Back'}
                onPress={() => setPickerOpen(false)}
                variant="secondary"
                size="sm"
              />
            </View>
            {catalogLoading ? (
              <ActivityIndicator color={theme.primary} style={{ marginTop: spacing.xl }} />
            ) : (
              <ScrollView contentContainerStyle={styles.pickerList}>
                {filteredCatalog.map((ex) => (
                  <Pressable
                    key={ex.id}
                    onPress={() => handlePickExercise(ex)}
                    style={({ pressed }) => [styles.pickerRow, pressed && { opacity: 0.7 }]}
                    accessibilityRole="button"
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerRowTitle}>{isZh ? ex.nameZh : ex.nameEn}</Text>
                      <Text style={styles.pickerRowSub}>
                        {`${isZh ? ex.nameEn : ex.nameZh} · ${ex.liftFamily}`}
                      </Text>
                    </View>
                    <Text style={styles.pickerAddBadge}>{isZh ? '+ 添加' : '+ Add'}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
            {/* Program Metadata */}
            <View style={styles.sectionCard}>
              <Text style={styles.fieldLabel}>{isZh ? '计划名称' : 'Program Name'}</Text>
              <TextInput
                value={draft.name}
                onChangeText={(name) => setDraft((prev) => ({ ...prev, name }))}
                placeholder={isZh ? '例如：我的 4 周力量冲峰周期' : 'e.g., 4-Week Peaking Block'}
                placeholderTextColor={theme.textTertiary}
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>{isZh ? '训练目标' : 'Goal'}</Text>
              <View style={styles.chipRow}>
                {GOAL_OPTIONS.map((opt) => {
                  const active = draft.goal === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => setDraft((prev) => ({ ...prev, goal: opt.value }))}
                      style={[styles.chip, active && styles.chipActive]}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>
                        {isZh ? opt.zh : opt.en}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldLabel}>{isZh ? '计划说明（可选）' : 'Description (optional)'}</Text>
              <TextInput
                value={draft.description ?? ''}
                onChangeText={(description) => setDraft((prev) => ({ ...prev, description }))}
                placeholder={isZh ? '简述周期节奏、目标或注意事项' : 'Cycle notes or progression strategy'}
                placeholderTextColor={theme.textTertiary}
                style={styles.input}
              />
            </View>

            {/* Week Selector & Actions */}
            <View style={styles.sectionCard}>
              <View style={styles.rowBetween}>
                <Text style={styles.sectionTitle}>
                  {isZh ? `训练周（共 ${draft.weeks.length} 周）` : `Weeks (${draft.weeks.length})`}
                </Text>
                <View style={styles.inlineActions}>
                  <Pressable onPress={handleDuplicateWeek} style={styles.smallPillBtn} accessibilityRole="button">
                    <Text style={styles.smallPillBtnText}>{isZh ? '复制本周' : 'Clone Wk'}</Text>
                  </Pressable>
                  <Pressable onPress={handleAddWeek} style={styles.smallPillBtn} accessibilityRole="button">
                    <Text style={styles.smallPillBtnText}>{isZh ? '+ 加一周' : '+ Week'}</Text>
                  </Pressable>
                  {draft.weeks.length > 1 ? (
                    <Pressable onPress={handleRemoveWeek} style={styles.dangerPillBtn} accessibilityRole="button">
                      <Text style={styles.dangerPillBtnText}>{isZh ? '删周' : 'Del'}</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabStrip}>
                {draft.weeks.map((week, idx) => {
                  const active = idx === selectedWeekIdx;
                  return (
                    <Pressable
                      key={`wk-${idx}`}
                      onPress={() => {
                        setSelectedWeekIdx(idx);
                        setSelectedDayIdx(0);
                      }}
                      style={[styles.tabPill, active && styles.tabPillActive]}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.tabPillText, active && styles.tabPillTextActive]}>
                        {`W${week.weekNumber}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {currentWeek ? (
                <View style={styles.chipRow}>
                  {PHASE_OPTIONS.map((opt) => {
                    const active = currentWeek.phase === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        onPress={() => updateCurrentWeek((w) => ({ ...w, phase: opt.value }))}
                        style={[styles.chip, active && styles.chipActive]}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>
                          {isZh ? opt.zh : opt.en}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>

            {/* Day Selector & Exercises */}
            {currentWeek ? (
              <View style={styles.sectionCard}>
                <View style={styles.rowBetween}>
                  <Text style={styles.sectionTitle}>
                    {isZh
                      ? `W${currentWeek.weekNumber} 训练日（${currentWeek.days.length} 天）`
                      : `W${currentWeek.weekNumber} Days (${currentWeek.days.length})`}
                  </Text>
                  <View style={styles.inlineActions}>
                    <Pressable onPress={handleAddDay} style={styles.smallPillBtn} accessibilityRole="button">
                      <Text style={styles.smallPillBtnText}>{isZh ? '+ 加训练日' : '+ Day'}</Text>
                    </Pressable>
                    {currentWeek.days.length > 1 ? (
                      <Pressable onPress={handleRemoveDay} style={styles.dangerPillBtn} accessibilityRole="button">
                        <Text style={styles.dangerPillBtnText}>{isZh ? '删日' : 'Del'}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabStrip}>
                  {currentWeek.days.map((day, idx) => {
                    const active = idx === selectedDayIdx;
                    return (
                      <Pressable
                        key={`day-${idx}`}
                        onPress={() => setSelectedDayIdx(idx)}
                        style={[styles.tabPill, active && styles.tabPillActive]}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.tabPillText, active && styles.tabPillTextActive]}>
                          {`D${day.dayNumber}`}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                {currentDay ? (
                  <View style={{ gap: spacing.sm }}>
                    <Text style={styles.fieldLabel}>{isZh ? '训练日标题' : 'Day Title'}</Text>
                    <TextInput
                      value={currentDay.title}
                      onChangeText={(title) => updateCurrentDay((d) => ({ ...d, title }))}
                      placeholder={isZh ? '例如：深蹲主项 + 下肢辅助' : 'e.g., Competition Squat + Lower'}
                      placeholderTextColor={theme.textTertiary}
                      style={styles.input}
                    />

                    {currentDay.exercises.length === 0 ? (
                      <Text style={styles.emptyExercisesText}>
                        {isZh ? '这一天还没有动作，点击下方按钮添加。' : 'No exercises yet. Tap below to add one.'}
                      </Text>
                    ) : (
                      currentDay.exercises.map((ex, exIdx) => (
                        <View key={`${ex.exerciseId}-${exIdx}`} style={styles.exerciseEditorCard}>
                          <View style={styles.rowBetween}>
                            <Text style={styles.exerciseTitle} numberOfLines={1}>
                              {`${exIdx + 1}. ${isZh ? ex.exerciseNameZh ?? ex.exerciseNameEn ?? ex.exerciseId : ex.exerciseNameEn ?? ex.exerciseNameZh ?? ex.exerciseId}`}
                            </Text>
                            <View style={styles.inlineActions}>
                              <Pressable
                                onPress={() => handleMoveExercise(exIdx, -1)}
                                disabled={exIdx === 0}
                                style={[styles.iconMiniBtn, exIdx === 0 && { opacity: 0.35 }]}
                                accessibilityRole="button"
                              >
                                <Text style={styles.iconMiniBtnText}>↑</Text>
                              </Pressable>
                              <Pressable
                                onPress={() => handleMoveExercise(exIdx, 1)}
                                disabled={exIdx === currentDay.exercises.length - 1}
                                style={[
                                  styles.iconMiniBtn,
                                  exIdx === currentDay.exercises.length - 1 && { opacity: 0.35 },
                                ]}
                                accessibilityRole="button"
                              >
                                <Text style={styles.iconMiniBtnText}>↓</Text>
                              </Pressable>
                              <Pressable
                                onPress={() => handleRemoveExercise(exIdx)}
                                style={styles.dangerMiniBtn}
                                accessibilityRole="button"
                              >
                                <Text style={styles.dangerPillBtnText}>×</Text>
                              </Pressable>
                            </View>
                          </View>

                          <View style={styles.paramGrid}>
                            <View style={styles.paramCol}>
                              <Text style={styles.paramLabel}>{isZh ? '组数' : 'Sets'}</Text>
                              <TextInput
                                value={ex.targetSets != null ? String(ex.targetSets) : ''}
                                onChangeText={(v) =>
                                  handleUpdateExercise(exIdx, { targetSets: parseOptionalNumber(v) })
                                }
                                keyboardType="numeric"
                                placeholder="3"
                                placeholderTextColor={theme.textTertiary}
                                style={styles.paramInput}
                              />
                            </View>
                            <View style={styles.paramCol}>
                              <Text style={styles.paramLabel}>{isZh ? '次数' : 'Reps'}</Text>
                              <TextInput
                                value={ex.targetReps != null ? String(ex.targetReps) : ''}
                                onChangeText={(v) =>
                                  handleUpdateExercise(exIdx, { targetReps: parseOptionalNumber(v) })
                                }
                                keyboardType="numeric"
                                placeholder="5"
                                placeholderTextColor={theme.textTertiary}
                                style={styles.paramInput}
                              />
                            </View>
                            <View style={styles.paramCol}>
                              <Text style={styles.paramLabel}>{isZh ? '重量 kg' : 'Load kg'}</Text>
                              <TextInput
                                value={ex.targetLoad != null ? String(ex.targetLoad) : ''}
                                onChangeText={(v) =>
                                  handleUpdateExercise(exIdx, { targetLoad: parseOptionalNumber(v) })
                                }
                                keyboardType="decimal-pad"
                                placeholder="—"
                                placeholderTextColor={theme.textTertiary}
                                style={styles.paramInput}
                              />
                            </View>
                            <View style={styles.paramCol}>
                              <Text style={styles.paramLabel}>RPE</Text>
                              <TextInput
                                value={ex.targetRpe != null ? String(ex.targetRpe) : ''}
                                onChangeText={(v) =>
                                  handleUpdateExercise(exIdx, { targetRpe: parseOptionalNumber(v) })
                                }
                                keyboardType="decimal-pad"
                                placeholder="8"
                                placeholderTextColor={theme.textTertiary}
                                style={styles.paramInput}
                              />
                            </View>
                          </View>
                        </View>
                      ))
                    )}

                    <Button
                      title={isZh ? '+ 添加训练动作' : '+ Add Exercise'}
                      onPress={() => setPickerOpen(true)}
                      variant="secondary"
                      size="md"
                      fullWidth
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: theme.background,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    headerBtn: {
      minWidth: 56,
      paddingVertical: 6,
    },
    headerCancel: {
      ...typography.subhead,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    headerTitle: {
      ...typography.headline,
      color: theme.textPrimary,
      fontWeight: '700',
      flex: 1,
      textAlign: 'center',
    },
    headerSave: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
      textAlign: 'right',
    },
    scrollContent: {
      padding: spacing.lg,
      gap: spacing.md,
      paddingBottom: spacing.xxl,
    },
    sectionCard: {
      borderRadius: radius.lg,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.md,
      gap: spacing.sm,
    },
    sectionTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    fieldLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    input: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: theme.textPrimary,
      fontSize: 15,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    chip: {
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 11,
      paddingVertical: 6,
    },
    chipActive: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    chipText: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    chipTextActive: {
      color: theme.primary,
    },
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    inlineActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    smallPillBtn: {
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    smallPillBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.primary,
    },
    dangerPillBtn: {
      borderRadius: radius.xs,
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    dangerPillBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.danger,
    },
    tabStrip: {
      flexDirection: 'row',
      gap: 6,
      paddingVertical: 2,
    },
    tabPill: {
      minWidth: 46,
      alignItems: 'center',
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 12,
      paddingVertical: 7,
    },
    tabPillActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    tabPillText: {
      fontSize: 13,
      fontWeight: '700',
      color: theme.textSecondary,
    },
    tabPillTextActive: {
      color: '#FFFFFF',
    },
    emptyExercisesText: {
      ...typography.footnote,
      color: theme.textTertiary,
      textAlign: 'center',
      paddingVertical: spacing.md,
    },
    exerciseEditorCard: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.sm + 2,
      gap: spacing.sm,
    },
    exerciseTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
      flex: 1,
    },
    iconMiniBtn: {
      width: 28,
      height: 28,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    iconMiniBtnText: {
      color: theme.textPrimary,
      fontWeight: '700',
      fontSize: 13,
    },
    dangerMiniBtn: {
      width: 28,
      height: 28,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.dangerSoft,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
    },
    paramGrid: {
      flexDirection: 'row',
      gap: 6,
    },
    paramCol: {
      flex: 1,
      gap: 4,
    },
    paramLabel: {
      fontSize: 11,
      fontWeight: '700',
      color: theme.textTertiary,
    },
    paramInput: {
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 8,
      paddingVertical: 7,
      color: theme.textPrimary,
      fontSize: 14,
      fontVariant: ['tabular-nums'],
      textAlign: 'center',
    },
    pickerContainer: {
      flex: 1,
      padding: spacing.md,
      gap: spacing.sm,
    },
    pickerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    searchInput: {
      flex: 1,
      borderRadius: radius.md,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: theme.textPrimary,
      fontSize: 15,
    },
    pickerList: {
      paddingBottom: spacing.xxl,
    },
    pickerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
      gap: spacing.sm,
    },
    pickerRowTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    pickerRowSub: {
      ...typography.caption,
      color: theme.textTertiary,
    },
    pickerAddBadge: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
    },
  });
