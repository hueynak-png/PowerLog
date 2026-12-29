import { describe, expect, it } from '@jest/globals';

import {
  normalizeDailyStrengthAnalysis,
  normalizeWeeklyReview,
  stripAccidentalMarkdown,
  type NormalizedDailyAnalysisLegacy,
  type NormalizedDailyAnalysisV2,
  type NormalizedWeeklyReview,
} from './aiReportNormalizer';

/* -------------------------------------------------------------------------- */
/*                                  测试辅助                                   */
/* -------------------------------------------------------------------------- */

const asDailyV2 = (raw: unknown): NormalizedDailyAnalysisV2 => {
  const result = normalizeDailyStrengthAnalysis(raw);
  if (!result || result.schemaVersion !== 2) {
    throw new Error('Expected daily analysis with schemaVersion 2');
  }
  return result;
};

const asDailyV1 = (raw: unknown): NormalizedDailyAnalysisLegacy => {
  const result = normalizeDailyStrengthAnalysis(raw);
  if (!result || result.schemaVersion !== 1) {
    throw new Error('Expected daily analysis with schemaVersion 1');
  }
  return result;
};

const asWeekly = (raw: unknown): NormalizedWeeklyReview => {
  const result = normalizeWeeklyReview(raw);
  if (!result) {
    throw new Error('Expected weekly review result');
  }
  return result;
};

/* -------------------------------------------------------------------------- */
/*                             stripAccidentalMarkdown                         */
/* -------------------------------------------------------------------------- */

