import {
  normalizeWeeklyReview,
  type NormalizedWeeklyReview,
} from './aiReportNormalizer';
import { formatStructuredNutritionContextForPrompt } from '../services/athleteCoachContextService';
import { buildNutritionCoachPrompt } from '../../backend/src/prompts/nutritionCoach';
import { formatRecentNutritionSection } from '../../backend/src/prompts/dailyStrengthAnalysis';
import type { Profile } from '../domain/types';

const weeklyBase = {
  weekSummary: '本周完成 3 次训练，主项稳步推进。',
  liftAnalysis: [{ lift: 'SSB 深蹲', assessment: '稳定推进', trend: 'up' }],
  volumeTrend: 'stable',
  suggestions: [{ type: 'nutrition', content: '优先保住蛋白与脂肪底线' }],
  deloadRecommendation: { needed: false, level: 'none', reasoning: '疲劳可控' },
  nextWeekFocus: '保持主项强度',
};

const requireReview = (raw: unknown): NormalizedWeeklyReview => {
  const result = normalizeWeeklyReview(raw);
  expect(result).not.toBeNull();
  return result as NormalizedWeeklyReview;
};

describe('normalizeWeeklyReview → nutritionCalibration', () => {
  it('合法 needed/confidence/reasoning/summaryDeltaText/proposedTargets 完整保留', () => {
    const review = requireReview({
      ...weeklyBase,
      nutritionCalibration: {
        needed: true,
        confidence: 'high',
        reasoning: '连续两周热量缺口偏大，脂肪已跌破底线。',
        summaryDeltaText: '训练日热量 +10%，脂肪目标下调 10g。',
        proposedTargets: {
          calorieTarget: 2400,
          proteinTarget: 180,
          fatTarget: 70,
          carbTarget: 260,
          trainingDayCalorieBoostPct: 0.1,
        },
      },
    });

    const calibration = review.nutritionCalibration;
    expect(calibration).toBeDefined();
    expect(calibration?.needed).toBe(true);
    expect(calibration?.confidence).toBe('high');
    expect(calibration?.reasoning).toContain('热量缺口');
    expect(calibration?.summaryDeltaText).toBe('训练日热量 +10%，脂肪目标下调 10g。');
    expect(calibration?.proposedTargets).toEqual({
      calorieTarget: 2400,
      proteinTarget: 180,
      fatTarget: 70,
      carbTarget: 260,
      trainingDayCalorieBoostPct: 0.1,
    });
  });

  it('越界数字（calorieTarget: 99999、fatTarget: 5）被安全过滤，其余合法项保留', () => {
    const review = requireReview({
      ...weeklyBase,
      nutritionCalibration: {
        needed: true,
        confidence: 'medium',
        reasoning: '模型返回了不合理的极端目标。',
        proposedTargets: {
          calorieTarget: 99999,
          proteinTarget: 180,
          fatTarget: 5,
          carbTarget: 100,
        },
      },
    });

    const targets = review.nutritionCalibration?.proposedTargets;
    expect(targets).toBeDefined();
    expect(targets?.calorieTarget).toBeUndefined();
    expect(targets?.fatTarget).toBeUndefined();
    expect(targets).toEqual({ proteinTarget: 180, carbTarget: 100 });
    expect(targets?.proteinTarget).toBe(180);
    expect(targets?.carbTarget).toBe(100);
  });

  it('空对象被省略，nutritionCalibration 不挂载到结果上', () => {
    const review = requireReview({ ...weeklyBase, nutritionCalibration: {} });

    expect(review.nutritionCalibration).toBeUndefined();
    expect('nutritionCalibration' in review).toBe(false);
  });

  it('仅有 reasoning 而无 proposedTargets 时保留校准对象且不带 proposedTargets', () => {
    const review = requireReview({
      ...weeklyBase,
      nutritionCalibration: {
        needed: true,
        confidence: 'low',
        reasoning: '缺乏足够数据，暂不下调目标。',
      },
    });

    expect(review.nutritionCalibration?.reasoning).toBe('缺乏足够数据，暂不下调目标。');
    expect(review.nutritionCalibration?.proposedTargets).toBeUndefined();
  });
});

describe('formatStructuredNutritionContextForPrompt', () => {
  const cutProfile = {
    nutritionGoal: 'cut',
    nutritionCyclingMode: 'training_rest',
    nutritionRolloverMode: 'gentle_weekly',
    trainingDayCalorieBoostPct: 0.1,
    targetWeeklyWeightRatePct: -0.5,
    estimatedTdee: 2650,
  } as unknown as Profile;

  it('90kg 减脂档案输出 +10%（而非 +0.1%）与 2650 kcal', () => {
    const text = formatStructuredNutritionContextForPrompt(cutProfile, 90);

    expect(text.startsWith('[结构化营养目标与规则]')).toBe(true);
    expect(text).toContain('当前体重 90 kg');
    expect(text).toContain('+10%');
    expect(text).not.toContain('+0.1%');
    expect(text).toContain('2650 kcal');
    expect(text).toContain('自适应估算 TDEE');
  });

  it('无档案且无体重时返回空字符串', () => {
    expect(formatStructuredNutritionContextForPrompt(null, null)).toBe('');
    expect(formatStructuredNutritionContextForPrompt(undefined)).toBe('');
    expect(formatStructuredNutritionContextForPrompt(null, 0)).toBe('');
  });
});

