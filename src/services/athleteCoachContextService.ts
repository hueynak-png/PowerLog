export interface AthleteCoachProfile {
  enabled: boolean;
  phaseAndGoal: string;
  injuryStatus: string;
  blacklistExercises: string;
  whitelistExercises: string;
  rpeDeloadRules: string;
}

import {
  getScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

const STORAGE_KEY = 'ironbase-athlete-coach-ssot';

export const OWNER_PERSONAL_ATHLETE_COACH_PROFILE: AthleteCoachProfile = {
  enabled: true,
  phaseAndGoal:
    '当前约 90 kg（90–93 kg 减脂/体成分重组期），V2 动态三日微周期（W20–W23 减脂保强度版）。热量缺口下优先保主项强度与神经适应，大肌群 8–14 组/周，削减冗余辅助容量；蛋白 165–200 g/天，每日 10,000 步 NEAT。',
  injuryStatus:
    '下背伤病症状导向分级渐进期（W19 SSB 105kg×6×3 与直腿硬拉 115kg×6 顺利落地；W20 进入反应式减载释放疲劳，严控 RPE 5.5–6.0）。V2 周期将 SSB 深蹲（Day 1）与直腿硬拉（Day 2）前置至第 2 项以保核心稳定；一旦出现下背紧绷或次日延迟酸胀，立即降重或退回腰带深蹲与纯孤立器械。',
  blacklistExercises:
    '传统大重量硬拉 (Conventional Heavy Deadlift)、极重大负荷髋铰链、普通腿举 (Leg Press)、哈克深蹲 (Hack Squat)、重负荷臀推 (Heavy Hip Thrust)、杠铃划船 (Barbell Row)、保加利亚分腿蹲 (Bulgarian Split Squat)',
  whitelistExercises:
    '腰带深蹲 (Belt Squat)、SSB 安全杠深蹲 (Safety Bar Squat)、高杠深蹲(分级控制)、直腿硬拉(轻中负荷分级渐进 RPE ≤ 7.5)、坐姿腿屈伸、坐姿/卧式腿弯举、髋内收/外展机、胸托划船、海豹划船、Dead Bug / Bird Dog',
  rpeDeloadRules:
    '主项锚定 RPE 7–8（2–3 RIR），热身组不计入有效组与吨位。若主项连续出现 RPE ≥ 8.5 或疲劳漂移，强制触发反应式减载：有效组数削减 40%–50%，负荷降低 10%–15%，目标 RPE 回调至 5.5–6.5。',
};

export const DEFAULT_ATHLETE_COACH_PROFILE: AthleteCoachProfile = {
  enabled: false,
  phaseAndGoal: '',
  injuryStatus: '',
  blacklistExercises: '',
  whitelistExercises: '',
  rpeDeloadRules: '',
};

export function getAthleteCoachProfile(): AthleteCoachProfile {
  try {
    const raw = getScopedLocalStorageItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ATHLETE_COACH_PROFILE };
    const parsed = JSON.parse(raw) as Partial<AthleteCoachProfile>;
    return {
      enabled:
        typeof parsed.enabled === 'boolean'
          ? parsed.enabled
          : DEFAULT_ATHLETE_COACH_PROFILE.enabled,
      phaseAndGoal:
        typeof parsed.phaseAndGoal === 'string'
          ? parsed.phaseAndGoal
          : DEFAULT_ATHLETE_COACH_PROFILE.phaseAndGoal,
      injuryStatus:
        typeof parsed.injuryStatus === 'string'
          ? parsed.injuryStatus
          : DEFAULT_ATHLETE_COACH_PROFILE.injuryStatus,
      blacklistExercises:
        typeof parsed.blacklistExercises === 'string'
          ? parsed.blacklistExercises
          : DEFAULT_ATHLETE_COACH_PROFILE.blacklistExercises,
      whitelistExercises:
        typeof parsed.whitelistExercises === 'string'
          ? parsed.whitelistExercises
          : DEFAULT_ATHLETE_COACH_PROFILE.whitelistExercises,
      rpeDeloadRules:
        typeof parsed.rpeDeloadRules === 'string'
          ? parsed.rpeDeloadRules
          : DEFAULT_ATHLETE_COACH_PROFILE.rpeDeloadRules,
    };
  } catch {
    return { ...DEFAULT_ATHLETE_COACH_PROFILE };
  }
}

export function saveAthleteCoachProfile(profile: AthleteCoachProfile): AthleteCoachProfile {
  const next: AthleteCoachProfile = { ...profile };
  try {
    setScopedLocalStorageItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota/private mode errors
  }
  return next;
}

export function resetAthleteCoachProfile(): AthleteCoachProfile {
  return saveAthleteCoachProfile({ ...DEFAULT_ATHLETE_COACH_PROFILE });
}

export function parseBlacklistArray(blacklistText: string): string[] {
  return blacklistText
    .split(/[、,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildAthleteCoachContextPrompt(
  profile: AthleteCoachProfile = getAthleteCoachProfile(),
): string | undefined {
  if (!profile.enabled) return undefined;
  const parts: string[] = [];

  if (profile.phaseAndGoal.trim()) {
    parts.push(`[阶段与周期目标] ${profile.phaseAndGoal.trim()}`);
  }
  if (profile.injuryStatus.trim()) {
    parts.push(`[伤病状态与分级准则] ${profile.injuryStatus.trim()}`);
  }
  if (profile.blacklistExercises.trim()) {
    parts.push(
      `[严格禁用黑名单 — 100% 禁止推荐或编排] ${profile.blacklistExercises.trim()}`,
    );
  }
  if (profile.whitelistExercises.trim()) {
    parts.push(`[优先白名单替代动作] ${profile.whitelistExercises.trim()}`);
  }
  if (profile.rpeDeloadRules.trim()) {
    parts.push(`[RPE 锚点与反应式减载红线] ${profile.rpeDeloadRules.trim()}`);
  }

  if (parts.length === 0) return undefined;
  return parts.join('\n').slice(0, 3800);
}
