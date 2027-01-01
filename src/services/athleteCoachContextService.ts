export interface AthleteCoachProfile {
  enabled: boolean;
  phaseAndGoal: string;
  injuryStatus: string;
  blacklistExercises: string;
  whitelistExercises: string;
  rpeDeloadRules: string;
}

import { getActiveDatabase } from '@/src/db/database';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  getScopedLocalStorageItem,
  scopedStorageKey,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';
import type {
  NutritionCyclingMode,
  NutritionGoal,
  NutritionRolloverMode,
  Profile,
} from '@/src/domain/types';
import { resolveFullMacroTargets } from '@/src/lib/nutrition';

const STORAGE_KEY = 'ironbase-athlete-coach-ssot';
const COACH_PROFILE_ROW_ID = 'default';
const MAX_ATHLETE_COACH_CONTEXT_CHARS = 3800;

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

interface AthleteCoachProfileRow {
  id: string;
  enabled: number;
  phase_and_goal: string;
  injury_status: string;
  blacklist_exercises: string;
  whitelist_exercises: string;
  rpe_deload_rules: string;
  updated_at: string;
}

let cachedScope: string | null = null;
let cachedProfile: AthleteCoachProfile | null = null;

const getCurrentCoachScope = (): string => scopedStorageKey(STORAGE_KEY);

const normalizeCoachProfile = (raw: Partial<AthleteCoachProfile> | null | undefined): AthleteCoachProfile => ({
  enabled:
    typeof raw?.enabled === 'boolean'
      ? raw.enabled
      : DEFAULT_ATHLETE_COACH_PROFILE.enabled,
  phaseAndGoal:
    typeof raw?.phaseAndGoal === 'string'
      ? raw.phaseAndGoal
      : DEFAULT_ATHLETE_COACH_PROFILE.phaseAndGoal,
  injuryStatus:
    typeof raw?.injuryStatus === 'string'
      ? raw.injuryStatus
      : DEFAULT_ATHLETE_COACH_PROFILE.injuryStatus,
  blacklistExercises:
    typeof raw?.blacklistExercises === 'string'
      ? raw.blacklistExercises
      : DEFAULT_ATHLETE_COACH_PROFILE.blacklistExercises,
  whitelistExercises:
    typeof raw?.whitelistExercises === 'string'
      ? raw.whitelistExercises
      : DEFAULT_ATHLETE_COACH_PROFILE.whitelistExercises,
  rpeDeloadRules:
    typeof raw?.rpeDeloadRules === 'string'
      ? raw.rpeDeloadRules
      : DEFAULT_ATHLETE_COACH_PROFILE.rpeDeloadRules,
});

const readLegacyLocalStorageCoachProfile = (): AthleteCoachProfile | null => {
  try {
    const raw = getScopedLocalStorageItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AthleteCoachProfile>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeCoachProfile(parsed);
  } catch {
    return null;
  }
};

const writeCoachProfileRow = async (
  db: PowerLogDatabase,
  profile: AthleteCoachProfile,
): Promise<void> => {
  await db.runAsync(
    `INSERT INTO athlete_coach_profile (
      id, enabled, phase_and_goal, injury_status,
      blacklist_exercises, whitelist_exercises, rpe_deload_rules, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      phase_and_goal = excluded.phase_and_goal,
      injury_status = excluded.injury_status,
      blacklist_exercises = excluded.blacklist_exercises,
      whitelist_exercises = excluded.whitelist_exercises,
      rpe_deload_rules = excluded.rpe_deload_rules,
      updated_at = excluded.updated_at`,
    [
      COACH_PROFILE_ROW_ID,
      profile.enabled ? 1 : 0,
      profile.phaseAndGoal,
      profile.injuryStatus,
      profile.blacklistExercises,
      profile.whitelistExercises,
      profile.rpeDeloadRules,
      new Date().toISOString(),
    ],
  );
};

/** Clears the in-memory coach profile cache (used on restore / user switch / tests). */
export function invalidateAthleteCoachProfileCache(): void {
  cachedScope = null;
  cachedProfile = null;
}

/**
 * Hydrates the in-memory coach profile cache from SQLite (`athlete_coach_profile`).
 * Transparently migrates any pre-v22 `localStorage` entry into SQLite on first run
 * so existing user rules are preserved without data loss.
 */
