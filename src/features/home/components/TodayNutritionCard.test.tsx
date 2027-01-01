import React from 'react';
import { Image, Platform } from 'react-native';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import type {
  NutritionEntry,
  NutritionFoodLogItem,
} from '@/src/domain/types';
import { upsertNutritionByDate } from '@/src/repositories/nutritionRepository';
import { isAIConfigured, requestNutritionParse } from '@/src/services/aiService';
import {
  compressWebImageFile,
  ImageCompressionError,
} from '@/src/lib/imageCompression';

import { TodayNutritionCard } from './TodayNutritionCard';
import type { TodayNutritionCardProps } from './TodayNutritionCard';

/* -------------------------------------------------------------------------- */
/* Module mocks                                                               */
/* -------------------------------------------------------------------------- */

jest.mock('react-i18next', () => {
  const translations: Record<string, string> = {
    'home.todaysNutrition': '今日营养',
    'home.protein': '蛋白',
    'home.nutritionEmptySummary': '还没有记录今日饮食',
    'home.aiTags': 'AI 标签',
    'common.notes': '备注',
  };

  return {
    __esModule: true,
    useTranslation: () => ({
      t: (key: string) => translations[key] ?? key,
      i18n: { language: 'zh', changeLanguage: () => Promise.resolve() },
    }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
  };
});

jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');

  const SafeAreaProvider = ({ children }: { children?: React.ReactNode }) =>
    ReactLib.createElement(ReactLib.Fragment, null, children);
  const SafeAreaView = ({ children, ...rest }: any) =>
    ReactLib.createElement(View, rest, children);

  return {
    __esModule: true,
    SafeAreaProvider,
    SafeAreaView,
    SafeAreaInsetsContext: ReactLib.createContext(insets),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    initialWindowMetrics: { insets, frame },
  };
});

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
  triggerHapticSuccess: jest.fn(),
  triggerHapticWarning: jest.fn(),
}));

jest.mock('@/src/repositories/nutritionRepository', () => ({
  __esModule: true,
  upsertNutritionByDate: jest.fn(),
  updateNutritionEntry: jest.fn(),
  getNutritionPresets: jest.fn(() => Promise.resolve([])),
  saveNutritionPreset: jest.fn(),
  deleteNutritionPreset: jest.fn(),
}));

jest.mock('@/src/repositories/profileRepository', () => ({
  __esModule: true,
  updateProfile: jest.fn(),
}));

jest.mock('@/src/services/aiService', () => ({
  __esModule: true,
  isAIConfigured: jest.fn(() => false),
  requestNutritionTags: jest.fn(),
  requestNutritionParse: jest.fn(),
}));

jest.mock('@/src/lib/imageCompression', () => {
  const actual = jest.requireActual(
    '@/src/lib/imageCompression',
  ) as typeof import('@/src/lib/imageCompression');

  return {
    __esModule: true,
    ...actual,
    compressWebImageFile: jest.fn(),
  };
});

// 手风琴在测试中同步渲染：折叠时不渲染内容，展开时立即渲染。
jest.mock('@/src/components/ui/AnimatedAccordion', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');

  const AnimatedAccordion = ({
    expanded,
    children,
  }: {
    expanded: boolean;
    children?: React.ReactNode;
  }) => (expanded ? ReactLib.createElement(View, null, children) : null);

  return {
    __esModule: true,
    AnimatedAccordion,
    default: AnimatedAccordion,
  };
});

// 两个 Sheet 内部依赖 AnimatedSheet / Modal，这里直接简化，聚焦卡片自身交互。
jest.mock('@/src/features/home/components/FoodPickerSheet', () => ({
  __esModule: true,
  FoodPickerSheet: () => null,
}));

jest.mock('@/src/features/home/components/NutritionTargetSheet', () => ({
  __esModule: true,
  NutritionTargetSheet: () => null,
}));

/* -------------------------------------------------------------------------- */
/* Fixtures & helpers                                                         */
/* -------------------------------------------------------------------------- */

