import type { PowerLogDatabase } from '@/src/db/types';
import { formatLocalDate, getWeekStart } from '@/src/lib/date';
import generateId from '@/src/lib/uuid';
import {
  addBodyweightEntry,
  getAllExercises,
  getLatestBodyweight,
  getMaxes,
  getPrograms,
  setCurrentCycle,
  upsertMax,
} from '@/src/repositories';
import {
  scheduleProgramFromDate,
  setRestDay,
} from '@/src/repositories/programRepository';
import {
  DEFAULT_ATHLETE_COACH_PROFILE,
  saveAthleteCoachProfile,
} from './athleteCoachContextService';
import {
  saveImportedPlan,
  type ImportedPlanData,
  type ImportedPlanExercise,
} from './importedPlanService';

export const V2_CYCLE_PROGRAM_NAME = 'V2 动态三日减脂保强度周期 (W20–W23)';

export interface PersonalMigrationResult {
  programCreated: boolean;
  cycleActivated: boolean;
  sessionsImported: number;
  maxesAdded: number;
  bodyweightAdded: boolean;
}

const makeUniformSets = (
  count: number,
  reps: number,
  load?: number,
  rpe?: number,
  setLabel = 'Working',
  notes?: string,
) =>
  Array.from({ length: count }, (_, idx) => ({
    setNumber: idx + 1,
    setLabel,
    targetReps: reps,
    ...(load != null ? { targetLoad: load } : {}),
    ...(rpe != null ? { targetRpe: rpe } : {}),
    ...(notes && idx === 0 ? { notes } : {}),
  }));

const makeExercise = (
  exerciseNameEn: string,
  role: string,
  sets: ImportedPlanExercise['sets'],
  notes?: string,
): ImportedPlanExercise => ({
  exerciseNameEn,
  role,
  targetSets: sets.length,
  targetReps: sets[0]?.targetReps ?? 8,
  targetRpe: sets[0]?.targetRpe,
  notes,
  sets,
});

