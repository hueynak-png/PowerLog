/**
 * Contract tests for the bespoke precision-metal medal design system.
 *
 * Guards the invariants relied upon by the achievement UI:
 *  - every catalog milestone has a dedicated engraving spec (no fallback at runtime),
 *  - serial codes are unique and engraving labels are non-empty,
 *  - `plate_club` medals always use the plate silhouette with a 1..5 plate stack,
 *  - clip-paths are valid CSS for every silhouette family,
 *  - unlocked vs. locked palettes are always distinct, and unknown ids resolve safely.
 */

import { describe, expect, it } from '@jest/globals';

import { ACHIEVEMENT_CATALOG } from '../../lib/achievements/catalog';
import {
  MEDAL_DESIGN_BY_ID,
  MEDAL_PALETTES,
  getLockedMedalPalette,
  getMedalDesignSpec,
  getSilhouetteClipPath,
  resolveMedalPalette,
  type MedalDesignSpec,
  type MedalFinish,
  type MedalSilhouette,
} from './medalThemes';

const ALL_SILHOUETTES: readonly MedalSilhouette[] = [
  'plate',
  'shield',
  'hex',
  'star',
  'coin',
  'ingot',
  'ring',
];

const ALL_FINISHES = Object.keys(MEDAL_PALETTES) as MedalFinish[];

const CATALOG_SIZE = 29;

/** Resolves a spec for a known catalog id, failing loudly if it is missing. */
function requireSpec(id: string): MedalDesignSpec {
  const spec = MEDAL_DESIGN_BY_ID[id];
  expect(spec).toBeDefined();
  if (!spec) {
    throw new Error(`missing medal design for "${id}"`);
  }
  return spec;
}

describe('MEDAL_DESIGN_BY_ID coverage', () => {
  it('declares exactly 29 catalog milestones', () => {
    expect(ACHIEVEMENT_CATALOG).toHaveLength(CATALOG_SIZE);
  });

  it('has a dedicated entry for every catalog milestone (no fallback needed)', () => {
    for (const achievement of ACHIEVEMENT_CATALOG) {
      const spec = requireSpec(achievement.id);
      expect(spec.id).toBe(achievement.id);
    }
  });

  it('contains no entries beyond the catalog', () => {
    const catalogIds = new Set(ACHIEVEMENT_CATALOG.map((item) => item.id));
    const designIds = Object.keys(MEDAL_DESIGN_BY_ID);

    expect(designIds).toHaveLength(CATALOG_SIZE);
    for (const id of designIds) {
      expect(catalogIds.has(id)).toBe(true);
    }
  });
});

