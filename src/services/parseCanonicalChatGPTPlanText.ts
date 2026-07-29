import type { CyclePhase } from '@/src/domain/types';
import { canonicalChatGPTSetRole, chatGPTSetRoleLabel } from './chatgptPlanAdapter';
import { assertCompleteImportedPlan, type ImportedPlanData, type ImportedPlanExercise, type ImportedPlanSet } from './importedPlanService';

type MutableWeek = ImportedPlanData['weeks'][number];
type MutableDay = MutableWeek['days'][number];

const canonicalError = (path: string, reason: string): Error =>
  new Error(`ChatGPT 计划文本格式不完整，未写入 IronBase。\n路径：${path}\n原因：${reason}。`);

const phaseByCanonicalName: Record<string, CyclePhase> = {
  entry: 'entry',
  accumulation: 'accumulation',
  intensification: 'intensification',
  realization: 'peak',
  peak: 'peak',
  deload: 'deload',
  test: 'test',
  maintenance: 'maintenance',
};

const linePath = (lineNumber: number): string => `第 ${lineNumber} 行`;
const normalizePhase = (value: string): CyclePhase | undefined => phaseByCanonicalName[value.trim().toLowerCase()];

const numberValue = (value: string, path: string, label: string, options: { integer?: boolean; min?: number; max?: number } = {}): number => {
  const trimmed = value.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) throw canonicalError(path, `${label} 必须是纯数字`);
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || (options.integer && !Number.isInteger(parsed)) || (options.min !== undefined && parsed < options.min) || (options.max !== undefined && parsed > options.max)) {
    throw canonicalError(path, `${label} 超出允许范围`);
  }
  return parsed;
};

const requireText = (value: string, path: string, label: string): string => {
  const trimmed = value.trim();
  if (!trimmed) throw canonicalError(path, `${label} 不能为空`);
  return trimmed;
};

const completeExercise = (exercise: ImportedPlanExercise | undefined, path: string): void => {
  if (exercise && exercise.sets.length === 0) throw canonicalError(path, `Exercise ${exercise.exerciseNameEn} 缺少 Set`);
};

const completeDay = (day: MutableDay | undefined, path: string): void => {
  if (day && day.exercises.length === 0) throw canonicalError(path, `Day ${day.dayNumber} 缺少 Exercise`);
};

const completeWeek = (week: MutableWeek | undefined, path: string): void => {
  if (!week) return;
  if (!week.focus) throw canonicalError(path, `Week ${week.weekNumber} 缺少 WeekPhase`);
  if (week.days.length === 0) throw canonicalError(path, `Week ${week.weekNumber} 缺少 Day`);
};

const parseSet = (line: string, path: string, setNumber: number): { set: ImportedPlanSet; repeats: number } => {
  const parts = line.slice('Set:'.length).split('|').map((part) => part.trim());
  const role = canonicalChatGPTSetRole(parts.shift());
  if (!role) throw canonicalError(path, 'Set 缺少或包含不支持的 setRole');

  const fields = new Map<string, string>();
  for (const part of parts) {
    const match = part.match(/^([A-Za-z]+)=(.*)$/);
    if (!match) throw canonicalError(path, 'Set 字段必须使用 key=value');
    const key = match[1].toLowerCase();
    if (!['sets', 'reps', 'rpe', 'percentage', 'weightkg', 'restseconds'].includes(key)) throw canonicalError(path, `Set 包含未知字段 ${match[1]}`);
    if (fields.has(key)) throw canonicalError(path, `Set 重复字段 ${match[1]}`);
    fields.set(key, match[2]);
  }

  const sets = numberValue(fields.get('sets') ?? '', path, 'sets', { integer: true, min: 1 });
  const reps = numberValue(fields.get('reps') ?? '', path, 'reps', { integer: true, min: 1 });
  const targetRpe = fields.has('rpe') ? numberValue(fields.get('rpe')!, path, 'rpe', { min: 1, max: 10 }) : undefined;
  const targetPercent = fields.has('percentage') ? numberValue(fields.get('percentage')!, path, 'percentage', { min: 0, max: 100 }) : undefined;
  const targetLoad = fields.has('weightkg') ? numberValue(fields.get('weightkg')!, path, 'weightKg', { min: 0 }) : undefined;
  const restSeconds = fields.has('restseconds') ? numberValue(fields.get('restseconds')!, path, 'restSeconds', { integer: true, min: 0 }) : undefined;

  return {
    repeats: sets,
    set: {
      setNumber,
      setLabel: chatGPTSetRoleLabel[role],
      targetReps: reps,
      ...(targetRpe === undefined ? {} : { targetRpe }),
      ...(targetPercent === undefined ? {} : { targetPercent }),
      ...(targetLoad === undefined ? {} : { targetLoad }),
      ...(restSeconds === undefined ? {} : { restSeconds }),
    },
  };
};