export async function hydrateAthleteCoachProfile(
  db: PowerLogDatabase,
): Promise<AthleteCoachProfile> {
  const scope = getCurrentCoachScope();
  try {
    const row = await db.getFirstAsync<AthleteCoachProfileRow>(
      'SELECT * FROM athlete_coach_profile WHERE id = ? LIMIT 1',
      [COACH_PROFILE_ROW_ID],
    );
    if (row) {
      const hydrated: AthleteCoachProfile = {
        enabled: Number(row.enabled) === 1,
        phaseAndGoal: row.phase_and_goal ?? '',
        injuryStatus: row.injury_status ?? '',
        blacklistExercises: row.blacklist_exercises ?? '',
        whitelistExercises: row.whitelist_exercises ?? '',
        rpeDeloadRules: row.rpe_deload_rules ?? '',
      };
      cachedScope = scope;
      cachedProfile = hydrated;
      return { ...hydrated };
    }

    const legacy = readLegacyLocalStorageCoachProfile();
    if (legacy) {
      await writeCoachProfileRow(db, legacy).catch(() => undefined);
      cachedScope = scope;
      cachedProfile = legacy;
      return { ...legacy };
    }
  } catch {
    const legacy = readLegacyLocalStorageCoachProfile();
    if (legacy) {
      cachedScope = scope;
      cachedProfile = legacy;
      return { ...legacy };
    }
  }

  const fallback = { ...DEFAULT_ATHLETE_COACH_PROFILE };
  cachedScope = scope;
  cachedProfile = fallback;
  return { ...fallback };
}

/**
 * Synchronous read of the athlete-coach profile backed by the in-memory cache
 * hydrated from SQLite at boot/restore (falling back to legacy localStorage
 * before DB hydration or in isolated DB-free unit tests).
 */
export function getAthleteCoachProfile(): AthleteCoachProfile {
  const scope = getCurrentCoachScope();
  if (cachedProfile !== null && cachedScope === scope) {
    return { ...cachedProfile };
  }
  const legacy = readLegacyLocalStorageCoachProfile();
  return legacy ?? { ...DEFAULT_ATHLETE_COACH_PROFILE };
}

export async function saveAthleteCoachProfileAsync(
  db: PowerLogDatabase,
  profile: AthleteCoachProfile,
): Promise<AthleteCoachProfile> {
  const next = normalizeCoachProfile(profile);
  cachedScope = getCurrentCoachScope();
  cachedProfile = next;
  await writeCoachProfileRow(db, next);
  return { ...next };
}

export async function resetAthleteCoachProfileAsync(
  db: PowerLogDatabase,
): Promise<AthleteCoachProfile> {
  return saveAthleteCoachProfileAsync(db, { ...DEFAULT_ATHLETE_COACH_PROFILE });
}

export function saveAthleteCoachProfile(
  profile: AthleteCoachProfile,
  db?: PowerLogDatabase | null,
): AthleteCoachProfile {
  const next = normalizeCoachProfile(profile);
  cachedScope = getCurrentCoachScope();
  cachedProfile = next;

  const targetDb = db ?? getActiveDatabase();
  if (targetDb) {
    void writeCoachProfileRow(targetDb, next).catch(() => undefined);
  } else {
    try {
      setScopedLocalStorageItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota/private mode errors
    }
  }
  return { ...next };
}

export function resetAthleteCoachProfile(db?: PowerLogDatabase | null): AthleteCoachProfile {
  return saveAthleteCoachProfile({ ...DEFAULT_ATHLETE_COACH_PROFILE }, db);
}