describe('buildNutritionCoachPrompt', () => {
  const coachInput = {
    date: '2025-03-10',
    goal: 'cut' as const,
    dayType: 'heavy' as const,
    cyclingMode: 'training_rest' as const,
    rolloverMode: 'gentle_weekly' as const,
    bodyweightKg: 90,
    todayTotals: { calories: 1800, protein: 150, carbs: 180, fat: 45 },
    todayTargets: {
      calories: 2400,
      protein: 180,
      carbs: 260,
      fat: 70,
      fatFloor: 60,
      fatSoftCap: 80,
    },
    breakdown: {
      baseAvgCalories: 2200,
      dayTypeDeltaKcal: 200,
      rolloverDeltaKcal: 0,
      priorCumulativeDeviationKcal: -120,
      guardrailsTriggered: ['fat_floor'],
    },
    weeklyBudget: {
      weeklyBudgetCalories: 15400,
      weeklyConsumedCalories: 9000,
      weeklyRemainingCalories: 6400,
    },
  };

  it('系统提示词包含严禁 1:1 惩罚性节食与脂肪底线硬规则', () => {
    const { systemPrompt } = buildNutritionCoachPrompt(coachInput);

    expect(systemPrompt).toContain('1:1 次日惩罚性断崖节食');
    expect(systemPrompt).toContain('严禁');
    expect(systemPrompt).toContain('脂肪底线');
    expect(systemPrompt).toContain('fatFloor');
    expect(systemPrompt).toContain('蛋白锁定');
  });

  it('用户提示词包含今日日型、脂肪底线与剩余宏量', () => {
    const { userPrompt } = buildNutritionCoachPrompt(coachInput);

    expect(userPrompt).toContain('今日日型：大重量训练日（heavy）');
    expect(userPrompt).toContain('脂肪护栏：脂肪底线 fatFloor 60 g');
    expect(userPrompt).toContain('脂肪软上限 fatSoftCap 80 g');
    expect(userPrompt).toContain('今日剩余：热量 +600 kcal');
    expect(userPrompt).toContain('蛋白 +30 g');
    expect(userPrompt).toContain('碳水 +80 g');
    expect(userPrompt).toContain('脂肪 +25 g');
    expect(userPrompt).toContain('当前低于脂肪底线');
    expect(userPrompt).toContain('护栏触发');
  });
});

describe('formatRecentNutritionSection', () => {
  it('存在有效近期营养数据时输出 [近期营养与能量状态] 区块', () => {
    const section = formatRecentNutritionSection({
      todayDayType: '训练日（heavy）',
      todayCalories: 2100,
      todayCalorieTarget: 2400,
      todayProtein: 160,
      todayProteinTarget: 180,
      todayCarbs: 220,
      todayCarbTarget: 260,
      todayFat: 45,
      todayFatTarget: 70,
      todayFatFloor: 55,
      avg3dCalorieDelta: -220,
      lowFatDaysLast3: 2,
      recentTags: ['外食', '饮酒'],
    });

    expect(section.startsWith('[近期营养与能量状态]')).toBe(true);
    expect(section).toContain('- 今日日型：训练日（heavy）');
    expect(section).toContain('热量：摄入 2100 kcal');
    expect(section).toContain('目标 2400 kcal');
    expect(section).toContain('蛋白：摄入 160g');
    expect(section).toContain('碳水：摄入 220g');
    expect(section).toContain('脂肪：摄入 45g');
    expect(section).toContain('生理底线 55g');
    expect(section).toContain('低于底线');
    expect(section).toContain('近 3 日均热量偏差：-220 kcal/日');
    expect(section).toContain('近 3 日脂肪低于底线天数：2 天');
    expect(section).toContain('外食/饮酒标签：外食、饮酒');
  });

  it('脂肪高于底线时标记“高于底线”', () => {
    const section = formatRecentNutritionSection({
      todayFat: 65,
      todayFatFloor: 55,
    });

    expect(section).toContain('生理底线 55g');
    expect(section).toContain('高于底线');
  });

  it('无数据或无效数据时返回空字符串', () => {
    expect(formatRecentNutritionSection(undefined)).toBe('');
    expect(formatRecentNutritionSection({})).toBe('');
    expect(formatRecentNutritionSection({ recentTags: ['   ', ''] })).toBe('');
  });
});
