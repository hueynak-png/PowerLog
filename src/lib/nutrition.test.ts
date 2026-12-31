import { describe, expect, it } from '@jest/globals';

import {
  applyAiMealParseResult,
  applyFoodItemMacroEdit,
  buildNutritionNotesForAI,
  calculateFoodTotals,
  calculateProteinPerKg,
  clampFoodQuantity,
  computeNutritionInsights,
  createCustomFoodLogItem,
  extractRecentFoods,
  foodItemToLogItem,
  getStatusTagLabel,
  gramAmountFromQuantity,
  normalizeStatusTag,
  normalizeStatusTags,
  parseAiMealItems,
  parseAiTagsSafely,
  parseServingBaseUnit,
  quantityFromGramAmount,
  resolveNutritionTargets,
  summarizeNutritionPeriod,
  toggleStatusTag,
} from './nutrition';
import {
  FOOD_CATEGORIES,
  commonFoods,
  getFoodById,
  getFoodStep,
  searchFoods,
} from '../data/foodDatabase';
import type { FoodItem } from '../data/foodDatabase';
import type { NutritionEntry, NutritionFoodLogItem } from '../domain/types';

/* -------------------------------------------------------------------------- */
/* Test helpers                                                               */
/* -------------------------------------------------------------------------- */

const foodById = (foodId: string): FoodItem => {
  const food = getFoodById(foodId);
  if (!food) throw new Error(`测试数据缺少食物: ${foodId}`);
  return food;
};

const logItem = (foodId: string, quantity = 1): NutritionFoodLogItem =>
  foodItemToLogItem(foodById(foodId), quantity);

interface EntryInput {
  date: string;
  foodItems?: NutritionFoodLogItem[];
  notes?: string;
  statusTags?: string[];
  totalCalories?: number;
  totalProtein?: number;
}

const makeEntry = (input: EntryInput): NutritionEntry =>
  ({
    date: input.date,
    foodItems: input.foodItems ?? [],
    notes: input.notes,
    statusTags: input.statusTags ?? [],
    totalCalories: input.totalCalories,
    totalProtein: input.totalProtein,
  }) as unknown as NutritionEntry;

const toDateString = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

const shiftDate = (dateStr: string, days: number): string => {
  const parts = dateStr.split('-');
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  date.setDate(date.getDate() + days);
  return toDateString(date);
};

/* -------------------------------------------------------------------------- */
/* 1. foodDatabase                                                            */
/* -------------------------------------------------------------------------- */