type MockFn = ReturnType<typeof jest.fn>;

const mockedUpsertNutritionByDate =
  upsertNutritionByDate as unknown as MockFn;
const mockedIsAIConfigured = isAIConfigured as unknown as MockFn;
const mockedRequestNutritionParse = requestNutritionParse as unknown as MockFn;
const mockedCompressWebImageFile =
  compressWebImageFile as unknown as MockFn;

const ORIGINAL_PLATFORM_OS: string = Platform.OS;

const setPlatformOS = (os: string): void => {
  (Platform as unknown as { OS: string }).OS = os;
};

const restorePlatformOS = (): void => {
  setPlatformOS(ORIGINAL_PLATFORM_OS);
};

const mockDb = { __mock: 'db' } as unknown as PowerLogDatabase;

// 本地日期（由 formatLocalDate 生成），故意选一个固定日期，避免跟随运行时间漂移。
const TODAY_DATE = '2025-03-10';

const shiftLocalDate = (date: string, offset: number): string => {
  const [year, month, day] = date.split('-').map((part) => Number(part));
  const cursor = new Date(Date.UTC(year, month - 1, day));
  cursor.setUTCDate(cursor.getUTCDate() + offset);
  return cursor.toISOString().slice(0, 10);
};

const makeFoodItem = (
  overrides: Partial<NutritionFoodLogItem> & { id: string },
): NutritionFoodLogItem => ({
  foodId: overrides.id,
  nameZh: '鸡胸肉',
  nameEn: 'Chicken Breast',
  serving: '100g',
  quantity: 1,
  unitCalories: 200,
  unitProtein: 30,
  unitCarbs: 10,
  unitFat: 5,
  ...overrides,
});

const makeEntry = (
  overrides: Partial<NutritionEntry> & { id: string; date: string },
): NutritionEntry =>
  ({
    statusTags: [],
    aiTags: [],
    foodItems: [],
    createdAt: `${overrides.date}T00:00:00.000Z`,
    updatedAt: `${overrides.date}T12:00:00.000Z`,
    ...overrides,
  }) as NutritionEntry;

// 干净整数：热量 200 / 蛋白 30 / 碳水 10 / 脂肪 5，避免浮点舍入影响断言。
const chickenItem = makeFoodItem({
  id: 'food-chicken',
  foodId: 'chicken-breast',
  nameZh: '鸡胸肉',
  nameEn: 'Chicken Breast',
  serving: '100g',
  quantity: 1,
  unitCalories: 200,
  unitProtein: 30,
  unitCarbs: 10,
  unitFat: 5,
});

const oatsItem = makeFoodItem({
  id: 'food-oats',
  foodId: 'oats',
  nameZh: '燕麦粥',
  nameEn: 'Oatmeal',
  serving: '1碗',
  quantity: 1,
  unitCalories: 300,
  unitProtein: 10,
  unitCarbs: 50,
  unitFat: 6,
});

const eggItem = makeFoodItem({
  id: 'food-egg',
  foodId: 'egg',
  nameZh: '鸡蛋',
  nameEn: 'Egg',
  serving: '1个',
  quantity: 1,
  unitCalories: 70,
  unitProtein: 6,
  unitCarbs: 1,
  unitFat: 5,
});

