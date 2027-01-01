import {
  getExerciseRoleLabel,
  getLiftFamilyLabel,
  getPhaseLabel,
  isChineseLanguage,
} from './domainLabels';

describe('domainLabels', () => {
  it('detects Chinese vs English from booleans and locale tags', () => {
    expect(isChineseLanguage(true)).toBe(true);
    expect(isChineseLanguage(false)).toBe(false);
    expect(isChineseLanguage('zh')).toBe(true);
    expect(isChineseLanguage('zh-CN')).toBe(true);
    expect(isChineseLanguage('ZH-Hans')).toBe(true);
    expect(isChineseLanguage('en')).toBe(false);
    expect(isChineseLanguage('en-US')).toBe(false);
    expect(isChineseLanguage(undefined)).toBe(true);
  });

  it('returns bilingual full and short cycle phase labels for all CyclePhase values', () => {
    expect(getPhaseLabel('entry', true)).toBe('适应期');
    expect(getPhaseLabel('accumulation', 'zh-CN')).toBe('累积期');
    expect(getPhaseLabel('intensification', 'en-US')).toBe('Intensification');
    expect(getPhaseLabel('deload', false)).toBe('Deload');
    expect(getPhaseLabel('peak', true)).toBe('冲顶期');
    expect(getPhaseLabel('test', true)).toBe('测试期');
    expect(getPhaseLabel('maintenance', 'zh-CN')).toBe('维持期');
    expect(getPhaseLabel('maintenance', false, { short: true })).toBe('Maint.');

    expect(getPhaseLabel('accumulation', true, { short: true })).toBe('累积');
    expect(getPhaseLabel('accumulation', false, { short: true })).toBe('Accum.');
    expect(getPhaseLabel('intensification', 'en', { short: true })).toBe('Intens.');
    expect(getPhaseLabel('unknown_phase', true)).toBe('unknown_phase');
    expect(getPhaseLabel(null, true)).toBe('');
  });

  it('returns bilingual full and short exercise role labels', () => {
    expect(getExerciseRoleLabel('competition', true)).toBe('主项');
    expect(getExerciseRoleLabel('competition', false)).toBe('Main Lift');
    expect(getExerciseRoleLabel('competition', false, { short: true })).toBe('Main');
    expect(getExerciseRoleLabel('variation', 'en-US', { short: true })).toBe('Var.');
    expect(getExerciseRoleLabel('accessory', 'zh-CN')).toBe('辅助');
    expect(getExerciseRoleLabel('accessory', false, { short: true })).toBe('Acc.');
    expect(getExerciseRoleLabel(undefined, false)).toBe('');
  });

  it('returns bilingual lift family and category labels across all LiftFamily values and extras', () => {
    expect(getLiftFamilyLabel('squat', true)).toBe('深蹲');
    expect(getLiftFamilyLabel('bench', 'en-US')).toBe('Bench');
    expect(getLiftFamilyLabel('deadlift', true, { category: true })).toBe('硬拉类');
    expect(getLiftFamilyLabel('upper', true)).toBe('上肢');
    expect(getLiftFamilyLabel('lower', false)).toBe('Lower Body');
    expect(getLiftFamilyLabel('core', true, { category: true })).toBe('核心类');
    expect(getLiftFamilyLabel('accessory', true, { category: true })).toBe('辅助类');
    expect(getLiftFamilyLabel('generic', false)).toBe('General');
    expect(getLiftFamilyLabel('back', true)).toBe('背部');
    expect(getLiftFamilyLabel('other', false)).toBe('Other');
    expect(getLiftFamilyLabel('SQUAT', true)).toBe('深蹲');
    expect(getLiftFamilyLabel('custom_lift', false)).toBe('custom_lift');
    expect(getLiftFamilyLabel(null, true)).toBe('');
  });
});