describe('foodDatabase', () => {
  it('commonFoods 至少包含 40 项食物且字段完整', () => {
    expect(commonFoods.length).toBeGreaterThanOrEqual(40);

    for (const food of commonFoods) {
      expect(food.id.length).toBeGreaterThan(0);
      expect(food.nameEn.length).toBeGreaterThan(0);
      expect(food.nameZh.length).toBeGreaterThan(0);
      expect(FOOD_CATEGORIES).toContain(food.category);
      expect(food.serving.length).toBeGreaterThan(0);
      expect(food.calories).toBeGreaterThanOrEqual(0);
      expect(food.protein).toBeGreaterThanOrEqual(0);
      expect(food.carbs).toBeGreaterThanOrEqual(0);
      expect(food.fat).toBeGreaterThanOrEqual(0);
    }
  });

  it('commonFoods 的 id 唯一', () => {
    const ids = commonFoods.map((food) => food.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('getFoodStep 对鸡蛋返回 1、对鸡胸肉返回 0.5', () => {
    expect(getFoodStep('egg')).toBe(1);
    expect(getFoodStep('chicken-breast')).toBe(0.5);
  });

  it('getFoodStep 对未知或缺失 foodId 回退到 0.5', () => {
    expect(getFoodStep('does-not-exist')).toBe(0.5);
    expect(getFoodStep('')).toBe(0.5);
    expect(getFoodStep(undefined)).toBe(0.5);
  });

  it('searchFoods 支持中文关键词', () => {
    const results = searchFoods('鸡');
    const ids = results.map((food) => food.id);
    expect(ids).toEqual(expect.arrayContaining(['egg', 'chicken-breast', 'chicken-thigh']));
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(results.every((food) => food.nameZh.includes('鸡'))).toBe(true);
  });

  it('searchFoods 支持中文关键词并忽略首尾空白', () => {
    const results = searchFoods('  鸡蛋  ');
    expect(results.map((food) => food.id)).toContain('egg');
    expect(results.every((food) => food.nameZh.includes('鸡蛋'))).toBe(true);
  });

  it('searchFoods 支持英文关键词且大小写不敏感', () => {
    const lower = searchFoods('chicken');
    const upper = searchFoods('CHICKEN');
    expect(lower.map((food) => food.id)).toEqual(
      expect.arrayContaining(['chicken-breast', 'chicken-thigh']),
    );
    expect(upper.map((food) => food.id)).toEqual(lower.map((food) => food.id));
  });

  it('searchFoods 支持按 category 分类筛选', () => {
    const protein = searchFoods('', 'Protein');
    expect(protein.length).toBeGreaterThan(0);
    expect(protein.every((food) => food.category === 'Protein')).toBe(true);
    expect(protein.map((food) => food.id)).toContain('egg');

    const supplements = searchFoods('', 'Supplements');
    expect(supplements.length).toBeGreaterThan(0);
    expect(supplements.every((food) => food.category === 'Supplements')).toBe(true);
  });

  it('searchFoods 在分类筛选下继续按关键词过滤', () => {
    const dairy = searchFoods('牛奶', 'Dairy');
    expect(dairy.map((food) => food.id)).toEqual(
      expect.arrayContaining(['milk-whole', 'milk-skim']),
    );
    expect(dairy.every((food) => food.category === 'Dairy')).toBe(true);

    expect(searchFoods('鸡蛋', 'Dairy')).toEqual([]);
  });

  it('searchFoods 的空查询与 All 分类返回完整食物库', () => {
    expect(searchFoods('').length).toBe(commonFoods.length);
    expect(searchFoods('', 'All').length).toBe(commonFoods.length);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Status tags                                                             */
/* -------------------------------------------------------------------------- */

describe('营养状态标签', () => {
  describe('normalizeStatusTag', () => {
    it('兼容历史中文标签', () => {
      expect(normalizeStatusTag('偏少')).toBe('low');
      expect(normalizeStatusTag('正常')).toBe('normal');
      expect(normalizeStatusTag('偏多')).toBe('high');
      expect(normalizeStatusTag('高蛋白')).toBe('high_protein');
      expect(normalizeStatusTag('外食多')).toBe('dining_out');
      expect(normalizeStatusTag('饮酒')).toBe('alcohol');
      expect(normalizeStatusTag('不规律')).toBe('irregular');
    });

    it('兼容英文标签且大小写不敏感', () => {
      expect(normalizeStatusTag('Low Intake')).toBe('low');
      expect(normalizeStatusTag('low intake')).toBe('low');
      expect(normalizeStatusTag('LOW INTAKE')).toBe('low');
      expect(normalizeStatusTag('On Track')).toBe('normal');
      expect(normalizeStatusTag('Surplus')).toBe('high');
      expect(normalizeStatusTag('High Protein')).toBe('high_protein');
      expect(normalizeStatusTag('Dining Out')).toBe('dining_out');
      expect(normalizeStatusTag('Alcohol')).toBe('alcohol');
      expect(normalizeStatusTag('Irregular')).toBe('irregular');
    });

    it('保留规范 id 并去除首尾空白', () => {
      expect(normalizeStatusTag('high_protein')).toBe('high_protein');
      expect(normalizeStatusTag('  low  ')).toBe('low');
      expect(normalizeStatusTag(' 高蛋白 ')).toBe('high_protein');
    });

    it('空字符串返回空字符串，未知标签原样返回', () => {
      expect(normalizeStatusTag('')).toBe('');
      expect(normalizeStatusTag('   ')).toBe('');
      expect(normalizeStatusTag('自定义标签')).toBe('自定义标签');
    });
  });

  describe('normalizeStatusTags', () => {
    it('去重并规范化中英文混用标签', () => {
      expect(normalizeStatusTags(['high_protein', '高蛋白', 'High Protein', '饮酒'])).toEqual([
        'high_protein',
        'alcohol',
      ]);
    });

    it('忽略空标签与纯空白标签', () => {
      expect(normalizeStatusTags(['', '   ', 'low'])).toEqual(['low']);
    });

    it('多个 intake 标签只保留最后一个', () => {
      expect(normalizeStatusTags(['low', 'high'])).toEqual(['high']);
      expect(normalizeStatusTags(['low', '偏多'])).toEqual(['high']);
      expect(normalizeStatusTags(['low', 'normal', 'high'])).toEqual(['high']);
      expect(normalizeStatusTags(['low', 'low', 'high', 'high'])).toEqual(['high']);
      expect(
        normalizeStatusTags(['high_protein', 'low', 'normal', 'alcohol']),
      ).toEqual(['high_protein', 'normal', 'alcohol']);
    });

    it('没有 intake 标签时保留 context 多选与原始顺序', () => {
      expect(normalizeStatusTags(['alcohol', '外食多', '高蛋白'])).toEqual([
        'alcohol',
        'dining_out',
        'high_protein',
      ]);
    });

    it('空数组返回空数组', () => {
      expect(normalizeStatusTags([])).toEqual([]);
    });
  });

  describe('toggleStatusTag', () => {
    it('intake 组互斥：选 high 会自动替换 low', () => {
      expect(toggleStatusTag(['low'], 'high')).toEqual(['high']);
      expect(toggleStatusTag(['low', 'high_protein'], 'normal')).toEqual([
        'high_protein',
        'normal',
      ]);
    });

    it('再次点击 high 会取消该标签', () => {
      const first = toggleStatusTag(['low'], 'high');
      expect(first).toEqual(['high']);

      const second = toggleStatusTag(first, 'high');
      expect(second).toEqual([]);

      expect(toggleStatusTag(['high', 'alcohol'], 'high')).toEqual(['alcohol']);
    });

    it('intake 内部可以互相切换', () => {
      expect(toggleStatusTag(['high'], 'low')).toEqual(['low']);
      expect(toggleStatusTag(['low'], 'normal')).toEqual(['normal']);
      expect(toggleStatusTag(['normal'], 'high')).toEqual(['high']);
    });

    it('context 组支持多选且不影响 intake 标签', () => {
      const withProtein = toggleStatusTag(['low'], 'high_protein');
      expect(withProtein).toEqual(['low', 'high_protein']);

      const withDining = toggleStatusTag(withProtein, 'dining_out');
      expect(withDining).toEqual(['low', 'high_protein', 'dining_out']);

      const withAlcohol = toggleStatusTag(withDining, 'alcohol');
      expect(withAlcohol).toEqual(['low', 'high_protein', 'dining_out', 'alcohol']);

      expect(toggleStatusTag(withAlcohol, 'high_protein')).toEqual([
        'low',
        'dining_out',
        'alcohol',
      ]);
    });

    it('历史中文标签会先规范化再参与互斥', () => {
      expect(toggleStatusTag(['偏多', '高蛋白'], 'low')).toEqual(['high_protein', 'low']);
      expect(toggleStatusTag(['偏少'], 'high')).toEqual(['high']);
      expect(toggleStatusTag(['low', '偏多'], 'high')).toEqual([]);
    });

    it('保留未知标签并追加新标签', () => {
      const next = toggleStatusTag(['自定义', '偏多'], 'high_protein');
      expect(next).toEqual(['自定义', 'high', 'high_protein']);
      expect(toggleStatusTag(next, 'high_protein')).toEqual(['自定义', 'high']);
    });

    it('空数组上可直接添加 intake 或 context 标签', () => {
      expect(toggleStatusTag([], 'low')).toEqual(['low']);
      expect(toggleStatusTag([], 'alcohol')).toEqual(['alcohol']);
    });
  });

  describe('getStatusTagLabel', () => {
    it('为所有内置标签返回正确的中英文文案', () => {
      const expected: Array<[string, string, string]> = [
        ['low', '偏少', 'Low Intake'],
        ['normal', '正常', 'On Track'],
        ['high', '偏多', 'Surplus'],
        ['high_protein', '高蛋白', 'High Protein'],
        ['dining_out', '外食多', 'Dining Out'],
        ['alcohol', '饮酒', 'Alcohol'],
        ['irregular', '不规律', 'Irregular'],
      ];

      for (const [id, zh, en] of expected) {
        expect(getStatusTagLabel(id, true)).toBe(zh);
        expect(getStatusTagLabel(id, false)).toBe(en);
      }
    });

    it('接受中文与英文输入并规范化为对应语言文案', () => {
      expect(getStatusTagLabel('偏少', true)).toBe('偏少');
      expect(getStatusTagLabel('偏少', false)).toBe('Low Intake');
      expect(getStatusTagLabel('High Protein', true)).toBe('高蛋白');
      expect(getStatusTagLabel('high protein', false)).toBe('High Protein');
    });

    it('未知标签与空标签原样返回', () => {
      expect(getStatusTagLabel('unknown-tag', true)).toBe('unknown-tag');
      expect(getStatusTagLabel('unknown-tag', false)).toBe('unknown-tag');
      expect(getStatusTagLabel('', true)).toBe('');
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Macro & food calculations                                               */
/* -------------------------------------------------------------------------- */

describe('计算宏量与食物条目', () => {
  describe('calculateFoodTotals', () => {
    it('按 quantity 计算并四舍五入', () => {
      const totals = calculateFoodTotals([logItem('chicken-breast', 1.5)]);
      expect(totals.calories).toBe(248); // 165 * 1.5 = 247.5 -> 248
      expect(totals.protein).toBe(47); // 31 * 1.5 = 46.5 -> 47
      expect(totals.carbs).toBe(0);
      expect(totals.fat).toBe(5); // 3.6 * 1.5 = 5.4 -> 5
    });

    it('累加多个食物条目', () => {
      const totals = calculateFoodTotals([
        logItem('egg', 2), // 144 kcal / 12.6 / 0.8 / 9.6
        logItem('rice-white', 1), // 195 kcal / 4 / 43 / 0.4
      ]);
      expect(totals.calories).toBe(339);
      expect(totals.protein).toBe(17);
      expect(totals.carbs).toBe(44);
      expect(totals.fat).toBe(10);
    });

    it('小数部分不足 0.5 时向下舍去', () => {
      const item: NutritionFoodLogItem = {
        ...logItem('egg'),
        unitCalories: 100.4,
        unitProtein: 10.4,
        unitCarbs: 1.4,
        unitFat: 2.4,
        quantity: 1,
      };
      expect(calculateFoodTotals([item])).toEqual({
        calories: 100,
        protein: 10,
        carbs: 1,
        fat: 2,
      });
    });

    it('空数组返回全 0', () => {
      expect(calculateFoodTotals([])).toEqual({
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
      });
    });

    it('忽略非法数量与非法单位值（负数归零）', () => {
      const totals = calculateFoodTotals([
        { ...logItem('egg'), quantity: -3 },
        { ...logItem('egg'), quantity: Number.NaN },
        { ...logItem('egg'), unitCalories: Number.POSITIVE_INFINITY, unitProtein: -10 },
      ]);
      expect(totals.calories).toBe(0);
      expect(totals.protein).toBe(0);
      expect(totals.carbs).toBe(0);
      expect(totals.fat).toBe(5);
    });
  });

  describe('foodItemToLogItem', () => {
    it('默认 quantity 为 1 且完整映射 foodDatabase 字段', () => {
      const item = foodItemToLogItem(foodById('egg'));
      expect(item).toEqual({
        id: 'egg',
        foodId: 'egg',
        nameEn: 'Egg (1 large)',
        nameZh: '鸡蛋',
        serving: '1个',
        unitCalories: 72,
        unitProtein: 6.3,
        unitCarbs: 0.4,
        unitFat: 4.8,
        quantity: 1,
      });
    });

    it('支持自定义 quantity 且保留来源 foodId', () => {
      const item = foodItemToLogItem(foodById('chicken-breast'), 1.5);
      expect(item.foodId).toBe('chicken-breast');
      expect(item.id).toBe('chicken-breast');
      expect(item.unitCalories).toBe(165);
      expect(item.unitProtein).toBe(31);
      expect(item.quantity).toBe(1.5);
    });

    it('每次转换返回新对象', () => {
      const food = foodById('egg');
      expect(foodItemToLogItem(food)).not.toBe(food);
    });
  });

  describe('createCustomFoodLogItem', () => {
    it('未填热量时按 4P + 4C + 9F 自动估算', () => {
      const item = createCustomFoodLogItem({
        name: '自制鸡胸沙拉',
        protein: 30,
        carbs: 20,
        fat: 10,
      });
      expect(item.unitCalories).toBe(30 * 4 + 20 * 4 + 10 * 9); // 290
      expect(item.unitProtein).toBe(30);
      expect(item.unitCarbs).toBe(20);
      expect(item.unitFat).toBe(10);
      expect(item.quantity).toBe(1);
      expect(item.serving).toBe('1份');
      expect(item.nameZh).toBe('自制鸡胸沙拉');
      expect(item.nameEn).toBe('自制鸡胸沙拉');
      expect(item.isCustom).toBe(true);
      expect(item.id.startsWith('custom-')).toBe(true);
    });

    it('估算热量四舍五入到整数', () => {
      const item = createCustomFoodLogItem({
        name: '混合餐',
        protein: 10.3,
        carbs: 5.1,
        fat: 3.7,
      });
      // 41.2 + 20.4 + 33.3 = 94.9 -> 95
      expect(item.unitCalories).toBe(95);
    });

    it('填入热量时优先使用自定义值', () => {
      const item = createCustomFoodLogItem({
        name: '蛋白棒',
        protein: 20,
        carbs: 22,
        fat: 6,
        calories: 210,
      });
      expect(item.unitCalories).toBe(210);
    });

    it('热量为 0 或负数时回退到宏量估算', () => {
      const zero = createCustomFoodLogItem({
        name: '零热量',
        protein: 10,
        carbs: 10,
        fat: 10,
        calories: 0,
      });
      expect(zero.unitCalories).toBe(10 * 4 + 10 * 4 + 10 * 9); // 170

      const negative = createCustomFoodLogItem({
        name: '负热量',
        protein: 10,
        carbs: 10,
        fat: 10,
        calories: -120,
      });
      expect(negative.unitCalories).toBe(170);
    });

    it('清理名称、空白份量与负数宏量，数量缺省为 1', () => {
      const item = createCustomFoodLogItem({
        name: '  加餐  ',
        serving: '   ',
        protein: -5,
        carbs: 12,
        fat: 3,
        quantity: 0,
      });
      expect(item.nameZh).toBe('加餐');
      expect(item.nameEn).toBe('加餐');
      expect(item.serving).toBe('1份');
      expect(item.unitProtein).toBe(0);
      expect(item.unitCarbs).toBe(12);
      expect(item.unitFat).toBe(3);
      expect(item.unitCalories).toBe(12 * 4 + 3 * 9); // 75
      expect(item.quantity).toBe(1);
    });

    it('保留自定义份量与数量', () => {
      const item = createCustomFoodLogItem({
        name: '燕麦碗',
        serving: '1碗',
        protein: 15,
        carbs: 60,
        fat: 8,
        calories: 372,
        quantity: 2,
      });
      expect(item.serving).toBe('1碗');
      expect(item.quantity).toBe(2);
      expect(item.unitCalories).toBe(372);
    });

    it('每次生成唯一 id 且不带 foodId', () => {
      const a = createCustomFoodLogItem({ name: '同一食物', protein: 1, carbs: 1, fat: 1 });
      const b = createCustomFoodLogItem({ name: '同一食物', protein: 1, carbs: 1, fat: 1 });
      expect(a.id).not.toBe(b.id);
      expect(a.foodId).toBeUndefined();
    });
  });

  describe('clampFoodQuantity', () => {
    it('默认钳制到 [0.5, 20]', () => {
      expect(clampFoodQuantity(0)).toBe(0.5);
      expect(clampFoodQuantity(-3)).toBe(0.5);
      expect(clampFoodQuantity(0.1)).toBe(0.5);
      expect(clampFoodQuantity(25)).toBe(20);
      expect(clampFoodQuantity(20.04)).toBe(20);
    });

    it('结果保留一位小数', () => {
      expect(clampFoodQuantity(3)).toBe(3);
      expect(clampFoodQuantity(1.5)).toBe(1.5);
      expect(clampFoodQuantity(1.24)).toBe(1.2);
      expect(clampFoodQuantity(1.25)).toBe(1.3);
      expect(clampFoodQuantity(2.76)).toBe(2.8);
    });

    it('支持自定义上下界', () => {
      expect(clampFoodQuantity(3, 1, 5)).toBe(3);
      expect(clampFoodQuantity(0.2, 1, 5)).toBe(1);
      expect(clampFoodQuantity(9, 1, 5)).toBe(5);
    });

    it('非有限值回退到最小值', () => {
      expect(clampFoodQuantity(Number.NaN)).toBe(0.5);
      expect(clampFoodQuantity(Number.POSITIVE_INFINITY)).toBe(0.5);
      expect(clampFoodQuantity(Number.NaN, 2, 6)).toBe(2);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Targets & protein per kg                                                */
/* -------------------------------------------------------------------------- */

describe('营养目标与蛋白/kg', () => {
  describe('resolveNutritionTargets', () => {
    it('无自定义目标时按体重 2.0g/kg 蛋白与 30kcal/kg（取整到 50）推荐', () => {
      const target = resolveNutritionTargets(null, 78);
      expect(target.proteinTarget).toBe(156); // 78 * 2.0
      expect(target.calorieTarget).toBe(2350); // 78 * 30 = 2340 -> 2350
      expect(target.isAutoProtein).toBe(true);
      expect(target.isAutoCalories).toBe(true);
    });

    it('无体重时回退到 150g 蛋白 / 2400kcal', () => {
      const expected = {
        proteinTarget: 150,
        calorieTarget: 2400,
        isAutoProtein: true,
        isAutoCalories: true,
      };
      expect(resolveNutritionTargets(null)).toEqual(expected);
      expect(resolveNutritionTargets(undefined, null)).toEqual(expected);
      expect(resolveNutritionTargets(null, 0)).toEqual(expected);
      expect(resolveNutritionTargets(null, -70)).toEqual(expected);
      expect(resolveNutritionTargets(null, Number.NaN)).toEqual(expected);
    });

    it('profile 未设置自定义目标（0）时走自动推荐', () => {
      const target = resolveNutritionTargets({ proteinTargetGrams: 0, calorieTarget: 0 }, 78);
      expect(target.proteinTarget).toBe(156);
      expect(target.calorieTarget).toBe(2350);
      expect(target.isAutoProtein).toBe(true);
      expect(target.isAutoCalories).toBe(true);
    });

    it('有自定义目标时尊重 profile 设置', () => {
      const target = resolveNutritionTargets(
        { proteinTargetGrams: 180, calorieTarget: 2600 },
        78,
      );
      expect(target.proteinTarget).toBe(180);
      expect(target.calorieTarget).toBe(2600);
      expect(target.isAutoProtein).toBe(false);
      expect(target.isAutoCalories).toBe(false);
    });

    it('只自定义其中一项时另一项仍按体重推荐', () => {
      const proteinOnly = resolveNutritionTargets(
        { proteinTargetGrams: 180, calorieTarget: 0 },
        78,
      );
      expect(proteinOnly.proteinTarget).toBe(180);
      expect(proteinOnly.isAutoProtein).toBe(false);
      expect(proteinOnly.calorieTarget).toBe(2350);
      expect(proteinOnly.isAutoCalories).toBe(true);

      const caloriesOnly = resolveNutritionTargets(
        { proteinTargetGrams: 0, calorieTarget: 2000 },
        78,
      );
      expect(caloriesOnly.proteinTarget).toBe(156);
      expect(caloriesOnly.isAutoProtein).toBe(true);
      expect(caloriesOnly.calorieTarget).toBe(2000);
      expect(caloriesOnly.isAutoCalories).toBe(false);
    });

    it('自定义目标取整到整数', () => {
      const target = resolveNutritionTargets(
        { proteinTargetGrams: 180.6, calorieTarget: 2500.4 },
        78,
      );
      expect(target.proteinTarget).toBe(181);
      expect(target.calorieTarget).toBe(2500);
    });
  });

  describe('calculateProteinPerKg', () => {
    it('保留一位小数', () => {
      expect(calculateProteinPerKg(160, 80)).toBe(2);
      expect(calculateProteinPerKg(150, 78)).toBe(1.9);
      expect(calculateProteinPerKg(120, 70)).toBe(1.7);
      expect(calculateProteinPerKg(100, 80)).toBe(1.3);
    });

    it('对无效值返回 null', () => {
      expect(calculateProteinPerKg(0, 80)).toBeNull();
      expect(calculateProteinPerKg(-10, 80)).toBeNull();
      expect(calculateProteinPerKg(Number.NaN, 80)).toBeNull();
      expect(calculateProteinPerKg(160, 0)).toBeNull();
      expect(calculateProteinPerKg(160, -80)).toBeNull();
      expect(calculateProteinPerKg(160, null)).toBeNull();
      expect(calculateProteinPerKg(160, undefined)).toBeNull();
      expect(calculateProteinPerKg(160)).toBeNull();
      expect(calculateProteinPerKg(160, Number.NaN)).toBeNull();
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 5. History insights                                                        */
/* -------------------------------------------------------------------------- */

describe('历史洞察', () => {
  describe('extractRecentFoods', () => {
    it('按频次降序、同频次按最近日期降序排列', () => {
      const entries = [
        makeEntry({ date: '2024-03-10', foodItems: [logItem('egg')] }),
        makeEntry({ date: '2024-03-12', foodItems: [logItem('egg'), logItem('chicken-breast')] }),
        makeEntry({
          date: '2024-03-11',
          foodItems: [logItem('egg'), logItem('chicken-breast'), logItem('rice-white')],
        }),
        makeEntry({ date: '2024-03-13', foodItems: [logItem('salmon')] }),
      ];

      const recent = extractRecentFoods(entries);
      expect(recent.map((item) => item.foodId)).toEqual([
        'egg', // 3 次
        'chicken-breast', // 2 次
        'salmon', // 1 次，最近日期 2024-03-13
        'rice-white', // 1 次，最近日期 2024-03-11
      ]);
    });

    it('结果会重置 quantity 为 1', () => {
      const entries = [makeEntry({ date: '2024-03-10', foodItems: [logItem('egg', 2.5)] })];
      const recent = extractRecentFoods(entries);
      expect(recent).toHaveLength(1);
      expect(recent[0].foodId).toBe('egg');
      expect(recent[0].quantity).toBe(1);
    });

    it('保留最近一次记录的字段快照', () => {
      const older: NutritionFoodLogItem = { ...logItem('egg'), unitCalories: 70 };
      const newer: NutritionFoodLogItem = { ...logItem('egg'), unitCalories: 80 };

      const newestFirst = [
        makeEntry({ date: '2024-03-13', foodItems: [newer] }),
        makeEntry({ date: '2024-03-10', foodItems: [older] }),
      ];
      expect(extractRecentFoods(newestFirst)[0].unitCalories).toBe(80);

      const oldestFirst = [newestFirst[1], newestFirst[0]];
      expect(extractRecentFoods(oldestFirst)[0].unitCalories).toBe(80);
    });

    it('自定义食物按名称聚合', () => {
      const custom = createCustomFoodLogItem({ name: '蛋白奶昔', protein: 30, carbs: 10, fat: 5 });
      const entries = [
        makeEntry({ date: '2024-03-10', foodItems: [custom] }),
        makeEntry({ date: '2024-03-11', foodItems: [{ ...custom, quantity: 2 }] }),
        makeEntry({ date: '2024-03-12', foodItems: [logItem('egg')] }),
      ];

      const recent = extractRecentFoods(entries);
      expect(recent).toHaveLength(2);
      expect(recent[0].nameZh).toBe('蛋白奶昔');
      expect(recent[0].quantity).toBe(1);
    });

    it('遵守 limit 限制', () => {
      const entries = [
        makeEntry({
          date: '2024-03-12',
          foodItems: [logItem('egg'), logItem('chicken-breast'), logItem('rice-white')],
        }),
      ];
      expect(extractRecentFoods(entries, 2)).toHaveLength(2);
      expect(extractRecentFoods(entries, 0)).toEqual([]);
      expect(extractRecentFoods(entries, -5)).toEqual([]);
      expect(extractRecentFoods([])).toEqual([]);
    });
  });

  describe('computeNutritionInsights', () => {
    const today = '2024-03-15';

    it('今日已记录时从今日起计算连续打卡天数', () => {
      const entries = [
        makeEntry({ date: '2024-03-15', foodItems: [logItem('egg')], totalProtein: 100 }),
        makeEntry({ date: '2024-03-14', foodItems: [logItem('egg')], totalProtein: 120 }),
        makeEntry({ date: '2024-03-13', foodItems: [logItem('egg')], totalProtein: 140 }),
        makeEntry({ date: '2024-03-11', foodItems: [logItem('egg')], totalProtein: 200 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(3);
      expect(insights.loggedDaysLast7).toBe(4);
      expect(insights.avgProteinLast7).toBe(140); // (100 + 120 + 140 + 200) / 4
      expect(insights.yesterdayDate).toBe('2024-03-14');
      expect(insights.yesterdayFoods).toHaveLength(1);
      expect(insights.yesterdayFoods[0].foodId).toBe('egg');
    });

    it('今日未记录但昨日已记录时仍计算连续天数', () => {
      const entries = [
        makeEntry({ date: '2024-03-14', foodItems: [logItem('egg')], totalProtein: 150 }),
        makeEntry({ date: '2024-03-13', foodItems: [logItem('egg')], totalProtein: 150 }),
        makeEntry({ date: '2024-03-12', foodItems: [logItem('egg')], totalProtein: 150 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(3);
      expect(insights.loggedDaysLast7).toBe(3);
      expect(insights.avgProteinLast7).toBe(150);
      expect(insights.yesterdayDate).toBe('2024-03-14');
    });

    it('今日与昨日都未记录时连续天数为 0', () => {
      const entries = [
        makeEntry({ date: '2024-03-13', foodItems: [logItem('egg')], totalProtein: 150 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(0);
      expect(insights.loggedDaysLast7).toBe(1);
      // 最近 3 天内仍有可复用的食物记录
      expect(insights.yesterdayDate).toBe('2024-03-13');
      expect(insights.yesterdayFoods).toHaveLength(1);
    });

    it('无任何记录时返回空洞察', () => {
      expect(computeNutritionInsights([], today)).toEqual({
        streakDays: 0,
        loggedDaysLast7: 0,
        avgProteinLast7: null,
        yesterdayFoods: [],
        yesterdayDate: null,
      });
    });

    it('忽略没有任何用户可见内容的条目', () => {
      const entries = [makeEntry({ date: '2024-03-15' }), makeEntry({ date: '2024-03-14' })];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(0);
      expect(insights.loggedDaysLast7).toBe(0);
      expect(insights.avgProteinLast7).toBeNull();
      expect(insights.yesterdayFoods).toEqual([]);
      expect(insights.yesterdayDate).toBeNull();
    });

    it('仅记录状态标签或备注也算当日已记录', () => {
      const entries = [
        makeEntry({ date: '2024-03-15', statusTags: ['high_protein'] }),
        makeEntry({ date: '2024-03-14', notes: '  今天外食  ' }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(2);
      expect(insights.loggedDaysLast7).toBe(2);
      expect(insights.avgProteinLast7).toBeNull();
      // 昨日只有备注、没有食物明细
      expect(insights.yesterdayFoods).toEqual([]);
      expect(insights.yesterdayDate).toBeNull();
    });

    it('近 7 天只统计窗口内的记录', () => {
      const entries = [
        makeEntry({ date: '2024-03-15', foodItems: [logItem('egg')], totalProtein: 100 }),
        makeEntry({ date: shiftDate(today, -6), foodItems: [logItem('egg')], totalProtein: 100 }),
        makeEntry({ date: shiftDate(today, -7), foodItems: [logItem('egg')], totalProtein: 100 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.loggedDaysLast7).toBe(2);
      expect(insights.avgProteinLast7).toBe(100);
      expect(insights.streakDays).toBe(1);
    });

    it('连续打卡不受近 7 天窗口限制', () => {
      const entries: NutritionEntry[] = [];
      for (let offset = 0; offset < 10; offset += 1) {
        entries.push(makeEntry({ date: shiftDate(today, -offset), notes: '记录' }));
      }

      const insights = computeNutritionInsights(entries, today);
      expect(insights.streakDays).toBe(10);
      expect(insights.loggedDaysLast7).toBe(7);
      expect(insights.avgProteinLast7).toBeNull();
    });

    it('总蛋白缺失时回退到食物明细计算的蛋白量', () => {
      const entries = [
        makeEntry({ date: '2024-03-15', foodItems: [logItem('chicken-breast', 1.5)] }),
      ];

      const insights = computeNutritionInsights(entries, today);
      // 31 * 1.5 = 46.5 -> 47
      expect(insights.avgProteinLast7).toBe(47);
    });

    it('均蛋白四舍五入到整数并跳过 0 蛋白的日期', () => {
      const entries = [
        makeEntry({ date: '2024-03-15', statusTags: ['high_protein'] }),
        makeEntry({ date: '2024-03-14', foodItems: [logItem('egg')], totalProtein: 100 }),
        makeEntry({ date: '2024-03-13', foodItems: [logItem('egg')], totalProtein: 101 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.avgProteinLast7).toBe(101); // 201 / 2 = 100.5 -> 101
      expect(insights.loggedDaysLast7).toBe(3);
    });

    it('同一日期存在多条记录时以第一条为准', () => {
      const entries = [
        makeEntry({
          date: '2024-03-15',
          notes: '第一条',
          totalProtein: 100,
          foodItems: [logItem('egg')],
        }),
        makeEntry({
          date: '2024-03-15',
          notes: '第二条',
          totalProtein: 300,
          foodItems: [logItem('salmon')],
        }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.loggedDaysLast7).toBe(1);
      expect(insights.avgProteinLast7).toBe(100);
      expect(insights.streakDays).toBe(1);
    });

    it('最近 3 天内跳过只有备注的日期寻找昨日食物来源', () => {
      const entries = [
        // 今日自身的食物不会被当成“昨日食物”
        makeEntry({ date: '2024-03-15', foodItems: [logItem('salmon')], totalProtein: 40 }),
        makeEntry({ date: '2024-03-14', notes: '今天没记食物' }),
        makeEntry({ date: '2024-03-13', foodItems: [logItem('egg')], totalProtein: 20 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.yesterdayDate).toBe('2024-03-13');
      expect(insights.yesterdayFoods).toHaveLength(1);
      expect(insights.yesterdayFoods[0].foodId).toBe('egg');
    });

    it('超过 3 天的食物记录不会被复用', () => {
      const entries = [
        makeEntry({ date: shiftDate(today, -4), foodItems: [logItem('egg')], totalProtein: 20 }),
      ];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.yesterdayDate).toBeNull();
      expect(insights.yesterdayFoods).toEqual([]);
      expect(insights.loggedDaysLast7).toBe(1);
    });

    it('昨日食物返回副本并保留原始数量', () => {
      const source = logItem('egg', 3);
      const entries = [makeEntry({ date: '2024-03-14', foodItems: [source] })];

      const insights = computeNutritionInsights(entries, today);
      expect(insights.yesterdayFoods[0]).toEqual(source);
      expect(insights.yesterdayFoods[0]).not.toBe(source);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 6. AI helpers                                                              */
/* -------------------------------------------------------------------------- */

describe('AI 辅助', () => {
  describe('buildNutritionNotesForAI', () => {
    const eggItem = logItem('egg', 2);
    const chickenItem = logItem('chicken-breast', 1.5);
    const totals = { calories: 500, protein: 45, carbs: 20, fat: 15 };

    it('中文：同时包含食物明细与备注', () => {
      const result = buildNutritionNotesForAI('训练后补充', [eggItem, chickenItem], totals, true);
      expect(result).toBe(
        '已记录食物（总计 500 kcal，蛋白 45g，碳水 20g，脂肪 15g）：鸡蛋×2、鸡胸肉×1.5\n训练后补充',
      );
    });

    it('中文：仅食物时不追加备注与换行', () => {
      const result = buildNutritionNotesForAI('   ', [eggItem], totals, true);
      expect(result).toBe('已记录食物（总计 500 kcal，蛋白 45g，碳水 20g，脂肪 15g）：鸡蛋×2');
      expect(result.includes('\n')).toBe(false);
    });

    it('英文：同时包含食物明细与备注', () => {
      const result = buildNutritionNotesForAI(
        'post workout',
        [eggItem, chickenItem],
        totals,
        false,
      );
      expect(result).toBe(
        'Logged foods (total 500 kcal, protein 45g, carbs 20g, fat 15g): Egg (1 large)×2, Chicken breast×1.5\npost workout',
      );
    });

    it('英文：仅备注时不包含食物前缀', () => {
      expect(buildNutritionNotesForAI('  post workout  ', [], totals, false)).toBe('post workout');
      expect(buildNutritionNotesForAI('训练后补充', [], totals, true)).toBe('训练后补充');
    });

    it('食物与备注都为空时返回空字符串', () => {
      expect(buildNutritionNotesForAI('', [], totals, true)).toBe('');
      expect(buildNutritionNotesForAI('   ', [], totals, false)).toBe('');
    });

    it('数量按整数或最多两位小数格式化', () => {
      const result = buildNutritionNotesForAI(
        '',
        [logItem('egg', 3), logItem('egg', 0.5), logItem('egg', 1.256)],
        totals,
        true,
      );
      expect(result).toBe(
        '已记录食物（总计 500 kcal，蛋白 45g，碳水 20g，脂肪 15g）：鸡蛋×3、鸡蛋×0.5、鸡蛋×1.26',
      );
    });

    it('缺少中文名时回退到英文名', () => {
      const item: NutritionFoodLogItem = { ...logItem('egg'), nameZh: '' };
      const result = buildNutritionNotesForAI('', [item], totals, true);
      expect(result).toContain('Egg (1 large)×1');
    });
  });

  describe('parseAiTagsSafely', () => {
    it('直接解析数组并去重', () => {
      expect(parseAiTagsSafely(['高蛋白', '外食多'])).toEqual(['高蛋白', '外食多']);
      expect(parseAiTagsSafely(['High Protein', 'high protein', '高蛋白'])).toEqual([
        'High Protein',
        '高蛋白',
      ]);
    });

    it('解析 JSON 字符串数组', () => {
      expect(parseAiTagsSafely('["高蛋白","外食多"]')).toEqual(['高蛋白', '外食多']);
      expect(parseAiTagsSafely('["a","A","a","b"]')).toEqual(['a', 'b']);
    });

    it('解析 JSON 数组中的非字符串项会被忽略', () => {
      expect(parseAiTagsSafely('["x", 5, null, "y"]')).toEqual(['x', 'y']);
    });

    it('解析 Markdown 围栏中的 JSON', () => {
      expect(parseAiTagsSafely('```json\n["高蛋白", "饮酒"]\n```')).toEqual(['高蛋白', '饮酒']);
    });

    it('解析 Markdown 围栏中的纯文本列表', () => {
      expect(parseAiTagsSafely('```\n高蛋白、饮酒\n```')).toEqual(['高蛋白', '饮酒']);
    });

    it('解析逗号、顿号与换行分隔的文本', () => {
      expect(parseAiTagsSafely('高蛋白、外食多, 饮酒')).toEqual(['高蛋白', '外食多', '饮酒']);
      expect(parseAiTagsSafely('高蛋白，外食多\n饮酒')).toEqual(['高蛋白', '外食多', '饮酒']);
      expect(parseAiTagsSafely('高蛋白，外食多\r\n饮酒')).toEqual(['高蛋白', '外食多', '饮酒']);
    });

    it('去除引号与空白装饰并忽略大小写去重', () => {
      expect(parseAiTagsSafely('"High Protein", high protein , 饮酒 ')).toEqual([
        'High Protein',
        '饮酒',
      ]);
    });

    it('最多保留 6 条标签', () => {
      expect(parseAiTagsSafely(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toEqual([
        'a',
        'b',
        'c',
        'd',
        'e',
        'f',
      ]);
      expect(parseAiTagsSafely('一,二,三,四,五,六,七,八')).toEqual([
        '一',
        '二',
        '三',
        '四',
        '五',
        '六',
      ]);
    });

    it('忽略非字符串项与空项', () => {
      expect(parseAiTagsSafely(['高蛋白', 42, null, undefined, {}, '', '  ', '饮酒'])).toEqual([
        '高蛋白',
        '饮酒',
      ]);
    });

    it('null / undefined / 非字符串 / 空文本返回空数组', () => {
      expect(parseAiTagsSafely(null)).toEqual([]);
      expect(parseAiTagsSafely(undefined)).toEqual([]);
      expect(parseAiTagsSafely(42)).toEqual([]);
      expect(parseAiTagsSafely({ tags: ['a'] })).toEqual([]);
      expect(parseAiTagsSafely('')).toEqual([]);
      expect(parseAiTagsSafely('   ')).toEqual([]);
    });

    it('空的 Markdown 围栏返回空数组', () => {
      expect(parseAiTagsSafely('```json\n```')).toEqual([]);
      expect(parseAiTagsSafely('```\n\n```')).toEqual([]);
    });

    it('JSON 损坏时回退到按分隔符切分', () => {
      expect(parseAiTagsSafely('["a", "b"')).toEqual(['a', 'b']);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 7. Serving base unit & gram conversions                                    */
/* -------------------------------------------------------------------------- */

describe('份量基准单位与克数换算', () => {
  describe('parseServingBaseUnit', () => {
    it('解析克与毫升基准', () => {
      expect(parseServingBaseUnit('100g')).toEqual({ amount: 100, unit: 'g' });
      expect(parseServingBaseUnit('150g/1碗')).toEqual({ amount: 150, unit: 'g' });
      expect(parseServingBaseUnit('250ml')).toEqual({ amount: 250, unit: 'ml' });
      expect(parseServingBaseUnit('1勺/30g')).toEqual({ amount: 30, unit: 'g' });
    });

    it('没有克或毫升基准时返回 null', () => {
      expect(parseServingBaseUnit('1个')).toBeNull();
      expect(parseServingBaseUnit('')).toBeNull();
    });
  });

  describe('quantityFromGramAmount / gramAmountFromQuantity', () => {
    it('180g 对应 100g 基准换算为 1.8', () => {
      expect(quantityFromGramAmount(180, 100)).toBe(1.8);
    });

    it('克数与数量往返换算正确', () => {
      const quantity = quantityFromGramAmount(250, 100);
      expect(quantity).toBe(2.5);
      expect(gramAmountFromQuantity(quantity, 100)).toBe(250);

      const grams = gramAmountFromQuantity(1.8, 100);
      expect(grams).toBe(180);
      expect(quantityFromGramAmount(grams, 100)).toBe(1.8);
    });

    it('非整百基准份量（如 230g / 180g / 350g）改为 100g 后往返精确为 100g', () => {
      for (const base of [230, 180, 350, 275]) {
        const qty = quantityFromGramAmount(100, base);
        expect(gramAmountFromQuantity(qty, base)).toBe(100);
      }
    });

    it('数量结果钳制在 [0.1, 20]', () => {
      expect(quantityFromGramAmount(1, 100)).toBe(0.1);
      expect(quantityFromGramAmount(0, 100)).toBe(0.1);
      expect(quantityFromGramAmount(-50, 100)).toBe(0.1);
      expect(quantityFromGramAmount(10000, 100)).toBe(20);
      expect(quantityFromGramAmount(5000, 100)).toBe(20);
    });
  });

  describe('applyFoodItemMacroEdit', () => {
    it('按总宏量更新单份数值并自动用 4/4/9 重算热量，保持原份量不变', () => {
      const dish: NutritionFoodLogItem = {
        id: 'dish-1',
        nameZh: '宫保鸡丁',
        nameEn: 'Kung Pao Chicken',
        serving: '230g',
        quantity: quantityFromGramAmount(100, 230),
        unitCalories: 420,
        unitProtein: 28,
        unitCarbs: 18,
        unitFat: 26,
      };

      const edited = applyFoodItemMacroEdit(dish, {
        totalProtein: 12,
        totalCarbs: 8,
        totalFat: 5,
      });

      expect(edited.quantity).toBe(dish.quantity);
      expect(edited.isCustom).toBe(true);
      expect(Math.round(edited.unitCalories * edited.quantity)).toBe(
        12 * 4 + 8 * 4 + 5 * 9,
      );
      expect(Math.round(edited.unitFat * edited.quantity * 10) / 10).toBe(5);
    });

    it('支持手动覆盖热量及 0g 脂肪', () => {
      const item: NutritionFoodLogItem = {
        id: 'dish-2',
        nameZh: '清炒青菜',
        nameEn: 'Stir-fried greens',
        serving: '200g',
        quantity: 1,
        unitCalories: 160,
        unitProtein: 4,
        unitCarbs: 8,
        unitFat: 12,
      };

      const edited = applyFoodItemMacroEdit(item, {
        totalProtein: 4,
        totalCarbs: 8,
        totalFat: 0,
        totalCalories: 55,
      });

      expect(edited.unitFat).toBe(0);
      expect(edited.unitCalories).toBe(55);
    });
  });

  describe('applyAiMealParseResult', () => {
    const existingDish: NutritionFoodLogItem = {
      id: 'food-dish-1',
      nameZh: '宫保鸡丁',
      nameEn: 'Kung Pao Chicken',
      serving: '230g',
      quantity: 1,
      unitCalories: 420,
      unitProtein: 28,
      unitCarbs: 18,
      unitFat: 26,
    };

    const existingRice: NutritionFoodLogItem = {
      id: 'food-rice-1',
      nameZh: '白米饭',
      nameEn: 'White Rice',
      serving: '1碗/150g',
      quantity: 1,
      unitCalories: 195,
      unitProtein: 4,
      unitCarbs: 43,
      unitFat: 0.4,
    };

    it('支持原地扣减脂肪并按 4/4/9 自动联动热量，不重复新增条目', () => {
      const result = applyAiMealParseResult([existingDish, existingRice], {
        items: [],
        updates: [
          {
            targetId: 'food-dish-1',
            totalFat: 16,
            reason: '按少油扣减 10g 脂肪',
          },
        ],
        removeIds: [],
      });

      expect(result.nextItems).toHaveLength(2);
      expect(result.addedCount).toBe(0);
      expect(result.updatedCount).toBe(1);
      expect(result.removedCount).toBe(0);
      expect(result.deltaFat).toBe(-10);
      expect(result.deltaCalories).toBe(-90);
      expect(result.nextItems[0].unitFat).toBe(16);
      expect(result.nextItems[0].unitCalories).toBe(330);
    });

    it('支持仅调整份量、移除指定条目并忽略未知 ID', () => {
      const result = applyAiMealParseResult([existingDish, existingRice], {
        items: [],
        updates: [
          { targetId: 'food-rice-1', quantity: 0.5 },
          { targetId: 'non-existent-id', totalFat: 1 },
        ],
        removeIds: ['food-dish-1', 'ghost-id'],
      });

      expect(result.nextItems).toHaveLength(1);
      expect(result.nextItems[0].id).toBe('food-rice-1');
      expect(result.nextItems[0].quantity).toBe(0.5);
      expect(result.updatedCount).toBe(1);
      expect(result.removedCount).toBe(1);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* 8. AI meal item normalization                                              */
/* -------------------------------------------------------------------------- */

describe('parseAiMealItems', () => {
  it('转换合法项并标记为自定义，id 唯一', () => {
    const items = parseAiMealItems([
      {
        nameZh: '鸡胸肉',
        nameEn: 'Chicken breast',
        serving: '100g',
        quantity: 2,
        unitCalories: 165,
        unitProtein: 31,
        unitCarbs: 0,
        unitFat: 3.6,
      },
      {
        nameZh: '白米饭',
        serving: '150g/1碗',
        quantity: 1,
        unitCalories: '195',
        unitProtein: '4',
        unitCarbs: '43',
        unitFat: '0.4',
      },
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      nameZh: '鸡胸肉',
      nameEn: 'Chicken breast',
      serving: '100g',
      quantity: 2,
      unitCalories: 165,
      unitProtein: 31,
      unitCarbs: 0,
      unitFat: 3.6,
      isCustom: true,
    });
    expect(items[0].id.startsWith('ai-')).toBe(true);
    expect(items.every((item) => item.isCustom === true)).toBe(true);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items[1].unitCalories).toBe(195);
  });

  it('缺失 nameEn 时回退到 nameZh', () => {
    const [item] = parseAiMealItems([{ nameZh: '鸡蛋', unitCalories: 72 }]);
    expect(item.nameZh).toBe('鸡蛋');
    expect(item.nameEn).toBe('鸡蛋');
    expect(item.serving).toBe('1份');
    expect(item.quantity).toBe(1);
    expect(item.isCustom).toBe(true);
  });

  it('过滤非对象、缺失名称与空名称项', () => {
    const items = parseAiMealItems([
      { nameZh: '有效项' },
      null,
      42,
      'text',
      [],
      {},
      { nameZh: '   ' },
      { nameEn: '' },
      { nameEn: 'Valid EN' },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0].nameZh).toBe('有效项');
    expect(items[1].nameZh).toBe('Valid EN');
    expect(items[1].nameEn).toBe('Valid EN');
    expect(parseAiMealItems(null)).toEqual([]);
    expect(parseAiMealItems('not-an-array')).toEqual([]);
  });

  it('最多保留 15 项', () => {
    const raw = Array.from({ length: 20 }, (_, index) => ({
      nameZh: `食物${index}`,
      unitCalories: index,
    }));
    const items = parseAiMealItems(raw);
    expect(items).toHaveLength(15);
    expect(items[0].nameZh).toBe('食物0');
    expect(items[14].nameZh).toBe('食物14');
  });
});

/* -------------------------------------------------------------------------- */
/* 9. Period nutrition summary                                                */
/* -------------------------------------------------------------------------- */

describe('summarizeNutritionPeriod', () => {
  it('计算多日汇总并去重同日、跳过无宏量天、按日期升序输出', () => {
    const entries = [
      makeEntry({
        date: '2024-03-13',
        totalCalories: 1600,
        totalProtein: 120,
        statusTags: ['高蛋白', '饮酒'],
      }),
      makeEntry({
        date: '2024-03-10',
        totalCalories: 1800,
        totalProtein: 100,
        statusTags: ['高蛋白', '正常', '外食多'],
      }),
      makeEntry({
        date: '2024-03-11',
        statusTags: ['高蛋白', '正常', '饮酒'],
      }),
      makeEntry({
        date: '2024-03-12',
        totalCalories: 2000,
        totalProtein: 150,
        statusTags: ['高蛋白', '正常'],
      }),
      makeEntry({
        date: '2024-03-10',
        totalCalories: 9999,
        totalProtein: 999,
        statusTags: ['偏少'],
      }),
      makeEntry({ date: '2024-03-14' }),
    ];

    const summary = summarizeNutritionPeriod(
      entries,
      { proteinTarget: 150, calorieTarget: 2200 },
      7,
    );

    expect(summary.totalDays).toBe(7);
    expect(summary.loggedDays).toBe(4);
    expect(summary.macroLoggedDays).toBe(3);
    expect(summary.proteinGoalDays).toBe(1);
    expect(summary.proteinAdherenceRate).toBe(33);
    expect(summary.avgProtein).toBe(123);
    expect(summary.avgCalories).toBe(1800);
    expect(summary.topStatusTags).toEqual([
      { tag: 'high_protein', count: 4 },
      { tag: 'normal', count: 3 },
      { tag: 'alcohol', count: 2 },
      { tag: 'dining_out', count: 1 },
    ]);
    expect(summary.dailySeries).toEqual([
      {
        date: '2024-03-10',
        label: '03-10',
        calories: 1800,
        protein: 100,
        carbs: 0,
        fat: 0,
        hitProteinGoal: false,
      },
      {
        date: '2024-03-12',
        label: '03-12',
        calories: 2000,
        protein: 150,
        carbs: 0,
        fat: 0,
        hitProteinGoal: true,
      },
      {
        date: '2024-03-13',
        label: '03-13',
        calories: 1600,
        protein: 120,
        carbs: 0,
        fat: 0,
        hitProteinGoal: false,
      },
    ]);
  });
});
