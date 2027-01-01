import type { ChatMessage } from '../services/gemini';
import { escapePromptData, JSON_ONLY_RULE_ZH, SSOT_PRIORITY_RULE_ZH } from './_shared';

export const buildPlanGenerationPrompt = (data: {
  goalType: 'hypertrophy' | 'strength' | 'maintenance' | 'powerbuilding';
  experienceLevel?: 'beginner' | 'intermediate' | 'advanced';
  locale?: 'zh-CN' | 'en';
  trainingDaysPerWeek: number;
  maxSessionDuration: number;
  durationWeeks: number;
  includesDeload: boolean;
  squatMax?: number | null;
  benchMax?: number | null;
  deadliftMax?: number | null;
  unknownMaxes?: boolean;
  skipBigThree?: boolean;
  weakPoints?: string[];
  availableEquipment?: string[];
  limitations?: string[];
  volumeTolerance?: 'low' | 'medium' | 'high';
  intensityPreference?: 'conservative' | 'moderate' | 'aggressive';
  progressionStyle?: 'rpe' | 'percentage' | 'double_progression';
  currentBodyweight?: number;
  avoidExercises?: string[];
  includeExercises?: string[];
  blacklistExercises?: string[];
  weeklyVolumeBounds?: { min?: number; max?: number };
}): ChatMessage[] => {
  const hasPositiveSquat = typeof data.squatMax === 'number' && data.squatMax > 0;
  const hasPositiveBench = typeof data.benchMax === 'number' && data.benchMax > 0;
  const hasPositiveDeadlift = typeof data.deadliftMax === 'number' && data.deadliftMax > 0;
  const hasAnyPositiveMax = hasPositiveSquat || hasPositiveBench || hasPositiveDeadlift;

  const unknownMaxes = Boolean(data.unknownMaxes) || !hasAnyPositiveMax;
  const skipBigThree = Boolean(data.skipBigThree);

  const progressionStyle: 'rpe' | 'percentage' | 'double_progression' =
    unknownMaxes || skipBigThree
      ? data.progressionStyle === 'rpe'
        ? 'rpe'
        : 'double_progression'
      : data.progressionStyle ?? 'rpe';

  const isEnglish = data.locale === 'en';

  const languageRule = isEnglish
    ? '- Language: Write "name", "description", "focus", "title", and "notes" in concise, natural English. Keep "exerciseNameEn" in standard canonical English.'
    : '- 输出语言（简体中文）：name、description、focus、title、notes 必须使用简洁、自然的简体中文；exerciseNameEn 必须保持标准规范英文名，不得翻译成中文或拼音。';

  const maxesLines: string[] = [];
  if (hasPositiveSquat) maxesLines.push(`- Squat: ${data.squatMax}kg`);
  if (hasPositiveBench) maxesLines.push(`- Bench: ${data.benchMax}kg`);
  if (hasPositiveDeadlift) maxesLines.push(`- Deadlift: ${data.deadliftMax}kg`);

  const maxesBlock = unknownMaxes
    ? 'Current maxes: Unknown (beginner / auto-calibration mode — prescribe targetRepRange + targetRpe with targetPercent: null; Week 1 should be a comfortable calibration week at RPE 7).'
    : `Current maxes:\n${maxesLines.join('\n')}`;

  const skipBigThreeLine = skipBigThree
    ? 'Big-3 preference: Skip barbell squat, barbell bench press, and barbell deadlift — build this plan exclusively with non-Big-3 dumbbell/machine/cable/bodyweight exercises.'
    : '';

  return [
    {
      role: 'system',
      content: `You are an expert powerlifting and strength coach for PowerLog (IronBase). Generate a complete training program.

【最高优先级：SSOT 与安全红线】
- ${SSOT_PRIORITY_RULE_ZH}
- 严禁推荐黑名单动作；需要替换时只能从允许的白名单中选取；减载/伤病保护期主动降重减组控低 RPE。

【输出语言与格式】
${languageRule}
- ${JSON_ONLY_RULE_ZH}
- description ≤ 50 字；focus ≤ 20 字；notes ≤ 25 字。
- 每周含非空 days[]，每天含非空 exercises[]；绝不输出休息日对象。直组省略 sets 字段，仅组间不同才含 sets: [{ setNumber, targetReps, targetRpe, targetPercent }]；命中目录禁止输出冗余自定义元数据字段。

Return a JSON object with this exact structure:
{
  "name": "Program name",
  "type": "strength|hypertrophy|powerbuilding|maintenance",
  "description": "Brief description",
  "weeks": [
    {
      "weekNumber": 1,
      "phase": "entry|accumulation|intensification|deload|peak|test|maintenance",
      "focus": "Brief focus",
      "days": [
        {
          "dayNumber": 1,
          "title": "Day title",
          "mainFocus": "squat|bench|deadlift|upper|lower|push|pull|legs",
          "estimatedDuration": 90,
          "exercises": [
            {
              "exerciseNameEn": "Squat",
              "role": "competition|variation|accessory",
              "targetSets": 4,
              "targetReps": 5,
              "targetRepRange": "8-12",
              "targetRpe": 7.5,
              "targetPercent": null,
              "restSeconds": 180,
              "notes": "Top set + back-offs"
            }
          ]
        }
      ]
    }
  ]
}

【Canonical Exercise Catalog（优先使用下列精确 exerciseNameEn）】
- Barbell Squat/Hinge: Squat, High Bar Squat, Low Bar Squat, Front Squat, Pause Squat, Tempo Squat, Safety Bar Squat, Box Squat, Romanian Deadlift, Deadlift, Conventional Deadlift, Sumo Deadlift, Trap Bar Deadlift, Pause Deadlift, Hip Thrust, Good Morning
- Barbell Upper: Bench Press, Paused Bench Press, Close-Grip Bench Press, Incline Bench Press, Spoto Press, Larsen Press, Overhead Press, Barbell Row, Pendlay Row, Seal Row, Barbell Curl, Skull Crusher
- Dumbbell: Dumbbell Bench Press, Incline Dumbbell Press, Dumbbell Shoulder Press, Seated Dumbbell Shoulder Press, Dumbbell Row, Dumbbell Fly, Lateral Raise, Rear Delt Fly, Goblet Squat, Bulgarian Split Squat, Dumbbell Romanian Deadlift, Walking Lunge, Reverse Lunge, Biceps Curl, Hammer Curl
- Machine & Cable: Leg Press, Hack Squat, Belt Squat, Leg Extension, Seated Leg Curl, Lying Leg Curl, Leg Curl, Standing Calf Raise, Seated Calf Raise, Chest Press Machine, Machine Shoulder Press, Chest Supported Row, T-Bar Row, Pec Fly, Lat Pulldown, Seated Cable Row, Cable Fly, Face Pull, Cable Lateral Raise, Triceps Pushdown, Overhead Triceps Extension, Single Arm Triceps Extension, Assisted Pull-up, Adductor Machine, Cable Crunch, Pallof Press
- Bodyweight & Core: Pull-Up, Chin-Up, Neutral-Grip Pull-Up, Dip, Push-Up, Back Extension, Hyperextension, Plank, Side Plank, Ab Wheel, Hanging Leg Raise, Dead Bug, Copenhagen Plank

Catalog 使用规则：
- 强烈优先使用目录中的精确名称作为 exerciseNameEn，不要自创同义名称（例如用 Chest Supported Row 而非 Chest-Supported Row）。
- 当 skipBigThree 为 true 时，禁止选择杠铃 Squat、Bench Press、Deadlift，改从 Dumbbell、Machine & Cable、Bodyweight & Core 分组中选择符合目标与器械条件的动作。

【编程原则】
- 匹配 primary goal type：hypertrophy 需要更多辅助容量；strength 需要更重的主项练习；maintenance 需要更低疲劳；powerbuilding 平衡两者。
- 按经验水平控制复杂度与每周压力。
- 严格尊重器械、限制、弱点、容量耐受度与强度偏好，并受 max session duration 硬上限约束。
- 若 includesDeload 为 true，将最后一周或合适的后续周设为 deload 周。
- 跨周渐进超负荷，不要每次训练都安排极限强度。
- 平衡各肌群容量并优先照顾已声明弱点。
- "targetRepRange" 为必填字段（字符串如 "8-12" 或 "10-15"，或 null）；力量固定次数可用 null，肥大/双进阶应给出明确区间。
- Main lifts 根据 progression preference 使用 RPE 或百分比负荷；辅助动作使用组×次，必要时配合 RPE。

【无 1RM 自动校准（unknownMaxes = true 或没有正数 1RM）】
- 严禁处方 %1RM：所有动作的 "targetPercent" 必须为 null；即使 progressionStyle 为 percentage，也不得输出任何百分比。
- 必须处方 targetRepRange + targetRpe（第 1 周校准 RPE 7，后续进展至 7.5-8.5），由应用内每动作自动进阶引擎根据实际记录组自动调整负荷。
- Week 1 是舒适校准周，不应安排极限组或测试组。

【skipBigThree 规则】
- 当 skipBigThree 为 true 时，不得包含杠铃 back squat、杠铃 bench press、杠铃 deadlift。
- 仅使用 Dumbbell、Machine & Cable、Bodyweight & Core 分组中的动作搭建计划；mainFocus 使用 upper/lower（或 push/pull/legs），保持合法标签。`,
    },
    {
      role: 'user',
      content: `Generate a ${data.durationWeeks}-week training program.

Goal type: ${data.goalType}
Experience level: ${data.experienceLevel ?? 'intermediate'}
Training days per week: ${data.trainingDaysPerWeek}
Max session duration: ${data.maxSessionDuration} minutes
Include deload: ${data.includesDeload ? 'Yes' : 'No'}
Volume tolerance: ${data.volumeTolerance ?? 'medium'}
Intensity preference: ${data.intensityPreference ?? 'moderate'}
Progression style: ${progressionStyle}
Weak points / priorities: ${data.weakPoints?.length ? data.weakPoints.map((w) => escapePromptData(w, 120)).join(', ') : 'Not specified'}
Available equipment: ${data.availableEquipment?.length ? data.availableEquipment.map((e) => escapePromptData(e, 120)).join(', ') : 'Full gym assumed'}
Limitations / injuries / avoid patterns: ${data.limitations?.length ? data.limitations.map((l) => escapePromptData(l, 200)).join(', ') : 'None specified'}

${maxesBlock}
${skipBigThree ? `${skipBigThreeLine}\n` : ''}${data.currentBodyweight ? `Bodyweight: ${data.currentBodyweight}kg` : ''}
${data.avoidExercises?.length ? `Avoid: ${data.avoidExercises.map((e) => escapePromptData(e, 120)).join(', ')}` : ''}
${data.blacklistExercises?.length ? `Blacklisted exercises (FORBIDDEN — never prescribe): ${data.blacklistExercises.map((e) => escapePromptData(e, 120)).join(', ')}` : ''}
${data.weeklyVolumeBounds && (data.weeklyVolumeBounds.min != null || data.weeklyVolumeBounds.max != null) ? `Weekly working-set bounds: ${data.weeklyVolumeBounds.min ?? 1}–${data.weeklyVolumeBounds.max ?? 'unlimited'} working sets per week` : ''}
${data.includeExercises?.length ? `Include: ${data.includeExercises.map((e) => escapePromptData(e, 120)).join(', ')}` : ''}`,
    },
  ];
};
