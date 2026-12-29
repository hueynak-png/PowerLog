import type { CyclePhase } from '@/src/domain/types';
import { getRtsPercent } from '@/src/lib/e1rm';

import type { PlannedExerciseSeed, PlannedSetSeed, ProgramDaySeed, ProgramSeed } from './types';

const CREATED_AT = '2026-05-26T00:00:00.000Z';

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const roundHalf = (value: number): number => Math.round(value * 2) / 2;

export const rtsPercent = (reps: number, rpe: number): number =>
  Math.round((getRtsPercent(reps, rpe) ?? 0.75) * 100);

const buildTopAndBackoffSets = (config: {
  topReps: number;
  topRpe: number;
  topLabel?: string;
  topNote?: string;
  backoffSets: number;
  backoffReps: number;
  backoffRpe: number;
  backoffNote?: string;
}): PlannedSetSeed[] => {
  const topPercent = rtsPercent(config.topReps, config.topRpe);
  const backoffPercent = rtsPercent(config.backoffReps, config.backoffRpe);
  const sets: PlannedSetSeed[] = [
    {
      setNumber: 1,
      setLabel: config.topLabel ?? (config.topReps === 1 ? 'Top Single' : 'Top Set'),
      targetReps: config.topReps,
      targetRpe: roundHalf(config.topRpe),
      targetPercent: topPercent,
      notes: config.topNote,
    },
  ];
  for (let i = 1; i <= config.backoffSets; i++) {
    sets.push({
      setNumber: i + 1,
      setLabel: `Back-off ${i}`,
      targetReps: config.backoffReps,
      targetRpe: roundHalf(config.backoffRpe),
      targetPercent: backoffPercent,
      notes: i === 1 ? config.backoffNote : undefined,
    });
  }
  return sets;
};

const buildWorkingSets = (
  count: number,
  reps: number,
  rpe: number,
  note?: string,
  labelPrefix = 'Working',
): PlannedSetSeed[] => {
  const pct = rtsPercent(reps, rpe);
  return Array.from({ length: count }, (_, idx) => ({
    setNumber: idx + 1,
    setLabel: `${labelPrefix} ${idx + 1}`,
    targetReps: reps,
    targetRpe: roundHalf(rpe),
    targetPercent: pct,
    notes: idx === 0 ? note : undefined,
  }));
};

const compoundFromSets = (
  exerciseName: string,
  orderIndex: number,
  sets: PlannedSetSeed[],
  notes: string,
): PlannedExerciseSeed => {
  const lead = sets[0];
  return {
    exerciseName,
    orderIndex,
    targetSets: sets.length,
    targetReps: lead?.targetReps,
    targetRpe: lead?.targetRpe,
    targetPercent: lead?.targetPercent,
    notes,
    sets,
  };
};

const accessory = (
  exerciseName: string,
  orderIndex: number,
  sets: number,
  repRange: string,
  rpe: number,
  notes?: string,
): PlannedExerciseSeed => {
  const parts = repRange.split('-').map((n) => parseInt(n, 10));
  const targetReps = Number.isFinite(parts[0]) ? parts[0] : 10;
  return {
    exerciseName,
    orderIndex,
    targetSets: sets,
    targetReps,
    targetRepRange: repRange,
    targetRpe: roundHalf(rpe),
    accessoryCategory: 'accessory',
    notes: notes ?? `双进阶：达到 ${repRange} 上限且保留 1-3 RIR 时微调加重`,
  };
};