export function parseBlacklistArray(blacklistText: string): string[] {
  return blacklistText
    .split(/[、,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseWhitelistArray(whitelistText: string): string[] {
  return whitelistText
    .split(/[、,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface BlacklistMatchResult {
  isBlacklisted: boolean;
  matchedRule?: string;
  suggestedWhitelist: string[];
}

/**
 * Deterministic name normalization: lowercase + collapse spaces / hyphens /
 * underscores into a single space so "Bent-Over  Barbell_Row" and
 * "bent over barbell row" compare identically.
 */
function normalizeExerciseName(value?: string): string {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/[\s\-_]+/g, ' ')
    .trim();
}

/** Splits "传统大重量硬拉 (Conventional Heavy Deadlift)" into its ZH + EN parts. */
function splitRuleParts(rawRule: string): { chinesePart: string; englishPart: string } {
  const parenMatch = rawRule.match(/[（(]([^）)]*)[）)]/);
  const englishPart = parenMatch ? parenMatch[1] : '';
  const chinesePart = rawRule.split(/[（(]/)[0] ?? '';
  return { chinesePart, englishPart };
}

/**
 * Known-safe synonym groups. A whitelist entry that contains ANY term of a
 * group approves ALL terms of that group (e.g. "直腿硬拉" approves SLDL /
 * stiff-leg deadlift spellings).
 */
const SAFE_SYNONYM_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['belt squat', '腰带深蹲'],
  ['ssb', 'safety bar squat', '安全杠深蹲'],
  ['high bar squat', '高杠深蹲'],
  ['stiff-leg deadlift', 'stiff leg deadlift', 'straight-leg deadlift', 'sldl', '直腿硬拉'],
  ['romanian deadlift', 'rdl', '罗马尼亚硬拉'],
  ['leg extension', '腿屈伸'],
  ['leg curl', '腿弯举'],
  ['hip adduction', 'hip abduction', '髋内收', '髋外展'],
  ['chest-supported row', 'chest supported row', '胸托划船'],
  ['seal row', '海豹划船'],
  ['dead bug'],
  ['bird dog'],
];

function buildWhitelistAliases(whitelistEntries: string[]): string[] {
  const aliases = new Set<string>();
  const add = (value?: string): void => {
    const normalized = normalizeExerciseName(value);
    if (normalized.length >= 2) aliases.add(normalized);
  };

  for (const entry of whitelistEntries) {
    const { chinesePart, englishPart } = splitRuleParts(entry);
    add(entry);
    add(chinesePart);
    add(englishPart);

    const normalizedEntry = normalizeExerciseName(entry);
    for (const group of SAFE_SYNONYM_GROUPS) {
      const hasGroupTerm = group.some((term) =>
        normalizedEntry.includes(normalizeExerciseName(term)),
      );
      if (hasGroupTerm) {
        for (const term of group) add(term);
      }
    }
  }

  return Array.from(aliases);
}

const CONVENTIONAL_DEADLIFT_KEYWORDS: ReadonlyArray<string> = [
  'conventional deadlift',
  'conventional heavy deadlift',
  '传统大重量硬拉',
  '传统硬拉',
];

const CONVENTIONAL_DEADLIFT_INCLUDES: ReadonlyArray<string> = [
  'conventional deadlift',
  'conventional heavy deadlift',
  'barbell deadlift',
  '传统硬拉',
  '传统大重量硬拉',
];

const CONVENTIONAL_DEADLIFT_EXACT: ReadonlyArray<string> = ['deadlift', '硬拉'];

const BLACKLIST_CANONICAL_PATTERNS: ReadonlyArray<{
  keywords: ReadonlyArray<string>;
  include: ReadonlyArray<string>;
}> = [
  {
    keywords: ['leg press', '腿举'],
    include: ['leg press', '腿举'],
  },
  {
    keywords: ['hack squat', '哈克深蹲'],
    include: ['hack squat', '哈克深蹲'],
  },
  {
    keywords: ['hip thrust', '臀推'],
    include: ['hip thrust', '臀推'],
  },
  {
    keywords: ['barbell row', '杠铃划船'],
    include: [
      'barbell row',
      'bent over barbell row',
      'bent-over barbell row',
      'pendlay row',
      '杠铃划船',
    ],
  },
  {
    keywords: ['bulgarian split squat', '保加利亚分腿蹲'],
    include: ['bulgarian split squat', '保加利亚分腿蹲', '保加利亚蹲'],
  },
];

/**
 * Extracts every alias a single blacklist rule should match against:
 * the full rule, its ZH part, its EN part, plus canonical expansions for
 * well-known banned movement families. Arbitrary user rules still match by
 * plain substring (any extracted phrase with length >= 2).
 */
function collectBlacklistAliases(rawRule: string): { includes: string[]; exact: string[] } {
  const includes = new Set<string>();
  const exact = new Set<string>();

  const addInclude = (value?: string): void => {
    const normalized = normalizeExerciseName(value);
    if (normalized.length >= 2) includes.add(normalized);
  };
  const addExact = (value?: string): void => {
    const normalized = normalizeExerciseName(value);
    if (normalized.length >= 2) exact.add(normalized);
  };

  const { chinesePart, englishPart } = splitRuleParts(rawRule);
  addInclude(rawRule);
  addInclude(chinesePart);
  addInclude(englishPart);

  const normalizedRule = normalizeExerciseName(rawRule);

  const mentionsConventionalDeadlift = CONVENTIONAL_DEADLIFT_KEYWORDS.some((keyword) =>
    normalizedRule.includes(normalizeExerciseName(keyword)),
  );
  if (mentionsConventionalDeadlift) {
    CONVENTIONAL_DEADLIFT_INCLUDES.forEach(addInclude);
    CONVENTIONAL_DEADLIFT_EXACT.forEach(addExact);
  }

  for (const pattern of BLACKLIST_CANONICAL_PATTERNS) {
    const hit = pattern.keywords.some((keyword) =>
      normalizedRule.includes(normalizeExerciseName(keyword)),
    );
    if (hit) pattern.include.forEach(addInclude);
  }

  return { includes: Array.from(includes), exact: Array.from(exact) };
}

export function matchBlacklistedExercise(
  exercise: { nameEn?: string; nameZh?: string; liftFamily?: string },
  profile?: AthleteCoachProfile,
): BlacklistMatchResult {
  const resolvedProfile = profile ?? getAthleteCoachProfile();

  if (!resolvedProfile.enabled || !resolvedProfile.blacklistExercises.trim()) {
    return { isBlacklisted: false, suggestedWhitelist: [] };
  }

  const nameEn = normalizeExerciseName(exercise.nameEn);
  const nameZh = normalizeExerciseName(exercise.nameZh);
  const candidateNames = [nameEn, nameZh].filter((name) => name.length > 0);

  if (candidateNames.length === 0) {
    return { isBlacklisted: false, suggestedWhitelist: [] };
  }

  // Whitelist FIRST: approved variations must never be false-positived.
  const whitelistEntries = parseWhitelistArray(resolvedProfile.whitelistExercises);
  if (whitelistEntries.length > 0) {
    const whitelistAliases = buildWhitelistAliases(whitelistEntries);
    const isWhitelisted = whitelistAliases.some((alias) =>
      candidateNames.some((name) => name.includes(alias)),
    );
    if (isWhitelisted) {
      return { isBlacklisted: false, suggestedWhitelist: [] };
    }
  }

  const blacklistRules = parseBlacklistArray(resolvedProfile.blacklistExercises);
  for (const rule of blacklistRules) {
    const { includes, exact } = collectBlacklistAliases(rule);
    const includeHit = includes.some((alias) =>
      candidateNames.some((name) => name.includes(alias)),
    );
    const exactHit = exact.some((alias) => candidateNames.includes(alias));
    if (includeHit || exactHit) {
      return {
        isBlacklisted: true,
        matchedRule: rule,
        suggestedWhitelist: whitelistEntries.slice(0, 4),
      };
    }
  }

  return { isBlacklisted: false, suggestedWhitelist: [] };
}

export function parseWeeklyVolumeBounds(
  profile?: AthleteCoachProfile,
): { min: number; max: number } {
  const resolvedProfile = profile ?? getAthleteCoachProfile();

  if (resolvedProfile.enabled && resolvedProfile.phaseAndGoal.trim()) {
    const match = resolvedProfile.phaseAndGoal.match(
      /(\d+)\s*[–\-~至到]\s*(\d+)\s*(?:组|sets)/i,
    );
    if (match) {
      const min = parseInt(match[1], 10);
      const max = parseInt(match[2], 10);
      if (Number.isFinite(min) && Number.isFinite(max) && min > 0 && max >= min && max <= 40) {
        return { min, max };
      }
    }
  }

  return { min: 8, max: 16 };
}

/* -------------------------------------------------------------------------- */
/* Structured nutrition context (pure, deterministic)                         */
/* -------------------------------------------------------------------------- */

const NUTRITION_GOAL_LABELS: Record<NutritionGoal, string> = {
  cut: '减脂',
  recomp: '体成分重组',
  maintain: '维持',
  bulk: '增肌',
};

const NUTRITION_CYCLING_MODE_LABELS: Record<NutritionCyclingMode, string> = {
  flat: '每日恒定',
  training_rest: '训练日/休息日分档',
  intensity_tiered: '训练强度分档',
};

const NUTRITION_ROLLOVER_MODE_LABELS: Record<NutritionRolloverMode, string> = {
  off: '关闭',
  gentle_weekly: '温和周结转',
};

const isFiniteNumber = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const formatSignedPercent = (value: number): string => {
  const rounded = Math.round(value * 100) / 100;
  return rounded > 0 ? `+${rounded}%` : `${rounded}%`;
};

const formatBodyweightKg = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
};

/**
 * Compact `[结构化营养目标与规则]` block (~150–250 chars) describing the
 * structured nutrition phase, baseline macro targets, cycling / rollover
 * rules, target weekly weight rate and the adaptive estimated TDEE.
 * Returns `''` when there is neither a profile nor a usable bodyweight.
 */
export function formatStructuredNutritionContextForPrompt(
  profile: Profile | null | undefined,
  latestBodyweightKg?: number | null,
): string {
  const bodyweightKg =
    isFiniteNumber(latestBodyweightKg) && latestBodyweightKg > 0
      ? latestBodyweightKg
      : null;

  if (!profile && bodyweightKg === null) return '';

  const resolved = resolveFullMacroTargets(profile ?? null, bodyweightKg);

  const segments: string[] = [];

  segments.push(`阶段=${NUTRITION_GOAL_LABELS[resolved.goal]}`);

  if (bodyweightKg !== null) {
    segments.push(`当前体重 ${formatBodyweightKg(bodyweightKg)} kg`);
  }

  segments.push(
    `基准目标 热量 ${Math.round(resolved.calorieTarget)} kcal / 蛋白 ${Math.round(
      resolved.proteinTarget,
    )} g / 脂肪 ${Math.round(resolved.fatTargetGrams)} g`,
  );

  const cyclingMode = profile?.nutritionCyclingMode;
  const boostPct =
    profile && isFiniteNumber(profile.trainingDayCalorieBoostPct)
      ? profile.trainingDayCalorieBoostPct
      : null;

  if (cyclingMode || boostPct !== null) {
    const modeLabel = cyclingMode ? NUTRITION_CYCLING_MODE_LABELS[cyclingMode] : '未设定';
    const boostLabel =
      boostPct === 0
        ? '（训练日热量按课表自动上浮）'
        : boostPct !== null && boostPct > 0
          ? `（训练日热量 ${formatSignedPercent(Math.abs(boostPct) <= 1 ? boostPct * 100 : boostPct)}）`
          : '';
    segments.push(`训练日循环=${modeLabel}${boostLabel}`);
  }

  if (profile?.nutritionRolloverMode) {
    segments.push(
      `跨日结转=${NUTRITION_ROLLOVER_MODE_LABELS[profile.nutritionRolloverMode]}`,
    );
  }

  if (profile && isFiniteNumber(profile.targetWeeklyWeightRatePct)) {
    segments.push(
      `目标周体重速率 ${formatSignedPercent(profile.targetWeeklyWeightRatePct)}/周`,
    );
  }

  if (profile && isFiniteNumber(profile.estimatedTdee) && profile.estimatedTdee > 0) {
    segments.push(`自适应估算 TDEE ≈ ${Math.round(profile.estimatedTdee)} kcal`);
  }

  return `[结构化营养目标与规则] ${segments.join('；')}`;
}

export function buildAthleteCoachContextPrompt(
  extraNutritionContext?: string,
): string | undefined;
export function buildAthleteCoachContextPrompt(
  profile?: AthleteCoachProfile,
): string | undefined;
export function buildAthleteCoachContextPrompt(
  profileOrExtraNutritionContext?: AthleteCoachProfile | string,
  extraNutritionContext?: string,
): string | undefined {
  const profile: AthleteCoachProfile =
    typeof profileOrExtraNutritionContext === 'string' ||
    profileOrExtraNutritionContext === undefined
      ? getAthleteCoachProfile()
      : profileOrExtraNutritionContext;

  const rawExtraContext =
    typeof profileOrExtraNutritionContext === 'string'
      ? profileOrExtraNutritionContext
      : extraNutritionContext;
  const extraContext = typeof rawExtraContext === 'string' ? rawExtraContext.trim() : '';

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

  // The extra structured nutrition block is appended AFTER the existing
  // five-section SSOT layout so the original structure stays intact.
  if (extraContext.length > 0) {
    parts.push(extraContext);
  }

  if (parts.length === 0) return undefined;
  return parts.join('\n').slice(0, MAX_ATHLETE_COACH_CONTEXT_CHARS);
}
