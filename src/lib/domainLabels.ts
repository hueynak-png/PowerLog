import type { CyclePhase, ExerciseRole, FormLiftFamily, LiftFamily } from '@/src/domain/types';

export type BigThreeLiftFamily = 'squat' | 'bench' | 'deadlift';
export type AnyLiftFamily = LiftFamily | FormLiftFamily | string;

interface BilingualLabel {
  readonly zh: string;
  readonly en: string;
  readonly shortZh?: string;
  readonly shortEn?: string;
}

interface LiftFamilyBilingualLabel extends BilingualLabel {
  readonly categoryZh: string;
  readonly categoryEn: string;
}

export const CYCLE_PHASE_LABELS: Readonly<Record<CyclePhase, BilingualLabel>> = {
  entry: { zh: '适应期', en: 'Entry', shortZh: '适应', shortEn: 'Entry' },
  accumulation: { zh: '累积期', en: 'Accumulation', shortZh: '累积', shortEn: 'Accum.' },
  intensification: { zh: '强化期', en: 'Intensification', shortZh: '强化', shortEn: 'Intens.' },
  deload: { zh: '减载期', en: 'Deload', shortZh: '减载', shortEn: 'Deload' },
  peak: { zh: '冲顶期', en: 'Peak', shortZh: '冲顶', shortEn: 'Peak' },
  test: { zh: '测试期', en: 'Test', shortZh: '测试', shortEn: 'Test' },
  maintenance: { zh: '维持期', en: 'Maintenance', shortZh: '维持', shortEn: 'Maint.' },
};

export const EXERCISE_ROLE_LABELS: Readonly<Record<ExerciseRole, BilingualLabel>> = {
  competition: { zh: '主项', en: 'Main Lift', shortZh: '主项', shortEn: 'Main' },
  variation: { zh: '变式', en: 'Variation', shortZh: '变式', shortEn: 'Var.' },
  accessory: { zh: '辅助', en: 'Accessory', shortZh: '辅助', shortEn: 'Acc.' },
};

export const LIFT_FAMILY_LABELS: Readonly<Record<LiftFamily | 'generic', LiftFamilyBilingualLabel>> = {
  squat: { zh: '深蹲', en: 'Squat', categoryZh: '深蹲类', categoryEn: 'Squat' },
  bench: { zh: '卧推', en: 'Bench', categoryZh: '卧推类', categoryEn: 'Bench' },
  deadlift: { zh: '硬拉', en: 'Deadlift', categoryZh: '硬拉类', categoryEn: 'Deadlift' },
  upper: { zh: '上肢', en: 'Upper Body', categoryZh: '上肢类', categoryEn: 'Upper' },
  lower: { zh: '下肢', en: 'Lower Body', categoryZh: '下肢类', categoryEn: 'Lower' },
  core: { zh: '核心', en: 'Core', categoryZh: '核心类', categoryEn: 'Core' },
  accessory: { zh: '辅助', en: 'Accessory', categoryZh: '辅助类', categoryEn: 'Accessory' },
  generic: { zh: '通用', en: 'General', categoryZh: '通用', categoryEn: 'General' },
};

const EXTRA_LIFT_FAMILY_LABELS: Readonly<Record<string, LiftFamilyBilingualLabel>> = {
  back: { zh: '背部', en: 'Back', categoryZh: '背部类', categoryEn: 'Back' },
  push: { zh: '推举', en: 'Push', categoryZh: '推举类', categoryEn: 'Push' },
  pull: { zh: '拉类', en: 'Pull', categoryZh: '拉类', categoryEn: 'Pull' },
  other: { zh: '其他', en: 'Other', categoryZh: '其他', categoryEn: 'Other' },
};

export const isChineseLanguage = (localeOrIsZh: boolean | string | null | undefined): boolean => {
  if (typeof localeOrIsZh === 'boolean') return localeOrIsZh;
  if (!localeOrIsZh) return true;
  return localeOrIsZh.toLowerCase().startsWith('zh');
};

export const getPhaseLabel = (
  phase: CyclePhase | string | null | undefined,
  localeOrIsZh: boolean | string = true,
  options?: { short?: boolean },
): string => {
  if (!phase) return '';
  const entry = CYCLE_PHASE_LABELS[phase as CyclePhase];
  if (!entry) return String(phase);
  const zh = isChineseLanguage(localeOrIsZh);
  if (options?.short) {
    return zh ? (entry.shortZh ?? entry.zh) : (entry.shortEn ?? entry.en);
  }
  return zh ? entry.zh : entry.en;
};

export const getExerciseRoleLabel = (
  role: ExerciseRole | string | null | undefined,
  localeOrIsZh: boolean | string = true,
  options?: { short?: boolean },
): string => {
  if (!role) return '';
  const entry = EXERCISE_ROLE_LABELS[role as ExerciseRole];
  if (!entry) return String(role);
  const zh = isChineseLanguage(localeOrIsZh);
  if (options?.short) {
    return zh ? (entry.shortZh ?? entry.zh) : (entry.shortEn ?? entry.en);
  }
  return zh ? entry.zh : entry.en;
};

export const getLiftFamilyLabel = (
  liftFamily: AnyLiftFamily | null | undefined,
  localeOrIsZh: boolean | string = true,
  options?: { category?: boolean },
): string => {
  if (!liftFamily) return '';
  const normalized = String(liftFamily).toLowerCase();
  const entry =
    LIFT_FAMILY_LABELS[normalized as keyof typeof LIFT_FAMILY_LABELS] ??
    EXTRA_LIFT_FAMILY_LABELS[normalized];
  if (!entry) return String(liftFamily);
  const zh = isChineseLanguage(localeOrIsZh);
  if (options?.category) {
    return zh ? entry.categoryZh : entry.categoryEn;
  }
  return zh ? entry.zh : entry.en;
};