// ---------------------------------------------------------------------------
// 5. Spine-Sparing Powerbuilding 8W (3d/wk, ZERO blacklisted exercises!)
// ---------------------------------------------------------------------------
const buildSpineSparingProgram = (): ProgramSeed => {
  const id = 'seed-program-spine-sparing-powerbuilding-8';
  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 4 || week === 8;
    const phase: CyclePhase = isDeload ? 'deload' : week <= 3 ? 'accumulation' : 'intensification';
    const topRpe = isDeload ? 6 : roundHalf(clamp(7 + (week <= 3 ? (week - 1) * 0.5 : (week - 5) * 0.5), 7, 8.5));
    const backRpe = isDeload ? 6 : roundHalf(clamp(topRpe - 0.5, 6.5, 7.5));
    const sldlRpe = isDeload ? 6 : roundHalf(clamp(6.5 + (week <= 3 ? (week - 1) * 0.5 : (week - 5) * 0.25 + 0.5), 6.5, 7.5));
    const accRpe = isDeload ? 6 : 7.5;

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Bench + Safety Bar Squat',
        mainFocus: 'bench + ssb squat',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 5, 6, '减载：保持杠速与胸口停顿')
              : buildTopAndBackoffSets({
                  topReps: week <= 3 ? 5 : 4,
                  topRpe,
                  backoffSets: 3,
                  backoffReps: week <= 3 ? 5 : 4,
                  backoffRpe: backRpe,
                }),
            '主项卧推：顶组后接 3 组退阶组',
          ),
          compoundFromSets(
            'Safety Bar Squat',
            1,
            isDeload
              ? buildWorkingSets(2, 5, 6, '减载：脊柱中立、控速下放')
              : buildTopAndBackoffSets({
                  topReps: week <= 3 ? 5 : 4,
                  topRpe: roundHalf(Math.min(topRpe, 7.5)),
                  backoffSets: 2,
                  backoffReps: week <= 3 ? 6 : 5,
                  backoffRpe: backRpe,
                }),
            '白名单深蹲主项：安全杠减少肩肘与下背剪切力',
          ),
          accessory('Chest Supported Row', 2, isDeload ? 2 : 4, '8-10', accRpe, '胸托支撑划船，零下背代偿'),
          accessory('Seated Leg Curl', 3, isDeload ? 2 : 3, '10-12', accRpe, '坐姿腘绳肌拉伸位孤立'),
          accessory('Cable Lateral Raise', 4, isDeload ? 2 : 3, '12-15', accRpe),
          accessory('Dead Bug', 5, 2, '10-12', 6.5, '骨盆后倾锁定核心抗伸展'),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Incline + Stiff-Leg Deadlift (RPE<=7.5)',
        mainFocus: 'upper push/pull + controlled hinge',
        estimatedDuration: 70,
        exercises: [
          accessory('Incline Dumbbell Press', 0, isDeload ? 2 : 3, '8-10', accRpe, '上斜哑铃推胸，全幅度控制'),
          compoundFromSets(
            'Stiff-Leg Deadlift',
            1,
            isDeload
              ? buildWorkingSets(2, 5, 6, '减载：轻中负荷铰链激活')
              : buildWorkingSets(3, 6, sldlRpe, '严格封顶 RPE ≤ 7.5，保持下背平直无代偿'),
            '白名单铰链主项：分级控制 RPE ≤ 7.5',
          ),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            2,
            isDeload
              ? buildWorkingSets(2, 5, 6, '减载：控制离心')
              : buildWorkingSets(3, 7, 7.5, '对握减肩压引体，外挂渐进'),
            '垂直拉力主项：外挂渐进或自重控制',
          ),
          accessory('Leg Extension', 3, isDeload ? 2 : 3, '12-15', accRpe, '股四头肌零脊柱负荷孤立'),
          accessory('Hammer Curl', 4, isDeload ? 2 : 3, '10-12', accRpe),
          accessory('Pallof Press', 5, 2, '10-12', 6.5, '核心抗旋转稳定'),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Paused Bench + Belt Squat + Seal Row',
        mainFocus: 'paused bench + belt squat + upper back',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Paused Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 4, 6, '减载：1 秒停顿技术巩固')
              : buildTopAndBackoffSets({
                  topReps: 3,
                  topRpe,
                  backoffSets: 3,
                  backoffReps: 4,
                  backoffRpe: backRpe,
                }),
            '暂停卧推强化底端启动力量',
          ),
          compoundFromSets(
            'Belt Squat',
            1,
            isDeload
              ? buildWorkingSets(2, 8, 6, '减载：轻重量下肢泵感')
              : buildWorkingSets(4, 9, 7.5, '腰带深蹲零脊柱轴向压力，深蹲幅度到底'),
            '白名单股四头主项：零脊柱负荷高容量',
          ),
          accessory('Seal Row', 2, isDeload ? 2 : 3, '8-10', accRpe, '俯卧海豹划船，零下背剪切力'),
          accessory('Lying Leg Curl', 3, isDeload ? 2 : 4, '10-12', accRpe),
          accessory('Adductor Machine', 4, isDeload ? 2 : 3, '12-15', accRpe, '内收肌强化髋稳定'),
          accessory('Triceps Pushdown', 5, isDeload ? 2 : 3, '12-15', accRpe),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? `第 ${week} 周减载：清除下背与关节疲劳` : `脊柱减压增肌力量第 ${week} 周（10-12 有效组/肌群）`,
      notes: '全程禁用黑名单高轴向负荷动作；如出现下背紧绷立即退回腰带深蹲与纯器械。',
      days,
    };
  });

  return {
    id,
    name: '下背友好 · 脊柱减压力量增肌 8 周',
    type: 'powerbuilding',
    goal: '在零黑名单风险动作前提下，用安全杠深蹲、腰带深蹲、RPE 封顶直腿硬拉与胸托划船实现 10-12 组/周高效力量增肌。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 3 天脊柱减压模板（65-75 分钟/次）：避开高脊柱剪切动作，以安全杠、腰带深蹲与胸托划船为主，主项顶组+退阶，第 4/8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 6. Minimalist Cut Strength 8W (3d/wk, low-volume high-intensity retention)
// ---------------------------------------------------------------------------
const buildMinimalistCutProgram = (): ProgramSeed => {
  const id = 'seed-program-minimalist-cut-strength-8';
  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 4 || week === 8;
    const phase: CyclePhase = isDeload ? 'deload' : week <= 3 ? 'accumulation' : 'intensification';
    const topRpe = isDeload ? 6 : roundHalf(clamp(7.5 + (week <= 3 ? (week - 1) * 0.25 : (week - 5) * 0.5), 7.5, 8.5));
    const backRpe = isDeload ? 6 : roundHalf(clamp(topRpe - 1, 6.5, 7.5));
    const accRpe = isDeload ? 6 : 7.5;

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Heavy Squat + Bench + Row',
        mainFocus: 'squat + bench strength retention',
        estimatedDuration: 65,
        exercises: [
          compoundFromSets(
            'Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6, '反应式减载：减半组数维持神经募集')
              : buildTopAndBackoffSets({
                  topReps: week <= 4 ? 4 : 3,
                  topRpe,
                  backoffSets: 2,
                  backoffReps: 5,
                  backoffRpe: backRpe,
                }),
            '减脂期深蹲保强度：1 个重顶组 + 2 组精简退阶',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            isDeload
              ? buildWorkingSets(2, 3, 6, '减载：保持暂停节奏')
              : buildTopAndBackoffSets({
                  topReps: week <= 4 ? 4 : 3,
                  topRpe,
                  backoffSets: 2,
                  backoffReps: 5,
                  backoffRpe: backRpe,
                }),
            '减脂期卧推保强度：1 个重顶组 + 2 组退阶',
          ),
          accessory('Chest Supported Row', 2, isDeload ? 2 : 3, '8-10', accRpe),
          accessory('Leg Extension', 3, isDeload ? 2 : 3, '10-12', accRpe),
          accessory('Cable Lateral Raise', 4, isDeload ? 2 : 3, '12-15', accRpe),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Hinge + Incline + Pull-Up',
        mainFocus: 'posterior + incline + vertical pull',
        estimatedDuration: 60,
        exercises: [
          compoundFromSets(
            'Romanian Deadlift',
            0,
            isDeload
              ? buildWorkingSets(2, 4, 6, '减载：轻重量铰链维持')
              : buildTopAndBackoffSets({
                  topReps: 5,
                  topRpe: roundHalf(Math.min(topRpe, 8)),
                  backoffSets: 2,
                  backoffReps: 6,
                  backoffRpe: backRpe,
                }),
            '后链主项：重顶组 + 2 组退阶控制下背疲劳',
          ),
          compoundFromSets(
            'Incline Bench Press',
            1,
            isDeload
              ? buildWorkingSets(2, 5, 6)
              : buildTopAndBackoffSets({
                  topReps: 5,
                  topRpe: roundHalf(Math.min(topRpe, 8)),
                  backoffSets: 2,
                  backoffReps: 6,
                  backoffRpe: backRpe,
                }),
            '上斜杠铃卧推维持上胸与肩前束力量',
          ),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            2,
            isDeload
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(3, 6, 7.5, '对握引体保持背部力量'),
            '垂直拉力主项',
          ),
          accessory('Leg Curl', 3, isDeload ? 2 : 3, '10-12', accRpe),
          accessory('Triceps Pushdown', 4, isDeload ? 1 : 2, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - SSB + Heavy Bench + SLDL',
        mainFocus: 'bench peak + ssb + posterior',
        estimatedDuration: 65,
        exercises: [
          compoundFromSets(
            'Safety Bar Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 4, 6)
              : buildTopAndBackoffSets({
                  topReps: 4,
                  topRpe: roundHalf(Math.min(topRpe, 8)),
                  backoffSets: 2,
                  backoffReps: 5,
                  backoffRpe: backRpe,
                }),
            '安全杠深蹲维持下肢高频刺激且降低脊柱疲劳',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            isDeload
              ? buildWorkingSets(2, 3, 6)
              : buildTopAndBackoffSets({
                  topReps: 3,
                  topRpe,
                  backoffSets: 2,
                  backoffReps: 4,
                  backoffRpe: backRpe,
                }),
            '每周第 2 次卧推强度暴露',
          ),
          compoundFromSets(
            'Stiff-Leg Deadlift',
            2,
            isDeload
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(3, 5, 7, '直腿硬拉中等负荷保后链张力'),
            '直腿硬拉控制容量与 RPE',
          ),
          accessory('Chest Supported Row', 3, isDeload ? 2 : 3, '8-10', accRpe),
          accessory('Dead Bug', 4, 2, '10-12', 6.5),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? `第 ${week} 周反应式减载：恢复力量输出` : `减脂保强度第 ${week} 周：高强度低冗余`,
      notes: '热量缺口期严禁额外加练垃圾容量；大肌群每周维持 8-12 有效组。',
      days,
    };
  });

  return {
    id,
    name: '高效 3 天减脂保强度周期 8 周',
    type: 'strength',
    goal: '在减脂热量缺口期以 60-70 分钟高强度低容量训练，稳守重顶组力量与神经适应。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 3 天极简高效减脂保强度模板：主项 1x3-5 重顶组（RPE 7.5-8.5）+ 2 组退阶，大肌群 8-12 组/周，第 4/8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 7. Bench Specialization 8W (4d/wk, 3x/wk bench frequency + high pull ratio)
// ---------------------------------------------------------------------------
const buildBenchSpecializationProgram = (): ProgramSeed => {
  const id = 'seed-program-bench-specialization-8';
  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 4 || week === 8;
    const phase: CyclePhase = isDeload ? 'deload' : week <= 3 ? 'accumulation' : 'intensification';
    const topSingleRpe = isDeload ? 6 : roundHalf(clamp(7.5 + (week <= 3 ? (week - 1) * 0.5 : (week - 5) * 0.5), 7.5, 8.5));
    const backRpe = isDeload ? 6 : roundHalf(clamp(topSingleRpe - 1, 6.5, 7.5));
    const accRpe = isDeload ? 6 : 7.5;

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Comp/Paused Bench Intensity + Row',
        mainFocus: 'paused bench intensity',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Paused Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6, '减载：保持底端 1 秒稳停')
              : buildTopAndBackoffSets({
                  topReps: 1,
                  topRpe: topSingleRpe,
                  topLabel: 'Top Single',
                  topNote: '单次大重量停顿卧推，建立技术自信',
                  backoffSets: 4,
                  backoffReps: 4,
                  backoffRpe: backRpe,
                }),
            '卧推高频第 1 练：顶组单次 + 4 组退阶',
          ),
          accessory('Chest Supported Row', 1, isDeload ? 2 : 4, '8-10', accRpe, '高水平拉平衡卧推推力负荷'),
          accessory('Face Pull', 2, isDeload ? 2 : 3, '12-15', accRpe, '肩袖外旋与后束保护'),
          accessory('Triceps Pushdown', 3, isDeload ? 2 : 3, '10-12', accRpe),
          accessory('Cable Crunch', 4, isDeload ? 2 : 3, '12-15', 7),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Upper Pull + Spine-Friendly Lower',
        mainFocus: 'upper pull + lower maintenance',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Safety Bar Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 4, 6)
              : buildWorkingSets(3, 5, 7, '下肢脊柱友好维持组，避免与卧推争夺全身恢复'),
            '安全杠深蹲维持下肢基础力量',
          ),
          accessory('Seated Leg Curl', 1, isDeload ? 2 : 3, '10-12', accRpe),
          accessory('Seal Row', 2, isDeload ? 2 : 4, '8-10', accRpe, '海豹划船强上背稳定性，稳固卧推起桥平台'),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            3,
            isDeload
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(3, 7, 7.5),
            '垂直拉力增强背阔肌张力',
          ),
          accessory('Hammer Curl', 4, isDeload ? 2 : 3, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Incline & Dumbbell Bench Hypertrophy',
        mainFocus: 'bench hypertrophy',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Incline Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(4, 6, roundHalf(clamp(7 + week * 0.15, 7, 8)), '上胸与前束肌肥大主导推举'),
            '卧推高频第 2 练：上斜杠铃增肌',
          ),
          compoundFromSets(
            'Dumbbell Bench Press',
            1,
            isDeload
              ? buildWorkingSets(2, 6, 6)
              : buildWorkingSets(3, 8, 7.5, '哑铃全幅度控制，改善左右侧平衡'),
            '平板哑铃卧推补充胸肌容量',
          ),
          accessory('Overhead Triceps Extension', 2, isDeload ? 2 : 3, '10-12', accRpe, '长头拉伸位强化锁定力量'),
          accessory('Cable Lateral Raise', 3, isDeload ? 2 : 4, '12-15', accRpe),
          accessory('Dead Bug', 4, 2, '10-12', 6.5),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Close Grip Bench + Row + Belt Squat',
        mainFocus: 'close grip bench + pull + lower',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Close Grip Bench',
            0,
            isDeload
              ? buildWorkingSets(2, 4, 6)
              : buildTopAndBackoffSets({
                  topReps: 3,
                  topRpe: roundHalf(Math.min(topSingleRpe, 8)),
                  backoffSets: 3,
                  backoffReps: 5,
                  backoffRpe: backRpe,
                  topNote: '强调推起爆发速度与三头肌锁定',
                }),
            '卧推高频第 3 练：窄距卧推/速度推强化三头锁定',
          ),
          accessory('Chest Supported Row', 1, isDeload ? 2 : 4, '8-10', accRpe),
          accessory('Face Pull', 2, isDeload ? 2 : 3, '12-15', accRpe),
          compoundFromSets(
            'Belt Squat',
            3,
            isDeload
              ? buildWorkingSets(2, 6, 6)
              : buildWorkingSets(3, 8, 7, '腰带深蹲维持下肢股四头容量且零下背压力'),
            '脊柱减压下肢维持',
          ),
          accessory('Biceps Curl', 4, isDeload ? 2 : 3, '10-12', accRpe),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? `第 ${week} 周减载：恢复肩肘组织` : `卧推专项 3×/周高频第 ${week} 周`,
      notes: '推拉比保持 ≥ 1:1 水平拉与面拉，保护肩袖并强化卧推起桥底盘。',
      days,
    };
  });

  return {
    id,
    name: '卧推专项突破 8 周（3×/周高频）',
    type: 'powerbuilding',
    goal: '通过每周 3 次高频卧推（停顿强度/上斜增肌/窄距速度）配高比例水平拉，实现卧推专项突破。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 4 天卧推专项模板：3×/周卧推刺激 + 高水平拉与面拉护肩 + 脊柱友好下肢维持，第 4/8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 8. Classic 5/3/1 FSL 12W (3x 4-week waves based on 90% Training Max)
// ---------------------------------------------------------------------------
const build531Sets = (waveWeek: number): PlannedSetSeed[] => {
  if (waveWeek === 1) {
    // 5s week: 65% x 5, 75% x 5, 85% x 5+ (RPE 8) + 5x5 FSL @ 65%
    return [
      { setNumber: 1, setLabel: '5/3/1 Set 1', targetReps: 5, targetPercent: 65, notes: '65% TM × 5' },
      { setNumber: 2, setLabel: '5/3/1 Set 2', targetReps: 5, targetPercent: 75, notes: '75% TM × 5' },
      { setNumber: 3, setLabel: '5/3/1 5+ AMRAP', targetReps: 5, targetRpe: 8, targetPercent: 85, notes: '85% TM × 5+ AMRAP（保留 1-2 RIR，≈RPE 8）' },
      ...Array.from({ length: 5 }, (_, i) => ({
        setNumber: 4 + i,
        setLabel: `FSL ${i + 1}`,
        targetReps: 5,
        targetPercent: 65,
        notes: i === 0 ? '5x5 First Set Last @ 65% TM' : undefined,
      })),
    ];
  }
  if (waveWeek === 2) {
    // 3s week: 70% x 3, 80% x 3, 90% x 3+ (RPE 8.5) + 5x5 FSL @ 70%
    return [
      { setNumber: 1, setLabel: '5/3/1 Set 1', targetReps: 3, targetPercent: 70, notes: '70% TM × 3' },
      { setNumber: 2, setLabel: '5/3/1 Set 2', targetReps: 3, targetPercent: 80, notes: '80% TM × 3' },
      { setNumber: 3, setLabel: '5/3/1 3+ AMRAP', targetReps: 3, targetRpe: 8.5, targetPercent: 90, notes: '90% TM × 3+ AMRAP（保留 1-2 RIR，≈RPE 8.5）' },
      ...Array.from({ length: 5 }, (_, i) => ({
        setNumber: 4 + i,
        setLabel: `FSL ${i + 1}`,
        targetReps: 5,
        targetPercent: 70,
        notes: i === 0 ? '5x5 First Set Last @ 70% TM' : undefined,
      })),
    ];
  }
  if (waveWeek === 3) {
    // 5/3/1 week: 75% x 5, 85% x 3, 95% x 1+ (RPE 9) + 5x5 FSL @ 75%
    return [
      { setNumber: 1, setLabel: '5/3/1 Set 1', targetReps: 5, targetPercent: 75, notes: '75% TM × 5' },
      { setNumber: 2, setLabel: '5/3/1 Set 2', targetReps: 3, targetPercent: 85, notes: '85% TM × 3' },
      { setNumber: 3, setLabel: '5/3/1 1+ AMRAP', targetReps: 1, targetRpe: 9, targetPercent: 95, notes: '95% TM × 1+ AMRAP（动作变形前停止，≈RPE 9）' },
      ...Array.from({ length: 5 }, (_, i) => ({
        setNumber: 4 + i,
        setLabel: `FSL ${i + 1}`,
        targetReps: 5,
        targetPercent: 75,
        notes: i === 0 ? '5x5 First Set Last @ 75% TM' : undefined,
      })),
    ];
  }
  // Wave Week 4 (Deload): 40% x 5, 50% x 5, 60% x 5 (RPE 6)
  return [
    { setNumber: 1, setLabel: 'Deload 1', targetReps: 5, targetRpe: 6, targetPercent: 40, notes: '40% TM × 5 减载热身组' },
    { setNumber: 2, setLabel: 'Deload 2', targetReps: 5, targetRpe: 6, targetPercent: 50, notes: '50% TM × 5 减载组' },
    { setNumber: 3, setLabel: 'Deload 3', targetReps: 5, targetRpe: 6, targetPercent: 60, notes: '60% TM × 5 减载收尾（≈RPE 6）' },
  ];
};

const build531FslProgram = (): ProgramSeed => {
  const id = 'seed-program-531-fsl-12';
  const weeks = Array.from({ length: 12 }, (_, idx) => {
    const week = idx + 1;
    const waveIndex = Math.floor(idx / 4) + 1;
    const waveWeek = (idx % 4) + 1; // 1=5s, 2=3s, 3=5/3/1, 4=Deload
    const isDeload = waveWeek === 4;
    const phase: CyclePhase =
      waveWeek === 1 ? 'accumulation' : waveWeek === 2 ? 'intensification' : waveWeek === 3 ? 'peak' : 'deload';
    const sets = build531Sets(waveWeek);
    const topSet = isDeload ? sets[2] : sets[2];
    const accSets = isDeload ? 2 : 3;
    const accRange = isDeload ? '10' : '10-12';
    const accRpe = isDeload ? 6 : 7.5;
    const waveNote =
      waveIndex === 1
        ? '第 1 轮（基础 90% TM）'
        : waveIndex === 2
          ? '第 2 轮（建议上肢 TM +2.5kg、下肢 TM +5kg）'
          : '第 3 轮（建议上肢 TM 再 +2.5kg、下肢 TM 再 +5kg）';

    const mainExercise = (exerciseName: string, label: string): PlannedExerciseSeed => ({
      exerciseName,
      orderIndex: 0,
      targetSets: sets.length,
      targetReps: topSet.targetReps,
      targetRpe: topSet.targetRpe,
      targetPercent: topSet.targetPercent,
      notes: isDeload
        ? `${label} 减载：40%/50%/60% TM × 5，低疲劳恢复`
        : `${label} 5/3/1 + 5x5 FSL（基于 90% TM，${waveNote}）`,
      sets: sets.map((s) => ({ ...s })),
    });

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Squat 5/3/1 + FSL',
        mainFocus: 'squat 5/3/1 + assistance',
        estimatedDuration: 70,
        exercises: [
          mainExercise('Squat', '深蹲'),
          accessory('Neutral-Grip Pull-Up', 1, accSets, isDeload ? '8-10' : '8-10', accRpe, '5/3/1 辅助-拉'),
          accessory('Dip', 2, accSets, accRange, accRpe, '5/3/1 辅助-推'),
          accessory('Ab Wheel', 3, accSets, '10-12', accRpe, '5/3/1 辅助-核心'),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Bench Press 5/3/1 + FSL',
        mainFocus: 'bench 5/3/1 + assistance',
        estimatedDuration: 70,
        exercises: [
          mainExercise('Bench Press', '卧推'),
          accessory('Chest Supported Row', 1, accSets, accRange, accRpe, '5/3/1 辅助-拉'),
          accessory('Incline Dumbbell Press', 2, accSets, accRange, accRpe, '5/3/1 辅助-推'),
          accessory('Split Squat', 3, accSets, '8-10', accRpe, '5/3/1 辅助-单腿'),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Deadlift 5/3/1 + FSL',
        mainFocus: 'deadlift 5/3/1 + assistance',
        estimatedDuration: 70,
        exercises: [
          mainExercise('Deadlift', '硬拉'),
          accessory('Lat Pulldown', 1, accSets, accRange, accRpe, '5/3/1 辅助-拉'),
          accessory('Push-Up', 2, accSets, '10-15', accRpe, '5/3/1 辅助-推'),
          accessory('Hanging Leg Raise', 3, accSets, '10-12', accRpe, '5/3/1 辅助-核心'),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Overhead Press 5/3/1 + FSL',
        mainFocus: 'ohp 5/3/1 + assistance',
        estimatedDuration: 65,
        exercises: [
          mainExercise('Overhead Press', '站姿推举'),
          accessory('Seated Cable Row', 1, accSets, accRange, accRpe, '5/3/1 辅助-拉'),
          accessory('Cable Fly', 2, accSets, '12-15', accRpe, '5/3/1 辅助-推'),
          accessory('Reverse Lunge', 3, accSets, '8-10', accRpe, '5/3/1 辅助-单腿'),
        ],
      },
    ];

    const weekLabel = waveWeek === 1 ? '5s 周 (65/75/85%+)' : waveWeek === 2 ? '3s 周 (70/80/90%+)' : waveWeek === 3 ? '5/3/1 周 (75/85/95%+)' : '减载周 (40/50/60%)';
    return {
      weekNumber: week,
      phase,
      focus: `第 ${waveIndex} 轮 · ${weekLabel}`,
      notes: `生成计划时建议开启「使用训练极限（90% TM）」；${waveNote}。`,
      days,
    };
  });

  return {
    id,
    name: '经典 5/3/1 FSL 力量进阶 12 周',
    type: 'strength',
    goal: '通过 3 轮 4 周波浪（5s / 3s / 531+ / 减载）与 5x5 FSL 容量组，长期稳步推高三大项与推举力量。',
    source: 'manual',
    durationWeeks: 12,
    includesDeload: true,
    description: '12 周正统 5/3/1 FSL 模板（建议开启 90% TM 换算）：主项 65/75/85%+、70/80/90%+、75/85/95%+ 阶梯 + 5x5 FSL 退阶组 + 推/拉/单腿核心平衡辅助。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 9. ULPPL Modern Science Hypertrophy 8W (5d/wk, 12-16 sets/wk/muscle)
// ---------------------------------------------------------------------------
const buildUlpplHypertrophyProgram = (): ProgramSeed => {
  const id = 'seed-program-ulppl-hypertrophy-8';
  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 8;
    const phase: CyclePhase = isDeload ? 'deload' : week <= 2 ? 'entry' : 'accumulation';
    const mainRpe = isDeload ? 6 : roundHalf(clamp(7 + (week - 1) * 0.2, 7, 8));
    const accRpe = isDeload ? 6 : roundHalf(clamp(7 + (week - 1) * 0.2, 7, 8.5));
    const accSets = (normal: number) => (isDeload ? 2 : normal);

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Upper',
        mainFocus: 'upper hypertrophy',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Bench Press',
            0,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 6 : 7, mainRpe, '控制下放，胸大肌拉伸到底'),
            '上肢日主推：双进阶后转渐进加重',
          ),
          accessory('Chest Supported Row', 1, accSets(3), '8-10', accRpe),
          accessory('Incline Dumbbell Press', 2, accSets(3), '8-10', accRpe),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            3,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 6 : 8, mainRpe),
            '垂直拉力',
          ),
          accessory('Cable Lateral Raise', 4, accSets(3), '12-15', accRpe),
          accessory('Overhead Triceps Extension', 5, accSets(3), '10-12', accRpe, '长头过顶拉伸位优先'),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Lower',
        mainFocus: 'lower hypertrophy',
        estimatedDuration: 75,
        exercises: [
          compoundFromSets(
            'High Bar Squat',
            0,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 5 : 7, mainRpe, '全幅度高杠蹲，充分屈膝屈髋'),
            '下肢日股四主项',
          ),
          compoundFromSets(
            'Romanian Deadlift',
            1,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 6 : 8, roundHalf(Math.min(mainRpe, 7.5)), '慢速离心 3 秒，拉伸腘绳肌'),
            '下肢日后链主项',
          ),
          accessory('Leg Extension', 2, accSets(3), '12-15', accRpe),
          accessory('Seated Leg Curl', 3, accSets(3), '10-12', accRpe, '坐姿屈髋位拉伸腘绳肌效率最佳'),
          accessory('Calf Raise', 4, accSets(3), '12-15', accRpe),
          accessory('Cable Crunch', 5, accSets(3), '12-15', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Push',
        mainFocus: 'push hypertrophy',
        estimatedDuration: 65,
        exercises: [
          accessory('Incline Dumbbell Press', 0, accSets(3), '8-10', accRpe, '上胸拉伸位优先动作'),
          compoundFromSets(
            'Overhead Press',
            1,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 6 : 8, mainRpe),
            '推日垂直推举',
          ),
          accessory('Cable Fly', 2, accSets(3), '12-15', accRpe, '胸大肌恒定张力拉伸收尾'),
          accessory('Cable Lateral Raise', 3, accSets(3), '12-15', accRpe),
          accessory('Overhead Triceps Extension', 4, accSets(3), '10-12', accRpe),
          accessory('Triceps Pushdown', 5, accSets(2), '12-15', accRpe),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Pull',
        mainFocus: 'pull hypertrophy',
        estimatedDuration: 65,
        exercises: [
          accessory('Lat Pulldown', 0, accSets(3), '10-12', accRpe, '充分伸展背阔肌上部'),
          accessory('Chest Supported Row', 1, accSets(3), '10-12', accRpe),
          accessory('Seated Cable Row', 2, accSets(3), '10-12', accRpe),
          accessory('Face Pull', 3, accSets(3), '15-20', accRpe),
          accessory('Hammer Curl', 4, accSets(3), '10-12', accRpe),
          accessory('Biceps Curl', 5, accSets(3), '10-12', accRpe),
        ],
      },
      {
        dayNumber: 5,
        title: 'Day 5 - Legs',
        mainFocus: 'legs hypertrophy',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Belt Squat',
            0,
            buildWorkingSets(isDeload ? 2 : 4, isDeload ? 6 : 8, mainRpe, '腰带深蹲零脊柱疲劳高张力刺激股四'),
            '腿日股四主导复合动作',
          ),
          accessory('Seated Leg Curl', 1, accSets(3), '10-12', accRpe),
          accessory('Lying Leg Curl', 2, accSets(3), '10-12', accRpe),
          accessory('Leg Extension', 3, accSets(3), '12-15', accRpe),
          accessory('Calf Raise', 4, accSets(3), '12-15', accRpe),
          accessory('Cable Crunch', 5, accSets(3), '12-15', accRpe),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? '第 8 周减载：恢复超量适应' : `ULPPL 科学肌肥大第 ${week} 周（12-16 有效组/肌群）`,
      notes: '优先利用拉伸位高机械张力动作与双进阶策略；接近力竭（1-3 RIR）但不盲目力竭硬顶。',
      days,
    };
  });

  return {
    id,
    name: 'ULPPL 现代科学肌肥大 8 周（5 天）',
    type: 'hypertrophy',
    goal: '每周 5 天 Upper/Lower/Push/Pull/Legs 分化，大肌群维持 12-16 组/周最佳有效容量。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 5 天现代科学肌肥大模板（65-75 分钟/次）：拉伸位优先选动作 + 双进阶目标次数区间，第 8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 10. Beginner Linear Strength 8W (3d/wk alternating A/B full-body)
// ---------------------------------------------------------------------------
const buildBeginnerLinearProgram = (): ProgramSeed => {
  const id = 'seed-program-beginner-linear-strength-8';
  const rpeByWeek = [6.5, 6.5, 7, 7, 7.5, 7.5, 8, 6];

  const makeWorkoutA = (dayNumber: number, rpe: number, isDeload: boolean): ProgramDaySeed => ({
    dayNumber,
    title: `Day ${dayNumber} - Full Body A (Squat + Bench + Row)`,
    mainFocus: 'full body linear A',
    estimatedDuration: 60,
    exercises: [
      compoundFromSets(
        'Squat',
        0,
        buildWorkingSets(isDeload ? 2 : 3, 5, rpe, '每组动作标准一致，下蹲深度达标'),
        '全身 A 主项：深蹲 3x5 线性进阶',
      ),
      compoundFromSets(
        'Bench Press',
        1,
        buildWorkingSets(isDeload ? 2 : 3, 5, rpe, '肩胛下沉后收，触胸停顿稳推'),
        '全身 A 主项：卧推 3x5 线性进阶',
      ),
      accessory('Chest Supported Row', 2, isDeload ? 2 : 3, '8-10', isDeload ? 6 : Math.min(8, rpe + 0.5), '胸部贴垫拉向腹部'),
      accessory('Leg Curl', 3, 2, '10-12', isDeload ? 6 : 7.5),
      accessory('Dead Bug', 4, 2, '10-12', 6.5),
    ],
  });

  const makeWorkoutB = (dayNumber: number, rpe: number, isDeload: boolean): ProgramDaySeed => {
    const techRpe = isDeload ? 6 : roundHalf(Math.max(6, rpe - 0.5));
    return {
      dayNumber,
      title: `Day ${dayNumber} - Full Body B (High Bar + OHP + Deadlift)`,
      mainFocus: 'full body linear B',
      estimatedDuration: 60,
      exercises: [
        compoundFromSets(
          'High Bar Squat',
          0,
          buildWorkingSets(isDeload ? 2 : 3, 5, techRpe, '轻中负荷技术巩固日，保持躯干直立'),
          '全身 B 技术深蹲：比 A 日轻 0.5 RPE 巩固动作模式',
        ),
        compoundFromSets(
          'Overhead Press',
          1,
          buildWorkingSets(isDeload ? 2 : 3, 5, rpe, '核心臀肌收紧，垂直轨迹过顶锁定'),
          '全身 B 主项：站姿推举 3x5 线性进阶',
        ),
        compoundFromSets(
          'Deadlift',
          2,
          isDeload
            ? buildWorkingSets(2, 3, 6, '减载：轻重量巩固拉杠起点')
            : buildTopAndBackoffSets({
                topReps: 5,
                topRpe: rpe,
                topLabel: 'Top Set',
                topNote: '1x5 重顶组，每下重置呼吸与拉紧',
                backoffSets: 2,
                backoffReps: 5,
                backoffRpe: techRpe,
              }),
          '全身 B 主项：硬拉 1x5 顶组 + 2x5 退阶巩固',
        ),
        accessory('Lat Pulldown', 3, isDeload ? 2 : 3, '8-10', isDeload ? 6 : Math.min(8, rpe + 0.5)),
        accessory('Cable Crunch', 4, 2, '10-15', isDeload ? 6 : 7),
      ],
    };
  };

  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 8;
    const phase: CyclePhase = isDeload ? 'deload' : week <= 2 ? 'entry' : 'accumulation';
    const rpe = rpeByWeek[idx] ?? 7;
    const isOddWeek = week % 2 === 1;

    const days: ProgramDaySeed[] = isDeload
      ? [makeWorkoutA(1, rpe, true), makeWorkoutB(2, rpe, true), makeWorkoutA(3, rpe, true)]
      : isOddWeek
        ? [makeWorkoutA(1, rpe, false), makeWorkoutB(2, rpe, false), makeWorkoutA(3, rpe, false)]
        : [makeWorkoutB(1, rpe, false), makeWorkoutA(2, rpe, false), makeWorkoutB(3, rpe, false)];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? '第 8 周减载：巩固神经效率' : `A/B 全身线性进阶第 ${week} 周（目标 RPE ${rpe}）`,
      notes: '第 1-7 周主项 RPE 从 6.5 平滑爬升至 8.0；动作达标时每次训练微加 1.25-2.5kg。',
      days,
    };
  });

  return {
    id,
    name: '新手 3 天全身线性力量 8 周',
    type: 'strength',
    goal: '通过每周 3 次 A/B 交替全身训练与 RPE 6.5→8.0 线性渐进，夯实四大复合动作技术与力量基础。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 3 天全身 A/B 交替线性力量模板（约 60 分钟/次）：A 日深蹲/卧推/划船，B 日高杠蹲/推举/硬拉，第 8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

export const specializedPrograms: ProgramSeed[] = [
  buildSpineSparingProgram(),
  buildMinimalistCutProgram(),
  buildBenchSpecializationProgram(),
  build531FslProgram(),
  buildUlpplHypertrophyProgram(),
  buildBeginnerLinearProgram(),
];