export function buildV2CyclePlanData(): ImportedPlanData {
  return {
    name: V2_CYCLE_PROGRAM_NAME,
    type: 'strength',
    description:
      '来自 Config.csv SSOT：减脂/体成分重组保强度版（不强制绑定自然周）。W20 反应式减载+新动作磨合 → W21 基线确立 → W22 常规累进 → W23 周期冲顶。严禁传统重负荷硬拉，SSB 深蹲与直腿硬拉前置第 2 项。',
    weeks: [
      {
        weekNumber: 1,
        phase: 'deload',
        focus: 'W20 · 反应式减载 + 新动作磨合（组数 -40~50%，负荷 -10~15%，RPE ≤ 6.0）',
        days: [
          {
            dayNumber: 1,
            title: 'W20 Day 1 · 上斜哑铃推 + SSB 深蹲减载',
            mainFocus: '胸/肩/股四减载磨合，SSB 前置第 2 项',
            estimatedDuration: 55,
            exercises: [
              makeExercise(
                'Incline Dumbbell Bench Press',
                'variation',
                makeUniformSets(2, 8, 35, 5.5, 'Deload'),
                '15–30° 上斜，单侧 35kg 磨合轨迹，RPE 封顶 5.5–6.0',
              ),
              makeExercise(
                'Safety Bar Squat',
                'variation',
                makeUniformSets(2, 6, 90, 5.5, 'Deload'),
                'V2 前置第 2 项以保核心稳定，下背无不适方可推进',
              ),
              makeExercise(
                'Overhead Press',
                'variation',
                makeUniformSets(2, 6, 45, 5.5, 'Deload'),
                '可选杠铃实力推 45kg×6×2 或坐姿哑铃推 22.5–25kg×8×2',
              ),
              makeExercise('Leg Extension', 'accessory', makeUniformSets(2, 12, undefined, 6.0, 'Deload'), '1–2 组控速完成'),
              makeExercise('Adductor Machine', 'accessory', makeUniformSets(1, 12, undefined, 6.0, 'Deload'), '1–2 组髋稳定'),
            ],
          },
          {
            dayNumber: 2,
            title: 'W20 Day 2 · 正手引体 + 直腿硬拉减载',
            mainFocus: '垂直拉/后链减载，直腿硬拉前置第 2 项',
            estimatedDuration: 55,
            exercises: [
              makeExercise(
                'Pull-Up',
                'variation',
                makeUniformSets(2, 6, 100, 5.5, 'Deload'),
                '系统负重约 100–102.5kg（体重 90kg + 外挂 10–12.5kg）×5–6×2',
              ),
              makeExercise(
                'Stiff-Leg Deadlift',
                'variation',
                makeUniformSets(2, 6, 95, 5.5, 'Deload'),
                'V2 前置第 2 项；如腰部疲劳或紧绷，直接改坐姿腿弯举 2 组',
              ),
              makeExercise('Chest Supported Row', 'accessory', makeUniformSets(2, 8, undefined, 5.5, 'Deload'), '降重 10%–15%'),
              makeExercise('Seated Leg Curl', 'accessory', makeUniformSets(2, 12, undefined, 6.0, 'Deload'), '1–2 组'),
              makeExercise('Rear Delt Fly', 'accessory', makeUniformSets(1, 15, undefined, 6.0, 'Deload'), '1–2 组'),
              makeExercise('Biceps Curl', 'accessory', makeUniformSets(1, 12, undefined, 6.0, 'Deload'), '1–2 组'),
            ],
          },
          {
            dayNumber: 3,
            title: 'W20 Day 3 · 比赛卧推 + 对握引体减载',
            mainFocus: '比赛卧推保神经手感，低疲劳释压',
            estimatedDuration: 55,
            exercises: [
              makeExercise(
                'Bench Press',
                'competition',
                [
                  { setNumber: 1, setLabel: 'Top Single', targetReps: 1, targetLoad: 112.5, targetRpe: 5.5 },
                  { setNumber: 2, setLabel: 'Back-off', targetReps: 5, targetLoad: 100, targetRpe: 5.5 },
                  { setNumber: 3, setLabel: 'Back-off', targetReps: 5, targetLoad: 100, targetRpe: 6.0 },
                ],
                'Top Single 112.5×1 + Back-off 100×4–5×2 (@5.5–6.0)',
              ),
              makeExercise(
                'Neutral-Grip Pull-Up',
                'variation',
                makeUniformSets(2, 6, 100, 5.5, 'Deload'),
                '外挂 +10–12.5kg ×5–6×2（系统约 100–102.5kg）',
              ),
              makeExercise('Seal Row', 'accessory', makeUniformSets(2, 8, undefined, 5.5, 'Deload'), '降重 10%–15%'),
              makeExercise('Face Pull', 'accessory', makeUniformSets(2, 15, undefined, 6.0, 'Deload'), '面拉外旋肩袖保护'),
              makeExercise('Triceps Pushdown', 'accessory', makeUniformSets(1, 12, undefined, 6.0, 'Deload'), '减载周 1 组或可省略'),
            ],
          },
        ],
      },
      {
        weekNumber: 2,
        phase: 'accumulation',
        focus: 'W21 · V2 基线确立（恢复 3 组主项工作容量，目标 RPE 7.0–7.5）',
        days: [
          {
            dayNumber: 1,
            title: 'W21 Day 1 · 上斜哑铃推 + SSB 深蹲基线',
            mainFocus: '建立 V2 上斜推与 SSB 渐进基线',
            estimatedDuration: 70,
            exercises: [
              makeExercise('Incline Dumbbell Bench Press', 'variation', makeUniformSets(3, 8, 40, 7.5), '15–30° 上斜，单侧 40kg 确立基线'),
              makeExercise('Safety Bar Squat', 'variation', makeUniformSets(3, 6, 100, 7.0), '前置第 2 项，严控 RPE 6.5–7.5'),
              makeExercise('Overhead Press', 'variation', makeUniformSets(3, 6, 50, 7.5), '或坐姿哑铃推 27.5kg×8×3'),
              makeExercise('Leg Extension', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
              makeExercise('Adductor Machine', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 2,
            title: 'W21 Day 2 · 正手引体 + 直腿硬拉基线',
            mainFocus: '正手 +20kg 与 SLDL 稳态基线',
            estimatedDuration: 70,
            exercises: [
              makeExercise('Pull-Up', 'variation', makeUniformSets(3, 6, 110, 7.5), '体重 90kg + 外挂 20kg ×6×3'),
              makeExercise('Stiff-Leg Deadlift', 'variation', makeUniformSets(3, 6, 105, 7.0), '前置第 2 项，严控 RPE ≤ 7.5'),
              makeExercise('Chest Supported Row', 'accessory', makeUniformSets(3, 9, undefined, 7.5), '3×8–10'),
              makeExercise('Seated Leg Curl', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
              makeExercise('Rear Delt Fly', 'accessory', makeUniformSets(2, 15, undefined, 7.5)),
              makeExercise('Biceps Curl', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 3,
            title: 'W21 Day 3 · 比赛卧推 + 对握引体基线',
            mainFocus: '比赛卧推 122.5–125kg Top Single',
            estimatedDuration: 70,
            exercises: [
              makeExercise(
                'Bench Press',
                'competition',
                [
                  { setNumber: 1, setLabel: 'Top Single', targetReps: 1, targetLoad: 122.5, targetRpe: 7.5 },
                  { setNumber: 2, setLabel: 'Back-off', targetReps: 4, targetLoad: 112.5, targetRpe: 7.5 },
                  { setNumber: 3, setLabel: 'Back-off', targetReps: 4, targetLoad: 112.5, targetRpe: 7.5 },
                  { setNumber: 4, setLabel: 'Back-off', targetReps: 4, targetLoad: 112.5, targetRpe: 7.5 },
                ],
                'W21 基线：122.5–125kg×1 + 112.5kg×4×3',
              ),
              makeExercise(
                'Neutral-Grip Pull-Up',
                'variation',
                [
                  { setNumber: 1, setLabel: 'Working', targetReps: 6, targetLoad: 107.5, targetRpe: 7.0 },
                  { setNumber: 2, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                  { setNumber: 3, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                ],
                '外挂 +17.5kg×6×1 + +20kg×6×2',
              ),
              makeExercise('Seal Row', 'accessory', makeUniformSets(3, 9, undefined, 7.5), '3×8–10'),
              makeExercise('Face Pull', 'accessory', makeUniformSets(2, 15, undefined, 7.0)),
              makeExercise('Triceps Pushdown', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
        ],
      },
      {
        weekNumber: 3,
        phase: 'intensification',
        focus: 'W22 · 常规累进（主项稳步加片，RPE 7.5–8.0）',
        days: [
          {
            dayNumber: 1,
            title: 'W22 Day 1 · 上斜哑铃推 + SSB 深蹲累进',
            mainFocus: '上斜 42.5kg · SSB 105kg 稳固推进',
            estimatedDuration: 75,
            exercises: [
              makeExercise('Incline Dumbbell Bench Press', 'variation', makeUniformSets(3, 8, 42.5, 7.5), '15–30° 上斜，单侧 42.5kg'),
              makeExercise('Safety Bar Squat', 'variation', makeUniformSets(3, 6, 105, 7.0), '前置第 2 项，RPE 严控 ≤ 7.5'),
              makeExercise('Overhead Press', 'variation', makeUniformSets(3, 6, 52.5, 7.5), '或坐姿哑铃推 27.5–30kg×8×3'),
              makeExercise('Leg Extension', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
              makeExercise('Adductor Machine', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 2,
            title: 'W22 Day 2 · 正手引体 + 直腿硬拉累进',
            mainFocus: '正手引体试探 +22.5kg · SLDL 110kg',
            estimatedDuration: 75,
            exercises: [
              makeExercise(
                'Pull-Up',
                'variation',
                [
                  { setNumber: 1, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                  { setNumber: 2, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                  { setNumber: 3, setLabel: 'Top Set', targetReps: 5, targetLoad: 112.5, targetRpe: 8.0 },
                ],
                '外挂 +20×6×2 + +22.5×5–6',
              ),
              makeExercise('Stiff-Leg Deadlift', 'variation', makeUniformSets(3, 6, 110, 7.0), '前置第 2 项，下背 0 症状方可推进'),
              makeExercise('Chest Supported Row', 'accessory', makeUniformSets(3, 9, undefined, 7.5)),
              makeExercise('Seated Leg Curl', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
              makeExercise('Rear Delt Fly', 'accessory', makeUniformSets(2, 15, undefined, 7.5)),
              makeExercise('Biceps Curl', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 3,
            title: 'W22 Day 3 · 比赛卧推 + 对握引体累进',
            mainFocus: '比赛卧推 125kg Top Single + 115kg Back-off',
            estimatedDuration: 75,
            exercises: [
              makeExercise(
                'Bench Press',
                'competition',
                [
                  { setNumber: 1, setLabel: 'Top Single', targetReps: 1, targetLoad: 125, targetRpe: 7.5 },
                  { setNumber: 2, setLabel: 'Back-off', targetReps: 4, targetLoad: 115, targetRpe: 7.5 },
                  { setNumber: 3, setLabel: 'Back-off', targetReps: 4, targetLoad: 115, targetRpe: 7.5 },
                  { setNumber: 4, setLabel: 'Back-off', targetReps: 4, targetLoad: 115, targetRpe: 8.0 },
                ],
                '125×1 + 115×4×3（或 112.5×5×3）',
              ),
              makeExercise('Neutral-Grip Pull-Up', 'variation', makeUniformSets(3, 6, 110, 7.5), '外挂 +20kg×6×3'),
              makeExercise('Seal Row', 'accessory', makeUniformSets(3, 9, undefined, 7.5)),
              makeExercise('Face Pull', 'accessory', makeUniformSets(2, 15, undefined, 7.0)),
              makeExercise('Triceps Pushdown', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
        ],
      },
      {
        weekNumber: 4,
        phase: 'peak',
        focus: 'W23 · 周期冲顶（RPE 7.5–8.0 守住上限，如 ≥ 8.5 随时减载）',
        days: [
          {
            dayNumber: 1,
            title: 'W23 Day 1 · 上斜哑铃推 + SSB 深蹲冲顶',
            mainFocus: '上斜 45kg×8×3 · SSB 107.5–110kg',
            estimatedDuration: 75,
            exercises: [
              makeExercise('Incline Dumbbell Bench Press', 'variation', makeUniformSets(3, 8, 45, 8.0), '15–30° 上斜，冲击单侧 45kg'),
              makeExercise('Safety Bar Squat', 'variation', makeUniformSets(3, 6, 107.5, 7.5), '下背完全无痛方可冲 107.5–110kg'),
              makeExercise('Overhead Press', 'variation', makeUniformSets(3, 6, 52.5, 8.0), '或坐姿哑铃推 30kg×8×3'),
              makeExercise('Leg Extension', 'accessory', makeUniformSets(2, 12, undefined, 8.0)),
              makeExercise('Adductor Machine', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 2,
            title: 'W23 Day 2 · 正手引体 + 直腿硬拉冲顶',
            mainFocus: '正手 +22.5kg · SLDL 115kg',
            estimatedDuration: 75,
            exercises: [
              makeExercise('Pull-Up', 'variation', makeUniformSets(3, 5, 112.5, 8.0), '外挂 +22.5kg ×5–6×2–3'),
              makeExercise('Stiff-Leg Deadlift', 'variation', makeUniformSets(3, 6, 115, 7.5), '严控 RPE ≤ 7.5，严禁腰部代偿'),
              makeExercise('Chest Supported Row', 'accessory', makeUniformSets(3, 9, undefined, 8.0)),
              makeExercise('Seated Leg Curl', 'accessory', makeUniformSets(2, 12, undefined, 8.0)),
              makeExercise('Rear Delt Fly', 'accessory', makeUniformSets(2, 15, undefined, 7.5)),
              makeExercise('Biceps Curl', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
          {
            dayNumber: 3,
            title: 'W23 Day 3 · 比赛卧推 + 对握引体冲顶',
            mainFocus: '比赛卧推 127.5kg×1 + 115–117.5kg Back-off',
            estimatedDuration: 75,
            exercises: [
              makeExercise(
                'Bench Press',
                'competition',
                [
                  { setNumber: 1, setLabel: 'Top Single', targetReps: 1, targetLoad: 127.5, targetRpe: 8.0 },
                  { setNumber: 2, setLabel: 'Back-off', targetReps: 4, targetLoad: 117.5, targetRpe: 8.0 },
                  { setNumber: 3, setLabel: 'Back-off', targetReps: 4, targetLoad: 117.5, targetRpe: 8.0 },
                  { setNumber: 4, setLabel: 'Back-off', targetReps: 3, targetLoad: 117.5, targetRpe: 8.0 },
                ],
                '127.5×1 (@8) + 115–117.5×3–4×3',
              ),
              makeExercise(
                'Neutral-Grip Pull-Up',
                'variation',
                [
                  { setNumber: 1, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                  { setNumber: 2, setLabel: 'Working', targetReps: 6, targetLoad: 110, targetRpe: 7.5 },
                  { setNumber: 3, setLabel: 'Top Set', targetReps: 5, targetLoad: 112.5, targetRpe: 8.0 },
                ],
                '外挂 +20×6×2 + +22.5×5',
              ),
              makeExercise('Seal Row', 'accessory', makeUniformSets(3, 9, undefined, 8.0)),
              makeExercise('Face Pull', 'accessory', makeUniformSets(2, 15, undefined, 7.0)),
              makeExercise('Triceps Pushdown', 'accessory', makeUniformSets(2, 12, undefined, 7.5)),
            ],
          },
        ],
      },
    ],
  };
}

interface HistoricalExerciseSpec {
  nameEn: string;
  nameZhFallback: string;
  sets: Array<{ weight: number; reps: number; rpe: number; label?: string; notes?: string }>;
}

interface HistoricalSessionSpec {
  marker: string;
  daysAgo: number;
  durationSeconds: number;
  notes: string;
  exercises: HistoricalExerciseSpec[];
}

const W19_COMPLETED_SESSIONS: HistoricalSessionSpec[] = [
  {
    marker: '[Config W19 Day 1]',
    daysAgo: 6,
    durationSeconds: 4200,
    notes: '[Config W19 Day 1] W19 收官 · 平板哑铃稳固 50kg 全 8 次，SSB 深蹲较 W18 +10kg',
    exercises: [
      {
        nameEn: 'Dumbbell Bench Press',
        nameZhFallback: '平板哑铃卧推',
        sets: [
          { weight: 45, reps: 8, rpe: 7.5, label: 'Working', notes: '单侧 45kg（双手 90kg）' },
          { weight: 50, reps: 8, rpe: 8.0, label: 'Top Set', notes: '单侧 50kg（正式稳固 50kg 全 8 次）' },
          { weight: 50, reps: 8, rpe: 8.0, label: 'Top Set', notes: '单侧 50kg' },
        ],
      },
      {
        nameEn: 'Overhead Press',
        nameZhFallback: '杠铃实力推',
        sets: [
          { weight: 52.5, reps: 6, rpe: 7.5, label: 'Working' },
          { weight: 52.5, reps: 6, rpe: 7.5, label: 'Working' },
          { weight: 52.5, reps: 6, rpe: 8.0, label: 'Working' },
        ],
      },
      {
        nameEn: 'Safety Bar Squat',
        nameZhFallback: 'SSB 安全杠深蹲',
        sets: [
          { weight: 105, reps: 6, rpe: 7.0, label: 'Working', notes: '较 W18 +10kg，下背无不适' },
          { weight: 105, reps: 6, rpe: 7.5, label: 'Working' },
          { weight: 105, reps: 6, rpe: 7.5, label: 'Working' },
        ],
      },
    ],
  },
  {
    marker: '[Config W19 Day 2]',
    daysAgo: 4,
    durationSeconds: 4200,
    notes: '[Config W19 Day 2] W19 收官 · 正手引体 +20kg 全程完成，直腿硬拉 2,010kg 首次破 2,000kg',
    exercises: [
      {
        nameEn: 'Pull-Up',
        nameZhFallback: '正手负重引体',
        sets: [
          { weight: 110, reps: 6, rpe: 7.5, label: 'Working', notes: '系统 110kg（体重 90kg + 外挂 20kg）' },
          { weight: 110, reps: 6, rpe: 7.5, label: 'Working' },
          { weight: 110, reps: 6, rpe: 8.0, label: 'Working' },
        ],
      },
      {
        nameEn: 'Chest Supported Row',
        nameZhFallback: '胸托划船',
        sets: [
          { weight: 60, reps: 9, rpe: 7.5, label: 'Working', notes: '3×8–10 完成（原 Config 未记器械片重，可微调）' },
          { weight: 60, reps: 9, rpe: 7.5, label: 'Working' },
          { weight: 60, reps: 9, rpe: 8.0, label: 'Working' },
        ],
      },
      {
        nameEn: 'Stiff-Leg Deadlift',
        nameZhFallback: '直腿硬拉',
        sets: [
          { weight: 110, reps: 6, rpe: 7.0, label: 'Working' },
          { weight: 110, reps: 6, rpe: 7.0, label: 'Working' },
          { weight: 115, reps: 6, rpe: 7.5, label: 'Top Set', notes: '累计 2,010kg 首次破 2,000kg' },
        ],
      },
    ],
  },
  {
    marker: '[Config W19 Day 3]',
    daysAgo: 2,
    durationSeconds: 4500,
    notes: '[Config W19 Day 3] W19 收官 · 比赛卧推 127.5kg×1 + 115×4×3，对握引体 +20kg 稳固',
    exercises: [
      {
        nameEn: 'Bench Press',
        nameZhFallback: '比赛卧推',
        sets: [
          { weight: 127.5, reps: 1, rpe: 8.0, label: 'Top Single', notes: '稳固 125–127.5kg 单次基准' },
          { weight: 115, reps: 4, rpe: 7.5, label: 'Back-off' },
          { weight: 115, reps: 4, rpe: 7.5, label: 'Back-off' },
          { weight: 115, reps: 4, rpe: 8.0, label: 'Back-off' },
        ],
      },
      {
        nameEn: 'Neutral-Grip Pull-Up',
        nameZhFallback: '对握负重引体',
        sets: [
          { weight: 107.5, reps: 6, rpe: 7.5, label: 'Working', notes: '体重 90kg + 外挂 17.5kg' },
          { weight: 110, reps: 6, rpe: 7.5, label: 'Working', notes: '体重 90kg + 外挂 20kg' },
          { weight: 110, reps: 6, rpe: 8.0, label: 'Working', notes: '体重 90kg + 外挂 20kg' },
        ],
      },
      {
        nameEn: 'Seal Row',
        nameZhFallback: '海豹划船',
        sets: [
          { weight: 60, reps: 9, rpe: 7.5, label: 'Working', notes: '3×8–10 完成（可按实际片重微调）' },
          { weight: 60, reps: 9, rpe: 7.5, label: 'Working' },
          { weight: 60, reps: 9, rpe: 8.0, label: 'Working' },
        ],
      },
    ],
  },
];

async function ensureSpecialExercises(db: PowerLogDatabase): Promise<void> {
  const existing = await getAllExercises(db);
  const byEn = new Set(existing.map((e) => e.nameEn.toLowerCase()));

  const additions = [
    {
      nameEn: 'Neutral-Grip Pull-Up',
      nameZh: '对握负重引体',
      category: 'bodyweight',
      liftFamily: 'upper',
      role: 'variation',
      muscleGroups: ['lats', 'biceps', 'upper_back'],
      equipment: 'bodyweight',
    },
    {
      nameEn: 'Seal Row',
      nameZh: '海豹划船',
      category: 'barbell',
      liftFamily: 'upper',
      role: 'accessory',
      muscleGroups: ['upper_back', 'lats', 'rear_delt'],
      equipment: 'barbell',
    },
  ];

  for (const item of additions) {
    if (!byEn.has(item.nameEn.toLowerCase())) {
      await db.runAsync(
        `INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [
          generateId(),
          item.nameEn,
          item.nameZh,
          item.category,
          item.liftFamily,
          item.role,
          JSON.stringify(item.muscleGroups),
          item.equipment,
        ],
      );
    }
  }
}

export async function importPersonalConfigAndHistory(
  db: PowerLogDatabase,
): Promise<PersonalMigrationResult> {
  await ensureSpecialExercises(db);
  saveAthleteCoachProfile({ ...DEFAULT_ATHLETE_COACH_PROFILE });

  const today = formatLocalDate(new Date());

  // 1. Seed Big-3 1RM baseline from Config.csv if missing
  const existingMaxes = await getMaxes(db);
  const existingTypes = new Set(existingMaxes.map((m) => m.liftType));
  const baselineMaxes: Array<{ liftType: 'squat' | 'bench' | 'deadlift'; oneRm: number; notes: string }> = [
    { liftType: 'squat', oneRm: 185, notes: 'Config.csv 伤前历史参考 1RM（当前 SSB 分级推进中）' },
    { liftType: 'bench', oneRm: 140, notes: 'Config.csv 比赛卧推基准（W19 127.5×1 @RPE 8）' },
    { liftType: 'deadlift', oneRm: 240, notes: 'Config.csv 伤前历史参考 1RM（常规课禁传统大重量硬拉）' },
  ];
  let maxesAdded = 0;
  for (const m of baselineMaxes) {
    if (!existingTypes.has(m.liftType)) {
      await upsertMax(db, {
        liftType: m.liftType,
        oneRm: m.oneRm,
        source: 'manual',
        date: today,
        notes: m.notes,
      });
      maxesAdded += 1;
    }
  }

  // 2. Seed current bodyweight (~90 kg) if missing
  const latestBw = await getLatestBodyweight(db);
  let bodyweightAdded = false;
  if (!latestBw) {
    await addBodyweightEntry(db, {
      date: today,
      bodyweight: 90,
      notes: 'Config.csv 90–93 kg 减脂/重组期基准',
    });
    bodyweightAdded = true;
  }

  // 3. Create V2 Cycle (W20-W23) idempotently and activate at Week 1 (W20) Day 1
  const programs = await getPrograms(db);
  let v2Program = programs.find((p) => p.name === V2_CYCLE_PROGRAM_NAME);
  let programCreated = false;
  if (!v2Program) {
    v2Program = await saveImportedPlan(db, buildV2CyclePlanData(), { source: 'imported_text' });
    programCreated = true;
  }

  await setCurrentCycle(db, {
    programId: v2Program.id,
    goal: 'strength',
    currentWeek: 1,
    currentDay: 1,
    currentPhase: 'deload',
    trainingDaysPerWeek: 3,
    startedAt: new Date().toISOString(),
    isActive: true,
  });

  // 3b. Immediately schedule the V2 W20-W23 3-day cycle starting today.
  //     If the V2 program has no completed sessions yet and this week's Monday
  //     has already passed with no workout logged, mark it as a Rest Day.
  const completedV2Session = await db.getFirstAsync<{ id: string }>(
    `SELECT ws.id FROM workout_sessions ws
     INNER JOIN program_days pd ON pd.id = ws.program_day_id
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ? AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
     LIMIT 1`,
    [v2Program.id],
  );

  if (!completedV2Session) {
    const weekMonday = formatLocalDate(getWeekStart(new Date()));
    if (weekMonday < today) {
      const mondaySession = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM workout_sessions WHERE date = ? LIMIT 1',
        [weekMonday],
      );
      if (!mondaySession) {
        await setRestDay(db, weekMonday, '周一未练 · 设为休息日');
      }
    }
    await scheduleProgramFromDate(db, v2Program.id, today, 3);
  }

  // 4. Import W19 completed sessions idempotently
  const exercises = await getAllExercises(db);
  const byNameEn = new Map(exercises.map((e) => [e.nameEn.toLowerCase(), e]));
  let sessionsImported = 0;

  for (const spec of W19_COMPLETED_SESSIONS) {
    const existingSession = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM workout_sessions WHERE notes LIKE ? LIMIT 1',
      [`%${spec.marker}%`],
    );
    if (existingSession) continue;

    const sessionDateObj = new Date();
    sessionDateObj.setDate(sessionDateObj.getDate() - spec.daysAgo);
    const sessionDate = formatLocalDate(sessionDateObj);
    const startedAt = new Date(sessionDateObj.getTime() - spec.durationSeconds * 1000).toISOString();
    const endedAt = sessionDateObj.toISOString();

    let totalVolume = 0;
    for (const ex of spec.exercises) {
      for (const s of ex.sets) {
        totalVolume += s.weight * s.reps;
      }
    }

    const sessionId = generateId();
    await db.runAsync(
      `INSERT INTO workout_sessions (
        id, program_day_id, date, started_at, ended_at,
        duration_seconds, completion_rate, total_volume, notes, ai_summary_status
      ) VALUES (?, NULL, ?, ?, ?, ?, 1.0, ?, ?, 'not_requested')`,
      [sessionId, sessionDate, startedAt, endedAt, spec.durationSeconds, Math.round(totalVolume), spec.notes],
    );

    for (let exIdx = 0; exIdx < spec.exercises.length; exIdx += 1) {
      const exSpec = spec.exercises[exIdx];
      let exercise = byNameEn.get(exSpec.nameEn.toLowerCase());
      if (!exercise) {
        const newId = generateId();
        await db.runAsync(
          `INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, is_custom)
           VALUES (?, ?, ?, 'barbell', 'upper', 'accessory', '[]', 1)`,
          [newId, exSpec.nameEn, exSpec.nameZhFallback],
        );
        exercise = {
          id: newId,
          nameEn: exSpec.nameEn,
          nameZh: exSpec.nameZhFallback,
          category: 'barbell',
          liftFamily: 'upper',
          role: 'accessory',
          muscleGroups: [],
          isCustom: true,
        };
        byNameEn.set(exSpec.nameEn.toLowerCase(), exercise);
      }

      const workoutExerciseId = generateId();
      await db.runAsync(
        `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
         VALUES (?, ?, ?, ?)`,
        [workoutExerciseId, sessionId, exercise.id, exIdx],
      );

      for (let setIdx = 0; setIdx < exSpec.sets.length; setIdx += 1) {
        const s = exSpec.sets[setIdx];
        await db.runAsync(
          `INSERT INTO workout_sets (
            id, workout_exercise_id, set_number, set_label,
            planned_weight, actual_weight, planned_reps, actual_reps,
            planned_rpe, actual_rpe, completed, is_warmup, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`,
          [
            generateId(),
            workoutExerciseId,
            setIdx + 1,
            s.label ?? 'Working',
            s.weight,
            s.weight,
            s.reps,
            s.reps,
            s.rpe,
            s.rpe,
            s.notes ?? null,
          ],
        );
      }
    }

    sessionsImported += 1;
  }

  return {
    programCreated,
    cycleActivated: true,
    sessionsImported,
    maxesAdded,
    bodyweightAdded,
  };
}