describe('Medal engraving specs', () => {
  const specs = Object.values(MEDAL_DESIGN_BY_ID);

  it('assigns every medal a unique, non-empty IB-* serial code', () => {
    const seen = new Set<string>();

    for (const spec of specs) {
      expect(spec.code).toBeTruthy();
      expect(spec.code.trim()).not.toBe('');
      expect(spec.code).toMatch(/^IB-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
      expect(seen.has(spec.code)).toBe(false);
      seen.add(spec.code);
    }

    expect(seen.size).toBe(specs.length);
  });

  it('gives every medal non-empty centerLabel and subLabel engravings', () => {
    for (const spec of specs) {
      expect(spec.centerLabel.trim()).not.toBe('');
      expect(spec.subLabel.trim()).not.toBe('');
    }
  });

  it('keeps tier pips within 1..5 for every medal', () => {
    for (const spec of specs) {
      expect(Number.isInteger(spec.pips)).toBe(true);
      expect(spec.pips).toBeGreaterThanOrEqual(1);
      expect(spec.pips).toBeLessThanOrEqual(5);
    }
  });

  it('uses a known silhouette and finish for every medal', () => {
    for (const spec of specs) {
      expect(ALL_SILHOUETTES).toContain(spec.silhouette);
      expect(ALL_FINISHES).toContain(spec.finish);
    }
  });
});

describe('plate_club medals', () => {
  const plateClub = ACHIEVEMENT_CATALOG.filter((item) => item.group === 'plate_club');

  it('covers all 9 plate_club milestones', () => {
    expect(plateClub).toHaveLength(9);
  });

  it('uses the plate silhouette with a plateCount between 1 and 5', () => {
    for (const achievement of plateClub) {
      const spec = requireSpec(achievement.id);

      expect(spec.silhouette).toBe('plate');

      const plateCount = spec.plateCount;
      expect(plateCount).toBeDefined();
      if (plateCount === undefined) {
        continue;
      }

      expect(Number.isInteger(plateCount)).toBe(true);
      expect(plateCount).toBeGreaterThanOrEqual(1);
      expect(plateCount).toBeLessThanOrEqual(5);
    }
  });
});

describe('getSilhouetteClipPath', () => {
  it('returns a valid CSS circle(...) or polygon(...) for all 7 silhouettes', () => {
    expect(ALL_SILHOUETTES).toHaveLength(7);

    for (const silhouette of ALL_SILHOUETTES) {
      const clipPath = getSilhouetteClipPath(silhouette);

      expect(typeof clipPath).toBe('string');
      expect(clipPath.trim()).not.toBe('');
      expect(clipPath).toMatch(/^(?:circle|polygon)\(.+\)$/);
    }
  });
});

describe('resolveMedalPalette', () => {
  const specs = Object.values(MEDAL_DESIGN_BY_ID);

  it.each([false, true])(
    'returns distinct palettes for unlocked vs locked (isDark=%s)',
    (isDark) => {
      const lockedPalette = getLockedMedalPalette(isDark);

      for (const spec of specs) {
        const unlocked = resolveMedalPalette(spec, true, isDark);
        const locked = resolveMedalPalette(spec, false, isDark);

        expect(unlocked).toEqual(MEDAL_PALETTES[spec.finish]);
        expect(locked).toEqual(lockedPalette);
        expect(unlocked).not.toEqual(locked);
      }
    },
  );

  it('renders every locked medal with the same raw iron palette per mode', () => {
    for (const isDark of [false, true] as const) {
      const expected = getLockedMedalPalette(isDark);
      for (const spec of specs) {
        expect(resolveMedalPalette(spec, false, isDark)).toEqual(expected);
      }
    }
  });

  it('produces a distinct unlocked palette for each material finish', () => {
    const serialized = ALL_FINISHES.map((finish) => JSON.stringify(MEDAL_PALETTES[finish]));
    expect(new Set(serialized).size).toBe(ALL_FINISHES.length);
  });
});

describe('getMedalDesignSpec', () => {
  it('returns the dedicated spec for known ids', () => {
    for (const achievement of ACHIEVEMENT_CATALOG) {
      expect(getMedalDesignSpec(achievement.id)).toBe(MEDAL_DESIGN_BY_ID[achievement.id]);
    }
  });

  it('falls back safely for unknown ids', () => {
    const unknownId = 'definitely_not_a_milestone';
    const fallback = getMedalDesignSpec(unknownId);

    expect(fallback.id).toBe(unknownId);
    expect(fallback.silhouette).toBe('coin');
    expect(fallback.finish).toBe('steel');
    expect(fallback.code).toMatch(/^IB-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
    expect(fallback.centerLabel.trim()).not.toBe('');
    expect(fallback.subLabel.trim()).not.toBe('');
    expect(fallback.pips).toBeGreaterThanOrEqual(1);
    expect(fallback.pips).toBeLessThanOrEqual(5);

    // The fallback must not pollute the catalog-backed registry.
    expect(MEDAL_DESIGN_BY_ID[unknownId]).toBeUndefined();

    // Repeated lookups stay stable and use the same fallback engraving.
    const secondFallback = getMedalDesignSpec('another_unknown_id');
    expect(secondFallback.id).toBe('another_unknown_id');
    expect(secondFallback.code).toBe(fallback.code);
    expect(secondFallback.silhouette).toBe(fallback.silhouette);
  });

  it('resolves a valid palette pair even for the fallback spec', () => {
    const fallback = getMedalDesignSpec('unknown_for_palette');

    for (const isDark of [false, true] as const) {
      const unlocked = resolveMedalPalette(fallback, true, isDark);
      const locked = resolveMedalPalette(fallback, false, isDark);

      expect(unlocked).toEqual(MEDAL_PALETTES.steel);
      expect(locked).toEqual(getLockedMedalPalette(isDark));
      expect(unlocked).not.toEqual(locked);
    }
  });
});