const renderCard = async (
  overrides: Partial<TodayNutritionCardProps> = {},
) => {
  const props: TodayNutritionCardProps = {
    db: mockDb,
    todayDate: TODAY_DATE,
    initialEntry: null,
    recentEntries: [],
    profile: null,
    latestBodyweightKg: 70,
    isZh: true,
    onEntrySaved: jest.fn(),
    onProfileUpdated: jest.fn(),
    ...overrides,
  };

  const utils = render(<TodayNutritionCard {...props} />);

  // 冲掉 on-mount 的异步套餐加载，避免微任务里的 setState 落在 act 之外。
  await act(async () => {
    await Promise.resolve();
  });

  return { ...utils, props };
};

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('TodayNutritionCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedIsAIConfigured.mockReturnValue(false);
    mockedRequestNutritionParse.mockReset();
    mockedCompressWebImageFile.mockReset();
    mockedUpsertNutritionByDate.mockImplementation(async (_db, payload) =>
      makeEntry({
        id: 'entry-auto-saved',
        date: payload.date,
        foodItems: payload.foodItems ?? [],
        statusTags: payload.statusTags ?? [],
        notes: payload.notes,
        aiTags: payload.aiTags ?? [],
        updatedAt: '2025-03-10T12:30:00.000Z',
      }),
    );
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
    restorePlatformOS();
  });

  it('renders the collapsed header with saved totals and the streak badge', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });

    // 连续 3 天：今天 + 前两天（insightEntries 会因 id 命中而不重复计入今日）。
    const recentEntries = [
      todayEntry,
      makeEntry({
        id: 'entry-yesterday',
        date: shiftLocalDate(TODAY_DATE, -1),
        foodItems: [oatsItem],
      }),
      makeEntry({
        id: 'entry-two-days-ago',
        date: shiftLocalDate(TODAY_DATE, -2),
        foodItems: [eggItem],
      }),
    ];

    const { getByText, queryByText } = await renderCard({
      initialEntry: todayEntry,
      recentEntries,
    });

    // 标题
    expect(getByText('今日营养')).toBeTruthy();

    // 折叠态主热量读数与进度百分比来自 initialEntry 的 foodItems
    expect(getByText('200')).toBeTruthy();
    expect(getByText(/\/ \d+ kcal/)).toBeTruthy();
    expect(getByText(/^\d+%$/)).toBeTruthy();

    // 三列中文宏量指标（标签与数值在独立列内展示，不出现英文缩写断行）
    expect(getByText('蛋白质')).toBeTruthy();
    expect(getByText('碳水')).toBeTruthy();
    expect(getByText('脂肪')).toBeTruthy();
    expect(getByText(/^30\/\d+g$/)).toBeTruthy();
    expect(getByText(/^10\/\d+g$/)).toBeTruthy();
    expect(getByText(/^5\/\d+g$/)).toBeTruthy();

    // 连击提示
    expect(getByText('连续 3 天')).toBeTruthy();

    // 折叠态下不渲染展开内容
    expect(queryByText('今日目标进度')).toBeNull();
    expect(queryByText(/已记录食物/)).toBeNull();
  });

  it('shows the empty summary and target preview when nothing is logged yet', async () => {
    const { getByText, queryByText } = await renderCard();

    expect(getByText('今日营养')).toBeTruthy();
    expect(getByText('还没有记录今日饮食')).toBeTruthy();
    expect(getByText(/目标 \d+ kcal/)).toBeTruthy();
    expect(queryByText('蛋白质')).toBeNull();
  });

  it('expands on header press and keeps intake tags exclusive while allowing multi-select', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });

    const { getByText, getByLabelText, queryByText } = await renderCard({
      initialEntry: todayEntry,
    });

    // 折叠态
    expect(queryByText('今日目标进度')).toBeNull();

    // 点击胶囊头展开
    fireEvent.press(getByText('今日营养'));
    expect(getByText('今日目标进度')).toBeTruthy();

    const lessChip = () => getByLabelText(/偏少/);
    const moreChip = () => getByLabelText(/偏多/);
    const highProteinChip = () => getByLabelText(/高蛋白/);

    expect(lessChip().props.accessibilityState?.selected).toBe(false);
    expect(moreChip().props.accessibilityState?.selected).toBe(false);

    // 选中「偏少」
    await act(async () => {
      fireEvent.press(lessChip());
    });
    expect(lessChip().props.accessibilityState?.selected).toBe(true);
    expect(moreChip().props.accessibilityState?.selected).toBe(false);

    // 再选「偏多」→ 自动取消「偏少」
    await act(async () => {
      fireEvent.press(moreChip());
    });
    expect(lessChip().props.accessibilityState?.selected).toBe(false);
    expect(moreChip().props.accessibilityState?.selected).toBe(true);

    // 「高蛋白」可与之多选共存
    await act(async () => {
      fireEvent.press(highProteinChip());
    });
    expect(moreChip().props.accessibilityState?.selected).toBe(true);
    expect(highProteinChip().props.accessibilityState?.selected).toBe(true);
  });

  it('copies yesterday foods into today when today has nothing logged', async () => {
    const yesterdayEntry = makeEntry({
      id: 'entry-yesterday',
      date: shiftLocalDate(TODAY_DATE, -1),
      foodItems: [oatsItem, eggItem],
    });

    const { getByText } = await renderCard({
      initialEntry: null,
      recentEntries: [yesterdayEntry],
    });

    // 今日暂无食物
    expect(getByText('还没有记录今日饮食')).toBeTruthy();

    fireEvent.press(getByText('今日营养'));

    // 展示「沿用昨日」按钮并一键导入
    await act(async () => {
      fireEvent.press(getByText(/沿用昨日/));
    });

    // 370 kcal / 蛋白 16g（300+70 kcal，10+6 g）
    expect(getByText(/^370 \/ \d+ kcal$/)).toBeTruthy();
    expect(getByText(/^16\/\d+g$/)).toBeTruthy();
    expect(getByText('燕麦粥')).toBeTruthy();
    expect(getByText('鸡蛋')).toBeTruthy();

    // 收起后折叠态同步展示导入后的热量与三列宏量
    fireEvent.press(getByText('今日营养'));
    expect(getByText('370')).toBeTruthy();
    expect(getByText(/^16\/\d+g$/)).toBeTruthy();
  });

  it('auto-persists immediately with local todayDate and full totals when mutating, with no manual save button', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });
    const savedEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
      statusTags: ['high_protein'],
      updatedAt: '2025-03-10T13:00:00.000Z',
    });

    mockedUpsertNutritionByDate.mockResolvedValueOnce(savedEntry);

    const { getByText, getByLabelText, queryByTestId, props } = await renderCard({
      initialEntry: todayEntry,
    });

    fireEvent.press(getByText('今日营养'));
    // Decision #4: redundant bottom manual Save button is removed
    expect(queryByTestId('save-nutrition-button')).toBeNull();

    // Toggling a status tag immediately auto-persists without any manual save click
    fireEvent.press(getByLabelText(/高蛋白/));

    await waitFor(() =>
      expect(mockedUpsertNutritionByDate).toHaveBeenCalledTimes(1),
    );

    const [dbArg, payload] = mockedUpsertNutritionByDate.mock.calls[0];

    expect(dbArg).toBe(mockDb);
    // Uses props.todayDate (local YYYY-MM-DD), never UTC new Date().toISOString()
    expect(payload.date).toBe(TODAY_DATE);
    expect(payload.totalCalories).toBe(200);
    expect(payload.totalProtein).toBe(30);
    expect(payload.totalCarbs).toBe(10);
    expect(payload.totalFat).toBe(5);
    expect(payload.statusTags).toContain('high_protein');
    expect(payload.foodItems).toHaveLength(1);
    expect(payload.foodItems[0]).toMatchObject({
      id: 'food-chicken',
      foodId: 'chicken-breast',
      quantity: 1,
      unitCalories: 200,
      unitProtein: 30,
    });

    await waitFor(() =>
      expect(props.onEntrySaved).toHaveBeenCalledWith(savedEntry),
    );
  });

  it('shows inline retry banner when auto-save fails and recovers on Retry', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });
    const savedEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
      statusTags: ['high_protein'],
      updatedAt: '2025-03-10T14:00:00.000Z',
    });

    mockedUpsertNutritionByDate.mockRejectedValueOnce(new Error('sqlite busy'));
    mockedUpsertNutritionByDate.mockResolvedValueOnce(savedEntry);

    const { getByText, getByLabelText, getByTestId, queryByTestId } = await renderCard({
      initialEntry: todayEntry,
    });

    fireEvent.press(getByText('今日营养'));
    fireEvent.press(getByLabelText(/高蛋白/));

    await waitFor(() =>
      expect(getByTestId('nutrition-save-error-banner')).toBeTruthy(),
    );
    expect(getByText('自动保存失败，请点击重试。')).toBeTruthy();

    fireEvent.press(getByTestId('nutrition-retry-save-button'));

    await waitFor(() =>
      expect(mockedUpsertNutritionByDate).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(queryByTestId('nutrition-save-error-banner')).toBeNull(),
    );
    expect(getByText('已自动保存')).toBeTruthy();
  });

  it('auto-persists food removal, shows 9s Undo banner, and persists restored foods on Undo', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });

    mockedUpsertNutritionByDate.mockImplementation(async (_db, payload) =>
      makeEntry({
        id: 'entry-today',
        date: payload.date,
        foodItems: payload.foodItems ?? [],
        updatedAt: `2025-03-10T15:00:0${mockedUpsertNutritionByDate.mock.calls.length}.000Z`,
      }),
    );

    const { getByText, getByLabelText, getByTestId, queryByText } = await renderCard({
      initialEntry: todayEntry,
    });

    fireEvent.press(getByText('今日营养'));
    expect(getByText('鸡胸肉')).toBeTruthy();

    // Remove food -> immediate SQLite auto-save with empty list + Undo banner
    fireEvent.press(getByLabelText('移除 鸡胸肉'));

    await waitFor(() =>
      expect(mockedUpsertNutritionByDate).toHaveBeenCalledTimes(1),
    );
    expect(mockedUpsertNutritionByDate.mock.calls[0][1].foodItems).toHaveLength(0);
    expect(queryByText('鸡胸肉')).toBeNull();
    expect(getByTestId('nutrition-undo-banner')).toBeTruthy();

    // Press Undo -> restores chickenItem AND auto-persists restored list to SQLite
    fireEvent.press(getByTestId('nutrition-undo-button'));

    await waitFor(() =>
      expect(mockedUpsertNutritionByDate).toHaveBeenCalledTimes(2),
    );
    expect(mockedUpsertNutritionByDate.mock.calls[1][1].foodItems).toHaveLength(1);
    expect(mockedUpsertNutritionByDate.mock.calls[1][1].foodItems[0].id).toBe('food-chicken');
    expect(getByText('鸡胸肉')).toBeTruthy();
  });

  it('auto-dismisses the Undo banner after 9 seconds', async () => {
    jest.useFakeTimers();
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });
    mockedUpsertNutritionByDate.mockResolvedValue(
      makeEntry({ id: 'entry-today', date: TODAY_DATE, foodItems: [] }),
    );

    const { getByText, getByLabelText, getByTestId, queryByTestId } = await renderCard({
      initialEntry: todayEntry,
    });

    fireEvent.press(getByText('今日营养'));
    await act(async () => {
      fireEvent.press(getByLabelText('移除 鸡胸肉'));
    });

    expect(getByTestId('nutrition-undo-banner')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(8900);
    });
    expect(getByTestId('nutrition-undo-banner')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(queryByTestId('nutrition-undo-banner')).toBeNull();
  });

  it('parses an AI meal sentence, adds foods, shows undo, and removes the batch on undo', async () => {
    mockedIsAIConfigured.mockReturnValue(true);
    mockedRequestNutritionParse.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'ai-chicken-1',
            foodId: 'ai-chicken',
            name: '鸡胸肉',
            foodName: '鸡胸肉',
            nameZh: '鸡胸肉',
            nameEn: 'Chicken Breast',
            grams: 200,
            amount: 200,
            amountGrams: 200,
            weightGrams: 200,
            unit: 'g',
            serving: '200g',
            quantity: 1,
            calories: 330,
            kcal: 330,
            unitCalories: 330,
            protein: 62,
            proteinG: 62,
            unitProtein: 62,
            carbs: 0,
            carbsG: 0,
            unitCarbs: 0,
            fat: 7,
            fatG: 7,
            unitFat: 7,
            isCustom: true,
          },
        ],
        suggestedTags: ['high_protein'],
      },
    });

    const { getByText, getByTestId, queryByText } = await renderCard();

    fireEvent.press(getByText('今日营养'));

    fireEvent.changeText(getByTestId('ai-meal-parse-input'), '200g鸡胸肉');
    fireEvent.press(getByTestId('ai-meal-parse-button'));

    await waitFor(() => expect(getByText('鸡胸肉')).toBeTruthy());
    expect(getByText('330 kcal')).toBeTruthy();
    expect(getByText(/^330 \/ \d+ kcal$/)).toBeTruthy();
    expect(getByText(/^62\/\d+g$/)).toBeTruthy();
    expect(getByTestId('ai-meal-undo-button')).toBeTruthy();

    fireEvent.press(getByTestId('ai-meal-undo-button'));

    await waitFor(() => expect(queryByText('鸡胸肉')).toBeNull());
  });

  it('edits quantity inline and doubles calories when selecting the 200g quick value', async () => {
    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });

    const { getByText, getByLabelText } = await renderCard({
      initialEntry: todayEntry,
    });

    fireEvent.press(getByText('今日营养'));

    // 初始 100g / 200 kcal
    expect(getByText('200 kcal')).toBeTruthy();

    // 点击份量胶囊（100g）展开内联编辑器
    fireEvent.press(getByText('100g'));

    // 点击快捷 200g 按钮
    await act(async () => {
      fireEvent.press(getByLabelText('200g'));
    });

    // 份量翻倍，热量由 200 kcal 变为 400 kcal
    expect(getByText('400 kcal')).toBeTruthy();
  });

  it('lets web users attach a compressed photo, parse it with image payload, and clears the photo after success', async () => {
    setPlatformOS('web');
    mockedIsAIConfigured.mockReturnValue(true);

    const compressedPhoto = {
      base64: 'ZmFrZS1qcGVnLWJhc2U2NA==',
      mimeType: 'image/jpeg' as const,
      previewDataUrl: 'data:image/jpeg;base64,ZmFrZS1qcGVnLWJhc2U2NA==',
      sizeBytes: 150 * 1024,
      width: 800,
      height: 600,
    };

    mockedCompressWebImageFile.mockResolvedValueOnce(compressedPhoto);
    mockedRequestNutritionParse.mockResolvedValueOnce({
      data: {
        items: [
          {
            id: 'ai-photo-chicken-1',
            foodId: 'ai-photo-chicken',
            name: '鸡胸肉',
            foodName: '鸡胸肉',
            nameZh: '鸡胸肉',
            nameEn: 'Chicken Breast',
            grams: 200,
            amount: 200,
            amountGrams: 200,
            weightGrams: 200,
            unit: 'g',
            serving: '200g',
            quantity: 1,
            calories: 330,
            kcal: 330,
            unitCalories: 330,
            protein: 62,
            proteinG: 62,
            unitProtein: 62,
            carbs: 0,
            carbsG: 0,
            unitCarbs: 0,
            fat: 7,
            fatG: 7,
            unitFat: 7,
            isCustom: true,
          },
        ],
        suggestedTags: ['high_protein'],
      },
    });

    const {
      getByText,
      getByTestId,
      queryByText,
      UNSAFE_getByType,
      UNSAFE_queryByType,
    } = await renderCard();

    fireEvent.press(getByText('今日营养'));
    expect(getByTestId('ai-meal-photo-button')).toBeTruthy();

    const fileInput = UNSAFE_getByType('input' as any);
    const fakeFile = { name: 'meal.jpg', type: 'image/jpeg', size: 1024 };

    await act(async () => {
      fireEvent(fileInput, 'change', {
        target: { files: [fakeFile], value: 'meal.jpg' },
      });
      await Promise.resolve();
    });

    expect(mockedCompressWebImageFile).toHaveBeenCalledWith(fakeFile);
    expect(getByText('已选 1 张照片')).toBeTruthy();
    expect(getByText('已压缩 150 KB')).toBeTruthy();

    const thumbnail = UNSAFE_getByType(Image as any);
    expect(thumbnail.props.source).toEqual({
      uri: compressedPhoto.previewDataUrl,
    });

    fireEvent.changeText(getByTestId('ai-meal-parse-input'), '少油');
    fireEvent.press(getByTestId('ai-meal-parse-button'));

    await waitFor(() => expect(getByText(/识图添加/)).toBeTruthy());

    expect(mockedRequestNutritionParse).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '少油',
        imageBase64: compressedPhoto.base64,
        imageMimeType: 'image/jpeg',
      }),
    );
    expect(getByText('鸡胸肉')).toBeTruthy();
    expect(getByText('330 kcal')).toBeTruthy();
    expect(getByTestId('ai-meal-undo-button')).toBeTruthy();

    // 解析成功后清空已附加照片
    expect(queryByText('已选 1 张照片')).toBeNull();
    expect(queryByText('已压缩 150 KB')).toBeNull();
    expect(UNSAFE_queryByType(Image as any)).toBeNull();
  });

  it('shows a friendly 25 MB limit error without crashing or clearing existing foods', async () => {
    setPlatformOS('web');
    mockedIsAIConfigured.mockReturnValue(true);

    mockedCompressWebImageFile.mockRejectedValueOnce(
      new ImageCompressionError(
        'FILE_TOO_LARGE',
        '图片文件过大，请选择 25MB 以内的图片',
      ),
    );

    const todayEntry = makeEntry({
      id: 'entry-today',
      date: TODAY_DATE,
      foodItems: [chickenItem],
    });

    const {
      getByText,
      getByTestId,
      queryByText,
      UNSAFE_getByType,
    } = await renderCard({ initialEntry: todayEntry });

    fireEvent.press(getByText('今日营养'));

    expect(getByTestId('ai-meal-photo-button')).toBeTruthy();
    expect(getByText('鸡胸肉')).toBeTruthy();

    const fileInput = UNSAFE_getByType('input' as any);
    const fakeFile = {
      name: 'huge.jpg',
      type: 'image/jpeg',
      size: 30 * 1024 * 1024,
    };

    await act(async () => {
      fireEvent(fileInput, 'change', {
        target: { files: [fakeFile], value: 'huge.jpg' },
      });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(getByText('图片超过 25 MB，请换一张再试。')).toBeTruthy(),
    );

    // 不崩溃且已有食物保留
    expect(getByText('今日营养')).toBeTruthy();
    expect(getByText('鸡胸肉')).toBeTruthy();
    expect(getByText('200 kcal')).toBeTruthy();
    expect(queryByText('已选 1 张照片')).toBeNull();
    expect(queryByText(/已压缩/)).toBeNull();
  });

  it('keeps exact 100g when editing a 230g dish instead of rounding to 92g', async () => {
    const stirFryItem: NutritionFoodLogItem = {
      id: 'food-stir-fry',
      nameZh: '小炒牛肉',
      nameEn: 'Stir-fried Beef',
      serving: '230g',
      quantity: 1,
      unitCalories: 460,
      unitProtein: 36,
      unitCarbs: 10,
      unitFat: 28,
      isCustom: true,
    };

    const { getByText, getByTestId, queryByText } = await renderCard({
      initialEntry: makeEntry({
        id: 'entry-today',
        date: TODAY_DATE,
        foodItems: [stirFryItem],
      }),
    });

    fireEvent.press(getByText('今日营养'));
    fireEvent.press(getByText('230g'));

    fireEvent.changeText(getByTestId('qty-input-food-stir-fry'), '100');
    await act(async () => {
      fireEvent.press(getByText('确定'));
    });

    expect(getByText('100g')).toBeTruthy();
    expect(queryByText('92g')).toBeNull();
    expect(getByText('200 kcal')).toBeTruthy();
  });

  it('keeps macro inputs hidden by default and recalculates calories when fat is fine-tuned', async () => {
    const dishItem: NutritionFoodLogItem = {
      id: 'food-dish',
      nameZh: '宫保鸡丁',
      nameEn: 'Kung Pao Chicken',
      serving: '230g',
      quantity: 1,
      unitCalories: 418,
      unitProtein: 28,
      unitCarbs: 18,
      unitFat: 26,
      isCustom: true,
    };

    const { getByText, getByTestId, queryByTestId } = await renderCard({
      initialEntry: makeEntry({
        id: 'entry-today',
        date: TODAY_DATE,
        foodItems: [dishItem],
      }),
    });

    fireEvent.press(getByText('今日营养'));
    fireEvent.press(getByText('230g'));

    // 默认折叠，不展示蛋白/碳水/脂肪输入框
    expect(queryByTestId('macro-fat-input-food-dish')).toBeNull();

    // 展开「微调营养素」，将脂肪从 26g 调整为 10g
    fireEvent.press(getByTestId('macro-editor-toggle-food-dish'));
    fireEvent.changeText(getByTestId('macro-fat-input-food-dish'), '10');
    await act(async () => {
      fireEvent.press(getByTestId('macro-editor-apply-food-dish'));
    });

    // 热量自动按 4/4/9 重算：28*4 + 18*4 + 10*9 = 274 kcal
    expect(getByText('274 kcal')).toBeTruthy();
    expect(getByText(/F10/)).toBeTruthy();
  });

  it('lets AI adjust an existing food item fat in place and restores previous totals on undo', async () => {
    mockedIsAIConfigured.mockReturnValue(true);

    const dishItem: NutritionFoodLogItem = {
      id: 'food-dish',
      nameZh: '宫保鸡丁',
      nameEn: 'Kung Pao Chicken',
      serving: '230g',
      quantity: 1,
      unitCalories: 420,
      unitProtein: 28,
      unitCarbs: 18,
      unitFat: 26,
      isCustom: true,
    };

    mockedRequestNutritionParse.mockResolvedValueOnce({
      data: {
        items: [],
        updates: [
          {
            targetId: 'food-dish',
            totalFat: 16,
            totalCalories: 330,
            reason: '按少油扣减 10g 脂肪',
          },
        ],
        removeIds: [],
        suggestedTags: [],
      },
    });

    const { getByText, getByTestId, queryAllByText } = await renderCard({
      initialEntry: makeEntry({
        id: 'entry-today',
        date: TODAY_DATE,
        foodItems: [dishItem],
      }),
    });

    fireEvent.press(getByText('今日营养'));
    fireEvent.changeText(
      getByTestId('ai-meal-parse-input'),
      '把宫保鸡丁的脂肪减掉10g，实际少油',
    );
    fireEvent.press(getByTestId('ai-meal-parse-button'));

    await waitFor(() => expect(getByText('330 kcal')).toBeTruthy());

    // 确认把当前已记录食物列表传给了后端
    expect(mockedRequestNutritionParse).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '把宫保鸡丁的脂肪减掉10g，实际少油',
        existingItems: [
          expect.objectContaining({
            id: 'food-dish',
            nameZh: '宫保鸡丁',
            totalCalories: 420,
            totalFat: 26,
          }),
        ],
      }),
    );

    // 原地更新，未重复添加第二条宫保鸡丁
    expect(queryAllByText('宫保鸡丁')).toHaveLength(1);
    expect(getByText(/AI 已调整 1 项（-90 kcal · 脂肪 -10g）/)).toBeTruthy();

    // 点击撤销恢复原始热量和脂肪
    fireEvent.press(getByTestId('ai-meal-undo-button'));
    await waitFor(() => expect(getByText('420 kcal')).toBeTruthy());
    expect(getByText(/F26/)).toBeTruthy();
  });
});
