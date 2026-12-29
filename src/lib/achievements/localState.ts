import {
  getScopedLocalStorageItem,
  removeScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';
import type { AchievementLocalState } from './types';

export const ACHIEVEMENT_LOCAL_STATE_KEY = 'ironbase-achievements-state-v1';
export const MAX_PINNED_ACHIEVEMENTS = 3;

const dedupeStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }

  return result;
};

const normalizeAchievementLocalState = (
  state: AchievementLocalState
): AchievementLocalState => ({
  initialized: state.initialized === true,
  seenUnlockedIds: dedupeStringArray(state.seenUnlockedIds),
  pinnedIds: dedupeStringArray(state.pinnedIds).slice(0, MAX_PINNED_ACHIEVEMENTS),
});

export const createDefaultAchievementLocalState = (): AchievementLocalState => ({
  initialized: false,
  seenUnlockedIds: [],
  pinnedIds: [],
});

export const loadAchievementLocalState = (): AchievementLocalState => {
  const raw = getScopedLocalStorageItem(ACHIEVEMENT_LOCAL_STATE_KEY);
  if (!raw) return createDefaultAchievementLocalState();

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createDefaultAchievementLocalState();
    }

    const record = parsed as Record<string, unknown>;

    return {
      initialized: record.initialized === true,
      seenUnlockedIds: dedupeStringArray(record.seenUnlockedIds),
      pinnedIds: dedupeStringArray(record.pinnedIds).slice(
        0,
        MAX_PINNED_ACHIEVEMENTS
      ),
    };
  } catch {
    return createDefaultAchievementLocalState();
  }
};

export const saveAchievementLocalState = (
  state: AchievementLocalState
): void => {
  const normalized = normalizeAchievementLocalState(state);
  setScopedLocalStorageItem(
    ACHIEVEMENT_LOCAL_STATE_KEY,
    JSON.stringify(normalized)
  );
};

export const clearAchievementLocalState = (): void => {
  removeScopedLocalStorageItem(ACHIEVEMENT_LOCAL_STATE_KEY);
};

export const reconcileSeenAchievements = (
  unlockedIds: string[]
): { state: AchievementLocalState; newlyDiscoveredIds: string[] } => {
  const state = loadAchievementLocalState();
  const uniqueUnlockedIds = dedupeStringArray(unlockedIds);

  if (!state.initialized) {
    const migratedState: AchievementLocalState = {
      ...state,
      initialized: true,
      seenUnlockedIds: uniqueUnlockedIds,
    };

    saveAchievementLocalState(migratedState);

    return {
      state: migratedState,
      newlyDiscoveredIds: [],
    };
  }

  const seenSet = new Set(state.seenUnlockedIds);
  const newlyDiscoveredIds = uniqueUnlockedIds.filter(
    (id) => !seenSet.has(id)
  );

  return {
    state,
    newlyDiscoveredIds,
  };
};

export const markAchievementsSeen = (ids: string[]): AchievementLocalState => {
  const state = loadAchievementLocalState();
  const updatedState: AchievementLocalState = {
    ...state,
    initialized: true,
    seenUnlockedIds: dedupeStringArray([
      ...state.seenUnlockedIds,
      ...dedupeStringArray(ids),
    ]),
  };

  saveAchievementLocalState(updatedState);

  return updatedState;
};

export const togglePinnedAchievement = (
  id: string,
  maxPinned = MAX_PINNED_ACHIEVEMENTS
): AchievementLocalState => {
  const state = loadAchievementLocalState();
  const limit =
    Number.isFinite(maxPinned) && maxPinned > 0
      ? Math.floor(maxPinned)
      : MAX_PINNED_ACHIEVEMENTS;

  let nextPinnedIds: string[];

  if (state.pinnedIds.includes(id)) {
    nextPinnedIds = state.pinnedIds.filter((pinnedId) => pinnedId !== id);
  } else if (id.length > 0) {
    nextPinnedIds = dedupeStringArray([id, ...state.pinnedIds]).slice(0, limit);
  } else {
    nextPinnedIds = state.pinnedIds;
  }

  const updatedState: AchievementLocalState = {
    ...state,
    pinnedIds: nextPinnedIds,
  };

  saveAchievementLocalState(updatedState);

  return updatedState;
};

export const prunePinnedAchievements = (
  unlockedIds: ReadonlySet<string>
): AchievementLocalState => {
  const state = loadAchievementLocalState();
  const updatedState: AchievementLocalState = {
    ...state,
    pinnedIds: state.pinnedIds.filter((id) => !unlockedIds.has(id)),
  };

  saveAchievementLocalState(updatedState);

  return updatedState;
};
