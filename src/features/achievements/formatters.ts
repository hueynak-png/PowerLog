/**
 * Strength Milestones — pure, locale-aware display formatters.
 *
 * Every helper in this module is side-effect free and deterministic for a given
 * input plus i18next `t` function, so it can be used from components, selectors
 * and tests alike.
 */

import type { TFunction } from 'i18next';
import type { AchievementUnit } from '@/src/lib/achievements';

/** Rendered when a numeric input cannot be represented meaningfully. */
const NON_FINITE_FALLBACK = '0';

/**
 * Formats a raw milestone quantity without its unit label.
 *
 * - Counts (`sessions`, `weeks`, `dots`) are rendered as whole numbers.
 * - Bodyweight ratios always show at least one decimal (`1` -> `1.0`,
 *   `1.5` -> `1.5`, `1.37` -> `1.37`).
 * - Mass values keep a single decimal only when the value is not a whole number.
 */
export function formatMilestoneNumber(
  value: number,
  unit: AchievementUnit,
): string {
  if (!Number.isFinite(value)) {
    return NON_FINITE_FALLBACK;
  }

  switch (unit) {
    case 'sessions':
    case 'weeks':
    case 'dots':
      return String(Math.round(value));

    case 'bw_ratio': {
      // Work in integer hundredths to dodge binary floating-point drift.
      const hundredths = Math.round(Number(value.toFixed(2)) * 100);
      const hasWholeTenths = hundredths % 10 === 0;
      return (hundredths / 100).toFixed(hasWholeTenths ? 1 : 2);
    }

    case 'kg':
    case 'tonnes': {
      const rounded = Math.round(value * 10) / 10;
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    }
  }
}

/**
 * Formats a milestone quantity together with its translated unit label.
 *
 * Ratios are rendered without a separating space (`1.5xBW`), every other unit
 * uses a single space (`140 kg`, `12 sessions`, ...).
 */
export function formatMilestoneValue(
  value: number,
  unit: AchievementUnit,
  t: TFunction,
): string {
  const amount = formatMilestoneNumber(value, unit);

  switch (unit) {
    case 'kg':
      return `${amount} ${t('achievements.units.kg')}`;
    case 'tonnes':
      return `${amount} ${t('achievements.units.tonnes')}`;
    case 'bw_ratio':
      return `${amount}${t('achievements.units.bw_ratio')}`;
    case 'dots':
      return `${amount} ${t('achievements.units.dots')}`;
    case 'sessions':
      return `${amount} ${t('achievements.units.sessions')}`;
    case 'weeks':
      return `${amount} ${t('achievements.units.weeks')}`;
  }
}

/**
 * Formats the remaining gap between the athlete's current value and a target.
 * Already-reached targets collapse to a zero delta.
 */
export function formatMilestoneDelta(
  current: number,
  target: number,
  unit: AchievementUnit,
  t: TFunction,
): string {
  const remaining = Math.max(0, target - current);
  return formatMilestoneValue(remaining, unit, t);
}

/**
 * Compact tonnage display: kilograms below one tonne, tonnes above it.
 *
 * `850` -> `850 kg`, `2000` -> `2 tonnes`, `1250` -> `1.3 tonnes`.
 */
export function formatTonnageCompact(totalKg: number, t: TFunction): string {
  if (!Number.isFinite(totalKg) || totalKg <= 0) {
    return `0 ${t('achievements.units.kg')}`;
  }
  if (totalKg < 1000) {
    return `${Math.round(totalKg)} ${t('achievements.units.kg')}`;
  }

  const tonnes = Math.round((totalKg / 1000) * 10) / 10;
  const formatted = tonnes.toFixed(Number.isInteger(tonnes) ? 0 : 1);
  return `${formatted} ${t('achievements.units.tonnes')}`;
}