describe('stripAccidentalMarkdown', () => {
  it('去除 ```json 围栏并保留内部 JSON 文本', () => {
    const raw = '```json\n{"a":1}\n```';
    expect(stripAccidentalMarkdown(raw)).toBe('{"a":1}');
  });

  it('去除 **加粗** 与 __加粗__ 标记', () => {
    expect(stripAccidentalMarkdown('**加粗**')).toBe('加粗');
    expect(stripAccidentalMarkdown('__加粗__')).toBe('加粗');
    expect(stripAccidentalMarkdown('前**中**后')).toBe('前中后');
    expect(stripAccidentalMarkdown('前__中__后')).toBe('前中后');
  });

  it('去除行首标题符号', () => {
    expect(stripAccidentalMarkdown('## 标题')).toBe('标题');
    expect(stripAccidentalMarkdown('# 标题\n正文')).toBe('标题\n正文');
    expect(stripAccidentalMarkdown('正文\n### 小标题')).toBe('正文\n小标题');
  });

  it('非字符串输入返回空字符串', () => {
    expect(stripAccidentalMarkdown(null)).toBe('');
    expect(stripAccidentalMarkdown(undefined)).toBe('');
    expect(stripAccidentalMarkdown(123)).toBe('');
    expect(stripAccidentalMarkdown({})).toBe('');
    expect(stripAccidentalMarkdown([])).toBe('');
    expect(stripAccidentalMarkdown(true)).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/*                          normalizeDailyStrengthAnalysis                     */
/* -------------------------------------------------------------------------- */

describe('normalizeDailyStrengthAnalysis', () => {
  const dailyV2Fixture = {
    schemaVersion: 2,
    verdict: '整体完成度高，训练刺激充足。',
    readinessTag: 'on_track',
    scores: { execution: 9, stimulus: 8, safetyAndFatigue: 8 },
    liftHighlights: [
      { lift: '深蹲', note: '动作稳定，进步明显' },
      { lift: '卧推', note: '保持原有节奏' },
    ],
    trainingQuality: '动作质量良好，节奏稳定。',
    fatigueAndRisk: '疲劳可控，暂无伤病风险。',
    nextSessionAdjustments: [
      {
        exercise: '卧推',
        action: 'increase',
        prescription: '加重 2.5kg',
        reason: '完成度好',
      },
      {
        exercise: '硬拉',
        action: 'hold',
        prescription: '维持重量',
        reason: '下背略疲劳',
      },
    ],
    nextFocus: '保持渐进超负荷节奏。',
  };

  describe('正常 v2 输入', () => {
    it('v2 对象 → 返回 schemaVersion 2 并保留全部字段', () => {
      const result = asDailyV2(dailyV2Fixture);

      expect(result.schemaVersion).toBe(2);
      expect(result.verdict).toBe(dailyV2Fixture.verdict);
      expect(result.readinessTag).toBe('on_track');
      expect(result.scores).toEqual({ execution: 9, stimulus: 8, safetyAndFatigue: 8 });
      expect(result.liftHighlights).toEqual(dailyV2Fixture.liftHighlights);
      expect(result.trainingQuality).toBe(dailyV2Fixture.trainingQuality);
      expect(result.fatigueAndRisk).toBe(dailyV2Fixture.fatigueAndRisk);
      expect(result.nextSessionAdjustments).toEqual(dailyV2Fixture.nextSessionAdjustments);
      expect(result.nextFocus).toBe(dailyV2Fixture.nextFocus);
    });

    it('v2 JSON 字符串 → 返回 schemaVersion 2，结果与对象输入一致', () => {
      const result = asDailyV2(JSON.stringify(dailyV2Fixture));

      expect(result.schemaVersion).toBe(2);
      expect(result).toEqual(dailyV2Fixture);
    });

    it('被 ```json 围栏包裹的 v2 JSON 字符串也能解析', () => {
      const fenced = '```json\n' + JSON.stringify(dailyV2Fixture) + '\n```';
      const result = asDailyV2(fenced);

      expect(result.schemaVersion).toBe(2);
      expect(result.verdict).toBe(dailyV2Fixture.verdict);
      expect(result.nextFocus).toBe(dailyV2Fixture.nextFocus);
    });
  });

  describe('评分钳制', () => {
    it('85 自动缩放为 9，0 钳为 1，12 缩放为 1', () => {
      const result = asDailyV2({
        schemaVersion: 2,
        scores: { execution: 85, stimulus: 0, safetyAndFatigue: 12 },
      });

      expect(result.scores.execution).toBe(9);
      expect(result.scores.stimulus).toBe(1);
      expect(result.scores.safetyAndFatigue).toBe(1);
    });

    it('80 缩放为 8，缺失评分默认 7', () => {
      const result = asDailyV2({
        schemaVersion: 2,
        scores: { execution: 80 },
      });

      expect(result.scores.execution).toBe(8);
      expect(result.scores.stimulus).toBe(7);
      expect(result.scores.safetyAndFatigue).toBe(7);
    });

    it('scores 整体缺失时全部默认 7', () => {
      const result = asDailyV2({ schemaVersion: 2, verdict: '无评分' });

      expect(result.scores).toEqual({
        execution: 7,
        stimulus: 7,
        safetyAndFatigue: 7,
      });
    });
  });

  describe('枚举回退与 Markdown 清洗', () => {
    it('非法 readinessTag / action 回退，并清洗文本中的 ** 等标记', () => {
      const result = asDailyV2({
        ...dailyV2Fixture,
        verdict: '**整体**完成度高',
        trainingQuality: '## 质量稳定',
        fatigueAndRisk: '__疲劳可控__',
        nextFocus: '保持**节奏**',
        readinessTag: 'unknown_tag',
        liftHighlights: [{ lift: '**深蹲**', note: '__稳定__' }],
        nextSessionAdjustments: [
          {
            exercise: '**卧推**',
            action: 'jump',
            prescription: '**加重 2.5kg**',
            reason: '__完成度好__',
          },
        ],
      });

      expect(result.readinessTag).toBe('on_track');
      expect(result.verdict).toBe('整体完成度高');
      expect(result.trainingQuality).toBe('质量稳定');
      expect(result.fatigueAndRisk).toBe('疲劳可控');
      expect(result.nextFocus).toBe('保持节奏');
      expect(result.liftHighlights).toEqual([{ lift: '深蹲', note: '稳定' }]);
      expect(result.nextSessionAdjustments).toEqual([
        {
          exercise: '卧推',
          action: 'hold',
          prescription: '加重 2.5kg',
          reason: '完成度好',
        },
      ]);
    });

    it('合法的 readinessTag 与 action 保持不变', () => {
      const result = asDailyV2({
        schemaVersion: 2,
        readinessTag: 'deload_executed',
        nextSessionAdjustments: [
          { exercise: '深蹲', action: 'reduce', prescription: '-20%', reason: '疲劳' },
        ],
      });

      expect(result.readinessTag).toBe('deload_executed');
      expect(result.nextSessionAdjustments[0].action).toBe('reduce');
    });
  });

  describe('v1 旧缓存兼容', () => {
    const dailyV1Fixture = {
      oneLineConclusion: '完成度不错，刺激到位。',
      completionAnalysis: '完成了主要动作。',
      stimulusAnalysis: '刺激充足。',
      intensityAnalysis: '强度合理。',
      fatigueAndRiskAnalysis: '疲劳可控。',
      goalMatchAnalysis: '符合当前目标。',
      nextSessionAdjustments: [
        { exercise: '深蹲', recommendation: '维持', reason: '状态稳定' },
      ],
      scores: {
        completion: 8,
        stimulusEffectiveness: 7,
        intensityRationality: 8,
        fatigueControl: 7,
        exerciseStructure: 8,
      },
      structuredSummary: {
        identifiedGoal: '增肌',
        effectiveSets: 14,
        mainStimulus: ['**胸**', '三头'],
        keyRisks: ['睡眠不足'],
        nextFocus: '**保持**节奏',
        libraryNote: '动作库备注',
      },
    };

    it('完整 v1 对象 → 返回 schemaVersion 1 并保留字段', () => {
      const result = asDailyV1(dailyV1Fixture);

      expect(result.schemaVersion).toBe(1);
      expect(result.oneLineConclusion).toBe('完成度不错，刺激到位。');
      expect(result.completionAnalysis).toBe('完成了主要动作。');
      expect(result.nextSessionAdjustments).toEqual([
        { exercise: '深蹲', recommendation: '维持', reason: '状态稳定' },
      ]);
      expect(result.scores).toEqual(dailyV1Fixture.scores);
      expect(result.structuredSummary).toEqual({
        identifiedGoal: '增肌',
        effectiveSets: 14,
        mainStimulus: ['胸', '三头'],
        keyRisks: ['睡眠不足'],
        nextFocus: '保持节奏',
        libraryNote: '动作库备注',
      });
    });

    it('残缺 v1 JSON（缺 structuredSummary）→ 返回 schemaVersion 1 且不抛错', () => {
      const raw = JSON.stringify({
        oneLineConclusion: '**完成**情况良好',
        completionAnalysis: '主要动作完成。',
        scores: { completion: 9 },
        nextSessionAdjustments: [
          { exercise: '硬拉', recommendation: '减量', reason: '疲劳' },
        ],
      });

      const result = asDailyV1(raw);

      expect(result.schemaVersion).toBe(1);
      expect(result.oneLineConclusion).toBe('完成情况良好');
      expect(result.scores.completion).toBe(9);
      expect(result.scores.stimulusEffectiveness).toBe(7);
      expect(result.scores.intensityRationality).toBe(7);
      expect(result.scores.fatigueControl).toBe(7);
      expect(result.scores.exerciseStructure).toBe(7);
      expect(result.structuredSummary).toEqual({
        identifiedGoal: '',
        effectiveSets: 0,
        mainStimulus: [],
        keyRisks: [],
        nextFocus: '',
        libraryNote: '',
      });
    });

    it('残缺 v1 JSON（缺 nextSessionAdjustments）→ 返回 schemaVersion 1 且不抛错', () => {
      const raw = JSON.stringify({
        oneLineConclusion: '正常完成',
        structuredSummary: {
          identifiedGoal: '减脂',
          effectiveSets: '12',
          mainStimulus: '**腿**',
        },
      });

      const result = asDailyV1(raw);

      expect(result.schemaVersion).toBe(1);
      expect(result.oneLineConclusion).toBe('正常完成');
      expect(result.nextSessionAdjustments).toEqual([]);
      expect(result.structuredSummary.identifiedGoal).toBe('减脂');
      expect(result.structuredSummary.effectiveSets).toBe(12);
      expect(result.structuredSummary.mainStimulus).toEqual(['腿']);
    });
  });

  describe('非法输入返回 null', () => {
    it('损坏的 JSON 字符串返回 null', () => {
      expect(normalizeDailyStrengthAnalysis('{not valid json')).toBeNull();
      expect(normalizeDailyStrengthAnalysis('{"verdict": ')).toBeNull();
    });

    it('空对象 / null / undefined / 数组返回 null', () => {
      expect(normalizeDailyStrengthAnalysis({})).toBeNull();
      expect(normalizeDailyStrengthAnalysis(null)).toBeNull();
      expect(normalizeDailyStrengthAnalysis(undefined)).toBeNull();
      expect(normalizeDailyStrengthAnalysis([])).toBeNull();
      expect(normalizeDailyStrengthAnalysis('[]')).toBeNull();
      expect(normalizeDailyStrengthAnalysis('')).toBeNull();
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                              normalizeWeeklyReview                         */
/* -------------------------------------------------------------------------- */

describe('normalizeWeeklyReview', () => {
  const weeklyV2Fixture = {
    schemaVersion: 2,
    weekSummary: '本周训练整体稳定，容量略有提升。',
    liftAnalysis: [
      { lift: '深蹲', assessment: '进步明显', trend: 'up' },
      { lift: '卧推', assessment: '基本持平', trend: 'stable' },
    ],
    volumeTrend: 'increasing',
    volumeAndMuscleCheck: '各主要肌群容量充足。',
    bodyCompAndNutrition: '体重稳定，蛋白摄入达标。',
    fatigueSigns: ['睡眠略差'],
    suggestions: [{ type: '训练', content: '下周可小幅增加强度。' }],
    deloadRecommendation: {
      needed: false,
      level: 'local_reduce',
      reasoning: '仅下肢局部减量即可。',
      prescription: '下周深蹲减量 20%。',
    },
    nextWeekFocus: '保持渐进超负荷节奏。',
  };

  describe('正常 v2 周报', () => {
    it('返回 schemaVersion 2 并保留新字段', () => {
      const result = asWeekly(weeklyV2Fixture);

      expect(result.schemaVersion).toBe(2);
      expect(result.weekSummary).toBe(weeklyV2Fixture.weekSummary);
      expect(result.liftAnalysis).toEqual(weeklyV2Fixture.liftAnalysis);
      expect(result.volumeTrend).toBe('increasing');
      expect(result.volumeAndMuscleCheck).toBe('各主要肌群容量充足。');
      expect(result.bodyCompAndNutrition).toBe('体重稳定，蛋白摄入达标。');
      expect(result.fatigueSigns).toEqual(['睡眠略差']);
      expect(result.suggestions).toEqual([
        { type: '训练', content: '下周可小幅增加强度。' },
      ]);
      expect(result.deloadRecommendation).toEqual({
        needed: false,
        level: 'local_reduce',
        reasoning: '仅下肢局部减量即可。',
        prescription: '下周深蹲减量 20%。',
      });
      expect(result.nextWeekFocus).toBe('保持渐进超负荷节奏。');
    });

    it('v2 JSON 字符串同样可解析', () => {
      const result = asWeekly(JSON.stringify(weeklyV2Fixture));

      expect(result.schemaVersion).toBe(2);
      expect(result.deloadRecommendation.prescription).toBe('下周深蹲减量 20%。');
    });
  });

  describe('历史 v1 周报', () => {
    const weeklyV1Fixture = {
      weekSummary: '旧版周报：整体平稳。',
      liftAnalysis: [
        { lift: '硬拉', assessment: '保持平稳', trend: 'flat' },
        { lift: '深蹲', assessment: '略有下降', trend: 'down' },
      ],
      volumeTrend: 'unknown_trend',
      suggestions: [{ type: '恢复', content: '保证睡眠。' }],
      deloadRecommendation: { needed: true, reasoning: '疲劳累积明显。' },
      nextWeekFocus: '优先恢复。',
    };

    it('无新字段、缺 fatigueSigns → 返回 schemaVersion 1 且安全回退', () => {
      const result = asWeekly(weeklyV1Fixture);

      expect(result.schemaVersion).toBe(1);
      expect(result.weekSummary).toBe('旧版周报：整体平稳。');
      expect(result.fatigueSigns).toEqual([]);
      expect(result.volumeAndMuscleCheck).toBeUndefined();
      expect(result.bodyCompAndNutrition).toBeUndefined();
      expect(result.deloadRecommendation.prescription).toBeUndefined();
      expect(result.liftAnalysis).toEqual([
        { lift: '硬拉', assessment: '保持平稳', trend: 'stable' },
        { lift: '深蹲', assessment: '略有下降', trend: 'down' },
      ]);
      expect(result.volumeTrend).toBe('stable');
      expect(result.suggestions).toEqual([{ type: '恢复', content: '保证睡眠。' }]);
    });

    it('缺 level 时按 needed 推断：needed=true → reactive_deload', () => {
      const result = asWeekly(weeklyV1Fixture);

      expect(result.deloadRecommendation.needed).toBe(true);
      expect(result.deloadRecommendation.level).toBe('reactive_deload');
      expect(result.deloadRecommendation.reasoning).toBe('疲劳累积明显。');
    });

    it('缺 level 时按 needed 推断：needed=false → none', () => {
      const result = asWeekly({
        weekSummary: '无需减量的一周。',
        deloadRecommendation: { needed: false, reasoning: '恢复良好。' },
      });

      expect(result.schemaVersion).toBe(1);
      expect(result.deloadRecommendation.needed).toBe(false);
      expect(result.deloadRecommendation.level).toBe('none');
    });

    it('v1 JSON 字符串同样可解析', () => {
      const result = asWeekly(JSON.stringify(weeklyV1Fixture));

      expect(result.schemaVersion).toBe(1);
      expect(result.fatigueSigns).toEqual([]);
      expect(result.deloadRecommendation.level).toBe('reactive_deload');
    });
  });

  describe('Markdown 清洗', () => {
    it('清洗周报文本与数组中的意外 Markdown 符号', () => {
      const result = asWeekly({
        ...weeklyV2Fixture,
        weekSummary: '## 本周总结\n**稳定**推进',
        nextWeekFocus: '__保持__渐进',
        volumeAndMuscleCheck: '**容量**充足',
        bodyCompAndNutrition: '### 营养\n蛋白达标',
        fatigueSigns: ['**睡眠**略差', { bad: true }],
        suggestions: [{ type: '**训练**', content: '## 增加强度' }],
      });

      expect(result.weekSummary).toBe('本周总结\n稳定推进');
      expect(result.nextWeekFocus).toBe('保持渐进');
      expect(result.volumeAndMuscleCheck).toBe('容量充足');
      expect(result.bodyCompAndNutrition).toBe('营养\n蛋白达标');
      expect(result.fatigueSigns).toEqual(['睡眠略差']);
      expect(result.suggestions).toEqual([{ type: '训练', content: '增加强度' }]);
    });
  });

  describe('非法输入返回 null', () => {
    it('损坏的 JSON 字符串返回 null', () => {
      expect(normalizeWeeklyReview('{broken json')).toBeNull();
      expect(normalizeWeeklyReview('{"weekSummary": ')).toBeNull();
    });

    it('空对象 / null / undefined / 数组返回 null', () => {
      expect(normalizeWeeklyReview({})).toBeNull();
      expect(normalizeWeeklyReview(null)).toBeNull();
      expect(normalizeWeeklyReview(undefined)).toBeNull();
      expect(normalizeWeeklyReview([])).toBeNull();
      expect(normalizeWeeklyReview('')).toBeNull();
    });
  });
});
