import type { CyclePhase } from '@/src/domain/types';
import { getRtsPercent } from '@/src/lib/e1rm';

import { specializedPrograms } from './specializedPrograms';
import type { PlannedExerciseSeed, PlannedSetSeed, ProgramDaySeed, ProgramSeed } from './types';

const CREATED_AT = '2026-05-26T00:00:00.000Z';

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const roundHalf = (value: number): number => Math.round(value * 2) / 2;

const rtsPercent = (reps: number, rpe: number): number =>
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

const buildPercentSets = (
  count: number,
  reps: number,
  percent: number,
  note?: string,
  labelPrefix = 'Flush',
  startSetNumber = 1,
): PlannedSetSeed[] =>
  Array.from({ length: count }, (_, idx) => ({
    setNumber: startSetNumber + idx,
    setLabel: `${labelPrefix} ${idx + 1}`,
    targetReps: reps,
    targetPercent: percent,
    notes: idx === 0 ? note : undefined,
  }));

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
    notes: notes ?? `辅助双进阶：达到 ${repRange} 上限且保留 1-3 RIR 时微调加重`,
  };
};

// ---------------------------------------------------------------------------
// 1. Powerlifting Strength 12W (4d/wk, lower-back fatigue separated across days)
// ---------------------------------------------------------------------------
const buildPowerliftingStrength12 = (): ProgramSeed => {
  const id = 'seed-program-powerlifting-strength-12';

  const weeks = Array.from({ length: 12 }, (_, idx) => {
    const week = idx + 1;

    if (week === 12) {
      const testSingleSets = (liftLabel: string): PlannedSetSeed[] => [
        {
          setNumber: 1,
          setLabel: 'Test Single',
          targetReps: 1,
          targetRpe: 9.5,
          targetPercent: rtsPercent(1, 9.5),
          notes: `${liftLabel} 测试周极限单次（充分热身递进后试举 ~95-98% / RPE 9.5，技术变形前即停）`,
        },
      ];
      return {
        weekNumber: 12,
        phase: 'test' as CyclePhase,
        focus: '第 12 周三项测试周：纯竞赛主项单次试举，零多余辅助',
        notes: '禁止在测试周进行变式冲重量或冗余辅助训练，确保最佳恢复。',
        days: [
          {
            dayNumber: 1,
            title: 'Day 1 - Comp Squat Test',
            mainFocus: 'squat max test',
            estimatedDuration: 60,
            exercises: [
              compoundFromSets('Squat', 0, testSingleSets('深蹲'), '测试周仅测深蹲单次（1x1 @ RPE 9.5）'),
            ],
          },
          {
            dayNumber: 2,
            title: 'Day 2 - Comp Bench Test',
            mainFocus: 'bench max test',
            estimatedDuration: 55,
            exercises: [
              compoundFromSets('Bench Press', 0, testSingleSets('卧推'), '测试周仅测竞赛停顿卧推单次（1x1 @ RPE 9.5）'),
            ],
          },
          {
            dayNumber: 3,
            title: 'Day 3 - Light Opener Technique Flush',
            mainFocus: 'technique flush',
            estimatedDuration: 35,
            exercises: [
              compoundFromSets(
                'Squat',
                0,
                buildPercentSets(2, 2, 65, '轻重量技术/灵活度唤醒（65%，快起不积疲劳）'),
                '轻量技术激活 2x2 @ 65%',
              ),
              compoundFromSets(
                'Bench Press',
                1,
                buildPercentSets(2, 2, 65, '轻重量胸口停顿唤醒（65%，快推）'),
                '轻量技术激活 2x2 @ 65%',
              ),
            ],
          },
          {
            dayNumber: 4,
            title: 'Day 4 - Comp Deadlift Test',
            mainFocus: 'deadlift max test',
            estimatedDuration: 60,
            exercises: [
              compoundFromSets('Deadlift', 0, testSingleSets('硬拉'), '测试周仅测硬拉单次（1x1 @ RPE 9.5）'),
            ],
          },
        ],
      };
    }

    const isDeload = week === 4 || week === 8;
    const isTaper = week === 11;
    const isAccum = week <= 3;
    const isIntens = week >= 5 && week <= 7;
    const phase: CyclePhase = isDeload || isTaper ? 'deload' : isAccum ? 'accumulation' : isIntens ? 'intensification' : 'peak';

    const topReps = isAccum ? 5 : isIntens ? 3 : 1;
    const topRpe = isDeload
      ? 6
      : isTaper
        ? 6
        : isAccum
          ? roundHalf(7 + (week - 1) * 0.5) // 7, 7.5, 8
          : isIntens
            ? roundHalf(7.5 + (week - 5) * 0.5) // 7.5, 8, 8.5
            : roundHalf(8 + (week - 9) * 0.5); // 8, 8.5
    const backReps = isAccum ? 5 : isIntens ? 4 : 2;
    const backRpe = isDeload ? 6 : roundHalf(clamp(topRpe - 1, 6.5, 7.5));
    const secRpe = isDeload || isTaper ? 6 : roundHalf(clamp(6.5 + (isAccum ? 0 : isIntens ? 0.5 : 1), 6.5, 7.5));
    const rdlRpe = isDeload || isTaper ? 6 : roundHalf(clamp(6.5 + (isAccum ? 0 : 0.5), 6.5, 7.5));
    const accSets = isDeload ? 2 : isTaper ? 1 : week >= 9 ? 2 : 3;
    const accRpe = isDeload || isTaper ? 6 : 7.5;

    const taperSets = (label: string): PlannedSetSeed[] => [
      {
        setNumber: 1,
        setLabel: 'Opener Single',
        targetReps: 1,
        targetRpe: 6,
        targetPercent: rtsPercent(1, 6),
        notes: `${label} 开把试举（~86% / RPE 6），保持神经敏捷`,
      },
      ...buildPercentSets(2, 2, 75, '75% 减量技术保持（速度优先）', 'Taper', 2),
    ];

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Squat Primary + Bench Secondary',
        mainFocus: 'squat primary + bench secondary',
        estimatedDuration: isTaper ? 55 : 85,
        exercises: [
          compoundFromSets(
            'Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6, '第 4/8 周减载：低疲劳维持动作模式')
              : isTaper
                ? taperSets('深蹲')
                : buildTopAndBackoffSets({
                    topReps,
                    topRpe,
                    backoffSets: 3,
                    backoffReps: backReps,
                    backoffRpe: backRpe,
                  }),
            '深蹲主项：顶组后接 3 组退阶组',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 3, 6)
              : buildWorkingSets(isAccum ? 4 : 3, isAccum ? 5 : isIntens ? 4 : 3, secRpe, '次项卧推维持高频技术'),
            '次项卧推',
          ),
          accessory('Leg Extension', 2, accSets, '12-15', accRpe),
          accessory('Seated Leg Curl', 3, accSets, '10-12', accRpe),
          accessory('Triceps Pushdown', 4, accSets, '12-15', accRpe),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Paused Bench Primary + Upper Back',
        mainFocus: 'paused bench primary + back/arms',
        estimatedDuration: isTaper ? 50 : 80,
        exercises: [
          compoundFromSets(
            'Paused Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6)
              : isTaper
                ? taperSets('暂停卧推')
                : buildTopAndBackoffSets({
                    topReps: isAccum ? 4 : topReps,
                    topRpe,
                    backoffSets: 3,
                    backoffReps: isAccum ? 5 : backReps,
                    backoffRpe: backRpe,
                  }),
            '竞赛停顿卧推主项：顶组 + 退阶组',
          ),
          accessory('Chest Supported Row', 1, isDeload ? 2 : isTaper ? 2 : 3, '8-10', accRpe),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            2,
            isDeload || isTaper
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(3, 8, 7.5, '对握引体强背阔肌稳定'),
            '垂直拉力',
          ),
          accessory('Cable Lateral Raise', 3, accSets, '12-15', accRpe),
          accessory('Biceps Curl', 4, accSets, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Deadlift Primary + Close Grip + Pause Squat',
        mainFocus: 'deadlift primary + variation',
        estimatedDuration: isTaper ? 50 : 85,
        exercises: [
          compoundFromSets(
            'Deadlift',
            0,
            isDeload
              ? buildWorkingSets(2, 2, 6)
              : isTaper
                ? taperSets('硬拉')
                : buildTopAndBackoffSets({
                    topReps: isAccum ? 4 : topReps,
                    topRpe: roundHalf(Math.min(topRpe, 8.5)),
                    backoffSets: 2,
                    backoffReps: isAccum ? 4 : backReps,
                    backoffRpe: backRpe,
                  }),
            '硬拉主项：顶组 + 2 组退阶（下背负荷集中日）',
          ),
          compoundFromSets(
            'Close Grip Bench',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 4, 6)
              : buildWorkingSets(3, isAccum ? 5 : isIntens ? 4 : 3, secRpe),
            '窄距卧推强化三头锁定',
          ),
          compoundFromSets(
            'Pause Squat',
            2,
            isDeload || isTaper
              ? buildWorkingSets(2, 2, 6)
              : buildWorkingSets(isAccum ? 3 : 2, isAccum ? 4 : 3, roundHalf(clamp(secRpe - 0.5, 6, 7)), '底端停顿 2 秒稳固发力位置'),
            '暂停深蹲变式',
          ),
          accessory('Adductor Machine', 3, accSets, '12-15', accRpe),
          accessory('Dead Bug', 4, isTaper ? 1 : 2, '10-12', 6.5),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Incline Bench + RDL + Seated Row',
        mainFocus: 'incline + posterior variation',
        estimatedDuration: isTaper ? 45 : 75,
        exercises: [
          compoundFromSets(
            'Incline Bench Press',
            0,
            isDeload || isTaper
              ? buildWorkingSets(2, 6, 6)
              : buildWorkingSets(3, isAccum ? 8 : 6, 7.5, '上斜杠铃卧推补充上胸与推举肌肥大'),
            '上斜推举辅助主项',
          ),
          compoundFromSets(
            'Romanian Deadlift',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 5, 6)
              : buildWorkingSets(isAccum ? 3 : 2, 6, rdlRpe, '中等负荷 RPE 6.5-7.5，与 D3 硬拉间隔恢复'),
            '罗马尼亚硬拉变式（RPE 6.5-7.5）',
          ),
          accessory('Seated Cable Row', 2, accSets, '10-12', accRpe),
          accessory('Face Pull', 3, accSets, '12-15', accRpe),
          accessory('Cable Crunch', 4, accSets, '12-15', accRpe),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isTaper
        ? '第 11 周减量调整（Taper）：开把练习 + 削减容量'
        : isDeload
          ? `第 ${week} 周计划减载：清除下背与中枢疲劳`
          : `力量举力量第 ${week} 周（${isAccum ? '积累期' : isIntens ? '强化期' : '冲峰期'}）`,
      days,
    };
  });

  return {
    id,
    name: '力量举力量 12 周',
    type: 'strength',
    goal: '通过积累期、强化期、减载、减量与纯竞赛测试周，科学推高深蹲、卧推、硬拉三项极限力量。',
    source: 'manual',
    durationWeeks: 12,
    includesDeload: true,
    description: '12 周 4 天力量举力量模板：下背疲劳分散于 4 天、主项顶组+退阶结构，含 W4/W8/W11 减载与 W12 纯三项测试。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 2. Hypertrophy Upper/Lower 8W (4d/wk, balanced Push/Pull/Quad/Posterior)
// ---------------------------------------------------------------------------
const buildHypertrophyUpperLower8 = (): ProgramSeed => {
  const id = 'seed-program-hypertrophy-upper-lower-8';

  const weeks = Array.from({ length: 8 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 8;
    const isEntry = week <= 2;
    const phase: CyclePhase = isDeload ? 'deload' : isEntry ? 'entry' : 'accumulation';
    const mainRpe = isDeload ? 6 : isEntry ? 6.5 : roundHalf(clamp(7 + (week - 3) * 0.25, 7, 8));
    const accRpe = isDeload ? 6 : isEntry ? 7 : roundHalf(clamp(7.5 + (week - 3) * 0.2, 7.5, 8.5));
    const mainSets = isDeload ? 2 : isEntry ? 3 : 4;
    const accSets = isDeload ? 2 : 3;

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Upper 1 - Push Focus',
        mainFocus: 'upper push hypertrophy',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Bench Press',
            0,
            buildWorkingSets(mainSets, isDeload ? 6 : 8, mainRpe, '全幅度触胸稳推，先冲次数后加重'),
            '上肢 1 主推：平板卧推',
          ),
          accessory('Chest Supported Row', 1, isDeload ? 2 : isEntry ? 3 : 4, '8-10', accRpe),
          accessory('Incline Dumbbell Press', 2, accSets, '8-10', accRpe, '上斜哑铃充分拉伸胸肌'),
          accessory('Lat Pulldown', 3, accSets, '10-12', accRpe),
          accessory('Cable Lateral Raise', 4, accSets, '12-15', accRpe),
          accessory('Overhead Triceps Extension', 5, accSets, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 2,
        title: 'Lower 1 - Quad Focus',
        mainFocus: 'lower quad hypertrophy',
        estimatedDuration: 75,
        exercises: [
          compoundFromSets(
            'High Bar Squat',
            0,
            buildWorkingSets(mainSets, isDeload ? 6 : 8, mainRpe, '高杠深蹲膝主导，深蹲到底充分拉伸股四'),
            '下肢 1 股四主项：高杠深蹲',
          ),
          accessory('Seated Leg Curl', 1, accSets, '10-12', accRpe),
          compoundFromSets(
            'Belt Squat',
            2,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 8 : 10, roundHalf(Math.min(mainRpe + 0.5, 8)), '腰带深蹲追加股四机械张力'),
            '下肢 1 股四复合容量：腰带深蹲',
          ),
          accessory('Calf Raise', 3, accSets, '12-15', accRpe),
          accessory('Cable Crunch', 4, accSets, '12-15', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Upper 2 - Pull & Shoulder Focus',
        mainFocus: 'upper pull/shoulder hypertrophy',
        estimatedDuration: 70,
        exercises: [
          compoundFromSets(
            'Overhead Press',
            0,
            buildWorkingSets(mainSets, isDeload ? 6 : 7, mainRpe, '站姿严格推举，核心收紧'),
            '上肢 2 垂直推举主项',
          ),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            1,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 6 : 8, mainRpe, '对握引体向下拉到底部充分伸展'),
            '上肢 2 垂直拉力主项',
          ),
          accessory('Cable Fly', 2, accSets, '12-15', accRpe),
          accessory('Seated Cable Row', 3, accSets, '10-12', accRpe),
          accessory('Hammer Curl', 4, accSets, '10-12', accRpe),
          accessory('Face Pull', 5, accSets, '12-15', accRpe),
        ],
      },
      {
        dayNumber: 4,
        title: 'Lower 2 - Posterior Focus',
        mainFocus: 'lower posterior hypertrophy',
        estimatedDuration: 75,
        exercises: [
          compoundFromSets(
            'Romanian Deadlift',
            0,
            buildWorkingSets(mainSets, isDeload ? 6 : 8, roundHalf(Math.min(mainRpe, 7.5)), '慢离心髋铰链，专注腘绳肌张力'),
            '下肢 2 后链主项：罗马尼亚硬拉',
          ),
          accessory('Leg Extension', 1, accSets, '12-15', accRpe),
          accessory('Lying Leg Curl', 2, accSets, '10-12', accRpe),
          accessory('Adductor Machine', 3, accSets, '12-15', accRpe),
          accessory('Dead Bug', 4, isDeload ? 2 : 3, '10-12', 6.5),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? '第 8 周减载：恢复关节与超量积累' : `增肌上下肢分化第 ${week} 周（${isEntry ? '适应期' : '积累期'}）`,
      days,
    };
  });

  return {
    id,
    name: '增肌上下肢分化 8 周',
    type: 'hypertrophy',
    goal: '通过推/股四/拉肩/后链均衡 4 天分化与双进阶机制，稳步积累高质量全身肌肥大训练量。',
    source: 'manual',
    durationWeeks: 8,
    includesDeload: true,
    description: '8 周 4 天均衡上下肢增肌模板：推拉与股四后链分离避免过度疲劳，主项结构化组次配辅助 targetRepRange，第 8 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 3. RTS True DUP Powerbuilding 10W (4d/wk, TRUE daily undulation within week)
// ---------------------------------------------------------------------------
const buildDupStrengthHypertrophy10 = (): ProgramSeed => {
  const id = 'seed-program-dup-strength-hypertrophy-10';

  const weeks = Array.from({ length: 10 }, (_, idx) => {
    const week = idx + 1;
    const isDeload = week === 5 || week === 10;
    const isAccum = week <= 4;
    const phase: CyclePhase = isDeload ? 'deload' : isAccum ? 'accumulation' : 'intensification';

    const hypRpe = isDeload ? 6 : isAccum ? roundHalf(7 + (week - 1) * 0.25) : roundHalf(7.5 + (week - 6) * 0.25);
    const strTopRpe = isDeload ? 6 : isAccum ? roundHalf(7.5 + (week - 1) * 0.25) : roundHalf(8 + (week - 6) * 0.25);
    const strBackRpe = isDeload ? 6 : roundHalf(clamp(strTopRpe - 1, 6.5, 7.5));
    const peakSingleRpe = isDeload ? 6 : isAccum ? 8 : 8.5;
    const peakBackRpe = isDeload ? 6 : isAccum ? 7 : 7.5;
    const accSets = isDeload ? 2 : 3;
    const accRpe = isDeload ? 6 : 7.5;

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Hypertrophy DUP (Squat + Bench)',
        mainFocus: 'dup hypertrophy',
        estimatedDuration: 80,
        exercises: [
          compoundFromSets(
            'Squat',
            0,
            buildWorkingSets(isDeload ? 2 : 4, isDeload ? 5 : 7, hypRpe, 'DUP 肌肥大日：4x7 中高容量深蹲'),
            'DUP 日 1 深蹲（肌肥大区间 7 次）',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            buildWorkingSets(isDeload ? 2 : 4, isDeload ? 6 : 8, hypRpe, 'DUP 肌肥大日：4x8 卧推容量'),
            'DUP 日 1 卧推（肌肥大区间 8 次）',
          ),
          compoundFromSets(
            'Belt Squat',
            2,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 8 : 10, isDeload ? 6 : 7.5),
            '腰带深蹲追加股四容量',
          ),
          accessory('Chest Supported Row', 3, accSets, '10-12', accRpe),
          accessory('Cable Lateral Raise', 4, accSets, '12-15', accRpe),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Strength Upper + Pull DUP',
        mainFocus: 'dup strength upper',
        estimatedDuration: 75,
        exercises: [
          compoundFromSets(
            'Paused Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6)
              : buildTopAndBackoffSets({
                  topReps: 4,
                  topRpe: strTopRpe,
                  backoffSets: 3,
                  backoffReps: 4,
                  backoffRpe: strBackRpe,
                }),
            'DUP 日 2 暂停卧推力量（1x4 顶组 + 3x4 退阶）',
          ),
          compoundFromSets(
            'Neutral-Grip Pull-Up',
            1,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 5 : 6, isDeload ? 6 : 7.5),
            '垂直拉力',
          ),
          accessory('Seal Row', 2, accSets, '8-10', accRpe),
          accessory('Triceps Pushdown', 3, accSets, '10-12', accRpe),
          accessory('Biceps Curl', 4, accSets, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Power/Strength Hinge + Press DUP',
        mainFocus: 'dup strength deadlift + press',
        estimatedDuration: 80,
        exercises: [
          compoundFromSets(
            'Deadlift',
            0,
            isDeload
              ? buildWorkingSets(2, 2, 6)
              : buildTopAndBackoffSets({
                  topReps: 3,
                  topRpe: strTopRpe,
                  backoffSets: 3,
                  backoffReps: 3,
                  backoffRpe: strBackRpe,
                }),
            'DUP 日 3 硬拉力量/爆发（1x3 顶组 + 3x3 退阶）',
          ),
          compoundFromSets(
            'Close Grip Bench',
            1,
            buildWorkingSets(isDeload ? 2 : 4, isDeload ? 4 : 5, isDeload ? 6 : 7.5),
            '窄距卧推力量辅助',
          ),
          accessory('Seated Leg Curl', 2, accSets, '10-12', accRpe),
          accessory('Face Pull', 3, accSets, '12-15', accRpe),
          accessory('Pallof Press', 4, accSets, '10-12', 6.5),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Intensity Peak-Practice DUP',
        mainFocus: 'dup intensity singles',
        estimatedDuration: 80,
        exercises: [
          compoundFromSets(
            'Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 2, 6)
              : buildTopAndBackoffSets({
                  topReps: 1,
                  topRpe: peakSingleRpe,
                  topLabel: 'Top Single',
                  backoffSets: 3,
                  backoffReps: 3,
                  backoffRpe: peakBackRpe,
                }),
            'DUP 日 4 强度日深蹲（1x1 顶单 + 3x3 退阶）',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            isDeload
              ? buildWorkingSets(2, 2, 6)
              : buildTopAndBackoffSets({
                  topReps: 1,
                  topRpe: peakSingleRpe,
                  topLabel: 'Top Single',
                  backoffSets: 3,
                  backoffReps: 3,
                  backoffRpe: peakBackRpe,
                }),
            'DUP 日 4 强度日卧推（1x1 顶单 + 3x3 退阶）',
          ),
          compoundFromSets(
            'Romanian Deadlift',
            2,
            buildWorkingSets(isDeload ? 2 : 3, isDeload ? 5 : 6, isDeload ? 6 : 7),
            '罗马尼亚硬拉后链维持',
          ),
          accessory('Ab Wheel', 3, isDeload ? 2 : 3, '10-12', 7),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isDeload ? `第 ${week} 周减载：清除累积疲劳` : `RTS 真日内波动第 ${week} 周（肥大/力量/爆发/高强度单次）`,
      days,
    };
  });

  return {
    id,
    name: 'RTS 真日内波动力量举 10 周',
    type: 'powerbuilding',
    goal: '每周 4 天内涵盖肌肥大、力量、爆发与高强度单次四种刺激，兼顾三项爆发力与围度增长。',
    source: 'manual',
    durationWeeks: 10,
    includesDeload: true,
    description: '10 周 RTS 真 DUP 模板：D1 肌肥大(4x7/4x8)、D2 上肢力量(1x4+3x4)、D3 硬拉(1x3+3x3)、D4 顶单练习(1x1+3x3)，第 5/10 周减载。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

// ---------------------------------------------------------------------------
// 4. Deload Peak & Test 12W (Meet-prep with progressive accessory taper)
// ---------------------------------------------------------------------------
const buildDeloadPeakTest12 = (): ProgramSeed => {
  const id = 'seed-program-deload-peak-test-12';

  const weeks = Array.from({ length: 12 }, (_, idx) => {
    const week = idx + 1;

    if (week === 12) {
      const testSingle = (label: string): PlannedSetSeed[] => [
        {
          setNumber: 1,
          setLabel: 'Test Single',
          targetReps: 1,
          targetRpe: 9.5,
          targetPercent: rtsPercent(1, 9.5),
          notes: `${label} 比赛日/测试单次（~95-98% / RPE 9.5）`,
        },
      ];
      return {
        weekNumber: 12,
        phase: 'test' as CyclePhase,
        focus: '第 12 周测试周：三大项峰值单次试举，零垃圾辅助',
        notes: '仅保留三项测试单次与 1 天轻量技术唤醒。',
        days: [
          {
            dayNumber: 1,
            title: 'Day 1 - Squat Peak Test',
            mainFocus: 'squat test',
            estimatedDuration: 55,
            exercises: [compoundFromSets('Squat', 0, testSingle('深蹲'), '深蹲极限测试 1x1 @ RPE 9.5')],
          },
          {
            dayNumber: 2,
            title: 'Day 2 - Bench Peak Test',
            mainFocus: 'bench test',
            estimatedDuration: 50,
            exercises: [compoundFromSets('Bench Press', 0, testSingle('卧推'), '卧推极限测试 1x1 @ RPE 9.5')],
          },
          {
            dayNumber: 3,
            title: 'Day 3 - Light Technique Flush',
            mainFocus: 'technique flush',
            estimatedDuration: 30,
            exercises: [
              compoundFromSets('Squat', 0, buildPercentSets(2, 2, 65, '轻量技术唤醒'), '深蹲 2x2 @ 65%'),
              compoundFromSets('Bench Press', 1, buildPercentSets(2, 2, 65, '轻量技术唤醒'), '卧推 2x2 @ 65%'),
            ],
          },
          {
            dayNumber: 4,
            title: 'Day 4 - Deadlift Peak Test',
            mainFocus: 'deadlift test',
            estimatedDuration: 55,
            exercises: [compoundFromSets('Deadlift', 0, testSingle('硬拉'), '硬拉极限测试 1x1 @ RPE 9.5')],
          },
        ],
      };
    }

    const isDeload = week === 4 || week === 8;
    const isTaper = week === 11;
    const isAccum = week <= 3;
    const isIntens = week >= 5 && week <= 7;
    const isPeak = week === 9 || week === 10;
    const phase: CyclePhase = isDeload || isTaper ? 'deload' : isAccum ? 'accumulation' : isIntens ? 'intensification' : 'peak';

    // Progressive accessory trim: W1-7 = 3 sets, W9 = 2 sets, W10 = 1 set, W4/W8 = 2 sets, W11 = 1-2 sets
    const accSets = isDeload ? 2 : isTaper ? 1 : week === 9 ? 2 : week === 10 ? 1 : 3;
    const topReps = isAccum ? 4 : isIntens ? 3 : 2;
    const topRpe = isDeload || isTaper
      ? 6
      : isAccum
        ? roundHalf(7 + (week - 1) * 0.5)
        : isIntens
          ? roundHalf(7.5 + (week - 5) * 0.5)
          : roundHalf(8 + (week - 9) * 0.5);
    const backReps = isAccum ? 4 : isIntens ? 3 : 2;
    const backRpe = isDeload || isTaper ? 6 : roundHalf(clamp(topRpe - 1, 6.5, 7.5));
    const accRpe = isDeload || isTaper ? 6 : 7.5;

    const taperSets = (label: string): PlannedSetSeed[] => [
      {
        setNumber: 1,
        setLabel: 'Opener Practice',
        targetReps: 1,
        targetRpe: 6,
        targetPercent: rtsPercent(1, 6),
        notes: `${label} 开把试举（~85-86% / RPE 6）`,
      },
      ...buildPercentSets(2, 2, 75, '75% 冲峰减量组（速度清晰）', 'Taper', 2),
    ];

    const days: ProgramDaySeed[] = [
      {
        dayNumber: 1,
        title: 'Day 1 - Squat Peak + Bench Secondary',
        mainFocus: 'squat peak + bench',
        estimatedDuration: isTaper ? 50 : 80,
        exercises: [
          compoundFromSets(
            'Squat',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6)
              : isTaper
                ? taperSets('深蹲')
                : buildTopAndBackoffSets({
                    topReps: isPeak ? 1 : topReps,
                    topRpe,
                    backoffSets: isPeak ? 2 : 3,
                    backoffReps: backReps,
                    backoffRpe: backRpe,
                  }),
            '冲峰深蹲主项：顶组 + 退阶组',
          ),
          compoundFromSets(
            'Bench Press',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 3, 6)
              : buildWorkingSets(isPeak ? 3 : 4, isAccum ? 5 : isIntens ? 4 : 3, isAccum ? 7 : 7.5),
            '次项卧推频率维持',
          ),
          accessory('Leg Extension', 2, accSets, '10-12', accRpe),
          accessory('Seated Leg Curl', 3, accSets, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 2,
        title: 'Day 2 - Paused Bench Peak + Upper Back',
        mainFocus: 'paused bench peak',
        estimatedDuration: isTaper ? 45 : 75,
        exercises: [
          compoundFromSets(
            'Paused Bench Press',
            0,
            isDeload
              ? buildWorkingSets(2, 3, 6)
              : isTaper
                ? taperSets('暂停卧推')
                : buildTopAndBackoffSets({
                    topReps: isPeak ? 1 : topReps,
                    topRpe,
                    backoffSets: isPeak ? 2 : 3,
                    backoffReps: backReps,
                    backoffRpe: backRpe,
                  }),
            '冲峰竞赛停顿卧推主项',
          ),
          accessory('Chest Supported Row', 1, isTaper ? 2 : accSets, '8-10', accRpe),
          accessory('Face Pull', 2, accSets, '12-15', accRpe),
          accessory('Triceps Pushdown', 3, accSets, '10-12', accRpe),
        ],
      },
      {
        dayNumber: 3,
        title: 'Day 3 - Deadlift Peak + Pause Squat',
        mainFocus: 'deadlift peak + pause squat',
        estimatedDuration: isTaper ? 45 : 80,
        exercises: [
          compoundFromSets(
            'Deadlift',
            0,
            isDeload
              ? buildWorkingSets(2, 2, 6)
              : isTaper
                ? taperSets('硬拉')
                : buildTopAndBackoffSets({
                    topReps: isPeak ? 1 : topReps,
                    topRpe: roundHalf(Math.min(topRpe, 8.5)),
                    backoffSets: 2,
                    backoffReps: backReps,
                    backoffRpe: backRpe,
                  }),
            '冲峰硬拉主项',
          ),
          compoundFromSets(
            'Pause Squat',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 2, 6)
              : buildWorkingSets(isPeak ? 2 : 3, isPeak ? 2 : 3, 7),
            '暂停深蹲技术巩固（冲峰期减量）',
          ),
          accessory('Adductor Machine', 2, accSets, '12-15', accRpe),
          accessory('Dead Bug', 3, isTaper ? 1 : 2, '10-12', 6.5),
        ],
      },
      {
        dayNumber: 4,
        title: 'Day 4 - Close Grip Bench + RDL + Pull',
        mainFocus: 'close grip + posterior',
        estimatedDuration: isTaper ? 45 : 70,
        exercises: [
          compoundFromSets(
            'Close Grip Bench',
            0,
            isDeload || isTaper
              ? buildWorkingSets(2, 3, 6)
              : buildWorkingSets(isPeak ? 2 : 3, isPeak ? 3 : 5, 7),
            '窄距卧推锁定能力维持',
          ),
          compoundFromSets(
            'Romanian Deadlift',
            1,
            isDeload || isTaper
              ? buildWorkingSets(2, 4, 6)
              : buildWorkingSets(isPeak ? 2 : 3, 5, 6.5),
            '轻量罗马尼亚硬拉保持后链活跃',
          ),
          accessory('Seated Cable Row', 2, isTaper ? 2 : accSets, '10-12', accRpe),
          accessory('Cable Crunch', 3, accSets, '12-15', accRpe),
        ],
      },
    ];

    return {
      weekNumber: week,
      phase,
      focus: isTaper
        ? '第 11 周赛前减量（Taper）：开把 1x1 @ ~85% + 2x2 @ 75%，极简辅助'
        : isDeload
          ? `第 ${week} 周减载检查点`
          : isPeak
            ? `第 ${week} 周冲峰期：逐步削减辅助组数（${week === 9 ? '2 组' : '1 组'}）`
            : `冲峰基础第 ${week} 周`,
      days,
    };
  });

  return {
    id,
    name: '减载冲峰测试 12 周',
    type: 'strength',
    goal: '从基础力量积累平滑过渡到赛前冲峰、渐进削减辅助容量与测试周峰值表现。',
    source: 'manual',
    durationWeeks: 12,
    includesDeload: true,
    description: '12 周备赛/冲峰测试模板：W4/W8 减载、W9-10 冲峰辅助递减（3→2→1 组）、W11 开把减量、W12 纯三项极限测试。',
    createdAt: CREATED_AT,
    templateKey: id,
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
    weeks,
  };
};

export const archetypePrograms: ProgramSeed[] = [
  buildPowerliftingStrength12(),
  buildHypertrophyUpperLower8(),
  buildDupStrengthHypertrophy10(),
  buildDeloadPeakTest12(),
  ...specializedPrograms,
];