/**
 * Strictly parses the canonical ChatGPT planText grammar. This never calls AI
 * and deliberately rejects unknown, incomplete, or ambiguous non-empty lines.
 */
export const parseCanonicalChatGPTPlanText = (planText: string): ImportedPlanData => {
  const data: ImportedPlanData = { name: '', type: 'strength', weeks: [] };
  let durationWeeks: number | undefined;
  let currentWeek: MutableWeek | undefined;
  let currentDay: MutableDay | undefined;
  let currentExercise: ImportedPlanExercise | undefined;
  let currentSet: ImportedPlanSet | undefined;
  let currentSetGroup: ImportedPlanSet[] = [];
  let weekPhaseSeen = false;
  const seenWeeks = new Set<number>();
  const seenDays = new Set<number>();

  const finishExercise = (path: string) => { completeExercise(currentExercise, path); currentExercise = undefined; currentSet = undefined; currentSetGroup = []; };
  const finishDay = (path: string) => { finishExercise(path); completeDay(currentDay, path); currentDay = undefined; seenDays.clear(); };
  const finishWeek = (path: string) => { finishDay(path); completeWeek(currentWeek, path); currentWeek = undefined; };

  const lines = planText.replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    const path = linePath(index + 1);
    if (!line) continue;
    if (/\.\.\.|…|同上|其余类似/i.test(line)) throw canonicalError(path, '不允许省略或引用前文');

    const plan = line.match(/^Plan:\s*(.*)$/i);
    if (plan) {
      if (currentWeek || data.name) throw canonicalError(path, 'Plan 必须且只能出现在计划开头一次');
      data.name = requireText(plan[1], path, 'Plan');
      continue;
    }
    const duration = line.match(/^DurationWeeks:\s*(.*)$/i);
    if (duration) {
      if (currentWeek || durationWeeks !== undefined) throw canonicalError(path, 'DurationWeeks 必须且只能出现在计划层');
      durationWeeks = numberValue(duration[1], path, 'DurationWeeks', { integer: true, min: 1, max: 52 });
      continue;
    }
    const planNotes = line.match(/^PlanNotes:\s*(.*)$/i);
    if (planNotes) {
      if (currentWeek || data.description !== undefined) throw canonicalError(path, 'PlanNotes 只能出现一次且位于计划层');
      data.description = requireText(planNotes[1], path, 'PlanNotes');
      continue;
    }
    const week = line.match(/^Week\s+(\d+)$/i);
    if (week) {
      if (!data.name || durationWeeks === undefined) throw canonicalError(path, 'Week 之前必须有 Plan 和 DurationWeeks');
      finishWeek(path);
      const weekNumber = numberValue(week[1], path, 'Week 编号', { integer: true, min: 1 });
      if (seenWeeks.has(weekNumber)) throw canonicalError(path, `Week ${weekNumber} 重复`);
      seenWeeks.add(weekNumber);
      currentWeek = { weekNumber, phase: 'accumulation', days: [] };
      weekPhaseSeen = false;
      data.weeks.push(currentWeek);
      continue;
    }
    const weekPhase = line.match(/^WeekPhase:\s*(.*)$/i);
    if (weekPhase) {
      if (!currentWeek || currentDay) throw canonicalError(path, 'WeekPhase 必须位于 Week 层且在 Day 之前');
      const phase = normalizePhase(requireText(weekPhase[1], path, 'WeekPhase'));
      if (!phase || weekPhaseSeen) throw canonicalError(path, 'WeekPhase 无效或重复');
      currentWeek.phase = phase;
      currentWeek.focus = weekPhase[1].trim();
      weekPhaseSeen = true;
      continue;
    }
    const weekNotes = line.match(/^WeekNotes:\s*(.*)$/i);
    if (weekNotes) {
      if (!currentWeek || currentDay || currentWeek.notes !== undefined) throw canonicalError(path, 'WeekNotes 必须位于 Week 层且只能出现一次');
      currentWeek.notes = requireText(weekNotes[1], path, 'WeekNotes');
      continue;
    }
    const day = line.match(/^Day\s+(\d+)\s*\|\s*(.*)$/i);
    if (day) {
      if (!currentWeek || !weekPhaseSeen) throw canonicalError(path, 'Day 之前必须有 Week 和 WeekPhase');
      finishDay(path);
      const dayNumber = numberValue(day[1], path, 'Day 编号', { integer: true, min: 1 });
      if (seenDays.has(dayNumber)) throw canonicalError(path, `Day ${dayNumber} 重复`);
      seenDays.add(dayNumber);
      currentDay = { dayNumber, title: requireText(day[2], path, 'Day 名称'), exercises: [] };
      currentWeek.days.push(currentDay);
      continue;
    }
    const dayNotes = line.match(/^DayNotes:\s*(.*)$/i);
    if (dayNotes) {
      if (!currentDay || currentExercise || currentDay.notes !== undefined) throw canonicalError(path, 'DayNotes 必须位于 Day 层且只能出现一次');
      currentDay.notes = requireText(dayNotes[1], path, 'DayNotes');
      continue;
    }
    const exercise = line.match(/^Exercise:\s*(.*)$/i);
    if (exercise) {
      if (!currentDay) throw canonicalError(path, 'Exercise 必须位于 Day 之后');
      finishExercise(path);
      currentExercise = { exerciseNameEn: requireText(exercise[1], path, 'Exercise'), role: 'accessory', targetSets: 0, targetReps: 0, sets: [] };
      currentDay.exercises.push(currentExercise);
      continue;
    }
    const variation = line.match(/^Variation:\s*(.*)$/i);
    if (variation) {
      if (!currentExercise || currentSet || currentExercise.variation !== undefined) throw canonicalError(path, 'Variation 必须位于 Exercise 层且只能出现一次');
      currentExercise.variation = requireText(variation[1], path, 'Variation');
      continue;
    }
    const exerciseNotes = line.match(/^ExerciseNotes:\s*(.*)$/i);
    if (exerciseNotes) {
      if (!currentExercise || currentSet || currentExercise.notes !== undefined) throw canonicalError(path, 'ExerciseNotes 必须位于 Exercise 层且只能出现一次');
      currentExercise.notes = requireText(exerciseNotes[1], path, 'ExerciseNotes');
      continue;
    }
    if (/^Set:/i.test(line)) {
      if (!currentExercise) throw canonicalError(path, 'Set 必须位于 Exercise 之后');
      const parsed = parseSet(line, path, currentExercise.sets.length + 1);
      currentSetGroup = [];
      for (let repeat = 0; repeat < parsed.repeats; repeat += 1) {
        const nextSet = { ...parsed.set, setNumber: currentExercise.sets.length + 1 };
        currentExercise.sets.push(nextSet);
        currentSetGroup.push(nextSet);
      }
      currentExercise.targetSets = currentExercise.sets.length;
      currentExercise.targetReps = currentExercise.sets[0]?.targetReps ?? 0;
      currentExercise.targetRpe = currentExercise.sets[0]?.targetRpe;
      currentExercise.targetPercent = currentExercise.sets[0]?.targetPercent;
      currentSet = currentExercise.sets[currentExercise.sets.length - 1];
      continue;
    }
    const setNotes = line.match(/^SetNotes:\s*(.*)$/i);
    if (setNotes) {
      if (!currentSet || currentSetGroup.some((set) => set.notes !== undefined)) throw canonicalError(path, 'SetNotes 必须紧跟在一个 Set 后且只能出现一次');
      const notes = requireText(setNotes[1], path, 'SetNotes');
      currentSetGroup.forEach((set) => { set.notes = notes; });
      continue;
    }
    throw canonicalError(path, '包含未知非空行');
  }

  finishWeek(linePath(lines.length));
  if (!data.name || durationWeeks === undefined) throw canonicalError('计划层', '缺少 Plan 或 DurationWeeks');
  if (data.weeks.length !== durationWeeks) throw canonicalError('计划层', `DurationWeeks 为 ${durationWeeks}，实际解析 ${data.weeks.length} 周`);
  const expectedWeeks = Array.from({ length: durationWeeks }, (_, index) => index + 1);
  if (!expectedWeeks.every((weekNumber) => seenWeeks.has(weekNumber))) throw canonicalError('计划层', 'Week 编号必须从 1 连续开始');
  assertCompleteImportedPlan(data);
  return data;
};
