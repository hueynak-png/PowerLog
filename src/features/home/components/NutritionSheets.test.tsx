import React from 'react';
import { render } from '@testing-library/react-native';

import i18n from '@/src/i18n';
import type { NutritionFoodLogItem } from '@/src/domain/types';
import { FoodPickerSheet } from './FoodPickerSheet';
import { NutritionTargetSheet } from './NutritionTargetSheet';

jest.mock('@/src/theme/motion', () => {
  const actual = jest.requireActual('@/src/theme/motion');
  return {
    ...actual,
    useReducedMotion: () => true,
  };
});

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
  triggerHapticSuccess: jest.fn(),
  triggerHapticWarning: jest.fn(),
}));

describe('NutritionTargetSheet & FoodPickerSheet', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders NutritionTargetSheet with canonical SheetHeader and SegmentedSlider controls', () => {
    const screen = render(
      <NutritionTargetSheet
        visible
        isZh={false}
        profile={null}
        latestBodyweightKg={75}
        onSaveTargets={jest.fn(() => Promise.resolve())}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('nutrition-target-header')).toBeTruthy();
    expect(screen.getByTestId('nutrition-goal')).toBeTruthy();
    expect(screen.getByTestId('nutrition-cycling')).toBeTruthy();
    expect(screen.getByTestId('nutrition-rollover')).toBeTruthy();
    expect(screen.getByTestId('nutrition-target-mode')).toBeTruthy();
    expect(screen.getByText('Nutrition Targets')).toBeTruthy();
  });

  it('renders FoodPickerSheet with SheetHeader and localized English summary', () => {
    const selected: NutritionFoodLogItem[] = [
      {
        id: 'chicken-1',
        foodId: 'chicken-breast',
        nameEn: 'Chicken Breast',
        nameZh: '鸡胸肉',
        serving: '100g',
        quantity: 1,
        unitCalories: 165,
        unitProtein: 31,
        unitCarbs: 0,
        unitFat: 3.6,
      },
    ];

    const screen = render(
      <FoodPickerSheet
        visible
        isZh={false}
        selectedItems={selected}
        recentFoods={[]}
        onAddCatalogFood={jest.fn()}
        onAddRecentFood={jest.fn()}
        onCreateCustomFood={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('food-picker-header')).toBeTruthy();
    expect(screen.getByText('Add Food')).toBeTruthy();
    expect(screen.getByText('1 selected · 165 kcal · Protein 31g')).toBeTruthy();
    expect(screen.queryByText(/蛋白 \d+/)).toBeNull();
  });
});
