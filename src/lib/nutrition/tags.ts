/* -------------------------------------------------------------------------- */
/* Status tags & AI tag normalization                                         */
/* -------------------------------------------------------------------------- */

export type NutritionStatusTagId =
  | 'low'
  | 'normal'
  | 'high'
  | 'high_protein'
  | 'dining_out'
  | 'alcohol'
  | 'irregular';

export interface NutritionStatusTagDef {
  id: NutritionStatusTagId;
  zh: string;
  en: string;
  group: 'intake' | 'context';
}

export const NUTRITION_STATUS_TAG_DEFS: readonly NutritionStatusTagDef[] = [
  { id: 'low', zh: '偏少', en: 'Low Intake', group: 'intake' },
  { id: 'normal', zh: '正常', en: 'On Track', group: 'intake' },
  { id: 'high', zh: '偏多', en: 'Surplus', group: 'intake' },
  { id: 'high_protein', zh: '高蛋白', en: 'High Protein', group: 'context' },
  { id: 'dining_out', zh: '外食多', en: 'Dining Out', group: 'context' },
  { id: 'alcohol', zh: '饮酒', en: 'Alcohol', group: 'context' },
  { id: 'irregular', zh: '不规律', en: 'Irregular', group: 'context' },
];

const STATUS_TAG_LOOKUP: ReadonlyMap<string, NutritionStatusTagId> = (() => {
  const lookup = new Map<string, NutritionStatusTagId>();
  for (const def of NUTRITION_STATUS_TAG_DEFS) {
    lookup.set(def.id.toLowerCase(), def.id);
    lookup.set(def.zh.toLowerCase(), def.id);
    lookup.set(def.en.toLowerCase(), def.id);
  }
  return lookup;
})();

const getStatusTagDef = (tag: string): NutritionStatusTagDef | undefined =>
  NUTRITION_STATUS_TAG_DEFS.find((def) => def.id === tag);

const isIntakeTag = (tag: string): boolean => getStatusTagDef(tag)?.group === 'intake';

/** Resolve a raw tag (id / zh / en, case-insensitive) to its canonical id. */
export const normalizeStatusTag = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  const hit = STATUS_TAG_LOOKUP.get(trimmed.toLowerCase());
  return hit ?? trimmed;
};

/** Normalize + dedupe; keeps only the last tag of the `intake` group. */
export const normalizeStatusTags = (tags: string[]): string[] => {
  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const raw of tags) {
    const normalized = normalizeStatusTag(raw);
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }

  let lastIntakeIndex = -1;
  deduped.forEach((tag, index) => {
    if (isIntakeTag(tag)) lastIntakeIndex = index;
  });

  if (lastIntakeIndex === -1) return deduped;

  return deduped.filter((tag, index) => !isIntakeTag(tag) || index === lastIntakeIndex);
};

/** Add / remove a tag while enforcing the single-intake-tag invariant. */
export const toggleStatusTag = (
  currentTags: string[],
  tagId: NutritionStatusTagId,
): string[] => {
  const normalized = normalizeStatusTags(currentTags);

  if (normalized.includes(tagId)) {
    return normalized.filter((tag) => tag !== tagId);
  }

  if (isIntakeTag(tagId)) {
    return [...normalized.filter((tag) => !isIntakeTag(tag)), tagId];
  }

  return [...normalized, tagId];
};

/** Human readable label for a tag; unknown tags are returned untouched. */
export const getStatusTagLabel = (tag: string, isZh: boolean): string => {
  const def = getStatusTagDef(normalizeStatusTag(tag));
  if (!def) return tag;
  return isZh ? def.zh : def.en;
};

const MAX_AI_TAGS = 6;

const stripTagDecorations = (value: string): string =>
  value.replace(/^[\s"'`[\]]+/, '').replace(/[\s"'`[\]]+$/, '').trim();

const collectAiTags = (values: readonly unknown[]): string[] => {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    if (typeof value !== 'string') continue;
    const cleaned = stripTagDecorations(value);
    if (cleaned.length === 0) continue;

    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;

    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_AI_TAGS) break;
  }

  return result;
};

const stripCodeFences = (text: string): string => {
  const fenced = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(text);
  if (fenced && typeof fenced[1] === 'string') return fenced[1].trim();
  return text.trim();
};

const tryParseJsonArray = (text: string): unknown[] | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      const values: unknown[] = parsed;
      return values;
    }
    return null;
  } catch {
    return null;
  }
};

/** Best-effort parsing of AI produced tag lists. */
export const parseAiTagsSafely = (raw: unknown): string[] => {
  if (raw === null || raw === undefined) return [];

  if (Array.isArray(raw)) {
    const values: unknown[] = raw;
    return collectAiTags(values);
  }

  if (typeof raw !== 'string') return [];

  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];

  const unfenced = stripCodeFences(trimmed);
  if (unfenced.length === 0) return [];

  const parsedArray = tryParseJsonArray(unfenced);
  if (parsedArray) return collectAiTags(parsedArray);

  const tokens = unfenced.split(/[,，、\n\r]+/);
  return collectAiTags(tokens);
};
