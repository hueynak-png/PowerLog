/**
 * Shared prompt formatting, escaping, truncation, and boilerplate rules
 * across all backend AI prompt modules.
 */

export const escapePromptData = (value: string, maxLength?: number): string => {
  const cleaned = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();

  if (typeof maxLength === 'number' && maxLength > 0 && cleaned.length > maxLength) {
    return cleaned.slice(0, maxLength);
  }
  return cleaned;
};

export const escapeJsonForPromptTag = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

export const isFiniteNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const roundTo = (value: number, digits = 0): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

export const formatMetric = (value: number | null | undefined, digits = 1): string | null => {
  if (!isFiniteNum(value)) return null;
  return String(roundTo(value, digits));
};

export const formatDelta = (value: number, unit = '', digits = 1): string => {
  const rounded = roundTo(value, digits);
  return `${rounded > 0 ? '+' : ''}${rounded}${unit}`;
};

export const averageOf = <T,>(
  items: T[],
  pick: (item: T) => number | undefined,
): { avg: number | null; count: number } => {
  if (!items || items.length === 0) return { avg: null, count: 0 };
  const values = items.map(pick).filter((v): v is number => isFiniteNum(v));
  if (values.length === 0) return { avg: null, count: 0 };
  return {
    avg: values.reduce((sum, v) => sum + v, 0) / values.length,
    count: values.length,
  };
};

export const capItems = <T,>(
  items: readonly T[] | undefined,
  max: number,
): { items: T[]; truncatedCount: number } => {
  if (!Array.isArray(items) || items.length === 0) {
    return { items: [], truncatedCount: 0 };
  }
  if (items.length <= max) {
    return { items: items.slice(), truncatedCount: 0 };
  }
  return {
    items: items.slice(0, max),
    truncatedCount: items.length - max,
  };
};

export const JSON_ONLY_RULE_ZH =
  '必须只输出单个合法 JSON 对象（双引号键/字符串）；严禁 Markdown 代码块（```）、**/#/- 列表、前后缀解释或 emoji。';

export const JSON_ONLY_RULE_EN =
  'Output strictly a single valid JSON object with double-quoted keys/strings: no markdown fences, no explanation/prefix/suffix text, and no emoji.';

export const SSOT_PRIORITY_RULE_ZH =
  '若系统消息末尾附带 ATHLETE SSOT & SAFETY REDLINES，其约束（周期阶段/目标、伤病红线、黑/白名单、周有效组预算、RPE 锚点与反应式减载规则）拥有最高优先级，高于一切通用原则。';

export const COACH_TONE_RULE_ZH =
  '教练口吻：直给结论与数字，无废话；禁止“继续保持”“注意休息”“合理饮食”“循序渐进”等空泛套话。';

export const localePreferenceLine = (locale?: string): string =>
  `语言偏好：${locale === 'en' ? 'English' : '简体中文'}`;
